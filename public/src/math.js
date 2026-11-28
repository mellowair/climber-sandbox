export const rad = (degrees) => degrees * Math.PI / 180;
export const deg = (radians) => radians * 180 / Math.PI;
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const mix = (a, b, t) => a + (b - a) * t;
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const subtract = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a, factor) => ({ x: a.x * factor, y: a.y * factor });
export const pointMix = (a, b, t) => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) });
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
export const polar = (length, angle) => ({ x: length * Math.cos(angle), y: length * Math.sin(angle) });
export const smooth = (t) => t * t * (3 - 2 * t);

export function rotate({ x, y }, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}
