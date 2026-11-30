import { v } from './math.ts';
import { GYM_ROUTE } from './test-wall.ts';
import type { Hold, RouteData } from './model.ts';

const start = GYM_ROUTE.holds.slice(0, 4);
const foot: Hold = {
  ...start[0], id: 'T01', position: v(0, .75, .095), shape: 'box', sculpted: false, rotationDeg: 0,
  size: { x: .085, y: .06 }, effective: { x: .085, y: .06 },
  contactPatches: { hand: [], foot: [{ center: v(), style: 'toe', radius: { x: .071, y: .046 } }] },
  contactCapacity: { maxFootContacts: 1, maxTotalContacts: 1, allowSwap: true },
};
const hand: Hold = {
  ...start[2], id: 'T02', position: v(0, .72, .095), shape: 'box', sculpted: false, rotationDeg: 0, feet: false, match: true,
  size: { x: .17, y: .07 }, effective: { x: .17, y: .07 },
  contactPatches: { hand: [{ center: v(), style: 'jug', radius: { x: .145, y: .055 }, best: [v(-.065), v(.065)] }], foot: [] },
  contactCapacity: { maxHandContacts: 2, maxTotalContacts: 2, allowMatch: true },
};

export const CONTACT_LAB: RouteData = { ...GYM_ROUTE, label: '接触测试 · 并点与换点',
  holds: [...start, foot, hand], segments: GYM_ROUTE.segments?.slice(0, 2), finishHoldIds: [] };

export const BODY_FIT_LAB: RouteData = { ...CONTACT_LAB, label: '体型测试 · 并脚与宽捏点',
  holds: [...start,
    { ...foot, id: 'T03', match: true, contactCapacity: { allowMatch: true, maxFootContacts: 2, maxTotalContacts: 2 },
      contactPatches: { hand: [], foot: [{ ...foot.contactPatches!.foot[0], best: [v(-.027), v(.027)] }] } },
    { ...hand, id: 'T04', type: 'Pinch', fitGeometry: { pinchWidth: .151 },
      contactPatches: { hand: [{ ...hand.contactPatches!.hand[0], style: 'pinch' }], foot: [] } },
  ],
};
