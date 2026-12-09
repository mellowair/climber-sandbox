import type { ClimbEvents } from './climb-events.ts';
import { angleBetween, clamp01, length, rad, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap } from './model.ts';
import type { Contact, HoldType, Limb } from './model.ts';

export const CONTACT_FEEDBACK = { perfect: .95, good: .90, improvement: .025, hysteresis: .012, cooldown: .42, ringMs: 410, labelMs: 800 };
export const PERFECT_GRACE = { seconds: .20, hysteresis: .12, deliberate: .58, residual: .28 };
export const PERFECT_GEOMETRY: Record<HoldType, { angle: number; distance: number }> = {
  Jug: { angle: 99, distance: .030 }, Crimp: { angle: 52, distance: .008 }, Sloper: { angle: 35, distance: .018 },
  Pinch: { angle: 56, distance: .016 }, Pocket: { angle: 51, distance: .010 }, Edge: { angle: 61, distance: .017 },
  Foothold: { angle: 55, distance: .017 }, Macro: { angle: 46, distance: .022 }, Volume: { angle: 61, distance: .024 },
};
export type ContactFeedbackMode = 'both' | 'ring' | 'text';
export type ContactQualityGrade = 'Perfect' | 'Good';

export type ContactTechnique = ReturnType<typeof contactTechnique>;
export function contactTechnique(limb: Limb, contact: Contact, approach?: Vec3, reaction?: Vec3) {
  const { angle, distance } = PERFECT_GEOMETRY[contact.hold.type];
  const preferred = contact.preferredWorldDirection ?? contact.hold.preferredDirection;
  const authored = contact.allowedWorldDirections;
  const measured = !!reaction && length(reaction) > .01;
  const loadDirection = measured ? unit(reaction!) : unit(preferred, v(0, 1));
  const reference = authored?.length ? authored : [preferred];
  const directionAngle = Math.min(...reference.map((axis) => angleBetween(axis, loadDirection)));
  const angleLimit = rad(Math.min(angle + (isHand(limb) ? 0 : 17), Math.max(1, contact.hold.toleranceDeg)));
  const orientationAngle = contact.entry && approach ? angleBetween(approach, contact.entry.direction) : 0;
  const entryLimit = contact.entry ? rad(Math.max(1, contact.entry.angleDeg)) : Math.PI;
  const style = contact.placement?.footprint.mode ?? contact.style;
  const padAngle = contact.placement?.footprint.angle;
  const orientation = contact.entry ? clamp01(1 - .4 * (orientationAngle / entryLimit) ** 2)
    : (style === 'sloper' || style === 'pinch') && padAngle !== undefined ? .76 + .24 * Math.abs(Math.sin(padAngle)) : 1;
  const direction = clamp01(1 - .5 * (directionAngle / angleLimit) ** 2);
  const contactValid = !contact.auxiliary && !contact.placement?.reason && orientationAngle <= entryLimit + 1e-8;
  const positionQuality = clamp01(contact.quality);
  const positionPerfect = positionQuality >= CONTACT_FEEDBACK.perfect && (contact.optimalDistance ?? 0) <= distance;
  const gripPerfect = contactValid && positionPerfect && orientation >= .67 && directionAngle <= angleLimit;
  const reason = gripPerfect ? null : !contactValid ? 'invalid-contact' : !positionPerfect ? 'position'
    : orientation < .67 ? 'entry-orientation' : 'force-direction';
  const grade: ContactQualityGrade | null = gripPerfect ? 'Perfect'
    : contactValid && positionQuality >= CONTACT_FEEDBACK.good ? 'Good' : null;
  return { contactValid, positionQuality, geometryFit: contact.placement?.fit ?? 1, coverage: contact.placement?.coverage ?? 1,
    gripOrientationQuality: orientation, directionQuality: direction, directionAngle, angleLimit, loadDirection,
    directionSource: measured ? 'reaction' : 'predicted', positionPerfect, gripPerfect, reason, grade };
}

export function contactQualityGrade(quality: number): ContactQualityGrade | null {
  return quality >= CONTACT_FEEDBACK.perfect ? 'Perfect' : quality >= CONTACT_FEEDBACK.good ? 'Good' : null;
}

export function contactFeedbackLabel(grade: ContactQualityGrade, limb: Limb): string {
  return grade.toUpperCase() + (isHand(limb) ? ' GRIP' : ' FOOT');
}

export class ContactFeedback {
  private history = limbMap(() => new Map<string, number>());
  private contacts = limbMap<{ hold: string; grade: ContactQualityGrade | null } | null>(() => null);
  private grace = limbMap<{ until: number; residualUntil: number } | null>(() => null);

  private readonly events: ClimbEvents;

  constructor(events: ClimbEvents) { this.events = events; }

  reset(): void {
    this.history = limbMap(() => new Map());
    this.contacts = limbMap(() => null);
    this.grace = limbMap(() => null);
  }

  depart(limb: Limb): void { this.contacts[limb] = this.grace[limb] = null; }
  clearInput(limb: Limb): void { this.grace[limb] = null; }
  remaining(limb: Limb, time: number): number { return Math.max(0, (this.grace[limb]?.until ?? 0) - time); }

  protects(limb: Limb, magnitude: number, time: number): boolean {
    const grace = this.grace[limb];
    if (!grace) return false;
    if (magnitude >= PERFECT_GRACE.deliberate || time >= grace.residualUntil
      || time >= grace.until && magnitude >= PERFECT_GRACE.residual) { this.clearInput(limb); return false; }
    return true;
  }

  confirm(limb: Limb, contact: Contact, time: number, before?: Contact, reading = contactTechnique(limb, contact)): void {
    const { grade } = reading;
    const previous = this.contacts[limb];
    const same = previous?.hold === contact.hold.id;
    if (!same || grade !== 'Perfect') this.grace[limb] = null;
    const renewed = !same || previous.grade !== 'Perfect';
    if (grade === 'Perfect' && renewed) this.grace[limb] = { until: time + PERFECT_GRACE.seconds, residualUntil: time + PERFECT_GRACE.seconds + PERFECT_GRACE.hysteresis };
    this.contacts[limb] = { hold: contact.hold.id, grade };
    if (!grade) return;
    const { hysteresis, improvement, cooldown, perfect, good } = CONTACT_FEEDBACK;
    if (!(grade === 'Perfect' && renewed) && before?.hold.id === contact.hold.id
      && (contact.quality - before.quality + 1e-9 < improvement || before.quality > (grade === 'Perfect' ? perfect : good) - hysteresis)) return;
    const signs = this.history[limb];
    if (time - (signs.get(contact.hold.id) ?? -Infinity) < cooldown) return;
    signs.set(contact.hold.id, time);
    this.events.emit({ type: grade === 'Perfect' ? 'ContactPerfect' : 'ContactGood', limb,
      holdId: contact.hold.id, point: contact.point, quality: contact.quality });
  }
}
