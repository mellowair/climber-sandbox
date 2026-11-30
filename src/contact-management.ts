import { DEFAULT_BODY } from './config.ts';
import { contactPlacement, contactSpaceOverlaps } from './contact-fit.ts';
import { isHand, LIMBS } from './model.ts';
import type { Body, Contact, ContactFootprint, Hold, Limb, LimbMap } from './model.ts';

export const CONTACT_MANAGEMENT = {
  swapInitialClearance: .049, swapTravel: .105, swapSeconds: .16,
};

export type OccupiedContact = {
  limb: Limb; contact: Contact; footprint: ContactFootprint; fit: number; mode: string;
};
export type ContactConflict = 'occupied' | 'capacity' | 'geometry' | 'region' | 'limb' | 'invalid';
export const contactConflictText: Record<ContactConflict, string> = {
  occupied: '接触占用重叠', capacity: '岩点接触容量已满', geometry: '手脚尺寸与接触面不适配',
  region: '有效接触区放不下当前接触', limb: '肢体末端发生碰撞或无法退让', invalid: '岩点不支持该接触',
};
export type ContactDecision = { kind: 'attach' | 'match'; peer?: Limb } | { kind: 'swap'; replaced: Limb }
  | { kind: 'blocked'; reason: ContactConflict };

export function contactCapacity(hold: Readonly<Hold>) {
  const config = hold.contactCapacity;
  const allowMatch = config?.allowMatch ?? hold.match;
  const maxHandContacts = !hold.hands ? 0 : config?.maxHandContacts ?? (allowMatch ? 2 : 1);
  const maxFootContacts = !hold.feet ? 0 : config?.maxFootContacts ?? (allowMatch ? 2 : 1);
  const maxTotalContacts = config?.maxTotalContacts ?? (allowMatch ? maxHandContacts + maxFootContacts : 1);
  return { allowMatch, allowSwap: config?.allowSwap ?? true, maxHandContacts, maxFootContacts, maxTotalContacts,
    footprint: config?.footprint };
}

function record(limb: Limb, contact: Contact, body: Body): OccupiedContact {
  const placement = contact.placement ?? contactPlacement(limb, contact, body);
  return { limb, contact, footprint: placement.footprint, fit: placement.fit, mode: placement.footprint.mode };
}

export function occupiedContacts(contacts: Partial<LimbMap<Contact | null>>, holdId?: string, body = DEFAULT_BODY): OccupiedContact[] {
  return LIMBS.flatMap((limb) => {
    const contact = contacts[limb];
    return contact && (holdId === undefined || contact.hold.id === holdId) ? [record(limb, contact, body)] : [];
  });
}

export function placementOverlaps(first: OccupiedContact, second: OccupiedContact): boolean {
  return contactSpaceOverlaps(first.contact, first.footprint, second.contact, second.footprint);
}

export function decideContact(limb: Limb, contact: Contact, occupied: readonly OccupiedContact[], swap: boolean, established = false, body = DEFAULT_BODY): ContactDecision {
  const policy = contactCapacity(contact.hold);
  const sameKind = (other: Limb) => isHand(limb) === isHand(other);
  const maxKind = isHand(limb) ? policy.maxHandContacts : policy.maxFootContacts;
  if (contact.hold.onRoute === false || maxKind <= 0 || policy.maxTotalContacts <= 0 || !Number.isFinite(contact.quality)
    || (!established && (contact.quality <= 0 || !(isHand(limb) ? contact.hold.grip > 0 : contact.hold.step > 0)))) return { kind: 'blocked', reason: 'invalid' };
  const placement = contact.placement ?? contactPlacement(limb, contact, body);
  if (placement.reason) return { kind: 'blocked', reason: placement.reason };
  const incoming = record(limb, { ...contact, placement }, body);
  const others = occupied.filter((item) => item.limb !== limb && item.contact.hold.id === contact.hold.id);
  const conflict = (remaining: readonly OccupiedContact[]): ContactConflict | undefined => {
    if ((!policy.allowMatch && remaining.length) || remaining.length >= policy.maxTotalContacts
      || remaining.filter((item) => sameKind(item.limb)).length >= maxKind) return 'capacity';
    if (remaining.some((item) => placementOverlaps(item, incoming))) return 'occupied';
  };
  const blocked = conflict(others);
  if (!blocked) {
    const peer = others.find((item) => sameKind(item.limb));
    return peer ? { kind: 'match', peer: peer.limb } : { kind: 'attach' };
  }
  if (swap && policy.allowSwap) {
    const replacement = others.find((item) => sameKind(item.limb) && !conflict(others.filter(({ limb }) => limb !== item.limb)));
    if (replacement) return { kind: 'swap', replaced: replacement.limb };
  }
  return { kind: 'blocked', reason: blocked };
}
