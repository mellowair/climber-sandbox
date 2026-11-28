import { add, distance, rad, rotate, subtract } from './math.js';
import { CHAINS } from './rig-config.js';

export class HoldSystem {
  constructor(holds) {
    this.holds = holds;
    this.byId = new Map(holds.map((hold) => [hold.id, hold]));
  }

  anchor(id, limbId) {
    const hold = this.byId.get(id);
    const { side, kind } = CHAINS[limbId];
    const hand = kind === 'hand';
    if (!hold || !(hand ? hold.allowHands : hold.allowFeet)) return null;
    const offset = (hand ? hold.handAnchors : hold.footAnchors)[side];
    if (!offset) return null;
    const [left, right] = [hold.footAnchors.left, hold.footAnchors.right];
    const separateFeet = left && right && distance(left, right) > 1e-6;
    return {
      holdId: id, position: add(hold.position, rotate(offset, rad(hold.rotation))),
      slot: hand ? (hold.allowMatch ? `hand:${side}` : 'hand') : (separateFeet ? `foot:${side}` : 'foot'),
    };
  }

  hit(point, extra = 0) {
    const hits = this.holds.filter((hold) => {
      const local = rotate(subtract(point, hold.position), -rad(hold.rotation));
      return Math.abs(local.x) <= hold.size.width / 2 + extra && Math.abs(local.y) <= hold.size.height / 2 + extra;
    });
    return hits.sort((a, b) => distance(point, a.position) - distance(point, b.position))[0] ?? null;
  }
}
