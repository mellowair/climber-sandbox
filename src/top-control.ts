import { POSE_STAGE, STABILITY } from './config.ts';
import { inGripArea } from './contact-regions.ts';
import { decideContact, occupiedContacts } from './contact-management.ts';
import { localPoint } from './holds.ts';
import { distance, length } from './math.ts';
import type { Simulation } from './simulation.ts';

export const TOP_CONTROL = { seconds: 1, speed: .42, angularSpeed: 1.2, sustainedRatio: 1.24 };
const hands = ['leftHand', 'rightHand'] as const;
export type TopProgress = ReturnType<typeof topProgress>;

export function topProgress(sim: Simulation) {
  const { top, finishHoldIds } = sim.wall;
  const ids = top ? [top.holdId] : finishHoldIds;
  const requiredHands = top?.requiredHands ?? 2;
  const duration = top?.controlSeconds ?? TOP_CONTROL.seconds;
  const seconds = Number.isFinite(duration) && duration > 0 ? duration : TOP_CONTROL.seconds;
  const attached = hands.filter((id) => ids.includes(sim.limbs[id].contact?.hold.id ?? ''));
  const holdId = top?.holdId ?? (attached.length ? sim.limbs[attached[0]].contact!.hold.id : undefined);
  const held = attached.filter((id) => sim.limbs[id].contact!.hold.id === holdId);
  const result = { holdId, hands: held, seconds, reason: '' };
  if (!ids.length) return { ...result, reason: '本训练场未设置结束点' };
  if (held.length < requiredHands) return { ...result, reason: requiredHands === 2 ? '等待双手控制结束点' : '等待抓住结束点' };
  const contacts = occupiedContacts(Object.fromEntries(held.map((id) => [id, sim.limbs[id].contact])), holdId, sim.body);
  const panel = sim.holdVolumes.find(({ id }) => id === holdId)?.panel;
  if (contacts.some(({ limb, contact }) => {
    const state = sim.limbs[limb], chain = sim.rig.limbs[limb];
    return state.phase !== 'Attached' || state.stamina <= 0 || contact.quality <= 0 || !chain.valid
      || distance(chain.end, contact.point) > POSE_STAGE.contactTolerance
      || (top?.region && !inGripArea(localPoint(contact.hold, panel?.local(contact.point) ?? contact.point), top.region))
      || decideContact(limb, contact, contacts, false, true, sim.body).kind === 'blocked';
  })) return { ...result, reason: '结束点接触无效或抓区被占用' };
  if (sim.phase !== 'Climbing' || !['Supported', 'Swinging', 'RelaxedHang'].includes(sim.bodyState)
    || length(sim.centerVelocity) > (top?.maximumSpeed ?? TOP_CONTROL.speed)
    || Math.abs(sim.angularVelocity) > (top?.maximumAngularSpeed ?? TOP_CONTROL.angularSpeed)) {
    return { ...result, reason: '等待身体稳定' };
  }
  const support = sim.support;
  if (support && (sim.supportState === 'Unstable' || sim.unstable >= STABILITY.response
    || Math.max(support.core.ratio, ...held.map((id) => support.limbs[id].ratio)) > (top?.maximumLoadRatio ?? TOP_CONTROL.sustainedRatio))) {
    return { ...result, reason: sim.supportReason || '结束点支撑失衡' };
  }
  const minimumDynos = sim.rulesAt(holdId).minimumDynos;
  if (sim.routeDynos < minimumDynos) return { ...result, reason: `线路要求至少 ${minimumDynos} 次有支撑发力的 Dyno` };
  return result;
}
