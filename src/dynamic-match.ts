import { sharingSamples } from './contact-assist.ts';
import { contactCapacity, decideContact, occupiedContacts } from './contact-management.ts';
import { DYNAMIC, DYNO } from './dynamic-config.ts';
import { barrier } from './dynamic-pose.ts';
import { performanceRating } from './growth.ts';
import { add, blend, clamp, clamp01, distance, scale, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { limbMap } from './model.ts';
import type { Contact, Limb } from './model.ts';
import type { Simulation } from './simulation.ts';
import { readAbility } from './support-profile.ts';

type Hand = Extract<Limb, 'leftHand' | 'rightHand'>;

export function matchWindow(sim: Simulation, hand: Hand, target: Contact): number {
  const context = { limb: hand, action: 'dynamic-match' as const, holdType: target.hold.type };
  const focus = performanceRating(readAbility(sim.profile, 'Focus', context), 'Focus');
  return DYNO.matchWindow * clamp(.70 + .005 * focus, .70, 1.40)
    * DYNO.matchWindowScale * sim.rulesAt(target.hold.id).matchWindowMultiplier;
}

export function matchHandSpeed(sim: Simulation, hand: Hand, target: Contact): number {
  const coordination = performanceRating(readAbility(sim.profile, 'Coordination',
    { limb: hand, action: 'dynamic-match', holdType: target.hold.type }), 'Coordination');
  return DYNO.matchReach * clamp(.70 + coordination * .005, .70, 1.40)
    * (.60 + .40 * clamp01(sim.fatigue[hand]));
}

export function predictMatch(sim: Simulation, primary: Hand, hand: Hand, target: Contact,
  velocity: Vec3, horizon: number, pinned: boolean, retained?: Contact) {
  const limit = contactCapacity(target.hold);
  if (!limit.allowMatch || limit.maxHandContacts < 2 || limit.maxTotalContacts < 2) return { reason: '目标点不支持双手' };
  const volume = sim.holdVolumes.find(({ id }) => id === target.hold.id);
  if (volume?.hold.onRoute === false) return { reason: '其他线路的岩点' };
  if (!volume || horizon <= 0) return { reason: '没有剩余抓点时间' };
  const chain = sim.rig.limbs[hand];
  const initial = sim.limbs[hand].contact;
  const pin = sim.limbs[primary].contact;
  const reserve = pin?.hold.id === target.hold.id ? pin : target;
  const peers = occupiedContacts(limbMap((id) => id === primary ? reserve : sim.limbs[id].contact), target.hold.id, sim.body);
  const search = clamp(Math.max(target.hold.size.x, target.hold.size.y) * 1.3, DYNO.matchSearch, .38);
  const speed = matchHandSpeed(sim, hand, target);
  const near = sim.findContact(hand, chain.end, false, undefined, DYNO.matchSearch, target.hold.id, true);
  const samples = [...(near ? [near] : []), ...sharingSamples(volume, hand, reserve.point, search)];
  const wall = volume.normal;
  const forecast = [0, .18, .37, .58, .78, 1].map((portion) => {
    const t = horizon * portion;
    const coast = scale(velocity, t * (pinned ? .6 : 1));
    return { t, offset: pinned ? coast : add(coast, v(0, -.5 * DYNAMIC.gravity * t * t)) };
  });
  const candidates = samples
    .filter((sample) => distance(sample.point, reserve.point) > .018)
    .map((sample) => ({ sample, score: distance(chain.end, sample.point)
      + (retained ? .14 * distance(retained.point, sample.point) : 0) }))
    .sort((a, b) => a.score - b.score);
  for (const { sample, score } of candidates) {
    if (score > speed * horizon + .14) continue;
    const decision = decideContact(hand, sample, peers, false, false, sim.body);
    if (decision.kind !== 'attach' && decision.kind !== 'match') continue;
    const legal = sim.contactDecision(hand, sample, false);
    if (legal.kind === 'blocked') continue;
    const possible = forecast.some(({ t, offset }) => distance(add(chain.root, offset), sample.point)
      <= chain.maxReach + (pinned ? Math.min(.21, .72 * t) : .025)
      && distance(add(chain.end, offset), sample.point) <= speed * (horizon - t * .45) + DYNO.matchGap);
    if (!possible) continue;
    const lift = Math.min(.14, speed * horizon * .26);
    const from = initial ? add(chain.end, scale(initial.normal ?? initial.wallNormal ?? wall, .032)) : chain.end;
    const outside = add(blend(from, sample.point, .5), scale(wall, lift));
    const blocked = barrier(sim, from, sample.point);
    if (blocked && blocked !== target.hold.id && (barrier(sim, from, outside) || barrier(sim, outside, sample.point))) continue;
    return { candidate: decision.partial ?? sample, reason: '' };
  }
  return { reason: '另一只手暂无可达的独立抓握区' };
}
