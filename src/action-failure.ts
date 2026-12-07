import type { BodyCollision } from './body-collision.ts';
import type { ContactFailure } from './stability.ts';
import type { ReachFailure } from './simulation.ts';
import type { Limb } from './model.ts';
import type { Vec3 } from './math.ts';

export type ActionFailureKind = 'OutOfReach' | 'JointLimit' | 'BodyCollision' | 'PathBlocked' | 'InvalidContact'
  | 'ContactOverload' | 'MuscleOverload' | 'CoreOverload' | 'InsufficientDrive' | 'SupportLost' | 'SolverNotConverged';

export type ActionFailure = {
  kind: ActionFailureKind; limb: Limb; time: number;
  phase: 'target' | 'path' | 'drive' | 'catch' | 'support' | 'recovery';
  evidence: 'current-pose' | 'physical' | 'bounded-search';
  target?: Vec3; hit?: BodyCollision; obstacle?: string; blockedPoint?: Vec3;
  distance?: number; maximum?: number; endpointFeasible?: boolean; candidates?: number;
  load?: { grip: number; muscle: number; core: number; force: number; torque: number };
  upstream: string;
};

export const failureHint: Record<ActionFailureKind, string> = {
  OutOfReach: '当前姿态够不到这个位置。', JointLimit: '关节转不到这个方向。',
  BodyCollision: '身体碰到障碍。', PathBlocked: '这条路径被挡住了。', InvalidContact: '这里无法抓牢或踩稳。',
  ContactOverload: '岩点承受不住这次受力。', MuscleOverload: '当前力量不足。', CoreOverload: '身体张力不足。',
  InsufficientDrive: '当前支点无法继续发力。', SupportLost: '原有支撑失效。', SolverNotConverged: '暂时找不到可行姿态。',
};

export function classifyReach(failure: ReachFailure, hit?: BodyCollision, path = false, endpointFeasible?: boolean): ActionFailureKind {
  if (failure === 'BLOCKED') return hit ? 'BodyCollision' : path && endpointFeasible === true ? 'PathBlocked' : 'SolverNotConverged';
  const kinds: Record<Exclude<ReachFailure, 'BLOCKED'>, ActionFailureKind> = {
    REACH_LIMIT: 'OutOfReach', JOINT_LIMIT: 'JointLimit', POSE_LIMIT: 'SolverNotConverged',
    SUPPORT_LIMIT: 'SolverNotConverged', STRENGTH_LIMIT: 'MuscleOverload', PUSH_LIMIT: 'InsufficientDrive',
    CONTACT_INVALID: 'InvalidContact', INPUT_DIRECTION: 'InvalidContact',
  };
  return kinds[failure];
}

export function classifySupportLoss(cause: ContactFailure): ActionFailureKind {
  if (cause === 'grip-overload') return 'ContactOverload';
  if (cause === 'muscle-overload') return 'MuscleOverload';
  if (cause === 'tension') return 'CoreOverload';
  return 'SupportLost';
}
