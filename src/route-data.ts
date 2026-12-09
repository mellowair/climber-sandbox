import { hasContactSurface } from './contact-surfaces.ts';
import { finitePoint, rad, v } from './math.ts';
import { LIMBS } from './model.ts';
import type { AuthoredRoute, Hold, RouteData, RouteRuleOverrides, RouteRules, RouteStyle } from './model.ts';
import type { HoldModel } from './hold-models.ts';
import { GYM_ROUTE } from './test-wall.ts';
import { validAbilityValue } from './growth.ts';
import { wallFrames } from './wall-segments.ts';

export type { AuthoredRoute, RouteLocalRules, RouteMilestone, RouteRuleOverrides, RouteRules, RouteStyle } from './model.ts';

const mixed: RouteRules = {
  minimumContactQuality: { hand: 0, foot: 0 },
  minimumStrength: 0, minimumCore: 0, allowDyno: true, minimumDynos: 0,
  staminaCostMultiplier: 1, timeLimitSeconds: null, matchWindowMultiplier: 1,
};

export const ROUTE_STYLES: Readonly<Record<RouteStyle, { label: string; defaults: RouteRules }>> = {
  Power: { label: '力量', defaults: { ...mixed, minimumContactQuality: { hand: .12, foot: .12 },
    minimumStrength: 55, minimumCore: 55, staminaCostMultiplier: 1.16 } },
  Balance: { label: '平衡', defaults: { ...mixed, minimumContactQuality: { hand: .18, foot: .45 },
    staminaCostMultiplier: .90 } },
  DynamicCoordination: { label: '动态协调', defaults: { ...mixed, minimumContactQuality: { hand: .20, foot: .16 },
    minimumDynos: 1, staminaCostMultiplier: 1.06, matchWindowMultiplier: .88 } },
  Mixed: { label: '综合', defaults: mixed },
};

/** Rules depend on the authored style and optional overrides. Wall angle remains a physics input. */
export function routeRules(route: RouteData, holdId?: string): RouteRules {
  const base = ROUTE_STYLES[route.style ?? 'Mixed'].defaults;
  const wallRegion = holdId?.startsWith('@wall:') ? holdId.slice('@wall:'.length)
    : holdId && route.holds.find(({ id }) => id === holdId)?.wallRegion;
  const section = wallRegion ? route.segments?.find(({ id }) => id === wallRegion)?.routeRules : undefined;
  const hold = holdId ? route.holdRules?.[holdId] : undefined;
  const effective = { ...base, ...route.rules, ...section, ...hold };
  return {
    ...effective,
    minimumContactQuality: { ...base.minimumContactQuality, ...route.rules?.minimumContactQuality,
      ...section?.minimumContactQuality, ...hold?.minimumContactQuality },
    ...(effective.slowMotion ? { slowMotion: { ...effective.slowMotion } } : {}),
  };
}

const inRange = (value: number | undefined, min: number, max: number) =>
  value !== undefined && Number.isFinite(value) && value >= min && value <= max;
const validId = (id: string) => /^[A-Za-z0-9][\w-]*$/.test(id);
const finitePair = ({ x, y }: { x: number; y: number }) => Number.isFinite(x) && Number.isFinite(y);
const positivePair = (point: { x: number; y: number }) => finitePair(point) && point.x > 0 && point.y > 0;

function invalidRules(rules?: RouteRuleOverrides): string[] {
  if (!rules) return [];
  const { minimumContactQuality, minimumStrength, minimumCore, allowDyno, minimumDynos, staminaCostMultiplier,
    timeLimitSeconds, matchWindowMultiplier, slowMotion } = rules;
  const bad: string[] = [];
  if (minimumContactQuality && Object.values(minimumContactQuality).some((value) => !inRange(value, 0, 1))) bad.push('minimumContactQuality');
  if (minimumStrength !== undefined && !validAbilityValue(minimumStrength)) bad.push('minimumStrength');
  if (minimumCore !== undefined && !validAbilityValue(minimumCore)) bad.push('minimumCore');
  if (allowDyno !== undefined && typeof allowDyno !== 'boolean') bad.push('allowDyno');
  if (minimumDynos !== undefined && (!Number.isSafeInteger(minimumDynos) || minimumDynos < 0)) bad.push('minimumDynos');
  if (staminaCostMultiplier !== undefined && !inRange(staminaCostMultiplier, .1, 5)) bad.push('staminaCostMultiplier');
  if (timeLimitSeconds !== undefined && timeLimitSeconds !== null && !inRange(timeLimitSeconds, .1, 3600)) bad.push('timeLimitSeconds');
  if (matchWindowMultiplier !== undefined && !inRange(matchWindowMultiplier, .25, 3)) bad.push('matchWindowMultiplier');
  if (slowMotion && (!inRange(slowMotion.scale, .1, 1) || !inRange(slowMotion.seconds, .01, 3))) bad.push('slowMotion');
  return bad;
}

/** Structural checks for authored routes. Simulation still verifies the actual start and contacts. */
export function validateRoute(route: AuthoredRoute): string[] {
  const errors: string[] = [];
  const spawn = route.startSpawnPosition;
  if (spawn && !finitePoint(spawn)) errors.push('Invalid start spawn');
  const zone = route.landingZone;
  if (zone && (![zone.minX, zone.maxX, zone.minZ, zone.maxZ, zone.height].every(Number.isFinite)
    || zone.minX >= zone.maxX || zone.minZ >= zone.maxZ || zone.height < 0))
    errors.push('Invalid landing zone');
  if (!validId(route.id)) errors.push('Invalid route id');
  if (route.routeColor && !/^#[0-9a-f]{6}$/i.test(route.routeColor)) errors.push('Invalid route color');
  if (route.steadyHandDrainScale !== undefined && (!Number.isFinite(route.steadyHandDrainScale)
    || route.steadyHandDrainScale < .8 || route.steadyHandDrainScale > 1)) errors.push('Invalid steady hand drain scale');
  if (![route.name, route.label, route.difficulty, route.description].every((value) => value.trim())) errors.push('Missing route display text');
  if (!Object.hasOwn(ROUTE_STYLES, route.style)) errors.push('Unknown route style');
  if (!['draft', 'available', 'archived'].includes(route.status)) errors.push('Unknown route status');
  if (!route.segments.length) errors.push('Missing wall segments');
  const segmentIds = new Set<string>();
  for (const segment of route.segments) {
    const { id, after, origin, width, length, thickness, angle, yaw, collision, material } = segment;
    if (!validId(id) || segmentIds.has(id)) errors.push(`Invalid or duplicate wall segment ${id}`);
    if (after && !segmentIds.has(after)) errors.push(`Unknown upstream wall segment ${after}`);
    if (![width, length, thickness].every((value) => Number.isFinite(value) && value > 0)
      || !inRange(angle, -90, 90) || (yaw !== undefined && !Number.isFinite(yaw)) || (origin && !finitePoint(origin))) {
      errors.push(`Invalid wall geometry ${id}`);
    }
    if (collision && collision !== 'solidPanel') errors.push(`Invalid wall collision ${id}`);
    if (segment.camera && ((segment.camera.yaw !== undefined && !inRange(segment.camera.yaw, -65, 65))
      || (segment.camera.pitch !== undefined && !inRange(segment.camera.pitch, 0, 34)))) errors.push(`Invalid wall view ${id}`);
    if (material && (!material.name.trim() || (material.color !== undefined && (!Number.isSafeInteger(material.color)
      || !inRange(material.color, 0, 0xffffff))) || (material.friction !== undefined && !inRange(material.friction, 0, 2)))) {
      errors.push(`Invalid wall material ${id}`);
    }
    errors.push(...invalidRules(segment.routeRules).map((key) => `Invalid wall rule ${id}.${key}`));
    segmentIds.add(id);
  }
  const holds = new Map<string, RouteData['holds'][number]>();
  for (const hold of route.holds) {
    if (hold.color && !/^#[0-9a-f]{6}$/i.test(hold.color)) errors.push(`Invalid hold color ${hold.id}`);
    if (!validId(hold.id) || holds.has(hold.id)) errors.push(`Invalid or duplicate hold ${hold.id}`);
    if (!segmentIds.has(hold.wallRegion)) errors.push(`Unknown wall ${hold.wallRegion} for ${hold.id}`);
    if (!finitePoint(hold.position) || hold.position.z < 0 || !positivePair(hold.size) || !Number.isFinite(hold.rotationDeg)
      || (hold.baseDepth !== undefined && !inRange(hold.baseDepth, 0, hold.position.z))) errors.push(`Invalid hold geometry ${hold.id}`);
    holds.set(hold.id, hold);
  }
  const listed = (label: string, ids: readonly string[], allowEmpty = false) => {
    if ((!ids.length && !allowEmpty) || new Set(ids).size !== ids.length || ids.some((id) => !holds.has(id))) errors.push(`Invalid ${label}`);
  };
  listed('start holds', route.startHoldIds);
  listed('route holds', route.routeHoldIds);
  listed('optional holds', route.optionalHoldIds, true);
  const primary = new Set(route.routeHoldIds);
  const playable = new Set([...route.routeHoldIds, ...route.optionalHoldIds]);
  if (route.optionalHoldIds.some((id) => primary.has(id))) {
    errors.push('Route and optional hold lists must identify distinct playable holds');
  }
  const initial = new Set<string>();
  for (const limb of LIMBS) {
    const pin = route.initialContacts[limb];
    if (!pin || !finitePair(pin.local) || !primary.has(pin.holdId)) errors.push(`Invalid start contact ${limb}`);
    else initial.add(pin.holdId);
  }
  if (route.startHoldIds.length !== initial.size || route.startHoldIds.some((id) => !initial.has(id))) errors.push('Start marks must match start contacts');
  const { pelvis, lean, pitch, turn, headPitch } = route.initialPose;
  if (!finitePoint(pelvis) || ![lean, pitch, turn ?? 0, headPitch ?? 0].every(Number.isFinite)) errors.push('Invalid start pose');
  const top = route.top;
  const finish = holds.get(top.holdId);
  if (!primary.has(top.holdId) || !finish || !hasContactSurface({ ...finish, onRoute: true }, 'rightHand') || !route.finishHoldIds.includes(top.holdId)
    || (top.requiredHands !== undefined && top.requiredHands !== 1 && top.requiredHands !== 2)
    || (top.region && (!finitePair(top.region.center) || !positivePair(top.region.radius)))
    || [top.controlSeconds, top.maximumSpeed, top.maximumAngularSpeed, top.maximumLoadRatio]
      .some((value) => value !== undefined && (!Number.isFinite(value) || value <= 0))) errors.push('Invalid top control rule');
  listed('finish holds', route.finishHoldIds);
  if (!route.progress.length || !route.progress.at(-1)?.holdIds.includes(top.holdId)) errors.push('Progress must finish at the top hold');
  for (const [index, mark] of route.progress.entries()) {
    listed(`progress milestone ${index + 1}`, mark.holdIds);
    if (mark.holdIds.some((id) => !playable.has(id)) || (mark.limbs && (!mark.limbs.length || mark.limbs.some((limb) => !LIMBS.includes(limb))))) {
      errors.push(`Invalid progress condition ${index + 1}`);
    }
  }
  for (const special of route.specialHolds) if (!playable.has(special.holdId)) errors.push(`Unknown special hold ${special.holdId}`);
  for (const [id, rules] of Object.entries(route.holdRules ?? {})) {
    if (!playable.has(id)) errors.push(`Unknown hold rule ${id}`);
    errors.push(...invalidRules(rules).map((key) => `Invalid hold rule ${id}.${key}`));
  }
  errors.push(...invalidRules(route.rules).map((key) => `Invalid route rule ${key}`));
  if (Object.hasOwn(ROUTE_STYLES, route.style)) {
    const rules = routeRules(route);
    if (!rules.allowDyno && rules.minimumDynos > 0) errors.push('Required Dynos are disabled');
  }
  return errors;
}

export function defineRoute(route: AuthoredRoute): AuthoredRoute {
  const errors = validateRoute(route);
  if (errors.length) throw new Error(`${route.id}: ${errors.join(', ')}`);
  const playable = new Set([...route.routeHoldIds, ...route.optionalHoldIds]);
  return { ...route, holds: route.holds.map((hold) => ({ ...hold, onRoute: playable.has(hold.id),
    ...(route.routeColor && playable.has(hold.id) && hold.type !== 'Volume' ? { color: route.routeColor } : {}) })) };
}

const hands = ['leftHand', 'rightHand'] as const;
const hallWidth = 10.4;
const hallLengths = [2.03, 1.12, 1.27, 1.04, 1.28] as const;
const hallPanels = GYM_ROUTE.segments!.map((segment, index) => ({ ...segment,
  width: hallWidth, length: hallLengths[index], thickness: .22,
  camera: [{ yaw: 28, pitch: 6 }, { yaw: 30, pitch: 6 }, { yaw: 33, pitch: 5 },
    { yaw: 36, pitch: 4 }, { yaw: 35, pitch: 2 }][index],
  material: { name: '涂层胶合板', color: [0xe6d1a9, 0xe8d4b4, 0xdac8ac, 0xcabbaa, 0xb8b2a7][index] },
  collision: 'solidPanel' as const,
}));
const hallHeight = hallPanels.reduce((height, segment) => height + segment.length * Math.cos(rad(segment.angle)), 0);
const startRise = hallLengths[0] - GYM_ROUTE.segments![0].length;
const startSlope = rad(hallPanels[0].angle);
const hallHolds = GYM_ROUTE.holds.map((hold) => {
  const { x, y, z } = hold.position;
  if (hold.wallRegion === 'slab') return { ...hold, position: v(x, y + startRise, z) };
  if (hold.id === 'S02') return { ...hold, position: v(x, .57, z) };
  if (hold.id === 'R03') return { ...hold, position: v(.055, .17, z) };
  if (hold.id === 'V01') return { ...hold, size: { ...hold.size, x: hold.size.x + .02 },
    effective: { ...hold.effective, x: hold.effective.x + .02 } };
  return hold;
});

const hallSpawn = v(0, GYM_ROUTE.initialPose.pelvis.y + startRise * Math.cos(startSlope) + .22,
  GYM_ROUTE.initialPose.pelvis.z + startRise * Math.sin(startSlope) + .14);
const padFront = (hallPanels[0].origin?.z ?? 0) + .08;
const starterX = 2.64;
const blue = '#318db7', rust = '#c9603b';
const hallModels: Record<string, HoldModel> = { F01: 'micro-chip', F02: 'micro-chip', J01: 'jug-scoop', J02: 'jug-scoop',
  V01: 'volume-fold', C02: 'crimp-cut', H01: 'pocket-scoop', E01: 'rail-straight', M01: 'macro-fold', P02: 'pinch-fin', S02: 'sloper-dome', R03: 'jug-scoop' };
const starterHold = (from: string, id: string, wallRegion: string, x: number, y: number, depth: number, extra: Partial<Hold> = {}): Hold => ({
  ...hallHolds.find((hold) => hold.id === from)!, id, wallRegion, position: v(starterX + x, y, depth), rotationDeg: 0,
  color: blue, model: hallModels[from], ...extra,
});
const stepHold = (from: string, id: string, wallRegion: string, x: number, y: number): Hold => {
  const hold = starterHold(from, id, wallRegion, x, y, .12);
  const resize = ({ x, y }: { x: number; y: number }) => v(x * 1.14, y * 1.08);
  return { ...hold, size: resize(hold.size), effective: resize(hold.effective),
    contactPatches: { hand: [], foot: hold.contactPatches!.foot.map((patch) => ({ ...patch, radius: resize(patch.radius) })) } };
};
const primerHolds: Hold[] = [
  starterHold('F01', 'B01', 'slab', -.35, 1.48, .12), starterHold('F02', 'B02', 'slab', .37, 1.56, .12),
  starterHold('J01', 'B03', 'vertical', -.33, .53, .14), starterHold('J02', 'B04', 'vertical', .33, .56, .14),
  stepHold('F01', 'B05', 'vertical', -.28, .31), { ...stepHold('F02', 'B06', 'vertical', .37, .37), model: 'micro-shelf' },
  starterHold('J01', 'B07', 'vertical', -.34, .97, .15, { model: 'jug-lobe' }), starterHold('J02', 'B08', 'vertical', .34, 1.00, .15),
  starterHold('R03', 'B09', 'slope', .05, .43, .186, { preferredDirection: v(0, 1, -.54) }),
];
const sharedHolds = [...hallHolds.map((hold) => ({ ...hold, model: hallModels[hold.id], color: hold.type === 'Volume' ? undefined : rust })), ...primerHolds];
export const FOLDED_ROUTE: AuthoredRoute = defineRoute({
  ...GYM_ROUTE,
  id: 'folded', name: '折角', difficulty: '进阶', style: 'Mixed', status: 'available', routeColor: rust,
  description: '从平衡起步，越过折面与大体块，在屋檐处双手控制结束点。',
  bounds: { minX: -hallWidth / 2, maxX: hallWidth / 2, minY: 0, maxY: hallHeight + .18 },
  segments: hallPanels,
  holds: sharedHolds,
  startSpawnPosition: hallSpawn,
  landingZone: { minX: -hallWidth / 2 - .12, maxX: hallWidth / 2 + .12, minZ: padFront, maxZ: padFront + hallWidth * .41, height: .07 },
  initialPose: { ...GYM_ROUTE.initialPose, pelvis: hallSpawn, pitch: -.27 },
  camera: { ...GYM_ROUTE.camera, adaptToWall: true, subjectFraction: .325, lowerBias: .125, targetRange: 2.0, zoomFactor: 1 },
  startHoldIds: ['F01', 'F02', 'J01', 'J02'],
  routeHoldIds: ['F01', 'F02', 'J01', 'J02', 'V01', 'E01', 'M01', 'P02', 'S02', 'R03'],
  optionalHoldIds: ['C02', 'H01'],
  specialHolds: [{ holdId: 'V01', kind: 'volume' }, { holdId: 'M01', kind: 'matching' }, { holdId: 'R03', kind: 'matching' }],
  progress: [{ holdIds: ['C02'], limbs: hands }, { holdIds: ['H01', 'E01'], limbs: hands }, { holdIds: ['M01'], limbs: hands },
    { holdIds: ['P02', 'S02'], limbs: hands }, { holdIds: ['R03'], limbs: hands }],
  top: GYM_ROUTE.top!,
});

const primerSpawn = wallFrames(FOLDED_ROUTE).find(({ segment }) => segment.id === 'vertical')!.at(v(starterX, .125, .39));
export const PRIMER_ROUTE = defineRoute({ ...FOLDED_ROUTE,
  id: 'blue-slope', label: '蓝坡', name: '蓝坡', difficulty: '新手', routeColor: blue, steadyHandDrainScale: .85,
  description: '先练移动与换脚，在中段大把手调整站位，再轻蓄力到 15° 仰角顶部。',
  startSpawnPosition: primerSpawn, initialPose: { pelvis: primerSpawn, pitch: .02, lean: 0 },
  initialContacts: { leftHand: { holdId: 'B03', local: v() }, rightHand: { holdId: 'B04', local: v() },
    leftFoot: { holdId: 'B01', local: v() }, rightFoot: { holdId: 'B02', local: v() } },
  startHoldIds: ['B01', 'B02', 'B03', 'B04'], routeHoldIds: primerHolds.map(({ id }) => id), optionalHoldIds: [],
  finishHoldIds: ['B09'], top: { ...FOLDED_ROUTE.top, holdId: 'B09' }, specialHolds: [{ holdId: 'B09', kind: 'matching' }],
  progress: [{ holdIds: ['B07', 'B08'], limbs: hands }, { holdIds: ['B09'], limbs: hands }],
});

export const ROUTES: readonly AuthoredRoute[] = [PRIMER_ROUTE, FOLDED_ROUTE];
