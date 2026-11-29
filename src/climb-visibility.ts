import { clamp, mix } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import type { WorldTarget } from './model.ts';
import { hitSurface, panelSurfaces } from './route-geometry.ts';
import type { HoldVolume, Surface } from './route-geometry.ts';
import type { WallProjection } from './wall-projection.ts';
import type { SegmentFrame } from './wall-segments.ts';

type SceneFace = { face: Surface; owner: number };
const EMPTY = -2;
const WALL = -1;
export const ACTOR_OCCLUSION = { opacity: .30, fadeMs: 175, restoreDelayMs: 200, depthEpsilon: .006, minPixels: 3 };

export function visibleFaces(projection: WallProjection, panels: readonly SegmentFrame[], rocks: readonly HoldVolume[]): SceneFace[] {
  return [...panels.flatMap((panel) => panelSurfaces(panel).map((face) => ({ face, owner: WALL }))),
    ...rocks.flatMap(({ surfaces }, owner) => surfaces.map((face) => ({ face, owner })))]
    .filter(({ face }) => projection.facing(face.normal));
}

/** One ray through the scene. A foreground wall or rock owns the ray even when it cannot be selected. */
export function pickVisibleHold(projection: WallProjection, faces: readonly SceneFace[], rocks: readonly HoldVolume[], screen: Vec2): WorldTarget | null {
  let depth = -Infinity;
  let result: WorldTarget | null = null;
  for (const { face, owner } of faces) {
    const point = projection.hitPlane(screen, face.points[0], face.normal, .0001);
    if (!point) continue;
    const candidateDepth = projection.project(point).z;
    if (candidateDepth <= depth || !hitSurface(face.points, face.normal, point)) continue;
    depth = candidateDepth;
    result = owner === WALL || rocks[owner].hold.onRoute === false ? null : { holdId: rocks[owner].id, point };
  }
  return result;
}

const signedArea = (a: Vec2, b: Vec2, x: number, y: number) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);

/** Scene depth at the same resolution as the pixel artwork. Larger depths are in front. */
export class ClimbDepth {
  readonly depth: Float32Array;
  readonly owner: Int16Array;
  readonly width: number;
  readonly height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.depth = new Float32Array(width * height);
    this.owner = new Int16Array(width * height);
  }

  rockPixelVisible(x: number, y: number, rock: number): boolean {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return false;
    const owner = this.owner[y * this.width + x];
    return owner === rock || owner === EMPTY;
  }

  rebuild(faces: readonly SceneFace[], project: (point: Vec3) => Vec3): void {
    this.depth.fill(-Infinity);
    this.owner.fill(EMPTY);
    for (const { face, owner } of faces) {
      const [a, ...rest] = face.points.map(project);
      for (let i = 1; i < rest.length; i++) this.triangle(a, rest[i - 1], rest[i], owner);
    }
  }

  private triangle(a: Vec3, b: Vec3, c: Vec3, owner: number): void {
    const area = signedArea(a, b, c.x, c.y);
    if (Math.abs(area) < 1e-7) return;
    const lowX = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
    const lowY = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
    const highX = Math.min(this.width - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
    const highY = Math.min(this.height - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
    for (let y = lowY; y <= highY; y++) for (let x = lowX; x <= highX; x++) {
      const u = signedArea(b, c, x + .5, y + .5) / area;
      const w = signedArea(a, b, x + .5, y + .5) / area;
      const v = 1 - u - w;
      if (Math.min(u, v, w) < -1e-7) continue;
      const depth = a.z * u + b.z * v + c.z * w;
      const i = y * this.width + x;
      if (depth <= this.depth[i]) continue;
      this.depth[i] = depth;
      this.owner[i] = owner;
    }
  }
}

export type FadeSettings = typeof ACTOR_OCCLUSION;
type Fade = { covered: boolean; from: number; to: number; start: number };

export class ClimbFade {
  private states = new Map<string, Fade>();
  animating = false;

  readonly settings: FadeSettings;
  constructor(settings: Partial<FadeSettings> = {}) { this.settings = { ...ACTOR_OCCLUSION, ...settings }; }

  reset(): void { this.states.clear(); this.animating = false; }

  update(id: string, covered: boolean, now: number): number {
    let state = this.states.get(id);
    if (!state && !covered) return 1;
    const sample = (f: Fade) => mix(f.from, f.to, clamp((now - f.start) / this.settings.fadeMs, 0, 1));
    if (!state || state.covered !== covered) {
      state = { covered, from: state ? sample(state) : 1, to: covered ? this.settings.opacity : 1,
        start: now + (covered ? 0 : this.settings.restoreDelayMs) };
      this.states.set(id, state);
    }
    const opacity = sample(state);
    if (opacity === 1 && !covered) this.states.delete(id);
    else if (state.from !== state.to && now < state.start + this.settings.fadeMs) this.animating = true;
    return opacity;
  }
}
