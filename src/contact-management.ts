import { distance } from './math.ts';
import type { Vec2 } from './math.ts';
import { isHand, LIMBS } from './model.ts';
import type { Contact, Hold, Limb, LimbMap } from './model.ts';

export const CONTACT_MANAGEMENT = {
  footprint: { hand: { x: .034, y: .027 }, foot: { x: .031, y: .026 } },
  surfaceDepthScale: .85, positionEpsilon: .001, swapInitialClearance: .049, swapTravel: .105, swapSeconds: .16,
};

export type OccupiedContact = {
  limb: Limb; contact: Contact; footprint: Readonly<Vec2>; mode: string;
};
export type ContactDecision = { kind: 'attach' | 'match'; peer?: Limb } | { kind: 'swap'; replaced: Limb }
  | { kind: 'blocked'; reason: 'occupied' | 'invalid' };

export function contactCapacity(hold: Readonly<Hold>) {
  const config = hold.contactCapacity;
  const allowMatch = config?.allowMatch ?? hold.match;
  const maxHandContacts = !hold.hands ? 0 : config?.maxHandContacts ?? (allowMatch ? 2 : 1);
  const maxFootContacts = !hold.feet ? 0 : config?.maxFootContacts ?? (allowMatch ? 2 : 1);
  const maxTotalContacts = config?.maxTotalContacts ?? (allowMatch ? maxHandContacts + maxFootContacts : 1);
  return { allowMatch, allowSwap: config?.allowSwap ?? true, maxHandContacts, maxFootContacts, maxTotalContacts,
    footprint: config?.footprint };
}

function record(limb: Limb, contact: Contact): OccupiedContact {
  const type = isHand(limb) ? 'hand' : 'foot';
  return { limb, contact, footprint: contactCapacity(contact.hold).footprint?.[type] ?? CONTACT_MANAGEMENT.footprint[type],
    mode: contact.style ?? contact.hold.support?.[type]?.mode ?? (type === 'hand' ? 'grip' : 'toe') };
}

export function occupiedContacts(contacts: Partial<LimbMap<Contact | null>>, holdId?: string): OccupiedContact[] {
  return LIMBS.flatMap((limb) => {
    const contact = contacts[limb];
    return contact && (holdId === undefined || contact.hold.id === holdId) ? [record(limb, contact)] : [];
  });
}

function overlaps(a: OccupiedContact, b: OccupiedContact): boolean {
  const { footprint: p, contact: first } = a;
  const { footprint: q, contact: second } = b;
  if (distance(first.point, second.point) < CONTACT_MANAGEMENT.positionEpsilon) return true;
  if (!first.surfaceLocal || !second.surfaceLocal) return distance(first.point, second.point) < Math.min(p.x + q.x, p.y + q.y);
  const { x, y, z } = first.surfaceLocal;
  const other = second.surfaceLocal;
  const depth = Math.min(p.y + q.y, p.x + q.x) * CONTACT_MANAGEMENT.surfaceDepthScale;
  return Math.hypot((x - other.x) / (p.x + q.x), (y - other.y) / (p.y + q.y), (z - other.z) / depth) < 1;
}

export function decideContact(limb: Limb, contact: Contact, occupied: readonly OccupiedContact[], swap: boolean, established = false): ContactDecision {
  const policy = contactCapacity(contact.hold);
  const sameKind = (other: Limb) => isHand(limb) === isHand(other);
  const maxKind = isHand(limb) ? policy.maxHandContacts : policy.maxFootContacts;
  if (contact.hold.onRoute === false || maxKind <= 0 || policy.maxTotalContacts <= 0 || !Number.isFinite(contact.quality)
    || (!established && (contact.quality <= 0 || !(isHand(limb) ? contact.hold.grip > 0 : contact.hold.step > 0)))) return { kind: 'blocked', reason: 'invalid' };
  const incoming = record(limb, contact);
  const others = occupied.filter((item) => item.limb !== limb && item.contact.hold.id === contact.hold.id);
  const fits = (remaining: readonly OccupiedContact[]) => (policy.allowMatch || !remaining.length)
    && remaining.length < policy.maxTotalContacts && remaining.filter((item) => sameKind(item.limb)).length < maxKind
    && remaining.every((item) => !overlaps(item, incoming));
  if (fits(others)) {
    const peer = others.find((item) => sameKind(item.limb));
    return peer ? { kind: 'match', peer: peer.limb } : { kind: 'attach' };
  }
  if (swap && policy.allowSwap) {
    const replacement = others.find((item) => sameKind(item.limb) && fits(others.filter(({ limb }) => limb !== item.limb)));
    if (replacement) return { kind: 'swap', replaced: replacement.limb };
  }
  return { kind: 'blocked', reason: 'occupied' };
}
