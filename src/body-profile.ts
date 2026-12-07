import { DEFAULT_BODY } from './config.ts';
import type { Body } from './model.ts';

const proportional = ['armSpanCm', 'legLengthCm', 'shoulderWidthCm', 'hipWidthCm', 'upperArmCm', 'forearmCm', 'thighCm',
  'shinCm', 'handLengthCm', 'handWidthCm', 'fingerLengthCm', 'fingerWidthCm', 'footLengthCm', 'footWidthCm'] as const;

export function createBody(heightCm = DEFAULT_BODY.heightCm, overrides: Partial<Body> = {}): Body {
  const size = heightCm / DEFAULT_BODY.heightCm;
  const body = { ...DEFAULT_BODY, heightCm, weightKg: DEFAULT_BODY.weightKg * size ** 2 };
  for (const key of proportional) body[key] *= size;
  return { ...body, ...overrides };
}

export type BodyBuild = Pick<Body, 'heightCm' | 'armSpanCm' | 'legLengthCm' | 'weightKg'> & { handSize: number };

export function bodyFromBuild(build: BodyBuild): Body {
  const { heightCm, armSpanCm, legLengthCm, weightKg, handSize } = build;
  const body = createBody(heightCm, { armSpanCm, legLengthCm, weightKg });
  for (const key of ['handLengthCm', 'handWidthCm', 'fingerLengthCm', 'fingerWidthCm'] as const) body[key] *= handSize;
  return body;
}

export function buildFromHeight(heightCm: number = DEFAULT_BODY.heightCm): BodyBuild {
  const { armSpanCm, legLengthCm, weightKg } = createBody(heightCm);
  return { heightCm, armSpanCm, legLengthCm, weightKg, handSize: 1 };
}

export const BODY_BUILDS = {
  standard: { label: '标准体型', build: buildFromHeight() },
  compact: { label: '紧凑体型', build: { heightCm: 155, armSpanCm: 154, legLengthCm: 83, weightKg: 55, handSize: .95 } },
  tall: { label: '高个长臂', build: { heightCm: 190, armSpanCm: 196, legLengthCm: 104, weightKg: 81, handSize: 1.05 } },
} satisfies Record<string, { label: string; build: BodyBuild }>;

export const BODY_PRESETS = { standard: '标准体型', compact: '小手小脚', broad: '大手大脚' };
export function bodyPreset(name: keyof typeof BODY_PRESETS): Body {
  const body = createBody();
  if (name === 'standard') return body;
  const span = name === 'compact' ? .77 : 1.26;
  const length = name === 'compact' ? .88 : 1.13;
  body.handWidthCm *= span;
  body.fingerWidthCm *= span;
  body.footWidthCm *= span;
  body.handLengthCm *= length;
  body.fingerLengthCm *= length;
  body.footLengthCm *= length;
  return body;
}

export function validBody(body: Body): boolean {
  return Object.values(body).every((value) => Number.isFinite(value) && value > 0 && value <= 1000)
    && body.shoulderWidthCm < body.armSpanCm && body.fingerWidthCm < body.handWidthCm
    && body.footWidthCm < body.footLengthCm && body.elbowMinDeg < body.elbowMaxDeg && body.kneeMinDeg < body.kneeMaxDeg
    && [body.shoulderRangeDeg, body.hipRangeDeg, body.elbowMaxDeg, body.kneeMaxDeg].every((angle) => angle < 180);
}
