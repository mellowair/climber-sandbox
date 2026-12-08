import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Bone, Camera, Matrix4, SkinnedMesh, Vector3 } from 'three';
import type { Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CharacterRig } from '../src/character-rig.ts';
import { syncCharacterCamera } from '../src/character-renderer.ts';
import { LIMBS } from '../src/model.ts';
import { FOLDED_ROUTE } from '../src/route-data.ts';
import { Simulation } from '../src/simulation.ts';
import { WallProjection } from '../src/wall-projection.ts';
import { trainingLab } from '../src/training-lab.ts';
import { panelContact } from '../src/holds.ts';
import { add, distance, rad, v } from '../src/math.ts';
import { StrainFeedback } from '../src/strain-feedback.ts';
import { DEFAULT_ABILITIES, DEFAULT_BODY, MASS } from '../src/config.ts';
import { createBody } from '../src/body-profile.ts';
import { abilityPreset, rigAbilities } from '../src/support-profile.ts';
import { chainFor, solveSkeleton } from '../src/rig.ts';
import { isHand, limbMap } from '../src/model.ts';
import { checkPose } from '../src/pose-solver.ts';

async function character() {
  const buffer = await readFile(new URL('../public/models/quaternius-adventurer.glb', import.meta.url));
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(buffer).buffer, '');
  assert.equal(animations.length, 0);
  return { scene, binding: new CharacterRig(scene) };
}

function meshSection(root: Object3D, height: number) {
  const meshes: SkinnedMesh[] = [];
  root.traverse((part) => { if (part instanceof SkinnedMesh) meshes.push(part); });
  const bounds = { left: Infinity, right: -Infinity, back: Infinity, front: -Infinity };
  for (const mesh of meshes) {
    const index = mesh.geometry.index!, positions = mesh.geometry.getAttribute('position');
    const vertex = new Vector3(), next = new Vector3();
    for (let i = 0; i < index.count; i += 3) for (let edge = 0; edge < 3; edge++) {
      vertex.fromBufferAttribute(positions, index.getX(i + edge)).applyMatrix4(mesh.matrixWorld);
      next.fromBufferAttribute(positions, index.getX(i + (edge + 1) % 3)).applyMatrix4(mesh.matrixWorld);
      if ((vertex.y - height) * (next.y - height) >= 0) continue;
      vertex.lerp(next, (height - vertex.y) / (next.y - vertex.y));
      bounds.left = Math.min(bounds.left, vertex.x);
      bounds.right = Math.max(bounds.right, vertex.x);
      bounds.back = Math.min(bounds.back, vertex.z);
      bounds.front = Math.max(bounds.front, vertex.z);
    }
  }
  return { width: bounds.right - bounds.left, depth: bounds.front - bounds.back };
}

test('the indoor climber has continuous hip, thigh and torso silhouettes in bind space', async () => {
  const { scene } = await character();
  const legs = scene.getObjectByName('Adventurer_Legs')!;
  const hips = meshSection(legs, 1.04), thighs = meshSection(legs, .86);
  assert.ok(hips.width > thighs.width * .94, 'hip crest should blend into the thigh envelope');
  assert.ok(hips.depth > thighs.depth * 1.25, 'the seat needs more depth than a thigh cuff');

  const shirt = scene.getObjectByName('Adventurer_Body')!;
  const waist = meshSection(shirt, 1.16), ribs = meshSection(shirt, 1.33);
  assert.ok(waist.width > .23 && ribs.width > .25 && ribs.depth > .175);
  assert.ok(ribs.width > waist.width && hips.width > ribs.width);
});

test('body height and arm span retarget the visible skeleton to the changed IK dimensions', async () => {
  const sim = new Simulation(FOLDED_ROUTE);
  const { scene, binding } = await character();
  const arm = ['UpperArmR', 'LowerArmR', 'HandR'].map((name) => scene.getObjectByName(name) as Bone);
  const armLength = () => worldPosition(arm[0]).distanceTo(worldPosition(arm[1])) + worldPosition(arm[1]).distanceTo(worldPosition(arm[2]));
  const torsoLength = () => worldPosition(scene.getObjectByName('Hips') as Bone).distanceTo(worldPosition(scene.getObjectByName('Chest') as Bone));
  const measure = () => {
    binding.sync(sim);
    verifyEndpoints(sim, binding);
    const { root, joint, wrist } = sim.rig.limbs.rightHand;
    assert.ok(Math.abs(armLength() - distance(root, joint) - distance(joint, wrist)) < 1e-6);
    return { arm: armLength(), torso: torsoLength() };
  };
  const standard = measure();
  assert.ok(sim.reset(createBody(175, { armSpanCm: 185 })));
  const longArms = measure();
  assert.ok(longArms.arm > standard.arm + .045);
  assert.ok(Math.abs(longArms.torso - standard.torso) < 1e-6);
  assert.ok(sim.reset(createBody(190)));
  assert.ok(measure().torso > standard.torso * 1.05);
});

test('the shipped skin follows four exact render anchors without mutating the Folded starting state', async () => {
  const sim = new Simulation(FOLDED_ROUTE);
  const state = JSON.stringify([sim.rig, sim.anchors(), sim.support]);
  const { binding, scene } = await character();
  binding.sync(sim);
  assert.equal(JSON.stringify([sim.rig, sim.anchors(), sim.support]), state);
  verifyEndpoints(sim, binding);
  const effort = new StrainFeedback();
  effort.torso = effort.breath = effort.tremor.rightHand = 1;
  binding.sync(sim, { feedback: effort, gain: 1, now: 170 });
  verifyEndpoints(sim, binding);
  assert.equal(JSON.stringify([sim.rig, sim.anchors(), sim.support]), state);
  let triangles = 0;
  scene.traverse((part) => {
    if (!(part instanceof SkinnedMesh)) return;
    triangles += part.geometry.index!.count / 3;
    const vertices = part.geometry.getAttribute('position').count;
    for (let i = 0; i < vertices; i++) {
      const world = part.getVertexPosition(i, new Vector3()).applyMatrix4(part.matrixWorld);
      assert.ok([world.x, world.y, world.z].every(Number.isFinite), part.name);
    }
  });
  assert.equal(triangles, 4872);
  const materials: string[] = [];
  scene.getObjectByName('Adventurer_Body')!.traverse((part) => { if (part instanceof SkinnedMesh && !Array.isArray(part.material)) materials.push(part.material.name); });
  assert.ok(!materials.includes('Gold'));
});

test('the same bind mapping holds through live Dyno, catch, swing and settled hang poses', async () => {
  const sim = new Simulation(trainingLab('dyno-hang')!);
  const { binding, scene } = await character();
  const checkLegs = legOrientationCheck(scene);
  const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const contact = panelContact(volume, volume.hold.position, 'rightHand')!;
  assert.ok(sim.execute({ limb: 'rightHand', force: 1, charge: 1, adjust: false,
    direction: v(0, 1),
    mode: 'DynamicMove', target: { holdId: volume.id, point: contact.point } }), sim.notice.text);
  const states = new Set<string>();
  for (let i = 0; i < 100; i++) {
    sim.stepPose();
    binding.sync(sim);
    verifyEndpoints(sim, binding);
    checkLegs(sim);
    states.add(sim.bodyState);
  }
  assert.ok(states.has('DynamicExecuting') || states.has('Airborne'));
  assert.ok(states.has('Swinging') || states.has('RelaxedHang'), [...states].join('/'));
});

test('the kneecap and shin face the bend through the Folded start and a hip turn', async () => {
  const sim = new Simulation(FOLDED_ROUTE);
  const { binding, scene } = await character();
  const checkLegs = legOrientationCheck(scene);
  const anchors = sim.anchors();
  binding.sync(sim);
  checkLegs(sim);
  assert.ok(sim.shiftBody(v(0, 0, .015), 0, 0, Math.PI / 36));
  binding.sync(sim);
  checkLegs(sim);
  verifyEndpoints(sim, binding);
  assert.deepEqual(sim.anchors(), anchors);
});

test('both planted knees face the slab at the Folded start, with no movement of their contact anchors', async () => {
  const sim = new Simulation(FOLDED_ROUTE);
  const { scene, binding } = await character();
  const checkLegs = legOrientationCheck(scene);
  const anchors = sim.anchors();
  for (let t = 0; t < 15; t++) {
    sim.stepPose();
    binding.sync(sim);
    checkLegs(sim);
    for (const id of ['leftFoot', 'rightFoot'] as const) {
      const { root, joint, wrist } = sim.rig.limbs[id];
      const thigh = worldVector(joint).sub(worldVector(root)), shin = worldVector(wrist).sub(worldVector(joint));
      const kneeFront = shin.clone().cross(thigh.cross(shin)).normalize();
      assert.ok(kneeFront.dot(worldVector(sim.inputPanel(id)!.normal)) < -.85, id);
    }
    assert.deepEqual(sim.anchors(), anchors);
    assert.ok(sim.checkCurrentPose().feasible);
    verifyEndpoints(sim, binding);
  }
});

test('both palms track their real contact face without a half turn at the old surface threshold', async () => {
  const sim = new Simulation(FOLDED_ROUTE);
  const { scene, binding } = await character();
  for (const [id, suffix] of [['rightHand', 'R'], ['leftHand', 'L']] as const) {
    const { root, joint, wrist, end } = sim.rig.limbs[id];
    const axis = worldVector(end).sub(worldVector(wrist)).normalize();
    const tangent = worldVector(joint).sub(worldVector(root)).cross(worldVector(wrist).sub(worldVector(joint))).normalize().negate();
    const original = sim.limbs[id].contact!;
    const hand = scene.getObjectByName('Hand' + suffix)!;
    const readDorsal = () => {
      const across = new Vector3().setFromMatrixPosition(scene.getObjectByName('Index1' + suffix)!.matrixWorld)
        .sub(new Vector3().setFromMatrixPosition(scene.getObjectByName('Pinky1' + suffix)!.matrixWorld));
      return axis.clone().cross(across).normalize().multiplyScalar(suffix === 'L' ? -1 : 1);
    };
    const sample = (along: number) => {
      const normal = axis.clone().multiplyScalar(along).addScaledVector(tangent, Math.sqrt(1 - along ** 2));
      sim.limbs[id].contact = { ...original, normal: v(normal.x, normal.y, normal.z) };
      sim.time += 1 / 30;
      binding.sync(sim);
      return readDorsal();
    };
    const before = sample(.8499);
    const after = sample(.8501);
    assert.ok(before.angleTo(after) < rad(15));
    assert.ok(hand.matrixWorld.determinant() > 0);
    verifyEndpoints(sim, binding);
  }
});

test('each climbing shoe rolls its sole to a changed support face while the ankle and toe anchors stay exact', async () => {
  const sim = new Simulation(trainingLab('vertical')!);
  const { scene, binding } = await character();
  const shoes = (['leftFoot', 'rightFoot'] as const).map((id) => {
    const shoe = scene.getObjectByName(id === 'leftFoot' ? 'FootL' : 'FootR')!;
    const restInverse = shoe.matrixWorld.clone().invert();
    return { id, read: () => new Vector3(0, 1, 0).transformDirection(new Matrix4().multiplyMatrices(shoe.matrixWorld, restInverse)) };
  });
  binding.sync(sim);
  for (const { id, read } of shoes) {
    const { wrist, end } = sim.rig.limbs[id];
    const axis = worldVector(end).sub(worldVector(wrist)).normalize();
    const before = read();
    const face = before.clone().addScaledVector(axis, -before.dot(axis)).normalize().applyAxisAngle(axis, rad(36));
    sim.limbs[id].contact = { ...sim.limbs[id].contact!, supportNormal: v(face.x, face.y, face.z) };
    for (let i = 0; i < 28; i++) { sim.time += 1 / 30; binding.sync(sim); }
    assert.ok(before.angleTo(read()) > rad(16), id);
    assert.ok(read().dot(face) > .93, id);
    verifyEndpoints(sim, binding);
  }
});

test('the shipped mesh retains finite skinning and exact anchors in superhuman high-step and folded-ankle poses', async () => {
  const sim = new Simulation(trainingLab('reach-0')!);
  const body = DEFAULT_BODY;
  const abilities = rigAbilities(abilityPreset('superFlex'), DEFAULT_ABILITIES);
  const pose = { pelvis: v(0, 1.4, .62), lean: 0, pitch: .1 };
  const free = limbMap((id) => {
    const side = id.startsWith('left') ? -1 : 1;
    return add(chainFor(body, DEFAULT_ABILITIES, pose, id).anchor, isHand(id) ? v(side * .3, .35) : v(side * .26, -.48));
  });
  const previous = solveSkeleton(body, DEFAULT_ABILITIES, pose, free, undefined, MASS, sim.wallPanels);
  const { scene, binding } = await character();
  for (const target of [v(-.4, 2.075, .36), v(.025, 1.38, .61)]) {
    const { rig, feasible } = checkPose({ current: pose, previous, body, abilities, anchors: {}, free, goals: { rightFoot: target },
      mass: MASS, panels: sim.wallPanels, volumes: sim.holdVolumes, bounds: sim.wall.bounds }, pose);
    assert.ok(feasible);
    binding.sync({ ...sim, rig, body, abilities, pose });
    verifyEndpoints({ rig }, binding);
    scene.traverse((part) => {
      if (!(part instanceof SkinnedMesh)) return;
      const positions = part.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        const vertex = part.getVertexPosition(i, new Vector3()).applyMatrix4(part.matrixWorld);
        assert.ok([vertex.x, vertex.y, vertex.z].every(Number.isFinite));
        assert.ok(vertex.distanceTo(worldVector(pose.pelvis)) < 1.6, part.name);
      }
      if (!part.name.includes('_Legs') || Array.isArray(part.material) || part.material.name !== 'Brown_02') return;
      const triangles = part.geometry.index!;
      for (let i = 0; i < triangles.count; i += 3) {
        const [a, b, c] = [0, 1, 2].map((offset) => part.getVertexPosition(triangles.getX(i + offset), new Vector3()).applyMatrix4(part.matrixWorld));
        assert.ok(Math.max(a.distanceTo(b), a.distanceTo(c), b.distanceTo(c)) < .24, 'hip skin triangle stretches beyond its garment');
      }
    });
  }
});

const worldVector = ({ x, y, z }: { x: number; y: number; z: number }) => new Vector3(x, y, z);
const worldPosition = (bone: Bone) => new Vector3().setFromMatrixPosition(bone.matrixWorld);
function legOrientationCheck(scene: Object3D) {
  const legs = (['leftFoot', 'rightFoot'] as const).map((limb) => {
    const suffix = limb === 'leftFoot' ? 'L' : 'R';
    const [thigh, shin, shoe] = ['UpperLeg', 'LowerLeg', 'Foot'].map(name => {
      const bone = scene.getObjectByName(name + suffix);
      assert.ok(bone instanceof Bone);
      return bone;
    });
    const sample = (bone: Bone, end: Vector3, front: Vector3) => {
      const axis = end.sub(worldPosition(bone)).normalize();
      const local = front.addScaledVector(axis, -front.dot(axis)).transformDirection(bone.matrixWorld.clone().invert());
      return () => local.clone().transformDirection(bone.matrixWorld);
    };
    return { limb, bones: [thigh, shin, shoe],
      fronts: [sample(thigh, worldPosition(shin), new Vector3(0, 0, 1)),
        sample(shin, worldPosition(shoe), new Vector3(0, 0, 1))] };
  });
  return (sim: Simulation) => {
    for (const { limb, bones, fronts } of legs) {
      const { root, joint, wrist } = sim.rig.limbs[limb];
      const thigh = worldVector(joint).sub(worldVector(root)).normalize();
      const shin = worldVector(wrist).sub(worldVector(joint)).normalize();
      const alignment = thigh.dot(shin);
      const shinFront = thigh.clone().addScaledVector(shin, -alignment).normalize();
      const thighFront = thigh.clone().multiplyScalar(alignment).sub(shin).normalize();
      const expected = [thighFront, shinFront];
      for (const [index, p] of [root, joint, wrist].entries()) {
        assert.ok(worldPosition(bones[index]).distanceTo(worldVector(p)) < 1e-6, bones[index].name + ' position');
        if (index < expected.length) assert.ok(fronts[index]().dot(expected[index]) > .999, bones[index].name + ' front rotated off the bend plane');
      }
    }
  };
}

function verifyEndpoints(sim: Pick<Simulation, 'rig'>, binding: CharacterRig) {
  for (const limb of LIMBS) {
    const { x, y, z } = sim.rig.limbs[limb].end;
    assert.ok(binding.endpoints.get(limb)!.distanceTo(new Vector3(x, y, z)) < 1e-6);
  }
}

test('WebGL and Canvas project the same world position in orthographic and perspective modes', () => {
  const stage = { width: 932, height: 430, center: { x: .12, y: 2.65 }, scale: 185 };
  for (const mode of ['orthographic', 'perspective'] as const) for (const yaw of [-38, 35]) {
    const projection = new WallProjection(0, { yaw, pitch: 18, mode, distance: 9 }, v(.15, 4, .62));
    const camera = new Camera();
    syncCharacterCamera(camera, projection, stage);
    for (const p of [v(), v(1, 4, .9), v(-.5, 2, .3)]) {
      const ndc = new Vector3(p.x, p.y, p.z).project(camera);
      const flat = projection.project(p);
      assert.ok(Math.abs(ndc.x - (flat.x - stage.center.x) * stage.scale * 2 / stage.width) < 1e-9, mode);
      assert.ok(Math.abs(ndc.y - (flat.y - stage.center.y) * stage.scale * 2 / stage.height) < 1e-9, mode);
    }
  }
});
