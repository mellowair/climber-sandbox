import { v } from './math.ts';
import type { Vec3 } from './math.ts';
import { LIMBS } from './model.ts';
import type { Simulation } from './simulation.ts';
import { gravityDirection, wallSide } from './wall-geometry.ts';

export function drawPoseSide(canvas: HTMLCanvasElement, sim: Simulation, options: { com: boolean; mass: boolean; gravity: boolean; contacts: boolean; bones: boolean }) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  const { rig, wallAngle } = sim;
  const wall = sim.wallPanels.length ? [sim.wallPanels[0].origin, ...sim.wallPanels.map((panel) => panel.finish)]
    : [v(0, rig.pelvis.y - 1.08), v(0, rig.pelvis.y + 1.08)];
  const project = (p: Vec3) => sim.wallPanels.length ? { x: p.z, y: p.y } : wallSide(p, wallAngle);
  const bones = Object.values(rig.bones);
  const reference = [...wall, ...bones.flatMap((bone) => [bone.start, bone.end])].map(project);
  const left = Math.min(...reference.map((p) => p.x));
  const right = Math.max(...reference.map((p) => p.x));
  const bottom = Math.min(...reference.map((p) => p.y));
  const top = Math.max(...reference.map((p) => p.y));
  const pixels = Math.min((width - 34) / Math.max(.1, right - left), (height - 28) / Math.max(.1, top - bottom));
  const drawPoint = (p: Vec3) => {
    const side = project(p);
    return [width / 2 + (side.x - (left + right) / 2) * pixels, height / 2 - (side.y - (bottom + top) / 2) * pixels] as const;
  };
  const line = (a: Vec3, b: Vec3, color: string, size = 1) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = size;
    ctx.beginPath();
    ctx.moveTo(...drawPoint(a));
    ctx.lineTo(...drawPoint(b));
    ctx.stroke();
  };
  const dotAt = (p: Vec3, color: string, size: number) => {
    const [x, y] = drawPoint(p);
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x - size / 2), Math.round(y - size / 2), size, size);
  };
  ctx.fillStyle = '#172622';
  ctx.fillRect(0, 0, width, height);
  for (let i = 1; i < wall.length; i++) line(wall[i-1], wall[i], '#d4bb96', 3);
  for (const bone of options.bones ? bones : [rig.bones.torso, rig.bones.head]) line(bone.start, bone.end, '#a9c7b7', 2);
  for (const p of [rig.pelvis, rig.chest, ...(options.com ? [rig.centerOfMass] : [])]) {
    const panel = sim.panelAt(p);
    line(panel ? panel.at({ ...panel.local(p), z: 0 }) : v(0, p.y), p, '#789996');
    dotAt(p, p === rig.centerOfMass ? '#ead989' : '#b8dcd0', 4);
  }
  if (options.mass) for (const part of rig.massPoints) dotAt(part.position, '#eab16f', 3);
  if (options.contacts) for (const id of LIMBS) {
    const contact = sim.limbs[id].contact;
    if (contact) dotAt(contact.point, '#9ee692', 5);
  }
  if (options.contacts) for (const axis of sim.posture.axes) line(...axis.points, '#80ab77');
  if (options.gravity) {
    const g = project(sim.wallPanels.length ? v(0, -1) : gravityDirection(wallAngle));
    ctx.fillStyle = '#ee9579';
    ctx.font = '12px sans-serif';
    ctx.fillText('g', 9, 15);
    ctx.strokeStyle = '#ee9579';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(15, 21);
    ctx.lineTo(15 + g.x * 24, 21 - g.y * 24);
    ctx.lineTo(11, 40);
    ctx.moveTo(15, 45);
    ctx.lineTo(19, 40);
    ctx.stroke();
  }
}
