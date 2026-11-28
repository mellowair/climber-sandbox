import { add, rad, rotate } from './math.js';
import { CHAINS, LIMBS, WORLD } from './rig-config.js';

const ink = '#303c38';
const chalk = '#fff2c5';
const markerColors = { leftHand: '#b85e57', rightHand: '#b87429', leftFoot: '#607daf', rightFoot: '#387e72', pelvis: '#81548f' };

function rect(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
}

function block(ctx, rows) {
  for (const [x, y, width, height, color] of rows) rect(ctx, x, y, width, height, color);
}

function polygon(ctx, points, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(({ x, y }, index) => {
    if (index === 0) ctx.moveTo(Math.round(x), Math.round(y));
    else ctx.lineTo(Math.round(x), Math.round(y));
  });
  ctx.closePath();
  ctx.fill();
}

function pixels(ctx, a, b, width, color) {
  let x = Math.round(a.x);
  let y = Math.round(a.y);
  const tx = Math.round(b.x);
  const ty = Math.round(b.y);
  const dx = Math.abs(tx - x);
  const dy = -Math.abs(ty - y);
  const sx = x < tx ? 1 : -1;
  const sy = y < ty ? 1 : -1;
  let error = dx + dy;
  while (true) {
    rect(ctx, x - Math.floor(width / 2), y - Math.floor(width / 2), width, width, color);
    if (x === tx && y === ty) break;
    const step = error * 2;
    if (step >= dy) { error += dy; x += sx; }
    if (step <= dx) { error += dx; y += sy; }
  }
}

function label(ctx, text, x, y, color = '#4d5952') {
  ctx.font = 'bold 6px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, Math.round(x), Math.round(y));
}

function wallTexture(ctx) {
  const face = (xy, color) => polygon(ctx, xy.map(([x, y]) => ({ x, y })), color);
  rect(ctx, 0, 0, WORLD.width, WORLD.height, '#d8cdb1');
  face([[0, 5], [52, 17], [71, 63], [52, 199], [0, 199]], '#bfb798');
  face([[52, 17], [93, 4], [136, 36], [117, 110], [52, 199], [71, 63]], '#ddd2b5');
  face([[93, 4], [236, 4], [211, 28], [136, 36]], '#e9dfc3');
  face([[136, 36], [211, 28], [268, 61], [264, 155], [225, 199], [52, 199], [117, 110]], '#e4d9bc');
  face([[236, 4], [287, 12], [301, 71], [268, 61], [211, 28]], '#d4c8a9');
  face([[287, 12], [336, 1], [336, 199], [285, 199], [264, 155], [268, 61], [301, 71]], '#c3b897');
  face([[264, 155], [285, 199], [225, 199]], '#ccbfa0');
  face([[52, 199], [117, 110], [131, 199]], '#dcd0b0');

  let seed = 577;
  for (let i = 0; i < 720; i++) {
    seed = (seed * 16807) % 2147483647;
    const x = seed % WORLD.width;
    seed = (seed * 16807) % 2147483647;
    const y = 10 + seed % 183;
    rect(ctx, x, y, (seed % 3) + 1, 1, i % 5 === 0 ? '#baa98b' : i % 2 ? '#efe3c7' : '#d5c8a9');
  }
  for (let y = 42; y < 196; y += 15) {
    for (let x = 30; x < 315; x += 16) {
      const offset = y % 2 ? 0 : 5;
      rect(ctx, x + offset, y, 1, 1, '#9e957f');
      rect(ctx, x + offset, y + 1, 1, 1, '#f3e4c3');
    }
  }

  block(ctx, [
    [0, 0, 336, 4, '#807f65'], [0, 4, 336, 3, '#a39d7b'],
    [0, 190, 336, 3, '#b7ad8f'], [0, 193, 336, 6, '#a9ad97'],
    [0, 199, 336, 3, '#6b8175'], [0, 202, 336, 15, '#879b89'],
    [0, 217, 336, 7, '#738a7e'], [0, 203, 336, 1, '#a8af95'],
  ]);
  for (let x = 34; x < WORLD.width; x += 67) {
    rect(ctx, x, 203, 1, 14, '#728b7a');
    rect(ctx, x + 1, 204, 1, 12, '#9aab97');
  }
}

function drawHold(ctx, hold) {
  const { position, size, rotation, type } = hold;
  const palette = hold.palette ?? (hold.allowMatch ? ['#cd9545', '#ecbb68', '#966437'] : hold.allowHands
    ? ['#5c866e', '#85aa83', '#416553'] : ['#687e92', '#96aabd', '#4a6175']);
  const w = size.width / 2;
  const h = size.height / 2;
  const slope = type === 'crimp' ? 0.86 : 0.69;
  const shape = [[-w, -h * .27], [-w * slope, -h], [w * .49, -h], [w, -h * .35], [w * .9, h * .53], [w * .55, h], [-w * .55, h], [-w, h * .37]];
  const at = (x, y) => add(position, rotate({ x, y }, rad(rotation)));
  const trace = (points, color, dy = 0) => polygon(ctx, points.map(([x, y]) => add(at(x, y), { x: 0, y: dy })), color);
  trace(shape, '#baad90', 2);
  trace(shape, palette[2]);
  trace(shape.map(([x, y]) => [x * .86, y * .76 - .45]), palette[0]);
  trace([[-w * .76, -h * .23], [-w * .50, -h * .69], [w * .45, -h * .69], [w * .56, -h * .41], [-w * .34, -h * .23]], palette[1]);
  rect(ctx, position.x, position.y, 1, 1, palette[2]);
  if (hold.allowMatch) {
    for (const offset of Object.values(hold.handAnchors)) {
      const anchor = at(offset.x, offset.y);
      rect(ctx, anchor.x - 1, anchor.y, 2, 1, chalk);
    }
  }
}

const torsoRows = [
  [-9, -2, 18, 3, ink], [-12, 0, 24, 6, ink], [-10, 5, 20, 12, ink], [-8, 17, 16, 4, ink],
  [-10, 0, 20, 5, '#b96f50'], [-8, 3, 16, 13, '#c67e59'], [-6, 16, 12, 3, '#9c5947'],
  [-5, 2, 10, 10, '#d28e65'], [-6, 3, 2, 13, '#425746'], [5, 3, 2, 13, '#425746'],
  [-6, 12, 13, 2, '#52694e'], [-2, 12, 4, 2, '#efd08b'], [-3, 4, 7, 1, '#e4a879'],
];
const headRows = [
  [-7, -14, 14, 2, ink], [-10, -12, 20, 3, ink], [-12, -9, 24, 10, ink], [-10, 1, 20, 4, ink], [-7, 5, 14, 3, ink],
  [-9, -11, 17, 5, '#d5a048'], [-7, -12, 13, 2, '#e5b45d'], [-10, -8, 20, 5, '#e1b159'], [-11, -4, 22, 3, '#b47c3d'],
  [-9, -4, 17, 2, '#f0c675'], [-8, -1, 16, 6, '#6b5341'], [-6, 3, 12, 3, '#aa7757'],
  [-10, 0, 3, 3, '#d39c71'], [8, 0, 2, 3, '#d39c71'], [-3, 6, 6, 2, '#c38962'], [6, -8, 2, 2, chalk],
];
const pelvisRows = [
  [-9, -3, 18, 8, ink], [-7, -2, 14, 6, '#455f5e'], [-8, -2, 16, 2, '#d7ac61'],
  [0, 1, 7, 7, ink], [1, 1, 5, 5, '#d6ab65'], [2, 1, 4, 1, '#f1c97f'],
];

function atBone(ctx, bone, draw) {
  ctx.save();
  ctx.translate(Math.round(bone.position.x), Math.round(bone.position.y));
  ctx.rotate(bone.rotation);
  draw();
  ctx.restore();
}

function pixelPart(ctx, id, solution) {
  const bone = solution.bones[id];
  const centerRows = { head: headRows, pelvis: pelvisRows, torso: torsoRows }[id];
  if (centerRows) {
    atBone(ctx, bone, () => block(ctx, centerRows));
    return;
  }
  const [limbId] = LIMBS.filter((name) => CHAINS[name].parts.includes(id));
  const hand = CHAINS[limbId].kind === 'hand';
  const index = CHAINS[limbId].parts.indexOf(id);
  const points = ['origin', 'joint', 'wrist', 'end'].map((key) => solution.limbs[limbId][key]);
  const colors = hand ? ['#b46d51', '#cf986f', '#e1ae81'] : ['#536c71', '#667d7e', '#44625c'];
  const widths = hand ? [7, 6, 6] : [9, 7, 7];
  pixels(ctx, points[index], points[index + 1], widths[index], ink);
  pixels(ctx, points[index], points[index + 1], widths[index] - 2, colors[index]);
  if (index === 2) rect(ctx, points[3].x - 1, points[3].y - 1, 2, 2, hand ? '#f2c68e' : '#9bab86');
}

const drawOrder = [...LIMBS.map((id) => CHAINS[id].parts[0]), ...LIMBS.map((id) => CHAINS[id].parts[1]),
  'torso', 'pelvis', 'head', ...LIMBS.map((id) => CHAINS[id].parts[2])];

export class PixelRenderer {
  constructor(canvas, holds, skin = {}) {
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.ctx.imageSmoothingEnabled = false;
    this.holds = holds;
    this.skin = skin;
    this.wall = document.createElement('canvas');
    this.wall.width = WORLD.width;
    this.wall.height = WORLD.height;
    wallTexture(this.wall.getContext('2d'));
  }

  draw(climber, view) {
    const ctx = this.ctx;
    ctx.drawImage(this.wall, 0, 0);
    const bones = view.bones;
    for (const hold of this.holds) {
      drawHold(ctx, hold);
      if (hold.id === view.hover?.id) {
        const color = view.hover.ok ? '#416949' : '#a54d3e';
        const { x, y } = hold.position;
        const left = x - hold.size.width / 2 - 3;
        const right = x + hold.size.width / 2 + 2;
        for (const side of [left, right]) rect(ctx, side, y - 3, 1, 7, color);
        label(ctx, hold.id, x, y - hold.size.height / 2 - 7, color);
      }
    }

    const shadowX = climber.pose.position.x;
    block(ctx, [[shadowX - 14, 197, 28, 3, '#809382'], [shadowX - 10, 196, 20, 1, '#9da797']]);
    ctx.globalAlpha = bones ? 0.47 : 1;
    const parts = drawOrder.map((id, index) => ({ id, order: this.skin[id]?.layer ?? index })).sort((a, b) => a.order - b.order);
    for (const { id } of parts) {
      const sprite = this.skin[id];
      const bone = climber.solved.bones[id];
      if (sprite?.image?.complete && sprite.image.naturalWidth > 0) {
        const anchor = sprite.anchor ?? bone.anchor;
        const offset = sprite.offset ?? { x: 0, y: 0 };
        atBone(ctx, { ...bone, rotation: bone.rotation + (sprite.angleOffset ?? 0) }, () => {
          ctx.drawImage(sprite.image, Math.round(offset.x - anchor.x), Math.round(offset.y - anchor.y));
        });
      } else pixelPart(ctx, id, climber.solved);
    }
    ctx.globalAlpha = 1;
  }
}

export function drawDebug(ctx, climber, view) {
  const { solved } = climber;
  const nodes = ({ x, y }, color = '#fff1cb') => {
    rect(ctx, x - 1, y - 1, 3, 3, ink);
    rect(ctx, x, y, 1, 1, color);
  };
  if (view.bones) {
    pixels(ctx, solved.pelvis, solved.torso, 1, ink);
    pixels(ctx, solved.torso, solved.head, 1, ink);
    nodes(solved.torso);
    nodes(solved.head);
    for (const id of LIMBS) {
      const { origin, joint, wrist, end } = solved.limbs[id];
      const root = CHAINS[id].kind === 'hand' ? solved.torso : solved.pelvis;
      pixels(ctx, root, origin, 1, ink);
      pixels(ctx, origin, joint, 1, markerColors[id]);
      pixels(ctx, joint, wrist, 1, markerColors[id]);
      pixels(ctx, wrist, end, 1, markerColors[id]);
      [origin, joint, wrist].forEach((point) => nodes(point));
    }
  }
  for (const id of LIMBS) {
    if (id !== view.selection && !view.bones && !view.match) continue;
    const { target, actual, reachable } = climber.limbStatus(id);
    const r = id === view.selection ? 4 : 3;
    const color = reachable ? markerColors[id] : '#b54538';
    if (view.bones && (Math.abs(target.x - actual.x) > 1 || Math.abs(target.y - actual.y) > 1)) {
      pixels(ctx, actual, target, 1, color);
      nodes(actual);
    }
    if (target.x < 0 || target.x >= WORLD.width || target.y < 0 || target.y >= WORLD.height) continue;
    rect(ctx, target.x - r, target.y - r, r * 2 + 1, 1, chalk);
    rect(ctx, target.x - r, target.y + r, r * 2 + 1, 1, chalk);
    rect(ctx, target.x - r, target.y - r, 1, r * 2 + 1, color);
    rect(ctx, target.x + r, target.y - r, 1, r * 2 + 1, color);
  }
  if (view.bones || view.selection === 'pelvis') {
    const { x, y } = solved.centerOfMass;
    rect(ctx, x - 3, y, 7, 1, chalk);
    rect(ctx, x, y - 3, 1, 7, chalk);
    rect(ctx, x, y, 1, 1, '#c4772b');
  }
  nodes(solved.pelvis, view.selection === 'pelvis' ? '#f4bffc' : '#bca0c4');
}
