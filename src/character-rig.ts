import { Bone, Matrix4, Quaternion, SkinnedMesh, Vector3 } from 'three';
import type { Object3D } from 'three';
import { chainFor, frame } from './rig.ts';
import { LIMBS, side } from './model.ts';
import type { Contact, Limb } from './model.ts';
import type { Simulation } from './simulation.ts';
import type { Vec3 } from './math.ts';
import type { StrainFeedback } from './strain-feedback.ts';
import { clamp, rad } from './math.ts';
import { growthFraction, performanceRating } from './growth.ts';
import { readAbility } from './support-profile.ts';

const UP = new Vector3(0, 1, 0);
const FRONT = new Vector3(0, 0, 1);
const RIGHT = new Vector3(1, 0, 0);
const point = ({ x, y, z }: Vec3) => new Vector3(x, y, z);
const distanceFloor = .00001;
const rollLimits = { hand: 138, foot: 123, degreesPerSecond: 320 };

function projectedGuide(guide: Vector3, axis: Vector3, fallback = UP): Vector3 {
  const tangent = guide.clone().addScaledVector(axis, -guide.dot(axis));
  if (tangent.lengthSq() < 1e-8) tangent.copy(fallback).addScaledVector(axis, -fallback.dot(axis));
  if (tangent.lengthSq() < 1e-8) tangent.copy(RIGHT).addScaledVector(axis, -RIGHT.dot(axis));
  return tangent.normalize();
}

function rollToward(from: Vector3, to: Vector3, axis: Vector3, maximum: number, amount = 1): Vector3 {
  const turn = Math.atan2(axis.dot(new Vector3().crossVectors(from, to)), clamp(from.dot(to), -1, 1));
  return from.clone().applyAxisAngle(axis, clamp(turn * amount, -maximum, maximum));
}

function gripGuide(contact: Contact, hand: boolean): Vector3 | undefined {
  const normal = contact.normal ?? contact.wallNormal;
  if (!normal) return undefined;
  const outward = point(normal).normalize();
  if (hand) {
    if (contact.style === 'pinch' && contact.surfaceRight) {
      return outward.addScaledVector(point(contact.surfaceRight), .24).normalize();
    }
    return outward;
  }
  if (contact.volumeSurface || contact.auxiliary) return outward;
  if (contact.supportNormal) return point(contact.supportNormal).normalize();
  // A sole sits above the bearing face; ordinary front pads also have a tread edge.
  return outward.addScaledVector(point(contact.wallUp ?? { x: 0, y: 1, z: 0 }), .8).normalize();
}

function axisFrame(direction: Vector3, guide: Vector3, at: Vector3, lengthScale = 1, widthScale = 1) {
  const y = direction.clone().normalize();
  const x = new Vector3().crossVectors(guide, y);
  if (x.lengthSq() < 1e-5) x.crossVectors(Math.abs(y.y) < .9 ? UP : RIGHT, y);
  x.normalize();
  const z = new Vector3().crossVectors(x, y);
  return new Matrix4().makeBasis(x.multiplyScalar(widthScale), y.multiplyScalar(lengthScale), z.multiplyScalar(widthScale)).setPosition(at);
}

type Segment = { name: string; inverse: Matrix4; length: number; marker: Vector3 };
type LimbBinding = { upper: Segment; lower: Segment; terminal: Segment; palm?: Vector3 };
export type CharacterEffort = { feedback: StrainFeedback; gain: number; now: number };

/** Maps render bones only. The simulation owns bone lengths, position, collider and support state. */
export class CharacterRig {
  private readonly rest = new Map<string, Matrix4>();
  private readonly bones: Bone[] = [];
  private readonly transforms = new Map<string, Matrix4>();
  private readonly chains = new Map<Limb, LimbBinding>();
  private readonly guides = new Map<Limb, { axis: Vector3; dorsal: Vector3 }>();
  private lastTime?: number;
  private readonly torso: { name: string; fraction: number }[];
  private readonly pelvis: Vector3;
  private readonly shoulders: Vector3;
  private readonly restTorsoLength: number;
  private readonly headCenter = new Vector3(0, 1.676, .063);
  readonly endpoints = new Map<Limb, Vector3>();
  readonly palms = new Map<Limb, Vector3>();

  constructor(root: Object3D) {
    root.updateMatrixWorld(true);
    const checked = new Set<Bone>();
    root.traverse((object) => {
      if (!(object instanceof SkinnedMesh)) return;
      for (const bone of object.skeleton.bones) checked.add(bone);
      object.frustumCulled = false;
      this.repairMissingWeights(object);
    });
    this.bones = [...checked];
    for (const bone of this.bones) {
      this.rest.set(bone.name, bone.matrixWorld.clone());
      bone.matrixWorldAutoUpdate = false;
    }
    this.pelvis = this.position('Hips');
    this.shoulders = this.position('UpperArmL').lerp(this.position('UpperArmR'), .5);
    this.restTorsoLength = this.shoulders.y - this.pelvis.y;
    this.torso = ['Hips', 'Abdomen', 'Torso', 'Chest', 'Neck', 'ShoulderL', 'ShoulderR']
      .map((name) => ({ name, fraction: (this.position(name).y - this.pelvis.y) / this.restTorsoLength }));
    for (const limb of LIMBS) {
      const left = limb.startsWith('left');
      const suffix = left ? 'L' : 'R';
      const arm = limb.endsWith('Hand');
      const upper = (arm ? 'UpperArm' : 'UpperLeg') + suffix;
      const lower = (arm ? 'LowerArm' : 'LowerLeg') + suffix;
      const terminal = (arm ? 'Hand' : 'Foot') + suffix;
      const marker = arm ? new Vector3(left ? .8246 : -.8246, 1.447, .083)
        : new Vector3(this.position(terminal).x, .013, .2592);
      const fingers = arm ? [this.position('Index1' + suffix), this.position('Pinky1' + suffix)] : undefined;
      const dorsal = fingers ? new Vector3().crossVectors(marker.clone().sub(this.position(terminal)),
        fingers[0].clone().sub(fingers[1])).normalize() : UP;
      if (arm && dorsal.dot(UP) < 0) dorsal.negate();
      this.chains.set(limb, {
        upper: this.bindSegment(upper, this.position(lower), FRONT),
        lower: this.bindSegment(lower, this.position(terminal), FRONT),
        terminal: this.bindSegment(terminal, marker, dorsal),
        palm: fingers && this.position(terminal).lerp(fingers[0].lerp(fingers[1], .5), .55),
      });
    }
    this.bones.sort((a, b) => {
      const depth = (bone: Object3D) => { let n = 0; for (let p = bone.parent; p; p = p.parent) n++; return n; };
      return depth(a) - depth(b);
    });
  }

  private repairMissingWeights(mesh: SkinnedMesh): void {
    const ids = mesh.geometry.getAttribute('skinIndex'), weights = mesh.geometry.getAttribute('skinWeight');
    // Adventurer has unweighted skirt/strap vertices. Anchor these to the pelvis.
    const hips = mesh.skeleton.bones.findIndex((bone) => bone.name === 'Hips');
    if (hips < 0) throw new Error('缺少模型骨盆骨骼');
    for (let i = 0; i < weights.count; i++) {
      const total = weights.getX(i) + weights.getY(i) + weights.getZ(i) + weights.getW(i);
      if (Number.isFinite(total) && total > 0) continue;
      ids.setXYZW(i, hips, 0, 0, 0);
      weights.setXYZW(i, 1, 0, 0, 0);
    }
  }

  private position(name: string): Vector3 {
    const rest = this.rest.get(name);
    if (!rest) throw new Error('模型缺少骨骼 ' + name);
    return new Vector3().setFromMatrixPosition(rest);
  }

  private bindSegment(name: string, marker: Vector3, guide: Vector3): Segment {
    const at = this.position(name);
    const direction = marker.clone().sub(at);
    return { name, inverse: axisFrame(direction, guide, at).invert(), marker, length: direction.length() };
  }

  sync(sim: Pick<Simulation, 'rig' | 'body' | 'abilities' | 'pose' | 'limbs' | 'time' | 'profile'>, effort?: CharacterEffort): void {
    const { rig, body } = sim;
    if (this.lastTime !== undefined && sim.time < this.lastTime) this.guides.clear();
    const dt = this.lastTime === undefined ? 0 : clamp(sim.time - this.lastTime, 0, .10);
    this.lastTime = sim.time;
    const bodyFrame = frame(sim.pose, body);
    const bodyScale = body.heightCm / 175;
    // The asset faces +Z in bind pose. The climber faces into the wall.
    const x = point(bodyFrame.right).negate(), y = point(bodyFrame.up);
    const z = new Vector3().crossVectors(x, y).normalize();
    const pelvis = point(rig.pelvis), chest = point(rig.chest);
    const inhale = effort ? Math.sin(effort.now * (.0036 + .003 * effort.feedback.breath)) * effort.feedback.torso * effort.gain * .024 : 0;
    const bodyMatrix = new Matrix4().makeBasis(x.clone().multiplyScalar(body.shoulderWidthCm / 36.6),
      y.clone().multiplyScalar(pelvis.distanceTo(chest) / this.restTorsoLength), z.clone().multiplyScalar(bodyScale * (1 + inhale)));
    bodyMatrix.setPosition(pelvis.clone().sub(this.pelvis.clone().applyMatrix4(bodyMatrix)));
    const ribTurn = sim.pose.torsoTurn ?? 0;
    const hipRight = point(bodyFrame.hipRight).negate();
    const torsoMatrix = (fraction: number): Matrix4 => {
      if (!ribTurn || fraction >= 1) return bodyMatrix;
      const right = projectedGuide(hipRight.clone().lerp(x, clamp(fraction, 0, 1)), y, x);
      const front = new Vector3().crossVectors(right, y);
      const matrix = new Matrix4().makeBasis(right.multiplyScalar(body.shoulderWidthCm / 36.6),
        y.clone().multiplyScalar(pelvis.distanceTo(chest) / this.restTorsoLength), front.multiplyScalar(bodyScale * (1 + inhale)));
      return matrix.setPosition(pelvis.clone().sub(this.pelvis.clone().applyMatrix4(matrix)));
    };
    this.transforms.clear();
    this.transforms.set('Root', torsoMatrix(0));
    for (const { name, fraction } of this.torso) {
      const matrix = torsoMatrix(fraction);
      const target = this.position(name).applyMatrix4(matrix);
      if (name.startsWith('Shoulder')) {
        const limb = rig.limbs[name.endsWith('L') ? 'leftHand' : 'rightHand'];
        target.lerp(point(limb.root), .36);
      }
      if (fraction > 1 && name === 'Neck') target.copy(chest).lerp(point(rig.head), .24);
      const transform = matrix.clone();
      const rotated = this.position(name).applyMatrix4(matrix);
      transform.setPosition(new Vector3().setFromMatrixPosition(matrix).add(target.sub(rotated)));
      this.transforms.set(name, transform);
    }
    const headAxis = point(rig.head).sub(chest).normalize();
    const headX = x.clone().addScaledVector(headAxis, -x.dot(headAxis)).normalize();
    const headZ = new Vector3().crossVectors(headX, headAxis).normalize();
    const headMatrix = new Matrix4().makeBasis(headX.multiplyScalar(bodyScale), headAxis.multiplyScalar(bodyScale), headZ.multiplyScalar(bodyScale));
    headMatrix.setPosition(point(rig.head).sub(this.headCenter.clone().applyMatrix4(headMatrix)));
    this.transforms.set('Head', headMatrix);

    for (const [limb, binding] of this.chains) {
      const arm = limb.endsWith('Hand');
      const solution = rig.limbs[limb];
      const root = point(solution.root), joint = point(solution.joint), wrist = point(solution.wrist), end = point(solution.end);
      const upper = joint.clone().sub(root), lower = wrist.clone().sub(joint);
      const bend = new Vector3().crossVectors(upper, lower);
      if (bend.lengthSq() < distanceFloor ** 2) {
        if (arm) bend.copy(z);
        else bend.crossVectors(point(chainFor(body, sim.abilities, sim.pose, limb, bodyFrame).bend), upper);
      }
      bend.normalize();
      const terminal = end.clone().sub(wrist);
      // The knee and shin face into the flexion plane. Its normal points out to the side.
      const shiver = arm && effort ? Math.sin(effort.now * .055 + (limb === 'leftHand' ? 0 : 1.9)) * effort.feedback.tremor[limb] * effort.gain * .085 : 0;
      const armFront = bend.clone().multiplyScalar(-side(limb));
      const upperFront = arm ? armFront.clone().applyAxisAngle(upper.clone().normalize(), shiver * .55) : new Vector3().crossVectors(upper, bend).normalize();
      const lowerFront = arm ? armFront.clone().applyAxisAngle(lower.clone().normalize(), shiver) : new Vector3().crossVectors(lower, bend).normalize();
      const axis = terminal.clone().normalize();
      const neutral = projectedGuide(new Vector3().crossVectors(lower, bend), axis, y);
      const contact = sim.limbs[limb].contact;
      const face = contact && gripGuide(contact, arm);
      const facing = face ? Math.sqrt(Math.max(0, 1 - face.dot(axis) ** 2)) : 0;
      const influence = clamp((facing - .18) / .46, 0, 1);
      const context = { limb, action: 'joint' as const, holdType: contact?.hold.type, gripMode: contact?.placement?.gripMode };
      const flexibility = growthFraction(readAbility(sim.profile, 'Flexibility', context), 'Flexibility');
      const range = rad((arm ? rollLimits.hand : rollLimits.foot) + 21 * flexibility);
      const target = face ? rollToward(neutral, projectedGuide(face, axis), axis, range, influence) : neutral;
      const previous = this.guides.get(limb);
      const control = performanceRating(readAbility(sim.profile, 'Coordination', context), 'Coordination');
      const transported = previous && previous.dorsal.clone().applyQuaternion(new Quaternion().setFromUnitVectors(previous.axis, axis));
      const guide = transported ? rollToward(transported.normalize(), target, axis, rad(rollLimits.degreesPerSecond * (.85 + control / 400) * dt)) : target;
      this.guides.set(limb, { axis, dorsal: guide });
      this.drive(binding.upper, root, upper, upperFront, bodyScale);
      this.drive(binding.lower, joint, lower, lowerFront, bodyScale);
      this.drive(binding.terminal, wrist, terminal, guide, arm ? body.handWidthCm / 8.6 : body.footWidthCm / 9.6);
      const matrix = this.transforms.get(binding.terminal.name)!;
      this.endpoints.set(limb, binding.terminal.marker.clone().applyMatrix4(matrix));
      if (binding.palm) this.palms.set(limb, binding.palm.clone().applyMatrix4(matrix));
    }
    for (const bone of this.bones) {
      const parent = bone.parent?.name ?? '';
      const transform = this.transforms.get(bone.name) ?? this.transforms.get(parent) ?? bodyMatrix;
      this.transforms.set(bone.name, transform);
      bone.matrixWorld.multiplyMatrices(transform, this.rest.get(bone.name)!);
    }
  }

  private drive(segment: Segment, at: Vector3, direction: Vector3, guide: Vector3, width: number): void {
    const frame = axisFrame(direction, guide, at, direction.length() / Math.max(distanceFloor, segment.length), width);
    this.transforms.set(segment.name, frame.multiply(segment.inverse));
  }
}
