import { DEFAULT_BODY } from './config.ts';
import { angleBetween, clamp, clamp01, dot, length, rad, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand, side } from './model.ts';
import type { Body, Contact, ContactFitGeometry, ContactFootprint, ContactPlacement, ContactStyle, GripMode, Limb } from './model.ts';
import { positionInContactRegion } from './holds.ts';

export const CONTACT_FIT = {
  footprint: { hand: { x: .034, y: .027 }, foot: { x: .031, y: .026 } },
  engagedRadius: .46, engagedSamples: 8, minimumFit: .46, comfortable: .78,
  nominalDepth: .020,
  partial: { across: .58, along: .70, minCoverage: .375, maxFingers: 3, areaSupport: .70, fingerSupport: .36 },
  fingerClearance: 1.14, fingerEngagement: [0, .25, .48, .76, 1],
};

const fingerModes = ['oneFinger', 'twoFinger', 'threeFinger', 'fourFinger'] as const;
function fullGrip(style: ContactStyle): GripMode {
  switch (style) {
    case 'edge': return 'fourFinger';
    case 'palm': case 'openHand': return 'openHand';
    case 'pocket': case 'crimp': case 'pinch': case 'sloper': return style;
    default: return 'palm';
  }
}

const edging = (mode: ContactStyle) => mode === 'sideEdge' || mode === 'insideEdge' || mode === 'outsideEdge';

function styleOf(limb: Limb, contact: Contact, angle: number): ContactStyle {
  if (!isHand(limb)) {
    if (contact.style === 'sideEdge' || contact.style === 'toe' && contact.surfaceId === 'upper-tread' && Math.abs(Math.cos(angle)) > .67)
      return Math.cos(angle) * side(limb) < 0 ? 'insideEdge' : 'outsideEdge';
    return contact.style === 'sole' || contact.style === 'palm' || contact.style && edging(contact.style) ? contact.style : 'toe';
  }
  if (contact.style) return contact.style;
  switch (contact.hold.type) {
    case 'Jug': return 'jug';
    case 'Crimp': return 'crimp';
    case 'Sloper': case 'Macro': return 'sloper';
    case 'Pinch': return 'pinch';
    case 'Pocket': return 'pocket';
    case 'Edge': return 'edge';
    default: return 'palm';
  }
}

function footprintFor(limb: Limb, contact: Contact, body: Body, mode: ContactStyle, angle: number): ContactFootprint {
  const hand = isHand(limb);
  const kind = hand ? 'hand' : 'foot';
  const base = contact.hold.contactCapacity?.footprint?.[kind] ?? CONTACT_FIT.footprint[kind];
  const measure = (key: keyof Body) => body[key] / DEFAULT_BODY[key];
  let x = base.x, y = base.y;
  let depth = CONTACT_FIT.nominalDepth;
  if (hand) {
    const fingers = mode === 'crimp' || mode === 'pocket' || mode === 'edge';
    x *= fingers ? measure('fingerWidthCm') * (mode === 'pocket' ? .59 : .94) : measure('handWidthCm');
    y *= fingers ? measure('fingerLengthCm') * (mode === 'pocket' ? .64 : .72) : measure('handLengthCm');
    if (mode === 'sloper' || mode === 'palm' || mode === 'openHand') { x *= 1.08; y *= 1.37; }
    if (mode === 'pinch') { x *= 1.06; y *= .92; }
    depth *= fingers ? measure('fingerWidthCm') : measure('handWidthCm');
  } else {
    const sole = mode === 'sole' || mode === 'palm';
    x *= measure('footWidthCm') * (sole ? 1.40 : edging(mode) ? .68 : 1);
    y *= measure('footLengthCm') * (sole ? 2.70 : edging(mode) ? 1.63 : 1);
    depth *= measure('footWidthCm') * (sole ? 1.25 : .86);
  }
  return { x, y, angle, depth, mode };
}

export function pointOnFootprint(footprint: ContactFootprint, phase: number): Vec2 {
  const along = Math.cos(phase) * footprint.y;
  const across = Math.sin(phase) * footprint.x;
  const c = Math.cos(footprint.angle), s = Math.sin(footprint.angle);
  return { x: along * c - across * s, y: along * s + across * c };
}

function footprintCoverage(contact: Contact, footprint: ContactFootprint): number {
  if (!contact.surfaceLocal || (!contact.region && !contact.volumeSurface)) return 1;
  const center = contact.surfaceLocal;
  if (!contact.treadEdge && !positionInContactRegion(contact, center)) return 0;
  let within = 0;
  for (let i = 0; i < CONTACT_FIT.engagedSamples; i++) {
    const p = pointOnFootprint(footprint, i * 2 * Math.PI / CONTACT_FIT.engagedSamples);
    if (positionInContactRegion(contact, { x: center.x + p.x * CONTACT_FIT.engagedRadius, y: center.y + p.y * CONTACT_FIT.engagedRadius })) within++;
  }
  return within / CONTACT_FIT.engagedSamples;
}

function geometricFit(limb: Limb, contact: Contact, body: Body, footprint: ContactFootprint, fingerCount?: number): number {
  const { hold, region } = contact;
  const configured: ContactFitGeometry = { ...hold.fitGeometry, ...contact.fitGeometry };
  const width = 2 * (region?.radius.x ?? hold.effective.x);
  const height = 2 * (region?.radius.y ?? hold.effective.y);
  const depth = hold.position.z - (hold.baseDepth ?? 0);
  const handWidth = body.handWidthCm / 100, palm = body.handLengthCm / 100;
  const finger = body.fingerWidthCm / 100, reach = body.fingerLengthCm / 100;
  const fit = (need: number, space: number, comfortable = CONTACT_FIT.comfortable) => {
    if (!(space > 0) || need > space + 1e-8) return 0;
    return 1 - (1 - CONTACT_FIT.minimumFit) * clamp01((need / space - comfortable) / (1 - comfortable));
  };
  if (!isHand(limb)) {
    const angle = footprint.angle;
    const cross = 2 * Math.hypot(footprint.x * Math.sin(angle), footprint.y * Math.cos(angle)) * .66;
    const along = 2 * Math.hypot(footprint.x * Math.cos(angle), footprint.y * Math.sin(angle)) * .45;
    const press = footprint.mode === 'sole' || footprint.mode === 'palm';
    return Math.min(fit(cross, configured.treadWidth ?? Math.max(width, .065)),
      fit(along, configured.treadDepth ?? Math.max(height, press ? .035 : .045)));
  }
  switch (footprint.mode) {
    case 'jug': return Math.min(fit(.62 * handWidth + .30 * finger, configured.openingWidth ?? Math.max(.082, width * 1.30)),
      fit(.22 * palm, configured.openingDepth ?? Math.max(.042, depth * .62)));
    case 'edge': case 'crimp': return Math.min(fit((fingerCount === undefined ? 1.5 : fingerCount * CONTACT_FIT.fingerClearance) * finger,
      configured.edgeWidth ?? Math.max(.049, width)),
      fit(.46 * finger, configured.edgeDepth ?? Math.max(.014, Math.min(depth * .34, height * .50))));
    case 'pinch': return fit(configured.pinchWidth ?? hold.size.x * 1.12, handWidth * 1.18 + reach * .95);
    case 'pocket': return Math.min(fit(1.14 * finger, configured.openingWidth ?? Math.max(.029, width * .66)),
      fit(configured.openingDepth ?? clamp(depth * .25, .018, .036), reach * .86));
    case 'sloper': case 'palm': case 'openHand': {
      const alignment = Math.abs(Math.sin(footprint.angle));
      const curved = configured.curvature ?? (hold.type === 'Sloper' ? .40 : .22);
      const patch = Math.min(width, height) * .35 + palm * .40 + handWidth * .30;
      return fit(curved * (.24 - alignment * .04), patch, .80);
    }
    default: return 1;
  }
}

export function contactPlacement(limb: Limb, contact: Contact, body: Body, approach = v(0, 1)): ContactPlacement {
  const right = contact.surfaceRight ?? v(1);
  const up = contact.surfaceUp ?? contact.wallUp ?? v(0, 1);
  const normal = contact.normal ?? contact.wallNormal ?? v(0, 0, 1);
  const heading = unit(approach);
  const tangent = sub(heading, scale(normal, dot(normal, heading)));
  const x = dot(tangent, right), y = dot(tangent, up);
  const angle = Math.hypot(x, y) >= .06 ? Math.atan2(y, x) : Math.PI * .5;
  const style = styleOf(limb, contact, angle);
  const hand = isHand(limb);
  let footprint = footprintFor(limb, contact, body, style, angle);
  const authored = { ...contact.hold.fitGeometry, ...contact.fitGeometry };
  const fingerWidth = body.fingerWidthCm / 100;
  const width = (contact.region?.radius.x ?? contact.hold.effective.x) * 2;
  const opening = style === 'pocket' ? authored.openingWidth ?? width
    : style === 'crimp' || style === 'edge' ? authored.edgeWidth ?? width : undefined;
  const count = hand && (opening !== undefined || authored.maxFingers !== undefined)
    ? Math.min(authored.maxFingers ?? 4, opening === undefined ? 4 : Math.floor(opening / (fingerWidth * CONTACT_FIT.fingerClearance) + 1e-8)) : undefined;
  if (count !== undefined && (!Number.isInteger(count) || count < 1)) return { footprint, fit: 0, reason: 'geometry' };
  const fingerContact = count !== undefined && (count < 4 || style === 'pocket');
  if (fingerContact) footprint = { ...footprint, x: fingerWidth * count! / 2,
    y: Math.min(footprint.y, authored.openingDepth !== undefined ? authored.openingDepth / 2 : footprint.y) };
  if (!isHand(limb) && contact.auxiliary) return { footprint, fit: 1, footMode: contact.auxiliary,
    coverage: contact.auxiliary === 'BraceContact' ? .25 : .34 };
  const coverage = footprintCoverage(contact, footprint);
  if (coverage < .125) return { footprint, fit: 0, reason: 'region' };
  const factor = contact.volumeSurface ? 1 : geometricFit(limb, contact, body, footprint, count);
  const sideBrace = contact.volumeSurface?.mode === 'friction' && contact.volumeSurface.id.startsWith('side-');
  const footMode = !isHand(limb) ? contact.treadEdge || coverage < .75 ? 'PartialContact' : sideBrace ? 'BraceContact' : 'FullContact' : undefined;
  // Partial tread accepts genuine overlap, while an authored incompatible shoe opening still fails at full coverage.
  const fit = factor || (footMode === 'PartialContact' && contact.region && !contact.fitGeometry && !contact.hold.fitGeometry ? 1 : 0);
  if (fit <= 0) return { footprint, fit: 0, reason: 'geometry' };
  return { footprint, fit, coverage, footMode, ...(hand ? {
    gripMode: fingerContact ? fingerModes[count! - 1] : fullGrip(style), fingers: count ?? (style === 'crimp' || style === 'edge' ? 4 : undefined),
    ...(fingerContact ? { engagement: CONTACT_FIT.fingerEngagement[count!] } : {}),
  } : {}) };
}

export function partialContact(contact: Contact, limb: Limb, body: Body): Contact | null {
  const full = contact.placement ?? contactPlacement(limb, contact, body);
  const mode = full.footprint.mode;
  const hand = isHand(limb);
  if (full.reason || full.physicalFootprint || contact.auxiliary || (!contact.region && !contact.volumeSurface)
    || (hand ? !['jug', 'crimp', 'edge', 'pocket', 'sloper', 'palm', 'openHand'].includes(mode) : mode !== 'toe' && !edging(mode))) return null;
  const rule = CONTACT_FIT.partial;
  const pad = full.footprint;
  if (full.engagement !== undefined) {
    if (!full.fingers || full.fingers < 2) return null;
    const fingers = full.fingers - 1;
    const footprint = { ...pad, x: body.fingerWidthCm / 200 * fingers };
    const coverage = footprintCoverage(contact, footprint);
    if (coverage < rule.minCoverage) return null;
    return { ...contact, placement: { ...full, footprint, physicalFootprint: pad, coverage,
      gripMode: fingerModes[fingers - 1], fingers, engagement: CONTACT_FIT.fingerEngagement[fingers] } };
  }
  const footprint = { ...pad, x: pad.x * rule.across, y: pad.y * rule.along };
  const coverage = footprintCoverage(contact, footprint);
  if (coverage < rule.minCoverage) return null;
  const fingers = hand ? Math.min(full.fingers ?? rule.maxFingers, rule.maxFingers, Math.floor(2 * footprint.x * coverage / (body.fingerWidthCm / 100))) : undefined;
  if (fingers === 0) return null;
  return { ...contact, placement: { ...full, footprint, physicalFootprint: pad,
    coverage: hand ? coverage : coverage * rule.across, footMode: hand ? undefined : 'PartialContact',
    fingers, ...(fingers ? { gripMode: fingerModes[fingers - 1] } : {}),
    engagement: hand ? rule.areaSupport * coverage * rule.across * rule.along + rule.fingerSupport * CONTACT_FIT.fingerEngagement[fingers ?? 0] : undefined } };
}

export function contactEntryAllowed(contact: Contact, approach: Vec3): boolean {
  return !contact.entry || length(approach) > 1e-7 && angleBetween(contact.entry.direction, approach) <= rad(contact.entry.angleDeg) + 1e-8;
}

export function placeContact(limb: Limb, contact: Contact, body: Body, approach: Vec3): Contact {
  return { ...contact, placement: contactPlacement(limb, contact, body, approach) };
}

export function contactSpaceOverlaps(first: Contact, a: ContactFootprint, second: Contact, b: ContactFootprint): boolean {
  if (first.volumeSurface?.id !== second.volumeSurface?.id) {
    const reach = Math.min(a.x, a.y) + Math.min(b.x, b.y);
    return length(sub(first.point, second.point)) < reach;
  }
  const difference = first.surfaceLocal && second.surfaceLocal
    ? v(first.surfaceLocal.x - second.surfaceLocal.x, first.surfaceLocal.y - second.surfaceLocal.y, first.surfaceLocal.z - second.surfaceLocal.z)
    : v(first.point.x - second.point.x, first.point.y - second.point.y, first.point.z - second.point.z);
  if (length(difference) < .001) return true;
  const depths = Math.abs(difference.z) / (a.depth + b.depth);
  if (depths >= 1) return false;
  const crossSection = Math.sqrt(1 - depths ** 2);
  const support = (footprint: ContactFootprint, axis: number) =>
    Math.hypot(footprint.y * Math.cos(axis - footprint.angle), footprint.x * Math.sin(axis - footprint.angle));
  const center = Math.atan2(difference.y, difference.x);
  const angles = [center, a.angle, b.angle, a.angle + Math.PI / 2, b.angle + Math.PI / 2,
    ...Array.from({ length: 8 }, (_, i) => i * Math.PI / 8)];
  return angles.every((angle) => Math.abs(difference.x * Math.cos(angle) + difference.y * Math.sin(angle))
    < (support(a, angle) + support(b, angle)) * crossSection - 1e-8);
}
