import { v } from '../src/math.ts';
import type { Hold, RouteData } from '../src/model.ts';
import { trainingLab } from '../src/training-lab.ts';
import { wholeBodyLab } from '../src/whole-body-lab.ts';

export function smallFootholdCatch(): RouteData {
  const route = trainingLab('dyno-hang')!;
  return { ...route, holds: route.holds.map((hold) => hold.id !== 'D01' ? hold : {
    ...hold, type: 'Foothold', hands: false, feet: true, grip: .8, impactTolerance: 1.8,
    contactPatches: { hand: hold.contactPatches!.hand.map((patch) => ({
      ...patch, id: 'finger-edge', style: 'edge', fit: { edgeWidth: .024, edgeDepth: .029, maxFingers: 1 },
    })), foot: [] }, contactCapacity: { maxHandContacts: 1, maxTotalContacts: 1 },
  }) };
}

export function sharedHoldStance(): RouteData {
  const base = wholeBodyLab('frontal-right')!.route;
  const hand = base.holds.find(({ id }) => id === 'J01')!;
  const foot = base.holds.find(({ id }) => id === 'F01')!;
  const x = (hand.position.x + foot.position.x) / 2;
  const y = (hand.position.y + foot.position.y) / 2;
  const palm = v(hand.position.x - x, hand.position.y - y);
  const toe = v(foot.position.x - x, foot.position.y - y);
  const shared: Hold = {
    ...hand, id: 'Shared', position: v(x, y, .092), size: v(.24, .65), effective: v(.24, .65), shape: 'box',
    sculpted: false, rotationDeg: 0, feet: false, match: true, contactCapacity: { allowMatch: true, maxTotalContacts: 3 },
    support: { foot: { mode: 'pressure', normal: v(0, 1, .3) } },
    contactPatches: {
      hand: [{ id: 'top-grip', style: 'jug', center: palm, radius: v(.12, .06) }],
      foot: [{ id: 'low-step', style: 'toe', center: toe, radius: v(.09, .08) }],
    },
  };
  return { ...base, routeHoldIds: undefined, startHoldIds: undefined, holds: [...base.holds.filter(({ id }) => id !== 'J01' && id !== 'F01'), shared],
    initialContacts: { ...base.initialContacts, leftHand: { holdId: shared.id, local: palm }, leftFoot: { holdId: shared.id, local: toe } } };
}
