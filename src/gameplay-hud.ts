import { ENERGY, STABILITY } from './config.ts';
import { actionTier } from './climb-motion.ts';
import type { DynamicMove } from './dynamic-move.ts';
import { fatigueLevel } from './energy.ts';
import type { InputController } from './input.ts';
import { LIMBS, limbMap } from './model.ts';
import type { Limb, LimbMap, LimbState } from './model.ts';
import { LIMB_LABELS } from './simulation.ts';

function flag(node: HTMLElement, key: string, value: string): void {
  if (node.dataset[key] !== value) node.dataset[key] = value;
}

export function hudStyle(node: HTMLElement, key: string, value: string): void {
  if (node.style.getPropertyValue(key) !== value) node.style.setProperty(key, value);
}

const contactEffects = { attachMs: 180, detachMs: 170, warnAt: STABILITY.response, recoverAt: STABILITY.response / 2 };
type ContactDisplay = { hold: string | null; warning: boolean; changedUntil: number; effect: 'attach' | 'detach' | '' };

export class GameplayHUD {
  readonly limbs;
  private matchEnd = 0;
  private matchPhase = '';
  private contacts = limbMap<ContactDisplay>(() => ({ hold: null, warning: false, changedUntil: 0, effect: '' }));

  constructor(buttons: HTMLButtonElement[], privateNodes: {
    stick: HTMLElement; dyno: HTMLElement; charge: HTMLElement; match: HTMLButtonElement; matchLabel: HTMLElement;
  }) {
    this.nodes = privateNodes;
    this.limbs = limbMap((id) => {
      const button = buttons.find((element) => element.dataset.limb === id)!;
      const glow = document.createElement('i');
      glow.className = 'limb-contact-glow';
      glow.setAttribute('aria-hidden', 'true');
      button.prepend(glow);
      const bar = document.createElement('i');
      bar.className = 'limb-stamina';
      bar.setAttribute('aria-hidden', 'true');
      button.append(bar);
      return { button, bar };
    });
  }

  private readonly nodes;

  resetContacts(states: LimbMap<LimbState>): void {
    this.contacts = limbMap((id) => ({ hold: states[id].contact?.hold.id ?? null, warning: false, changedUntil: 0, effect: '' }));
    this.syncContacts(states, 0);
  }

  syncContacts(states: LimbMap<LimbState>, now: number): void {
    for (const id of LIMBS) {
      const state = states[id], previous = this.contacts[id], { button } = this.limbs[id];
      const hold = state.contact?.hold.id ?? null;
      if (previous.hold !== hold) {
        previous.hold = hold;
        previous.effect = hold ? 'attach' : 'detach';
        previous.changedUntil = now + (hold ? contactEffects.attachMs : contactEffects.detachMs);
        previous.warning = false;
      }
      if (now >= previous.changedUntil) previous.effect = '';
      previous.warning = !!hold && (state.phase === 'Slipping' ||
        state.instability >= (previous.warning ? contactEffects.recoverAt : contactEffects.warnAt));
      const phase = hold ? previous.warning ? 'slipping' : 'attached' : previous.effect === 'detach' ? 'detached'
        : state.phase === 'Moving' ? 'moving' : 'free';
      flag(button, 'contactState', phase);
      flag(button, 'contactEffect', previous.effect);
      flag(button, 'supported', String(hold !== null));
      const contactLabel = hold ? previous.warning ? '接触失稳' : '已接触' : '自由';
      const label = `${LIMB_LABELS[id]} · ${contactLabel} · 体力 ${Math.round(state.stamina)} / ${Math.round(state.maxStamina)}`;
      if (button.title !== label) { button.title = label; button.setAttribute('aria-label', label); }
    }
  }

  energy(id: Limb, state: LimbState): void {
    const { button, bar } = this.limbs[id];
    flag(button, 'fatigue', fatigueLevel(state.stamina));
    hudStyle(bar, '--stamina', `${Math.round(state.stamina / ENERGY.max * 100)}%`);
    hudStyle(bar, '--recoverable', `${Math.round(state.maxStamina / ENERGY.max * 100)}%`);
  }

  input(input: InputController, now: number): void {
    const { stick, charge, dyno } = this.nodes;
    const active = input.activeLimb;
    const charging = input.charging;
    const ready = input.dynamicReady;
    const progress = charging ? input.chargeProgress(now) : 0;
    for (const id of LIMBS) {
      const { button } = this.limbs[id];
      const selected = id === input.selected;
      if (button.getAttribute('aria-pressed') !== String(selected)) button.setAttribute('aria-pressed', String(selected));
      flag(button, 'selected', String(selected));
      flag(button, 'active', String(id === active));
      flag(button, 'mode', id === active && charging ? ready ? 'ready' : 'static' : '');
      flag(button, 'tier', id === active && charging ? actionTier(progress) : '');
      flag(button, 'buffered', String(id === input.pendingLimb));
      hudStyle(button, '--charge-angle', `${id === active ? Math.round(progress * 360) : 0}deg`);
    }
    const centered = input.direction.x === 0 && input.direction.y === 0;
    flag(stick, 'centered', String(centered));
    hudStyle(stick, '--dx', `${Math.round(input.direction.x * 1020) / 10}%`);
    hudStyle(stick, '--dy', `${Math.round(-input.direction.y * 1020) / 10}%`);
    dyno.hidden = !ready;
    flag(dyno, 'limb', ready ? active ?? '' : '');
    const label = ready ? '爆发就绪' : charging ? Math.floor(progress * 100) + '%' : '—';
    if (charge.textContent !== label) charge.textContent = label;
  }

  match(status: DynamicMove['matchStatus'] | undefined, available: boolean, now: number): void {
    const { match, matchLabel } = this.nodes;
    const phase = status?.presentation ?? '';
    if (phase !== this.matchPhase && (phase === 'success' || phase === 'expired')) this.matchEnd = now + 480;
    this.matchPhase = phase;
    const visible = available && (!!status?.visible || (now < this.matchEnd && (phase === 'success' || phase === 'expired')));
    match.hidden = !visible;
    match.disabled = !available || !status?.available;
    if (!visible || !status) return;
    flag(match, 'match', phase);
    const label = phase === 'queued' ? '等待并手' : phase === 'moving' ? '并手中'
      : phase === 'success' ? '并手成功' : phase === 'expired' ? '窗口结束' : 'MATCH';
    if (matchLabel.textContent !== label) matchLabel.textContent = label;
    const accessible = phase === 'open' ? 'MATCH 空中并手' : label;
    if (match.getAttribute('aria-label') !== accessible) match.setAttribute('aria-label', accessible);
    hudStyle(match, '--match-progress', `${Math.round(status.remaining / Math.max(.01, status.duration) * 100) / 100}`);
  }
}
