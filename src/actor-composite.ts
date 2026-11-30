import { ACTOR_OCCLUSION, bodyBlocksTarget, ClimbFade } from './climb-visibility.ts';
import type { ClimbDepth } from './climb-visibility.ts';
import { clamp, mix } from './math.ts';
import type { Vec3 } from './math.ts';
import { LIMBS } from './model.ts';
import type { Limb } from './model.ts';

export type ActorPart = { id: string; limb?: Limb; start: Vec3; end: Vec3; padding: number };
type Rect = { x: number; y: number; width: number; height: number };

function canvas(width: number, height: number) {
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  return surface;
}

export class ActorComposite {
  readonly fade = new ClimbFade();
  private scratch: CanvasRenderingContext2D;
  private output: CanvasRenderingContext2D;
  private depth: Float32Array;
  private owner: Uint8Array;
  private alpha: Uint8Array;
  private covered: Uint8Array;
  private focusDepth: Float32Array;
  private focusColor: Uint8ClampedArray;
  private focusOwner: Uint8Array;
  private frontColor: Uint8ClampedArray;
  private partFade = new ClimbFade({ opacity: .35 });
  transparentParts: string[] = [];
  private image?: ImageData;
  private cachedParts?: readonly ActorPart[];
  private lastRect?: Rect;
  private scene: ClimbDepth;
  private moving = 0;
  private targetKey = '';
  private opacityDirty = false;

  constructor(scene: ClimbDepth) {
    this.scene = scene;
    const { width, height } = scene;
    this.scratch = canvas(width, height).getContext('2d', { willReadFrequently: true })!;
    this.scratch.imageSmoothingEnabled = false;
    this.output = canvas(width, height).getContext('2d')!;
    const paddedWidth = Math.ceil(width / 32) * 32;
    this.depth = new Float32Array(paddedWidth * height);
    this.owner = new Uint8Array(paddedWidth * height);
    this.alpha = new Uint8Array(paddedWidth * height);
    this.covered = new Uint8Array(LIMBS.length);
    this.focusDepth = new Float32Array(this.depth.length);
    this.focusColor = new Uint8ClampedArray(this.depth.length * 4);
    this.focusOwner = new Uint8Array(this.depth.length);
    this.frontColor = new Uint8ClampedArray(this.depth.length * 4);
  }

  reset(): void { this.fade.reset(); this.partFade.reset(); this.transparentParts = []; this.cachedParts = undefined; this.lastRect = undefined; }
  get animating() { return this.fade.animating || this.partFade.animating; }

  configure(key: 'opacity' | 'fadeMs', value: number): void {
    this.fade.settings[key] = value;
    this.partFade.settings[key] = value;
    this.opacityDirty = true;
  }

  private bounds(parts: readonly ActorPart[]): Rect {
    const x = Math.max(0, Math.floor(Math.min(...parts.map(({ start, end, padding }) => Math.min(start.x, end.x) - padding))));
    const y = Math.max(0, Math.floor(Math.min(...parts.map(({ start, end, padding }) => Math.min(start.y, end.y) - padding))));
    const right = Math.min(this.scene.width, Math.ceil(Math.max(...parts.map(({ start, end, padding }) => Math.max(start.x, end.x) + padding))));
    const bottom = Math.min(this.scene.height, Math.ceil(Math.max(...parts.map(({ start, end, padding }) => Math.max(start.y, end.y) + padding))));
    return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
  }

  draw(ctx: CanvasRenderingContext2D, parts: readonly ActorPart[], paint: (ctx: CanvasRenderingContext2D, id: string) => void,
    now: number, moving: number, focus?: Limb, points: readonly Vec3[] = []): void {
    const changed = parts !== this.cachedParts || moving !== this.moving;
    const key = [focus, ...points.flatMap(({ x,y,z }) => [x,y,z])].join('|');
    if (changed) this.rasterize(parts, paint, moving);
    this.moving = moving;
    if (changed || this.animating || this.opacityDirty || key !== this.targetKey) {
      this.updateOpacity(parts, now, moving, focus, points);
      this.targetKey = key;
      this.opacityDirty = false;
    }
    const rect = this.lastRect;
    if (rect) ctx.drawImage(this.output.canvas, 0, 0, rect.width, rect.height, rect.x, rect.y, rect.width, rect.height);
  }

  private rasterize(parts: readonly ActorPart[], paint: (ctx: CanvasRenderingContext2D, id: string) => void, mask: number): void {
    this.cachedParts = parts;
    const rect = this.bounds(parts);
    if (!rect.width || !rect.height) { this.lastRect = undefined; return; }
    this.lastRect = rect;
    const { width, height } = rect;
    const ctx = this.scratch;
    if (!this.image || this.image.width < width || this.image.height < height) {
      this.image = this.output.createImageData(Math.ceil(width / 32) * 32, Math.ceil(height / 32) * 32);
    }
    const image = this.image;
    const step = image.width;
    const pixels = image.data;
    const size = step * height;
    const limbs = parts.map(({ limb }) => limb ? LIMBS.indexOf(limb) : -1);
    this.depth.fill(-Infinity, 0, size);
    this.owner.fill(0, 0, size);
    this.focusOwner.fill(0, 0, size);
    this.focusDepth.fill(-Infinity, 0, size);
    pixels.fill(0, 0, size * 4);
    this.covered.fill(0);
    for (const [partIndex, part] of parts.entries()) {
      const { x, y, width: w, height: h } = this.bounds([part]);
      if (!w || !h) continue;
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(1,0,0,1,-x,-y);
      paint(ctx, part.id);
      ctx.resetTransform();
      const rgba = ctx.getImageData(0, 0, w, h).data;
      const { start, end } = part;
      const dx = end.x - start.x, dy = end.y - start.y;
      const span = dx * dx + dy * dy;
      for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
        const j = (py * w + px) * 4;
        if (!rgba[j + 3]) continue;
        const wx = x + px, wy = y + py;
        const along = span > .001 ? clamp(((wx + .5 - start.x) * dx + (wy + .5 - start.y) * dy) / span, 0, 1) : 1;
        const z = mix(start.z, end.z, along);
        const i = (wy - rect.y) * step + wx - rect.x;
        const k = i * 4;
        const limb = limbs[partIndex];
        if (limb >= 0 && mask & (1 << limb) && z >= this.focusDepth[i] - .0001) {
          this.focusDepth[i] = z;
          this.focusOwner[i] = partIndex + 1;
          for (let ch = 0; ch < 4; ch++) this.focusColor[k + ch] = rgba[j + ch];
        }
        if (z < this.depth[i] - .0001) continue;
        this.depth[i] = z;
        this.owner[i] = partIndex + 1;
        for (let ch = 0; ch < 4; ch++) pixels[k + ch] = rgba[j + ch];
      }
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * step + x;
      const who = this.owner[i];
      if (!who) continue;
      const surface = (rect.y + y) * this.scene.width + rect.x + x;
      const gap = this.depth[i] - this.scene.depth[surface];
      if (gap < -ACTOR_OCCLUSION.depthEpsilon) this.owner[i] = 0;
      else if (gap > ACTOR_OCCLUSION.depthEpsilon && this.scene.owner[surface] >= 0) {
        const limb = limbs[who - 1];
        if (limb >= 0 && this.covered[limb] < ACTOR_OCCLUSION.minPixels) this.covered[limb]++;
      }
      this.alpha[i] = pixels[i * 4 + 3];
    }
    this.frontColor.set(pixels.subarray(0, size * 4));
  }

  private updateOpacity(parts: readonly ActorPart[], now: number, moving: number, focus: Limb | undefined, points: readonly Vec3[]): void {
    const rect = this.lastRect;
    if (!rect || !this.image) return;
    const { width, height } = rect;
    const step = this.image.width;
    const pixels = this.image.data;
    this.fade.animating = false;
    this.partFade.animating = false;
    const limbs = LIMBS.map((limb, index) =>
      this.fade.update(limb, true, !!(moving & (1 << index)) && this.covered[index] >= ACTOR_OCCLUSION.minPixels, now));
    const blockers = new Uint16Array(parts.length + 1);
    for (const point of points) for (const [dx, dy] of [[0,0],[-2,0],[2,0],[0,-2],[0,2]]) {
      const x = Math.floor(point.x) + dx, y = Math.floor(point.y) + dy;
      if (x < rect.x || x >= rect.x + width || y < rect.y || y >= rect.y + height) continue;
      const i = (y - rect.y) * step + x - rect.x;
      const owner = this.owner[i];
      if (owner && (!focus || parts[owner - 1].limb !== focus)
        && bodyBlocksTarget(this.depth[i], point.z, this.scene.depth[y * this.scene.width + x])) blockers[owner] += 3;
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * step + x;
      const front = this.owner[i], back = this.focusOwner[i];
      if (front && back && parts[front - 1].limb !== parts[back - 1].limb
        && blockers[front] < ACTOR_OCCLUSION.minPixels
        && bodyBlocksTarget(this.depth[i], this.focusDepth[i], this.scene.depth[(rect.y + y) * this.scene.width + rect.x + x])) blockers[front]++;
    }
    const opacity = [0, ...parts.map(({ id, limb }, index) => Math.min(limb ? limbs[LIMBS.indexOf(limb)] : 1,
      this.partFade.update(id, true, blockers[index + 1] >= ACTOR_OCCLUSION.minPixels, now)))];
    this.transparentParts = parts.filter((_, i) => opacity[i + 1] < .999).map(({ id }) => id);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * step + x;
      const front = this.owner[i], back = this.focusOwner[i], k = i * 4;
      const a = this.alpha[i] / 255 * opacity[front];
      const surface = (rect.y + y) * this.scene.width + rect.x + x;
      const behind = front && back && front !== back && a < 1 && this.focusDepth[i] >= this.scene.depth[surface] - ACTOR_OCCLUSION.depthEpsilon;
      const b = behind ? this.focusColor[k + 3] / 255 * opacity[back] * (1 - a) : 0;
      if (a + b > 0) for (let ch = 0; ch < 3; ch++) pixels[k + ch] = (this.frontColor[k + ch] * a + this.focusColor[k + ch] * b) / (a + b);
      pixels[k + 3] = 255 * (a + b);
    }
    this.output.putImageData(this.image, 0, 0, 0, 0, width, height);
  }
}
