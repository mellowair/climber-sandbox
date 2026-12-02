import type { Vec2, Vec3 } from './math.ts';
import type { FollowSettings } from './camera.ts';
import type { WallView } from './wall-projection.ts';
import type { LimbEnergy } from './energy.ts';

export const LIMBS = ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'] as const;
export type Limb = typeof LIMBS[number];
export type LimbMap<T> = Record<Limb, T>;
export const limbMap = <T>(create: (id: Limb) => T): LimbMap<T> => ({
  leftHand: create('leftHand'), rightHand: create('rightHand'), leftFoot: create('leftFoot'), rightFoot: create('rightFoot'),
});
export const isHand = (limb: Limb) => limb === 'leftHand' || limb === 'rightHand';
export const side = (limb: Limb) => limb === 'leftHand' || limb === 'leftFoot' ? -1 : 1;

export const ABILITIES = ['Strength', 'Grip', 'Power', 'Core', 'Flexibility', 'Balance', 'Coordination', 'Endurance', 'Recovery'] as const;
export type Ability = typeof ABILITIES[number];
export type Abilities = Record<Ability, number>;

export type Body = {
  heightCm: number;
  armSpanCm: number;
  weightKg: number;
  legLengthCm: number;
  shoulderWidthCm: number;
  hipWidthCm: number;
  handLengthCm: number;
  handWidthCm: number;
  fingerLengthCm: number;
  fingerWidthCm: number;
  footLengthCm: number;
  footWidthCm: number;
  upperArmCm: number;
  forearmCm: number;
  thighCm: number;
  shinCm: number;
  shoulderRangeDeg: number;
  hipRangeDeg: number;
  elbowMinDeg: number;
  elbowMaxDeg: number;
  kneeMinDeg: number;
  kneeMaxDeg: number;
};

export type HoldType = 'Jug' | 'Crimp' | 'Sloper' | 'Pinch' | 'Pocket' | 'Edge' | 'Foothold' | 'Macro' | 'Volume';
export type ContactStyle = 'jug' | 'crimp' | 'sloper' | 'pinch' | 'pocket' | 'edge' | 'toe' | 'sideEdge' | 'sole' | 'palm';
export type ContactFitGeometry = {
  openingWidth?: number; openingDepth?: number; edgeWidth?: number; edgeDepth?: number;
  pinchWidth?: number; curvature?: number; treadWidth?: number; treadDepth?: number;
};
export type ContactRegion = { center: Vec2; radius: Vec2; shape: 'ellipse' | 'hold' };
export type ContactFootprint = { x: number; y: number; depth: number; angle: number; mode: ContactStyle };
export type FootContactMode = 'FullContact' | 'PartialContact' | 'BraceContact' | 'WallSmear' | 'FreeLimb';
export type ContactPlacement = { footprint: ContactFootprint; physicalFootprint?: ContactFootprint; fit: number; coverage?: number;
  footMode?: FootContactMode; fingers?: number; engagement?: number; reason?: 'region' | 'geometry' };
export type ForceMode = 'grip' | 'sloper' | 'pressure' | 'friction' | 'heelHook' | 'toeHook';
export type HoldSupport = { mode?: ForceMode; normal?: Vec3; directions?: readonly Vec3[]; friction?: number; spread?: number };
export type GripArea = { center: Vec2; radius: Vec2 };
export type QualityFalloff = { distance: number; scale: number; exponent: number; minimum: number };
export type ContactPatch = GripArea & { style: ContactStyle; best?: readonly Vec2[]; fit?: ContactFitGeometry;
  optimal?: readonly GripArea[]; preferred?: readonly (GripArea & { quality: number })[];
  weak?: readonly (GripArea & { maximum: number })[]; falloff?: QualityFalloff };
export type VolumeFaceRule = { friction?: number; quality?: number; feet?: boolean;
  hand?: boolean; edgeWidth?: number; directions?: readonly Vec3[] };
export type ContactCapacity = {
  maxHandContacts?: number; maxFootContacts?: number; maxTotalContacts?: number;
  allowMatch?: boolean; allowSwap?: boolean; footprint?: Partial<Record<'hand' | 'foot', Vec2>>;
};
export type Hold = {
  id: string;
  type: HoldType;
  position: Vec3;
  baseDepth?: number;
  size: Vec2;
  shape: 'ellipse' | 'box' | 'triangle' | 'wedge' | 'rail' | 'facet' | 'asymmetric';
  rotationDeg: number;
  wallRegion: string;
  onRoute?: boolean;
  grip: number;
  step: number;
  sweetSpots: readonly Vec2[];
  effective: Vec2;
  positionFalloff: number;
  edgeQuality: number;
  preferredDirection: Vec3;
  toleranceDeg: number;
  directionFalloff: number;
  friction: number;
  palmPush: boolean;
  hands: boolean;
  feet: boolean;
  match: boolean;
  contactCapacity?: ContactCapacity;
  fitGeometry?: ContactFitGeometry;
  sculpted?: boolean;
  contactPatches?: { hand: readonly ContactPatch[]; foot: readonly ContactPatch[] };
  volumeSurfaces?: Readonly<Record<string, VolumeFaceRule>>;
  support?: { hand?: HoldSupport; foot?: HoldSupport & { mode?: Exclude<ForceMode, 'grip' | 'sloper'> } };
  impactTolerance?: number;
  extensions: Readonly<Record<string, unknown>>;
};

export type Contact = { readonly hold: Readonly<Hold>; readonly point: Vec3; readonly quality: number;
  readonly optimalDistance?: number;
  readonly surfaceLocal?: Vec3; readonly normal?: Vec3;
  readonly surfaceRight?: Vec3; readonly surfaceUp?: Vec3;
  readonly region?: ContactRegion; readonly fitGeometry?: ContactFitGeometry; readonly placement?: ContactPlacement; readonly wallNormal?: Vec3; readonly wallUp?: Vec3;
  readonly supportNormal?: Vec3; readonly allowedWorldDirections?: readonly Vec3[];
  readonly preferredWorldDirection?: Vec3; readonly style?: ContactStyle;
  readonly auxiliary?: 'BraceContact' | 'WallSmear'; readonly treadEdge?: boolean;
  readonly volumeSurface?: { id: string; outline: readonly Vec2[]; friction: number;
    mode: 'pressure' | 'friction' | 'grip'; quality: number } };
export type Pose = { pelvis: Vec3; lean: number; pitch: number; headPitch?: number; turn?: number };
export type LimbPhase = 'Attached' | 'Free' | 'Moving' | 'Adjusting' | 'Slipping';
export type LimbState = {
  phase: LimbPhase;
  point: Vec3;
  contact: Contact | null;
  resting: boolean;
  strain: number;
  slipTime: number;
  impulse: number;
} & LimbEnergy;
export type WorldTarget = { holdId: string; point: Vec3 };
export type PlayerIntent = { limb: Limb; direction: Vec2; force: number; adjust: boolean; charge?: number; dynamic?: boolean; mode?: 'ChargedStaticMove' | 'DynamicMove'; target?: WorldTarget };
export type WallSegment = {
  id: string; label: string; width: number; length: number; angle: number; thickness: number;
  after?: string; origin?: Vec3; yaw?: number;
};
export type RouteData = {
  label: string;
  camera?: Partial<WallView> & Partial<FollowSettings>;
  regionId?: string;
  wallAngle: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ?: number; maxZ?: number };
  segments?: readonly WallSegment[];
  holds: readonly Hold[];
  initialPose: Pose;
  initialContacts: LimbMap<{ holdId: string; local: Vec2 }>;
  finishHoldIds: readonly string[];
  top?: { holdId: string; region?: GripArea; requiredHands?: 1 | 2; controlSeconds?: number };
};
