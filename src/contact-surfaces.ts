import { v } from './math.ts';
import type { ContactPatch, Hold, Limb } from './model.ts';
import { isHand } from './model.ts';
import { holdModel, modelContactPatches } from './hold-models.ts';

const alternateRegions = new WeakMap<Readonly<Hold>, { hand: readonly ContactPatch[]; foot: readonly ContactPatch[] }>();
const modeledRegions = new WeakMap<Readonly<Hold>, { hand: readonly ContactPatch[]; foot: readonly ContactPatch[] }>();
export function invalidateContactSurfaces(hold: Readonly<Hold>): void {
  alternateRegions.delete(hold);
  modeledRegions.delete(hold);
}

const edgeShapes = new Set<Hold['shape']>(['wedge', 'rail', 'box']);

export function recommendedUsage(hold: Readonly<Hold>): string {
  return hold.hands && hold.feet ? '手脚' : hold.hands ? '手部' : hold.feet ? '脚部' : '无';
}

function alternatePatches(hold: Readonly<Hold>) {
  const existing = alternateRegions.get(hold);
  if (existing) return existing;
  const result: { hand: ContactPatch[]; foot: ContactPatch[] } = { hand: [], foot: [] };
  const { size, effective, fitGeometry } = hold;
  const depth = hold.position.z - (hold.baseDepth ?? 0);
  if (hold.type !== 'Volume' && depth > .008) {
    const definedEdge = fitGeometry?.edgeWidth !== undefined || fitGeometry?.edgeDepth !== undefined;
    if (hold.grip > 0 && (definedEdge || edgeShapes.has(hold.shape))) {
      const width = fitGeometry?.edgeWidth ?? Math.min(size.x * 1.52, effective.x * 1.8);
      const edgeDepth = fitGeometry?.edgeDepth ?? Math.min(depth * .44, size.y * .48);
      if (width > 0 && edgeDepth > 0) result.hand.push({
        id: 'upper-edge', style: 'edge', center: v(0, size.y * .31), radius: v(width * .49, Math.min(size.y * .34, effective.y * .52)),
        fit: { edgeWidth: width, edgeDepth },
        support: { preferred: v(0, 1, -.37), directions: [v(0, 1, -.37), v(.33, 1, -.37), v(-.33, 1, -.37),
          v(0, .89, -.62), v(0, 1, -.05)] },
      });
    }
    if (hold.step > 0 && size.x >= .028 && size.y >= .02) {
      const model = holdModel(hold);
      const smear = ['Sloper','Macro'].includes(model?.family ?? hold.type);
      if (!smear || hold.friction > .12) result.foot.push({
        id: smear ? 'front-tread' : 'upper-tread', style: smear ? 'sole' : 'toe',
        center: v(0, size.y * (smear ? .31 : .58)), radius: v(Math.min(size.x * .60, effective.x * .82), size.y * (smear ? .35 : .27)),
        support: smear ? { mode: 'friction' } : { mode: 'pressure', preferred: v(0, 1, .38) },
      });
    }
  }
  alternateRegions.set(hold, result);
  return result;
}

/** undefined is the existing full-face fallback for pre-patch route data. */
export function contactPatchesFor(hold: Readonly<Hold>, kind: 'hand' | 'foot'): readonly ContactPatch[] | undefined {
  if (holdModel(hold)?.openings) {
    let modeled = modeledRegions.get(hold);
    if (!modeled) {
      modeled = { hand: modelContactPatches(hold, 'hand')!, foot: modelContactPatches(hold, 'foot')! };
      modeledRegions.set(hold, modeled);
    }
    return modeled[kind];
  }
  const authored = hold.contactPatches?.[kind];
  if (authored?.length) return authored;
  if (!authored && hold.type !== 'Volume') {
    const depth = hold.position.z - (hold.baseDepth ?? 0);
    const legacyGrip = kind === 'hand' && depth > .008 && hold.shape !== 'wedge';
    const legacyTread = kind === 'foot' && (hold.support?.foot?.mode === 'friction'
      || depth > .008 && (edgeShapes.has(hold.shape) || depth <= .073));
    if (legacyGrip || legacyTread) return undefined;
  }
  return alternatePatches(hold)[kind];
}

export function hasContactSurface(hold: Readonly<Hold>, limb: Limb): boolean {
  if (hold.onRoute === false) return false;
  const hand = isHand(limb);
  const patches = contactPatchesFor(hold, hand ? 'hand' : 'foot');
  if (!patches || patches.length) return true;
  if (hold.type !== 'Volume') return false;
  if (hand) return Object.values(hold.volumeSurfaces ?? {}).some((face) => face.hand);
  // The individual 3D faces still need to supply a tread normal or usable friction.
  return hold.step > 0;
}
