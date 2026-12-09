import { CLOCK, DEFAULT_ABILITIES, DEFAULT_BODY, ENERGY, LOAD, MASS, MOVE, POSE, POSE_STAGE, STABILITY } from './config.ts';
import { bodyMass, validMass } from './center-of-mass.ts';
import type { MassProfile } from './center-of-mass.ts';
import { ActionEnergy, ChallengeSession, configureEnergy, fatigueAccumulation, fatigueLevel, initialEnergy, spend, staminaForMultiplier, staminaRate, staticCost } from './energy.ts';
import type { ChallengeMode } from './energy.ts';
import { bodyInstability, contactFailure, FAILURE_LABELS, localInstability, supportReleaseScore } from './stability.ts';
import type { ContactFailure } from './stability.ts';
import { contactPatchesFor, hasContactSurface, invalidateContactSurfaces } from './contact-surfaces.ts';
import { contactsAt, contactsAtWorld, panelContact, wallPoint } from './holds.ts';
import { evaluateLoads, wallGravity } from './loads.ts';
import type { LoadSnapshot, Support } from './loads.ts';
import { add, blend, clamp, clamp01, distance, dot, ease, finitePoint, length, mix, rad, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS, side } from './model.ts';
import type { Abilities, Body, Contact, GripArea, Hold, Limb, LimbMap, LimbState, PlayerIntent, Pose, RouteData, WorldTarget } from './model.ts';
import { blendPose, boundedPose, legalPose, limitPose, poseAngleDelta, searchPose } from './pose.ts';
import type { Targets } from './pose.ts';
import { checkPose, limbPole, poseFailureText, solvePose, solvePoseTick } from './pose-solver.ts';
import type { PosePreference, PoseResult } from './pose-solver.ts';
import { postureMetrics } from './posture-metrics.ts';
import { chainFor, solveLimb, solveSkeleton } from './rig.ts';
import type { Skeleton } from './rig.ts';
import { holdVolume, limbObstacle, reachPathObstacle, reachPathPoint, traceHoldPath } from './route-geometry.ts';
import type { HoldVolume, PathObstacle } from './route-geometry.ts';
import { depthPreference, wallAngle } from './wall-geometry.ts';
import { CHARGE_ACTIONS, actionProfile, burstFollow, burstTravel, coilPose } from './climb-motion.ts';
import type { ActionProfile, ActionTier } from './climb-motion.ts';
import { followStrip, nearestPanel, reachSectionRadius, stripAlong, stripPoint, tracePanels, wallBounds, wallFrames } from './wall-segments.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { ClimbEvents } from './climb-events.ts';
import { CONTACT_FEEDBACK, ContactFeedback, contactTechnique } from './contact-feedback.ts';
import { CONTACT_MANAGEMENT, contactConflictText, contactPriority, decideContact, occupiedContacts } from './contact-management.ts';
import type { ContactConflict, ContactDecision } from './contact-management.ts';
import { contactEntryAllowed, partialContact, placeContact } from './contact-fit.ts';
import { FOOT_SUPPORT, rockBrace, wallSmear } from './foot-support.ts';
import { volumeContacts } from './volume-contact.ts';
import { createBody, validBody } from './body-profile.ts';
import { remainingStability, sharingSamples, SNAP, snapContact } from './contact-assist.ts';
import type { AssistMode, AssistReading } from './contact-assist.ts';
import { dynamicPose } from './dynamic-pose.ts';
import { DynamicMove } from './dynamic-move.ts';
import type { BodyMotionState } from './dynamic-move.ts';
import { planDynamic, previewDynamic } from './dynamic-plan.ts';
import { assessSupport, currentSupports, describeSupportReserve, evaluateSupport, evaluateSupportReserve, independentFootSupport, postureEffort, strengthCapacity, SUPPORT } from './support-loads.ts';
import type { SupportSnapshot, SupportState } from './support-loads.ts';
import { abilityProfile, readAbility, rigAbilities, validAbilityProfile } from './support-profile.ts';
import type { AbilityProfile } from './support-profile.ts';
import { growthFraction, performanceRating } from './growth.ts';
import { topProgress } from './top-control.ts';
import { bodyCollision } from './body-collision.ts';
import type { BodyCollision } from './body-collision.ts';
import { classifyReach, classifySupportLoss } from './action-failure.ts';
import type { ActionFailure } from './action-failure.ts';
import { AVOIDANCE, avoidancePaths, detourEnergy, pathLength, queuedGoal } from './static-avoidance.ts';
import type { AvoidanceReport } from './static-avoidance.ts';
import { routeRules } from './route-data.ts';
import { COOP, cooperativeDrives, cooperativePose, cooperativePreparation, supportedTransfer } from './cooperative-drive.ts';
import type { CooperativeDrive, CooperativeTraits } from './cooperative-drive.ts';
import { reachFrame } from './reach-inspection.ts';
import { flagLever, freeLegStyles, wholeBodyStaticPlans } from './whole-body-pose.ts';
import type { WholeBodyStaticPlan } from './whole-body-pose.ts';

import { isFoot, LEG_POSTURE, postureTarget } from './manual-posture.ts';
import type { Foot, PostureInput, PosturePhase } from './manual-posture.ts';

type ManualPostureReport = { input: PostureInput; panel?: string; requested: Pose; accepted: Pose;
  requestedPole?: Vec3; actualPole?: Vec3; outcome: 'applied' | 'limited' | 'busy'; result?: PoseResult;
  before: Vec3; after: Vec3; coreBefore?: number; coreAfter?: number; loadBefore?: LimbMap<number>; loadAfter?: LimbMap<number>;
  postureLimit?: 'tension' | 'strength'; trials: number; milliseconds: number;
  reason?: string; rejected: { layer: string; reason: string; candidates: number; part?: string; obstacle?: string;
    boundary?: PoseResult['boundary'] }[];
  joints?: { requested: number; bend: number; sector: number; hip: number; hipLimit: number; hinge: number;
    hingeMin: number; hingeMax: number; axial: number; ankle: number; planted?: Vec3; shoe?: number; pelvisDelta: Vec3 } };
type LegPreparation = { foot: Foot; stage: PosturePhase; base: Pose; stageAt: number; forward: boolean; pole?: Vec3;
  free?: boolean; action?: Limb; kind?: 'direct' | 'charge' | 'motion'; reason?: string };

export type Preview = {
  origin: Vec3; target: Vec3; direction: Vec3; distance: number; possibleContact: Contact | null;
  pose: Pose | null; fromRoot: Vec3; projectedRange: number; reason: string;
  obstacle?: PathObstacle;
  adjusting?: boolean;
  tier?: ActionTier;
  normal?: Vec3;
  region?: SegmentFrame;
  stationary?: boolean;
  lipClearance?: number;
  via?: readonly Vec3[];
  path?: readonly Vec3[];
  assist?: AssistReading;
  cooperation?: CooperativeDrive;
  unassisted?: Preview;
};

export type ReachFailure = 'REACH_LIMIT' | 'JOINT_LIMIT' | 'POSE_LIMIT' | 'SUPPORT_LIMIT' | 'STRENGTH_LIMIT' | 'PUSH_LIMIT'
  | 'BLOCKED' | 'CONTACT_INVALID' | 'INPUT_DIRECTION';
const reachMessages: Record<ReachFailure, string> = {
  REACH_LIMIT: '实际肢体长度不足。', JOINT_LIMIT: '当前肩髋或肢体关节角度受限。',
  SUPPORT_LIMIT: '保持其余支撑时无法完成姿态调整。', STRENGTH_LIMIT: '当前力量不足。',
  BLOCKED: '岩墙或岩点实体挡住路径。', CONTACT_INVALID: '目标没有合法接触区域或剩余接触空间。',
  POSE_LIMIT: '当前路径无法保持连续身体姿态。', PUSH_LIMIT: '现有脚点无法在所需方向蹬伸。',
  INPUT_DIRECTION: '没有有效的墙面移动方向。',
};

type Trajectory = { id: Limb; from: Vec3; to: Vec3; contact: Contact | null; adjusting: boolean; impulse: number; goal?: 'free' | 'grip'; before?: Contact; normal?: Vec3; lipClearance?: number; via?: readonly Vec3[] };
export type PoseActionPhase = 'Preparing' | 'Driving' | 'Detaching' | 'Moving' | 'Following' | 'Contact' | 'Settling' | 'Returning';
type RecoveryFrame = { pose: Pose; rig: Skeleton };
type ChargedRecovery = { frames: RecoveryFrame[]; pins: Partial<LimbMap<Contact>>; index: number; stalled: number;
  velocity: Vec3; angular: number; yaw: number };
export const CHARGED_RETURN = { frames: 90, seconds: 1.35, stalledTicks: 5, attachGap: .034 };
type Motion = { start: Pose; end: Pose; trajectories: Trajectory[]; elapsed: number; duration: number; transition?: number; stage?: PoseActionPhase;
  profile?: ActionProfile; ready?: boolean; cushion?: Pose; freeStart?: Targets; charge?: number; assist?: AssistReading; speed?: number; energySettled?: boolean;
  travel?: number; avoidance?: AvoidanceReport; blockedTime?: number;
  cooperation?: CooperativeDrive; pushed?: boolean; released?: Limb; driveTicks?: number; driveSpeed?: number; driveAttempts?: number;
  transferVelocity?: Vec3; unassisted?: Preview; catchRejected?: boolean; recovery?: ChargedRecovery;
  driveWork?: LimbMap<number>; driveOutput?: number; driveHold?: string; driveSettled?: boolean };
type DriveSample = { time: number; reaction: Vec3; center: Vec3; pelvis: Vec3; shoulder: Vec3; footPoint: Vec3;
  turn: number; forceError: number; momentError: number; loads: LimbMap<number>; core: number;
  tension: number; velocity: Vec3; knees: LimbMap<number>; pressure: number; pivot?: number };
type Charging = { limb: Limb; direction: Vec3; amount: number; mode?: PlayerIntent['mode'] };
const chargedMode = (mode: PlayerIntent['mode']) => mode === 'ChargedStaticMove' || mode === 'SupportedPowerMove';
export type ReachOutcome = 'attached' | 'free' | 'miss' | 'limited';
export const HAND_POWER_HINT = '爆发只能选择左手或右手，脚部请长按肢体键进行静态蓄力。';
export const LIMB_LABELS: Record<Limb, string> = { leftHand: '左手', rightHand: '右手', leftFoot: '左脚', rightFoot: '右脚' };
export const STATIC_MOVE = { maxSpeed: 1.08, footSpeed: .90, directDepth: .125, deadZone: .10, responsePower: 1.55, adjustment: .075,
  freeDepth: .18, dockGap: .16, dockStep: .028, dockTolerance: .0025, liftStep: .024, avoidLift: .038, lowerStep: .011,
  footExitInput: .60, footExitProbe: .082, footExitTravel: .049, footRegrabDelay: .24,
  captureAlignment: .28, capturePathLimit: .34 };
const RECOVERY_STEP = { path: .16, bodySpeed: .65, forceError: .28, momentError: .36, peakLoad: 1.24, minimumGain: .055 };
const SURFACE_CONFIRM = { tangent: .012, normal: .018 };
const REGRIP_STICK_LIMIT = .45;
export type ClimbInputState = 'ChargedStaticExecuting' | 'Idle' | 'StaticMoving' | 'StaticAdjusting' | 'StaticCharging' | 'DynamicCharging' | 'DynamicReady' | 'DynamicExecuting' | 'Contacting' | 'FreeLimb' | 'Recovering';
export type ContactAlignment = (from: Vec3, to: Vec3) => number;
type DirectContactTrial = { holdId: string; point: Vec3; root: Vec3; distance: number;
  maximum: number; failure: ReachFailure | null; path: readonly Vec3[]; candidates: number;
  obstacle?: string; collision?: BodyCollision; gate?: 'path-length' | 'centerline' | 'pose' | 'muscle' | 'placement' };
type DirectContactTrace = { limb: Limb; origin: Vec3; attempted: Vec3; target?: WorldTarget;
  trials: DirectContactTrial[]; outcome?: ReachFailure; confirmation?: 'assisted' | 'near-surface' | 'support-recovery' | 'surface-contact' | 'neutral';
  pending?: 'support' | 'approach' | 'swap' | 'direction' | 'commit'; finalTip?: Vec3; anchor?: Vec3 };
type DirectPath = { via: Vec3[]; swap: boolean; fit: FittedContact };
type DirectCapture = { sample: Contact; assist: AssistReading; via: Vec3[]; heading: Vec3; kind: 'assisted' | 'near-surface' | 'support-recovery' | 'surface-contact' };
type StaticControl = { id: Limb; from: Vec3; before?: Contact; direction: Vec2; moved: boolean; travel: number; leftHold: boolean;
  blockedSince?: number; blockedHeading?: Vec3;
  footExit?: string; exitIntent?: { heading: Vec3; travel: number };
  region?: string; along?: number; auto?: { at: number; ids: Set<string> }; lastFriction?: number;
  assist?: { speed: number; next: number; heading: Vec3; projectDirection?: ContactAlignment; reading?: AssistReading };
  capture?: DirectCapture;
  detour?: { waypoints: Vec3[]; heading: Vec3 }; detourTravel?: number; detourAdvance?: number; nextDetour?: number };

type FittedContact = {
  id: Limb; contact: Contact; current: Skeleton; result: { pose: Pose; rig: Skeleton };
  decision: Exclude<ContactDecision, { kind: 'blocked' }>; exit?: { id: Limb; direction: Vec3 };
};
type ContactAuditEntry = { action: number; time: number; limb: Limb; stage: 'input' | 'search' | 'failure' | 'created' | 'cleared';
  reason: string; data: ReturnType<Simulation['contactAuditFrame']> };
type ControlFrame = { time: number; body: Body; profile: AbilityProfile; pose: Pose; rig: Skeleton;
  limbs: LimbMap<{ contact: Contact | null; stamina: number; accumulatedFatigue: number; instability: number }>;
  velocity: Vec3; angular: number; yaw: number; unstable: number; preparation: LegPreparation | null };
type ContactFit = (anchors: Targets, goals: Targets) => { pose: Pose; rig: Skeleton } | null;
type PostureBenefit = { leverBefore: number; leverAfter: number; momentBefore: number; momentAfter: number };
type KneeDrive = { kneeDrop: number; hipIn: number; reachGain: number; footPressure: number; opposingForce: number };
type StaticPoseResult = PoseResult & { technique?: WholeBodyStaticPlan; benefit?: PostureBenefit; pivoted?: Contact; kneeDrive?: KneeDrive };

export class Simulation {
  readonly events = new ClimbEvents();
  private readonly qualityFeedback = new ContactFeedback(this.events);
  private readonly swapExits = new Map<Limb, { direction: Vec3; started: number; progress: number }>();
  completedTime: number | null = null;
  get completed(): boolean { return this.completedTime !== null; }
  completion: { holdId: string; time: number; attempts: number; stamina: LimbMap<number> } | null = null;
  topTime = 0;
  lastTopInterruption = '';
  get topStatus() { return topProgress(this); }
  private confirmingHold?: string;
  private swing: { limb: Limb; pose: Pose; elapsed: number } | null = null;
  readonly wall: RouteData;
  private volumes: HoldVolume[];
  private panels: SegmentFrame[];
  get wallPanels(): readonly SegmentFrame[] { return this.panels; }
  get holdVolumes(): readonly HoldVolume[] { return this.volumes; }
  body: Body = { ...DEFAULT_BODY };
  abilities: Abilities = { ...DEFAULT_ABILITIES };
  profile = abilityProfile();
  get fatigue() { return limbMap((id) => this.limbs[id].fatigueMultiplier); }
  readonly session = new ChallengeSession();
  readonly actionEnergy = new ActionEnergy();
  private sustainedEnergySpent = limbMap(() => 0);
  routeDynos = 0;
  private attemptRunning = false;
  readonly numericSupport: boolean;
  support: SupportSnapshot | null = null;
  supportState: SupportState = 'Stable';
  supportReason = '';
  manualPosture: PostureInput | null = null;
  manualPostureReport: ManualPostureReport | null = null;
  private legPreparation: LegPreparation | null = null;
  private lastPostureRelease: string | null = null;
  private actionWatch: { motion: Motion; at: number } | null = null;
  controlFaults: { time: number; owner: string; reason: string; limb?: Limb; boundary?: PoseResult['boundary'] }[] = [];
  posturePreferenceFor(limb: Limb): PosePreference | undefined {
    const prep = this.legPreparation;
    const weight = this.preparedWeight;
    return prep?.foot === limb && prep.pole && weight > 0 ? { poles: { [limb]: prep.pole }, poleWeights: { [limb]: weight } } : undefined;
  }
  private get preparedWeight(): number {
    const prep = this.legPreparation;
    if (!prep?.pole) return 0;
    if (prep.stage === 'ManualAdjusting') return 1;
    if (prep.stage === 'PreparedPose') return LEG_POSTURE.preference;
    return prep.stage === 'Executing' ? LEG_POSTURE.preference * clamp01(1 - (this.time - prep.stageAt) / LEG_POSTURE.preferenceSeconds) : 0;
  }
  get savedPosture() {
    const prep = this.legPreparation, weight = this.preparedWeight;
    const poles: Partial<LimbMap<Vec3>> = prep?.pole && weight ? { [prep.foot]: prep.pole } : {};
    return { poles, foot: prep?.foot, phase: prep?.stage ?? 'AutoRecovery', weight,
      active: !!prep, action: prep?.action, heldFreeLegs: prep && this.protectsFreeLeg(prep.foot) ? [prep.foot] : [],
      override: null, reason: prep?.reason ?? this.lastPostureRelease };
  }

  get controlReading() {
    return { direct: this.staticControl?.id, dock: this.staticDock?.id, motion: this.motion?.stage,
      dynamic: this.dynamic?.stage, charge: this.charging?.limb, manual: this.manualPosture?.subject,
      speed: this.velocity, anchorErrors: limbMap((limb) => this.limbs[limb].contact
        ? distance(this.rig.limbs[limb].end, this.limbs[limb].contact!.point) : null), faults: this.controlFaults };
  }

  private recordControlFault(owner: string, reason: string, limb?: Limb): void {
    this.controlFaults = [...this.controlFaults.slice(-15), { time: this.time, owner, reason, limb, boundary: this.poseReport?.boundary }];
    if (reason === 'continuity-request-ended' && LIMBS.every((id) => this.controlFaults.some((fault) =>
      fault.limb === id && fault.reason === reason && this.time - fault.time <= 2.5))
      && !this.controlFaults.some((fault) => fault.owner === 'global' && this.time - fault.time <= 2.5)) {
      this.controlFaults.push({ time: this.time, owner: 'global', reason: 'all-limbs-continuity-exhausted' });
      this.releasePreparedPosture('all-limbs-continuity-exhausted');
      this.chargeBase = null;
    }
  }

  private protectsFreeLeg(limb: Limb): boolean {
    const prep = this.legPreparation;
    return !!(prep?.foot === limb && prep.free && !this.limbs[limb].contact
      && (prep.stage === 'ManualAdjusting' || prep.stage === 'PreparedPose' || this.preparedWeight > .12));
  }

  lastSupportRelease: { limb: Limb; reason: string; cause: ContactFailure } | null = null;
  actionFailure: ActionFailure | null = null;
  supportFailure: ActionFailure | null = null;
  chargedResolution: { state: 'Returning' | 'Recovered' | 'Supported' | 'Hanging' | 'Swinging' | 'Unstable' | 'Falling';
    reason: string; restored: Limb[] } | null = null;
  supportCascade: { limb: Limb; cause: ContactFailure | 'manual' | 'constraint' | 'impact' | 'push' | 'load' }[] = [];
  footSupportCheck: ReturnType<typeof independentFootSupport> = null;
  private supportDirty = false;
  private tensionTime = 0;
  private previousBodyVelocity = v();
  private previousAngularVelocity = 0;
  mass: MassProfile = { ...MASS };
  limbs = limbMap<LimbState>(() => ({ ...initialEnergy(), phase: 'Free', point: v(), contact: null, resting: false, strain: 0, slipTime: 0, impulse: 0 }));
  pose: Pose;
  rig: Skeleton;
  loads: LoadSnapshot;
  get wallAngle(): number { return this.panelAt(this.rig?.centerOfMass ?? this.wall.initialPose.pelvis)?.segment.angle ?? this.wall.wallAngle; }
  phase: 'Climbing' | 'Falling' | 'Ground' = 'Climbing';
  paused = false;
  notice = { text: '拖方向摇杆瞄准，再蓄力出手。', level: 'info' as 'info' | 'warn' | 'ok' };
  manualDepth: number | null = null;
  motion: Motion | null = null;
  time = 0;
  unstable = 0;
  velocity = v();
  angularVelocity = 0;
  momentum = v();
  airTime = 0;
  readonly geometryOnly: boolean;
  readonly dynamic: DynamicMove | null;
  poseReport: PoseResult | null = null;
  lastDynamicCollision: (BodyCollision & { corrected: boolean }) | null = null;
  avoidance: AvoidanceReport | null = null;
  reachDebug: { limb: Limb; root: Vec3; goal: Vec3; distance: number; maximum: number; failure: ReachFailure | null } | null = null;
  reachLevels: { allowed: 1 | 2 | 3 | 4; fixed: ReachFailure | null; result: ReachFailure | null;
    cooperation?: CooperativeDrive; released?: Limb; path?: readonly Vec3[]; captureGap?: number; root?: Vec3; pushFailure?: ReachFailure } | null = null;
  lastReachInput: PlayerIntent | null = null;
  lastReachStart: ReturnType<typeof reachFrame> | null = null;
  cooperativeTraits: CooperativeTraits = {};
  wholeBodyDrive: { intent: PlayerIntent; plan: CooperativeDrive; start: ReturnType<typeof reachFrame>; samples: DriveSample[];
    releaseTime?: number; energy?: { points: number; shares: LimbMap<number> }; end?: ReturnType<typeof reachFrame>;
    flag?: { limb: Limb; point: Vec3; before: number | null; after: number | null; side: number };
    catch?: { time: number; point: Vec3; holdId: string; quality: number; bodySpeed: number; handSpeed: number;
      force: Vec3; ratio: number }; failure?: ReachFailure; failurePhase?: PoseActionPhase } | null = null;
  wholeBodyStatic: { technique: WholeBodyStaticPlan['technique']; pivot?: WholeBodyStaticPlan['pivot']; flag?: WholeBodyStaticPlan['flag'];
    centerBefore: Vec3; centerAfter: Vec3; benefit?: PostureBenefit; kneeDrive?: KneeDrive } | null = null;
  lastReach: ReachOutcome | null = null;
  lastContactConflict: ContactConflict | null = null;
  lastSwapReason: 'occupied' | 'capacity' | null = null;
  centerVelocity = v();
  yawVelocity = 0;
  private previousYawVelocity = 0;
  private sampledCenter = v();
  actionSpeed = 1;
  private charging: Charging | null = null;
  private chargeBase: Pose | null = null;
  private staticControl: StaticControl | null = null;
  private footRegrab = limbMap<{ hold: string; until: number } | null>(() => null);
  private nextFlagSmear = 0;
  private staticDock: { id: Limb; contact: Contact; assist?: AssistReading; via?: Vec3[] } | null = null;
  directContactTrace: DirectContactTrace | null = null;
  contactAuditEnabled = false;
  readonly contactAudit: ContactAuditEntry[] = [];
  private contactAction = 0;
  private contactAuditKeys = new Set<string>();
  private contactAuditInput: { time: number; direction: Vec2 }[] = [];
  private contactAuditLimb: Limb | null = null;
  private actionStartFrame: ControlFrame | null = null;
  lastDirectConfirmation: DirectContactTrace | null = null;
  contactAssist: AssistReading | null = null;
  lastContactTrigger: AssistReading['trigger'];
  lastMotionFailure = '';
  private assistSupport: { id: Limb; rig: Skeleton; time: number; stability: number; supportsStatic: boolean; contacts: Support[];
    profile: AbilityProfile; fatigue: LimbMap<number>; load: SupportSnapshot; assessment: ReturnType<typeof assessSupport> } | null = null;
  private staticMuscleLimited = false;
  private staticOutcome: ClimbInputState = 'Idle';
  private lastAction: { profile: ActionProfile; peakSpeed: number; launchVelocity: Vec3; landingVelocity: Vec3;
    force: number; charge: number; startCenter: Vec3; limbVelocity: Vec3; contactVelocity: Vec3; impactSpeed: number;
    trace: { center: Vec3; endpoint: Vec3 }[] } | null = null;

  constructor(wall: RouteData, options: { geometryOnly?: boolean; dynamicMovement?: boolean; numericSupport?: boolean } = {}) {
    this.geometryOnly = Boolean(wall.segments?.length) || !!options.dynamicMovement || (options.geometryOnly ?? false);
    this.wall = structuredClone(wall);
    this.wall.wallAngle = wallAngle(wall.wallAngle);
    this.panels = wallFrames(this.wall);
    this.wall.bounds = wallBounds(this.panels, this.wall.bounds);
    this.volumes = this.wall.holds.map((hold) => this.volume(hold));
    this.pose = this.wall.initialPose;
    this.rig = solveSkeleton(this.body, this.abilities, this.pose, limbMap(() => v()), undefined, this.mass, this.panels);
    this.dynamic = (options.dynamicMovement ?? Boolean(wall.segments?.length)) ? new DynamicMove(this, {
      commit: (pose, rig) => this.acceptPose({ pose, rig }),
      brace: (pose, amount) => this.bodySubstep(pose, amount),
      detach: (id) => this.detach(id),
    }) : null;
    this.numericSupport = !!this.dynamic && (options.numericSupport ?? true);
    this.loads = this.computeLoads();
    if (!this.reset()) throw new Error('Starting wall data and default rig are incompatible');
  }

  say(text: string, level: typeof this.notice.level = 'info'): void { this.notice = { text, level }; }

  panelAt(point: Vec3, preferred?: string): SegmentFrame | undefined { return nearestPanel(this.panels, point, preferred); }
  inputPanel(id: Limb): SegmentFrame | undefined {
    const region = this.staticControl?.id === id ? this.staticControl.region : this.limbs[id].contact?.hold.wallRegion;
    return this.panels.find((panel) => panel.segment.id === region) ?? this.panelAt(this.rig.limbs[id].end);
  }

  private volume(hold: Hold): HoldVolume {
    const panel = this.panels.find((item) => item.segment.id === hold.wallRegion);
    if (this.panels.length && !panel) throw new Error(`Hold ${hold.id} has no wall segment ${hold.wallRegion}`);
    return holdVolume(hold, panel);
  }

  private contactOn(volume: HoldVolume, point: Vec3, id: Limb) { return contactsAtWorld([volume], id, point, .004)[0] ?? panelContact(volume, volume.panel?.local(point) ?? point, id); }

  reset(parameters: Partial<Body> = this.body, attributes: Abilities | AbilityProfile = this.profile): boolean {
    return this.resetSession(this.session.mode, parameters, attributes);
  }

  resetSession(mode: ChallengeMode = this.session.mode, parameters: Partial<Body> = this.body,
    attributes: Abilities | AbilityProfile = this.profile): boolean {
    if (!this.restoreAttempt(parameters, attributes, false)) return false;
    this.session.reset(mode);
    return true;
  }

  resetAttempt(): boolean {
    const carry = this.session.mode === 'CompetitionMode';
    if (!this.restoreAttempt(this.body, this.profile, carry)) return false;
    if (carry) this.session.end();
    return true;
  }

  beginAttempt(): boolean {
    if (this.attemptRunning) return !this.session.expired;
    if (this.phase === 'Ground' || this.completed || !this.session.begin()) return false;
    this.attemptRunning = true;
    return true;
  }

  changeBodyWeight(weightKg: number): boolean {
    const body = { ...this.body, weightKg };
    if (this.attemptRunning || this.playerAdjusting || !validBody(body)) return false;
    this.body = body;
    this.assistSupport = null;
    this.loads = this.computeLoads({});
    return true;
  }

  get energyConsumed(): number { return LIMBS.reduce((total, id) => total + this.energySpentBy(id), 0); }
  energySpentBy(id: Limb): number { return this.sustainedEnergySpent[id] + this.actionEnergy.spent[id]; }
  rulesAt(holdId?: string) { return routeRules(this.wall, holdId); }

  private meetsRouteAbility(id: Limb, action: 'direct' | 'charged-static' | 'dyno'): boolean {
    const { minimumStrength, minimumCore } = this.rulesAt();
    const context = { limb: id, action };
    if (readAbility(this.profile, isHand(id) ? 'Strength' : 'LegStrength', context) >= minimumStrength
      && readAbility(this.profile, 'Core', context) >= minimumCore) return true;
    this.say(`线路要求受控肢体力量至少 ${minimumStrength}、核心至少 ${minimumCore}。`, 'warn');
    return false;
  }

  ceaseRouteInput(): void {
    this.aimManualPosture(null);
    this.releasePreparedPosture('route-ended');
    this.endStatic(false);
    if (this.motion) this.finishMotionEnergy(this.motion);
    this.staticDock = this.motion = this.charging = this.chargeBase = this.swing = null;
    this.swapExits.clear();
    this.lastDynamicCollision = null;
    this.avoidance = null;
    this.dynamic?.cancelMatch();
    this.actionEnergy.flush(this.limbs, this.fatigueGrowth);
  }

  forceRouteFall(reason: string): void {
    const inherited = this.dynamic?.moving && !this.motion ? this.dynamic.velocity : this.velocity;
    const angular = this.angularVelocity, yaw = this.yawVelocity;
    this.lastMotionFailure = reason;
    this.ceaseRouteInput();
    if (!this.dynamic) { this.drop(); return; }
    for (const id of LIMBS) this.detach(id);
    this.dynamic.stopForRouteFall(inherited, angular, yaw);
    this.reconcileSupport();
    this.say(reason, 'warn');
  }

  advanceCompetitionTime(dt: number): void {
    const wasResting = this.session.resting;
    this.session.advance(dt, this.limbs, limbMap((limb) => readAbility(this.profile, 'Recovery', { limb, action: 'energy' })));
    if (wasResting) this.assistSupport = null;
    if (this.attemptRunning && this.session.expired) {
      if (this.staticControl) this.finishDirectEnergy(this.staticControl);
      if (this.motion) this.finishMotionEnergy(this.motion);
      this.staticControl = this.staticDock = this.motion = null;
      this.actionEnergy.flush(this.limbs, this.fatigueGrowth);
      this.endAttempt();
      this.say('五分钟测试已结束。', 'warn');
    }
  }

  private endAttempt(): void {
    if (this.attemptRunning) this.session.end();
    this.attemptRunning = false;
  }

  private restoreAttempt(parameters: Partial<Body>, attributes: Abilities | AbilityProfile, carry: boolean): boolean {
    const profile = 'limbs' in attributes ? attributes : abilityProfile(attributes);
    const abilities = rigAbilities(profile, 'limbs' in attributes ? DEFAULT_ABILITIES : attributes);
    const body = createBody(parameters.heightCm, parameters);
    if (!validBody(body) || !validAbilityProfile(profile)) {
      this.say('角色参数无效，保留当前姿态。', 'warn');
      return false;
    }
    const contacts = limbMap((id) => {
      const initial = this.wall.initialContacts[id];
      const hold = this.wall.holds.find((item) => item.id === initial.holdId);
      if (!hold || !hasContactSurface(hold, id)) throw new Error(`Invalid starting hold for ${id}`);
      const local = wallPoint(hold, initial.local);
      const volume = this.volumes.find((item) => item.id === hold.id)!;
      const contact = panelContact(volume, local, id) ?? volumeContacts(volume, id, volume.panel?.at(local) ?? local, .01)[0];
      if (!contact) throw new Error(`Invalid starting anchor for ${id}`);
      return contact;
    });
    const targets = limbMap((id) => contacts[id].point);
    const validateStart = (candidate: Pose, seed: Skeleton) => {
      let rig = seed;
      if (this.geometryOnly) {
        const check = checkPose({ current: candidate, previous: rig, body, abilities, anchors: targets, free: targets, goals: {},
          mass: this.mass, volumes: this.volumes, bounds: this.wall.bounds, panels: this.panels }, candidate);
        if (!check.feasible) return null;
        rig = check.rig;
      }
      const attached = limbMap((id) => this.place(id, contacts[id], rig, body));
      const pins = occupiedContacts(attached, undefined, body);
      if (pins.some(({ limb, contact }) => decideContact(limb, contact, pins, false, true, body).kind === 'blocked'
        || this.terminalOverlap(limb, contact, rig, pins))) return null;
      return { rig, attached };
    };
    const fit = (candidate: Pose) => {
      if (!legalPose(candidate, body, abilities, targets, this.panels)) return null;
      const rig = solveSkeleton(body, abilities, candidate, targets, undefined, this.mass, this.panels);
      const result = validateStart(candidate, rig);
      if (result || !LIMBS.some((id) => rig.limbs[id].forwardKnee)) return result;
      // Try the other knee bend at the same pelvis before moving an authored start.
      return validateStart(candidate, solveSkeleton(body, abilities, candidate, targets, undefined,
        this.mass, this.panels, {}, undefined, undefined, false));
    };
    const startPose = { ...this.wall.initialPose, pelvis: this.wall.startSpawnPosition ?? this.wall.initialPose.pelvis };
    let pose = boundedPose(startPose, this.wall.bounds, abilities.Flexibility);
    let starting = fit(pose);
    if (!starting) {
      const starts = [0, -0.08, 0.08, -0.16, 0.16, -0.24, 0.24, -0.36, 0.36];
      outer: for (const dy of starts) {
        for (const dx of starts) {
          for (const dz of [0, -0.1, 0.09, -0.18]) {
            const candidate = boundedPose({ ...startPose, pelvis: add(startPose.pelvis, v(dx, dy, dz)) }, this.wall.bounds, abilities.Flexibility);
            starting = fit(candidate);
            if (!starting) continue;
            pose = candidate;
            break outer;
          }
        }
      }
    }
    if (!starting) {
      this.say('这些身体参数无法维持起始接触。请检查臂展、关节范围或手脚与岩点的尺寸。', 'warn');
      return false;
    }
    const { rig, attached } = starting;
    this.body = { ...body };
    this.abilities = { ...abilities };
    this.profile = structuredClone(profile);
    if (carry) {
      if (this.staticControl) this.finishDirectEnergy(this.staticControl);
      if (this.motion) this.finishMotionEnergy(this.motion);
      this.actionEnergy.flush(this.limbs, this.fatigueGrowth);
    }
    const energy = limbMap((id) => {
      const state = initialEnergy();
      if (carry) configureEnergy(state, this.limbs[id].stamina, this.limbs[id].accumulatedFatigue);
      return state;
    });
    this.dynamic?.reset();
    this.actionEnergy.reset();
    this.actionEnergy.multiplier = this.rulesAt().staminaCostMultiplier;
    this.sustainedEnergySpent = limbMap(() => 0);
    this.routeDynos = 0;
    this.attemptRunning = false;
    this.lastSupportRelease = null;
    this.manualPosture = this.manualPostureReport = this.legPreparation = this.lastPostureRelease = null;
    this.actionWatch = null;
    this.controlFaults = [];
    this.actionFailure = this.supportFailure = this.chargedResolution = null;
    this.previousBodyVelocity = v();
    this.previousAngularVelocity = 0;
    this.previousYawVelocity = this.yawVelocity = 0;
    this.pose = pose;
    this.limbs = limbMap((id) => ({ ...energy[id], phase: 'Attached', point: attached[id].point, contact: attached[id], resting: false, strain: 0, slipTime: 0, impulse: 0 }));
    this.manualDepth = null;
    this.motion = null;
    this.staticControl = null;
    this.footRegrab = limbMap(() => null);
    this.nextFlagSmear = 0;
    this.staticDock = null;
    this.contactAssist = this.assistSupport = null;
    this.directContactTrace = null;
    this.lastDirectConfirmation = null;
    this.lastContactTrigger = undefined;
    this.lastMotionFailure = '';
    this.staticOutcome = 'Idle';
    this.charging = null;
    this.chargeBase = null;
    this.lastAction = null;
    this.wholeBodyDrive = null;
    this.wholeBodyStatic = null;
    this.qualityFeedback.reset();
    this.swapExits.clear();
    this.poseReport = null;
    this.lastDynamicCollision = null;
    this.avoidance = null;
    this.supportCascade = [];
    this.footSupportCheck = null;
    this.supportDirty = false;
    this.tensionTime = 0;
    this.reachDebug = null;
    this.reachLevels = null;
    this.lastReachInput = this.lastReachStart = null;
    this.contactAuditLimb = null;
    this.actionStartFrame = null;
    this.lastReach = null;
    this.lastContactConflict = null;
    this.lastSwapReason = null;
    this.phase = 'Climbing';
    this.unstable = 0;
    this.velocity = v();
    this.angularVelocity = 0;
    this.momentum = v();
    this.airTime = 0;
    this.time = 0;
    this.completedTime = null;
    this.completion = null;
    this.topTime = 0;
    this.lastTopInterruption = '';
    this.confirmingHold = undefined;
    this.swing = null;
    this.rig = rig;
    this.sampledCenter = this.rig.centerOfMass;
    this.centerVelocity = v();
    this.loads = this.computeLoads({});
    this.say('四点起始姿态已就绪。');
    return true;
  }

  setAbilityProfile(profile: AbilityProfile): boolean {
    if (!validAbilityProfile(profile)) return false;
    const next = rigAbilities(profile, this.abilities);
    if (next.Flexibility !== this.abilities.Flexibility || LIMBS.some((id) => next.jointFlexibility?.[id] !== this.abilities.jointFlexibility?.[id])) {
      const bounded = boundedPose(this.pose, this.wall.bounds, next.Flexibility);
      if (bounded.lean !== this.pose.lean || bounded.pitch !== this.pose.pitch || bounded.turn !== this.pose.turn
        || bounded.headPitch !== this.pose.headPitch || !checkPose({ ...this.poseContext(), abilities: next }, this.pose).feasible) return false;
      this.rig = solveSkeleton(this.body, next, this.pose, limbMap((id) => this.limbs[id].point), this.rig, this.mass, this.panels);
    }
    this.profile = structuredClone(profile);
    this.abilities = next;
    this.loads = this.computeLoads({});
    return true;
  }

  setFatigue(id: Limb, value: number): void {
    if (Number.isFinite(value)) this.setLimbEnergy(id, staminaForMultiplier(value));
  }

  setLimbEnergy(id: Limb, stamina: number, fatigue = this.limbs[id].accumulatedFatigue): void {
    configureEnergy(this.limbs[id], stamina, fatigue);
    this.assistSupport = null;
    this.contactAssist = null;
    this.loads = this.computeLoads({});
  }

  estimateImpact(limb: Limb, contact: Contact, rig: Skeleton, force: Vec3, replaced?: Limb): SupportSnapshot {
    const contacts = [...this.supports().filter((item) => item.limb !== limb && item.limb !== replaced), { limb, contact, strength: 1 }];
    return evaluateSupport({ rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts, impact: { limb, force } });
  }

  setWallAngle(degrees: number): void {
    if (this.geometryOnly && !this.checkCurrentPose().feasible) {
      this.say('当前姿态校验失败，已保留原有墙角。', 'warn');
      return;
    }
    this.wall.wallAngle = wallAngle(degrees, this.wallAngle);
    if (!this.geometryOnly) this.loads = this.computeLoads();
  }

  setSegmentAngle(id: string, degrees: number): boolean {
    const before = this.wall.segments;
    if (!before?.some((segment) => segment.id === id)) return false;
    const panels = this.panels, volumes = this.volumes, bounds = this.wall.bounds;
    this.wall.segments = before.map((segment) => segment.id === id ? { ...segment, angle: wallAngle(degrees, segment.angle) } : segment);
    this.panels = wallFrames(this.wall);
    this.volumes = this.wall.holds.map((hold) => this.volume(hold));
    this.wall.bounds = wallBounds(this.panels, bounds);
    if (this.reset()) return true;
    this.wall.segments = before;
    this.panels = panels;
    this.volumes = volumes;
    this.wall.bounds = bounds;
    return false;
  }

  setDepth(depth: number | null): boolean {
    if (depth !== null && !Number.isFinite(depth)) return false;
    if (depth !== null && (this.phase !== 'Climbing' || this.actionBusy || this.staticControl || this.staticDock)) {
      this.say('等待当前动作结束后再调整身体。', 'warn');
      return false;
    }
    this.manualDepth = depth === null ? null : clamp(depth, POSE.minDepth, POSE.maxDepth);
    if (depth === null) { this.say('离墙距离已恢复自动计算。'); return true; }
    const panel = this.panelAt(this.pose.pelvis);
    const clearance = panel?.local(this.pose.pelvis).z ?? this.pose.pelvis.z;
    const moved = this.shiftBody(scale(panel?.normal ?? v(0, 0, 1), this.manualDepth! - clearance));
    if (this.geometryOnly) this.manualDepth = this.panelAt(this.pose.pelvis)?.local(this.pose.pelvis).z ?? this.pose.pelvis.z;
    return moved;
  }

  shiftBody(delta: Vec3, leanDelta = 0, pitchDelta = 0, turnDelta = 0): boolean {
    if (this.phase !== 'Climbing' || this.actionBusy || this.staticControl || this.staticDock) { this.say('等待当前动作结束后再调整身体。', 'warn'); return false; }
    const request = { ...this.pose, pelvis: add(this.pose.pelvis, delta), lean: this.pose.lean + leanDelta, pitch: this.pose.pitch + pitchDelta,
      turn: turnDelta ? (this.pose.turn ?? 0) + turnDelta : this.pose.turn };
    if (this.geometryOnly) return this.moveBody(request);
    const result = limitPose(this.pose, request, this.body, this.abilities, this.anchors());
    this.pose = result.pose;
    this.refreshRig();
    this.loads = this.computeLoads();
    this.say(result.limited ? '支撑或关节限制了重心调整，接触位置保持固定。' : '已调整重心，保留所有固定接触。', result.limited ? 'warn' : 'ok');
    return !result.limited;
  }

  anchors(except?: Limb): Targets {
    const anchors: Targets = {};
    for (const id of LIMBS) if (id !== except && this.limbs[id].contact) anchors[id] = this.limbs[id].contact!.point;
    return anchors;
  }

  editHold(id: string, patch: Partial<Omit<Hold, 'id'>>): boolean {
    if (this.actionBusy || this.staticControl || this.staticDock) { this.say('等待动作结束后再编辑岩点。', 'warn'); return false; }
    const hold = this.wall.holds.find((item) => item.id === id);
    if (!hold) return false;
    const next = { ...hold, ...patch };
    if (this.panels.length && !this.panels.some((panel) => panel.segment.id === next.wallRegion)) return false;
    const base = next.baseDepth ?? 0;
    if (![...Object.values(next.position), next.size.x, next.size.y, base, next.rotationDeg,
      next.effective.x, next.effective.y, length(next.preferredDirection), next.grip, next.step, next.friction,
      next.toleranceDeg, next.positionFalloff, next.directionFalloff, next.edgeQuality].every(Number.isFinite)
      || next.size.x <= 0 || next.size.y <= 0 || next.effective.x <= 0 || next.effective.y <= 0
      || base < 0 || next.position.z < base || length(next.preferredDirection) < 1e-5
      || next.grip < 0 || next.step < 0 || next.friction < 0 || next.toleranceDeg <= 0
      || next.positionFalloff <= 0 || next.directionFalloff <= 0 || next.edgeQuality < 0 || next.edgeQuality > 1) {
      this.say('有效范围、离墙深度或受力方向无效。', 'warn');
      return false;
    }
    const x = next.size.x / hold.size.x, y = next.size.y / hold.size.y;
    const rx = next.effective.x === hold.effective.x ? x : next.effective.x / hold.effective.x;
    const ry = next.effective.y === hold.effective.y ? y : next.effective.y / hold.effective.y;
    const move = (point: Vec2) => ({ x: point.x * x, y: point.y * y });
    const resizeArea = <T extends GripArea>(area: T): T => ({ ...area, center: move(area.center),
      radius: { x: area.radius.x * rx, y: area.radius.y * ry } });
    if (hold.contactPatches && !patch.contactPatches && (patch.effective || patch.size)) {
      const update = (patches: typeof hold.contactPatches.hand) => patches.map((zone) => ({
        ...resizeArea(zone), best: zone.best?.map(move), optimal: zone.optimal?.map(resizeArea),
        preferred: zone.preferred?.map(resizeArea), weak: zone.weak?.map(resizeArea),
        falloff: zone.falloff && { ...zone.falloff, distance: zone.falloff.distance * Math.sqrt(rx * ry) },
      }));
      next.contactPatches = { hand: update(hold.contactPatches.hand), foot: update(hold.contactPatches.foot) };
    }
    const fitParameters = [next.fitGeometry, ...[...(next.contactPatches?.hand ?? []), ...(next.contactPatches?.foot ?? [])].map(({ fit }) => fit)];
    if (fitParameters.some((item) => item && (Object.values(item).some((value) => !Number.isFinite(value) || value < 0)
      || item.maxFingers !== undefined && ![1, 2, 3, 4].includes(item.maxFingers)))) {
      this.say('岩点适配参数无效。', 'warn');
      return false;
    }
    const forceOptions = [next.support?.hand, next.support?.foot,
      ...[...(next.contactPatches?.hand ?? []), ...(next.contactPatches?.foot ?? [])].map(({ support }) => support)];
    if ((next.impactTolerance !== undefined && (!Number.isFinite(next.impactTolerance) || next.impactTolerance <= 0))
      || forceOptions.some((part) => part && (
        (part.friction !== undefined && (!Number.isFinite(part.friction) || part.friction < 0))
        || (part.spread !== undefined && (!Number.isFinite(part.spread) || part.spread < 0))
        || [part.normal, ...(part.directions ?? [])].some((value) => value && (!finitePoint(value) || length(value) < 1e-7))))) {
      this.say('岩点支撑方向或冲击容忍度无效。', 'warn');
      return false;
    }
    const positiveArea = ({ center, radius }: GripArea) => radius.x > 0 && radius.y > 0
      && [center.x, center.y, radius.x, radius.y].every(Number.isFinite);
    const probability = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
    if (next.contactPatches && [...next.contactPatches.hand, ...next.contactPatches.foot].some((zone) => {
      const { best, optimal, preferred, weak, falloff, entry, support } = zone;
      return ![zone, ...(optimal ?? []), ...(preferred ?? []), ...(weak ?? [])].every(positiveArea)
        || (entry && (!finitePoint(entry.direction) || length(entry.direction) < 1e-7 ||
          !Number.isFinite(entry.angleDeg) || entry.angleDeg <= 0 || entry.angleDeg > 180))
        || (support?.preferred && (!finitePoint(support.preferred) || length(support.preferred) < 1e-7))
        || (best ?? []).some((point) => !Number.isFinite(point.x + point.y))
        || preferred?.some(({ quality }) => !probability(quality)) || weak?.some(({ maximum }) => !probability(maximum))
        || (falloff && (![falloff.distance, falloff.exponent, falloff.scale].every((n) => Number.isFinite(n) && n > 0) || !probability(falloff.minimum)));
    })) {
      this.say('岩点接触区域无效。', 'warn');
      return false;
    }
    const policy = next.contactCapacity;
    const caps = [policy?.maxHandContacts, policy?.maxFootContacts, policy?.maxTotalContacts];
    if (caps.some((cap, i) => cap !== undefined && (!Number.isInteger(cap) || cap < 0 || cap > (i === 2 ? 4 : 2)))
      || Object.values(policy?.footprint ?? {}).some((size) => !Number.isFinite(size.x + size.y) || size.x <= 0 || size.y <= 0)) {
      this.say('接触容量或占用尺寸无效。', 'warn');
      return false;
    }
    const volume = this.volume(next);
    const oldVolume = this.volumes.find((item) => item.id === id)!;
    const affectedStart = LIMBS.filter((limb) => this.wall.initialContacts[limb].holdId === id);
    const changesStart = affectedStart.some((limb) => {
      const local = this.wall.initialContacts[limb].local;
      const nextContact = panelContact(volume, wallPoint(next, local), limb);
      const previous = panelContact(oldVolume, wallPoint(hold, local), limb);
      return next.wallRegion !== hold.wallRegion || !hasContactSurface(next, limb)
        || !nextContact || !previous || distance(nextContact.point, previous.point) > RIGID_CONTACT_EPSILON;
    });
    const starts = occupiedContacts(Object.fromEntries(affectedStart.map((limb) => [
      limb, panelContact(volume, wallPoint(next, this.wall.initialContacts[limb].local), limb),
    ])), undefined, this.body);
    const startingConflict = starts.some(({ limb, contact }) => decideContact(limb, contact, starts, false, true, this.body).kind === 'blocked');
    if (changesStart || startingConflict) {
      // The test wall keeps its fixed starting fixtures available for one-key reset.
      this.say('起始岩点的位置和可用部位由测试墙配置固定，可现场改变质量及受力方向。', 'warn');
      return false;
    }
    if (this.geometryOnly && (limbObstacle([volume], this.rig) || bodyCollision(this.body, this.rig, [], [volume]))) {
      this.say('调整后的岩点会穿过当前肢体，请先移动肢体。', 'warn');
      return false;
    }
    Object.assign(hold, next);
    invalidateContactSurfaces(hold);
    if (this.wall.top?.holdId === id && this.wall.top.region) this.wall.top.region = resizeArea(this.wall.top.region);
    this.panels = wallFrames(this.wall);
    this.volumes = this.wall.holds.map((item) => this.volume(item));
    const updated = this.volumes.find((item) => item.id === id)!;
    let released = 0;
    const kept: Partial<LimbMap<Contact>> = {};
    const occupied = LIMBS.filter((limb) => this.limbs[limb].contact?.hold.id === id);
    for (const limb of occupied) {
      const state = this.limbs[limb];
      const point = state.contact!.point;
      const surface = state.contact!.surfaceId;
      const sample = surface ? contactsAtWorld([updated], limb, point, .004).find((contact) => contact.surfaceId === surface)
        : this.contactOn(updated, point, limb);
      const nextContact = sample && this.place(limb, sample);
      const decision = nextContact && decideContact(limb, nextContact, occupiedContacts(kept, undefined, this.body), false, true, this.body);
      if (!nextContact || distance(nextContact.point, point) > RIGID_CONTACT_EPSILON || !decision || decision.kind === 'blocked' || decision.kind === 'swap') {
        this.detach(limb);
        released++;
      } else { state.contact = decision.partial ?? nextContact; kept[limb] = state.contact; }
    }
    this.refreshRig();
    this.loads = this.computeLoads({});
    this.say(`${id} 参数已更新${released ? `，释放了 ${released} 个已失效的接触` : '，有效接触位置保持不变'}。`, released ? 'warn' : 'ok');
    if (!this.geometryOnly && this.phase === 'Climbing' && this.supports().length === 0) this.drop();
    return true;
  }

  occupiedContacts(holdId?: string) {
    return occupiedContacts(limbMap((id) => this.limbs[id].contact), holdId, this.body);
  }

  private place(id: Limb, contact: Contact, rig = this.rig, body = this.body): Contact {
    const placed = placeContact(id, contact, body, sub(contact.point, rig.limbs[id].wrist));
    return contact.placement?.physicalFootprint ? partialContact(placed, id, body) ?? placed : placed;
  }

  contactDecision(id: Limb, contact: Contact, swap = false, leaving: ReadonlySet<Limb> = new Set()): ContactDecision {
    const floor = this.rulesAt(contact.hold.id).minimumContactQuality[isHand(id) ? 'hand' : 'foot'];
    if (contact.quality + 1e-9 < floor || contact.hold.onRoute === false
      || this.wall.routeHoldIds && this.wall.holds.some((hold) => hold.id === contact.hold.id && hold.onRoute === false)) {
      return { kind: 'blocked', reason: 'route' };
    }
    const placed = contact.placement ? contact : this.place(id, contact);
    return decideContact(id, placed, this.occupiedContacts(contact.hold.id).filter(({ limb }) => !leaving.has(limb)), swap, false, this.body);
  }

  private placementPriority(id: Limb, contact: Contact, swap: boolean, leaving?: ReadonlySet<Limb>): number {
    const placed = contact.placement ? contact : this.place(id, contact);
    return contactPriority(this.contactDecision(id, placed, swap, leaving), placed);
  }

  private terminalOverlap(id: Limb, contact: Contact, rig: Skeleton, peers = this.occupiedContacts(contact.hold.id), except?: Limb): Limb | undefined {
    if (!contact.placement) return;
    const tip = rig.limbs[id];
    const samples = [0, .22, .43];
    for (const other of peers) {
      if (other.limb === id || other.limb === except || other.contact.hold.id !== contact.hold.id) continue;
      const peer = rig.limbs[other.limb];
      const pad = contact.placement.physicalFootprint ?? contact.placement.footprint;
      const peerPad = other.contact.placement?.physicalFootprint ?? other.footprint;
      const radius = .47 * (Math.min(pad.x, pad.y) + Math.min(peerPad.x, peerPad.y));
      if (samples.some((a) => samples.some((b) =>
        distance(blend(tip.end, tip.wrist, a), blend(peer.end, peer.wrist, b)) < radius))) return other.limb;
    }
  }

  private adjustedContact(id: Limb, sample: Contact, rig: Skeleton): Contact | null {
    const placed = this.place(id, sample, rig);
    const decision = this.contactDecision(id, placed);
    return decision.kind !== 'blocked' && decision.kind !== 'swap'
      && contactEntryAllowed(placed, sub(placed.point, rig.limbs[id].wrist)) && !this.terminalOverlap(id, placed, rig) ? decision.partial ?? placed : null;
  }

  private reportContactBlock(id: Limb, target: Vec3, gap: number): boolean {
    for (const contact of this.contactCandidates(id, target, gap)) {
      const decision = this.contactDecision(id, contact, true);
      if (decision.kind !== 'blocked') continue;
      this.lastContactConflict = decision.reason;
      this.say(contactConflictText[decision.reason] + '。', 'warn');
      return true;
    }
    return false;
  }

  private contactCandidates(id: Limb, target: Vec3, gap: number, holdId?: string) {
    if (!this.panels.length) return contactsAt(holdId ? this.wall.holds.filter((hold) => hold.id === holdId) : this.wall.holds, id, target);
    const volumes = this.volumes.filter((volume) => volume.hold.onRoute !== false && (!holdId || volume.id === holdId));
    const found = contactsAtWorld(volumes, id, target, gap);
    if (!isHand(id)) for (const volume of volumes) {
      if (found.some((contact) => contact.hold.id === volume.id)) continue;
      const edge = rockBrace(volume, target, gap, id);
      if (edge) found.push(edge);
      if (edge?.treadEdge) {
        const brace = rockBrace(volume, target, gap);
        if (brace) found.push(brace);
      }
    }
    return found;
  }

  private smear(id: Limb, point: Vec3): Contact | null {
    const panel = this.panelAt(point);
    return !isHand(id) && panel ? wallSmear(panel, point, this.volumes) : null;
  }

  findContact(id: Limb, target: Vec3, adjustment: boolean, leaving: ReadonlySet<Limb> = new Set(), gap = .27, holdId?: string, swap = false): Contact | null {
    const locked = this.limbs[id].contact;
    return this.contactCandidates(id, target, gap, holdId).find((candidate) => {
      if (adjustment && candidate.hold.id !== locked?.hold.id) return false;
      if (adjustment && (candidate.auxiliary && candidate.auxiliary !== locked?.auxiliary || candidate.treadEdge && !locked?.treadEdge)) return false;
      return this.contactDecision(id, candidate, swap && !adjustment, leaving).kind !== 'blocked';
    }) ?? null;
  }

  private markedContacts(id: Limb, lock: WorldTarget, adjust: boolean, leaving?: ReadonlySet<Limb>): Contact[] {
    const volume = this.volumes.find(({ id }) => id === lock.holdId);
    if (!volume || volume.hold.onRoute === false) return [];
    const samples = [lock.point];
    if (!adjust && this.occupiedContacts(lock.holdId).some(({ limb }) => limb !== id)) {
      samples.push(...sharingSamples(volume, id, lock.point, .10).map(({ point }) => point));
    }
    const patch = contactPatchesFor(volume.hold, isHand(id) ? 'hand' : 'foot') ?? [{ center: v(), radius: volume.hold.effective }];
    for (const { center, radius } of patch) {
      for (const step of [v(), v(.48), v(-.48), v(0,.48), v(0,-.48)]) {
        const local = wallPoint(volume.hold, add(v(center.x, center.y), v(step.x * radius.x, step.y * radius.y)));
        const point = this.contactOn(volume, volume.panel?.at(local) ?? local, id)?.point;
        if (point && distance(point, lock.point) < .10) samples.push(point);
      }
    }
    const locked = this.limbs[id].contact;
    return samples.flatMap((point) => this.contactCandidates(id, point, .025, lock.holdId).filter((sample) =>
      (!adjust || sample.hold.id === locked?.hold.id
        && (!sample.auxiliary || sample.auxiliary === locked?.auxiliary) && (!sample.treadEdge || locked?.treadEdge))
      && this.contactDecision(id, sample, this.geometryOnly && !adjust, leaving).kind !== 'blocked')).filter((contact, i, candidates) => candidates.findIndex((other) => contact.surfaceId === other.surfaceId && distance(contact.point, other.point) < .006) === i)
      .map((contact) => ({ contact, priority: this.placementPriority(id, contact, !adjust, leaving) }))
      .sort((a, b) => a.priority - b.priority || distance(a.contact.point, lock.point) - distance(b.contact.point, lock.point))
      .map(({ contact }) => contact);
  }

  fitContact(id: Limb, sample: Contact, solve?: ContactFit, swap = true): FittedContact | null {
    this.lastContactConflict = null;
    const current = this.rig;
    const fixed = this.anchors(id);
    const peers = this.occupiedContacts(sample.hold.id);
    const fit = solve ?? ((anchors, goals) => dynamicPose(this, this.pose, anchors, limbMap((limb) => current.limbs[limb].end), goals));
    const initial = this.contactDecision(id, sample, swap);
    if (initial.kind === 'blocked' && (initial.reason === 'invalid' || initial.reason === 'capacity' || initial.reason === 'route')) {
      this.lastContactConflict = initial.reason;
      return null;
    }
    const result = fit(fixed, { [id]: sample.point });
    const placed = result ? this.place(id, sample, result.rig) : this.place(id, sample);
    if (result && !contactEntryAllowed(placed, sub(placed.point, result.rig.limbs[id].wrist))) {
      this.lastContactConflict = 'direction';
      return null;
    }
    const decision = this.contactDecision(id, placed, swap);
    if (decision.kind === 'blocked') this.lastContactConflict = decision.reason;
    if (result && (decision.kind === 'attach' || decision.kind === 'match')) {
      const collision = this.terminalOverlap(id, placed, result.rig, peers);
      if (!collision) return { id, contact: decision.partial ?? placed, current, result, decision };
      this.lastContactConflict = 'limb';
    }
    if (decision.kind !== 'swap') return null;
    const other = decision.replaced;
    delete fixed[other];
    const before = this.limbs[other].contact!;
    const normal = before.wallNormal ?? this.inputPanel(other)?.normal ?? v(0, 0, 1);
    const right = this.inputPanel(other)?.right ?? v(1);
    const sign = other.startsWith('left') ? -1 : 1;
    const clearance = Math.max(CONTACT_MANAGEMENT.swapInitialClearance,
      (before.placement?.footprint.depth ?? 0) + placed.placement!.footprint.depth + .004);
    const directions = [normal, unit(add(normal, scale(right, .8 * sign))),
      unit(add(normal, scale(right, -.8 * sign))), unit(add(normal, v(0, -.7)))];
    for (const direction of directions) {
      const goal = add(before.point, scale(direction, clearance));
      if (distance(goal, sample.point) < clearance - 1e-6
        || tracePanels(this.panels, before.point, goal) || traceHoldPath(this.volumes, before.point, goal)) continue;
      const result = fit(fixed, { [id]: sample.point, [other]: goal });
      if (!result) continue;
      const contact = this.place(id, sample, result.rig);
      if (this.contactDecision(id, contact, false, new Set([other])).kind === 'blocked'
        || !contactEntryAllowed(contact, sub(contact.point, result.rig.limbs[id].wrist)) || this.terminalOverlap(id, contact, result.rig, peers, other)) continue;
      this.lastContactConflict = null;
      return { id, contact, decision, current, result, exit: { id: other, direction } };
    }
    this.lastContactConflict = 'limb';
    return null;
  }

  commitContact(fit: FittedContact, impulse = 0, before?: Contact, reaction?: Vec3): boolean {
    const { id, contact, current, result, exit, decision } = fit;
    const tip = result.rig.limbs[id];
    const tipError = distance(tip.end, contact.point);
    const rejection = this.rig !== current ? 'stale-solved-pose' : !tip.valid ? 'invalid-final-ik'
      : tipError > POSE_STAGE.contactTolerance ? 'final-anchor-error'
        : !contactEntryAllowed(contact, sub(tip.end, tip.wrist)) ? 'contact-entry-direction' : exit && this.numericSupport && isHand(id) && this.limbs[id].stamina <= 0 ? 'swap-hand-exhausted' : '';
    if (rejection) {
      this.trackContact(id, 'failure', rejection, contact, tipError);
      return false;
    }
    const leaving = exit ? new Set([exit.id]) : undefined;
    const fresh = this.contactDecision(id, contact, false, leaving);
    if (fresh.kind === 'blocked' || (!exit && fresh.kind !== decision.kind)
      || (exit && this.limbs[exit.id].contact?.hold.id !== contact.hold.id)) {
      this.trackContact(id, 'failure', fresh.kind === 'blocked' ? fresh.reason : 'occupancy-changed', contact, tipError);
      return false;
    }
    if (decision.kind === 'swap') this.lastSwapReason = decision.reason;
    if (exit) {
      this.trackContact(exit.id, 'cleared', 'swap', this.limbs[exit.id].contact ?? undefined);
      this.detach(exit.id);
      this.dynamic?.forgetContact(exit.id);
      this.swapExits.set(exit.id, { direction: exit.direction, started: this.time, progress: 0 });
    }
    this.swapExits.delete(id);
    Object.assign(this.limbs[id], { contact, phase: 'Attached', impulse });
    this.acceptPose(result);
    if (this.legPreparation?.stage === 'Executing' && this.legPreparation.action === id) this.releasePreparedPosture('contact-created');
    this.loads = this.computeLoads({});
    this.trackContact(id, 'created', decision.kind, contact, tipError);
    if (this.numericSupport && decision.kind === 'swap') {
      const [min, max] = ENERGY.action.swap;
      this.actionEnergy.add('swap', mix(min, max, 1 - contact.quality), { [id]: .8, [decision.replaced]: .2 },
        this.rulesAt(contact.hold.id).staminaCostMultiplier);
    } else if (this.numericSupport && decision.kind === 'match' && !before) {
      const [min, max] = ENERGY.action.match;
      this.actionEnergy.limb('match', id, mix(min, max, 1 - contact.quality), this.rulesAt(contact.hold.id).staminaCostMultiplier);
    }
    if (decision.kind === 'swap') this.events.emit({ type: isHand(id) ? 'HandSwap' : 'FootSwap', limb: id, otherLimb: decision.replaced,
      point: contact.point, holdId: contact.hold.id, quality: contact.quality });
    if (decision.kind === 'match' && !before && !contact.auxiliary) this.events.emit({ type: isHand(id) ? 'HandMatch' : 'FootMatch', limb: id, otherLimb: decision.peer,
      point: contact.point, holdId: contact.hold.id, quality: contact.quality });
    this.contactFeedback(id, contact, !!before, before, reaction);
    return true;
  }

  private advanceSwapExits(): void {
    for (const [id, exit] of this.swapExits) {
      if (this.limbs[id].contact || this.staticLimb === id || this.actionLimb === id || this.phase === 'Ground') {
        this.swapExits.delete(id);
        continue;
      }
      const progress = clamp01((this.time - exit.started) / CONTACT_MANAGEMENT.swapSeconds);
      const step = (ease(progress) - ease(exit.progress)) * CONTACT_MANAGEMENT.swapTravel;
      exit.progress = progress;
      const free = limbMap((limb) => this.rig.limbs[limb].end);
      if (step > 0) for (const fraction of [1, .5]) {
        const goal = add(free[id], scale(exit.direction, step * fraction));
        const fit = dynamicPose(this, this.pose, this.anchors(), free, { [id]: goal });
        if (fit) { this.acceptPose(fit); break; }
      }
      if (progress >= 1) this.swapExits.delete(id);
    }
  }

  private targetOffset(id: Limb, target: WorldTarget): Vec3 {
    const origin = this.rig.limbs[id].end;
    const from = this.inputPanel(id);
    const to = this.volumes.find(({ id }) => id === target.holdId)?.panel;
    if (!from || !to) return v(target.point.x - origin.x, target.point.y - origin.y);
    return v(to.local(target.point).x - from.local(origin).x,
      to.start + to.local(target.point).y - from.start - from.local(origin).y);
  }

  directionToTarget(id: Limb, target: WorldTarget): Vec3 { return unit(this.targetOffset(id, target), v()); }

  preview(intent: PlayerIntent, execute = false, whileMoving = false): Preview {
    const dynamic = intent.mode === 'DynamicMove' || intent.dynamic;
    if (dynamic && !isHand(intent.limb)) {
      const { end, root } = this.rig.limbs[intent.limb];
      return { origin: end, target: end, direction: v(), distance: 0, possibleContact: null,
        pose: null, fromRoot: root, projectedRange: 0, reason: HAND_POWER_HINT };
    }
    if (this.dynamic && dynamic) {
      const plan = planDynamic(this, intent);
      return { ...previewDynamic(this, plan), tier: actionProfile(plan.limb, plan.direction, plan.charge).tier };
    }
    const plan = this.projectIntent(intent, execute, undefined, whileMoving);
    if (plan.reason) return { ...plan, pose: null };
    if (this.geometryOnly) {
      let result = this.planReach(intent.limb, plan, intent.force, execute, intent.adjust);
      const fixed = this.reachDebug?.failure ?? null;
      const mark = intent.target ?? (plan.possibleContact && { holdId: plan.possibleContact.hold.id, point: plan.possibleContact.point });
      if (!result.pose && mark && chargedMode(intent.mode)) {
        for (const contact of this.markedContacts(intent.limb, mark, intent.adjust).slice(0, 4)) {
          if (distance(contact.point, plan.target) < .006) continue;
          const candidate = this.planReach(intent.limb, { ...plan, target: contact.point, possibleContact: contact, assist: undefined },
            intent.force, false, intent.adjust);
          if (!candidate.pose) continue;
          result = candidate;
          break;
        }
      }
      const charge = intent.charge ?? intent.force;
      const canCooperate = isHand(intent.limb) && chargedMode(intent.mode) && intent.charge !== undefined
        && !intent.adjust && charge >= COOP.starts && charge < 1;
      const targetPanel = result.possibleContact?.hold.wallRegion;
      const keepsBridgedFeet = targetPanel && (['leftFoot', 'rightFoot'] as const).some((foot) => {
        const contact = this.limbs[foot].contact;
        return contact && contact.hold.type !== 'Volume' && contact.hold.wallRegion !== targetPanel
          && contact.point.y >= this.pose.pelvis.y - COOP.bridgeFootBelowPelvis;
      });
      const preferFixed = result.pose && (result.via?.length || keepsBridgedFeet);
      const drives = canCooperate && this.support && !preferFixed ? cooperativeDrives(intent.limb, plan.direction, charge, this.supports(), this.rig,
        this.support, this.profile, this.fatigue, this.cooperativeTraits, { pose: this.pose, target: plan.target, targetNormal: plan.region?.normal }) : [];
      for (const drive of drives) {
        const foot = drive.releaseFoot;
        const reachBudget = COOP.baseTravel + COOP.driveTravel * drive.output;
        if (!result.pose && distance(plan.origin, plan.target) > reachBudget) continue;
        const anchors = this.anchors(intent.limb);
        if (foot) delete anchors[foot];
        const chosen = result.pose ? result : plan;
        const preferred = drive.kind === 'Rotational' ? { hipTurn: (this.pose.turn ?? 0) + drive.turn * .65,
          shoulderTurn: (this.pose.torsoTurn ?? 0) + drive.torsoTurn * .62 } : undefined;
        let candidate = this.planReach(intent.limb, { ...chosen, assist: undefined }, intent.force, false, false, anchors, preferred);
        if (!candidate.pose && preferred) candidate = this.planReach(intent.limb, { ...chosen, assist: undefined }, intent.force, false, false, anchors);
        if (!candidate.pose) continue;
        const support = this.cooperationBalance(intent.limb, foot, candidate.pose, candidate.target);
        if (support.normalizedForce > COOP.maxForceError || support.normalizedMoment > COOP.maxMomentError) continue;
        result = { ...candidate, cooperation: drive, unassisted: result.pose ? result : undefined };
        break;
      }
      if (execute) {
        const success = result.pose;
        const finalRig = success && solveSkeleton(this.body, this.abilities, success,
          { ...limbMap((id) => this.limbs[id].point), [intent.limb]: result.target }, this.rig, this.mass, this.panels);
        if (finalRig) this.reportReach(intent.limb, result.target, null, finalRig);
        this.reachLevels = { allowed: canCooperate ? 3 : 2, fixed, result: success ? null : this.reachDebug?.failure ?? null,
          root: finalRig ? finalRig.limbs[intent.limb].root : undefined, cooperation: result.cooperation,
          pushFailure: canCooperate && !result.cooperation && !preferFixed ? 'PUSH_LIMIT' : undefined,
          path: Array.from({ length: 17 }, (_, i) => reachPathPoint(result.origin, result.target, i / 16,
            intent.adjust, result.normal, result.lipClearance, result.via)) };
      }
      return result;
    }
    const pose = searchPose(this.pose, this.body, this.abilities, this.anchors(intent.limb), { [intent.limb]: plan.target }, sub(plan.target, plan.origin), this.depthTarget());
    return { ...plan, pose, reason: pose ? '' : '现有支撑和关节限制下，该目标不可达。' };
  }

  private canShare(id: Limb, contact: Contact, other: Limb, otherContact: Contact): boolean {
    return contact.hold.id !== otherContact.hold.id || decideContact(id, contact,
      [...this.occupiedContacts(contact.hold.id).filter(({ limb }) => limb !== other && limb !== id), ...occupiedContacts({ [other]: otherContact })], false).kind !== 'blocked';
  }

  private projectIntent(intent: PlayerIntent, execute: boolean, leaving?: ReadonlySet<Limb>, whileMoving = false): Omit<Preview, 'pose'> {
    const { limb: id, adjust, target: lock } = intent;
    const chain = chainFor(this.body, this.abilities, this.pose, id);
    const origin = this.rig.limbs[id].end;
    const offset = lock ? this.targetOffset(id, lock) : null;
    const localDirection = unit(offset ?? v(intent.direction.x, intent.direction.y), v());
    const force = clamp01(intent.force);
    const state = this.limbs[id];
    const max = chain.lengths.reduce((sum, n) => sum + n, 0);
    const charged = chargedMode(intent.mode);
    const travel = (adjust ? MOVE.adjustmentTravel : max * MOVE.normalTravel) * force;
    const precision = Math.max(.08, 1 - performanceRating(this.abilities.Coordination, 'Coordination') / 125) + (1 - state.stamina / ENERGY.max) * 0.3;
    const overshoot = execute && !adjust && !charged ? clamp01((force - MOVE.overshootStarts) / (1 - MOVE.overshootStarts)) * MOVE.overshoot * precision : 0;
    const panel = this.panelAt(origin, state.contact?.hold.wallRegion);
    const direction = panel ? panel.vector(localDirection) : localDirection;
    const local = panel?.local(origin);
    const span = travel + overshoot;
    const proposed = panel && local ? stripPoint(this.panels, panel.start + local.y + localDirection.y * span,
      local.x + localDirection.x * span, Math.max(local.z, .085)) : null;
    const requested = proposed?.point ?? add(origin, scale(direction, span));
    const atLock = lock && (charged || distance(origin, lock.point) <= span)
      ? charged ? this.markedContacts(id, lock, adjust, leaving)[0] ?? null
        : this.findContact(id, lock.point, adjust, leaving, .025, lock.holdId, this.geometryOnly) : null;
    const selected = lock ? atLock : this.findContact(id, requested, adjust, leaving, charged ? STATIC_MOVE.dockGap : .27, undefined, this.geometryOnly);
    const pressSpeed = span / Math.max(.14, mix(MOVE.maxDuration, MOVE.minDuration, force) * .76);
    const precise = !(isHand(id) && (intent.charge ?? force) >= COOP.starts);
    const assist = charged ? this.readContactAssist(id, 'ChargedStaticMove', lock && atLock ? atLock.point : requested, direction, pressSpeed, selected,
      lock?.holdId, undefined, !!lock && !atLock, precise) : undefined;
    const possibleContact = assist?.candidate ?? (charged && !lock ? null : selected);
    const targetPanel = possibleContact && lock ? this.panelAt(possibleContact.point, possibleContact.hold.wallRegion) : proposed?.panel;
    const target = possibleContact?.point ?? (charged && lock ? lock.point : proposed ? proposed.panel.at({ ...proposed.panel.local(requested), z: Math.max(.13, local!.z) })
      : v(requested.x, requested.y, Math.max(0.095, mix(origin.z, this.pose.pelvis.z - MOVE.depthMovingOffset, 0.58))));
    const normal = targetPanel && panel ? unit(add(panel.normal, targetPanel.normal), panel.normal) : undefined;
    const region = targetPanel ?? this.panelAt(target);
    const projectedRange = reachSectionRadius(chain.anchor, target, max, region);
    let reason = '';
    if (this.phase !== 'Climbing') reason = '请重置姿态后再次出手。';
    else if (this.motion && !whileMoving) reason = '等待当前动作完成。';
    else if (state.phase === 'Slipping') reason = '这个肢体正在脱落。';
    else if (!this.geometryOnly && state.stamina < MOVE.minStamina) reason = '该肢体体力不足。';
    else if (force < MOVE.minForce || length(direction) < MOVE.stickDeadzone) {
      reason = reachMessages.INPUT_DIRECTION;
      if (execute) this.reportReach(id, target, 'INPUT_DIRECTION');
    }
    else if (adjust && !state.contact) reason = '微调需要已有接触。';
    else if (adjust && !possibleContact) reason = '微调目标超出当前岩点的有效范围。';
    else if (charged && lock && !possibleContact) reason = reachMessages.CONTACT_INVALID;
    else if (target.x < this.wall.bounds.minX || target.x > this.wall.bounds.maxX || target.y < this.wall.bounds.minY || target.y > this.wall.bounds.maxY) reason = '目标离开测试岩墙。';
    if (execute && charged && lock && !possibleContact) this.reportReach(id, lock.point, 'CONTACT_INVALID');
    return { origin, target, direction, distance: travel + overshoot, possibleContact, fromRoot: chain.anchor, projectedRange, reason, normal,
      adjusting: adjust, region, assist, tier: this.geometryOnly ? actionProfile(id, direction, intent.charge ?? intent.force).tier : undefined };
  }

  execute(intent: PlayerIntent, transition?: number): boolean {
    const id = intent.limb;
    const state = this.limbs[id];
    const dynamic = intent.mode === 'DynamicMove' || intent.dynamic;
    if (dynamic && !isHand(id)) { this.say(HAND_POWER_HINT, 'warn'); return false; }
    if (this.session.expired || this.completed) return false;
    if (!this.meetsRouteAbility(id, dynamic ? 'dyno' : 'charged-static')) return false;
    if (this.paused || this.staticControl || this.staticDock) { this.say('请结束静态操作后再执行动态动作。', 'warn'); return false; }
    if (dynamic || chargedMode(intent.mode)) this.qualityFeedback.clearLock(id);
    else if (this.blocksPerfectMovement(id, 1)) return false;
    this.usePreparedPosture(id, 'motion');
    this.lastReachInput = intent;
    this.lastReachStart = this.geometryOnly ? reachFrame(this) : null;
    this.directContactTrace = null;
    this.actionFailure = this.chargedResolution = null;
    this.beginContactAudit(id, dynamic ? 'dyno' : 'charged', intent);
    this.reachLevels = null;
    this.wholeBodyDrive = null;
    if (this.dynamic && dynamic) {
      const aim = this.preview(intent);
      const started = this.canOperate && !this.motion && this.dynamic.start(intent);
      this.reachLevels = { allowed: 4, fixed: null, result: started ? null : this.lastContactConflict ? 'CONTACT_INVALID' : 'INPUT_DIRECTION', path: aim.path };
      if (started) {
        this.chargeBase = null;
        this.charging = null;
      } else {
        this.trackContact(id, 'failure', this.lastContactConflict ?? 'dyno-not-started');
        this.releasePreparedPosture('dyno-not-started');
      }
      return started;
    }
    if (chargedMode(intent.mode) && (this.bodyState === 'Airborne' || this.bodyState === 'Falling'
      || !this.supports().some(({ limb }) => limb !== id))) {
      this.say('静态蓄力需要其余肢体提供支撑。', 'warn');
      this.reportReach(id, intent.target?.point ?? state.point, 'SUPPORT_LIMIT');
      this.reachLevels = { allowed: 2, fixed: 'SUPPORT_LIMIT', result: 'SUPPORT_LIMIT' };
      this.trackContact(id, 'failure', 'SUPPORT_LIMIT');
      this.releasePreparedPosture('support-limited');
      return false;
    }
    this.avoidance = null;
    const plan = this.preview(intent, true);
    if (!plan.pose) {
      this.reachLevels ??= { allowed: 2, fixed: this.reachDebug?.failure ?? null, result: this.reachDebug?.failure ?? null };
      if (this.geometryOnly) this.lastReach = 'limited';
      else if (intent.adjust && state.contact && plan.reason.startsWith('微调目标')) this.spendEnergy(id, MOVE.adjustmentMissCost);
      this.say(plan.reason, 'warn');
      this.trackContact(id, 'failure', this.reachDebug?.failure ?? 'no-valid-target', plan.possibleContact ?? undefined);
      this.releasePreparedPosture('move-not-started');
      return false;
    }
    if (!this.geometryOnly && !intent.adjust && state.contact && this.supports().length <= 1) { this.say('静态换点需要保留其他支撑。可先移动自由肢体。', 'warn'); return false; }
    this.startMotion(plan.pose, [[intent, plan]], transition);
    if (chargedMode(intent.mode)) {
      if (plan.assist) this.contactAssist = plan.assist;
      this.say(plan.cooperation ? `${LIMB_LABELS[id]}协同发力。` : `${LIMB_LABELS[id]}静态蓄力移动。`);
      return true;
    }
    this.say(intent.adjust ? `${LIMB_LABELS[id]}微调中，支撑暂时降低。` : `${LIMB_LABELS[id]}${plan.tier === 'burst' ? (isHand(id) ? '爆发出手' : '蹬伸出脚') : '出手'}，${plan.possibleContact ? `可能接触 ${plan.possibleContact.hold.id}` : '目标在岩点外'}。`);
    return true;
  }

  executeTogether(intents: readonly PlayerIntent[]): boolean {
    if (this.geometryOnly) { this.say('当前测试使用单肢体输入缓冲。'); return false; }
    const [left, right] = intents;
    if (this.paused || intents.length !== 2 || left.limb === right.limb) { this.say('同步动作需要两个不同肢体，且模拟处于运行状态。', 'warn'); return false; }
    const leaving = new Set(intents.filter((intent) => !intent.adjust).map((intent) => intent.limb));
    if (!this.supports().some(({ limb }) => !leaving.has(limb))) { this.say('同步出手期间必须保留支撑。', 'warn'); return false; }
    const plans = [this.projectIntent(left, true, leaving), this.projectIntent(right, true, leaving)] as const;
    for (const [index, plan] of plans.entries()) {
      if (plan.reason) { this.say(`${LIMB_LABELS[intents[index].limb]}：${plan.reason}`, 'warn'); return false; }
    }
    const [a, b] = plans.map((plan) => plan.possibleContact);
    if (a && b && !this.canShare(left.limb, a, right.limb, b)) { this.say('两个肢体的落点相互冲突。请分开微调或使用不同岩点。', 'warn'); return false; }
    if (a && b && a.hold.id === b.hold.id && left.adjust && right.adjust) {
      const start = sub(plans[0].origin, plans[1].origin);
      const delta = sub(sub(a.point, b.point), start);
      const t = dot(delta, delta) > 1e-9 ? clamp01(-dot(start, delta) / dot(delta, delta)) : 0;
      if (length(add(start, scale(delta, t))) < MOVE.minSeparation) { this.say('同步微调路径相交，请分开执行。', 'warn'); return false; }
    }
    const anchors = this.anchors();
    const goals: Targets = {};
    let movement = v();
    for (const [index, { limb }] of intents.entries()) {
      delete anchors[limb];
      const plan = plans[index];
      goals[limb] = plan.target;
      movement = add(movement, sub(plan.target, plan.origin));
    }
    const pose = searchPose(this.pose, this.body, this.abilities, anchors, goals, scale(movement, 0.5), this.depthTarget());
    if (!pose) { this.say('当前支撑下两个目标无法同时到达。', 'warn'); return false; }
    this.startMotion(pose, [[left, plans[0]], [right, plans[1]]]);
    this.say(`${LIMB_LABELS[left.limb]}和${LIMB_LABELS[right.limb]}同步移动。`);
    return true;
  }

  private startMotion(pose: Pose, commands: readonly (readonly [PlayerIntent, Omit<Preview, 'pose'>])[], transition?: number): void {
    const prepared = commands.map(([intent, plan]) => this.beginTrajectory(intent, plan));
    const [intent, plan] = commands[0];
    if (plan.cooperation) this.wholeBodyDrive = { intent: { ...intent, mode: 'SupportedPowerMove' }, plan: plan.cooperation, start: reachFrame(this), samples: [] };
    const profile = this.geometryOnly ? actionProfile(intent.limb, plan.direction, intent.charge ?? intent.force) : undefined;
    const ready = this.chargeBase !== null;
    this.charging = null;
    this.chargeBase = null;
    if (profile) this.lastAction = { profile, peakSpeed: 0, launchVelocity: v(), landingVelocity: v(),
      force: intent.force, charge: intent.charge ?? intent.force, startCenter: this.rig.centerOfMass,
      limbVelocity: v(), contactVelocity: v(), impactSpeed: 0,
      trace: [{ center: this.rig.centerOfMass, endpoint: plan.origin }] };
    const duration = Math.max(...prepared.map((entry) => entry.duration));
    const context = { limb: intent.limb, action: 'charged-static' as const, holdType: plan.possibleContact?.hold.type };
    const execution = 1 + .22 * growthFraction(readAbility(this.profile, 'Coordination', context), 'Coordination');
    const speed = (profile ? clamp(this.actionSpeed, .5, 1.5) : 1) * execution;
    const reachTime = profile?.tier === 'burst'
      ? profile.drive === 'hand' ? Math.max(.26, duration * .8) : Math.max(duration, .31 + plan.distance * .20)
      : profile?.tier === 'wide' ? duration * .92 : duration;
    const charged = chargedMode(intent.mode) ? clamp01(intent.charge ?? intent.force) : undefined;
    const routedSpeed = (isHand(intent.limb) ? 1.45 : 1.26) * execution;
    const routedDuration = plan.via ? .16 + pathLength([plan.origin, ...plan.via, plan.target]) / routedSpeed : 0;
    const foot = plan.cooperation?.releaseFoot;
    const footPin = foot && this.limbs[foot].contact;
    const handPin = prepared[0].trajectory.before;
    const recovery: ChargedRecovery | undefined = charged === undefined || !this.numericSupport ? undefined
      : { frames: [{ pose: this.pose, rig: this.rig }], pins: { ...(handPin ? { [intent.limb]: handPin } : {}), ...(foot && footPin ? { [foot]: footPin } : {}) },
        index: -1, stalled: 0, velocity: this.centerVelocity, angular: this.angularVelocity, yaw: this.yawVelocity };
    this.motion = { start: this.pose, charge: charged, assist: plan.assist, end: pose, elapsed: 0, transition, stage: this.geometryOnly ? 'Preparing' : undefined, recovery,
      duration: charged === undefined ? Math.max(reachTime / speed, routedDuration)
        : Math.max(reachTime / (speed * (1 + .12 * charged)), .16 + (plan.via ? pathLength([plan.origin, ...plan.via, plan.target]) : plan.distance)
          / routedSpeed), profile, ready,
      avoidance: plan.via && this.avoidance?.path[0] === plan.origin ? this.avoidance : undefined, cooperation: plan.cooperation,
      unassisted: plan.unassisted,
      freeStart: profile?.tier === 'burst' ? Object.fromEntries(LIMBS.filter((id) => id !== intent.limb && !this.limbs[id].contact)
        .map((id) => [id, this.rig.limbs[id].end])) : undefined,
      trajectories: prepared.map(({ trajectory }) => trajectory) };
  }

  private finishDirectEnergy(control: StaticControl): void {
    if (!this.numericSupport) return;
    const bypass = Math.max(0, (control.detourTravel ?? 0) - (control.detourAdvance ?? 0));
    const price = staticCost(control.id, control.travel - bypass, undefined, !!control.before && !control.leftHold);
    if (!price) return;
    const extra = bypass > 0 ? this.avoidanceEnergy(control.id, price.points, control.travel, control.travel - bypass) : 0;
    if (extra && this.avoidance) this.avoidance.extra = extra;
    this.actionEnergy.limb(price.kind, control.id, price.points + extra,
      this.rulesAt(this.limbs[control.id].contact?.hold.id ?? control.before?.hold.id).staminaCostMultiplier);
  }

  private finishMotionEnergy(motion: Motion): void {
    if (!this.numericSupport || motion.energySettled) return;
    this.settleDriveEnergy(motion);
    motion.energySettled = true;
    for (const { id, from, contact, before, adjusting } of motion.trajectories) {
      const price = staticCost(id, distance(from, this.rig.limbs[id].end), motion.charge, adjusting);
      if (!price) continue;
      const direct = distance(from, this.rig.limbs[id].end);
      const extra = motion.avoidance ? this.avoidanceEnergy(id, price.points, motion.travel ?? direct, direct) : 0;
      if (motion.avoidance) motion.avoidance.extra = extra;
      this.actionEnergy.limb(price.kind, id, price.points + extra,
        this.rulesAt(this.limbs[id].contact?.hold.id ?? contact?.hold.id ?? before?.hold.id).staminaCostMultiplier);
    }
  }

  private avoidanceEnergy(id: Limb, base: number, travel: number, direct: number) {
    return detourEnergy(base, travel, direct, performanceRating(this.profile.body.Coordination, 'Coordination'),
      performanceRating(this.profile.body.Flexibility, 'Flexibility'), this.limbs[id].loadRatio);
  }

  private beginTrajectory(intent: PlayerIntent, plan: Omit<Preview, 'pose'>): { duration: number; trajectory: Trajectory } {
    const id = intent.limb;
    const state = this.limbs[id];
    const before = state.contact ?? undefined;
    const force = clamp01(intent.force);
    const hand = isHand(id);
    const context = { limb: id, action: 'charged-static' as const, holdType: plan.possibleContact?.hold.type };
    const coordination = mix(MOVE.costCoordination[0], MOVE.costCoordination[1],
      performanceRating(readAbility(this.profile, 'Coordination', context), 'Coordination') / 100);
    const impulsive = clamp01((force - MOVE.impulseStart) / (1 - MOVE.impulseStart));
    const power = performanceRating(readAbility(this.profile, 'Power', context), 'Power');
    const duration = intent.adjust ? MOVE.adjustmentDuration : mix(MOVE.maxDuration, MOVE.minDuration, force)
      * mix(MOVE.durationPower[0], MOVE.durationPower[1], power / 100);
    if (this.geometryOnly) return { duration, trajectory: { id, from: plan.origin, to: plan.target, contact: plan.possibleContact, before,
      adjusting: intent.adjust, impulse: 0, normal: plan.normal, lipClearance: plan.lipClearance, via: plan.via,
      goal: chargedMode(intent.mode) && (intent.target || plan.possibleContact) ? 'grip' : undefined } };
    this.spendEnergy(id, intent.adjust ? MOVE.adjustmentCost * (0.75 + force / 2) : (hand ? MOVE.handCost : MOVE.footCost) * (MOVE.costBase + force ** MOVE.costExponent) * coordination);
    state.resting = false;
    state.phase = intent.adjust ? 'Adjusting' : 'Moving';
    state.strain = 0;
    if (!intent.adjust) { state.contact = null; this.qualityFeedback.depart(id); }
    return { duration, trajectory: { id, from: plan.origin, to: plan.target, contact: plan.possibleContact, before, adjusting: intent.adjust, impulse: intent.adjust ? 0 : impulsive * MOVE.impulse * coordination } };
  }

  release(id: Limb): boolean {
    const state = this.limbs[id];
    if ((!this.geometryOnly && this.paused) || (this.geometryOnly && (this.actionBusy || this.staticControl || this.staticDock)) || this.phase !== 'Climbing' || state.phase === 'Moving' || state.phase === 'Adjusting') { this.say('当前无法释放该肢体。', 'warn'); return false; }
    if (!state.contact) { this.say(`${LIMB_LABELS[id]}已经处于自由状态。`); return false; }
    this.recordRelease(id, 'manual');
    this.detach(id);
    if (this.panels.length && !isHand(id) && LIMBS.some((limb) => this.limbs[limb].contact && isHand(limb))) {
      this.swing = { limb: id, pose: this.pose, elapsed: 0 };
    }
    this.say(`${LIMB_LABELS[id]}已释放，可将自由肢体伸出作配重。`);
    if (!this.geometryOnly && this.supports().length === 0) this.drop();
    if (this.geometryOnly) this.checkCurrentPose();
    if (this.numericSupport) this.reconcileSupport();
    else this.loads = this.computeLoads();
    return true;
  }

  toggleRest(id: Limb): void {
    const state = this.limbs[id];
    if (state.phase === 'Moving' || state.phase === 'Adjusting' || state.phase === 'Slipping') return;
    state.resting = !state.resting;
    this.say(`${LIMB_LABELS[id]}${state.resting ? '已标记观察休息，体力随实际负荷变化。' : '退出休息标记。'}`);
  }

  drop(): void {
    if (this.geometryOnly || this.phase !== 'Climbing') return;
    this.motion = null;
    for (const id of LIMBS) this.detach(id);
    this.phase = 'Falling';
    this.airTime = 0;
    this.events.emit({ type: 'fall', point: this.rig.centerOfMass });
    this.say('支撑失效，人物正在掉落。', 'warn');
    this.loads = this.computeLoads({});
  }

  step(dt: number): void {
    if (this.paused || this.phase === 'Ground' || this.completed || !Number.isFinite(dt) || dt <= 0) return;
    if (this.phase !== 'Falling' && !this.beginAttempt()) return;
    if (this.geometryOnly) dt = Math.min(dt, 1 / CLOCK.stepsPerSecond);
    this.time += dt;
    if (this.geometryOnly) { this.stepGeometry(dt); return; }
    if (this.phase === 'Falling') { this.stepFall(dt); return; }
    const prior = this.pose;
    if (this.motion) this.stepMotion(dt);
    else this.relaxDepth();
    this.velocity = scale(sub(this.pose.pelvis, prior.pelvis), 1 / dt);
    this.angularVelocity = (this.pose.lean - prior.lean) / dt;
    this.momentum = blend(this.momentum, scale(this.velocity, this.body.weightKg), 1 - Math.exp(-dt * 6));
    let detached = false;
    for (const id of LIMBS) {
      const state = this.limbs[id];
      if (state.phase === 'Free' && state.stamina < LOAD.freeTireBelow && this.loads.limbs[id].muscle > LOAD.freeRelaxAbove) {
        const chain = chainFor(this.body, this.abilities, this.pose, id);
        const relaxed = add(chain.anchor, v(0, isHand(id) ? -0.34 : -0.52, -0.045));
        state.point = blend(state.point, relaxed, clamp01(dt * LOAD.freeRelaxSpeed));
      }
      if (state.phase === 'Slipping') {
        state.slipTime += dt;
        state.point = add(state.point, v(0, -LOAD.slipMotion * dt, LOAD.slipMotion * dt));
        if (state.slipTime >= LOAD.slipDuration) {
          this.detach(id);
          this.say(`${LIMB_LABELS[id]}已脱落。`, 'warn');
        }
      }
    }
    this.refreshRig();
    this.loads = this.computeLoads();
    for (const id of LIMBS) {
      const state = this.limbs[id];
      const occupied = state.contact;
      const exhausted = isHand(id) && state.stamina <= 0;
      state.impulse *= Math.exp(-MOVE.impulseDamping * dt);
      this.spendEnergy(id, -staminaRate(id, this.loads.limbs[id].ratio, this.abilities.Endurance, this.abilities.Recovery) * dt);
      if (state.phase !== 'Attached' && state.phase !== 'Adjusting') continue;
      const risk = Math.max(0, this.loads.limbs[id].ratio - 1);
      state.strain = clamp(state.strain + (risk > 0 ? risk * LOAD.instabilityMax : -LOAD.limbRecovery) * dt, 0, LOAD.instabilityMax);
      if (state.strain >= LOAD.instabilityMax || (exhausted || isHand(id) && state.stamina <= 0) && risk > 0) {
        if (this.motion?.trajectories.some((path) => path.id === id)) {
          for (const trajectory of this.motion.trajectories) {
            const moving = this.limbs[trajectory.id];
            moving.phase = moving.contact ? 'Attached' : 'Free';
            moving.point = this.rig.limbs[trajectory.id].end;
          }
          this.motion = null;
        }
        this.detach(id);
        if (!isHand(id)) {
          state.phase = 'Slipping';
          state.strain = LOAD.instabilityMax;
        }
        this.events.emit({ type: isHand(id) ? 'hand-slip' : 'foot-slip', point: this.rig.limbs[id].end, limb: id, holdId: occupied?.hold.id });
        detached = true;
        this.say(`${LIMB_LABELS[id]}接触已解除。`, 'warn');
      }
    }
    if (!this.supports().length) { this.drop(); return; }
    if (detached) this.loads = this.computeLoads();
    const impossible = legalPose(this.pose, this.body, this.abilities, this.anchors()) ? 0 : 1;
    const balanceLoss = this.loads.normalizedForce * LOAD.forceToStability + this.loads.normalizedMoment * LOAD.momentToStability + impossible;
    const instability = Math.max(0, balanceLoss - (1 - LOAD.instabilityThreshold));
    this.unstable = clamp(this.unstable + (instability > 0 ? instability * LOAD.globalIncrease : -LOAD.globalRecovery) * dt, 0, LOAD.instabilityMax);
    if (this.unstable >= LOAD.instabilityMax) this.drop();
  }

  stepPose(): void {
    const paused = this.paused;
    this.paused = false;
    try { this.step(1 / CLOCK.stepsPerSecond); }
    finally { this.paused = paused; }
  }

  get posture() {
    const panel = this.panelAt(this.rig.centerOfMass);
    return postureMetrics(this.pose, this.rig, this.limbs, { id: panel?.segment.id ?? this.wall.regionId ?? 'wall', angleDeg: this.wallAngle }, this.centerVelocity, this.panels);
  }

  get actionTelemetry() {
    const dynamic = this.dynamic?.stats;
    if (dynamic && this.dynamic && !this.motion && !this.charging && !this.wholeBodyDrive) return {
      active: this.dynamic.busy, tier: dynamic.profile.tier, drive: dynamic.profile.drive, direction: dynamic.profile.direction,
      phase: this.dynamic.stage ?? (this.charging ? 'Charge' : null), centerVelocity: this.centerVelocity, pelvisVelocity: this.velocity,
      peakSpeed: dynamic.peakSpeed, launchVelocity: dynamic.launch, landingVelocity: dynamic.landingVelocity, force: dynamic.force, charge: dynamic.charge,
      centerChange: sub(this.rig.centerOfMass, dynamic.startCenter), limbVelocity: this.dynamic.limbVelocity[dynamic.limb],
      contactVelocity: dynamic.contactVelocity, impactSpeed: dynamic.impactSpeed, supporting: LIMBS.filter((id) => this.limbs[id].contact),
      supportingFeet: LIMBS.filter((id) => !isHand(id) && this.limbs[id].contact), trace: dynamic.trace,
    };
    const profile = this.motion?.profile ?? this.lastAction?.profile;
    const charging = this.charging;
    const charge = charging ? actionProfile(charging.limb, charging.direction, charging.amount) : undefined;
    return { active: !!this.motion, tier: (this.motion ? profile : charge ?? profile)?.tier, drive: (this.motion ? profile : charge ?? profile)?.drive,
      direction: (this.motion ? profile : charge ?? profile)?.direction ?? v(), phase: this.motion?.stage ?? (charging ? 'Charge' : null),
      centerVelocity: this.centerVelocity, pelvisVelocity: this.velocity, peakSpeed: this.lastAction?.peakSpeed ?? 0,
      launchVelocity: this.lastAction?.launchVelocity ?? v(), landingVelocity: this.lastAction?.landingVelocity ?? v(),
      force: this.lastAction?.force ?? 0, charge: this.lastAction?.charge ?? 0,
      centerChange: this.lastAction ? sub(this.rig.centerOfMass, this.lastAction.startCenter) : v(),
      limbVelocity: this.lastAction?.limbVelocity ?? v(), contactVelocity: this.lastAction?.contactVelocity ?? v(),
      impactSpeed: this.lastAction?.impactSpeed ?? 0,
      supporting: LIMBS.filter((id) => this.limbs[id].contact),
      supportingFeet: LIMBS.filter((id) => !isHand(id) && this.limbs[id].contact),
      trace: this.lastAction?.trace ?? [],
    };
  }

  setCharge(input: Charging | null): void {
    if (!this.geometryOnly) return;
    if (input) {
      this.usePreparedPosture(input.limb, 'charge');
    }
    this.charging = input;
  }

  get kinematics() {
    return { velocity: this.velocity, direction: unit(this.velocity, v()), angularVelocity: this.angularVelocity, momentum: this.momentum,
      contactImpact: this.dynamic?.impactForce ?? LIMBS.reduce((total, id) => total + this.limbs[id].impulse, 0),
      airTime: this.airTime, actionTime: this.dynamic?.actionTime ?? this.motion?.elapsed ?? 0 };
  }

  get bodyState(): BodyMotionState {
    return this.dynamic?.state ?? (this.phase === 'Falling' ? 'Falling' : this.phase === 'Ground' ? 'Failed' : 'Supported');
  }

  get playerAdjusting(): boolean { return !!(this.motion || this.charging || this.staticControl || this.staticDock || this.manualPosture); }
  get actionBusy(): boolean { return !!this.motion || !!this.dynamic?.busy; }
  get actionLimb(): Limb | null { return this.dynamic?.limb ?? this.motion?.trajectories[0]?.id ?? null; }
  get actionTarget(): Vec3 | undefined { return this.dynamic?.goal ?? this.motion?.trajectories[0]?.to; }
  get canOperate(): boolean { return !this.session.expired && !this.completed &&
    (this.phase === 'Climbing' || !!this.dynamic && this.bodyState === 'Falling'); }

  aimManualPosture(input: PostureInput | null): void {
    this.manualPosture = input && isFoot(input.subject) && this.geometryOnly && this.canOperate && !this.paused && !this.actionBusy
      && this.bodyState !== 'Airborne' && this.bodyState !== 'Falling'
      && !this.blocksPerfectMovement(input.subject, Math.hypot(input.wall.x, input.wall.y))
      && Number.isFinite(input.wall.x) && Number.isFinite(input.wall.y) ? input : null;
    const prep = this.legPreparation;
    if (!this.manualPosture && prep?.stage === 'ManualAdjusting') {
      if (prep.pole) Object.assign(prep, { stage: 'PreparedPose', stageAt: this.time });
      else this.legPreparation = null;
    }
  }

  private usePreparedPosture(id: Limb, kind: NonNullable<LegPreparation['kind']>): void {
    const prep = this.legPreparation;
    if (prep?.stage === 'PreparedPose') Object.assign(prep, { stage: 'Executing', stageAt: this.time, action: id, kind });
    else if (prep?.stage === 'Executing' && prep.action === id && kind === 'motion') prep.kind = kind;
  }

  cancelPostureAction(): void {
    if (this.legPreparation?.stage === 'Executing') this.releasePreparedPosture('input-cancelled');
  }

  private releasePreparedPosture(reason: string): void {
    const prep = this.legPreparation;
    if (!prep || prep.stage === 'Releasing' || prep.stage === 'AutoRecovery') return;
    Object.assign(prep, { stage: 'Releasing', stageAt: this.time, pole: undefined, free: false, reason });
    this.lastPostureRelease = reason;
    this.manualPosture = null;
  }

  private recoverManualPosture(dt: number): void {
    const prep = this.legPreparation;
    if (!prep) return;
    if (prep.stage === 'Releasing') prep.stage = 'AutoRecovery';
    if (prep.stage !== 'AutoRecovery') return;
    if (this.actionBusy || this.playerAdjusting) { prep.stageAt += dt; return; }
    if (this.time - prep.stageAt > LEG_POSTURE.recoverySeconds) { this.legPreparation = null; return; }
    if (this.dynamic?.moving) return;
    const pose = this.pose;
    const portion = 1 - Math.exp(-5 * dt);
    const requested = { ...pose, wallRotation: blend(pose.wallRotation ?? v(), prep.base.wallRotation ?? v(), portion),
      jointTurn: { ...pose.jointTurn, [prep.foot]: mix(pose.jointTurn?.[prep.foot] ?? 0, prep.base.jointTurn?.[prep.foot] ?? 0, portion) } };
    if (poseAngleDelta(pose, requested) < .0004) return;
    const result = solvePoseTick({ ...this.poseContext(), requested, candidateLimit: 4, manual: true });
    if (!result.feasible) return;
    const contact = this.limbs[prep.foot].contact;
    if (contact?.footPivot && !contact.auxiliary) {
      const foot = result.rig.limbs[prep.foot];
      const approach = sub(foot.end, foot.wrist);
      const pivot = this.pivotContact(prep.foot, placeContact(prep.foot, contact, this.body, approach), result.rig);
      if (!pivot || !contactEntryAllowed(pivot, approach)) return;
      this.limbs[prep.foot].contact = pivot;
      this.supportDirty = true;
    }
    this.acceptPose(result);
  }

  private combinedPreference(preference?: PosePreference): PosePreference | undefined {
    const foot = this.legPreparation?.foot;
    const hint = foot && this.posturePreferenceFor(foot);
    if (!foot) return preference;
    return { ...preference, followBend: [foot, 'leftHand', 'rightHand'], poles: { ...hint?.poles, ...preference?.poles }, poleWeights: { ...hint?.poleWeights, ...preference?.poleWeights } };
  }

  private poseContext(anchors = this.anchors(), goals: Targets = {}) {
    const free = limbMap((id) => this.limbs[id].point);
    return { current: this.pose, previous: this.rig, body: this.body, abilities: this.abilities, anchors, free, goals, mass: this.mass,
      volumes: this.volumes, bounds: this.wall.bounds, panels: this.panels, preference: this.combinedPreference() };
  }

  balanceLeg(controlled?: Limb | null, goal?: Vec3, swing = 0) {
    const id = controlled ?? (this.limbs.leftHand.contact ? 'leftHand' : 'rightHand');
    const panel = this.panelAt(this.pose.pelvis);
    const anchors = this.anchors();
    const lever = flagLever(this.rig.centerOfMass, anchors, id);
    return freeLegStyles({ pose: this.pose, rig: this.rig, id, goal: goal ?? this.rig.limbs[id].end, anchored: anchors, panel,
      flexibility: this.abilities.Flexibility, coordination: this.profile.body.Coordination, balance: this.profile.body.Balance, swing })
      .find(({ style, limb, point }) => style !== 'wall' && !this.protectsFreeLeg(limb) && (this.footRegrab[limb]?.until ?? 0) <= this.time
        && (style === 'hang' || lever !== null && (flagLever(add(this.rig.centerOfMass, scale(sub(point, this.rig.limbs[limb].end), .11)), anchors, id) ?? Infinity) < lever)
        && !tracePanels(this.panels, this.rig.limbs[limb].end, point) && !traceHoldPath(this.volumes, this.rig.limbs[limb].end, point));
  }

  setMass(profile: MassProfile): boolean {
    if (!validMass(profile)) { this.say('质量分布无效，保留原有参数。', 'warn'); return false; }
    this.mass = { ...profile };
    this.rig = { ...this.rig, ...bodyMass(this.rig.bones, this.mass) };
    this.loads = this.computeLoads();
    return true;
  }

  checkCurrentPose() { return checkPose(this.poseContext(), this.pose, this.rig); }

  private acceptPose(result: { pose: Pose; rig: Skeleton }): void {
    this.pose = result.pose;
    this.rig = result.rig;
    for (const id of LIMBS) this.limbs[id].point = this.limbs[id].contact?.point ?? result.rig.limbs[id].end;
  }

  debugReach(id: Limb, target: Vec3, goal: 'free' | 'grip'): boolean {
    if (!this.geometryOnly || this.actionBusy || this.staticControl || this.staticDock || !finitePoint(target) || !Number.isFinite(length(target)) || target.z < (this.wall.bounds.minZ ?? 0)) {
      this.say('等待当前动作结束，并输入有效的墙外目标。', 'warn');
      return false;
    }
    const origin = this.rig.limbs[id].end;
    const direction = unit(sub(target, origin), v());
    const possibleContact = goal === 'grip' ? this.findContact(id, target, false, undefined, .27, undefined, true) ?? this.smear(id, target) : null;
    if (this.contactAuditEnabled) {
      this.directContactTrace = null;
      this.lastReachInput = { limb: id, direction, adjust: false, force: .45,
        target: possibleContact ? { holdId: possibleContact.hold.id, point: target } : undefined };
      this.lastReachStart = reachFrame(this);
      this.beginContactAudit(id, `debug-${goal}`, this.lastReachInput);
    }
    this.lastContactConflict = null;
    if (!possibleContact && goal === 'grip' && this.reportContactBlock(id, target, .27)) {
      this.reportReach(id, target, 'CONTACT_INVALID');
      this.lastReach = 'miss';
      this.trackContact(id, 'failure', this.lastContactConflict ?? 'CONTACT_INVALID');
      return false;
    }
    const chain = chainFor(this.body, this.abilities, this.pose, id);
    const plan = this.planReach(id, {
      origin, target: possibleContact?.point ?? target, direction, distance: distance(origin, target),
      possibleContact, fromRoot: chain.anchor, projectedRange: 0, reason: '',
    }, 0.45, true);
    if (!plan.pose) {
      this.lastReach = goal === 'grip' && !possibleContact ? 'miss' : 'limited';
      this.say(this.lastReach === 'miss' ? '抓取失败，保留原有接触。' : plan.reason, 'warn');
      this.trackContact(id, 'failure', this.reachDebug?.failure ?? 'no-valid-target', possibleContact ?? undefined);
      return false;
    }
    this.startMotion(plan.pose, [[{ limb: id, direction, force: 0.45, adjust: false }, plan]]);
    this.motion!.trajectories[0].goal = goal;
    return true;
  }

  private reportReach(limb: Limb, goal: Vec3, failure: ReachFailure | null, rig = this.rig,
    detail: { result?: PoseResult; obstacle?: PathObstacle; impact?: boolean; phase?: ActionFailure['phase'] } = {}): void {
    const { root, maxReach } = rig.limbs[limb];
    this.reachDebug = { limb, root, goal, failure, distance: distance(root, goal), maximum: maxReach };
    if (!failure) { this.actionFailure = null; return; }
    const { result, obstacle, impact } = detail;
    const kind = impact ? 'ContactOverload' : classifyReach(failure, obstacle ? undefined : result?.collision,
      !!obstacle || result?.reason === 'motion-boundary', result?.endpointFeasible);
    this.actionFailure = { kind, limb, time: this.time, phase: detail.phase ?? (failure === 'BLOCKED' ? 'path' : 'target'),
      evidence: kind === 'BodyCollision' || kind === 'PathBlocked' || impact ? 'physical'
        : result?.exhausted || kind === 'SolverNotConverged' ? 'bounded-search' : 'current-pose',
      target: goal, hit: result?.collision, obstacle: obstacle?.holdId ?? result?.obstacleId, blockedPoint: obstacle?.point,
      distance: distance(root, goal), maximum: maxReach, endpointFeasible: result?.endpointFeasible, candidates: result?.candidates, upstream: failure };
  }

  private reachFailure(id: Limb, goal: Vec3, result: PoseResult): ReachFailure {
    if (result.obstacleId || result.reason === 'wall-clearance' || result.reason === 'hold-obstacle') return 'BLOCKED';
    if (result.reason === 'fixed-contact') return 'SUPPORT_LIMIT';
    if (result.reason === 'motion-boundary') return 'POSE_LIMIT';
    if (result.reason === 'invalid-input') return 'CONTACT_INVALID';
    if (result.goalLimit) return result.goalLimit;
    const { root, maxReach } = result.rig.limbs[id];
    return distance(root, goal) > maxReach + POSE_STAGE.contactTolerance ? 'REACH_LIMIT' : 'JOINT_LIMIT';
  }

  private planReach(id: Limb, plan: Omit<Preview, 'pose'>, force: number, record: boolean, adjusting = false,
    anchors = this.anchors(id), preference?: PosePreference): Preview {
    const fromHold = this.limbs[id].contact?.hold;
    const toHold = plan.possibleContact?.hold;
    if (!adjusting && (fromHold?.sculpted || toHold?.sculpted)) {
      const rise = (hold: Readonly<Hold> | undefined) => hold?.sculpted ? hold.position.z - (hold.baseDepth ?? 0) : 0;
      plan = { ...plan, normal: plan.normal ?? this.inputPanel(id)?.normal,
        lipClearance: clamp(Math.max(rise(fromHold), rise(toHold)) * .83, .09, .16) };
    }
    const at = plan.possibleContact && this.contactDecision(id, plan.possibleContact, !adjusting);
    if (at?.kind === 'swap') delete anchors[at.replaced];
    const context = this.poseContext(anchors, { [id]: plan.target });
    const request = { ...context, direction: plan.direction, force, wallAngle: this.wallAngle, preference: this.combinedPreference(preference),
      depth: this.depthTarget() };
    let obstacle = reachPathObstacle(this.volumes, plan.origin, plan.target, adjusting, plan.normal, this.panels, plan.lipClearance);
    const surface = plan.possibleContact;
    if (obstacle && !adjusting && surface?.volumeSurface && surface.normal) {
      const depth = surface.hold.position.z - (surface.hold.baseDepth ?? 0);
      const outward = surface.wallNormal ?? v(0,0,1);
      const startNormal = this.limbs[id].contact?.normal ?? this.inputPanel(id)?.normal ?? outward;
      for (const gap of [.052, .082, .12]) {
        const arrival = add(surface.point, scale(surface.normal, gap));
        const outside = add(arrival, scale(outward, depth + gap));
        const departure = add(plan.origin, scale(startNormal, gap));
        const via = [departure, outside, arrival];
        if (reachPathObstacle(this.volumes, plan.origin, plan.target, false, undefined, this.panels, 0, via)) continue;
        plan = { ...plan, via };
        obstacle = null;
        break;
      }
    }
    if (obstacle && this.panels.length && !adjusting && this.volumes.some(({ id }) => id === obstacle!.holdId)) {
      const panel = this.inputPanel(id);
      const ways = this.detourCandidates(id, plan.origin, plan.target, obstacle, panel);
      const report: AvoidanceReport = { original: [plan.origin, plan.target], candidates: ways.map((via) => [plan.origin, ...via, plan.target]),
        path: [], obstacle: obstacle.holdId, reason: '没有通过碰撞、关节和发力检查的绕行路径', extra: 0 };
      for (const via of ways) {
        const failure = this.detourFailure(id, [plan.origin, ...via, plan.target], anchors, force, obstacle.holdId);
        if (failure) { report.reason = reachMessages[failure]; continue; }
        report.path = [plan.origin, ...via, plan.target];
        report.reason = '';
        plan = { ...plan, via };
        obstacle = null;
        break;
      }
      if (record) this.avoidance = report;
    }
    if (obstacle) {
      if (record) {
        const endpoint = solvePose({ ...request, endpointOnly: true });
        this.reportReach(id, plan.target, 'BLOCKED', endpoint.rig, { result: { ...endpoint, endpointFeasible: endpoint.feasible }, obstacle });
        this.poseReport = { ...endpoint, pose: this.pose, feasible: false, reason: 'hold-obstacle', obstacleId: obstacle.holdId };
      }
      return { ...plan, obstacle, pose: null, reason: `路径受 ${obstacle.holdId} 阻挡。` };
    }
    let result = solvePose(request);
    let target = plan.target;
    if (!result.feasible && !plan.possibleContact && result.reason !== 'invalid-input') {
      const desired = sub(plan.target, plan.origin);
      for (const fraction of [0.75, 0.5, 0.25, 0.125]) {
        const partial = add(plan.origin, scale(desired, fraction));
        if (distance(partial, plan.origin) < POSE_STAGE.contactTolerance
          || reachPathObstacle(this.volumes, plan.origin, partial, adjusting, plan.normal, this.panels, plan.lipClearance)) continue;
        target = partial;
        result = solvePose({ ...request, goals: { [id]: target } });
        if (result.feasible) break;
      }
    }
    const failure = !result.feasible ? this.reachFailure(id, target, result)
      : !this.canDrive(id, result.rig, force) ? 'STRENGTH_LIMIT' : null;
    if (record) {
      this.poseReport = result;
      this.reportReach(id, target, failure, result.rig, { result });
    }
    const blockedBy = this.volumes.find((volume) => volume.id === result.obstacleId);
    return { ...plan, target, distance: distance(plan.origin, target), pose: failure ? null : result.pose,
      obstacle: blockedBy ? { holdId: blockedBy.id, point: blockedBy.hold.position, ratio: 1 } : undefined,
      reason: result.obstacleId ? `肢体受 ${result.obstacleId} 阻挡。` : failure ? reachMessages[failure] : '' };
  }

  private detourCandidates(id: Limb, from: Vec3, to: Vec3, obstacle: PathObstacle, panel?: SegmentFrame) {
    const width = isHand(id) ? this.body.handWidthCm : this.body.footWidthCm;
    return avoidancePaths(from, to, obstacle, this.volumes, this.panels, panel, Math.max(AVOIDANCE.clearance, width * .0045),
      performanceRating(this.abilities.Flexibility, 'Flexibility'));
  }

  private bypassPreference(id: Limb, goal: Vec3, obstacle: string): PosePreference {
    const panel = this.inputPanel(id);
    const normal = panel?.normal ?? v(0, 0, 1);
    const center = this.volumes.find(({ id }) => id === obstacle)?.point ?? goal;
    const side = Math.sign(goal.x - center.x || (id.startsWith('left') ? -1 : 1));
    const pole = unit(add(normal, scale(unit(sub(goal, center), panel?.right ?? v(1)), .8)));
    return { poles: { [id]: pole }, hipTurn: (this.pose.turn ?? 0) + rad(5) * side,
      shoulderTurn: (this.pose.torsoTurn ?? 0) + rad(4) * side };
  }

  private detourFailure(id: Limb, points: readonly Vec3[], anchors: Targets, charge: number, obstacle?: string): ReachFailure | null {
    let pose = this.pose, rig = this.rig;
    const fixed = this.poseContext(anchors);
    const contacts = this.supports().filter(({ limb }) => !!anchors[limb]);
    const loading = { body: this.body, profile: this.profile, contacts, fatigue: this.fatigue };
    const baseline = this.numericSupport && contacts.length ? evaluateSupport({ ...loading, rig }) : null;
    for (const [i, end] of points.slice(1).entries()) {
      const start = points[i];
      const steps = Math.ceil(distance(start, end) / AVOIDANCE.sampleLength);
      for (let j = 1; j <= steps; j++) {
        const point = blend(start, end, j / steps);
        const desired = add(pose.pelvis, scale(sub(point, rig.limbs[id].end), .33));
        const step = { ...fixed, current: pose, previous: rig, goals: { [id]: point }, requested: { ...pose, pelvis: desired }, candidateLimit: 12 };
        let result = solvePoseTick(step);
        if (!result.feasible && obstacle) result = solvePoseTick({ ...step, preference: this.combinedPreference(this.bypassPreference(id, point, obstacle)) });
        if (!result.feasible) return this.reachFailure(id, point, result);
        if (!this.canDrive(id, result.rig, charge)) return 'STRENGTH_LIMIT';
        pose = result.pose;
        rig = result.rig;
      }
      if (baseline && i < points.length - 2) {
        const support = evaluateSupport({ ...loading, rig });
        if (support.core.ratio > Math.max(1.28, baseline.core.ratio + .32)
          || support.normalizedForce > Math.max(.30, baseline.normalizedForce + .12)
          || support.normalizedMoment > Math.max(.36, baseline.normalizedMoment + .12)) return 'SUPPORT_LIMIT';
      }
    }
    return null;
  }

  private moveBody(request: Pose): boolean {
    this.chargeBase = null;
    this.charging = null;
    const started = performance.now();
    const start = this.pose;
    const context = this.poseContext();
    const limit = limitPose(start, request, this.body, this.abilities, context.anchors, this.wall.bounds, this.panels);
    const span = Math.max(1, Math.ceil(distance(start.pelvis, limit.pose.pelvis) / POSE.pathSpaceStep),
      Math.ceil(Math.max(Math.abs(start.lean - limit.pose.lean), Math.abs(start.pitch - limit.pose.pitch),
        Math.abs((start.turn ?? 0) - (limit.pose.turn ?? 0))) / rad(3)));
    let accepted = start;
    let check = checkPose(context, start);
    let collision: BodyCollision | undefined;
    let reason = limit.limited ? checkPose(context, request).reason ?? 'motion-boundary' : null;
    for (let i = 1; i <= span; i++) {
      const next = blendPose(start, limit.pose, i / span);
      const result = checkPose({ ...context, previous: check.rig,
        free: limbMap((id) => check.rig.limbs[id].end) }, next);
      if (!result.feasible || LIMBS.some((id) => distance(result.rig.limbs[id].joint, check.rig.limbs[id].joint) > POSE_STAGE.maxJointStep)) {
        reason = result.reason ?? 'motion-boundary';
        collision = result.collision;
        break;
      }
      accepted = next;
      check = result;
    }
    this.acceptPose({ pose: accepted, rig: check.rig });
    this.poseReport = { ...check, collision, feasible: reason === null, reason, pose: accepted, displacement: distance(start.pelvis, accepted.pelvis),
      candidates: span + 1, milliseconds: performance.now() - started };
    this.say(reason ? poseFailureText[reason] + '，已停在最后可行姿态。' : '已调整身体，固定接触保持原位。', reason ? 'warn' : 'ok');
    return !reason;
  }

  private stepManualPosture(input: PostureInput, dt: number): void {
    const selected = input.subject;
    const panel = this.inputPanel(selected);
    const fatigue = this.fatigue[selected];
    const abilityContext = { limb: selected, action: 'joint' as const };
    const coordination = performanceRating(readAbility(this.profile, 'Coordination', abilityContext), 'Coordination') / 100;
    const balance = performanceRating(readAbility(this.profile, 'Balance', abilityContext), 'Balance') / 100;
    const control = (.70 + .33 * coordination + .12 * balance) * (.64 + .36 * fatigue);
    const source = this.pose;
    const anchors = this.anchors();
    const ends = limbMap((id) => this.rig.limbs[id].end);
    const before = this.rig.centerOfMass;
    const previousSupport = this.support;
    const report: ManualPostureReport = { input, panel: panel?.segment.id, requested: source, accepted: source, outcome: 'busy',
      before, after: before, trials: 0, milliseconds: 0, rejected: [], coreBefore: previousSupport?.core.ratio, loadBefore: previousSupport ? limbMap((id) => previousSupport.limbs[id].ratio) : undefined };
    this.manualPostureReport = report;
    if (this.dynamic?.moving && this.bodyState !== 'RelaxedHang' && anchors[selected]) { report.reason = 'loaded-foot-in-swing'; return; }

    const flexibility = this.abilities.jointFlexibility?.[selected] ?? this.abilities.Flexibility;
    const chain = chainFor(this.body, this.abilities, source, selected);
    const leg = this.rig.limbs[selected];
    const currentPole = limbPole(leg);
    const previous = this.legPreparation;
    const prep = previous?.foot === selected && (previous.stage === 'PreparedPose' || previous.stage === 'ManualAdjusting') ? previous
      : { foot: selected, stage: 'ManualAdjusting' as const, stageAt: this.time, base: source,
        forward: !!chain.kneeForward && dot(currentPole, chain.kneeForward) > .35 };
    this.legPreparation = prep;
    prep.stage = 'ManualAdjusting';
    const target = postureTarget(source, input, panel, {
      chain: leg, neutral: prep.forward ? chain.kneeForward ?? chain.bend : chain.bend, retained: prep.pole, anchored: !!anchors[selected],
      supported: LIMBS.some((id) => id !== selected && anchors[id]),
    }, flexibility, control, dt);
    const contact = this.limbs[selected].contact;
    const joints = report.joints = { requested: target.delta, bend: target.bend, sector: target.limit, hip: leg.baseAngle,
      hipLimit: chain.baseLimit, hinge: leg.flex, hingeMin: chain.minFlex, hingeMax: chain.maxFlex, axial: 0,
      ankle: leg.terminalAngle, planted: contact?.point, shoe: contact?.placement?.footprint.angle, pelvisDelta: target.pelvisDelta };
    report.requested = target.pose;
    report.requestedPole = target.pole;
    report.actualPole = currentPole;
    report.outcome = 'limited';
    if (target.limited) { report.reason = 'knee-bend-sector'; return; }
    const goals: Targets = {};
    for (const id of LIMBS) if (!anchors[id]) goals[id] = ends[id];
    const normal = panel?.normal ?? v(0, 0, 1);
    const ankle = clamp(leg.terminalAngle + (input.wall.y - Math.abs(input.wall.x) * .40) * rad(3), rad(-16), rad(16));
    const paths = [
      { layer: 'hip-knee-shoe', pose: target.pose, fraction: 1, candidates: 4 },
      { layer: 'local-hip-knee', pose: target.local, fraction: .7, candidates: 3 },
      { layer: 'ankle-and-pelvis', pose: target.pose, fraction: .72, ankle, candidates: 4 },
      { layer: 'wall-clearance', pose: { ...target.pose, pelvis: add(target.pose.pelvis, scale(normal, .016)) }, fraction: .6, ankle, candidates: 6 },
      { layer: 'reduced-step', pose: target.pose, fraction: .31, candidates: 5 },
      { layer: 'local-reduced-step', pose: target.local, fraction: .27, candidates: 4 },
    ];
    const context = this.poseContext(anchors, goals);
    for (const path of paths) {
      const rate = unit(blend(currentPole, target.pole, path.fraction), currentPole);
      const { trials } = report;
      if (trials >= LEG_POSTURE.candidates) break;
      const result = solvePoseTick({ ...context, requested: blendPose(source, path.pose, path.fraction),
        preference: { poles: { [selected]: rate }, poleWeights: { [selected]: 1 },
          terminalHints: path.ankle === undefined ? undefined : { [selected]: path.ankle } },
        candidateLimit: Math.min(path.candidates, LEG_POSTURE.candidates - trials), manual: true,
        onReject: (reason, hit, boundary) => report.rejected.push({ layer: path.layer, reason, candidates: 1, part: hit?.part, obstacle: hit?.obstacle, boundary }) });
      report.trials += result.candidates;
      report.milliseconds += result.milliseconds;
      const reject = (reason: string) => {
        report.rejected.push({ layer: path.layer, reason, candidates: result.candidates,
          part: result.collision?.part, obstacle: result.obstacleId });
        if (!report.result || result.collision) report.result = result;
      };
      if (!result.feasible) {
        if (!report.result || result.collision) report.result = result;
        continue;
      }
      const next = result.rig.limbs[selected];
      const pole = limbPole(next);
      if (dot(rate, pole) < .984) { reject('knee-intent-not-followed'); continue; }
      if (poseAngleDelta(result.pose, source) <= .001 && distance(next.joint, leg.joint) <= .0005) { reject('no-continuous-progress'); continue; }
      if (contact && !contact.auxiliary && dot(unit(sub(leg.end, leg.wrist)), unit(sub(next.end, next.wrist))) < .99997) {
        const placed = placeContact(selected, { ...contact, style: 'sideEdge', footPivot: true }, this.body, sub(next.end, next.wrist));
        const pivot = this.pivotContact(selected, placed, result.rig);
        if (!pivot || !contactEntryAllowed(pivot, sub(next.end, next.wrist))) { reject('shoe-or-occupancy'); continue; }
        this.limbs[selected].contact = pivot;
      }
      prep.pole = pole;
      prep.free = !contact;
      this.acceptPose(result);
      this.supportDirty = true;
      this.poseReport = result;
      Object.assign(joints, { hip: next.baseAngle, hinge: next.flex, ankle: next.terminalAngle,
        shoe: this.limbs[selected].contact?.placement?.footprint.angle });
      Object.assign(report, { accepted: this.pose, after: this.rig.centerOfMass, actualPole: pole, result, outcome: 'applied' });
      break;
    }
    if (report.outcome === 'limited') report.reason = report.result?.feasible === false ? report.result.reason ?? 'SolverNotConverged' : 'SolverNotConverged';
  }

  private stepGeometry(dt: number): void {
    const priorMotionState = this.bodyState;
    const prior = this.pose;
    this.recoverManualPosture(dt);
    const motion = this.motion;
    if (motion && this.actionWatch?.motion !== motion) this.actionWatch = { motion, at: this.time };
    if (motion && this.actionWatch && this.time - this.actionWatch.at > 4.5) {
      this.recordControlFault('charged', 'motion-time-budget', motion.trajectories[0]?.id);
      if (motion.recovery) this.endChargedReturn(motion, false);
      else {
        this.finishMotionEnergy(motion);
        this.motion = null;
        for (const { id } of motion.trajectories) this.limbs[id].phase = this.limbs[id].contact ? 'Attached' : 'Free';
      }
      this.releasePreparedPosture('motion-time-budget');
    }
    if (!this.motion) this.actionWatch = null;
    const limb = motion?.trajectories[0].id;
    const beforeEnd = limb && this.rig.limbs[limb].end;
    if (this.actionBusy || this.staticControl || this.staticDock || this.charging) this.swing = null;
    const activeMotion = this.motion;
    const posture = !activeMotion && !this.staticControl && !this.staticDock && !this.charging ? this.manualPosture : null;
    const dynamic = activeMotion ? null : this.dynamic;
    if (dynamic?.busy) dynamic.step(dt);
    else {
      if (activeMotion) this.stepGeometryMotion(activeMotion, dt);
      else if (this.staticControl) this.stepStatic(dt);
      else if (this.staticDock) this.stepDock();
      else if (posture) {
        if (this.swing && !dynamic?.moving) this.stepSwing(dt);
        this.stepManualPosture(posture, dt);
        if (this.swing) this.swing.pose = { ...this.pose, pelvis: this.swing.pose.pelvis, pitch: this.swing.pose.pitch };
      }
      else if (this.swing && !dynamic?.moving) this.stepSwing(dt);
      else if (!dynamic?.moving) this.stepCharge(dt);
      if (dynamic?.moving) dynamic.step(dt, this.staticLimb ?? posture?.subject);
      else dynamic?.decayTransient(dt);
    }
    this.advanceSwapExits();
    if (motion?.avoidance && limb && beforeEnd) motion.travel = (motion.travel ?? 0) + distance(beforeEnd, this.rig.limbs[limb].end);
    if (motion && (motion.stage === 'Contact' || this.motion !== motion || this.phase !== 'Climbing')) this.finishMotionEnergy(motion);
    this.velocity = dynamic?.moving ? dynamic.velocity : scale(sub(this.pose.pelvis, prior.pelvis), 1 / dt);
    const manualAngular = sub(this.pose.wallRotation ?? v(), prior.wallRotation ?? v());
    const panel = this.pose.wallRotation ? this.panelAt(this.pose.pelvis) : undefined;
    this.angularVelocity = dynamic?.moving ? dynamic.angularVelocity : (this.pose.lean - prior.lean + dot(manualAngular, panel?.normal ?? v(0, 0, 1))) / dt;
    if (dynamic) { this.airTime = dynamic.airTime; this.momentum = scale(this.velocity, this.body.weightKg); }
    this.centerVelocity = scale(sub(this.rig.centerOfMass, this.sampledCenter), 1 / dt);
    this.sampledCenter = this.rig.centerOfMass;
    this.yawVelocity = dynamic?.moving ? dynamic.swingYaw
      : (((this.pose.turn ?? 0) - (prior.turn ?? 0)) + ((this.pose.torsoTurn ?? 0) - (prior.torsoTurn ?? 0)) + dot(manualAngular, panel?.up ?? v(0, 1))) / dt;
    const returnPath = motion?.recovery;
    if (motion && returnPath && returnPath.index === -1 && this.motion === motion && motion.stage !== 'Settling' && motion.stage !== 'Contact'
      && returnPath.frames.at(-1)?.rig !== this.rig && returnPath.frames.length < CHARGED_RETURN.frames) {
      returnPath.frames.push({ pose: this.pose, rig: this.rig });
      returnPath.velocity = this.centerVelocity;
      returnPath.angular = this.angularVelocity;
      returnPath.yaw = this.yawVelocity;
    }
    this.stepSupport(dt, !!motion?.pushed && ['Driving', 'Detaching', 'Moving', 'Following', 'Contact'].includes(motion.stage ?? ''));
    if (this.legPreparation?.stage === 'Executing' && motion && this.motion !== motion) {
      this.releasePreparedPosture(this.actionFailure ? 'move-failed' : 'move-ended');
    }
    if (this.bodyState !== priorMotionState && ['Airborne', 'Swinging', 'Falling', 'Landed', 'Failed'].includes(this.bodyState)) {
      this.releasePreparedPosture(this.bodyState);
    }
    this.dynamic?.settleDiagnostic();
    if (posture && this.manualPostureReport && this.support) {
      const report = this.manualPostureReport;
      report.after = this.rig.centerOfMass;
      report.coreAfter = this.support.core.ratio;
      const support = this.support;
      report.loadAfter = limbMap((id) => support.limbs[id].ratio);
      if (support.bodyTension.ratio > 1) report.postureLimit = 'tension';
      else if (LIMBS.some((id) => support.limbs[id].muscleRatio > 1)) report.postureLimit = 'strength';
    }
    if (this.chargedResolution && this.bodyState === 'Falling' && !this.supports().length
      && ['Returning', 'Supported', 'Hanging', 'Swinging', 'Unstable'].includes(this.chargedResolution.state)) {
      this.chargedResolution.state = 'Falling';
    }
    if (this.phase === 'Ground') this.endAttempt();
    this.checkFinish(dt);
    if (motion && limb && beforeEnd && this.lastAction) {
      const endpoint = this.rig.limbs[limb].end;
      this.lastAction.limbVelocity = scale(sub(endpoint, beforeEnd), 1 / dt);
      if (motion.charge !== undefined && (motion.stage === 'Moving' || motion.stage === 'Following')) {
        motion.speed = mix(motion.speed ?? length(this.lastAction.limbVelocity), length(this.lastAction.limbVelocity), .48);
      }
      const speed = length(this.centerVelocity);
      this.lastAction.peakSpeed = Math.max(this.lastAction.peakSpeed, speed);
      if (motion.stage === 'Moving' && speed > length(this.lastAction.launchVelocity)) this.lastAction.launchVelocity = this.centerVelocity;
      if (motion.stage === 'Contact') {
        this.lastAction.landingVelocity = this.centerVelocity;
        this.lastAction.contactVelocity = this.lastAction.limbVelocity;
        const normal = this.limbs[limb].contact?.normal;
        this.lastAction.impactSpeed = normal ? Math.max(0, -dot(this.lastAction.contactVelocity, normal)) : 0;
      }
      if (this.lastAction.trace.length < 90) this.lastAction.trace.push({ center: this.rig.centerOfMass,
        endpoint: this.rig.limbs[motion.trajectories[0].id].end });
    }
  }

  get actionState(): ClimbInputState {
    if (this.dynamic?.busy) return 'DynamicExecuting';
    if (this.motion?.stage === 'Returning') return 'Recovering';
    if (this.motion?.charge !== undefined && this.motion.stage !== 'Contact' && this.motion.stage !== 'Settling') return 'ChargedStaticExecuting';
    if (this.motion) return this.motion.stage === 'Contact' ? 'Contacting'
      : this.motion.stage === 'Settling' ? 'Recovering' : 'DynamicExecuting';
    if (this.staticDock) return 'Contacting';
    if (this.staticControl?.moved) {
      const phase = this.limbs[this.staticControl.id].phase;
      if (phase === 'Attached' && this.staticControl.auto && this.time - this.staticControl.auto.at < SNAP.autoDwell) return 'Contacting';
      return phase === 'Adjusting' ? 'StaticAdjusting' : 'StaticMoving';
    }
    if (this.charging) return !this.charging.mode ? 'DynamicCharging'
      : this.charging.mode === 'DynamicMove' && this.charging.amount >= 1 ? 'DynamicReady' : 'StaticCharging';
    return this.staticControl ? 'Idle' : this.staticOutcome;
  }

  get moveMode(): AssistMode | 'DynamicMove' {
    return this.dynamic?.busy ? 'DynamicMove' : this.motion?.charge !== undefined ? 'ChargedStaticMove' : 'DirectMove';
  }

  beginDirect(id: Limb): boolean {
    if (this.staticDock) this.cancelDirectDock();
    if (!this.beginStatic(id)) return false;
    this.usePreparedPosture(id, 'direct');
    this.actionFailure = null;
    this.contactAssist = null;
    this.directContactTrace = null;
    this.lastReachInput = null;
    this.lastReachStart = this.contactAuditEnabled ? reachFrame(this) : null;
    this.staticControl!.assist = { speed: 0, next: 0, heading: v() };
    this.beginContactAudit(id, 'direct');
    return true;
  }

  private beginContactAudit(id: Limb, kind: string, intent?: PlayerIntent): void {
    if (!this.contactAuditEnabled) return;
    this.contactAction++;
    this.contactAuditKeys.clear();
    this.contactAuditInput = [];
    this.contactAuditLimb = id;
    this.actionStartFrame = structuredClone(this.controlFrame());
    this.trackContact(id, 'input', kind, undefined, undefined, intent);
  }

  private controlFrame(): ControlFrame {
    return { time: this.time, body: this.body, profile: this.profile, pose: this.pose, rig: this.rig,
      limbs: limbMap((id) => {
        const { contact, stamina, accumulatedFatigue, instability } = this.limbs[id];
        return { contact, stamina, accumulatedFatigue, instability };
      }), velocity: this.velocity, angular: this.angularVelocity, yaw: this.yawVelocity,
      unstable: this.unstable, preparation: this.legPreparation };
  }

  exportControlSnapshot() {
    return { version: 1, route: this.wall, current: this.controlFrame(), start: this.actionStartFrame,
      owner: this.controlReading, motion: this.bodyState, intent: this.lastReachInput, input: this.contactAuditInput,
      inputLimb: this.contactAuditLimb, candidate: this.poseReport, manual: this.manualPostureReport,
      recent: this.contactAudit, load: this.support, feedback: limbMap((id) => ({ ...this.contactTechnique(id), lock: this.perfectLock(id) })) };
  }

  restoreControlFrame(frame: ControlFrame): boolean {
    const { body, profile, pose, rig, limbs } = frame;
    if (!this.geometryOnly || !validBody(body) || !validAbilityProfile(profile) || !finitePoint(frame.velocity)
      || ![frame.time, frame.angular, frame.yaw, frame.unstable].every(Number.isFinite)) return false;
    const abilities = rigAbilities(profile, DEFAULT_ABILITIES);
    const points = limbMap((id) => rig.limbs[id].end);
    if (!LIMBS.every((id) => finitePoint(points[id]) && [limbs[id].stamina, limbs[id].accumulatedFatigue, limbs[id].instability].every(Number.isFinite))) return false;
    const anchors: Targets = {};
    const contacts = limbMap((id) => {
      const original = limbs[id].contact;
      if (!original || !finitePoint(original.point)) return null;
      const match = [...this.contactCandidates(id, original.point, .006, original.hold.id), this.smear(id, original.point)]
        .find((sample) => sample && sample.hold.id === original.hold.id && sample.surfaceId === original.surfaceId
          && sample.volumeSurface?.id === original.volumeSurface?.id && distance(sample.point, original.point) <= POSE_STAGE.contactTolerance);
      if (!match) return null;
      anchors[id] = match.point;
      return { ...match, ...(original.footPivot ? { footPivot: true as const, style: original.style } : {}) };
    });
    if (LIMBS.some((id) => !!limbs[id].contact !== !!contacts[id])) return false;
    const poles = limbMap((id) => limbPole(rig.limbs[id]));
    const terminals = limbMap((id) => rig.limbs[id].terminalAngle);
    const solved = checkPose({ current: pose, previous: rig, body, abilities, anchors, free: points, goals: points,
      mass: this.mass, volumes: this.volumes, bounds: this.wall.bounds, panels: this.panels,
      preference: { poles, poleWeights: limbMap(() => 1), terminalHints: terminals } }, pose);
    if (!solved.feasible) return false;
    const attached = limbMap((id) => contacts[id] ? this.place(id, contacts[id]!, solved.rig, body) : null);
    const pins = occupiedContacts(attached, undefined, body);
    if (pins.some(({ limb, contact }) => decideContact(limb, contact, pins, false, true, body).kind === 'blocked'
      || this.terminalOverlap(limb, contact, solved.rig, pins))) return false;
    this.ceaseRouteInput();
    this.dynamic?.reset();
    this.qualityFeedback.reset();
    this.body = { ...body };
    this.profile = structuredClone(profile);
    this.abilities = abilities;
    this.phase = 'Climbing';
    this.time = Math.max(0, frame.time);
    this.unstable = clamp(frame.unstable, 0, STABILITY.max);
    this.legPreparation = null;
    for (const id of LIMBS) {
      const state = this.limbs[id], source = limbs[id];
      configureEnergy(state, source.stamina, source.accumulatedFatigue);
      Object.assign(state, { contact: attached[id], phase: attached[id] ? 'Attached' : 'Free',
        instability: clamp(source.instability, 0, STABILITY.max), impulse: 0, slipTime: 0, strain: 0 });
    }
    this.acceptPose({ pose, rig: solved.rig });
    this.velocity = this.centerVelocity = this.previousBodyVelocity = frame.velocity;
    this.angularVelocity = this.previousAngularVelocity = frame.angular;
    this.yawVelocity = this.previousYawVelocity = frame.yaw;
    this.sampledCenter = solved.rig.centerOfMass;
    this.loads = this.computeLoads({});
    if (pins.length) this.dynamic?.restoreControlMomentum(frame.velocity, frame.angular, frame.yaw);
    else this.dynamic?.loseSupport(frame.velocity, frame.angular, frame.yaw);
    const prep = frame.preparation;
    if (prep?.pole && isFoot(prep.foot) && finitePoint(prep.pole)
      && ['ManualAdjusting', 'PreparedPose', 'Executing'].includes(prep.stage)) {
      this.legPreparation = { foot: prep.foot, stage: 'PreparedPose', stageAt: this.time, base: pose,
        pole: prep.pole, forward: prep.forward === true, free: prep.free === true };
    }
    return true;
  }

  private contactAuditFrame(id: Limb, sample?: Contact, tipError?: number, intent?: PlayerIntent) {
    const trace = this.directContactTrace?.limb === id ? this.directContactTrace : null;
    const command = intent ?? (this.staticControl ? undefined : this.lastReachInput);
    const target = sample ? { holdId: sample.hold.id, point: sample.point } : trace?.target ?? command?.target;
    const volume = target && this.volumes.find(({ id }) => id === target.holdId);
    const panel = volume?.panel ?? this.inputPanel(id);
    return { route: this.wall.id ?? this.wall.label, mode: command?.mode ?? this.moveMode, bodyState: this.bodyState, body: this.body, profile: this.profile,
      frame: reachFrame(this), target, hold: volume?.hold, panel: panel?.segment, targetLocal: target && panel?.local(target.point),
      contact: sample, tipError, intent: command,
      direction: this.staticControl?.direction, inputs: this.contactAuditInput, velocity: this.velocity,
      trace, assist: this.contactAssist?.limb === id ? this.contactAssist : null,
      remainingSupport: this.inspectRemainingSupport(id), load: this.support?.limbs[id], reach: this.reachDebug,
      actionFailure: this.actionFailure, supportFailure: this.supportFailure, chargedResolution: this.chargedResolution,
      collision: this.lastDynamicCollision ?? this.poseReport?.collision, obstacle: this.poseReport?.obstacleId };
  }

  private trackContact(id: Limb, stage: ContactAuditEntry['stage'], reason: string, sample?: Contact, tipError?: number, intent?: PlayerIntent): void {
    if (!this.contactAuditEnabled) return;
    const target = sample?.hold.id ?? this.directContactTrace?.target?.holdId ?? intent?.target?.holdId ?? '';
    const key = `${id}|${stage}|${reason}|${target}`;
    if ((stage === 'search' || stage === 'failure') && this.contactAuditKeys.has(key)) return;
    this.contactAuditKeys.add(key);
    this.contactAudit.push({ action: this.contactAction, time: this.time, limb: id, stage, reason,
      data: structuredClone(this.contactAuditFrame(id, sample, tipError, intent)) });
    if (this.contactAudit.length > 32) this.contactAudit.shift();
  }

  reportContactFailure(id: Limb, reason: string, sample?: Contact): void {
    this.reportReach(id, sample?.point ?? this.rig.limbs[id].end, 'CONTACT_INVALID', this.rig,
      { phase: 'catch', impact: reason === 'dynamic-impact' });
    this.trackContact(id, 'failure', reason, sample);
  }

  cancelDirectDock(): void {
    if (!this.staticDock) return;
    const state = this.limbs[this.staticDock.id];
    state.phase = state.contact ? 'Attached' : 'Free';
    this.staticDock = null;
    if (this.legPreparation?.kind === 'direct') this.cancelPostureAction();
    this.staticOutcome = 'FreeLimb';
  }

  get staticLimb(): Limb | null { return this.staticControl?.id ?? this.staticDock?.id ?? null; }
  get directOwner(): Limb | null { return this.staticControl?.id ?? null; }

  beginStatic(id: Limb): boolean {
    if (!this.geometryOnly || !this.canOperate || this.paused || this.actionBusy || this.charging || this.staticControl || this.staticDock || this.phase !== 'Climbing'
      || this.dynamic && !LIMBS.some((limb) => this.limbs[limb].contact)) return false;
    if (!this.meetsRouteAbility(id, 'direct')) return false;
    this.chargeBase = null;
    const from = this.rig.limbs[id].end;
    const panel = this.inputPanel(id);
    this.staticControl = { id, from, before: this.limbs[id].contact ?? undefined, direction: v(), moved: false, travel: 0, leftHold: false, region: panel?.segment.id,
      along: panel ? stripAlong(this.panels, panel, from) : undefined };
    this.wholeBodyStatic = null;
    this.avoidance = null;
    this.staticOutcome = 'Idle';
    return true;
  }

  aimStatic(direction: Vec2, projectDirection?: ContactAlignment): void {
    const control = this.staticControl;
    if (!control) return;
    control.direction = direction;
    if (control.assist) control.assist.projectDirection = projectDirection;
  }

  private assistStability(id: Limb, useCurrentPose = false): number {
    const cached = this.assistSupport;
    const contacts = this.supports().filter(({ limb }) => limb !== id);
    const fatigue = this.fatigue;
    if (cached?.id === id && cached.profile === this.profile && cached.contacts.length === contacts.length
      && contacts.every(({ contact, strength, limb }, index) => {
        const old = cached.contacts[index];
        return old.contact === contact && old.strength === strength && old.limb === limb;
      }) && (!useCurrentPose && this.time - cached.time < SNAP.stepInterval || cached.rig === this.rig
        && contacts.every(({ limb }) => Math.abs(cached.fatigue[limb] - fatigue[limb]) < .001))) return cached.stability;
    const load = evaluateSupport({ rig: this.rig, body: this.body, profile: this.profile, fatigue, contacts });
    const stability = remainingStability(load, contacts) * (.74 + performanceRating(readAbility(this.profile, 'Balance', { limb: id, action: 'direct' }), 'Balance') * .0026)
      * (1 - .65 * clamp01(length(this.dynamic?.velocity ?? v()) / SNAP.swingLimit));
    const assessment = assessSupport(load, contacts);
    this.assistSupport = { id, rig: this.rig, time: this.time, stability,
      supportsStatic: assessment.state === 'Stable', contacts, profile: this.profile, fatigue, load, assessment };
    return stability;
  }

  inspectRemainingSupport(id: Limb) {
    const reading = this.assistSupport;
    if (reading?.id !== id) return null;
    const { time, stability, load, assessment, contacts } = reading;
    return { time, stability, assessment, sameRig: reading.rig === this.rig,
      contacts: contacts.map(({ limb, contact, strength }) => ({ limb, holdId: contact.hold.id, point: contact.point, strength })),
      normalizedForce: load.normalizedForce, normalizedMoment: load.normalizedMoment, core: load.core, limbs: load.limbs };
  }

  private readContactAssist(id: Limb, mode: AssistMode, origin: Vec3, direction: Vec3, speed: number,
    manual: Contact | null, onlyHold?: string, retain?: string, disabled = false, allowBest = true, ignoreHold?: string,
    direct?: { intentPoint: Vec3; projectDirection?: ContactAlignment; accepts: (contact: Contact) => boolean }): AssistReading {
    const { end } = this.rig.limbs[id];
    const unstableMotion = this.bodyState === 'Airborne' || this.bodyState === 'Falling'
      || (this.bodyState === 'Swinging' && length(this.dynamic?.velocity ?? this.velocity) > SNAP.swingLimit);
    const context = { limb: id, action: mode === 'ChargedStaticMove' ? 'charged-static' as const : 'direct' as const,
      holdType: manual?.hold.type };
    const control = performanceRating(readAbility(this.profile, 'Coordination', context), 'Coordination');
    return snapContact({ mode, limb: id, origin, direction, speed, onlyHold, retain, manual,
      intentPoint: direct?.intentPoint, projectDirection: direct?.projectDirection,
      volumes: ignoreHold ? this.volumes.filter(({ id }) => id !== ignoreHold) : this.volumes,
      control, focus: performanceRating(readAbility(this.profile, 'Focus', context), 'Focus'), stability: this.assistStability(id),
      occupied: (holdId) => this.occupiedContacts(holdId).some(({ limb }) => limb !== id),
      priority: (contact) => {
        const placed = contact.placement ? contact : this.place(id, contact);
        const decision = this.contactDecision(id, placed, !onlyHold || mode === 'ChargedStaticMove');
        if (direct && decision.kind === 'blocked' && ['region', 'geometry', 'occupied'].includes(decision.reason)) return 1;
        return contactPriority(decision, placed);
      },
      disabled: disabled || unstableMotion, allowBest, accepts: (contact) => {
        if (direct) return direct.accepts(contact);
        if (this.contactDecision(id, contact, true).kind === 'blocked') return false;
        if (mode === 'DirectMove') return !tracePanels(this.panels, end, contact.point) && !traceHoldPath(this.volumes, end, contact.point);
        const targetPanel = this.panelAt(contact.point, contact.hold.wallRegion);
        const normal = unit(add(this.inputPanel(id)?.normal ?? v(0, 0, 1), targetPanel?.normal ?? v(0, 0, 1)));
        const fromHold = this.limbs[id].contact?.hold;
        const rise = (hold: Readonly<Hold> | undefined) => hold?.sculpted ? hold.position.z - (hold.baseDepth ?? 0) : 0;
        const lip = fromHold?.sculpted || contact.hold.sculpted ? clamp(Math.max(rise(fromHold), rise(contact.hold)) * .83, .09, .16) : 0;
        const hit = reachPathObstacle(this.volumes, end, contact.point, false, normal, this.panels, lip);
        return !hit || this.detourCandidates(id, end, contact.point, hit, targetPanel).length > 0;
      } });
  }

  private directAssist(control: StaticControl, attached: Contact | null, attempted = this.rig.limbs[control.id].end, automatic = false) {
    const { id, assist } = control;
    const point = this.rig.limbs[id].end;
    const exclusion = this.footRegrab[id];
    const ignore = !attached ? control.footExit ?? (exclusion && this.time < exclusion.until ? exclusion.hold : undefined) : undefined;
    const nearby = this.findContact(id, point, false, undefined, STATIC_MOVE.dockGap, undefined, true);
    const manual = attached ?? (nearby?.hold.id === ignore || automatic && nearby?.auxiliary ? null : nearby);
    const trace: DirectContactTrace = { limb: id, origin: point, attempted, trials: [] };
    const paths = new Map<Contact, DirectPath>();
    const reading = this.readContactAssist(id, 'DirectMove', point, assist!.heading, assist!.speed, manual,
      attached?.hold.id, assist!.reading?.candidate?.hold.id, false, true, ignore, {
        intentPoint: attempted, projectDirection: assist!.projectDirection,
        accepts: (contact) => {
          const path = this.directContactPath(id, contact, trace, !attached);
          if (!path) return false;
          paths.set(contact, path);
          return true;
        },
      });
    const target = reading.candidate;
    const failures = trace.trials.filter(({ holdId }) => holdId === reading.targetHold);
    const failed = failures.find(({ candidates }) => candidates > 0) ?? failures[0];
    if (target) trace.target = { holdId: target.hold.id, point: target.point };
    else if (failed) trace.target = { holdId: failed.holdId, point: failed.point };
    else if (reading.targetHold) {
      const option = reading.candidateOptions.find(({ holdId }) => holdId === reading.targetHold);
      if (option) trace.target = { holdId: option.holdId, point: option.point };
    }
    if (!target && trace.target) trace.outcome = failed?.failure ?? 'CONTACT_INVALID';
    this.directContactTrace = trace;
    return { reading, path: target ? paths.get(target) : undefined };
  }

  inspectContactAssist(id: Limb): AssistReading {
    if (this.contactAssist?.limb === id) return this.contactAssist;
    return this.readContactAssist(id, 'DirectMove', this.rig.limbs[id].end, v(), 0, null);
  }

  private confirmAssist(reading?: AssistReading, confirmation: DirectContactTrace['confirmation'] = 'neutral'): void {
    if (reading) {
      this.lastContactTrigger = reading.trigger ?? '摇杆回中';
      const anchor = this.limbs[reading.limb].contact;
      const finalTip = this.rig.limbs[reading.limb].end;
      this.contactAssist = { ...reading, trigger: this.lastContactTrigger, applied: distance(reading.origin, finalTip),
        after: anchor?.quality ?? reading.after };
      if (this.directContactTrace?.limb === reading.limb && anchor) {
        this.lastDirectConfirmation = this.directContactTrace = { ...this.directContactTrace,
          target: { holdId: anchor.hold.id, point: anchor.point }, confirmation, pending: undefined, outcome: undefined, finalTip, anchor: anchor.point };
      }
    }
  }

  private autoContact(control: StaticControl, read: AssistReading, path: DirectPath | undefined, movedThisTick: boolean): boolean {
    const { id } = control;
    const before = this.limbs[id].contact;
    const candidate = read.candidate;
    const changingHold = before && before.hold.id !== candidate?.hold.id;
    if (!candidate || !path || !read.radius || candidate.auxiliary
      || control.auto?.ids.has(candidate.hold.id)) return false;
    if (path.swap) {
      if (this.directContactTrace) this.directContactTrace.pending = 'swap';
      return false;
    }
    if (before && !changingHold && (Math.hypot(control.direction.x, control.direction.y) > REGRIP_STICK_LIMIT
      || read.kind !== 'best' || candidate.quality - before.quality < SNAP.autoImprovement)) return false;
    if ((!before || changingHold) && control.before?.hold.id === candidate.hold.id) return false;
    let kind: DirectCapture['kind'] = 'assisted';
    if (read.stability < SNAP.autoStability) {
      const near = isHand(id) && (!before || changingHold) && !candidate.hold.assist?.precision;
      const localDock = near && read.lateralCorrection <= Math.min(read.radius, SNAP.nearHand.lateral)
        && read.depthCorrection <= Math.min(read.depthRadius, SNAP.nearHand.depth);
      const exactTouch = read.kind === 'manual' || candidate.quality >= CONTACT_FEEDBACK.perfect;
      const seated = exactTouch && !path.via.length && read.lateralCorrection <= SURFACE_CONFIRM.tangent
        && read.depthCorrection <= SURFACE_CONFIRM.normal;
      const recovering = (!before || changingHold) && !candidate.hold.assist?.precision
        && pathLength([this.rig.limbs[id].end, ...path.via, candidate.point]) <= RECOVERY_STEP.path && this.supportImproves(path.fit);
      if (localDock) this.assistStability(id, true);
      if (seated) kind = 'surface-contact';
      else if (recovering) kind = 'support-recovery';
      else if (localDock && this.assistSupport?.supportsStatic) kind = 'near-surface';
      else {
        if (this.directContactTrace) this.directContactTrace.pending = near && !localDock ? 'approach' : 'support';
        return false;
      }
    }
    const panel = this.panelAt(candidate.point, candidate.hold.wallRegion);
    const delta = sub(candidate.point, read.origin);
    const tangent = sub(delta, scale(panel?.normal ?? v(0,0,1), dot(delta, panel?.normal ?? v(0,0,1))));
    const screenAlignment = control.assist?.projectDirection?.(read.origin, candidate.point);
    if ((!before || changingHold) && length(tangent) > .018 && !(screenAlignment !== undefined && screenAlignment >= .18)
      && dot(unit(tangent), unit(control.assist!.heading, v())) < -STATIC_MOVE.captureAlignment) {
      if (this.directContactTrace) this.directContactTrace.pending = 'direction';
      return false;
    }
    control.capture = { sample: candidate, assist: read, via: [...path.via], heading: unit(control.assist!.heading), kind };
    // The input step already spent this tick's travel. A longer correction starts on the next tick.
    if (movedThisTick && (path.via.length || read.correction > STATIC_MOVE.dockTolerance)) return true;
    return this.stepDirectCapture(control);
  }

  private supportImproves(fit: FittedContact): boolean {
    this.assistStability(fit.id, true);
    const before = this.assistSupport?.load;
    const contacts = this.supports().filter(({ limb }) => limb !== fit.id);
    if (!before || !contacts.length || length(this.dynamic?.velocity ?? v()) > RECOVERY_STEP.bodySpeed) return false;
    const supports = [...contacts, { limb: fit.id, contact: fit.contact, strength: 1 }];
    const after = evaluateSupport({ rig: fit.result.rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts: supports });
    const peak = Math.max(after.core.ratio, ...supports.map(({ limb }) => after.limbs[limb].ratio));
    const error = (load: SupportSnapshot) => .95 * load.normalizedForce + .8 * load.normalizedMoment;
    return after.normalizedForce <= RECOVERY_STEP.forceError && after.normalizedMoment <= RECOVERY_STEP.momentError
      && peak <= RECOVERY_STEP.peakLoad && (isHand(fit.id) ? length(after.forces[fit.id]) : after.limbs[fit.id].pressure) > .5
      && error(before) - error(after) >= RECOVERY_STEP.minimumGain;
  }

  private stepDirectCapture(control: StaticControl): boolean {
    const { id, capture } = control;
    if (!capture) return false;
    const { sample, assist, via, kind } = capture;
    const before = this.limbs[id].contact;
    const from = this.rig.limbs[id].end;
    const panel = this.panelAt(sample.point, sample.hold.wallRegion);
    const step = STATIC_MOVE.dockStep;
    while (via.length && distance(from, via[0]) < .003) via.shift();
    const close = !via.length && distance(from, sample.point) <= step + STATIC_MOVE.dockTolerance;
    const goal = queuedGoal(from, via.length ? via : [sample.point], step) ?? sample.point;
    if (!close) {
      const adjust = before?.hold.id === sample.hold.id;
      const patch = adjust ? this.findContact(id, goal, true, undefined, .012, sample.hold.id) : null;
      const result = this.staticPose(id, patch?.point ?? goal, panel, undefined, undefined, true, true);
      const placed = result && patch ? this.adjustedContact(id, patch, result.rig) : null;
      if (!result || adjust && !placed) { control.capture = undefined; return false; }
      if (before && !adjust) {
        if (isHand(id)) { this.trackContact(id, 'cleared', 'direct-departure', before); this.detach(id); }
        else this.leaveFoot(control, before);
        control.leftHold = true;
      }
      this.limbs[id].contact = placed;
      this.limbs[id].phase = placed ? 'Adjusting' : 'Moving';
      this.acceptPose(result);
      control.travel += distance(from, this.rig.limbs[id].end);
      control.moved = true;
      control.blockedSince = undefined;
      return true;
    }
    if (kind === 'near-surface') {
      this.assistStability(id, true);
      if (!this.assistSupport?.supportsStatic) {
        control.capture = undefined;
        if (this.directContactTrace) this.directContactTrace.pending = 'support';
        return false;
      }
    }
    const fit = this.fitContact(id, sample, (anchors, goals) => this.staticPose(id, sample.point, panel, anchors, goals, true, true), false);
    control.capture = undefined;
    if (fit && kind === 'support-recovery' && !this.supportImproves(fit)) {
      if (this.directContactTrace) this.directContactTrace.pending = 'support';
      return false;
    }
    if (!fit || !this.commitContact(fit, 0, before ?? undefined)) {
      if (this.directContactTrace) this.directContactTrace.pending = 'commit';
      return false;
    }
    control.travel += distance(from, this.rig.limbs[id].end);
    control.moved = true;
    control.leftHold ||= !!control.before && control.before.hold.id !== fit.contact.hold.id;
    const ids = control.auto?.ids ?? new Set<string>();
    ids.add(sample.hold.id);
    control.auto = { at: this.time, ids };
    control.region = panel?.segment.id;
    control.along = panel ? stripAlong(this.panels, panel, fit.contact.point) : undefined;
    this.lastReach = 'attached';
    this.confirmAssist({ ...assist, trigger: kind === 'surface-contact' ? '合法表面接触' : kind === 'support-recovery' ? '补回支撑'
      : before?.hold.id === sample.hold.id ? '稳定微调' : '稳定自动接触' }, kind);
    this.say(LIMB_LABELS[id] + '接触 ' + fit.contact.hold.id + '。', 'ok');
    return true;
  }

  endStatic(acquire = true): void {
    const control = this.staticControl;
    if (!control) return;
    this.staticControl = null;
    const { id } = control;
    if (this.perfectLock(id)?.seconds) acquire = false;
    this.finishDirectEnergy(control);
    const state = this.limbs[id];
    const alreadyConfirmed = state.contact && control.auto?.ids.has(state.contact.hold.id);
    const planned = !alreadyConfirmed && acquire && control.assist && (control.moved || control.capture)
      ? control.capture ? { reading: control.capture.assist, path: { via: control.capture.via } } : this.directAssist(control, state.contact) : undefined;
    const reading = planned?.reading;
    if (reading) this.contactAssist = reading;
    if (state.contact) {
      state.phase = 'Attached';
      this.staticOutcome = 'Idle';
      if (reading?.kind === 'best' && reading.candidate) {
        const sample = reading.candidate;
        const panel = this.panelAt(sample.point, sample.hold.wallRegion);
        const fit = this.fitContact(id, sample, (anchors, goals) => this.staticPose(id, sample.point, panel, anchors, goals), false);
        if (fit && this.commitContact(fit, 0, control.before ?? state.contact)) {
          this.confirmAssist(reading);
          return;
        }
      }
      if (!alreadyConfirmed && control.moved && acquire) this.contactFeedback(id, state.contact, true, control.before);
      if (this.legPreparation?.action === id && this.legPreparation.kind === 'direct') this.releasePreparedPosture(acquire ? 'move-ended' : 'input-cancelled');
      return;
    }
    const point = this.rig.limbs[id].end;
    const nearby = reading?.candidate ?? (acquire && !control.assist ? this.findContact(id, point, false, undefined, STATIC_MOVE.dockGap, undefined, true) : null);
    const kickedOff = !isHand(id) && (control.footExit || (this.footRegrab[id]?.until ?? 0) > this.time);
    const contact = nearby && !control.auto?.ids.has(nearby.hold.id) ? nearby
      : acquire && control.assist && !kickedOff ? this.smear(id, point) : null;
    if (contact && pathLength([point, ...(planned?.path?.via ?? []), contact.point])
      <= (reading?.candidate === contact ? STATIC_MOVE.capturePathLimit : STATIC_MOVE.dockGap)) {
      this.staticDock = { id, contact, assist: reading, via: planned?.path ? [...planned.path.via] : undefined };
      return;
    }
    state.phase = 'Free';
    this.staticOutcome = 'FreeLimb';
    this.lastContactConflict = null;
    const blocked = acquire && !kickedOff && this.reportContactBlock(id, point, STATIC_MOVE.dockGap);
    this.lastReach = blocked ? 'miss' : 'free';
    if (this.legPreparation?.action === id && this.legPreparation.kind === 'direct') this.releasePreparedPosture(acquire ? 'move-ended' : 'input-cancelled');
    else if (acquire && isFoot(id) && control.moved && this.bodyState !== 'Airborne' && this.bodyState !== 'Falling') {
      // A player-positioned free foot keeps its counterweight until the next action starts.
      if (!this.legPreparation || this.legPreparation.stage === 'AutoRecovery' || this.legPreparation.stage === 'Releasing') {
        this.legPreparation = { foot: id, stage: 'PreparedPose', base: this.pose, stageAt: this.time,
          forward: false, pole: limbPole(this.rig.limbs[id]), free: true };
      }
    }
  }

  staticPreview(): Preview | null {
    const id = this.staticLimb;
    if (!id) return null;
    const { root, end, maxReach } = this.rig.limbs[id];
    const assist = this.staticDock?.assist ?? this.staticControl?.assist?.reading;
    const candidate = this.staticDock?.contact ?? (assist ? assist.candidate : this.findContact(id, end, false, undefined, STATIC_MOVE.dockGap, undefined, true));
    const panel = this.panelAt(end, this.staticControl?.region);
    const reachNormal = panel?.normal ?? v(0,0,1);
    const range = reachSectionRadius(root, candidate?.point ?? end, maxReach, panel);
    return { origin: end, target: candidate?.point ?? end, direction: v(), distance: 0, possibleContact: candidate, assist,
      pose: this.pose, fromRoot: root, projectedRange: range, reason: '', adjusting: true, normal: reachNormal,
      region: panel, stationary: true };
  }

  private stepStatic(dt: number): void {
    const control = this.staticControl!;
    const { id, direction } = control;
    if (this.contactAuditEnabled && control.assist) {
      this.contactAuditInput.push({ time: this.time, direction });
      if (this.contactAuditInput.length > 120) this.contactAuditInput.shift();
    }
    const magnitude = Math.min(1, Math.hypot(direction.x, direction.y));
    if (this.blocksPerfectMovement(id, magnitude)) return;
    if (magnitude <= STATIC_MOVE.deadZone) return;
    if (control.auto && this.time - control.auto.at < SNAP.autoDwell) return;
    const ratio = ((magnitude - STATIC_MOVE.deadZone) / (1 - STATIC_MOVE.deadZone)) ** STATIC_MOVE.responsePower;
    const distanceStep = (isHand(id) ? STATIC_MOVE.maxSpeed : STATIC_MOVE.footSpeed) * ratio * dt;
    const delta = scale(unit(v(direction.x, direction.y), v()), distanceStep);
    const from = this.rig.limbs[id].end;
    const state = this.limbs[id];
    const panel = this.inputPanel(id);
    const tangent = panel ? panel.vector(delta) : delta;
    if (control.capture) {
      const offset = sub(control.capture.sample.point, from);
      const normal = panel?.normal ?? v(0, 0, 1);
      const inPlane = sub(offset, scale(normal, dot(offset, normal)));
      const heading = unit(tangent);
      const staysOnTarget = isHand(id) && (length(inPlane) <= .016 || dot(unit(inPlane), heading) > .10);
      if ((dot(control.capture.heading, heading) >= STATIC_MOVE.captureAlignment || staysOnTarget) && this.stepDirectCapture(control)) return;
      control.capture = undefined;
    }
    const flat = add(from, tangent);
    const before = state.contact;
    const smearing = before?.auxiliary === 'WallSmear' && ratio < .54;
    const contactAt = (point: Vec3) => smearing ? this.smear(id, point) : this.findContact(id, point, true);
    const candidate = state.contact && (control.assist || distance(control.from, flat) <= STATIC_MOVE.adjustment) ? contactAt(flat) : null;
    if (control.assist && before && !isHand(id)) {
      const heading = unit(tangent);
      const continuing = control.exitIntent && dot(control.exitIntent.heading, heading) >= .70;
      const ahead = add(from, scale(heading, STATIC_MOVE.footExitProbe));
      const leaving = magnitude >= STATIC_MOVE.footExitInput && (!candidate || before.auxiliary === 'WallSmear'
        || !this.findContact(id, ahead, true, undefined, .026, before.hold.id));
      control.exitIntent = leaving ? { heading, travel: (continuing ? control.exitIntent!.travel : 0) + distanceStep } : undefined;
      if ((control.exitIntent?.travel ?? 0) >= STATIC_MOVE.footExitTravel) {
        // A foot can stop pressing a surface without first finding a new IK target.
        this.leaveFoot(control, before);
        return;
      }
    }
    const { minX, maxX, minY, maxY } = this.wall.bounds;
    const local = panel?.local(from);
    const depth = local ? local.z + clamp((control.assist ? STATIC_MOVE.directDepth : STATIC_MOVE.freeDepth) - local.z, -STATIC_MOVE.lowerStep, STATIC_MOVE.liftStep) : 0;
    const free = panel && local && control.along !== undefined ? followStrip(this.panels, control.along, from,
      clamp(local.x + delta.x, -panel.segment.width / 2, panel.segment.width / 2), delta.y, depth,
      Math.hypot(distanceStep, STATIC_MOVE.liftStep)) : { panel: undefined,
      along: undefined,
      point: v(clamp(flat.x, minX, maxX), clamp(flat.y, minY, maxY), Math.max(from.z, Math.min(STATIC_MOVE.freeDepth, from.z + STATIC_MOVE.liftStep))) };
    const target = candidate?.point ?? free.point;
    const scan = (attempted: Vec3, movedThisTick = false) => {
      const assist = control.assist;
      if (!assist || this.time < assist.next) return false;
      assist.next = this.time + SNAP.stepInterval - 1e-8;
      assist.heading = tangent;
      assist.speed = distanceStep / dt;
      const { reading, path } = this.directAssist(control, candidate ? state.contact : null, attempted, true);
      assist.reading = reading;
      this.contactAssist = reading;
      const captured = this.autoContact(control, reading, path, movedThisTick);
      const trace = this.directContactTrace;
      if (trace?.outcome) this.trackContact(id, 'failure', trace.outcome);
      else if (!captured) this.trackContact(id, 'search', trace?.pending ?? (reading.candidate ? 'identified' : 'no-target'));
      return captured;
    };
    if (distance(from, target) < .00001) { scan(target); return; }
    if (control.detour && dot(control.detour.heading, unit(tangent)) < .55) control.detour = undefined;
    this.staticMuscleLimited = false;
    for (const fraction of [1, .5]) {
      const wanted = blend(from, target, fraction);
      const adjusted = candidate ? contactAt(wanted) : null;
      let goal = adjusted?.point ?? wanted;
      let advanceAlong = fraction;
      const update = (rig: Skeleton) => {
        const held = adjusted && this.adjustedContact(id, adjusted, rig);
        if (adjusted && !held) return false;
        if (state.contact && !held) {
          if (control.assist && !isHand(id)) this.leaveFoot(control, state.contact);
          else {
            this.trackContact(id, 'cleared', 'direct-departure', state.contact);
            this.supportDirty = true;
            this.qualityFeedback.depart(id);
          }
        }
        state.contact = held;
        state.phase = held ? 'Adjusting' : 'Moving';
      };
      let bypassed = false;
      if (control.detour && !adjusted) {
        const next = queuedGoal(from, control.detour.waypoints, Math.max(.003, distanceStep));
        if (next && this.applyStaticGoal(id, next, free.panel ?? panel, update)) { goal = next; bypassed = true; }
        else control.detour = undefined;
      }
      if (!bypassed && !this.applyStaticGoal(id, goal, free.panel ?? panel, update)) {
        const hit = this.poseReport?.collision;
        if (!adjusted && hit) {
          const offset = sub(wanted, from);
          const tangent = sub(offset, scale(hit.normal, Math.min(0, dot(offset, hit.normal))));
          const slide = add(from, tangent);
          if (distance(slide, wanted) > .001 && length(tangent) > .002 && this.applyStaticGoal(id, slide, panel, update)) {
            goal = slide;
            advanceAlong = clamp01(dot(tangent, unit(sub(target, from))) / Math.max(distanceStep, .001));
            bypassed = true;
          }
        }
        const obstacle = this.poseReport?.obstacleId;
        if (!bypassed && (adjusted || !obstacle || !this.volumes.some((volume) => volume.id === obstacle))) continue;
        if (!bypassed && obstacle && control.assist && !control.detour && magnitude > .28 && this.time >= (control.nextDetour ?? 0)) {
          control.nextDetour = this.time + .10;
          const path = this.startDirectDetour(id, from, unit(tangent), obstacle, panel);
          if (path) {
            control.detour = { heading: unit(tangent), waypoints: path.slice(1) };
            const next = queuedGoal(from, control.detour.waypoints, Math.max(.003, distanceStep));
            if (next && this.applyStaticGoal(id, next, panel, update)) { goal = next; bypassed = true; }
            else control.detour = undefined;
          }
        }
        if (!bypassed) {
          const normal = (free.panel ?? panel)?.normal ?? v(0,0,1);
          goal = add(wanted, scale(normal, STATIC_MOVE.avoidLift));
          if (!this.applyStaticGoal(id, goal, free.panel ?? panel, update)) {
            if ((local?.z ?? from.z) > .32) continue;
            goal = add(from, scale(normal, STATIC_MOVE.liftStep));
            if (!this.applyStaticGoal(id, goal, panel, update)) continue;
            advanceAlong = 0;
          }
        }
      }
      if (bypassed && control.detour) {
        const delta = sub(this.rig.limbs[id].end, from);
        control.detourTravel = (control.detourTravel ?? 0) + length(delta);
        control.detourAdvance = (control.detourAdvance ?? 0) + Math.max(0, dot(delta, control.detour!.heading));
      }
      if ((adjusted || bypassed) && panel) control.along = stripAlong(this.panels, panel, goal);
      else if (control.along !== undefined && free.along !== undefined) control.along = mix(control.along, free.along, advanceAlong);
      const at = control.along;
      control.region = adjusted?.hold.wallRegion ?? (at === undefined ? undefined :
        (this.panels.find((part) => at <= part.end) ?? free.panel)?.segment.id);
      control.moved = true;
      control.travel += distance(from, this.rig.limbs[id].end);
      control.leftHold ||= !state.contact;
      if (control.assist && before && state.contact) {
        const reached = magnitude <= REGRIP_STICK_LIMIT && before.quality < CONTACT_FEEDBACK.perfect && state.contact.quality >= CONTACT_FEEDBACK.perfect;
        const exitQuality = CONTACT_FEEDBACK.perfect - CONTACT_FEEDBACK.hysteresis;
        const left = before.quality >= exitQuality && state.contact.quality < exitQuality;
        if (reached || left) {
          const loads = this.numericSupport ? this.supportReading(this.supports()).forces : undefined;
          this.qualityFeedback.confirm(id, state.contact, this.time, before, this.contactTechnique(id, state.contact, loads?.[id])!);
          // A regrip can earn Perfect before automatic docking is considered in this same tick.
          if (this.blocksPerfectMovement(id, magnitude)) { control.capture = undefined; return; }
        }
      }
      if (!isHand(id) && before && state.contact && distance(before.point, state.contact.point) > .002
        && this.time - (control.lastFriction ?? -Infinity) > .22) {
        control.lastFriction = this.time;
        this.events.emit({ type: 'foot-friction', limb: id, point: state.contact.point, intensity: ratio });
      }
      if (scan(target, true)) return;
      if (this.notice.level === 'warn') this.say('静态移动中。');
      return;
    }
    if (scan(target)) return;
    const obstacle = this.poseReport?.obstacleId;
    const evaluated = control.assist && this.directContactTrace?.limb === id ? this.directContactTrace : null;
    const attempted = evaluated?.outcome && evaluated.trials.find(({ point, failure }) =>
      point === evaluated.target?.point && failure === evaluated.outcome);
    if (attempted && evaluated.outcome) {
      this.reachDebug = { limb: id, root: attempted.root, goal: attempted.point,
        distance: attempted.distance, maximum: attempted.maximum, failure: evaluated.outcome };
      this.reachLevels = { allowed: 2, fixed: evaluated.outcome, result: evaluated.outcome, root: attempted.root, path: attempted.path };
    }
    const failure = control.assist ? evaluated?.outcome ?? (this.reachDebug?.failure === 'REACH_LIMIT' ? 'POSE_LIMIT' : this.reachDebug?.failure)
      : this.reachDebug?.failure;
    if (control.assist && !attempted && this.reachDebug?.failure === 'REACH_LIMIT') {
      this.reachDebug.failure = 'POSE_LIMIT';
      if (this.reachLevels?.result === 'REACH_LIMIT') this.reachLevels.result = 'POSE_LIMIT';
    }
    this.say(evaluated?.target && !evaluated.outcome ? '已识别岩点，继续向接触区域移动。'
      : evaluated?.outcome ? reachMessages[evaluated.outcome]
      : this.staticMuscleLimited ? `${LIMB_LABELS[id]}力量不足，已停在可维持的姿态。`
      : obstacle ? (this.panels.some((item) => item.segment.id === obstacle) ? '墙面挡住了移动。' : '岩点体积挡住了移动。')
      : failure ? reachMessages[failure] : '静态移动受限。', 'warn');
    if (control.assist && !obstacle && this.poseReport?.reason === 'motion-boundary' && this.poseReport.boundary) {
      const heading = unit(tangent, v());
      if (!control.blockedHeading || dot(control.blockedHeading, heading) < .88) control.blockedSince = this.time;
      control.blockedHeading = heading;
      control.blockedSince ??= this.time;
      if (this.time - control.blockedSince >= .24) {
        this.recordControlFault('direct', 'continuity-request-ended', id);
        this.endStatic(false);
      }
    } else control.blockedSince = undefined;
  }

  private leaveFoot(control: StaticControl, contact: Contact): void {
    const id = control.id;
    this.footRegrab[id] = { hold: contact.hold.id, until: this.time + STATIC_MOVE.footRegrabDelay };
    control.footExit = contact.hold.id;
    control.exitIntent = undefined;
    control.leftHold = control.moved = true;
    if (control.assist) control.assist.reading = undefined;
    this.contactAssist = null;
    this.detach(id);
    this.recordRelease(id, 'manual', contact);
    this.dynamic?.feetReleased();
    this.lastReach = 'free';
    this.say(`${LIMB_LABELS[id]}已离点。`);
  }

  private startDirectDetour(id: Limb, from: Vec3, heading: Vec3, obstacle: string, panel?: SegmentFrame) {
    const rock = this.volumes.find(({ id }) => id === obstacle)!;
    const front = Math.max(...rock.surfaces.flatMap(({ points }) => points.map((point) => dot(sub(point, from), heading))));
    const distanceAhead = clamp(front + .07, .11, .37);
    const target = add(from, scale(heading, distanceAhead));
    const hit = { holdId: obstacle, point: from, ratio: 0 };
    const ways = this.detourCandidates(id, from, target, hit, panel).slice(0, AVOIDANCE.directCandidates).map((via) => [from, ...via, target]);
    let failed: ReachFailure | null = null;
    const path = ways.find((way) => !(failed = this.detourFailure(id, way, this.anchors(id), 0, obstacle)));
    this.avoidance = { original: [from, target], candidates: ways, path: path ?? [], obstacle,
      reason: path ? '' : failed ? reachMessages[failed] : '没有合法的局部绕行路径', extra: this.avoidance?.extra ?? 0 };
    return path;
  }

  private applyStaticGoal(id: Limb, goal: Vec3, panel: SegmentFrame | undefined, beforeAccept: (rig: Skeleton) => false | void): boolean {
    let result = this.staticPose(id, goal, panel);
    if (!result && this.staticControl?.detour && this.avoidance?.obstacle) {
      const preference = this.bypassPreference(id, goal, this.avoidance.obstacle);
      result = this.staticPose(id, goal, panel, undefined, undefined, true, true, preference);
    }
    if (!result) return false;
    if (beforeAccept(result.rig) === false) return false;
    const centerBefore = this.rig.centerOfMass;
    this.acceptPose(result);
    const plan = result.technique;
    if (plan) {
      let pivot = plan.pivot;
      if (pivot && result.pivoted?.placement) {
        const { limb } = pivot;
        const contact = this.limbs[limb].contact;
        const rotation = result.pivoted.placement.footprint.angle - (contact?.placement?.footprint.angle ?? Math.PI / 2);
        pivot = { limb, radians: Math.atan2(Math.sin(rotation), Math.cos(rotation)) };
        this.limbs[limb].contact = result.pivoted;
        this.supportDirty = true;
      }
      this.wholeBodyStatic = { technique: plan.technique, pivot, flag: plan.flag,
        centerBefore, centerAfter: this.rig.centerOfMass, benefit: result.benefit, kneeDrive: result.kneeDrive };
      if (plan.flag && this.support && this.support.normalizedMoment > .14) this.tryFlagSmear(id, goal, panel);
    } else this.wholeBodyStatic = null;
    return true;
  }

  private pivotContact(foot: Limb, placed: Contact, rig: Skeleton): Contact | null {
    const decision = this.contactDecision(foot, placed, false);
    if (decision.kind === 'blocked' || decision.kind === 'swap' || this.terminalOverlap(foot, placed, rig)) return null;
    return decision.partial ?? placed;
  }

  private verifyFlag(result: PoseResult, flag: NonNullable<WholeBodyStaticPlan['flag']>, moving: Limb, anchors: Targets): PostureBenefit | undefined {
    const endpoints = limbMap((limb) => limb === flag.limb ? this.rig.limbs[limb].end : result.rig.limbs[limb].end);
    const neutral = solveSkeleton(this.body, this.abilities, result.pose, endpoints, this.rig, this.mass, this.panels);
    const leverBefore = flagLever(neutral.centerOfMass, anchors, moving);
    const leverAfter = flagLever(result.rig.centerOfMass, anchors, moving);
    if (leverBefore === null || leverAfter === null) return;
    const contacts = this.supports().filter(({ limb }) => limb !== moving && anchors[limb]);
    const frame = { body: this.body, profile: this.profile, fatigue: this.fatigue, contacts };
    const before = evaluateSupport({ ...frame, rig: neutral });
    const after = evaluateSupport({ ...frame, rig: result.rig });
    const score = (load: SupportSnapshot) => .95 * load.normalizedForce + .8 * load.normalizedMoment + .12 * load.core.ratio;
    const improves = score(before) - score(after) >= .0005 && leverAfter <= leverBefore + .0004;
    const balances = leverBefore - leverAfter >= .00035 && score(after) <= score(before) + .006;
    if (improves || balances) return { leverBefore, leverAfter, momentBefore: before.normalizedMoment, momentAfter: after.normalizedMoment };
  }

  private tryFlagSmear(id: Limb, goal: Vec3, panel?: SegmentFrame): void {
    if (!panel || this.time < this.nextFlagSmear) return;
    this.nextFlagSmear = this.time + .20;
    const wall = freeLegStyles({ pose: this.pose, rig: this.rig, id, goal, panel, anchored: this.anchors(),
      flexibility: this.abilities.Flexibility, coordination: this.profile.body.Coordination, balance: this.profile.body.Balance })
      .find(({ limb, style }) => style === 'wall' && !this.protectsFreeLeg(limb) && panel.local(this.rig.limbs[limb].end).z <= .023
        && (this.footRegrab[limb]?.until ?? 0) <= this.time);
    if (!wall) return;
    const contact = wallSmear(panel, wall.point, this.volumes, .023);
    if (!contact) return;
    const fit = this.fitContact(wall.limb, contact, (anchors, goals) => {
      const result = solvePoseTick({ ...this.poseContext(anchors, goals), requested: this.pose, candidateLimit: 6 });
      return result.feasible ? result : null;
    }, false);
    if (!fit) return;
    const contacts = [...this.supports(), { limb: wall.limb, contact: fit.contact, strength: 1 }];
    const load = evaluateSupport({ rig: fit.result.rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts });
    const foot = load.limbs[wall.limb];
    const prior = this.support!;
    if (foot.pressure <= 1 || foot.frictionForce > (fit.contact.hold.friction ?? FOOT_SUPPORT.wallFriction) * foot.pressure + .01
      || foot.ratio > 1 || load.normalizedForce + load.normalizedMoment >= prior.normalizedForce + prior.normalizedMoment - .025) return;
    if (this.commitContact(fit) && this.wholeBodyStatic) this.wholeBodyStatic.flag = { ...wall, point: fit.contact.point };
  }

  private directContactPath(id: Limb, contact: Contact, trace: DirectContactTrace, swap: boolean): DirectPath | undefined {
    const goal = contact.point;
    const from = this.rig.limbs[id].end;
    const panel = this.panelAt(goal, contact.hold.wallRegion);
    const solid = (a: Vec3, b: Vec3) => tracePanels(this.panels, a, b) ?? traceHoldPath(this.volumes, a, b)?.holdId;
    const normal = panel?.normal ?? v(0, 0, 1);
    const surface = contact.normal ?? normal;
    const approaches = [[], ...[.038, .072].map((rise) => [add(from, scale(normal, rise)), add(goal, scale(surface, rise))])];
    const hit = traceHoldPath(this.volumes, from, goal);
    if (hit) approaches.push(...this.detourCandidates(id, from, goal, hit, panel).slice(0, 2));
    const anchors = this.anchors(id);
    const trial = (path: readonly Vec3[], failure: ReachFailure | null, rig = this.rig, candidates = 0,
      details: Pick<DirectContactTrial, 'obstacle' | 'collision' | 'gate'> = {}) => {
      const { root, maxReach } = rig.limbs[id];
      trace.trials.push({ holdId: contact.hold.id, point: goal, root, maximum: maxReach, distance: distance(root, goal), failure, path, candidates, ...details });
    };
    for (const via of approaches) {
      const path = [from, ...via, goal];
      if (pathLength(path) > STATIC_MOVE.capturePathLimit) {
        trial(path, 'POSE_LIMIT', this.rig, 0, { gate: 'path-length' });
        continue;
      }
      let obstacle: string | undefined;
      for (let index = 1; index < path.length && !obstacle; index++) obstacle = solid(path[index - 1], path[index]) ?? undefined;
      if (obstacle) {
        trial(path, 'BLOCKED', this.rig, 0, { obstacle, gate: 'centerline' });
        continue;
      }
      let cursor = { pose: this.pose, rig: this.rig };
      let candidates = 0;
      let failure: ReachFailure | null = null;
      let details: Pick<DirectContactTrial, 'obstacle' | 'collision' | 'gate'> = {};
      for (let index = 1; index < path.length && !failure; index++) {
        const start = path[index - 1], end = path[index];
        const steps = Math.max(1, Math.ceil(distance(start, end) / STATIC_MOVE.dockStep));
        for (let j = 1; j <= steps; j++) {
          const point = blend(start, end, j / steps);
          const result = this.solveStaticStep(id, point, panel, anchors, { [id]: point }, cursor, true);
          candidates += result.candidates;
          if (!result.feasible) {
            failure = this.reachFailure(id, point, result);
            details = { obstacle: result.obstacleId, collision: result.collision, gate: 'pose' };
            break;
          }
          if (!this.canDrive(id, result.rig)) { failure = 'STRENGTH_LIMIT'; details = { gate: 'muscle' }; break; }
          cursor = result;
        }
      }
      if (failure === 'REACH_LIMIT' && distance(cursor.rig.limbs[id].root, goal) <= cursor.rig.limbs[id].maxReach + POSE_STAGE.contactTolerance)
        failure = 'POSE_LIMIT';
      let fitted: FittedContact | null = null;
      if (!failure) {
        const conflict = this.lastContactConflict;
        fitted = this.fitContact(id, contact, (fixed, goals) => Object.keys(goals).length === 1 ? cursor
          : this.staticPose(id, goal, panel, fixed, goals, false), swap);
        this.lastContactConflict = conflict;
        if (!fitted) { failure = 'CONTACT_INVALID'; details = { gate: 'placement' }; }
      }
      trial(path, failure, cursor.rig, candidates, details);
      if (!failure && fitted) return { via, swap: fitted.decision.kind === 'swap', fit: fitted };
    }
    return undefined;
  }

  private staticPose(id: Limb, goal: Vec3, panel: SegmentFrame | undefined,
    anchors = this.anchors(id), goals: Targets = { [id]: goal }, record = true, aroundContact = false, preference?: PosePreference): StaticPoseResult | null {
    const from = this.rig.limbs[id].end;
    const panelHit = tracePanels(this.panels, from, goal);
    const hit = panelHit ? { holdId: panelHit, point: goal, ratio: 1 } : traceHoldPath(this.volumes, from, goal);
    const obstacle = hit?.holdId;
    if (obstacle) {
      if (record) {
        const endpoint = checkPose(this.poseContext(anchors, goals), this.pose);
        const evidence: PoseResult = { ...endpoint, pose: this.pose, candidates: 1, displacement: 0, milliseconds: 0,
          endpointFeasible: endpoint.feasible ? true : undefined };
        this.reportReach(id, goal, 'BLOCKED', endpoint.rig, { result: evidence, obstacle: hit });
      }
      if (record) this.poseReport = { ...this.checkCurrentPose(), pose: this.pose, feasible: false, reason: 'hold-obstacle',
        obstacleId: obstacle, displacement: 0, candidates: 0, milliseconds: 0 };
      return null;
    }
    const result = this.solveStaticStep(id, goal, panel, anchors, goals, { pose: this.pose, rig: this.rig },
      aroundContact || !record && Math.abs(goal.x - from.x) > .012, preference);
    if (record) {
      this.poseReport = result;
      const failure = result.feasible ? null : this.reachFailure(id, goal, result);
      this.reportReach(id, goal, failure, result.rig, { result });
      const oldRoot = this.rig.limbs[id].root;
      this.reachLevels = { allowed: distance(oldRoot, result.rig.limbs[id].root) > .001 ? 2 : 1, fixed: failure,
        result: failure, root: result.rig.limbs[id].root, path: [from, goal] };
    }
    if (!result.feasible) return null;
    if (!this.canDrive(id, result.rig)) {
      if (record) { this.staticMuscleLimited = true; this.reportReach(id, goal, 'STRENGTH_LIMIT', result.rig); }
      return null;
    }
    return result;
  }

  private solveStaticStep(id: Limb, goal: Vec3, panel: SegmentFrame | undefined,
    anchors: Targets, goals: Targets, cursor: { pose: Pose; rig: Skeleton }, tryTurn: boolean, preference?: PosePreference): StaticPoseResult {
    const { pose, rig } = cursor;
    const delta = sub(goal, rig.limbs[id].end);
    const angle = panel?.segment.angle ?? this.wallAngle;
    const pitch = panel ? clamp(rad(angle * .54), -.12, .85) : pose.pitch;
    const requested = {
      ...pose,
      pelvis: add(pose.pelvis, v(delta.x * .34, delta.y * .47, delta.z * .38)),
      lean: clamp(pose.lean - delta.x * .17, -.28, .28),
      pitch: mix(pose.pitch, pitch, .12),
    };
    const context = { ...this.poseContext(anchors, goals), current: pose, previous: rig,
      free: limbMap((limb) => rig === this.rig ? this.limbs[limb].point : rig.limbs[limb].end) };
    const tip = rig.limbs[id].end;
    const obstacleAhead = this.staticControl?.assist && this.volumes.some((volume) => volume.hold.onRoute === false &&
      distance(volume.point, tip) < .18 + Math.max(volume.hold.size.x, volume.hold.size.y));
    if (this.staticControl?.assist && rig === this.rig && !obstacleAhead && distance(goal, tip) > .003) {
      const plans = wholeBodyStaticPlans({ pose, rig, id, goal, panel, anchored: anchors,
        flexibility: this.abilities.Flexibility, coordination: this.profile.body.Coordination, balance: this.profile.body.Balance });
      for (const plan of plans) {
        const flag = plan.flag;
        const normal = panel?.normal ?? v(0, 0, 1);
        const activeFlag = flag && !this.protectsFreeLeg(flag.limb) && !goals[flag.limb] && (this.footRegrab[flag.limb]?.until ?? 0) <= this.time
          && !tracePanels(this.panels, rig.limbs[flag.limb].end, flag.point)
          && !traceHoldPath(this.volumes, rig.limbs[flag.limb].end, flag.point) ? flag : undefined;
        if (plan.technique === 'flag' && !activeFlag) continue;
        const trial = solvePoseTick({ ...context, requested: { ...plan.pose, pitch: requested.pitch },
          goals: activeFlag ? { ...goals, [activeFlag.limb]: activeFlag.point } : goals, candidateLimit: 6 });
        if (!trial.feasible || !this.canDrive(id, trial.rig) || activeFlag && !this.canDrive(activeFlag.limb, trial.rig)) continue;
        const benefit = activeFlag && this.verifyFlag(trial, activeFlag, id, anchors);
        if (activeFlag && !benefit) continue;
        let pivoted: Contact | undefined;
        let kneeDrive: KneeDrive | undefined;
        if (plan.pivot) {
          const { limb } = plan.pivot;
          const original = this.limbs[limb].contact;
          if (!original || Math.abs((trial.pose.kneeBias?.[limb] ?? 0) - (pose.kneeBias?.[limb] ?? 0)) < .006) continue;
          const direction = sub(trial.rig.limbs[limb].end, trial.rig.limbs[limb].wrist);
          const placed = placeContact(limb, { ...original, style: 'sideEdge', footPivot: true }, this.body, direction);
          pivoted = this.pivotContact(limb, placed, trial.rig) ?? undefined;
          const kneeDrop = dot(sub(trial.rig.limbs[limb].joint, rig.limbs[limb].joint), panel?.up ?? v(0, 1));
          const hipTurn = dot(sub(trial.rig.limbs[limb].root, trial.rig.pelvis), normal)
            - dot(sub(rig.limbs[limb].root, rig.pelvis), normal);
          if (!pivoted || kneeDrop > -.0005 || hipTurn > -.0003 || dot(sub(trial.rig.limbs[limb].wrist, original.point), original.normal ?? normal) < .001) continue;
          const pins = this.supports().filter(({ limb }) => limb !== id && anchors[limb]);
          const contacts = pins.map((item) => item.limb === limb ? { ...item, contact: pivoted! } : item);
          const support = evaluateSupport({ rig: trial.rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts });
          const footPressure = support.limbs[limb].pressure;
          if (footPressure <= 1 || support.normalizedForce > .30 || support.normalizedMoment > .36) continue;
          const reachGain = distance(rig.limbs[id].root, goal) - distance(trial.rig.limbs[id].root, goal);
          if (reachGain < .001) {
            const before = evaluateSupport({ rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts: pins });
            if (support.normalizedMoment >= before.normalizedMoment - .002) continue;
          }
          const right = panel?.right ?? v(1);
          const a = dot(support.forces.leftFoot, right), b = dot(support.forces.rightFoot, right);
          kneeDrive = { kneeDrop: -kneeDrop, hipIn: -hipTurn, reachGain, footPressure,
            opposingForce: a * b < 0 ? Math.min(Math.abs(a), Math.abs(b)) : 0 };
        }
        if (plan.technique === 'rotate' && Math.abs((trial.pose.turn ?? 0) - (pose.turn ?? 0)) < .003) continue;
        return { ...trial, technique: { ...plan, flag: activeFlag }, benefit, pivoted, kneeDrive };
      }
    }
    let result = solvePoseTick({ ...context, requested, candidateLimit: 10, preference: this.combinedPreference(preference) });
    if (!result.feasible && result.boundary) {
      const inherited = this.combinedPreference(preference);
      const follow = new Set(inherited?.followBend ?? []);
      let boundary: PoseResult['boundary'] = result.boundary;
      let tried = result.candidates;
      for (let pass = 0; pass < LIMBS.length && boundary; pass++) {
        follow.add(boundary.limb);
        // Rebuild from the accepted physical joint directions, keeping each real Contact fixed.
        const next = solvePoseTick({ ...context, requested, candidateLimit: 4, preference: { ...preference, followBend: [...follow] } });
        tried += next.candidates;
        if (next.feasible) { result = { ...next, candidates: tried }; break; }
        if (next.boundary && follow.has(next.boundary.limb)) break;
        boundary = next.boundary;
      }
    }
    if (!result.feasible && tryTurn) {
      const turn = pose.turn ?? 0;
      const side = Math.sign(delta.x) || (id.startsWith('left') ? -1 : 1);
      let candidates = result.candidates;
      for (const sign of [side, -side]) {
        const trial = solvePoseTick({ ...context, requested: { ...requested, turn: turn + rad(5) * sign }, candidateLimit: 6 });
        candidates += trial.candidates;
        if (trial.feasible) { result = trial; break; }
      }
      result = { ...result, candidates };
    }
    return result;
  }

  private canDrive(id: Limb, next: Skeleton, charge = 0): boolean {
    if (!this.numericSupport) return true;
    const effort = (rig: Skeleton) => {
      const { muscle, jointFactor } = postureEffort(rig, id, false, this.profile.body.Coordination, this.body.weightKg);
      return muscle / jointFactor;
    };
    const proposed = effort(next);
    return proposed <= strengthCapacity(id, this.profile) * this.fatigue[id] * (1 + .24 * charge) || proposed <= effort(this.rig) + .01;
  }

  private stepDock(): void {
    const { id, contact, assist, via } = this.staticDock!;
    if (this.perfectLock(id)?.seconds) { this.cancelDirectDock(); return; }
    const from = this.rig.limbs[id].end;
    const span = distance(from, contact.point);
    while (via?.length && distance(from, via[0]) < .003) via.shift();
    const panel = this.panels.find((part) => part.segment.id === contact.hold.wallRegion);
    this.staticMuscleLimited = false;
    for (const factor of [1, .5, .25]) {
      const step = STATIC_MOVE.dockStep * factor;
      if (!via?.length && span <= step + STATIC_MOVE.dockTolerance) {
        const fit = this.fitContact(id, contact, (anchors, goals) => this.staticPose(id, contact.point, panel, anchors, goals, true, !!assist));
        if (!fit || !this.commitContact(fit)) continue;
        this.confirmAssist(assist);
        this.staticDock = null;
        this.staticOutcome = 'Idle';
        this.lastReach = 'attached';
        this.say(fit.decision.kind === 'swap' ? `${LIMB_LABELS[id]}已替换${LIMB_LABELS[fit.decision.replaced]}的接触。`
          : `${LIMB_LABELS[id]}接触 ${contact.hold.id}。`, 'ok');
        return;
      }
      const goal = via?.length ? queuedGoal(from, via, step) ?? contact.point : blend(from, contact.point, step / span);
      const next = this.staticPose(id, goal, panel, undefined, undefined, true, !!assist);
      if (next) {
        this.limbs[id].phase = 'Moving';
        this.acceptPose(next);
        return;
      }
    }
    this.staticDock = null;
    this.staticOutcome = 'FreeLimb';
    this.lastReach = 'limited';
    if (this.legPreparation?.action === id && this.legPreparation.kind === 'direct') this.releasePreparedPosture('dock-failed');
    this.limbs[id].phase = 'Free';
    this.trackContact(id, 'failure', this.lastContactConflict ?? this.reachDebug?.failure ?? 'dock', contact);
    this.say(this.lastContactConflict ? contactConflictText[this.lastContactConflict] + '，原支点保持原位。'
      : '接触姿态受限，原支点保持原位。', 'warn');
  }

  contactTechnique(limb: Limb, contact = this.limbs[limb].contact, reaction = this.support?.forces[limb]) {
    const chain = this.rig.limbs[limb];
    return contact ? contactTechnique(limb, contact, sub(chain.end, chain.wrist), reaction) : null;
  }

  perfectLock(limb: Limb) { return this.qualityFeedback.lockStatus(limb, this.time); }
  blocksPerfectMovement(limb: Limb, magnitude: number): boolean { return this.qualityFeedback.blocksMovement(limb, magnitude, this.time); }

  private contactFeedback(limb: Limb, contact: Contact, adjustment: boolean, before?: Contact, reaction?: Vec3): void {
    this.events.emit({ type: adjustment ? 'regrip' : isHand(limb) ? 'grip' : 'step', point: contact.point, limb, holdId: contact.hold.id });
    if (!contact.auxiliary) {
      this.qualityFeedback.confirm(limb, contact, this.time, before, this.contactTechnique(limb, contact, reaction)!);
      if (this.staticControl?.id === limb) this.blocksPerfectMovement(limb, Math.hypot(this.staticControl.direction.x, this.staticControl.direction.y));
    }
  }

  private checkFinish(dt: number): void {
    if (this.completed || (!this.wall.top && !this.wall.finishHoldIds.length)) return;
    const { holdId, hands, seconds, reason } = this.topStatus;
    if (!holdId || reason) {
      if (this.topTime > 0) this.lastTopInterruption = reason || '结束点接触解除';
      this.topTime = 0;
      this.confirmingHold = undefined;
      return;
    }
    if (this.confirmingHold !== holdId) { this.topTime = 0; this.confirmingHold = holdId; }
    this.topTime = Math.min(seconds, this.topTime + dt);
    if (this.topTime + 1e-9 < seconds) return;
    this.completedTime = this.time;
    if (this.staticControl) this.finishDirectEnergy(this.staticControl);
    if (this.motion) this.finishMotionEnergy(this.motion);
    this.actionEnergy.flush(this.limbs, this.fatigueGrowth);
    this.completion = { holdId, time: this.time, attempts: this.session.attempts, stamina: limbMap((id) => this.limbs[id].stamina) };
    this.staticControl = this.staticDock = this.motion = this.charging = null;
    this.endAttempt();
    this.say('TOP! 已控制结束点。', 'ok');
    const point = scale(hands.reduce((sum, id) => add(sum, this.limbs[id].contact!.point), v()), 1 / hands.length);
    this.events.emit({ type: 'finish', point, holdId });
  }

  private stepSwing(dt: number): void {
    const swing = this.swing!;
    swing.elapsed += dt;
    const progress = clamp01(swing.elapsed / .48);
    const sway = Math.sin(Math.PI * progress) * (1 - progress);
    const panel = this.panelAt(swing.pose.pelvis);
    const out = panel?.normal ?? v(0,0,1);
    const offset = add(v(swing.limb === 'leftFoot' ? -.021 : .021, -.044, 0), scale(out, .033));
    this.bodySubstep({ ...swing.pose, pelvis: add(swing.pose.pelvis, scale(offset, sway)),
      pitch: swing.pose.pitch + sway * .052 }, .56);
    if (progress >= 1) this.swing = null;
  }

  private bodySubstep(target: Pose, fraction: number): void {
    const context = this.poseContext();
    for (const amount of [fraction, fraction / 2, fraction / 4]) {
      const candidate = boundedPose(blendPose(this.pose, target, amount), context.bounds, this.abilities.Flexibility);
      const result = checkPose(context, candidate);
      if (!result.feasible || LIMBS.some((id) => distance(result.rig.limbs[id].joint, this.rig.limbs[id].joint) > .045)) continue;
      this.acceptPose({ pose: candidate, rig: result.rig });
      return;
    }
  }

  private cooperationBalance(id: Limb, foot: Limb | undefined, pose: Pose, target: Vec3) {
    const points = limbMap((limb) => this.limbs[limb].point);
    points[id] = target;
    const rig = solveSkeleton(this.body, this.abilities, pose, points, this.rig, this.mass, this.panels);
    const contacts = this.supports().filter(({ limb }) => limb !== id && limb !== foot);
    return evaluateSupport({ rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts });
  }

  private pushCooperatively(motion: Motion, id: Limb, dt: number): boolean {
    const planned = motion.cooperation!;
    const foot = planned.pushFoot;
    const ground = this.limbs[foot].contact;
    if (!this.support || !ground || !this.limbs[planned.tensionFoot].contact || !this.limbs[planned.supportHand].contact) return false;
    const contacts = this.supports();
    const drive = cooperativeDrives(id, planned.direction, planned.charge, contacts, this.rig,
      this.support, this.profile, this.fatigue, this.cooperativeTraits, { pose: this.pose, target: motion.trajectories[0].to })
      .find(({ kind, pushFoot }) => kind === planned.kind && pushFoot === foot);
    if (!drive) return false;
    const before = this.pose;
    const beforeRig = this.rig;
    const speed = (motion.driveSpeed ?? 0) + drive.driveAcceleration * dt;
    const step = (speed + (motion.driveSpeed ?? 0)) / 2 * dt;
    const amount = clamp(step / Math.max(.001, COOP.maximumPelvisDrive * drive.output), .08, .64);
    for (const fraction of [1, .62, .35]) {
      const candidate = solvePoseTick({ ...this.poseContext(), requested: cooperativePose(before, drive, amount * fraction) });
      const delta = sub(candidate.pose.pelvis, before.pelvis);
      if (!candidate.feasible || dot(delta, drive.direction) < COOP.minimumStep * .24
        || candidate.rig.limbs[foot].reach <= beforeRig.limbs[foot].reach + .0003) continue;
      const frame = { rig: candidate.rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts,
        acceleration: scale(drive.direction, drive.driveAcceleration * fraction) };
      let load = evaluateSupport(frame);
      let pivot: Contact | null = null;
      if (drive.kind === 'Rotational' && !ground.footPivot && !ground.auxiliary) {
        const chain = candidate.rig.limbs[foot];
        const placed = placeContact(foot, { ...ground, style: 'sideEdge', footPivot: true }, this.body, sub(chain.end, chain.wrist));
        const sample = this.pivotContact(foot, placed, candidate.rig);
        if (sample) {
          const turned = evaluateSupport({ ...frame, contacts: contacts.map((item) => item.limb === foot ? { ...item, contact: sample } : item) });
          if (turned.limbs[foot].pressure > 0 && dot(turned.forces[foot], drive.direction) >= dot(load.forces[foot], drive.direction) * .98
            && turned.normalizedMoment <= load.normalizedMoment + .025 && turned.normalizedForce <= load.normalizedForce + .02) {
            pivot = sample;
            load = turned;
          }
        }
      }
      const leg = load.limbs[foot];
      if (!leg.cone || leg.pressure <= 0 || dot(leg.force, drive.direction) < length(load.gravity) * COOP.minimumReaction
        || load.normalizedForce > COOP.maxForceError || load.normalizedMoment > COOP.maxMomentError) continue;
      motion.driveSpeed = Math.max(0, dot(scale(delta, 1 / dt), drive.direction));
      motion.driveTicks = (motion.driveTicks ?? 0) + 1;
      motion.transferVelocity = scale(sub(candidate.rig.centerOfMass, beforeRig.centerOfMass), 1 / dt);
      motion.cooperation = drive;
      if (pivot) {
        this.limbs[foot].contact = pivot;
        this.supportDirty = true;
      }
      this.acceptPose(candidate);
      motion.driveWork ??= limbMap(() => 0);
      for (const { limb } of contacts) motion.driveWork[limb] += Math.max(0, dot(load.forces[limb], delta));
      motion.driveOutput = Math.max(motion.driveOutput ?? 0, drive.output * fraction);
      motion.driveHold = ground.hold.id;
      this.wholeBodyDrive?.samples.push({ time: this.time, reaction: leg.force, center: this.rig.centerOfMass, pelvis: this.pose.pelvis,
        shoulder: this.rig.limbs[id].root, footPoint: ground.point, turn: this.pose.turn ?? 0,
        forceError: load.normalizedForce, momentError: load.normalizedMoment, loads: limbMap((limb) => load.limbs[limb].ratio), core: load.core.ratio,
        tension: load.bodyTension.ratio, velocity: motion.transferVelocity, knees: limbMap((limb) => this.rig.limbs[limb].flex), pressure: leg.pressure,
        pivot: pivot?.placement?.footprint.angle });
      if (!motion.pushed) {
        motion.pushed = true;
        this.events.emit({ type: 'cooperative-drive', point: this.rig.centerOfMass, limb: id,
          otherLimb: foot, holdId: ground.hold.id, intensity: drive.output });
      }
      if (this.reachLevels) this.reachLevels.cooperation = drive;
      return true;
    }
    return false;
  }

  private settleDriveEnergy(motion: Motion): void {
    if (motion.driveSettled || !motion.driveWork || motion.driveOutput === undefined) return;
    motion.driveSettled = true;
    const points = (COOP.oneDriveCost + COOP.impulseCost * motion.driveOutput) * this.rulesAt(motion.driveHold).staminaCostMultiplier;
    const total = LIMBS.reduce((sum, limb) => sum + motion.driveWork![limb], 0);
    if (total <= 0) return;
    const shares = limbMap((limb) => motion.driveWork![limb] / total);
    this.actionEnergy.add('cooperate', points, shares, 1);
    if (this.wholeBodyDrive) this.wholeBodyDrive.energy = { points, shares };
  }

  private stepCharge(dt: number): void {
    const charge = this.charging;
    const coordinated = charge && chargedMode(charge.mode) && isHand(charge.limb);
    const begin = coordinated ? COOP.starts : CHARGE_ACTIONS.normal;
    if (charge && charge.amount > begin) {
      this.chargeBase ??= this.pose;
      const profile = actionProfile(charge.limb, charge.direction, charge.amount);
      const amount = ease(clamp01((charge.amount - begin) / (1 - begin)));
      const drive = coordinated && this.support && cooperativeDrives(charge.limb, charge.direction,
        charge.amount, this.supports(), this.rig, this.support, this.profile, this.fatigue, this.cooperativeTraits, { pose: this.chargeBase })[0];
      const depth = chargedMode(charge.mode) ? .53 : 1;
      this.bodySubstep(drive ? cooperativePreparation(this.chargeBase, drive, .35 + .65 * amount)
        : coilPose(this.chargeBase, charge.limb, profile, amount * depth), 1 - Math.exp(-18 * dt));
    } else if (this.chargeBase) {
      const settled = distance(this.pose.pelvis, this.chargeBase.pelvis) < .001
        && Math.abs(this.pose.pitch - this.chargeBase.pitch) + Math.abs(this.pose.lean - this.chargeBase.lean)
        + Math.abs((this.pose.turn ?? 0) - (this.chargeBase.turn ?? 0)) < .002;
      if (settled) this.chargeBase = null;
      else this.bodySubstep(this.chargeBase, 1 - Math.exp(-13 * dt));
    }
  }

  private stepGeometryMotion(motion: Motion, dt: number): void {
    if (motion.stage === 'Returning') { this.stepChargedReturn(motion, dt); return; }
    const trajectory = motion.trajectories[0];
    const { id, from, to, adjusting, contact } = trajectory;
    const profile = motion.profile;
    const burst = profile?.tier === 'burst';
    const charged = motion.charge !== undefined;
    const burstEvent = burst && !charged;
    const state = this.limbs[id];
    motion.elapsed += dt;
    if (motion.stage === 'Preparing') {
      if (motion.cooperation && !motion.ready) this.bodySubstep(cooperativePreparation(motion.start, motion.cooperation, .55), .40);
      else if (burst && !motion.ready) this.bodySubstep(coilPose(motion.start, id, profile, .82), .34);
      if (motion.elapsed + 1e-9 >= (burst && !motion.ready ? profile.prepare : POSE_STAGE.prepareSeconds)) {
        if (motion.cooperation) motion.stage = 'Driving';
        else this.startTransfer(motion, burstEvent);
      }
      return;
    }
    if (motion.stage === 'Driving') {
      const { pushFoot, releaseFoot, tensionFoot, supportHand } = motion.cooperation!;
      const ground = this.limbs[pushFoot].contact;
      if ((motion.driveTicks ?? 0) < COOP.driveTicks && (motion.driveAttempts ?? 0) < COOP.driveAttempts) {
        motion.driveAttempts = (motion.driveAttempts ?? 0) + 1;
        if (this.pushCooperatively(motion, id, dt) || motion.driveAttempts < COOP.driveAttempts) return;
      }
      const balance = this.cooperationBalance(id, releaseFoot, this.pose, this.rig.limbs[id].end);
      const valid = balance.normalizedForce <= COOP.maxForceError && balance.normalizedMoment <= COOP.maxMomentError;
      if (!motion.pushed || !ground || !this.limbs[tensionFoot].contact || !this.limbs[supportHand].contact || !valid) {
        const failure = valid ? 'PUSH_LIMIT' : 'SUPPORT_LIMIT';
        if (this.wholeBodyDrive) {
          this.wholeBodyDrive.failure = failure;
          this.wholeBodyDrive.failurePhase = motion.stage;
        }
        if (this.reachLevels) this.reachLevels.pushFailure = failure;
        if (motion.unassisted?.pose) {
          const fallback = motion.unassisted;
          motion.end = fallback.pose!;
          motion.assist = fallback.assist;
          Object.assign(trajectory, { to: fallback.target, contact: fallback.possibleContact, normal: fallback.normal,
            lipClearance: fallback.lipClearance, via: fallback.via });
          motion.pushed = false;
          motion.cooperation = undefined;
          this.startTransfer(motion, burstEvent);
        } else {
          this.reportReach(id, to, failure, this.rig, { phase: 'drive' });
          if (this.reachLevels) this.reachLevels.result = failure;
          this.lastReach = 'limited';
          this.say(reachMessages[failure], 'warn');
          this.motion = null;
        }
        return;
      }
      const exiting = releaseFoot && this.limbs[releaseFoot].contact;
      if (releaseFoot && exiting) {
        this.detach(releaseFoot);
        this.footRegrab[releaseFoot] = { hold: exiting.hold.id, until: this.time + STATIC_MOVE.footRegrabDelay };
        this.recordRelease(releaseFoot, 'push', exiting);
        this.events.emit({ type: 'push', point: exiting.point, limb: releaseFoot, holdId: exiting.hold.id, cause: 'push' });
        motion.released = releaseFoot;
        if (this.wholeBodyDrive) this.wholeBodyDrive.releaseTime = this.time;
        if (this.reachLevels) this.reachLevels.released = releaseFoot;
      }
      this.startTransfer(motion, burstEvent);
      return;
    }
    if (motion.stage === 'Contact') {
      motion.stage = 'Settling';
      motion.elapsed = 0;
      return;
    }
    if (motion.stage === 'Settling') {
      const settle = burst ? profile.settle : POSE_STAGE.settleSeconds;
      if (burst && motion.cushion) {
        const amount = Math.sin(Math.PI * clamp01(motion.elapsed / settle));
        const base = motion.cushion;
        const dip = profile.drive === 'hand' ? .026 : .019;
        this.bodySubstep({ ...base, pelvis: add(base.pelvis, v(0, -dip * amount, .012 * amount)),
          pitch: base.pitch - .06 * amount }, .65);
      }
      if (motion.elapsed + 1e-9 >= settle) this.motion = null;
      return;
    }
    const previousElapsed = Math.max(0, motion.elapsed - dt);
    const progress = clamp01(motion.elapsed / motion.duration);
    const rhythm = motion.pushed && motion.cooperation ? supportedTransfer(progress, motion.cooperation) : burst ? burstTravel(progress, profile) : null;
    const t = rhythm?.limb ?? (motion.transition === undefined ? ease(progress) : easedMotion(motion.elapsed, motion.duration, motion.transition));
    motion.stage = progress < 0.5 ? 'Moving' : 'Following';
    const target = reachPathPoint(from, to, t, adjusting, trajectory.normal, trajectory.lipClearance, trajectory.via);
    const follow = blendPose(motion.start, motion.end, rhythm?.body ?? t);
    const baseline = burst && rhythm && !motion.pushed ? burstFollow(follow, profile, rhythm.extension, charged ? .65 : 1) : follow;
    const carry = Math.sin(Math.PI * t);
    const drivePose = motion.pushed && motion.cooperation ? cooperativePose(baseline, motion.cooperation, carry * .5, 'transfer') : baseline;
    const requested = motion.transferVelocity && motion.pushed
      ? { ...drivePose, pelvis: add(drivePose.pelvis, scale(motion.transferVelocity, COOP.retainedVelocityTime * carry)) } : drivePose;
    const volume = adjusting && contact ? this.volumes.find((item) => item.id === contact.hold.id) : undefined;
    const sample = volume ? this.contactOn(volume, target, id) : null;
    const adjusted = sample && this.contactDecision(id, sample).kind !== 'blocked' ? sample : null;
    if (progress >= 1 && contact && !adjusting) {
      const tip = this.rig.limbs[id].end;
      const reading = !motion.pushed && motion.assist ? this.readContactAssist(id, 'ChargedStaticMove', tip,
        profile?.direction ?? v(), motion.speed ?? 0, null, contact.hold.id) : undefined;
      if (reading) this.contactAssist = reading;
      const landing = reading?.candidate ?? contact;
      const solve: ContactFit = (anchors, goals) => {
        const solved = solvePoseTick({ ...this.poseContext(anchors, goals), requested });
        this.poseReport = solved;
        return solved.feasible && (!charged || this.canDrive(id, solved.rig, motion.charge)) ? solved : null;
      };
      const gap = distance(tip, contact.point);
      const precision = performanceRating(readAbility(this.profile, 'Precision', { limb: id, action: 'charged-static' }), 'Precision');
      const control = clamp((this.cooperativeTraits.contactControl ?? 1) * (1 + .0025 * (precision - 60)), .75, 1.25);
      const timing = clamp(this.cooperativeTraits.deadpointTiming ?? 1, .75, 1.25);
      const cutoff = (.024 + .024 * performanceRating(this.profile.body.Coordination, 'Coordination') / 100) * control * timing
        / (1 + .30 * (motion.speed ?? 0) + .42 * length(this.centerVelocity));
      if (motion.pushed && this.reachLevels) this.reachLevels.captureGap = gap;
      const sameHold = this.volumes.find(({ id: holdId }) => holdId === contact.hold.id);
      const terminalSamples = sameHold ? contactsAtWorld([sameHold], id, tip, motion.pushed ? cutoff : STATIC_MOVE.dockGap) : [];
      const samples = [landing, ...(landing === contact ? [] : [contact]), ...terminalSamples];
      let fit: FittedContact | null = null;
      for (const [index, sample] of samples.entries()) {
        if ((motion.pushed && distance(tip, sample.point) > cutoff) || samples.slice(0, index).some(({ point }) => distance(point, sample.point) < .003)) continue;
        fit = this.fitContact(id, sample, solve);
        if (fit) break;
      }
      const velocity = this.lastAction?.limbVelocity ?? v();
      const approach = fit && motion.pushed ? unit(sub(fit.contact.point, this.rig.limbs[id].end), unit(velocity, v(0, 1))) : v();
      const impulse = motion.pushed ? scale(approach, this.body.weightKg * COOP.catchEffectiveMass
        * (.45 * Math.max(0, dot(this.centerVelocity, approach)) + .15 * length(velocity))) : v();
      const impact = fit && motion.pushed ? this.estimateImpact(id, fit.contact, fit.result.rig, impulse,
        fit.decision.kind === 'swap' ? fit.decision.replaced : undefined) : undefined;
      const impactRatio = impact?.limbs[id].ratio ?? 0;
      motion.catchRejected = !!fit && impactRatio > SUPPORT.impactReject;
      if (fit && impactRatio <= SUPPORT.impactReject && this.commitContact(fit, length(impulse))) {
        this.reportReach(id, fit.contact.point, null);
        this.confirmAssist(fit.contact === landing || distance(fit.contact.point, landing.point) < .001 ? reading : undefined);
        this.lastReach = 'attached';
        this.staticOutcome = 'Idle';
        this.say(`${LIMB_LABELS[id]}接触 ${fit.contact.hold.id}。`, 'ok');
        if (motion.pushed) {
          if (this.wholeBodyDrive) {
            this.wholeBodyDrive.end = reachFrame(this);
            this.wholeBodyDrive.catch = { time: this.time, point: fit.contact.point,
              holdId: fit.contact.hold.id, quality: fit.contact.quality, bodySpeed: length(this.centerVelocity), handSpeed: motion.speed ?? 0,
              force: impulse, ratio: impactRatio };
          }
          this.events.emit({ type: 'cooperative-catch', point: fit.contact.point, limb: id,
            holdId: fit.contact.hold.id, intensity: Math.max(motion.speed ?? 0, length(this.centerVelocity)) });
          const balance = motion.cooperation?.balance ?? 60;
          const damping = clamp(1 - (balance - 60) * .0024, .72, 1.14) / clamp(this.cooperativeTraits.inertiaControl ?? 1, .8, 1.25);
          this.dynamic?.resumeSupportedMotion(this.centerVelocity, this.yawVelocity * damping, fit.contact.point, this.angularVelocity * damping);
        }
        if (burstEvent) this.events.emit({ type: 'impact', point: fit.contact.point, limb: id, holdId: fit.contact.hold.id,
          intensity: length(this.lastAction?.limbVelocity ?? v()) });
        motion.cushion = this.pose;
        motion.stage = 'Contact';
        if (motion.pushed) this.motion = null;
        return;
      }
    }
    const context = this.poseContext(this.anchors(id), { [id]: adjusted?.point ?? target });
    const transfer = motion.pushed ? motion.cooperation : undefined;
    const freeLeg = transfer?.releaseFoot;
    let flagged: { limb: Limb; before: Vec3 } | undefined;
    if (transfer && freeLeg && !this.limbs[freeLeg].contact) {
      const before = this.rig.limbs[freeLeg].end;
      const choices = freeLegStyles({ pose: this.pose, rig: this.rig, id, goal: to, anchored: context.anchors,
        panel: this.panelAt(this.pose.pelvis), flexibility: this.abilities.Flexibility,
        coordination: this.profile.body.Coordination, balance: this.profile.body.Balance, swing: this.yawVelocity });
      const lever = flagLever(this.rig.centerOfMass, context.anchors, id);
      const safe = (point: Vec3) => !tracePanels(this.panels, before, point) && !traceHoldPath(this.volumes, before, point);
      const lateral = transfer.kind === 'Rotational' ? side(freeLeg) * (.016 + .019 * transfer.output) : side(freeLeg) * .008;
      const departure = add(before, add(scale(transfer.wallNormal, .025 * (1 - t)), add(scale(transfer.wallRight, lateral * carry), v(0, -.017 * (1 - t)))));
      const improves = (point: Vec3) => lever === null || (flagLever(add(this.rig.centerOfMass, scale(sub(point, before), .135)), context.anchors, id) ?? Infinity) <= lever + .004;
      const goal = choices.find(({ limb, point, style }) => limb === freeLeg && style !== 'wall' && improves(point) && safe(point)
        && (transfer.kind !== 'Rotational' || dot(sub(point, before), transfer.wallRight) * side(freeLeg) > .004))?.point;
      if (goal || safe(departure)) {
        context.goals[freeLeg] = goal ?? departure;
        flagged = { limb: freeLeg, before };
      }
    }
    if (burst && rhythm && motion.freeStart) for (const other of LIMBS) {
      const start = motion.freeStart[other];
      if (!start) continue;
      const { x, y } = profile.direction;
      context.free[other] = add(start, scale(v(-x * .08, -y * .048, .075), rhythm.extension));
    }
    let result = solvePoseTick({ ...context, requested, candidateLimit: flagged ? 10 : undefined });
    if (!result.feasible && flagged) {
      delete context.goals[flagged.limb];
      flagged = undefined;
      result = solvePoseTick({ ...context, requested });
    }
    if (!result.feasible && motion.avoidance?.obstacle) {
      result = solvePoseTick({ ...context, requested, preference: this.combinedPreference(this.bypassPreference(id, target, motion.avoidance.obstacle)) });
    }
    if (charged && !adjusting && !result.feasible) {
      const before = this.rig.limbs[id].end;
      for (const fraction of [1, .5, .25, .125]) {
        const elapsed = previousElapsed + dt * fraction;
        const clock = clamp01(elapsed / motion.duration);
        const travel = motion.pushed && motion.cooperation ? supportedTransfer(clock, motion.cooperation).limb : burst ? burstTravel(clock, profile).limb
          : motion.transition === undefined ? ease(clock) : easedMotion(elapsed, motion.duration, motion.transition);
        const goal = reachPathPoint(from, to, travel, false, trajectory.normal, trajectory.lipClearance, trajectory.via);
        const panel = this.panelAt(goal, contact?.hold.wallRegion) ?? this.inputPanel(id);
        const delta = sub(goal, before);
        const follow = { ...this.pose, pelvis: add(this.pose.pelvis, v(delta.x * .34, delta.y * .47, delta.z * .38)),
          lean: clamp(this.pose.lean - delta.x * .17, -.34, .34),
          pitch: mix(this.pose.pitch, clamp(rad((panel?.segment.angle ?? this.wallAngle) * .54), -.12, .85), .12) };
        const anchors = this.anchors(id);
        const trial = { ...this.poseContext(anchors, { [id]: goal }), candidateLimit: 14 };
        for (const turn of [0, Math.sign(delta.x || 1) * 5, -Math.sign(delta.x || 1) * 5]) {
          const tested = solvePoseTick({ ...trial, requested: { ...follow, turn: (follow.turn ?? 0) + rad(turn) } });
          if (!tested.feasible || !this.canDrive(id, tested.rig, motion.charge)) continue;
          result = tested;
          motion.elapsed = elapsed;
          break;
        }
        if (result.feasible) break;
      }
      if (!result.feasible) {
        motion.blockedTime = (motion.blockedTime ?? 0) + dt;
        this.poseReport = result;
        if (motion.blockedTime < COOP.maximumSetbacks) { motion.elapsed = previousElapsed; return; }
      } else motion.blockedTime = 0;
    }
    this.poseReport = result;
    const drive = !charged || this.canDrive(id, result.rig, motion.charge);
    if (result.feasible && drive) {
      const held = adjusted && this.adjustedContact(id, adjusted, result.rig);
      if (held) state.contact = held;
      if (!adjusting || held) this.acceptPose(result);
      if (flagged && this.wholeBodyDrive && motion.cooperation) {
        const foot = this.rig.limbs[flagged.limb].end;
        const comparison = this.wholeBodyDrive.start.limbs[flagged.limb].end;
        const lateral = dot(sub(foot, comparison), motion.cooperation.wallRight) * side(flagged.limb);
        if (distance(foot, flagged.before) > .002 && lateral > (this.wholeBodyDrive.flag?.side ?? -Infinity)) {
          const { limb: flagLimb, before: flagStart } = flagged;
          const endpoints = limbMap((limb) => limb === flagLimb ? flagStart : this.rig.limbs[limb].end);
          const neutral = solveSkeleton(this.body, this.abilities, this.pose, endpoints, this.rig, this.mass, this.panels);
          this.wholeBodyDrive.flag = { limb: flagLimb, point: foot, before: flagLever(neutral.centerOfMass, context.anchors, id),
            after: flagLever(this.rig.centerOfMass, context.anchors, id), side: lateral };
        }
      }
    }
    if (motion.elapsed < motion.duration && (motion.blockedTime ?? 0) < COOP.maximumSetbacks) return;
    if (progress >= 1 && motion.pushed && contact && result.feasible && drive && (motion.blockedTime ?? 0) < COOP.maximumSetbacks) {
      motion.blockedTime = (motion.blockedTime ?? 0) + dt;
      return;
    }
    const reached = result.feasible && distance(this.rig.limbs[id].end, to) <= POSE_STAGE.contactTolerance;
    if (!adjusting) { state.contact = null; this.qualityFeedback.depart(id); }
    state.phase = state.contact ? 'Attached' : 'Free';
    state.point = state.contact?.point ?? this.rig.limbs[id].end;
    this.staticOutcome = state.contact ? 'Idle' : 'FreeLimb';
    this.lastReach = !reached ? 'limited' : state.contact ? 'attached' : trajectory.goal === 'grip' ? 'miss' : 'free';
    const failure = !result.feasible ? this.reachFailure(id, to, result) : !drive || motion.catchRejected ? 'STRENGTH_LIMIT'
      : this.lastReach === 'miss' || adjusting && !reached ? 'CONTACT_INVALID' : null;
    this.reportReach(id, to, failure, result.rig, { result, impact: motion.catchRejected,
      phase: motion.catchRejected || failure === 'CONTACT_INVALID' ? 'catch' : failure === 'STRENGTH_LIMIT' ? 'drive' : 'path' });
    if (failure) this.trackContact(id, 'failure', motion.catchRejected ? 'charged-impact' : failure, contact ?? undefined);
    if (this.reachLevels) this.reachLevels.result = failure;
    if (this.wholeBodyDrive && failure) {
      this.wholeBodyDrive.failure = failure;
      this.wholeBodyDrive.failurePhase = motion.catchRejected || failure === 'CONTACT_INVALID' ? 'Contact' : motion.stage;
    }
    const messages: Record<ReachOutcome, string> = {
      attached: `${LIMB_LABELS[id]}接触 ${state.contact?.hold.id}。`,
      free: `${LIMB_LABELS[id]}移至自由位置，可作为配重。`,
      miss: `${LIMB_LABELS[id]}未碰到所瞄准的岩点，保留自由姿态。`,
      limited: `${LIMB_LABELS[id]}${result.obstacleId ? `受 ${result.obstacleId} 阻挡` : '动作受限'}，停在最后可行位置。`,
    };
    this.say(failure && this.lastReach === 'limited' ? reachMessages[failure] : messages[this.lastReach],
      this.lastReach === 'attached' ? 'ok' : this.lastReach === 'free' ? 'info' : 'warn');
    if (state.contact && reached) {
      this.contactFeedback(id, state.contact, adjusting, trajectory.before);
      if (burstEvent) this.events.emit({ type: 'impact', point: state.contact.point, limb: id, holdId: state.contact.hold.id,
        intensity: length(this.lastAction?.limbVelocity ?? v()) });
    }
    if (failure && !adjusting && motion.recovery && Object.keys(motion.recovery.pins).length) {
      this.beginChargedReturn(motion, failure);
      return;
    }
    motion.cushion = this.pose;
    motion.stage = 'Contact';
  }

  private beginChargedReturn(motion: Motion, reason: string): void {
    const recovery = motion.recovery!;
    this.finishMotionEnergy(motion);
    // The last frame may have been accepted in the same tick as the failure.
    recovery.index = recovery.frames.length - (recovery.frames.at(-1)?.rig === this.rig ? 2 : 1);
    motion.stage = 'Returning';
    motion.elapsed = 0;
    this.chargedResolution = { state: 'Returning', reason, restored: [] };
    if (!this.canReturnCharged()) this.endChargedReturn(motion, false);
  }

  private canReturnCharged(): boolean {
    const actual = this.supports();
    if (!actual.length) return false;
    const load = this.supportReading(actual);
    return describeSupportReserve(load, actual).staticEquilibriumFeasible
      && actual.every(({ limb }) => this.limbs[limb].instability < STABILITY.max);
  }

  private stepChargedReturn(motion: Motion, dt: number): void {
    const recovery = motion.recovery!;
    motion.elapsed += dt;
    if (!this.canReturnCharged() || motion.elapsed >= CHARGED_RETURN.seconds || recovery.stalled >= CHARGED_RETURN.stalledTicks) {
      this.endChargedReturn(motion, false);
      return;
    }
    const pending = LIMBS.filter((id) => recovery.pins[id] && !this.limbs[id].contact);
    const frame = recovery.frames[recovery.index];
    if (frame && pending.length) {
      const fixed = this.anchors();
      const goals: Targets = {};
      for (const id of pending) {
        const from = this.rig.limbs[id].end, to = frame.rig.limbs[id].end;
        if (!tracePanels(this.panels, from, to) && !traceHoldPath(this.volumes, from, to)) goals[id] = to;
      }
      const solved = solvePoseTick({ ...this.poseContext(fixed, goals), requested: frame.pose, candidateLimit: 12 });
      if (Object.keys(goals).length && solved.feasible && pending.every((id) => !goals[id] || this.canDrive(id, solved.rig))) {
        this.acceptPose(solved);
        recovery.index--;
        recovery.stalled = Object.keys(goals).length === pending.length ? 0 : recovery.stalled + 1;
      } else recovery.stalled++;
    }
    // A foot can be re-established before the hand. Every former pin has to pass ordinary placement again.
    for (const id of [...pending.filter((id) => !isHand(id)), ...pending.filter(isHand)]) {
      const pin = recovery.pins[id]!;
      const from = this.rig.limbs[id].end;
      const volume = this.volumes.find(({ id }) => id === pin.hold.id);
      if (distance(pin.point, from) > CHARGED_RETURN.attachGap || !pin.auxiliary && (!volume
        || !contactsAtWorld([volume], id, pin.point, POSE_STAGE.contactTolerance).some((contact) =>
          distance(contact.point, pin.point) <= POSE_STAGE.contactTolerance && contact.surfaceId === pin.surfaceId && contact.volumeSurface?.id === pin.volumeSurface?.id))) continue;
      const fit = this.fitContact(id, pin, (fixed, goals) => {
        const path = reachPathObstacle(this.volumes, from, pin.point, false, pin.normal, this.panels);
        if (path) return null;
        const result = solvePoseTick({ ...this.poseContext(fixed, goals), requested: this.pose, candidateLimit: 12 });
        return result.feasible && this.canDrive(id, result.rig) ? result : null;
      }, false);
      if (fit && this.commitContact(fit, 0, pin)) {
        this.footRegrab[id] = null;
        this.chargedResolution!.restored.push(id);
      }
    }
    const restored = LIMBS.every((id) => !recovery.pins[id] || this.limbs[id].contact?.hold.id === recovery.pins[id]!.hold.id
      && distance(this.limbs[id].contact!.point, recovery.pins[id]!.point) <= POSE_STAGE.contactTolerance);
    if (restored || recovery.index < 0) this.endChargedReturn(motion, restored);
  }

  private endChargedReturn(motion: Motion, restored: boolean): void {
    const recovery = motion.recovery!;
    const resolution = this.chargedResolution ??= { state: 'Returning', reason: '动作时间超限', restored: [] };
    const limb = motion.trajectories[0].id;
    this.motion = null;
    this.staticOutcome = this.limbs[limb].contact ? 'Idle' : 'FreeLimb';
    if (restored) { resolution.state = 'Recovered'; this.say('已回到原支点。', 'info'); return; }
    const retained = motion.elapsed > 0 ? this.centerVelocity : recovery.velocity;
    const hit = this.actionFailure?.hit;
    const normal = hit?.normal;
    const velocity = normal ? sub(retained, scale(normal, Math.min(0, dot(retained, normal)))) : retained;
    this.reconcileSupport(velocity);
    const contacts = this.supports();
    if (!contacts.length) {
      this.dynamic!.loseSupport(velocity, motion.elapsed > 0 ? this.angularVelocity : recovery.angular,
        motion.elapsed > 0 ? this.yawVelocity : recovery.yaw);
      resolution.state = 'Falling';
      return;
    }
    const load = this.supportReading(contacts);
    this.dynamic!.resumeSupportedMotion(velocity, motion.elapsed > 0 ? this.yawVelocity : recovery.yaw,
      (contacts.find(({ limb }) => isHand(limb)) ?? contacts[0]).contact.point,
      motion.elapsed > 0 ? this.angularVelocity : recovery.angular);
    this.dynamic!.feetReleased();
    if (!describeSupportReserve(load, contacts).staticEquilibriumFeasible) {
      this.dynamic!.reactToSupport(load, 1 / CLOCK.stepsPerSecond, this.profile.body.Balance, this.profile.body.Core);
    }
    resolution.state = this.bodyState === 'Unstable' ? 'Unstable' : this.bodyState === 'Swinging' ? 'Swinging'
      : this.bodyState === 'RelaxedHang' ? 'Hanging' : 'Supported';
  }

  private startTransfer(motion: Motion, burst: boolean): void {
    this.settleDriveEnergy(motion);
    const { id, adjusting } = motion.trajectories[0];
    const state = this.limbs[id];
    motion.start = this.pose;
    motion.stage = 'Detaching';
    motion.elapsed = 0;
    state.phase = adjusting ? 'Adjusting' : 'Moving';
    if (!adjusting && state.contact) {
      this.trackContact(id, 'cleared', 'charged-departure', state.contact);
      this.supportDirty = true;
      state.contact = null;
      this.qualityFeedback.depart(id);
    }
    if (burst) this.events.emit({ type: isHand(id) ? 'burst' : 'push', point: this.rig.limbs[id].end, limb: id });
    else if (motion.charge !== undefined && isHand(id) && !motion.pushed)
      this.events.emit({ type: 'effort-light', point: state.point, limb: id, intensity: motion.charge });
  }

  private supports(): Support[] {
    return currentSupports(this.limbs);
  }

  private supportReading(contacts: Support[]): SupportSnapshot {
    return evaluateSupport({ rig: this.rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts });
  }

  remainingSupport(id: Limb) {
    const contacts = this.supports().filter(({ limb }) => limb !== id);
    const frame = { rig: this.rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts };
    const load = this.supportReading(contacts);
    const reserve = evaluateSupportReserve(frame, load);
    return { ...reserve, state: assessSupport(load, contacts).state, contacts: contacts.map(({ limb, contact }) => ({ limb, hold: contact.hold.id,
      point: contact.point, force: load.limbs[limb].force, grip: load.limbs[limb].gripRatio, muscle: load.limbs[limb].muscleRatio })),
      footOnly: independentFootSupport(load, contacts, this.rig.centerOfMass) };
  }

  private readonly fatigueGrowth = (limb: Limb) => {
    const contact = this.limbs[limb].contact;
    return fatigueAccumulation(readAbility(this.profile, 'FatigueResistance', { limb, action: 'energy',
      holdType: contact?.hold.type, gripMode: contact?.placement?.gripMode }));
  };

  private spendEnergy(id: Limb, amount: number): number {
    const state = this.limbs[id];
    const multiplier = amount > 0 ? this.rulesAt(state.contact?.hold.id).staminaCostMultiplier : 1;
    const paid = spend(state, amount * multiplier, this.fatigueGrowth(id));
    this.sustainedEnergySpent[id] += paid;
    return paid;
  }

  private stepSupport(dt: number, driven: boolean): void {
    const dynamic = this.dynamic;
    if (!this.numericSupport || !dynamic) return;
    this.reconcileSupport();
    const moving = driven || dynamic.stage === 'Moving' || ['Swinging', 'Airborne', 'Falling'].includes(this.bodyState)
      || this.bodyState === 'Unstable' && dynamic.caughtDyno && length(dynamic.velocity) > .22;
    const contacts = this.supports();
    const airborne = !contacts.length && moving;
    const velocity = driven ? this.centerVelocity : dynamic.velocity;
    const change = scale(sub(velocity, this.previousBodyVelocity), 1 / dt);
    const acceleration = airborne ? v(0, -9.81) : moving ? scale(unit(change, v()), Math.min(length(change), 13) * .5) : undefined;
    const angularAcceleration = moving ? clamp((this.angularVelocity - this.previousAngularVelocity) / dt, -8, 8) * .5 : 0;
    const yawAcceleration = moving ? clamp((this.yawVelocity - this.previousYawVelocity) / dt, -8, 8) * .5 : 0;
    this.previousBodyVelocity = velocity;
    this.previousAngularVelocity = this.angularVelocity;
    this.previousYawVelocity = this.yawVelocity;
    this.loads = this.computeLoads(undefined, acceleration, angularAcceleration, yawAcceleration);
    const load = this.support!;

    const previousFatigue = limbMap((id) => fatigueLevel(this.limbs[id].stamina));
    this.actionEnergy.flush(this.limbs, this.fatigueGrowth);
    const exhausted = limbMap((id) => isHand(id) && this.limbs[id].stamina <= 0);
    for (const id of LIMBS) {
      const state = this.limbs[id];
      const item = load.limbs[id];
      const context = { limb: id, action: 'energy' as const, holdType: state.contact?.hold.type, gripMode: state.contact?.placement?.gripMode };
      const Endurance = readAbility(this.profile, 'Endurance', context);
      const Recovery = readAbility(this.profile, 'Recovery', context);
      state.staminaChangeRate = this.phase === 'Ground' || this.bodyState === 'Landed' ? 0
        : staminaRate(id, item.ratio, Endurance, Recovery, state.stamina, state.contact ? this.wall.steadyHandDrainScale : 1);
      this.spendEnergy(id, -state.staminaChangeRate * dt);
      const prior = state.instability;
      state.instability = localInstability(prior, item.ratio, dt);
      const point = this.rig.limbs[id].end;
      if (previousFatigue[id] !== fatigueLevel(state.stamina)) this.events.emit({ type: 'FatigueLevel', limb: id, point, intensity: 1 - state.stamina / ENERGY.max });
      if (prior < STABILITY.response && state.instability >= STABILITY.response) this.events.emit({ type: 'LimbOverload', limb: id, point, intensity: item.ratio });
    }

    // Use the post-spend capacity in the same physics tick when a hand reaches exhaustion.
    if (contacts.some(({ limb }) => isHand(limb) && (exhausted[limb] || this.limbs[limb].stamina <= 0))) {
      this.loads = this.computeLoads(undefined, acceleration, angularAcceleration, yawAcceleration);
    }
    this.unstable = contacts.length ? bodyInstability(this.unstable, this.support!, dt, moving) : 0;
    for (let count = 0; count < LIMBS.length; count++) {
      const current = this.support!;
      const hard = !moving && Math.max(current.normalizedForce, current.normalizedMoment) >= STABILITY.unstable;
      let released = false;
      for (const { limb, contact } of this.supports()) {
        const chain = this.rig.limbs[limb];
        const failure = contactFailure(current.limbs[limb], contact, chain.end, chain.valid, this.limbs[limb].instability, hard,
          exhausted[limb] || isHand(limb) && this.limbs[limb].stamina <= 0);
        if (!failure) continue;
        this.releaseSupport(limb, failure);
        this.reconcileSupport();
        released = true;
        break;
      }
      if (!released) break;
    }

    this.reconcileSupport(undefined, true);
    const remaining = this.supports(), current = this.support!;
    const tensionFoot = [...current.bodyTension.feet].sort((a, b) => current.limbs[b].ratio - current.limbs[a].ratio)[0];
    let tension = 0;
    if (tensionFoot && !dynamic.busy) {
      tension = Math.max(0, current.bodyTension.ratio - 1);
      this.tensionTime = Math.max(0, this.tensionTime + dt * (tension > 0 ? 1 : -2));
      if (this.tensionTime >= .15) {
        this.tensionTime = 0;
        this.releaseSupport(tensionFoot, 'tension');
        this.reconcileSupport();
        dynamic.reactToSupport(this.support!, dt, this.profile.body.Balance, this.profile.body.Core);
        return;
      }
    } else this.tensionTime = 0;
    if (remaining.length && this.unstable >= STABILITY.max && !dynamic.busy) {
      const score = ({ limb, contact }: Support) => supportReleaseScore(current.limbs[limb], current, contact, this.rig.centerOfMass);
      const victim = remaining.reduce((a, b) => score(a) >= score(b) ? a : b);
      this.releaseSupport(victim.limb, 'body-balance');
      this.reconcileSupport();
      this.unstable *= .40;
      return;
    }
    if (remaining.length && (this.unstable >= STABILITY.response || this.tensionTime > 0) && !dynamic.busy) {
      dynamic.reactToSupport(current, dt, this.profile.body.Balance, this.profile.body.Core, tension);
    }
  }

  private releaseSupport(limb: Limb, cause: ContactFailure): void {
    this.releasePreparedPosture('support-lost');
    const reason = FAILURE_LABELS[cause];
    this.lastSupportRelease = { limb, cause, reason };
    const load = this.support?.limbs[limb];
    this.supportFailure = { limb, kind: classifySupportLoss(cause), time: this.time, phase: 'support', evidence: 'physical',
      upstream: cause, ...(load && this.support ? { load: { grip: load.gripRatio, muscle: load.muscleRatio,
        core: this.support.core.ratio, force: this.support.normalizedForce, torque: this.support.normalizedMoment } } : {}) };
    this.dynamic!.releaseFromLoad(limb, cause);
    if (this.motion?.recovery) delete this.motion.recovery.pins[limb];
    if (this.motion?.trajectories.some(({ id }) => id === limb)) {
      this.finishMotionEnergy(this.motion);
      for (const { id } of this.motion.trajectories) {
        this.limbs[id].phase = this.limbs[id].contact ? 'Attached' : 'Free';
        this.limbs[id].point = this.rig.limbs[id].end;
      }
      this.motion = null;
    }
    this.say(`${LIMB_LABELS[limb]} · ${reason}，接触已解除。`, 'warn');
    this.loads = this.computeLoads({});
    if (!isHand(limb)) this.dynamic!.feetReleased();
  }

  recordRelease(limb: Limb, cause: Simulation['supportCascade'][number]['cause'], sample = this.limbs[limb].contact): void {
    this.supportCascade = [...this.supportCascade.slice(-7), { limb, cause }];
    if (cause === 'constraint' || cause === 'impact' || cause === 'load') {
      this.supportFailure = { limb, kind: cause === 'impact' ? 'ContactOverload' : 'SupportLost', time: this.time,
        phase: 'support', evidence: 'physical', target: sample?.point, upstream: cause };
    }
    this.trackContact(limb, 'cleared', cause, sample ?? undefined);
  }

  reconcileSupport(inherited?: Vec3, recheckFeet = false): void {
    if (!this.numericSupport || !this.dynamic) return;
    const contactsChanged = this.supportDirty;
    if (!contactsChanged) {
      if (!recheckFeet || !this.supports().length || this.supports().some(({ limb }) => isHand(limb))) return;
    } else this.loads = this.computeLoads({});
    this.supportDirty = false;
    for (let i = 0; i < 2; i++) {
      const feet = this.supports();
      // Recheck standing under gravity as posture changes, without overwriting the live inertial load.
      const check = independentFootSupport(recheckFeet && i === 0 ? this.supportReading(feet) : this.support!, feet, this.rig.centerOfMass);
      if (check) this.footSupportCheck = check;
      if (!check || check.feasible || !contactsChanged && i === 0 && check.hasStandingPressure) break;
      const lift = ({ limb }: Support) => this.support!.limbs[limb].force.y;
      this.releaseSupport(feet.reduce((a, b) => lift(a) <= lift(b) ? a : b).limb, 'foot-only');
    }
    this.supportDirty = false;
    if (!this.supports().length && !this.dynamic.busy && !['Falling', 'Airborne', 'Landed', 'Failed'].includes(this.bodyState)) {
      // With no pins, DynamicMove.moving is true by definition. Use the motion owner before the loss.
      const momentum = inherited ?? (this.bodyState !== 'Supported' && !this.motion ? this.dynamic.velocity : this.velocity);
      const angular = this.angularVelocity, yaw = this.yawVelocity;
      this.ceaseRouteInput();
      this.dynamic.loseSupport(momentum, angular, yaw);
    }
  }

  private computeLoads(previous = this.loads?.warm ?? {}, acceleration?: Vec3, angularAcceleration?: number, yawAcceleration?: number): LoadSnapshot {
    if (this.numericSupport) {
      const contacts = this.supports();
      const load = evaluateSupport({ rig: this.rig, body: this.body, profile: this.profile, fatigue: this.fatigue, contacts, previous, acceleration, angularAcceleration, yawAcceleration,
        brakingEffort: acceleration ? this.dynamic?.brakingEffort : undefined });
      this.support = load;
      for (const id of LIMBS) this.limbs[id].loadRatio = load.limbs[id].ratio;
      const result = assessSupport(load, contacts);
      this.supportState = result.state;
      this.supportReason = result.reason;
      return load;
    }
    if (this.geometryOnly) return this.loads ?? inactiveLoads();
    return evaluateLoads(this.pose, this.rig, wallGravity(this.body.weightKg, this.wallAngle), this.body, this.abilities, this.limbs,
      this.supports(), previous, this.profile);
  }

  private refreshRig(): void {
    const targets = limbMap((id) => this.limbs[id].contact?.point ?? this.limbs[id].point);
    this.rig = solveSkeleton(this.body, this.abilities, this.pose, targets, this.rig, this.mass, this.panels);
  }

  private depthTarget(): number {
    const panel = this.panelAt(this.pose.pelvis);
    if (panel) {
      const local = panel.local(this.pose.pelvis);
      return panel.at({ ...local, z: this.manualDepth ?? clamp(local.z, POSE.minDepth, POSE.maxDepth) }).z;
    }
    if (this.manualDepth !== null) return this.manualDepth;
    if (this.geometryOnly) return depthPreference(this.pose.pelvis, this.wallAngle, Object.values(this.anchors()), this.manualDepth);
    const angleFactor = Math.sin(rad(this.wallAngle));
    const support = this.supports();
    const contactDepth = support.length ? support.reduce((sum, item) => sum + item.contact.point.z, 0) / support.length - 0.08 : 0;
    const fatigue = 1 - LIMBS.reduce((sum, id) => sum + this.limbs[id].stamina, 0) / (LIMBS.length * ENERGY.max);
    const core = (60 - this.abilities.Core) / 60;
    const free = LIMBS.reduce((sum, id) => sum + (this.limbs[id].contact ? 0 : (this.rig.limbs[id].end.z + Math.abs(this.rig.limbs[id].end.x - this.pose.pelvis.x) * 0.32)), 0);
    const away = POSE.depthBase + angleFactor * POSE.depthAngle + core * POSE.depthCore + contactDepth
      + fatigue * POSE.depthFatigue + free * POSE.depthFree + length(this.momentum) / this.body.weightKg * POSE.depthInertia;
    return clamp(away, POSE.minDepth, POSE.maxDepth);
  }

  private relaxDepth(): void {
    const pitch = -Math.sin(rad(this.wallAngle)) * rad(POSE.pitchOnOverhang);
    const requested = { ...this.pose, pitch: mix(this.pose.pitch, pitch, POSE.depthSpring), pelvis: { ...this.pose.pelvis, z: mix(this.pose.pelvis.z, this.depthTarget(), POSE.depthSpring) } };
    if (Math.abs(requested.pelvis.z - this.pose.pelvis.z) < 0.00002 && Math.abs(requested.pitch - this.pose.pitch) < 0.00002) return;
    this.pose = limitPose(this.pose, requested, this.body, this.abilities, this.anchors()).pose;
  }

  private stepMotion(dt: number): void {
    const motion = this.motion!;
    motion.elapsed += dt;
    const progress = clamp01(motion.elapsed / motion.duration);
    const blendValue = motion.transition === undefined ? ease(progress) : easedMotion(motion.elapsed, motion.duration, motion.transition);
    const targets = this.anchors();
    for (const trajectory of motion.trajectories) delete targets[trajectory.id];
    const candidatePose = limitPose(this.pose, blendPose(motion.start, motion.end, blendValue), this.body, this.abilities, targets).pose;
    const adjusted: { id: Limb; contact: Contact }[] = [];
    for (const trajectory of motion.trajectories) {
      const { id } = trajectory;
      const state = this.limbs[id];
      const point = blend(trajectory.from, trajectory.to, blendValue);
      if (!trajectory.adjusting) { state.point = point; continue; }
      const hold = trajectory.contact?.hold;
      const sample = hold ? contactsAt([hold], id, point)[0] : null;
      const contact = sample && this.adjustedContact(id, sample, this.rig);
      if (contact) adjusted.push({ id, contact });
    }
    const nextAnchors = this.anchors();
    for (const item of adjusted) nextAnchors[item.id] = item.contact.point;
    if (legalPose(candidatePose, this.body, this.abilities, nextAnchors)) {
      for (const { id, contact } of adjusted) {
        this.limbs[id].contact = contact;
        this.limbs[id].point = contact.point;
      }
      this.pose = candidatePose;
    }
    if (progress < 1) return;
    const outcomes: string[] = [];
    const confirmed: { trajectory: Trajectory; contact: Contact; match?: Limb }[] = [];
    let level: typeof this.notice.level = 'ok';
    for (const trajectory of motion.trajectories) {
      const { id, contact, to, impulse } = trajectory;
      const state = this.limbs[id];
      const solution = solveLimb(chainFor(this.body, this.abilities, this.pose, id), to);
      const requested = contact && placeContact(id, contact, this.body, sub(contact.point, solution.wrist));
      const decision = requested ? this.contactDecision(id, requested) : null;
      const placed = decision && (decision.kind === 'match' || decision.kind === 'attach') ? decision.partial ?? requested : null;
      const attached = placed && solution.valid && distance(solution.end, placed.point) < POSE.positionTolerance;
      if (!attached && trajectory.adjusting && state.contact) {
        state.phase = 'Attached';
        outcomes.push(`${LIMB_LABELS[id]}微调受限，保留当前有效接触`);
        level = 'warn';
        continue;
      }
      state.contact = attached ? placed : null;
      state.point = solution.end;
      state.phase = attached ? 'Attached' : 'Free';
      state.impulse = impulse;
      state.strain *= 0.5;
      if (attached) confirmed.push({ trajectory, contact: placed, match: decision?.kind === 'match' ? decision.peer : undefined });
      outcomes.push(attached ? `${LIMB_LABELS[id]}接触 ${placed.hold.id}，位置质量 ${Math.round(placed.quality * 100)}%` : `${LIMB_LABELS[id]}未接触岩点，现可作为自由配重`);
      if (!attached && level === 'ok') level = 'info';
    }
    this.say(`${outcomes.join('，')}。`, level);
    this.motion = null;
    if (!confirmed.length) return;
    this.refreshRig();
    this.loads = this.computeLoads({});
    for (const { trajectory, contact, match } of confirmed) {
      if (match && !trajectory.adjusting) this.events.emit({ type: isHand(trajectory.id) ? 'HandMatch' : 'FootMatch',
        limb: trajectory.id, otherLimb: match, point: contact.point, holdId: contact.hold.id, quality: contact.quality });
      this.contactFeedback(trajectory.id, contact, trajectory.adjusting, trajectory.before);
    }
  }

  private detach(id: Limb): void {
    const state = this.limbs[id];
    if (state.contact) this.supportDirty = true;
    state.point = this.rig.limbs[id].end;
    state.contact = null;
    this.qualityFeedback.depart(id);
    state.phase = 'Free';
    state.strain = 0;
    state.slipTime = 0;
    state.impulse = 0;
    state.instability = 0;
    state.resting = false;
  }

  private stepFall(dt: number): void {
    this.airTime += dt;
    const fall = v(0, -LOAD.impactGravity);
    const offset = scale(this.velocity, dt);
    this.velocity = add(this.velocity, scale(fall, dt));
    this.momentum = scale(this.velocity, this.body.weightKg);
    const next = add(this.pose.pelvis, offset);
    const lean = this.pose.lean * Math.exp(-dt * 0.24);
    this.angularVelocity = (lean - this.pose.lean) / dt;
    this.pose = { pelvis: v(next.x, Math.max(LOAD.floor, next.y), Math.max(POSE.minDepth, next.z)), lean, pitch: this.pose.pitch };
    for (const id of LIMBS) this.limbs[id].point = add(this.limbs[id].point, offset);
    this.refreshRig();
    this.loads = this.computeLoads({});
    if (next.y <= LOAD.floor || next.z > LOAD.fallDepth) {
      this.phase = 'Ground';
      this.velocity = v();
      this.angularVelocity = 0;
      this.momentum = v();
      this.say('本次尝试结束。重置后可继续测试。', 'warn');
    }
  }
}

const RIGID_CONTACT_EPSILON = 1e-7;

function inactiveLoads(): LoadSnapshot {
  return { forces: limbMap(() => v()), residualForce: v(), residualMoment: v(), forceError: 0, momentError: 0,
    normalizedForce: 0, normalizedMoment: 0, warm: {}, gravity: v(), stability: 0, externalMagnitude: 0, tension: 0,
    limbs: limbMap(() => ({ force: v(), demand: 0, capacity: 0, ratio: 0, muscle: 0, positionQuality: 0, directionQuality: 0,
      fatigueFactor: 0, jointFactor: 0, holdQuality: 0, preferredDirection: null, actualDirection: null, angleErrorDeg: null })) };
}

function easedMotion(elapsed: number, duration: number, transition: number): number {
  const span = clamp(transition, 0, duration / 2);
  const t = clamp(elapsed, 0, duration);
  if (span === 0) return t / duration;
  const area = duration - span;
  if (t < span) return t * t / (2 * span * area);
  if (t > duration - span) return 1 - (duration - t) ** 2 / (2 * span * area);
  return (t - span / 2) / area;
}
