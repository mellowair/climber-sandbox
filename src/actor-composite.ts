import { ACTOR_OCCLUSION, ClimbFade } from './climb-visibility.ts';
import type { ClimbDepth } from './climb-visibility.ts';
import { clamp, mix } from './math.ts';
import type { Vec3 } from './math.ts';

export type ActorPart = { id: string; start: Vec3; end: Vec3; padding: number };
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
  private image?: ImageData;
  private cachedParts?: readonly ActorPart[];
  private lastRect?: Rect;
  private scene: ClimbDepth;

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
    this.covered = new Uint8Array(32);
  }

  reset(): void { this.fade.reset(); this.cachedParts = undefined; this.lastRect = undefined; }

  private bounds(parts: readonly ActorPart[]): Rect {
    const x = Math.max(0, Math.floor(Math.min(...parts.map(({ start, end, padding }) => Math.min(start.x, end.x) - padding))));
    const y = Math.max(0, Math.floor(Math.min(...parts.map(({ start, end, padding }) => Math.min(start.y, end.y) - padding))));
    const right = Math.min(this.scene.width, Math.ceil(Math.max(...parts.map(({ start, end, padding }) => Math.max(start.x, end.x) + padding))));
    const bottom = Math.min(this.scene.height, Math.ceil(Math.max(...parts.map(({ start, end, padding }) => Math.max(start.y, end.y) + padding))));
    return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
  }

  draw(ctx: CanvasRenderingContext2D, parts: readonly ActorPart[], paint: (ctx: CanvasRenderingContext2D, id: string) => void, now: number, debug: boolean): void {
    const changed = parts !== this.cachedParts;
    if (changed) this.rasterize(parts, paint);
    if (changed || this.fade.animating) this.updateOpacity(parts, now, debug);
    const rect = this.lastRect;
    if (rect) ctx.drawImage(this.output.canvas, 0, 0, rect.width, rect.height, rect.x, rect.y, rect.width, rect.height);
  }

  private rasterize(parts: readonly ActorPart[], paint: (ctx: CanvasRenderingContext2D, id: string) => void): void {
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
    this.depth.fill(-Infinity, 0, size);
    this.owner.fill(0, 0, size);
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
        if (z < this.depth[i] - .0001) continue;
        this.depth[i] = z;
        this.owner[i] = partIndex + 1;
        const k = i * 4;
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
      else if (gap > ACTOR_OCCLUSION.depthEpsilon && this.scene.owner[surface] >= 0 && this.covered[who] < ACTOR_OCCLUSION.minPixels) this.covered[who]++;
      this.alpha[i] = pixels[i * 4 + 3];
    }
  }

  private updateOpacity(parts: readonly ActorPart[], now: number, debug: boolean): void {
    const rect = this.lastRect;
    if (!rect || !this.image) return;
    const { width, height } = rect;
    const step = this.image.width;
    const pixels = this.image.data;
    this.fade.animating = false;
    const opacity = [0, ...parts.map(({ id }, index) =>
      this.fade.update(id, this.covered[index + 1] >= ACTOR_OCCLUSION.minPixels, now) * (debug ? .53 : 1))];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * step + x;
      pixels[i * 4 + 3] = this.alpha[i] * opacity[this.owner[i]];
    }
    this.output.putImageData(this.image, 0, 0, 0, 0, width, height);
  }
}
