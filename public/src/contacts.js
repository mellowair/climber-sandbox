import { LIMBS } from './rig-config.js';

export class ContactSystem {
  constructor() {
    this.bound = {};
    this.pending = {};
  }

  reset(bound = {}) {
    this.bound = { ...bound };
    this.pending = {};
  }

  get count() {
    return Object.keys(this.bound).length;
  }

  get handCount() {
    return Number(Boolean(this.bound.leftHand)) + Number(Boolean(this.bound.rightHand));
  }

  get constraints() {
    return LIMBS.flatMap((id) => {
      const anchor = this.bound[id] ?? this.pending[id]?.anchor;
      return anchor ? [[id, anchor.position]] : [];
    });
  }

  occupied(candidate, except) {
    return candidate.holdId !== null && LIMBS.some((id) => {
      const contact = this.bound[id] ?? this.pending[id]?.anchor;
      return !except.includes(id) && contact?.holdId === candidate.holdId && contact.slot === candidate.slot;
    });
  }

  release(id) {
    delete this.bound[id];
    delete this.pending[id];
  }

  queue(id, anchor, from) {
    this.release(id);
    this.pending[id] = { anchor, from, elapsed: 0 };
  }

  complete(id) {
    this.bound[id] = this.pending[id].anchor;
    delete this.pending[id];
  }
}
