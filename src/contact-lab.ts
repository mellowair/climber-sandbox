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
  holds: [...start, foot, hand], segments: GYM_ROUTE.segments?.slice(0, 2), finishHoldIds: [], top: undefined };

export const BODY_FIT_LAB: RouteData = { ...CONTACT_LAB, label: '体型测试 · 并脚与宽捏点',
  holds: [...start,
    { ...foot, id: 'T03', match: true, contactCapacity: { allowMatch: true, maxFootContacts: 2, maxTotalContacts: 2 },
      contactPatches: { hand: [], foot: [{ ...foot.contactPatches!.foot[0], best: [v(-.027), v(.027)] }] } },
    { ...hand, id: 'T04', type: 'Pinch', fitGeometry: { pinchWidth: .151 },
      contactPatches: { hand: [{ ...hand.contactPatches!.hand[0], style: 'pinch' }], foot: [] } },
  ],
};

export const MATCH_HOLDS: readonly Hold[] = [
  { ...hand, id: 'M01', position: v(0, .636, .101), size: { x: .154, y: .070 },
    contactPatches: {
      hand: [{ center: v(), style: 'jug', radius: { x: .124, y: .053 } }], foot: [],
    } },
  { ...hand, id: 'M02', type: 'Sloper', shape: 'ellipse', position: v(0, .807, .113), size: { x: .159, y: .074 },
    contactPatches: {
      hand: [{ center: v(), style: 'sloper', radius: { x: .129, y: .058 } }], foot: [],
    } },
  { ...hand, id: 'M03', type: 'Edge', shape: 'rail', position: v(0, .945, .084), size: { x: .059, y: .027 },
    contactCapacity: { ...hand.contactCapacity, footprint: { hand: { x: .047, y: .064 } } },
    contactPatches: {
      hand: [{ center: v(), style: 'edge', radius: { x: .042, y: .020 } }], foot: [],
    } },
  { ...hand, id: 'M04', type: 'Crimp', shape: 'rail', position: v(0, .493, .087), size: { x: .056, y: .029 },
    match: false, assist: { precision: true }, contactCapacity: { allowMatch: false, maxHandContacts: 1, maxTotalContacts: 1, allowSwap: true },
    contactPatches: { hand: [{ center: v(), style: 'crimp', radius: { x: .040, y: .023 } }], foot: [] } },
  { ...hand, id: 'M05', type: 'Jug', shape: 'rail', position: v(0, .325, .114), size: { x: .128, y: .060 },
    contactPatches: { hand: [
      { center: v(-.059), style: 'jug', radius: { x: .051, y: .037 }, best: [v(-.059)] },
      { center: v(.059), style: 'jug', radius: { x: .051, y: .037 }, best: [v(.059)] },
    ], foot: [] } },
];
