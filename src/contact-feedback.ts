import type { ClimbEvents } from './climb-events.ts';
import { isHand, limbMap } from './model.ts';
import type { Contact, Limb } from './model.ts';

export const CONTACT_FEEDBACK = { perfect: .95, good: .90, improvement: .025, hysteresis: .012, cooldown: .42, ringMs: 410, labelMs: 800 };
export type ContactFeedbackMode = 'both' | 'ring' | 'text';
export type ContactQualityGrade = 'Perfect' | 'Good';

export function contactQualityGrade(quality: number): ContactQualityGrade | null {
  return quality >= CONTACT_FEEDBACK.perfect ? 'Perfect' : quality >= CONTACT_FEEDBACK.good ? 'Good' : null;
}

export function contactFeedbackLabel(grade: ContactQualityGrade, limb: Limb): string {
  return grade.toUpperCase() + (isHand(limb) ? ' GRIP' : ' FOOT');
}

export class ContactFeedback {
  private history = limbMap(() => new Map<string, number>());

  private readonly events: ClimbEvents;

  constructor(events: ClimbEvents) { this.events = events; }

  reset(): void { this.history = limbMap(() => new Map()); }

  confirm(limb: Limb, contact: Contact, time: number, before?: Contact): void {
    const grade = contactQualityGrade(contact.quality);
    if (!grade) return;
    const { hysteresis, improvement, cooldown, perfect, good } = CONTACT_FEEDBACK;
    if (before?.hold.id === contact.hold.id
      && (contact.quality - before.quality + 1e-9 < improvement || before.quality > (grade === 'Perfect' ? perfect : good) - hysteresis)) return;
    const signs = this.history[limb];
    if (time - (signs.get(contact.hold.id) ?? -Infinity) < cooldown) return;
    signs.set(contact.hold.id, time);
    this.events.emit({ type: grade === 'Perfect' ? 'ContactPerfect' : 'ContactGood', limb,
      holdId: contact.hold.id, point: contact.point, quality: contact.quality });
  }
}
