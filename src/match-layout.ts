type Rect = { left: number; top: number; right: number; bottom: number };
const rows = [.35, .54, .71, .83];
const columns = [.78, .87, .68, .93, .57, .29, .17];
export const MATCH_DIAMETER = 64;

export function matchRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export function placeMatch(area: Rect, excluded: readonly Rect[], random = Math.random) {
  const width = area.right - area.left, height = area.bottom - area.top;
  const radius = MATCH_DIAMETER / 2 + 5;
  const positions = columns.flatMap((x) => rows.map((y) => ({
    x: area.left + x * width + (random() - .5) * 16,
    y: area.top + y * height + (random() - .5) * 12,
  }))).filter(({ x, y }) => x - radius >= area.left && x + radius <= area.right && y - radius >= area.top && y + radius <= area.bottom
    && excluded.every(({ left, top, right, bottom }) => x + radius <= left || x - radius >= right || y + radius <= top || y - radius >= bottom));
  const right = positions.filter(({ x }) => x >= area.left + width * .56);
  const use = right.length ? right : positions;
  return use[Math.floor(random() * use.length)];
}
