import { hasContactSurface } from './contact-surfaces.ts';
import { RESIN, resinDepthShade, resinNoise, resinNormals, resinPixel, resinRoughness, resinSeed } from './resin.ts';
import { DYNO } from './dynamic-config.ts';
import { Camera } from './camera.ts';
import { DEFAULT_BODY } from './config.ts';
import { bodyColliders } from './body-collision.ts';
import { pointOnFootprint } from './contact-fit.ts';
import { ActorComposite } from './actor-composite.ts';
import type { ActorPart } from './actor-composite.ts';
import { ClimbDepth, LimbVisualMotion, pickVisibleHold, visibleFaces } from './climb-visibility.ts';
import type { ClimbEvent } from './climb-events.ts';
import { CONTACT_FEEDBACK, contactFeedbackLabel } from './contact-feedback.ts';
import type { ContactFeedbackMode } from './contact-feedback.ts';
import { DEFAULT_WALL_VIEW, WallProjection, wallClimbView } from './wall-projection.ts';
import type { WallView } from './wall-projection.ts';
import { contactOutlines, contactOptima, panelContact } from './holds.ts';
import { assistEnvelope } from './contact-assist.ts';
import type { AssistReading } from './contact-assist.ts';
import { add, blend, clamp, distance, dot, length, mix, rad, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand, LIMBS } from './model.ts';
import { gravityDirection } from './wall-geometry.ts';
import type { Limb, RouteData, WorldTarget } from './model.ts';
import type { Bone, Skeleton } from './rig.ts';
import type { Preview, Simulation } from './simulation.ts';
import { panelSurfaces, reachPathPoint, routeLandmarks, routePad, routeVertices } from './route-geometry.ts';
import type { HoldVolume, RouteLandmark, Surface } from './route-geometry.ts';
import { nearestPanel, reachSectionRadius } from './wall-segments.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { GYM_COLORS, GYM_PIXELS, HOLD_COLORS, gymFacets, gymMatSeams, gymPanelInlays, gymRasterSize, gymStructure } from './gym-environment.ts';
import { floorWindowLight, GYM_SUN, GYM_WALL_PALETTE, shadowOnFloor, wallWindowLight } from './gym-light.ts';
import type { GymFacet } from './gym-environment.ts';
import type { CharacterMode, CharacterRenderer } from './character-renderer.ts';

const OUTLINE = '#26383a';
const TEXTURE = { width: 560, height: 392 };
const ROCK_ART_SCALE = 3;
const OUTPUT_SCALE = 2;
export const LIMB_COLOR: Record<Limb, string> = { leftHand: '#e99581', rightHand: '#f0bd68', leftFoot: '#91b4dd', rightFoot: '#a0c79b' };

type Layers = { image: CanvasImageSource; pivot: Vec2; offset?: Vec2; angleOffset?: number; layer?: number };
type Skin = Readonly<Record<string, Layers | undefined>>;
export type Overlays = { bones: boolean; manualPoles?: boolean; targets: boolean; com: boolean; gravity: boolean; contacts: boolean; mass: boolean; range: boolean; assist?: boolean; areas?: boolean; optimal?: boolean; endpointDetails?: boolean; colliders?: boolean; rockSolids?: boolean; supportForces?: boolean; avoidance?: boolean; quality?: boolean; motion?: boolean; ids?: boolean };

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
  const radius = Math.floor(width / 2);
  ctx.fillStyle = color;
  let error = dx + dy;
  while (true) {
    ctx.fillRect(x - radius, y - radius, width, width);
    if (x === x1 && y === y1) break;
    const twice = error * 2;
    if (twice >= dy) { error += dy; x += sx; }
    if (twice <= dx) { error += dx; y += sy; }
  }
}

function clipLimbEnd(ctx: CanvasRenderingContext2D, start: Vec2, end: Vec2): void {
  const axis = unit(v(end.x - start.x, end.y - start.y));
  const extent = 128;
  const side = v(-axis.y * extent, axis.x * extent);
  const back = v(start.x - axis.x * extent, start.y - axis.y * extent);
  ctx.beginPath();
  ctx.moveTo(end.x + side.x, end.y + side.y);
  ctx.lineTo(end.x - side.x, end.y - side.y);
  ctx.lineTo(back.x - side.x, back.y - side.y);
  ctx.lineTo(back.x + side.x, back.y + side.y);
  ctx.closePath();
  ctx.clip();
}

function label(ctx: CanvasRenderingContext2D, text: string, point: Vec2, color: string): void {
  ctx.font = 'bold 7px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, Math.round(point.x), Math.round(point.y));
}

function projectedBounds(points: readonly Vec2[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function gymTone(color: number, normal: Vec3, shade = 1): string {
  const direct = Math.round(Math.max(0, dot(normal, GYM_SUN)) * 12) / 12;
  const shadow = 0x29494a, light = 0xffdfaa;
  const blend = .42 - .33 * direct;
  return `rgb(${[16, 8, 0].map((shift) => {
    const channel = mix((color >> shift) & 255, (shadow >> shift) & 255, blend) * shade;
    return Math.round(mix(channel, (light >> shift) & 255, .19 * direct));
  }).join(',')})`;
}

export class Renderer {
  strainVisual = 1;
  feedbackVisual = 1;
  private scenePixelHeight = GYM_PIXELS.height;
  characterMode: CharacterMode = 'pixel';
  characterPixelHeight = GYM_PIXELS.height;
  characterStatus = '进入攀爬时载入人物';
  private character?: CharacterRenderer;
  private characterLoading?: Promise<CharacterRenderer>;
  strain?: import('./strain-feedback.ts').StrainFeedback;
  readonly camera: Camera;
  readonly projection = new WallProjection();
  view: Required<WallView>;
  private readonly routeView: Required<WallView>;
  private manualView = false;
  private activeWallView?: string;
  private pendingWallView?: { key: string; seconds: number };
  private referenceHeight = 0;
  private volumes: readonly HoldVolume[] = [];
  private panels: readonly SegmentFrame[];
  private rockArt = new Map<HoldVolume, { canvas: HTMLCanvasElement; outline: HTMLCanvasElement; x: number; y: number; width: number; height: number;
    label: Vec2; areas: Partial<Record<'hand' | 'foot', Vec2[][]>> }>();
  private lastFrame?: { rig: Skeleton; aim: Preview | null; key: string };
  private ctx: CanvasRenderingContext2D;
  private background: HTMLCanvasElement;
  private qualityLayer: HTMLCanvasElement;
  private scale: number;
  private origin: Vec2;
  private canvas: HTMLCanvasElement;
  private raster = { width: 1, height: 1 };
  private skin: Skin;
  private readonly route: RouteData;
  private readonly scenery: readonly GymFacet[];
  private impulses: { event: ClimbEvent; start: number; reduced: boolean }[] = [];
  private contactFeedbackMode: ContactFeedbackMode = 'both';
  private faces: ReturnType<typeof visibleFaces> = [];
  private depth: ClimbDepth;
  private actor: ActorComposite;
  private visualMotion = new LimbVisualMotion();
  private techniqueTrail?: { limb: Limb; flag: boolean; samples: { point: Vec3; time: number }[] };
  private parts?: { rig: Skeleton; contacts: string; alerts: string; items: ActorPart[] };

  constructor(canvas: HTMLCanvasElement, route: RouteData, volumes: readonly HoldVolume[], panels: readonly SegmentFrame[], skin: Skin = {}) {
    this.canvas = canvas;
    this.skin = skin;
    this.route = route;
    this.scenery = gymFacets(route.bounds);
    this.panels = panels;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.ctx.imageSmoothingEnabled = false;
    const { yaw = DEFAULT_WALL_VIEW.yaw, pitch = DEFAULT_WALL_VIEW.pitch,
      mode = DEFAULT_WALL_VIEW.mode, distance = DEFAULT_WALL_VIEW.distance, adaptToWall: _adapt, ...follow } = route.camera ?? {};
    this.routeView = { yaw, pitch, mode, distance };
    this.view = { ...this.routeView };
    this.camera = new Camera(route.bounds, follow);
    const { minX, maxX, minY, maxY } = route.bounds;
    this.scale = Math.min((TEXTURE.width - 37) / (maxX - minX), (TEXTURE.height - 30) / (maxY - minY));
    this.origin = { x: TEXTURE.width, y: TEXTURE.height };
    this.background = document.createElement('canvas');
    this.background.width = TEXTURE.width * 2;
    this.background.height = TEXTURE.height * 2;
    this.qualityLayer = document.createElement('canvas');
    this.qualityLayer.width = this.background.width;
    this.qualityLayer.height = this.background.height;
    this.depth = new ClimbDepth(this.background.width, this.background.height);
    this.actor = new ActorComposite(this.depth);
    this.updateHolds(volumes);
    this.resize();
  }

  private project(point: Vec2 | Vec3): Vec2 {
    return this.projectDepth(point);
  }

  clientPoint(point: Vec3): Vec2 {
    const { x, y } = this.camera.project(this.projection.project(point));
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + x * rect.width / this.raster.width, y: rect.top + y * rect.height / this.raster.height };
  }

  private projectDepth(point: Vec2 | Vec3): Vec3 {
    const at = this.projection.project(point);
    return { x: this.origin.x + at.x * this.scale, y: this.origin.y - at.y * this.scale, z: at.z };
  }

  setView(view: WallView): void {
    this.manualView = true;
    this.applyView(view);
  }

  resetWallView(): void {
    this.manualView = false;
    this.activeWallView = undefined;
    this.pendingWallView = undefined;
    this.applyView(this.routeView);
  }

  private applyView(view: WallView): void {
    this.view = { ...this.view, ...view };
    this.updateHolds(this.volumes);
    this.referenceHeight = 0;
  }

  resetTracking(): void {
    this.referenceHeight = 0;
    this.impulses = [];
    this.lastFrame = undefined;
    this.actor.reset();
    this.visualMotion.reset();
    this.techniqueTrail = undefined;
  }

  async setCharacterMode(mode: CharacterMode): Promise<void> {
    this.characterMode = mode;
    this.lastFrame = undefined;
    this.resize();
    if (mode === 'original') { this.characterStatus = '原有人物'; return; }
    if (this.character) { this.characterStatus = '三维模型已载入'; return; }
    this.characterStatus = '正在载入测试模型';
    try {
      this.characterLoading ??= import('./character-renderer.ts').then(({ CharacterRenderer }) => CharacterRenderer.load(() => {
        this.lastFrame = undefined;
        this.resize();
      }));
      this.character = await this.characterLoading;
      if (this.characterMode !== 'original') this.characterStatus = '三维模型已载入';
      this.resize();
    } catch (error) {
      this.characterLoading = undefined;
      if (this.characterMode !== 'original') {
        this.characterStatus = '三维人物资源不可用';
        console.warn(this.characterStatus, error);
      }
    }
    this.lastFrame = undefined;
  }

  setCharacterPixelHeight(height: number): void {
    this.characterPixelHeight = clamp(Math.round(height), 56, GYM_PIXELS.height);
    this.lastFrame = undefined;
  }

  setScenePixelHeight(height: number): void {
    if (!Number.isFinite(height)) return;
    this.scenePixelHeight = clamp(height, 180, GYM_PIXELS.height);
    this.resize();
  }

  get characterMetrics(): string {
    if (!this.character || this.characterMode === 'original') return this.characterStatus;
    const c = this.character;
    if (!c.available) return 'WebGL 暂停 · 当前显示原有人物';
    return `${this.characterStatus} · ${c.width}×${c.height} · 载入 ${Math.round(c.loadMs)} ms · 提交 ${c.frameMs.toFixed(2)} ms · 末端偏差 ${(c.endpointError * 1000).toFixed(2)} mm`;
  }

  setOcclusion(key: 'opacity' | 'fadeMs', value: number): void {
    this.actor.configure(key, value);
    this.lastFrame = undefined;
  }

  setContactFeedback(mode: ContactFeedbackMode): void {
    this.contactFeedbackMode = mode;
    this.lastFrame = undefined;
  }

  feedback(event: ClimbEvent, reduced = false): void {
    const quality = event.type === 'ContactGood' || event.type === 'ContactPerfect';
    const contact = event.type === 'step' || event.type === 'grip' || event.type === 'regrip';
    const motion = event.type === 'push' || event.type === 'burst' || event.type === 'impact' || event.type === 'foot-slip' || event.type === 'hand-slip';
    if (!(quality || contact || event.type === 'finish' || (motion && !reduced))) return;
    const now = performance.now();
    if (event.type === 'finish') this.impulses = [];
    if (quality) this.impulses = this.impulses.filter(({ event: old, start }) =>
      !(old.limb === event.limb && old.holdId === event.holdId && now - start < 20
        && (old.type === 'step' || old.type === 'grip' || old.type === 'regrip')));
    this.impulses.push({ event, start: now, reduced });
    if (this.impulses.length > 12) this.impulses.shift();
  }

  syncRoute(volumes: readonly HoldVolume[], panels: readonly SegmentFrame[]): void {
    this.panels = panels;
    this.updateHolds(volumes);
  }

  toWallDirection(screen: Vec2, origin: Vec3, panel?: SegmentFrame): Vec2 {
    const point = this.projection.planeDirection(screen, panel?.right ?? v(1), panel?.up ?? v(0,1), origin);
    return unit(v(point.x, point.y), v());
  }

  private screenPoint(clientX: number, clientY: number): Vec2 {
    const box = this.canvas.getBoundingClientRect();
    return this.camera.unproject({ x: (clientX - box.x) * this.raster.width / box.width,
      y: (clientY - box.y) * this.raster.height / box.height });
  }

  pickAt(clientX: number, clientY: number): WorldTarget | null {
    return pickVisibleHold(this.projection, this.faces, this.volumes, this.screenPoint(clientX, clientY));
  }

  aimAt(clientX: number, clientY: number, origin: Vec3, active?: SegmentFrame): Vec2 {
    const at = this.screenPoint(clientX, clientY);
    const target = active ? this.projection.hitPlane(at, origin, active.normal) ?? origin : this.projection.atDepth(at, origin.z);
    const delta = sub(target, origin);
    if (!active) return this.projection.direction(v(delta.x, delta.y), origin);
    const local = sub(active.local(target), active.local(origin));
    return this.projection.direction(active.vector(v(local.x, local.y)), origin);
  }

  resize(): void {
    const box = this.canvas.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    const detail = this.characterMode === 'model' && this.character?.available ? 2 : 1;
    const { width, height } = gymRasterSize(box.width, box.height, detail, this.scenePixelHeight);
    if (this.raster.width !== width || this.raster.height !== height) {
      this.raster = { width, height };
      this.canvas.width = width * OUTPUT_SCALE;
      this.canvas.height = height * OUTPUT_SCALE;
      this.lastFrame = undefined;
    }
    this.ctx.imageSmoothingEnabled = false;
    this.camera.resize(width, height);
  }

  track(sim: Simulation, elapsed: number, snap = false, target?: WorldTarget | null, aim?: Preview | null): void {
    const rig = sim.rig;
    if (this.route.camera?.adaptToWall && !this.manualView && this.camera.mode === 'follow' && !sim.playerAdjusting && !sim.actionBusy
      && sim.phase === 'Climbing' && (sim.bodyState === 'Supported' || sim.bodyState === 'RelaxedHang')) {
      const focused = target && distance(target.point, rig.chest) < 1.08
        ? sim.holdVolumes.find(({ id }) => id === target.holdId)?.panel : undefined;
      const section = focused ?? sim.panelAt(rig.chest, this.activeWallView);
      const key = section?.segment.id ?? '@route';
      if (key !== this.activeWallView) {
        const seconds = this.pendingWallView?.key === key ? this.pendingWallView.seconds + elapsed : elapsed;
        this.pendingWallView = { key, seconds };
        if (snap || seconds >= .23) {
          this.activeWallView = key;
          this.pendingWallView = undefined;
          this.applyView(wallClimbView(this.routeView, section?.segment.angle ?? sim.wallAngle, section?.segment.camera));
        }
      } else this.pendingWallView = undefined;
    } else this.pendingWallView = undefined;
    const limbs = LIMBS.flatMap((id) => [rig.limbs[id].joint, rig.limbs[id].end]);
    const body = [v(rig.head.x, rig.head.y + .18, rig.head.z), rig.pelvis, ...limbs, ...Object.values(sim.anchors())];
    const bodyScreen = body.map((p) => this.projection.project(p));
    const bodyBounds = projectedBounds(bodyScreen);
    if (!this.referenceHeight) this.referenceHeight = bodyBounds.maxY - bodyBounds.minY;
    const center = this.projection.project(rig.centerOfMass);
    const acting = sim.actionTarget ? [sim.actionTarget] : [];
    const focus = target && distance(target.point, rig.centerOfMass) <= this.camera.settings.targetRange ? [target.point] : [];
    if (aim?.pose && distance(aim.target, rig.centerOfMass) <= this.camera.settings.targetRange) focus.push(aim.target);
    const subject = projectedBounds([...bodyScreen, ...[...focus, ...acting].map((p) => this.projection.project(p))]);
    // A nearby usable next hold nudges the framing without forcing a wide zoom.
    const nearby = this.volumes
      .filter(({ hold, point, panel }) => hasContactSurface(hold, 'rightHand') && point.y > rig.chest.y &&
        distance(point, rig.chest) < .95 && this.projection.facing(panel?.normal ?? v(0,0,1), point))
      .sort((a,b) => distance(a.point, rig.chest) - distance(b.point, rig.chest))[0];
    const velocity = this.projection.direction(sim.centerVelocity, rig.centerOfMass);
    const action = sim.actionTelemetry;
    const heading = action.active ? this.projection.direction(action.direction, rig.centerOfMass) : v();
    const sideMargin = this.camera.width / this.camera.height < 1.7 ? .20 : .17;
    this.camera.update(elapsed, center, snap, subject,
      { referenceHeight: this.referenceHeight, velocity, heading, burst: action.active && sim.moveMode === 'DynamicMove' && action.tier === 'burst' ? 1 : 0,
        safe: { left: sideMargin, right: 1 - sideMargin, top: .13, bottom: .83 },
        nearby: nearby ? sub(this.projection.project(nearby.point), center) : undefined });
  }

  updateHolds(volumes: readonly HoldVolume[]): void {
    this.lastFrame = undefined;
    this.volumes = volumes;
    const corners = routeVertices(this.panels, volumes, this.route);
    const { minX, maxX, maxY } = this.route.bounds;
    const depths = corners.map((p) => p.z);
    // The debug perspective eye stays above the climb. Follow moves the framing, not this optical axis.
    const pivot = v((minX + maxX) / 2, maxY, (Math.min(...depths) + Math.max(...depths)) / 2);
    this.projection.set(this.panels.length ? 0 : this.route.wallAngle, this.view, pivot);
    this.faces = visibleFaces(this.projection, this.panels, volumes);
    this.depth.rebuild(this.faces, (p) => this.projectDepth(p));
    this.actor.reset();
    this.parts = undefined;
    this.camera.setBounds(projectedBounds(corners.map((p) => this.projection.project(p))));
    this.rockArt.clear();
    const marks = routeLandmarks(this.route);
    const occluders = this.faces.map(({ face, owner }) => ({ face, owner,
      bounds: projectedBounds(face.points.map((p) => this.project(p))) }));
    for (const [index, volume] of volumes.entries()) {
      const points = volume.surfaces.flatMap(({ points }) => points.map((p) => this.project(p)));
      const bounds = projectedBounds(points);
      const x = Math.floor(bounds.minX) - 3;
      const y = Math.floor(bounds.minY) - 3;
      const canvas = document.createElement('canvas');
      const width = Math.ceil(bounds.maxX) - x + 4;
      const height = Math.ceil(bounds.maxY) - y + 4;
      canvas.width = width * ROCK_ART_SCALE;
      canvas.height = height * ROCK_ART_SCALE;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.setTransform(ROCK_ART_SCALE,0,0,ROCK_ART_SCALE,-x*ROCK_ART_SCALE,-y*ROCK_ART_SCALE);
      this.paintHold(ctx, volume, marks.get(volume.id));
      const paint = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const detail = new ClimbDepth(canvas.width, canvas.height);
      detail.rebuild(occluders.filter(({ bounds: b }) => b.maxX >= x && b.minX <= x + width && b.maxY >= y && b.minY <= y + height),
        (point) => {
          const p = this.projectDepth(point);
          return v((p.x - x) * ROCK_ART_SCALE, (p.y - y) * ROCK_ART_SCALE, p.z);
        });
      for (let row = 0; row < canvas.height; row++) for (let col = 0; col < canvas.width; col++) {
        if (!detail.rockPixelVisible(col, row, index)) paint.data[(row * canvas.width + col) * 4 + 3] = 0;
      }
      ctx.putImageData(paint, 0, 0);
      const outline = document.createElement('canvas');
      outline.width = canvas.width;
      outline.height = canvas.height;
      const border = outline.getContext('2d')!;
      border.fillStyle = '#fff2ce';
      const edge = ROCK_ART_SCALE;
      const alpha = (col: number, row: number) => paint.data[(row * canvas.width + col) * 4 + 3] > 62;
      for (let row = edge; row < canvas.height - edge; row++) for (let col = edge; col < canvas.width - edge; col++) {
        if (!alpha(col,row) && (alpha(col-edge,row) || alpha(col+edge,row) || alpha(col,row-edge) || alpha(col,row+edge))) border.fillRect(col,row,1,1);
      }
      this.rockArt.set(volume, { canvas, outline, x, y, width, height, areas: {}, label: { x: this.project(volume.point).x, y: bounds.maxY + 4 } });
    }
    for (const [canvas, paint] of [[this.background, true], [this.qualityLayer, false]] as const) {
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      if (paint) {
        this.wall(ctx);
        this.clipWall(ctx);
      }
      for (const volume of volumes) {
        const { hold } = volume;
        if (paint) {
          poly(ctx, volume.face.map((p) => this.project(this.wallShadow(p))), '#24424774');
          continue;
        }
        const extent = Math.ceil(Math.hypot(hold.size.x, hold.size.y) * this.scale);
        for (let dy = -extent; dy <= extent; dy += 2) for (let dx = -extent; dx <= extent; dx += 2) {
          const point = v(hold.position.x + dx / this.scale, hold.position.y - dy / this.scale, hold.position.z);
          const sample = panelContact(volume, point);
          if (sample === null) continue;
          const screen = this.project(sample.point);
          ctx.globalAlpha = .44;
          pixelRect(ctx, screen.x, screen.y, 2, 2, sample.quality > .7 ? '#b6dc70' : sample.quality > .4 ? '#f5d276' : '#df8c55');
        }
      }
      ctx.restore();
      if (paint && this.panels.length) this.drawScenery(ctx, this.scenery.filter(({ foreground }) => foreground));
      ctx.globalAlpha = 1;
    }
  }

  private wallShadow(point: Vec3): Vec3 {
    let hit: Vec3 | undefined;
    let distance = Infinity;
    for (const panel of this.panels) {
      const from = panel.local(point);
      const facing = dot(panel.normal, GYM_SUN);
      if (from.z < 0 || facing < .08) continue;
      const travel = from.z / facing;
      if (travel >= distance) continue;
      const at = add(point, scale(GYM_SUN, -travel));
      const local = panel.local(at);
      if (Math.abs(local.x) > panel.segment.width / 2 || local.y < 0 || local.y > panel.segment.length) continue;
      hit = at;
      distance = travel;
    }
    if (hit) return hit;
    const panel = nearestPanel(this.panels, point);
    const p = panel?.local(point) ?? point;
    const direction = panel ? v(dot(GYM_SUN, panel.right), dot(GYM_SUN, panel.up)) : GYM_SUN;
    const shadow = v(p.x - p.z * direction.x * .52, p.y - p.z * direction.y * .52, 0);
    return panel?.at(shadow) ?? shadow;
  }

  private clipWall(ctx: CanvasRenderingContext2D): void {
    const { minX, maxX, minY, maxY } = this.route.bounds;
    const faces = this.panels.length ? this.panels.map((panel) => panel.face) :
      [[v(minX, minY), v(maxX, minY), v(maxX, maxY), v(minX, maxY)]];
    ctx.beginPath();
    for (const face of faces) {
      const points = face.map((point) => this.project(point));
      ctx.moveTo(points[0].x, points[0].y);
      for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
      ctx.closePath();
    }
    ctx.clip();
  }

  draw(sim: Simulation, selected: Limb, aim: Preview | null, view: Overlays, overview = false, target?: WorldTarget | null, posture?: Limb | 'body'): void {
    const camera = this.camera;
    const q = (metres: number) => Math.round(metres * camera.scale * 4);
    const flags = [view.bones, view.targets, view.com, view.gravity, view.contacts, view.mass, view.range, view.areas, view.optimal,
      view.assist, view.manualPoles, view.endpointDetails, view.colliders, view.rockSolids, view.supportForces, view.avoidance, view.quality, view.motion, view.ids]
      .map((flag) => flag ? '1' : '0').join('');
    const contacts = LIMBS.map((id) => `${sim.limbs[id].phase}/${sim.limbs[id].contact?.hold.id ?? ''}`).join(',');
    const now = performance.now();
    const moving = this.visualMotion.update(sim.limbs, sim.rig.limbs, now);
    const flag = sim.staticLimb && sim.wholeBodyStatic?.flag;
    const flagFoot = flag && flag.style !== 'wall' && flag.style !== 'hang' ? flag.limb : undefined;
    const detouring = sim.avoidance?.path.length && (sim.staticLimb ?? sim.actionLimb);
    this.sampleTechnique(flagFoot ?? (detouring || undefined), !!flagFoot, sim, now);
    const candidate = aim?.possibleContact?.hold.id ?? target?.holdId;
    const strained = this.strainVisual > 0 && !!this.strain && (this.strain.torso > .10 || Math.max(...Object.values(this.strain.tremor)) > .18);
    this.impulses = this.impulses.filter(({ start, event }) => now - start < (event.type === 'finish' ? 760
      : event.type === 'ContactGood' || event.type === 'ContactPerfect' ? CONTACT_FEEDBACK.labelMs : 220));
    const key = [q(camera.center.x), q(camera.center.y), Math.round(camera.scale * 100), camera.mode, flags, contacts, moving, sim.phase, selected, posture, overview, candidate, strained, this.feedbackVisual,
      !!this.impulses.length, target?.holdId, target?.point.x, target?.point.y, target?.point.z, view.range && sim.reachLevels?.result,
      view.range && sim.reachDebug?.goal.x, view.range && sim.reachDebug?.goal.y, view.range && sim.reachDebug?.goal.z,
      view.assist && sim.contactAssist?.targetHold, view.assist && sim.contactAssist?.candidate?.point.x,
      view.assist && sim.contactAssist?.candidate?.point.y, view.assist && sim.contactAssist?.candidate?.point.z,
      view.endpointDetails && sim.directContactTrace?.outcome].join('|');
    if (!view.supportForces && !this.impulses.length && !strained && !this.actor.animating && !this.character?.animating && !this.techniqueTrail &&
      this.lastFrame?.rig === sim.rig && this.lastFrame.aim === aim && this.lastFrame.key === key) return;
    this.lastFrame = { rig: sim.rig, aim, key };
    const ctx = this.ctx;
    ctx.setTransform(OUTPUT_SCALE,0,0,OUTPUT_SCALE,0,0);
    ctx.fillStyle = this.panels.length ? GYM_COLORS.room : '#294039';
    ctx.fillRect(0, 0, this.raster.width, this.raster.height);
    const pivot = this.camera.project({ x: 0, y: 0 });
    const ratio = this.camera.scale / this.scale;
    ctx.save();
    ctx.translate(pivot.x - this.origin.x * ratio, pivot.y - this.origin.y * ratio);
    ctx.scale(ratio, ratio);
    ctx.drawImage(this.background, 0, 0);
    if (overview) {
      for (const volume of [...sim.holdVolumes].sort((a, b) => this.projection.project(a.point).z - this.projection.project(b.point).z)) {
        this.hold(ctx, volume, !!view.ids);
      }
      const landmarks = routeLandmarks(this.route);
      for (const { hold, point } of sim.holdVolumes) {
        const mark = landmarks.get(hold.id);
        if (!mark) continue;
        const p = this.project(point);
        ctx.strokeStyle = mark === 'start' ? '#b9ffd0' : '#ffd887';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.hypot(hold.size.x, hold.size.y) * this.scale + 3, 0, 2 * Math.PI);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    const focus = sim.actionLimb ?? sim.staticLimb ?? (aim || target ? selected : undefined);
    const targetPoint = aim?.possibleContact?.point ?? target?.point;
    this.drawActor(sim, !!view.ids, now, moving, focus, focus && targetPoint ? [this.projectDepth(targetPoint)] : [], candidate, strained);
    if (view.bones) this.drawBones(sim.rig);
    if (posture || view.manualPoles) {
      const point = posture === 'body' ? sim.rig.pelvis : posture ? sim.rig.limbs[posture].joint : undefined;
      if (point) {
        const mark = this.project(point);
        ctx.save();
        ctx.strokeStyle = '#f7dc9a';
        ctx.lineWidth = 1.5 / ratio;
        ctx.beginPath();
        ctx.arc(mark.x, mark.y, 9 / ratio, Math.PI * .16, Math.PI * 1.75);
        ctx.stroke();
        ctx.restore();
      }
      if (view.manualPoles) {
        const poles = sim.savedPosture.poles;
        for (const limb of LIMBS) {
          const pole = sim.manualPostureReport?.input.subject === limb ? sim.manualPostureReport.actualPole ?? poles[limb] : poles[limb];
          if (!pole) continue;
          const chain = sim.rig.limbs[limb];
          const origin = this.project(blend(chain.root, chain.end, .45));
          const bend = this.project(add(blend(chain.root, chain.end, .45), scale(pole, .27)));
          ctx.save();
          ctx.strokeStyle = LIMB_COLOR[limb];
          ctx.lineWidth = 2 / ratio;
          ctx.beginPath();
          ctx.moveTo(origin.x, origin.y);
          ctx.lineTo(bend.x, bend.y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
    this.drawTechnique(now);
    if (view.ids) this.canvas.dataset.transparentParts = this.transparentParts.join(' ');
    if (this.feedbackVisual > 0 || sim.completed) this.drawFeedback(now, 1 / ratio);
    if (sim.canOperate) {
      const observed = focus ?? selected;
      const selectedPoint = this.project(sim.rig.limbs[observed].end);
      ctx.strokeStyle = LIMB_COLOR[observed];
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(selectedPoint.x, selectedPoint.y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    const assist = view.assist && sim.moveMode !== 'DynamicMove' ? aim?.assist ?? sim.inspectContactAssist(selected) : undefined;
    if (view.rockSolids) {
      for (const panel of sim.wallPanels) this.drawCollisionFaces(panelSurfaces(panel), '#e8eff87b');
      for (const volume of sim.holdVolumes) this.drawCollisionFaces(volume.surfaces, '#fbb783af');
    }
    if (view.areas || view.optimal || assist) this.drawContactRegions(sim, selected, !!view.areas, !!view.optimal, assist);
    if (view.endpointDetails) this.drawContactEndpoints(sim, selected);
    if (view.supportForces) this.drawSupportForces(sim);
    if (view.colliders) {
      ctx.save();
      const collision = sim.lastDynamicCollision ?? sim.poseReport?.collision ?? sim.directContactTrace?.trials.findLast(({ collision }) => !!collision)?.collision;
      for (const { part, a, b, r, tip } of bodyColliders(sim.body, sim.rig)) {
        const start = this.project(a), end = this.project(b);
        const radius = Math.max(1, ...[v(r), v(0, r), v(0, 0, r)].map((offset) => {
          const edge = this.project(add(a, offset));
          return Math.hypot(start.x - edge.x, start.y - edge.y);
        }));
        ctx.lineCap = 'round';
        ctx.strokeStyle = collision?.part === part ? '#fc977085' : '#91e4d563';
        ctx.lineWidth = tip === undefined ? radius * 2 : radius * (1 + tip / r);
        ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.lineTo(end.x + .01, end.y); ctx.stroke();
      }
      if (collision) {
        const at = this.project(collision.point);
        pixelRect(ctx, at.x - 2, at.y - 2, 5, 5, '#ff9876');
        label(ctx, `${collision.part} / ${collision.obstacle} · ${(collision.depth * 100).toFixed(1)}cm`, at, '#ffe0c9');
      }
      ctx.restore();
    }
    if (view.motion) {
      const trace = sim.actionTelemetry.trace;
      for (let i = 1; i < trace.length; i++) {
        line(ctx, this.project(trace[i - 1].center), this.project(trace[i].center), 1, '#fdf0a2');
        line(ctx, this.project(trace[i - 1].endpoint), this.project(trace[i].endpoint), 1, '#99ddc9');
      }
    }
    if (view.avoidance && sim.avoidance) {
      const { original, candidates, path } = sim.avoidance;
      for (const group of [...candidates.map((points) => ({ points, color: '#eea67b6b', width: 1 })),
        { points: original, color: '#e6ba8a', width: 1 }, { points: path, color: '#83ffe6', width: 2 }]) {
        for (let i = 1; i < group.points.length; i++) {
          line(ctx, this.project(group.points[i - 1]), this.project(group.points[i]), group.width, group.color);
        }
      }
    }
    if (view.quality) ctx.drawImage(this.qualityLayer, 0, 0);
    if (view.contacts) {
      for (const { contact, footprint, limb } of sim.occupiedContacts()) {
        ctx.strokeStyle = LIMB_COLOR[limb];
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < 20; i++) {
          const mark = pointOnFootprint(footprint, Math.PI * 2 * i / 20);
          const point = add(contact.point, add(scale(contact.surfaceRight ?? v(1), mark.x), scale(contact.surfaceUp ?? v(0, 1), mark.y)));
          const at = this.project(point);
          if (!i) ctx.moveTo(at.x, at.y);
          else ctx.lineTo(at.x, at.y);
        }
        ctx.closePath();
        ctx.stroke();
      }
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
      if (state.contact && (view.ids || aim)) pixelRect(ctx, p.x - 1, p.y - 1, 3, 3, color);
      if (view.targets) {
        const target = this.project((sim.actionLimb === id ? sim.actionTarget : undefined) ?? state.contact?.point ?? state.point);
        if (Math.hypot(target.x - p.x, target.y - p.y) > 2) {
          pixelRect(ctx, target.x - 3, target.y, 7, 1, color);
          pixelRect(ctx, target.x, target.y - 3, 1, 7, color);
        }
      }
    }
    if (target && this.camera.mode === 'follow') {
      const p = this.project(target.point);
      ctx.strokeStyle = '#ffe2a2';
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(p.x) - 3.5, Math.round(p.y) - 3.5, 7, 7);
      pixelRect(ctx, p.x, p.y, 1, 1, '#fff4cc');
    }
    if (aim && this.camera.mode === 'follow' && sim.canOperate) this.drawAim(aim, selected, view);
    else if (view.range) {
      const { root, maxReach, end } = sim.rig.limbs[selected];
      const reach = sim.reachDebug?.limb === selected ? sim.reachDebug : null;
      const targetPoint = reach?.goal ?? end;
      const marked = reach && sim.lastReachInput?.limb === selected ? sim.lastReachInput.target : undefined;
      const panel = sim.holdVolumes.find(({ id }) => id === marked?.holdId)?.panel ?? sim.panelAt(targetPoint);
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = '#95c4cf';
      this.rangeRing(root, targetPoint, reachSectionRadius(root, targetPoint, maxReach, panel), panel);
      const planned = reach && sim.reachLevels?.root;
      if (planned) {
        ctx.strokeStyle = sim.reachLevels?.cooperation ? '#f5c378' : '#b2e4cf';
        this.rangeRing(planned, targetPoint, reachSectionRadius(planned, targetPoint, maxReach, panel), panel);
      }
      if (reach && sim.reachLevels?.path) {
        ctx.strokeStyle = '#f2bb72';
        ctx.beginPath();
        sim.reachLevels.path.forEach((item, i) => {
          const p = this.project(item);
          if (i) ctx.lineTo(p.x, p.y);
          else ctx.moveTo(p.x, p.y);
        });
        ctx.stroke();
      }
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
      this.arrow({ x: 27, y: this.raster.height - 52 }, this.projection.direction(this.panels.length ? v(0, -1) : gravityDirection(sim.wallAngle), sim.rig.centerOfMass), 24, '#b64e3b');
      label(ctx, 'G', { x: 18, y: this.raster.height - 54 }, '#3a3128');
    }
  }

  private sampleTechnique(limb: Limb | undefined, flag: boolean, sim: Simulation, now: number): void {
    if (limb) {
      const current = this.techniqueTrail;
      const recentFlag = current?.flag && now - (current.samples.at(-1)?.time ?? -Infinity) < 130;
      if (flag || !recentFlag) {
        if (!current || current.limb !== limb || current.flag !== flag) this.techniqueTrail = { limb, flag, samples: [] };
        const samples = this.techniqueTrail!.samples;
        const point = sim.rig.limbs[limb].end;
        const previous = samples.at(-1);
        if (!previous || now - previous.time >= 26 && distance(point, previous.point) >= .012) samples.push({ point, time: now });
      }
    }
    if (this.techniqueTrail) {
      const lifetime = this.techniqueTrail.flag ? 400 : 270;
      this.techniqueTrail.samples = this.techniqueTrail.samples.filter(({ time }) => now - time < lifetime).slice(-9);
      if (!this.techniqueTrail.samples.length) {
        this.techniqueTrail = undefined;
        this.lastFrame = undefined;
      }
    }
  }

  private drawTechnique(now: number): void {
    const trail = this.techniqueTrail;
    if (!trail || trail.samples.length < 2 || this.feedbackVisual <= 0) return;
    const ctx = this.ctx;
    const lifetime = trail.flag ? 400 : 270;
    const color = LIMB_COLOR[trail.limb];
    const points = trail.samples.map(({ point, time }) => ({ at: this.project(point), fade: 1 - (now - time) / lifetime }));
    ctx.save();
    for (let i = 1; i < points.length; i++) {
      ctx.globalAlpha = (trail.flag ? .85 : .65) * points[i - 1].fade * this.feedbackVisual;
      if (trail.flag) line(ctx, points[i - 1].at, points[i].at, 4, '#273735');
      line(ctx, points[i - 1].at, points[i].at, trail.flag ? 2 : 1.5, color);
    }
    const tip = points.at(-1)!;
    ctx.globalAlpha = .85 * tip.fade * this.feedbackVisual;
    ctx.strokeStyle = color;
    const radius = trail.flag ? 5 : 4;
    if (trail.flag) {
      ctx.beginPath();
      ctx.arc(tip.at.x, tip.at.y, radius, 0, 2 * Math.PI);
      ctx.stroke();
    } else ctx.strokeRect(Math.round(tip.at.x) - radius, Math.round(tip.at.y) - radius, radius * 2, radius * 2);
    ctx.restore();
  }

  private drawFeedback(now: number, pixel: number): void {
    const ctx = this.ctx;
    ctx.save();
    for (const { start, event, reduced } of this.impulses) {
      if ((event.type === 'ContactGood' || event.type === 'ContactPerfect') && event.limb) {
        const point = this.project(event.point);
        const showLabel = !this.impulses.some(({ event: later, start: time }) => later.holdId === event.holdId &&
          (later.type === 'ContactPerfect' || (this.contactFeedbackMode === 'text' && later.type === 'ContactGood')) && time > start);
        this.drawContactQuality(point, event.limb, event.type === 'ContactPerfect', now - start, pixel, reduced, showLabel);
        continue;
      }
      const finish = event.type === 'finish';
      const t = (now - start) / (finish ? 760 : 220);
      const p = this.project(event.point);
      const attack = event.type === 'burst' || event.type === 'push' || event.type === 'impact';
      const reach = 3 + t * (finish ? 22 : attack ? 12 : 7);
      ctx.globalAlpha = Math.max(0, 1 - t) * (finish ? 1 : this.feedbackVisual);
      const color = finish || attack ? '#ffe1a0' : event.limb ? LIMB_COLOR[event.limb] : '#e8b19d';
      if (finish) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, (reduced ? 11 : 6 + t * 24) * pixel, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, pixel);
        ctx.stroke();
        if (reduced) continue;
      }
      for (let i = 0; i < (finish ? 8 : 4); i++) {
        const angle = i * (finish ? Math.PI / 4 : Math.PI / 2) + Math.PI * .25;
        const x = Math.cos(angle), y = Math.sin(angle);
        line(ctx, { x: p.x + x * reach, y: p.y + y * reach },
          { x: p.x + x * (reach + (attack ? 4 : 2)), y: p.y + y * (reach + (attack ? 4 : 2)) }, 1, color);
      }
    }
    ctx.restore();
  }

  private drawContactQuality(point: Vec2, limb: Limb, perfect: boolean, age: number, pixel: number, reduced: boolean, showLabel: boolean): void {
    const ctx = this.ctx;
    const { ringMs, labelMs } = CONTACT_FEEDBACK;
    const mode = this.contactFeedbackMode;
    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.scale(pixel, pixel);
    if (mode !== 'text' && age < ringMs) {
      const t = age / ringMs;
      const radius = reduced ? 8 : 4 + 11 * t;
      ctx.globalAlpha = (reduced ? 1 : 1 - t) * this.feedbackVisual;
      ctx.strokeStyle = perfect ? '#ffd675' : '#e2eee2';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, 2 * Math.PI);
      ctx.stroke();
      if (perfect && !reduced) for (let i = 0; i < 4; i++) {
        const angle = (i + .37) * Math.PI * .5;
        const scatter = radius + 3 + 5 * t;
        pixelRect(ctx, Math.cos(angle) * scatter, Math.sin(angle) * scatter, 2, 2, '#fff1b8');
      }
    }
    if (showLabel && (mode === 'text' || (mode === 'both' && perfect)) && age < labelMs) {
      ctx.globalAlpha = (reduced ? 1 : clamp((labelMs - age) / 200, 0, 1)) * this.feedbackVisual;
      ctx.font = 'bold 10px monospace';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#253532';
      ctx.fillStyle = perfect ? '#ffe199' : '#f4db9b';
      const label = mode === 'text' ? contactFeedbackLabel(perfect ? 'Perfect' : 'Good', limb) : 'PERFECT';
      const y = isHand(limb) ? -16 : 23;
      ctx.strokeText(label, 0, y);
      ctx.fillText(label, 0, y);
    }
    ctx.restore();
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
    if (this.panels.length) { this.drawPanels(ctx); return; }
    const { minX, maxX, minY, maxY } = this.route.bounds;
    const theta = rad(this.route.wallAngle);
    const w = (x: number, y: number, z = 0) => this.project(v(x, y, z));
    const floor = (x: number, span: number, lift = 0) =>
      w(x, minY + span * Math.sin(theta) + lift * Math.cos(theta), span * Math.cos(theta) - lift * Math.sin(theta));
    const span = maxX - minX;
    const height = maxY - minY;
    const section = (x: number, y: number) => w(minX + span * x, minY + height * y);
    poly(ctx, [floor(minX - 1.7, -1.8), floor(maxX + 1.7, -1.8), floor(maxX + 1.7, 2.5), floor(minX - 1.7, 2.5)], '#364f47');
    for (let x = minX - 1.4; x < maxX + 1.6; x += .34) line(ctx, floor(x, -1.8), floor(x, 2.5), 1, '#567065');
    for (let z = -1.75; z < 2.5; z += .34) line(ctx, floor(minX - 1.7, z), floor(maxX + 1.7, z), 1, '#567065');
    poly(ctx, [w(minX,minY,-.17), w(minX,maxY,-.17), w(maxX,maxY,-.17), w(maxX,minY,-.17)], '#635e52');
    poly(ctx, [w(minX,minY), w(minX,maxY), w(minX,maxY,-.17), w(minX,minY,-.17)], '#aa9273');
    poly(ctx, [w(maxX,minY), w(maxX,maxY), w(maxX,maxY,-.17), w(maxX,minY,-.17)], '#746354');
    poly(ctx, [w(minX,maxY), w(maxX,maxY), w(maxX,maxY,-.17), w(minX,maxY,-.17)], '#d9bc94');
    const panels: [number[][], string][] = [
      [[[0,0],[1,0],[1,1],[0,1]], '#bca386'],
      [[[0,0],[.26,0],[.34,.71],[.24,1],[0,1]], '#a88d73'],
      [[[.24,1],[.47,1],[.55,.88],[.34,.71]], '#d4b68d'],
      [[[.55,.88],[.47,1],[1,1],[1,.79],[.79,.57]], '#b69a7f'],
      [[[.79,.57],[1,.79],[1,0],[.7,0],[.63,.23]], '#a38970'],
      [[[0,0],[.26,0],[.34,.71],[.55,.88],[.79,.57],[.63,.23],[.7,0]], '#c5aa87'],
    ];
    for (const [points, color] of panels) poly(ctx, points.map(([x,y]) => section(x,y)), color);
    let seed = 183;
    for (let i = 0; i < 460; i++) {
      seed = seed * 16807 % 2147483647;
      const x = .018 + (seed % 997) / 997 * .96;
      seed = seed * 16807 % 2147483647;
      const y = .018 + (seed % 919) / 919 * .96;
      const p = section(x, y);
      pixelRect(ctx, p.x, p.y, i % 3 + 1, 1, i % 3 ? '#ceaf89' : '#a48b70');
    }
    line(ctx, w(minX,minY), w(minX,maxY), 2, '#8c775f');
    line(ctx, w(maxX,minY), w(maxX,maxY), 2, '#7e6752');
    line(ctx, w(minX,minY), w(maxX,minY), 2, '#726356');
    line(ctx, w(minX,maxY), w(maxX,maxY), 1, '#ddbd96');
    const padding = [floor(minX - .15, .12, .08), floor(maxX + .15, .12, .08), floor(maxX + .15, 1.18, .08), floor(minX - .15, 1.18, .08)];
    poly(ctx, [padding[2], padding[3], floor(minX - .15, 1.18), floor(maxX + .15, 1.18)], '#485a76');
    poly(ctx, padding, '#6f92a2');
    line(ctx, floor(minX - .12, 1.12, .08), floor(maxX + .12, 1.12, .08), 2, '#a1bdba');
    for (const x of [.25, .5, .75]) line(ctx, floor(minX + span * x, .13, .08), floor(minX + span * x, 1.12, .08), 1, '#526e81');
  }

  private drawPanels(ctx: CanvasRenderingContext2D): void {
    const { minX, maxX } = this.route.bounds;
    const floor = (x: number, z: number, y = 0) => this.project(v(x, y, z));
    const left = minX - 6.7, right = maxX + 6.7, back = -4.3, front = 7;
    poly(ctx, [floor(left,back),floor(right,back),floor(right,front),floor(left,front)], GYM_COLORS.floor);
    for (let x = left + .75; x < right; x += 1.50) line(ctx, floor(x,back), floor(x,front), 1, GYM_COLORS.floorSeam);
    for (let z = -3.85; z < front; z += 1.45) line(ctx, floor(left,z), floor(right,z), 1, GYM_COLORS.floorSeam);
    for (const patch of floorWindowLight(this.route.bounds, 0)) poly(ctx, patch.map(point => this.project(point)), '#fff0bec7');
    this.drawSceneryShadows(ctx, this.scenery);
    this.drawGymStructure(ctx);
    const skin = this.panels.flatMap((panel, i) => {
      const material = panel.segment.material?.color ?? GYM_WALL_PALETTE[i % GYM_WALL_PALETTE.length];
      return panelSurfaces(panel).map((face) => ({ face,
        color: material, shade: face.kind === 'top' ? 1 : .74 }));
    });
    for (const { face, color, shade } of skin.filter(({ face }) => this.projection.facing(face.normal, face.points[0]))
      .sort((a,b) => this.surfaceDepth(a.face) - this.surfaceDepth(b.face))) {
      poly(ctx, face.points.map((point) => this.project(point)), gymTone(color, face.normal, shade));
    }
    for (const panel of this.panels) {
      if (!this.projection.facing(panel.normal, panel.origin)) continue;
      const { width, length } = panel.segment;
      const p = (x: number, y: number) => this.project(panel.at(v(x,y)));
      const face = panel.face.map((point) => this.project(point));
      for (const { face, color } of gymPanelInlays(panel)) {
        poly(ctx, face.points.map(point => this.project(point)), gymTone(Number.parseInt(color.slice(1), 16), face.normal));
      }
      for (const patch of wallWindowLight(this.route.bounds, panel)) poly(ctx, patch.map(point => this.project(point)), '#fff0bdac');
      line(ctx, face[3], face[2], 1, '#f5dec182');
      line(ctx, face[0], face[3], 1, '#4b585c8c');
      line(ctx, face[1], face[2], 1, '#4b585c8c');
      for (let x = -width / 2 + 1.2; x < width / 2 - .25; x += 1.2) {
        line(ctx, p(x,.018), p(x,length-.018), 1, '#715e4829');
      }
      for (let y = .16; y < length; y += .26) for (let x = -width/2 + .16; x < width/2; x += .26) {
        const q = p(x,y);
        pixelRect(ctx,q.x,q.y,1,1,'#334b4829');
      }
    }
    const pad = routePad(this.panels[0], this.route.landingZone);
    const [a, b, c, d] = [floor(pad.minX,pad.minZ,pad.height), floor(pad.maxX,pad.minZ,pad.height),
      floor(pad.maxX,pad.maxZ,pad.height), floor(pad.minX,pad.maxZ,pad.height)];
    poly(ctx,[b,c,floor(pad.maxX,pad.maxZ),floor(pad.maxX,pad.minZ)],GYM_COLORS.padEdge);
    poly(ctx,[c,d,floor(pad.minX,pad.maxZ),floor(pad.maxX,pad.maxZ)],GYM_COLORS.padEdge);
    poly(ctx,[a,b,c,d],GYM_COLORS.pad);
    for (const patch of floorWindowLight(this.route.bounds, pad.height, pad)) poly(ctx, patch.map(point => this.project(point)), '#f9dd9d62');
    line(ctx,c,d,2,GYM_COLORS.padLight);
    for (const [start, end] of gymMatSeams(pad)) line(ctx, this.project(start), this.project(end), 1, GYM_COLORS.padSeam);
  }

  private drawSceneryShadows(ctx: CanvasRenderingContext2D, facets: readonly GymFacet[]): void {
    ctx.beginPath();
    for (const { face, castsShadow } of facets) {
      if (!castsShadow) continue;
      const points = face.points.map(point => this.project(shadowOnFloor(point)));
      const winding = points.reduce((sum, point, i) => {
        const next = points[(i + 1) % points.length];
        return sum + point.x * next.y - next.x * point.y;
      }, 0);
      if (winding < 0) points.reverse();
      ctx.moveTo(points[0].x, points[0].y);
      for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
      ctx.closePath();
    }
    ctx.fillStyle = '#2b474954';
    ctx.fill();
  }

  private drawGymStructure(ctx: CanvasRenderingContext2D): void {
    const faces = gymStructure(this.route.bounds).flatMap(({ center, size, color, light }) => {
      const corner = (x: number, y: number, z: number) => add(center, v(x * size.x / 2, y * size.y / 2, z * size.z / 2));
      const faces = [
        { axis: v(0,0,1), points: [corner(-1,-1,1), corner(1,-1,1), corner(1,1,1), corner(-1,1,1)], shade: 1 },
        { axis: v(1), points: [corner(1,-1,1), corner(1,-1,-1), corner(1,1,-1), corner(1,1,1)], shade: .87 },
        { axis: v(-1), points: [corner(-1,-1,-1), corner(-1,-1,1), corner(-1,1,1), corner(-1,1,-1)], shade: .91 },
        { axis: v(0,1), points: [corner(-1,1,1), corner(1,1,1), corner(1,1,-1), corner(-1,1,-1)], shade: 1.07 },
        { axis: v(0,-1), points: [corner(-1,-1,-1), corner(1,-1,-1), corner(1,-1,1), corner(-1,-1,1)], shade: .94 },
      ];
      return faces.filter(({ axis }) => this.projection.facing(axis, center)).map(({ axis, points, shade }) => ({
        projected: points.map((point) => this.project(point)), depth: this.projection.project(center).z,
        color: light ? color : gymTone(Number.parseInt(color.slice(1), 16), axis, shade),
      }));
    });
    for (const face of [...faces, ...this.sceneryFaces(this.scenery.filter(({ foreground }) => !foreground))].sort((a, b) => a.depth - b.depth)) {
      poly(ctx, face.projected, face.color);
    }
  }

  private sceneryFaces(facets: readonly GymFacet[]) {
    const faces: { projected: Vec2[]; depth: number; color: string }[] = [];
    for (const { face, color } of facets) {
      if (this.projection.facing(face.normal, face.points[0])) faces.push({
        projected: face.points.map((point) => this.project(point)), depth: this.surfaceDepth(face),
        color: gymTone(Number.parseInt(color.slice(1), 16), face.normal, 1.08),
      });
    }
    return faces;
  }

  private drawScenery(ctx: CanvasRenderingContext2D, facets: readonly GymFacet[]): void {
    for (const { projected, color } of this.sceneryFaces(facets).sort((a, b) => a.depth - b.depth)) poly(ctx, projected, color);
  }

  private hold(ctx: CanvasRenderingContext2D, volume: HoldVolume, names: boolean): void {
    const art = this.rockArt.get(volume);
    if (!art) return;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(art.canvas, art.x, art.y, art.width, art.height);
    ctx.imageSmoothingEnabled = false;
    if (names) label(ctx, volume.id, art.label, '#5a4f3e');
  }

  private surfaceDepth(face: Surface): number {
    return face.points.reduce((sum, point) => sum + this.projection.project(point).z, 0) / face.points.length;
  }

  private paintHold(ctx: CanvasRenderingContext2D, volume: HoldVolume, mark?: RouteLandmark): void {
    const { hold, surfaces } = volume;
    const pigment = hold.color ?? HOLD_COLORS[hold.type][1];
    if (hold.onRoute === false) ctx.globalAlpha = .61;
    const visible = surfaces.map((face, index) => ({ face, index })).filter(({ face }) => this.projection.facing(face.normal, face.points[0]))
      .sort((a,b) => this.surfaceDepth(a.face) - this.surfaceDepth(b.face));
    const view = this.projection.frameForRendering();
    const halfway = unit(add(GYM_SUN, view.perspective ? unit(sub(view.eye, volume.point)) : view.near));
    const normalAt = resinNormals(hold, surfaces);
    const roughness = resinRoughness(hold);
    const seed = resinSeed(hold);
    for (const { face: surface, index } of visible) {
      const { kind, points } = surface;
      const face = points.map((point) => this.project(point));
      const normal = unit(points.reduce((sum,p) => add(sum,normalAt(surface,p)), v()), surface.normal);
      const depth = points.reduce((sum, p) => sum + (volume.panel?.local(p).z ?? p.z), 0) / points.length;
      poly(ctx, face, resinPixel(pigment, normal, GYM_SUN, halfway, kind === 'top' ? roughness : RESIN.sideRoughness,
        kind === 'top' ? resinDepthShade(hold, depth) : 1, kind !== 'top'));
      // Draw surface-anchored samples before the nearer faces and wall-depth cutout.
      const [a, b, c] = face;
      const area = Math.abs((b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x)) / 2;
      const count = Math.min(24, Math.floor(area / 3 + resinNoise(seed,index)));
      for (let j = 0; j < count; j++) {
        const key = index * 76 + j * 3;
        const r = Math.sqrt(resinNoise(seed, key)), s = resinNoise(seed, key+1);
        const x = a.x + r * ((1-s)*(b.x-a.x) + s*(c.x-a.x));
        const y = a.y + r * ((1-s)*(b.y-a.y) + s*(c.y-a.y));
        ctx.fillStyle = resinNoise(seed,key+2) < .62 ? RESIN.darkGrain + '2c' : RESIN.lightGrain + '49';
        const grain = 1 / ROCK_ART_SCALE;
        ctx.fillRect(Math.floor(x / grain) * grain,Math.floor(y / grain) * grain,grain,grain);
      }
    }
    if (mark) {
      const kinds = mark === 'finish' ? ['leftHand'] as const : ['leftHand', 'leftFoot'] as const;
      for (const shape of kinds.flatMap((limb) => contactOutlines(volume, limb))) {
        ctx.beginPath();
        shape.map((p) => this.project(p)).forEach((p,i) => i ? ctx.lineTo(p.x,p.y) : ctx.moveTo(p.x,p.y));
        ctx.closePath();
        ctx.strokeStyle = mark === 'start' ? '#c6ffc0' : '#ffdf91';
        ctx.lineWidth = mark === 'start' ? 1 : 1.5;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawAim(aim: Preview, id: Limb, view: Overlays): void {
    const ctx = this.ctx;
    const origin = this.project(aim.origin);
    const end = this.project(aim.target);
    const color = aim.pose ? '#4e703e' : '#ad583a';
    ctx.save();
    ctx.strokeStyle = aim.pose ? '#607e536f' : '#824a3e76';
    ctx.setLineDash([3, 4]);
    if (view.range) {
      this.rangeRing(aim.fromRoot, aim.target, aim.projectedRange, aim.region);
    }
    if (view.targets) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(origin.x, origin.y);
      for (let i = 1; i <= 16; i++) {
        const point = this.project(aim.path?.[i] ?? reachPathPoint(aim.origin, aim.target, i / 16, aim.adjusting ?? false, aim.normal, aim.lipClearance, aim.via));
        ctx.lineTo(point.x, point.y);
      }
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
      const volume = this.volumes.find((item) => item.id === hold.id);
      const art = volume && this.rockArt.get(volume);
      if (volume && art) {
        const side = isHand(id) ? 'hand' : 'foot';
        art.areas[side] ??= contactOutlines(volume, id).map((outline) => outline.map((point) => this.project(point)));
        for (const region of art.areas[side]) {
          ctx.beginPath();
          region.forEach((point, i) => i ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
          ctx.closePath();
          ctx.strokeStyle = '#f8dd94'; ctx.lineWidth = 1; ctx.stroke();
        }
      }
    }
    pixelRect(ctx, end.x - 4, end.y, 9, 1, color);
    pixelRect(ctx, end.x, end.y - 4, 1, 9, color);
    pixelRect(ctx, end.x - 1, end.y - 1, 3, 3, LIMB_COLOR[id]);
  }

  private rangeRing(root: Vec3, target: Vec3, radius: number, panel?: SegmentFrame): void {
    const p = panel?.local(root) ?? root;
    const depth = panel?.local(target).z ?? target.z;
    this.ctx.beginPath();
    for (let i = 0; i <= 36; i++) {
      const angle = i / 36 * Math.PI * 2;
      const local = v(p.x + Math.cos(angle) * radius, p.y + Math.sin(angle) * radius, depth);
      const at = this.project(panel?.at(local) ?? local);
      if (i === 0) this.ctx.moveTo(at.x, at.y);
      else this.ctx.lineTo(at.x, at.y);
    }
    this.ctx.stroke();
  }

  get transparentParts() {
    return this.canvas.dataset.characterMode === 'model' || this.canvas.dataset.characterMode === 'pixel'
      ? this.character?.visibleFades ?? [] : this.actor.transparentParts;
  }

  private drawCollisionFaces(faces: readonly Surface[], color: string): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const { points } of faces) {
      const [first, ...rest] = points.map((point) => this.project(point));
      ctx.moveTo(first.x, first.y);
      for (const { x, y } of rest) ctx.lineTo(x, y);
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawSupportForces(sim: Simulation): void {
    if (!sim.support) return;
    const weight = Math.max(1, length(sim.support.gravity));
    for (const id of LIMBS) {
      const contact = sim.limbs[id].contact;
      const load = sim.support.limbs[id];
      if (!contact) continue;
      const start = this.project(contact.point);
      const end = this.project(add(contact.point, scale(load.force, .48 / weight)));
      const color = LIMB_COLOR[id];
      line(this.ctx, start, end, 2, color);
      pixelRect(this.ctx, end.x - 1, end.y - 1, 3, 3, color);
      label(this.ctx, `${load.demand.toFixed(1)} / ${(load.ratio * 100).toFixed(0)}%`, end, color);
    }
  }

  private drawContactRegions(sim: Simulation, limb: Limb, areas: boolean, optimal: boolean, assist?: AssistReading): void {
    const ctx = this.ctx;
    const stroke = (points: readonly Vec3[]) => {
      if (points.length < 2) return;
      ctx.beginPath();
      points.forEach((point, i) => {
        const { x, y } = this.project(point);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      });
      ctx.closePath();
      ctx.stroke();
    };
    ctx.save();
    ctx.lineWidth = 1;
    for (const volume of sim.holdVolumes) {
      if (!hasContactSurface(volume.hold, limb)) continue;
      const valid = contactOutlines(volume, limb);
      const radius = assist && (assist.targetHold === volume.id ? assist.identificationRadius :
        assistEnvelope(volume, limb, assist.baseRadius, assist.baseBestRadius, assist.mode).identificationRadius);
      if (radius && radius > 0) {
        ctx.strokeStyle = assist.targetHold === volume.id ? '#92ffdd' : '#72e6d1a0';
        ctx.setLineDash([2, 3]);
        for (const points of valid) {
          if (points.length < 2) continue;
          const right = volume.panel?.right ?? v(1);
          const up = volume.panel?.up ?? v(0, 1);
          stroke(Array.from({ length: 32 }, (_, index) => {
            const angle = index * Math.PI / 16;
            const heading = add(scale(right, Math.cos(angle)), scale(up, Math.sin(angle)));
            const edge = points.reduce((best, point) => dot(point, heading) > dot(best, heading) ? point : best);
            return add(edge, scale(heading, radius));
          }));
        }
      }
      if (areas) {
        ctx.setLineDash([]);
        ctx.strokeStyle = '#94c9ff';
        valid.forEach(stroke);
      }
      if (optimal) {
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = '#ffe1a0';
        contactOutlines(volume, limb, true).forEach(stroke);
        for (const at of contactOptima(volume, limb).map((point) => this.project(point))) {
          pixelRect(ctx, at.x - 1, at.y - 1, 3, 3, '#ffe1a0');
        }
      }
    }
    if (assist) {
      const reading = assist.trigger ? assist : sim.contactAssist?.limb === limb && sim.contactAssist.trigger ? sim.contactAssist : assist;
      const trace = sim.directContactTrace;
      const failedPoint = trace?.limb === limb && trace.target?.holdId === reading.targetHold ? trace.target?.point : undefined;
      const candidate = reading.candidate?.point ?? failedPoint;
      const before = this.project(reading.origin);
      ctx.setLineDash([]);
      ctx.strokeStyle = '#dfffda';
      ctx.strokeRect(before.x - 2.5, before.y - 2.5, 5, 5);
      if (candidate) {
        const after = this.project(candidate);
        const color = reading.candidate ? '#abffe6' : '#ffb090';
        line(ctx, before, after, 1, color);
        ctx.strokeStyle = color;
        ctx.strokeRect(after.x - 3.5, after.y - 3.5, 7, 7);
        label(ctx, reading.targetHold ?? reading.candidate?.hold.id ?? '', { x: after.x, y: after.y - 8 }, color);
      }
    }
    ctx.restore();
  }

  private drawContactEndpoints(sim: Simulation, selected: Limb): void {
    const ctx = this.ctx;
    ctx.save();
    for (const id of LIMBS) {
      const { root } = sim.rig.limbs[id];
      const shoulder = this.project(root);
      const tip = this.project(sim.rig.limbs[id].end);
      const anchor = sim.limbs[id].contact?.point;
      const visual = id === selected ? this.contactMarkers(sim.rig, id) : undefined;
      ctx.strokeStyle = LIMB_COLOR[id];
      ctx.strokeRect(shoulder.x - 2.5, shoulder.y - 2.5, 5, 5);
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, id === selected ? 5 : 3, 0, Math.PI * 2);
      ctx.stroke();
      if (visual) {
        const drawn = this.project(visual.tip);
        const palm = visual.palm && this.project(visual.palm);
        if (palm) {
          line(ctx, palm, drawn, 1, '#dfb8ff');
          pixelRect(ctx, palm.x - 1, palm.y - 1, 3, 3, '#dfb8ff');
        }
        ctx.strokeStyle = '#dfb8ff';
        ctx.strokeRect(drawn.x - 3, drawn.y - 3, 6, 6);
      }
      if (anchor) {
        const at = this.project(anchor);
        line(ctx, tip, at, 1, '#fff3b6');
        pixelRect(ctx, at.x - 2, at.y, 5, 1, '#fff3b6');
        pixelRect(ctx, at.x, at.y - 2, 1, 5, '#fff3b6');
      }
    }
    const trace = sim.directContactTrace;
    if (trace?.limb === selected && trace.outcome) {
      const tip = this.project(trace.attempted);
      label(ctx, trace.outcome, { x: tip.x, y: tip.y + 11 }, '#ffb090');
    }
    ctx.restore();
  }

  contactMarkers(rig: Simulation['rig'], limb: Limb) {
    return this.canvas.dataset.characterMode === 'original' ? undefined : this.character?.contactMarkers(rig, limb);
  }

  private drawActor(sim: Simulation, names: boolean, now: number, moving: number, focus: Limb | undefined,
    targets: readonly Vec3[], candidate: string | undefined, strained: boolean): void {
    const { rig, body, holdVolumes: volumes } = sim;
    const ctx = this.ctx;
    const chest = this.project(rig.chest);
    const pelvis = this.project(rig.pelvis);
    const head = this.project(rig.head);
    const attire: Record<string, [number, string]> = {};
    const loadAlerts = LIMBS.map((id) => sim.limbs[id].instability >= 44 ? 2 : sim.limbs[id].instability >= 12 || sim.limbs[id].loadRatio > 1.12 ? 1 : 0);
    const alerts = loadAlerts.join('');
    for (const id of LIMBS) {
      const hand = isHand(id);
      attire[`${id}Upper`] = hand ? [9, '#b46849'] : [12, '#40595e'];
      attire[`${id}Lower`] = hand ? [8, '#cc9467'] : [9, '#567174'];
      const width = hand ? body.handWidthCm / DEFAULT_BODY.handWidthCm : body.footWidthCm / DEFAULT_BODY.footWidthCm;
      attire[`${id}End`] = [Math.max(4, Math.round(8 * width)), hand ? '#e6b580' : '#394e50'];
    }
    const order = [...LIMBS.map((id) => `${id}Upper`), ...LIMBS.map((id) => `${id}Lower`), 'torso', 'pelvis', 'head', ...LIMBS.map((id) => `${id}End`)];
    const contacts = LIMBS.map((id) => sim.limbs[id].contact?.style ?? '').join('/');
    if (this.parts?.rig !== rig || this.parts.contacts !== contacts || this.parts.alerts !== alerts) {
      const items = order.map((id, layer) => {
        const { start, end } = rig.bones[id];
        const tip = this.projectDepth(end);
        const bodyWidth = id === 'torso' ? body.shoulderWidthCm / DEFAULT_BODY.shoulderWidthCm : body.hipWidthCm / DEFAULT_BODY.hipWidthCm;
        const padding = this.skin[id] ? 48 : id === 'head' ? 25 : id === 'pelvis' || id === 'torso' ? 18 * bodyWidth
          : Math.max(7, attire[id][0] * .5 + 3);
        const limb = LIMBS.find((limb) => id.startsWith(limb));
        return { id, limb, start: id === 'head' ? tip : this.projectDepth(start), end: tip, padding, layer: this.skin[id]?.layer ?? layer };
      }).sort((a,b) => a.layer - b.layer);
      this.parts = { rig, contacts, alerts, items };
    }
    const model = this.character?.available && this.characterMode !== 'original' ? this.character : undefined;
    ctx.save();
    this.clipWall(ctx);
    ctx.beginPath();
    for (const { id } of this.parts.items) {
      const bone = rig.bones[id];
      const width = id === 'torso' ? 22 : id === 'head' ? 16 : id === 'pelvis' ? 18 : attire[id][0] * .8;
      const a = this.project(this.wallShadow(bone.start)), b = this.project(this.wallShadow(bone.end));
      const radius = width * (model ? .4 : .5);
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const x = radius * Math.sin(angle), y = -radius * Math.cos(angle);
      ctx.moveTo(a.x + x, a.y + y);
      ctx.lineTo(b.x + x, b.y + y);
      ctx.arc(b.x, b.y, radius, angle - Math.PI / 2, angle + Math.PI / 2);
      ctx.lineTo(a.x - x, a.y - y);
      ctx.arc(a.x, a.y, radius, angle + Math.PI / 2, angle + 3 * Math.PI / 2);
      ctx.closePath();
    }
    ctx.fillStyle = model ? '#203e4355' : '#203e437d';
    if (model || this.characterMode === 'original') ctx.fill();
    ctx.restore();
    for (const volume of volumes) this.hold(ctx, volume, names);
    for (const volume of volumes) {
      const art = this.rockArt.get(volume);
      if (!art) continue;
      const finish = this.impulses.find(({ event }) => event.holdId === volume.id && event.type === 'finish');
      const contact = this.impulses.find(({ event }) => event.holdId === volume.id &&
        ['grip', 'step', 'regrip', 'ContactGood', 'ContactPerfect'].includes(event.type));
      const flash = contact ? Math.max(0, 1 - (now - contact.start) / 270) : 0;
      const highlight = finish ? Math.max(0, 1 - (now - finish.start) / 760)
        : Math.max(volume.id === candidate ? .40 : 0, flash * this.feedbackVisual);
      if (!highlight) continue;
      ctx.save();
      ctx.globalAlpha = highlight;
      ctx.drawImage(art.outline, art.x, art.y, art.width, art.height);
      ctx.restore();
    }
    if (model && this.characterMode !== 'original') {
      const points = focus && (moving & (1 << LIMBS.indexOf(focus)))
        ? [...(targets ?? []), this.projectDepth(rig.limbs[focus].end)] : targets ?? [];
      const layer = model.render(sim, this.projection, this.camera, this.faces, this.characterMode,
        this.characterPixelHeight, points, this.depth, (p) => this.projectDepth(p), now,
        strained && this.strain ? { feedback: this.strain, gain: this.strainVisual } : undefined);
      if (layer) {
        ctx.save();
        ctx.resetTransform();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(layer, 0, 0, this.canvas.width, this.canvas.height);
        ctx.restore();
        this.canvas.dataset.characterMode = this.characterMode;
        return;
      }
    }
    if (this.characterMode !== 'original') {
      this.canvas.dataset.characterMode = this.character ? 'unavailable' : 'loading';
      return;
    }
    this.canvas.dataset.characterMode = 'original';
    this.actor.draw(ctx, this.parts.items, (ctx, id) => {
      const bone = rig.bones[id];
      const segmentLimb = LIMBS.find((idPart) => id.startsWith(idPart));
      const detail = this.strainVisual * (this.strain?.tremor[segmentLimb!] ?? 0);
      const jitter = Math.round(Math.sin(now * .058 + LIMBS.indexOf(segmentLimb!) * 2) * detail * 1.6);
      const turn = sim.dynamic?.swingYaw ?? 0;
      const legFollow = segmentLimb && !isHand(segmentLimb) && !sim.limbs[segmentLimb].contact
        ? Math.round(Math.min(3, Math.max(-3, turn * 2 * DYNO.swingVisualGain * Math.min(1, this.strainVisual)))) : 0;
      const jointOffset = jitter + legFollow;
      const sprite = this.skin[id];
      const limb = id.endsWith('End') ? id.slice(0, -3) as Limb : undefined;
      const strain = limb ? loadAlerts[LIMBS.indexOf(limb)] : 0;
      const markLoad = () => {
        const { x, y } = this.project(bone.start);
        if (strain) pixelRect(ctx, x - 2, y - 1, 4, 3, strain === 2 ? '#e8706e' : '#efba71');
      };
      if (sprite) {
        this.drawSprite(ctx, bone, sprite, !!limb);
        markLoad();
        return;
      }
      if (id === 'torso') {
        const width = body.shoulderWidthCm / DEFAULT_BODY.shoulderWidthCm;
        line(ctx, pelvis, chest, 31 * width, OUTLINE);
        line(ctx, { x: pelvis.x, y: pelvis.y - 1 }, { x: chest.x, y: chest.y + 2 }, 26 * width, '#a85e43');
        const bunch = Math.round(Math.sin(now * .034) * (this.strain?.torso ?? 0) * this.strainVisual * 1.8);
        line(ctx, { x: pelvis.x, y: pelvis.y - 8 }, { x: chest.x - 1 + bunch, y: chest.y + 3 }, 19 * width, '#c7875d');
        line(ctx, { x: pelvis.x - 8, y: pelvis.y - 3 }, { x: chest.x - 9, y: chest.y - 2 }, 3, '#475849');
        line(ctx, { x: pelvis.x + 8, y: pelvis.y - 3 }, { x: chest.x + 9, y: chest.y - 2 }, 3, '#475849');
      } else if (id === 'pelvis') {
        const width = body.hipWidthCm / DEFAULT_BODY.hipWidthCm;
        pixelRect(ctx, pelvis.x - 16 * width, pelvis.y - 4, 33 * width, 14, OUTLINE);
        pixelRect(ctx, pelvis.x - 14 * width, pelvis.y - 2, 29 * width, 9, '#446260');
        pixelRect(ctx, pelvis.x - 14 * width, pelvis.y - 1, 29 * width, 2, '#dbb472');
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
        if (id.endsWith('Upper')) b.x += jointOffset;
        if (id.endsWith('Lower')) a.x += jointOffset;
        if (limb) {
          ctx.save();
          clipLimbEnd(ctx, a, b);
        }
        line(ctx, a, b, width, OUTLINE);
        line(ctx, a, b, width - 3, color);
        if (limb) {
          const style = sim.limbs[limb].contact?.style;
          if (style) {
            const hand = isHand(limb);
            const highlight = hand ? '#fbe0ab' : '#adb6a6';
            const n = unit(v(b.x - a.x, b.y - a.y));
            line(ctx, { x: b.x - n.x * 3, y: b.y - n.y * 3 }, b, style === 'toe' || style === 'crimp' || style === 'pocket' ? 2 : 3, highlight);
          }
          ctx.restore();
          markLoad();
        }
      }
    }, now, moving, focus, targets);
  }

  private drawBones(rig: Skeleton): void {
    const ctx = this.ctx;
    line(ctx, this.project(rig.pelvis), this.project(rig.head), 1, '#f9dc9b');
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

  private drawSprite(ctx: CanvasRenderingContext2D, bone: Bone, sprite: Layers, terminal: boolean): void {
    const p = this.project(bone.start);
    const end = this.project(bone.end);
    ctx.save();
    if (terminal) clipLimbEnd(ctx, p, end);
    ctx.translate(Math.round(p.x), Math.round(p.y));
    ctx.rotate(Math.atan2(end.y - p.y, end.x - p.x) + (sprite.angleOffset ?? 0));
    ctx.drawImage(sprite.image, (sprite.offset?.x ?? 0) - sprite.pivot.x, (sprite.offset?.y ?? 0) - sprite.pivot.y);
    ctx.restore();
  }
}
