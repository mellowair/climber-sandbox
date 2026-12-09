import { clamp, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import type { ContactPatch, Hold } from './model.ts';

type Ring = readonly [radius: number, depth: number, pitch?: number, shift?: number, height?: number];
type Model = { family: string; label: string; rings?: readonly Ring[]; outline?: readonly Vec2[]; openings?: number };
export type HoldModel = keyof typeof HOLD_MODELS;

export const HOLD_MODELS = {
  'jug-scoop': { family: 'Jug', label: '深槽桶', rings: [[1,.48],[.82,1,.095],[.49,.48],[.21,.40],[0,.40]] },
  'jug-lobe': { family: 'Jug', label: '不对称把手', rings: [[1,.41],[.86,1,.13,-.02,.86],[.59,.50,-.06,.03,.67],[.26,.40,0,.02,.68],[0,.40]],
    outline: [v(-1,-.38),v(-.74,-.86),v(-.22,-1),v(.53,-.9),v(1,-.41),v(.96,.35),v(.68,.82),v(-.06,1),v(-.73,.75),v(-1,.23)] },
  'sloper-dome': { family: 'Sloper', label: '软顶圆弧', rings: [[1,.10],[.87,.51],[.62,.83],[.31,.97],[0,1]] },
  'sloper-shoulder': { family: 'Sloper', label: '偏峰弧面',
    rings: [[1,.11],[.94,.29,.06],[.81,.56,.11,.07],[.62,.79,.12,.12],[.36,.94,.09,.18],[.15,.99,.03,.24],[0,1,0,.26]],
    outline: [v(-1,-.46),v(-.73,-.82),v(-.19,-1),v(.52,-.91),v(.94,-.53),v(1,-.04),v(.74,.51),v(.19,.94),v(-.43,1),v(-.89,.52)] },
  'crimp-cut': { family: 'Crimp', label: '切边薄片', rings: [[1,.42],[.85,1],[.57,.96],[0,.90]] },
  'crimp-ridge': { family: 'Crimp', label: '偏心刃口', rings: [[1,.28],[.94,.45,.09],[.81,.93,.18],[.69,1,.06,.04],[.56,.96,.045,.09],[0,.88,0,.12]],
    outline: [v(-1,-.4),v(-.82,-.84),v(.72,-.84),v(1,-.35),v(.93,.48),v(.70,.78),v(-.78,.84),v(-1,.39)] },
  'pinch-fin': { family: 'Pinch', label: '收腰夹片', rings: [[1,.29],[.82,.71],[.54,1,.09],[0,.96]] },
  'pinch-block': { family: 'Pinch', label: '宽侧面夹块', rings: [[1,.27],[.83,.86],[.65,1,.08],[0,.88,.02,.10]],
    outline: [v(-.85,-.50),v(-.49,-.97),v(.26,-1),v(.69,-.63),v(.76,.49),v(.36,.98),v(-.25,1),v(-.71,.69)] },
  'pocket-one': { family: 'Pocket', label: '单孔', openings: 1 },
  'pocket-scoop': { family: 'Pocket', label: '宽口凹槽', rings: [[1,.46],[.70,1],[.46,.90],[.30,.72],[0,.70]] },
  'pocket-two': { family: 'Pocket', label: '双孔', openings: 2 },
  'pocket-three': { family: 'Pocket', label: '三孔', openings: 3 },
  'rail-straight': { family: 'Rail', label: '直长边', rings: [[1,.55],[.86,.98,.10],[.65,.99],[0,.86]] },
  'rail-sweep': { family: 'Rail', label: '斜弧长脊', rings: [[1,.46],[.86,.83,.17,-.025],[.65,.98,.12,.06],[0,.86,0,.15]],
    outline: [v(-1,-.29),v(-.8,-.91),v(-.37,-1),v(.44,-.65),v(.88,-.20),v(1,.43),v(.64,1),v(.23,.97),v(-.54,.62),v(-.87,.31)] },
  'micro-chip': { family: 'Micro', label: '碎片鞋尖', rings: [[1,.32],[.76,.80,.13],[.37,1],[0,.94]] },
  'micro-shelf': { family: 'Micro', label: '偏置小台阶', rings: [[1,.36],[.78,.83,.15],[.41,1,.10,.045],[0,.94]] },
  'macro-fold': { family: 'Macro', label: '大折脊', rings: [[1,.13],[.73,.58,.17],[.38,1,.15],[0,.83]] },
  'macro-boulder': { family: 'Macro', label: '不规则弧形巨石', rings: [[1,.17],[.85,.57,.08],[.62,.82,.16,.06],[.29,1,.12,.08],[0,.92,0,.11]] },
  'volume-fold': { family: 'Volume', label: '多面折板', rings: [[1,.055],[.48,.92,.12],[0,1]] },
  'volume-peak': { family: 'Volume', label: '偏峰三角', rings: [[1,.07],[0,1,0,.28]] },
} satisfies Record<string, Model>;

export function holdModel(hold: Readonly<Hold>): Model | undefined {
  return hold.model ? HOLD_MODELS[hold.model] : undefined;
}

export const HOLD_NAMES: Record<Hold['type'], string> = { Jug: '大把手', Sloper: '圆包点', Crimp: '小边缘', Pinch: '捏点',
  Pocket: '指洞点', Edge: '长条边', Foothold: '小脚点', Macro: '大岩点', Volume: '体块' };

const techniqueNames: Record<string, string> = { Undercling: '反拉', Undercut: '反拉', Sidepull: '侧拉', Gaston: '外推' };
export function holdName(hold: Readonly<Hold>): string {
  const technique = hold.extensions.technique;
  const name = typeof technique === 'string' && techniqueNames[technique];
  return HOLD_NAMES[hold.type] + (name ? ' · ' + name : '');
}

export const roundPocketRim = Array.from({ length: 20 }, (_, i) => {
  const angle = i * Math.PI / 10;
  return v(Math.cos(angle), Math.sin(angle));
});

// Each bore is a separate piece of the real front surface, with a rounded rim and recessed floor.
export function pocketBores(hold: Readonly<Hold>) {
  const count = holdModel(hold)?.openings;
  if (!count) return [];
  const cell = 1.46 / count;
  const radius = count === 1 ? v(.40,.39) : v(Math.min(cell * .37, .38), .315);
  const depth = hold.position.z - (hold.baseDepth ?? 0);
  return Array.from({ length: count }, (_, index) => ({
    index, center: count === 1 ? v(-.09,.018) : v(-.73 + cell * (index + .5), -.025), cell, radius,
    rimDepth: .97, floorDepth: .67,
    openingWidth: radius.x * hold.size.x * 2, openingDepth: Math.max(.010, depth * .30),
  }));
}

export function modelContactPatches(hold: Readonly<Hold>, kind: 'hand' | 'foot'): readonly ContactPatch[] | undefined {
  const bores = pocketBores(hold);
  if (!bores.length) return undefined;
  const base = hold.contactPatches?.[kind][0];
  const tread = v(0, hold.size.y * (bores.length === 1 ? .60 : .43));
  if (kind === 'foot') return [{ ...base, id: 'upper-tread', style: 'toe', center: tread,
    radius: v(hold.size.x * .61, hold.size.y * .11), optimal: [{ center: tread, radius: v(hold.size.x * .46, hold.size.y * .065) }],
    fit: { ...base?.fit, treadDepth: Math.max(.03, hold.position.z * .36) } }];
  return bores.map(({ center, radius, index, openingWidth, openingDepth }) => {
    const centerM = v(center.x * hold.size.x, center.y * hold.size.y);
    return { ...base, id: `pocket-${index + 1}`, center: centerM, style: 'pocket',
      radius: v(radius.x * hold.size.x * .96, radius.y * hold.size.y * .95),
      optimal: [{ center: centerM, radius: v(radius.x * hold.size.x * .42, radius.y * hold.size.y * .48) }],
      fit: { ...base?.fit, openingWidth, openingDepth } };
  });
}

export type ModelTriangle = readonly [Vec3, Vec3, Vec3];
export function stitchRings(outer: readonly Vec3[], inner: readonly Vec3[], add: (triangle: ModelTriangle) => void, cap = false): void {
  for (let i = 0; i < outer.length; i++) {
    const j = (i + 1) % outer.length;
    add([outer[i], outer[j], inner[j]]);
    if (!cap) add([outer[i], inner[j], inner[i]]);
  }
}

export function pocketProfile(hold: Hold, point: (x: number, y: number, z: number) => Vec3, back: number, depth: number) {
  const tiles: ModelTriangle[] = [];
  const plateau: Vec2[] = [];
  const add = (triangle: ModelTriangle) => tiles.push(triangle);
  const depthAt = (z: number) => back + depth * clamp(z, 0, 1);
  const at = (p: Vec2, z: number) => point(p.x, p.y, depthAt(z));
  const bores = pocketBores(hold);
  if (bores.length === 1) {
    const { center, radius, floorDepth } = bores[0];
    const rim = roundPocketRim.map((p) => at(p, .24));
    const rounded = roundPocketRim.map(({ x, y }) => at(v(x * .86,y * .86), .82));
    const bore = (width: number, z: number) => roundPocketRim.map(({ x, y }) => at(v(center.x + x * radius.x * width,center.y + y * radius.y * width), z));
    const mouth = bore(1,1), inner = bore(.78, .83), floor = bore(.67,floorDepth);
    stitchRings(rim,rounded,add);
    stitchRings(rounded,mouth,add);
    stitchRings(mouth,inner,add);
    stitchRings(inner,floor,add);
    stitchRings(floor,rim.map(() => at(center,floorDepth)),add,true);
    return { rim, tiles };
  }
  for (const { index, center, cell, radius, rimDepth, floorDepth } of bores) {
    const x = center.x, l = x - cell / 2, r = x + cell / 2, bottom = -.57, top = .57;
    const edge = [v(l,bottom), v(x,bottom), v(r,bottom), v(r,center.y), v(r,top), v(x,top), v(l,top), v(l,center.y)];
    const ring = (size: number, depth: number) => edge.map((p) => {
      const angle = Math.atan2((p.y-center.y)/.57, (p.x-center.x)/(cell/2));
      return at(v(center.x+Math.cos(angle)*radius.x*size, center.y+Math.sin(angle)*radius.y*size), depth);
    });
    const lip = ring(1, 1), floor = ring(.72, floorDepth);
    stitchRings(edge.map((p) => at(p, rimDepth)), lip, add);
    stitchRings(lip, floor, add);
    stitchRings(floor, edge.map(() => at(center, floorDepth)), add, true);
    plateau.push(edge[0], edge[1]);
    if (index === bores.length - 1) plateau.push(edge[2], edge[3], edge[4]);
  }
  for (const { center, cell } of [...bores].reverse()) plateau.push(v(center.x,.57),v(center.x-cell/2,.57));
  plateau.push(v(-.73,-.025));
  const rim = plateau.map(({ x, y }) => at(v(x/.73, y/.57), .36));
  stitchRings(rim, plateau.map((p) => at(p, bores[0].rimDepth)), add);
  return { rim, tiles };
}
