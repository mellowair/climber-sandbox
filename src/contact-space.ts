import { hasContactSurface } from './contact-surfaces.ts';
import { contactPlacement } from './contact-fit.ts';
import { contactPriority, decideContact, placementOverlaps } from './contact-management.ts';
import type { ContactConflict, OccupiedContact } from './contact-management.ts';
import { panelContact, wallPoint } from './holds.ts';
import { sub, v } from './math.ts';
import type { Vec3 } from './math.ts';
import type { Body, Limb } from './model.ts';
import type { HoldVolume } from './route-geometry.ts';

export function inspectContactSpace(volume: HoldVolume, limb: Limb, body: Body, wrist: Vec3, occupied: readonly OccupiedContact[]) {
  const { hold } = volume;
  const peers = occupied.filter((item) => item.limb !== limb && item.contact.hold.id === hold.id);
  const cols = 19, rows = 15;
  const cellArea = 4 * hold.size.x * hold.size.y / (cols * rows);
  let samples = 0, space = 0, matches = 0, partialMatches = 0, swaps = 0, maxFit = 0;
  const conflicts: Partial<Record<ContactConflict, number>> = {};
  if (!hasContactSurface(hold, limb)) {
    return { area: 0, remaining: 0, matches, partialMatches, swaps, maxFit, conflicts: { invalid: 1 } };
  }
  for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) {
    const xy = v(hold.size.x * (2 * (x + .5) / cols - 1), hold.size.y * (2 * (y + .5) / rows - 1));
    const sample = panelContact(volume, wallPoint(hold, xy), limb);
    if (!sample) continue;
    samples++;
    const contact = { ...sample, placement: contactPlacement(limb, sample, body, sub(sample.point, wrist)) };
    const { footprint, fit, reason } = contact.placement;
    maxFit = Math.max(fit, maxFit);
    if (!reason && !peers.some((peer) => placementOverlaps(peer, { limb, contact, footprint, fit, mode: footprint.mode }))) space++;
    const action = decideContact(limb, contact, peers, true, false, body);
    if (action.kind === 'match' || action.kind === 'attach' && peers.length) {
      if (contactPriority(action, contact) === 1) partialMatches++;
      else matches++;
    }
    if (action.kind === 'swap') swaps++;
    if (action.kind === 'blocked') conflicts[action.reason] = (conflicts[action.reason] ?? 0) + 1;
  }
  return { area: samples * cellArea, remaining: space * cellArea, matches, partialMatches, swaps, maxFit, conflicts };
}
