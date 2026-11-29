import { Camera } from './camera.ts';
import { positionQuality } from './holds.ts';
import { clamp, length, unit } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand, LIMBS } from './model.ts';
import { gravityDirection } from './wall-geometry.ts';
import type { HoldType, Limb, RouteData } from './model.ts';
import type { Bone, Skeleton } from './rig.ts';
import type { Preview, Simulation } from './simulation.ts';
import { routeLandmarks } from './route-geometry.ts';
import type { HoldVolume } from './route-geometry.ts';

const OUTLINE = '#26383a';
const TEXTURE = { width: 360, height: 292 };
export const LIMB_COLOR: Record<Limb, string> = { leftHand: '#e99581', rightHand: '#f0bd68', leftFoot: '#91b4dd', rightFoot: '#a0c79b' };
const PALETTE: Record<HoldType, [string, string, string]> = {
  Jug: ['#4c775f', '#6f9b78', '#9dbc8d'], Crimp: ['#a2513c', '#c66c50', '#e79a66'],
  Sloper: ['#8a596c', '#a87686', '#c7989a'], Pinch: ['#4f636f', '#6a8794', '#99aeb1'],
  Pocket: ['#91653d', '#b28153', '#d6a46b'], Edge: ['#956743', '#b58e58', '#dab780'],
  Foothold: ['#496771', '#69899a', '#97b1b1'], Volume: ['#35434a', '#627779', '#a6bab3'],
};

type Layers = { image: CanvasImageSource; pivot: Vec2; offset?: Vec2; angleOffset?: number; layer?: number };
type Skin = Readonly<Record<string, Layers | undefined>>;
export type Overlays = { bones: boolean; targets: boolean; com: boolean; gravity: boolean; contacts: boolean; mass: boolean; range: boolean; quality?: boolean };

function pixelRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
}

function poly(ctx: CanvasRenderingContext2D, points: readonly Vec2[], color: string): void {
  ctx.beginPath();
  points.forEach((p, i) => i === 0 ? ctx.moveTo(Math.round(p.x), Math.round(p.y)) : ctx.lineTo(Math.round(p.x), Math.round(p.y)));
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function line(ctx: CanvasRenderingContext2D, a: Vec2, b: Vec2, width: number, color: string): void {
  let x = Math.round(a.x);
  let y = Math.round(a.y);
  const x1 = Math.round(b.x);
  const y1 = Math.round(b.y);
  const dx = Math.abs(x1 - x);
  const dy = -Math.abs(y1 - y);
  const sx = x < x1 ? 1 : -1;
  const sy = y < y1 ? 1 : -1;
  let error = dx + dy;
  while (true) {
    pixelRect(ctx, x - Math.floor(width / 2), y - Math.floor(width / 2), width, width, color);
    if (x === x1 && y === y1) break;
    const twice = error * 2;
    if (twice >= dy) { error += dy; x += sx; }
    if (twice <= dx) { error += dx; y += sy; }
  }
}

function label(ctx: CanvasRenderingContext2D, text: string, point: Vec2, color: string): void {
  ctx.font = 'bold 7px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, Math.round(point.x), Math.round(point.y));
}

export class Renderer {
  readonly camera: Camera;
  private ctx: CanvasRenderingContext2D;
  private background: HTMLCanvasElement;
  private qualityLayer: HTMLCanvasElement;
  private scale: number;
  private origin: Vec2;
  private canvas: HTMLCanvasElement;
  private skin: Skin;
  private readonly route: RouteData;

  constructor(canvas: HTMLCanvasElement, route: RouteData, volumes: readonly HoldVolume[], skin: Skin = {}) {
    this.canvas = canvas;
    this.skin = skin;
    this.route = route;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.ctx.imageSmoothingEnabled = false;
    this.camera = new Camera(route.bounds);
    const { minX, maxX, minY, maxY } = route.bounds;
    this.scale = Math.min((TEXTURE.width - 37) / (maxX - minX), (TEXTURE.height - 30) / (maxY - minY));
    this.origin = { x: TEXTURE.width / 2 - (minX + maxX) / 2 * this.scale, y: TEXTURE.height - 17 + minY * this.scale };
    this.background = document.createElement('canvas');
    this.background.width = TEXTURE.width;
    this.background.height = TEXTURE.height;
    this.qualityLayer = document.createElement('canvas');
    this.qualityLayer.width = TEXTURE.width;
    this.qualityLayer.height = TEXTURE.height;
    this.updateHolds(volumes);
    this.resize();
  }

  private project(point: Vec2): Vec2 { return { x: this.origin.x + point.x * this.scale, y: this.origin.y - point.y * this.scale }; }

  resize(): void {
    const box = this.canvas.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    const pixelSize = clamp(box.width / TEXTURE.width, 1, 2);
    const width = Math.round(box.width / pixelSize);
    const height = Math.round(box.height / pixelSize);
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.ctx.imageSmoothingEnabled = false;
    this.camera.resize(width, height);
  }

  track(rig: Skeleton, elapsed: number): void {
    const points = [rig.head, rig.pelvis, ...LIMBS.flatMap((id) => [rig.limbs[id].joint, rig.limbs[id].end])];
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    this.camera.update(elapsed, rig.centerOfMass, false, { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) });
  }

  unproject(clientX: number, clientY: number): Vec2 {
    const box = this.canvas.getBoundingClientRect();
    const x = (clientX - box.x) * this.canvas.width / box.width;
    const y = (clientY - box.y) * this.canvas.height / box.height;
    return this.camera.unproject({ x, y });
  }

  updateHolds(volumes: readonly HoldVolume[]): void {
    this.camera.setBounds(volumes.reduce((bounds, { bounds: hold }) => {
      return {
        minX: Math.min(bounds.minX, hold.minX), maxX: Math.max(bounds.maxX, hold.maxX),
        minY: Math.min(bounds.minY, hold.minY), maxY: Math.max(bounds.maxY, hold.maxY),
      };
    }, this.route.bounds));
    const layer = this.background.getContext('2d')!;
    this.wall(layer);
    const byDepth = [...volumes].sort((a, b) => a.hold.position.z - b.hold.position.z);
    for (const volume of byDepth) {
      const offset = 1 + volume.hold.position.z * this.scale * .33;
      poly(layer, volume.face.map((p) => { const at = this.project(p); return { x: at.x + offset * .7, y: at.y + offset }; }), '#806c57');
    }
    for (const volume of byDepth) this.hold(layer, volume);
    const quality = this.qualityLayer.getContext('2d')!;
    quality.clearRect(0, 0, this.qualityLayer.width, this.qualityLayer.height);
    for (const { hold } of volumes) {
      const center = this.project(hold.position);
      const extent = Math.ceil(Math.hypot(hold.effective.x, hold.effective.y) * this.scale);
      for (let dy = -extent; dy <= extent; dy += 2) {
        for (let dx = -extent; dx <= extent; dx += 2) {
          const sample = positionQuality(hold, { x: hold.position.x + dx / this.scale, y: hold.position.y - dy / this.scale });
          if (sample === null) continue;
          quality.globalAlpha = 0.44;
          pixelRect(quality, center.x + dx, center.y + dy, 2, 2, sample > .7 ? '#b6dc70' : sample > .4 ? '#f5d276' : '#df8c55');
        }
      }
    }
    quality.globalAlpha = 1;
  }

  draw(sim: Simulation, selected: Limb, aim: Preview | null, view: Overlays, overview = false): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#655e50';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const pivot = this.camera.project({ x: 0, y: 0 });
    const ratio = this.camera.scale / this.scale;
    ctx.save();
    ctx.translate(pivot.x - this.origin.x * ratio, pivot.y - this.origin.y * ratio);
    ctx.scale(ratio, ratio);
    ctx.drawImage(this.background, 0, 0);
    if (overview) {
      const landmarks = routeLandmarks(this.route);
      for (const { hold } of sim.holdVolumes) {
        const mark = landmarks.get(hold.id);
        if (!mark) continue;
        const p = this.project(hold.position);
        ctx.strokeStyle = mark === 'start' ? '#b9ffd0' : '#ffd887';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.hypot(hold.size.x, hold.size.y) * this.scale + 3, 0, 2 * Math.PI);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    if (view.quality) ctx.drawImage(this.qualityLayer, 0, 0);
    this.drawActor(sim.rig, view.bones);
    if (view.contacts) {
      const fixed = Object.values(sim.anchors()).map((point) => this.project(point));
      for (const [i, from] of fixed.entries()) {
        for (const to of fixed.slice(i + 1)) line(ctx, from, to, 1, '#507555');
        pixelRect(ctx, from.x - 3, from.y - 3, 7, 7, '#c6d591');
      }
    }
    for (const id of LIMBS) {
      const state = sim.limbs[id];
      const p = this.project(sim.rig.limbs[id].end);
      const color = state.phase === 'Slipping' ? '#f45342' : LIMB_COLOR[id];
      if ((aim && id === selected && this.camera.mode === 'follow') || state.phase === 'Slipping') {
        pixelRect(ctx, p.x - 5, p.y - 5, 10, 1, color);
        pixelRect(ctx, p.x - 5, p.y + 4, 10, 1, color);
        pixelRect(ctx, p.x - 5, p.y - 4, 1, 8, color);
        pixelRect(ctx, p.x + 4, p.y - 4, 1, 8, color);
      }
      if (state.contact) pixelRect(ctx, p.x - 1, p.y - 1, 3, 3, color);
      if (view.targets) {
        const target = this.project(sim.motion?.trajectories.find((item) => item.id === id)?.to ?? state.contact?.point ?? state.point);
        if (Math.hypot(target.x - p.x, target.y - p.y) > 2) {
          pixelRect(ctx, target.x - 3, target.y, 7, 1, color);
          pixelRect(ctx, target.x, target.y - 3, 1, 7, color);
        }
      }
    }
    if (aim && this.camera.mode === 'follow' && sim.phase === 'Climbing') this.drawAim(aim, selected, view);
    else if (view.bones && view.range) {
      const { root, maxReach, end } = sim.rig.limbs[selected];
      const { x, y } = this.project(root);
      const radius = Math.sqrt(Math.max(0, maxReach ** 2 - (root.z - end.z) ** 2)) * this.scale;
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = '#41685e';
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.stroke();
      ctx.restore();
    }
    if (view.mass) for (const part of sim.rig.massPoints) {
      const { x, y } = this.project(part.position);
      pixelRect(ctx, x - 1, y - 1, 3, 3, '#e9ab69');
    }
    if (view.com) {
      const mass = this.project(sim.rig.centerOfMass);
      pixelRect(ctx, mass.x - 5, mass.y, 11, 1, OUTLINE);
      pixelRect(ctx, mass.x, mass.y - 5, 1, 11, OUTLINE);
      pixelRect(ctx, mass.x - 1, mass.y - 1, 3, 3, '#d9de86');
    }
    ctx.restore();
    if (view.gravity) {
      this.arrow({ x: 27, y: this.canvas.height - 52 }, gravityDirection(sim.wallAngle), 24, '#b64e3b');
      label(ctx, 'G', { x: 18, y: this.canvas.height - 54 }, '#3a3128');
    }
  }

  private arrow(at: Vec2, direction: Vec3, size: number, color: string): void {
    if (length(direction) < 0.001) return;
    const ctx = this.ctx;
    const normal = unit(direction);
    const screen = { x: normal.x, y: -normal.y };
    const tip = { x: at.x + screen.x * size, y: at.y + screen.y * size };
    const xy = Math.hypot(screen.x, screen.y);
    if (xy > 0.15) {
      const dx = screen.x / xy;
      const dy = screen.y / xy;
      line(ctx, at, tip, 1, color);
      line(ctx, tip, { x: tip.x - dx * 5 + dy * 3, y: tip.y - dy * 5 - dx * 3 }, 1, color);
      line(ctx, tip, { x: tip.x - dx * 5 - dy * 3, y: tip.y - dy * 5 + dx * 3 }, 1, color);
    }
    if (Math.abs(normal.z) > 0.3) label(ctx, normal.z > 0 ? '+Z' : '−Z', { x: tip.x + 7, y: tip.y - 5 }, color);
  }

  private wall(ctx: CanvasRenderingContext2D): void {
    pixelRect(ctx, 0, 0, TEXTURE.width, TEXTURE.height, '#af9779');
    const panel = (xy: number[][], color: string) => poly(ctx, xy.map(([x, y]) => ({ x, y })), color);
    panel([[0, 0], [101, 27], [105, 204], [42, 273], [0, 273]], '#aa8d72');
    panel([[0, 0], [190, 0], [221, 24], [142, 57], [101, 27]], '#d0b491');
    panel([[101, 27], [142, 57], [221, 24], [296, 57], [274, 188], [219, 270], [42, 274], [105, 204]], '#c6ac88');
    panel([[190, 0], [326, 0], [360, 35], [296, 57], [221, 24]], '#b99b79');
    panel([[360, 35], [360, 273], [219, 270], [274, 188], [296, 57]], '#a68c71');
    panel([[105, 204], [162, 219], [180, 275], [42, 274]], '#bea181');
    for (let y = 24; y < 261; y += 18) {
      for (let x = 15; x < 352; x += 18) {
        const offset = y % 4 ? 0 : 6;
        pixelRect(ctx, x + offset, y, 1, 1, '#98806b');
        pixelRect(ctx, x + offset, y + 1, 1, 1, '#d4b996');
      }
    }
    let seed = 119;
    for (let i = 0; i < 910; i++) {
      seed = seed * 16807 % 2147483647;
      const x = seed % 359;
      seed = seed * 16807 % 2147483647;
      const y = 8 + seed % 262;
      ctx.globalAlpha = 0.42;
      pixelRect(ctx, x, y, i % 3 + 1, 1, i % 5 ? '#e0c59d' : '#9c846e');
    }
    ctx.globalAlpha = 1;
    pixelRect(ctx, 0, 0, 360, 4, '#6a6a55');
    pixelRect(ctx, 0, 4, 360, 2, '#8d8165');
    pixelRect(ctx, 0, 272, 360, 4, '#534f43');
    pixelRect(ctx, 0, 276, 360, 11, '#637b6e');
    pixelRect(ctx, 0, 277, 360, 1, '#92a181');
    pixelRect(ctx, 0, 287, 360, 5, '#4f6e62');
    for (let x = 22; x < 360; x += 51) pixelRect(ctx, x, 279, 1, 8, '#4d685a');
  }

  private hold(ctx: CanvasRenderingContext2D, volume: HoldVolume): void {
    const { hold, face, base, depth } = volume;
    const center = this.project(hold.position);
    const [dark, mid, light] = PALETTE[hold.type];
    const top = face.map((p) => this.project(p));
    const under = base.map((p) => {
      const at = this.project(p);
      return { x: at.x + depth * this.scale * .28, y: at.y + depth * this.scale * .43 };
    });
    poly(ctx, under, dark);
    for (let i = 0; i < top.length; i++) {
      const j = (i + 1) % top.length;
      poly(ctx, [top[i], top[j], under[j], under[i]], dark);
    }
    poly(ctx, top, mid);
    if (hold.type === 'Volume') {
      for (let i = 0; i < top.length; i++) {
        const j = (i + 1) % top.length;
        poly(ctx, [top[i], top[j], center], i % 2 ? dark : mid);
        if (i % 2 === 0) line(ctx, top[i], center, 1, light);
      }
    } else {
      const highest = top.reduce((best, p) => p.y < best.y ? p : best, top[0]);
      line(ctx, highest, { x: highest.x + (center.x - highest.x) * .7, y: highest.y + (center.y - highest.y) * .45 }, 1, light);
    }
    pixelRect(ctx, center.x, center.y + 1, hold.type === 'Pocket' ? 3 : 1, hold.type === 'Pocket' ? 3 : 1, dark);
    if (hold.match) pixelRect(ctx, center.x - 7, center.y, 2, 2, '#eed599');
    label(ctx, hold.id, { x: center.x, y: Math.max(...under.map((p) => p.y)) + 4 }, '#5a4f3e');
  }

  private drawAim(aim: Preview, id: Limb, view: Overlays): void {
    const ctx = this.ctx;
    const pivot = this.project(aim.fromRoot);
    const origin = this.project(aim.origin);
    const end = this.project(aim.target);
    const color = aim.pose ? '#4e703e' : '#ad583a';
    ctx.save();
    ctx.strokeStyle = aim.pose ? '#607e536f' : '#824a3e76';
    ctx.setLineDash([3, 4]);
    if (view.range) {
      ctx.beginPath();
      ctx.arc(pivot.x, pivot.y, aim.projectedRange * this.scale, 0, 2 * Math.PI);
      ctx.stroke();
    }
    if (view.targets) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(origin.x, origin.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
    }
    ctx.restore();
    if (!view.targets) return;
    if (aim.obstacle) {
      const p = this.project(aim.obstacle.point);
      pixelRect(ctx, p.x - 5, p.y - 5, 11, 11, '#724537');
      label(ctx, aim.obstacle.holdId, { x: p.x, y: p.y - 12 }, '#603b2e');
      line(ctx, { x: p.x - 3, y: p.y - 3 }, { x: p.x + 3, y: p.y + 3 }, 1, '#ffd396');
      line(ctx, { x: p.x + 3, y: p.y - 3 }, { x: p.x - 3, y: p.y + 3 }, 1, '#ffd396');
    }
    if (aim.possibleContact) {
      const hold = aim.possibleContact.hold;
      const center = this.project(hold.position);
      const r = hold.size.x * this.scale + 5;
      pixelRect(ctx, center.x - r, center.y - 5, 2, 10, color);
      pixelRect(ctx, center.x + r, center.y - 5, 2, 10, color);
    }
    pixelRect(ctx, end.x - 4, end.y, 9, 1, color);
    pixelRect(ctx, end.x, end.y - 4, 1, 9, color);
    pixelRect(ctx, end.x - 1, end.y - 1, 3, 3, LIMB_COLOR[id]);
  }

  private drawActor(rig: Skeleton, bones: boolean): void {
    const ctx = this.ctx;
    const chest = this.project(rig.chest);
    const pelvis = this.project(rig.pelvis);
    const head = this.project(rig.head);
    const attire: Record<string, [number, string]> = {};
    for (const id of LIMBS) {
      const hand = isHand(id);
      attire[`${id}Upper`] = hand ? [9, '#b46849'] : [12, '#40595e'];
      attire[`${id}Lower`] = hand ? [8, '#cc9467'] : [9, '#567174'];
      attire[`${id}End`] = hand ? [8, '#e6b580'] : [8, '#394e50'];
    }
    const order = [...LIMBS.map((id) => `${id}Upper`), ...LIMBS.map((id) => `${id}Lower`), 'torso', 'pelvis', 'head', ...LIMBS.map((id) => `${id}End`)];
    const parts = order.map((id, layer) => ({ id, layer: this.skin[id]?.layer ?? layer })).sort((a, b) => a.layer - b.layer);
    ctx.globalAlpha = bones ? .53 : 1;
    for (const { id } of parts) {
      const bone = rig.bones[id];
      const sprite = this.skin[id];
      if (sprite) { this.drawSprite(bone, sprite); continue; }
      if (id === 'torso') {
        line(ctx, pelvis, chest, 31, OUTLINE);
        line(ctx, { x: pelvis.x, y: pelvis.y - 1 }, { x: chest.x, y: chest.y + 2 }, 26, '#a85e43');
        line(ctx, { x: pelvis.x, y: pelvis.y - 8 }, { x: chest.x - 1, y: chest.y + 3 }, 19, '#c7875d');
        line(ctx, { x: pelvis.x - 8, y: pelvis.y - 3 }, { x: chest.x - 9, y: chest.y - 2 }, 3, '#475849');
        line(ctx, { x: pelvis.x + 8, y: pelvis.y - 3 }, { x: chest.x + 9, y: chest.y - 2 }, 3, '#475849');
      } else if (id === 'pelvis') {
        pixelRect(ctx, pelvis.x - 16, pelvis.y - 4, 33, 14, OUTLINE);
        pixelRect(ctx, pelvis.x - 14, pelvis.y - 2, 29, 9, '#446260');
        pixelRect(ctx, pelvis.x - 14, pelvis.y - 1, 29, 2, '#dbb472');
        pixelRect(ctx, pelvis.x + 2, pelvis.y + 3, 8, 8, '#b28251');
        pixelRect(ctx, pelvis.x + 3, pelvis.y + 3, 6, 2, '#e8bc72');
      } else if (id === 'head') {
        const x = head.x - 20;
        const y = head.y - 14;
        pixelRect(ctx, x + 4, y, 32, 35, OUTLINE);
        pixelRect(ctx, x + 1, y + 5, 38, 25, OUTLINE);
        pixelRect(ctx, x + 5, y + 3, 30, 18, '#a07a46');
        pixelRect(ctx, x + 6, y + 4, 27, 12, '#d8a260');
        pixelRect(ctx, x + 7, y + 5, 24, 2, '#e8ba79');
        pixelRect(ctx, x + 4, y + 15, 33, 5, '#edc075');
        pixelRect(ctx, x + 7, y + 20, 26, 10, '#684c3c');
        pixelRect(ctx, x + 6, y + 22, 4, 7, '#d8a36c');
        pixelRect(ctx, x + 30, y + 22, 4, 7, '#d8a36c');
        pixelRect(ctx, x + 11, y + 29, 18, 5, '#b78053');
        pixelRect(ctx, x + 26, y + 8, 3, 2, '#f3d79c');
      } else {
        const [width, color] = attire[id];
        const a = this.project(bone.start);
        const b = this.project(bone.end);
        line(ctx, a, b, width, OUTLINE);
        line(ctx, a, b, width - 3, color);
      }
    }
    ctx.globalAlpha = 1;
    if (!bones) return;
    line(ctx, pelvis, head, 1, '#f9dc9b');
    for (const id of LIMBS) {
      const chain = rig.limbs[id];
      const points = [chain.root, chain.joint, chain.wrist, chain.end].map((p) => this.project(p));
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (i > 0) line(ctx, points[i - 1], p, 1, LIMB_COLOR[id]);
        pixelRect(ctx, p.x - 1, p.y - 1, 3, 3, '#e9e6b8');
      }
    }
  }

  private drawSprite(bone: Bone, sprite: Layers): void {
    const ctx = this.ctx;
    const p = this.project(bone.start);
    const end = this.project(bone.end);
    ctx.save();
    ctx.translate(Math.round(p.x), Math.round(p.y));
    ctx.rotate(Math.atan2(end.y - p.y, end.x - p.x) + (sprite.angleOffset ?? 0));
    ctx.drawImage(sprite.image, (sprite.offset?.x ?? 0) - sprite.pivot.x, (sprite.offset?.y ?? 0) - sprite.pivot.y);
    ctx.restore();
  }
}
