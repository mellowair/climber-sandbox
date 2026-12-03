import type { Vec2 } from './math.ts';
import { clamp, mix } from './math.ts';

export type ViewBounds = { minX: number; minY: number; maxX: number; maxY: number };
type CameraMode = 'overview' | 'follow' | 'inspection';

export const VIEWPORT = { width: 1280, height: 720 };
const LENS = { overviewFit: 0.91, followZoom: 1.36, followHeight: 0.15, subjectPadding: 0.16, response: 6.8, inspectionMax: 3 };
export const FOLLOW_CAMERA = {
  subjectFraction: .42, response: 6, deadZoneX: .12, deadZoneY: .09,
  lowerBias: .16, lead: .21, actionZoomOut: .12, safeFraction: .88,
  targetRange: 1.75, nearbyLead: .14, zoomFactor: 1,
};
export type FollowSettings = typeof FOLLOW_CAMERA;
export type SafeFrame = { left: number; right: number; top: number; bottom: number };
type Tracking = { referenceHeight: number; velocity: Vec2; heading: Vec2; burst: number; nearby?: Vec2; safe?: SafeFrame };

export class Camera {
  mode: CameraMode = 'overview';
  width: number = VIEWPORT.width;
  height: number = VIEWPORT.height;
  center: Vec2;
  zoom = 1;
  readonly settings: FollowSettings;
  private inspection: { center: Vec2; zoom: number } | null = null;
  private bounds: ViewBounds;
  private framing: Vec2;

  constructor(bounds: ViewBounds, settings?: Partial<FollowSettings>) {
    this.settings = { ...FOLLOW_CAMERA, ...settings };
    this.bounds = { ...bounds };
    this.framing = this.midpoint();
    this.center = { ...this.framing };
  }

  setBounds(bounds: ViewBounds): void {
    this.bounds = { ...bounds };
    this.framing = this.midpoint();
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
  }

  overview(): void { this.mode = 'overview'; }
  follow(): void { this.mode = 'follow'; }

  // Future map and pinch gestures can supply a world center or a screen pivot.
  inspect(center: Vec2, zoom = this.zoom): void {
    this.inspection = { center: this.bounded(center), zoom: clamp(zoom, 1, LENS.inspectionMax) };
    this.mode = 'inspection';
  }

  zoomAt(screenPoint: Vec2, factor: number): void {
    const anchor = this.unproject(screenPoint);
    const zoom = clamp(this.zoom * factor, 1, LENS.inspectionMax);
    const scale = this.fit * zoom;
    this.inspect({ x: anchor.x - (screenPoint.x - this.width / 2) / scale, y: anchor.y + (screenPoint.y - this.height / 2) / scale }, zoom);
  }

  update(elapsed: number, actor: Vec2, snap = false, subject?: ViewBounds, tracking?: Tracking): void {
    const width = subject ? subject.maxX - subject.minX + 2 * LENS.subjectPadding : 0;
    const height = subject ? subject.maxY - subject.minY + 2 * LENS.subjectPadding : 0;
    const baseZoom = LENS.followZoom * this.settings.zoomFactor;
    const followZoom = subject ? Math.min(baseZoom, this.width / (width * this.fit), this.height / (height * this.fit)) : baseZoom;
    const safe = tracking?.safe;
    const fitSubject = tracking && subject
      ? Math.min(this.width * (safe ? safe.right - safe.left : this.settings.safeFraction) / width,
        this.height * (safe ? safe.bottom - safe.top : this.settings.safeFraction) / height) : Infinity;
    const trackingZoom = tracking ? Math.min(fitSubject, this.height * this.settings.subjectFraction * this.settings.zoomFactor / Math.max(.35, tracking.referenceHeight))
      * (1 - tracking.burst * this.settings.actionZoomOut) / this.fit : followZoom;
    const zoom = this.mode === 'follow' ? trackingZoom : this.mode === 'inspection' ? this.inspection!.zoom : 1;
    const target = this.mode === 'follow' ? (tracking ? this.trackedTarget(actor, zoom, tracking, snap, subject) : this.followTarget(actor, zoom, subject))
      : this.mode === 'inspection' ? this.inspection!.center : this.framing;
    if (snap) {
      this.center = { ...target };
      this.zoom = zoom;
      return;
    }
    const alpha = 1 - Math.exp(-Math.max(0, elapsed) * (tracking ? this.settings.response : LENS.response));
    this.center = { x: mix(this.center.x, target.x, alpha), y: mix(this.center.y, target.y, alpha) };
    this.zoom = mix(this.zoom, zoom, alpha);
  }

  get scale(): number { return this.fit * this.zoom; }

  project(world: Vec2): Vec2 {
    return { x: this.width / 2 + (world.x - this.center.x) * this.scale, y: this.height / 2 - (world.y - this.center.y) * this.scale };
  }

  unproject(screen: Vec2): Vec2 {
    return { x: this.center.x + (screen.x - this.width / 2) / this.scale, y: this.center.y - (screen.y - this.height / 2) / this.scale };
  }

  private get fit(): number {
    const { minX, maxX, minY, maxY } = this.bounds;
    return LENS.overviewFit * Math.min(this.width / (maxX - minX), this.height / (maxY - minY));
  }

  private midpoint(): Vec2 {
    const { minX, maxX, minY, maxY } = this.bounds;
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  }

  private bounded(point: Vec2): Vec2 {
    const { minX, maxX, minY, maxY } = this.bounds;
    return { x: clamp(point.x, minX, maxX), y: clamp(point.y, minY, maxY) };
  }

  private trackedTarget(actor: Vec2, zoom: number, tracking: Tracking, snap: boolean, subject?: ViewBounds): Vec2 {
    const scale = this.fit * zoom;
    const halfWidth = this.width / (2 * scale);
    const halfHeight = this.height / (2 * scale);
    const lead = this.settings.lead;
    const desired = {
      x: actor.x + clamp(tracking.velocity.x * lead + tracking.heading.x * lead * .45, -.42, .42)
        + (tracking.nearby?.x ?? 0) * this.settings.nearbyLead,
      y: actor.y + 2 * halfHeight * this.settings.lowerBias
        + clamp(tracking.velocity.y * lead + tracking.heading.y * lead * .45, -.24, .48)
        + (tracking.nearby?.y ?? 0) * this.settings.nearbyLead,
    };
    const dead = (axis: number, current: number, radius: number) => snap ? axis : clamp(current, axis - radius, axis + radius);
    const visible = (value: number, low: number, high: number, half: number) => {
      const min = high - half * .93;
      const max = low + half * .93;
      return min <= max ? clamp(value, min, max) : (low + high) / 2;
    };
    const x = dead(desired.x, this.center.x, halfWidth * this.settings.deadZoneX);
    const y = dead(desired.y, this.center.y, halfHeight * this.settings.deadZoneY);
    const safe = tracking.safe;
    if (subject && safe) {
      const minX = subject.maxX - (safe.right - .5) * 2 * halfWidth;
      const maxX = subject.minX - (safe.left - .5) * 2 * halfWidth;
      const minY = subject.maxY + (safe.top - .5) * 2 * halfHeight;
      const maxY = subject.minY + (safe.bottom - .5) * 2 * halfHeight;
      return this.bounded({
        x: minX <= maxX ? clamp(x, minX, maxX) : visible(x, subject.minX, subject.maxX, halfWidth),
        y: minY <= maxY ? clamp(y, minY, maxY) : visible(y, subject.minY, subject.maxY, halfHeight),
      });
    }
    return this.bounded({
      x: subject ? visible(x, subject.minX, subject.maxX, halfWidth) : x,
      y: subject ? visible(y, subject.minY, subject.maxY, halfHeight) : y,
    });
  }

  private followTarget(actor: Vec2, zoom: number, subject?: ViewBounds): Vec2 {
    const { minX, maxX, minY, maxY } = this.bounds;
    const boundCenter = (point: number, low: number, high: number, viewHalf: number) => {
      const margin = Math.min((high - low) * 0.38, Math.max(0, viewHalf - (high - low) * 0.18));
      return clamp(point, low + margin, high - margin);
    };
    const scale = this.fit * zoom;
    const center = {
      x: boundCenter(actor.x, minX, maxX, this.width / (2 * scale)),
      y: boundCenter(actor.y + LENS.followHeight, minY, maxY, this.height / (2 * scale)),
    };
    if (!subject) return center;
    const fitted = (value: number, low: number, high: number, half: number) => {
      const minimum = high + LENS.subjectPadding - half;
      const maximum = low - LENS.subjectPadding + half;
      return minimum <= maximum ? clamp(value, minimum, maximum) : (low + high) / 2;
    };
    return {
      x: fitted(center.x, subject.minX, subject.maxX, this.width / (2 * scale)),
      y: fitted(center.y, subject.minY, subject.maxY, this.height / (2 * scale)),
    };
  }
}
