import { deg, length, sub } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS } from './model.ts';
import type { Limb } from './model.ts';
import { drawPoseSide } from './pose-side.ts';
import { limbPole, poseFailureText } from './pose-solver.ts';
import { chainFor } from './rig.ts';
import { manualBodyRange, manualJointRange } from './pose.ts';
import { LIMB_LABELS } from './simulation.ts';
import type { PoseActionPhase, Simulation } from './simulation.ts';
import { ACTION_LABELS } from './climb-motion.ts';
import { FAILURE_LABELS } from './stability.ts';
import { BODY_ABILITIES, BODY_GROWTH, readAbility } from './support-profile.ts';

const phaseText: Record<PoseActionPhase, string> = {
  Preparing: '准备', Driving: '踩点蹬伸', Detaching: '解除原接触', Moving: '重心转移', Following: '主动伸手', Contact: '确认接触', Settling: '稳定姿态', Returning: '沿已验证路径归位',
};
const assign = (element: HTMLElement, value: string) => { if (element.textContent !== value) element.textContent = value; };
const vector = (point: Vec3, precision = 3) => [point.x, point.y, point.z].map((n) => n.toFixed(precision)).join(' / ');
const percent = (value: number) => `${Math.round(value * 100)}%`;
const angle = (value: number) => `${deg(value).toFixed(1)}°`;
const staticNames = { centered: '正身移动', rotate: '侧身调整', 'drop-knee': '折膝', flag: '旗式平衡' };
const flagNames = { side: '标准旗式', inside: '内侧旗式', back: '后侧交叉', outside: '外侧旗式', wall: '抵墙', hang: '自然下垂' };

export function mountPoseDebug(sim: Simulation, control: () => { enabled: boolean; subject: Limb }) {
  const manual = document.querySelector<HTMLElement>('#manual-pose-metrics')!;
  const metrics = document.querySelector('#physics-metrics')!;
  const rows = document.querySelector('#force-rows')!;
  const canvas = document.querySelector<HTMLCanvasElement>('#pose-side')!;
  const input = (id: string) => document.querySelector<HTMLInputElement>(id)!;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-debug-reach]')) {
    button.addEventListener('click', () => {
      const limb = input('#debug-limb').value as Limb;
      sim.debugReach(limb, { x: input('#reach-x').valueAsNumber, y: input('#reach-y').valueAsNumber, z: input('#reach-z').valueAsNumber },
        button.dataset.debugReach === 'grip' ? 'grip' : 'free');
    });
  }
  const labels = ['骨盆 XYZ · m', '重心 XYZ · m', '重心速度 · m/s', '躯干 XYZ · m', '骨盆 / 肩部 / 重心 Z · m',
    '墙角 / 横倾 / 俯仰', '重力方向 XYZ', '接触 / 支撑轴', '当前姿态', '最近求解', '最大骨长 / 接触误差 · m', '最大关节误差 · rad',
    '动作 / 发力方式', '峰值重心速度 · m/s', '启动速度 XYZ · m/s', '重心接触速度 XYZ · m/s',
    '力度 / 蓄力', '肢体接触速度 XYZ · m/s', '法向接触速度 · m/s', '动态重心位移 XYZ · m',
    '身体运动状态', '有效质量 · kg', '接触动能 · J', '接触冲击 · N', '分担冲击（左手 / 右手 / 左脚 / 右脚）· N',
    '冲击分担未满足 · N', '动态冲击负荷 · N', '动态冲击失稳',
    '可达判定', '肩部或髋部世界 XYZ', '候选接触世界 XYZ', '目标距离 / 最大肢体可达 · m',
    '碰撞部位 / 对象 / 深度', '碰撞修正结果', '结束点 / 绑定肢体', '完攀进度', '完攀中断原因', '接触距最佳区域及位置质量',
    '脚点独立支撑', '连续脱落顺序', '绕行路径 / 失败原因', '绕行额外体力', '骨盆转角 / 躯干扭转 / 角速度', '接触承载系数', '当前属性组',
    '原始动作输入 / 蓄力', '全身动作方案 / 实际阶段', '推进脚 / 离点脚 / 张力脚 / 支撑手', '主动脱脚时刻', '推进脚反作用力 XYZ',
    '骨盆 / 肩部位移 XYZ · m', '协同动作重心变化 XYZ · m', '蹬伸时各肢体负荷率', '核心 / 身体张力负荷率',
    '转脚 / 左右膝弯曲角', '自由腿 / 重心位移', '协同接触 / 速度 / 冲击', '可达级别 / 失败阶段',
    '蹬伸身体速度 / 足压', '脚部瞬时发力支出 / 当前持续率', '前后肩到目标 / 最大臂展', '发力前后各肢体体力'];
  const outputs = labels.map((label) => {
    const block = document.createElement('div');
    const caption = document.createElement('span');
    const output = document.createElement('strong');
    caption.textContent = label;
    output.dataset.metric = label;
    block.append(caption, output);
    metrics.append(block);
    return output;
  });
  const cells = limbMap((id) => {
    const row = document.createElement('tr');
    const label = document.createElement('th');
    label.textContent = LIMB_LABELS[id];
    label.scope = 'row';
    const values = Array.from({ length: 10 }, () => document.createElement('td'));
    row.append(label, ...values);
    rows.append(row);
    return values;
  });

  return (fps: number) => {
    if (manual.parentElement?.matches('[open]')) {
      const { enabled, subject } = control();
      const data = sim.manualPostureReport;
      const foot = data?.input.subject;
      const rig = foot ? sim.rig.limbs[foot] : undefined;
      const limit = foot ? chainFor(sim.body, sim.abilities, sim.pose, foot) : undefined;
      const degrees = (p?: Vec3) => p ? vector({ x: deg(p.x), y: deg(p.y), z: deg(p.z) }, 1) + '°' : '—';
      const rates = (loads?: Partial<Record<Limb, number>>) => loads ? LIMBS.map((id) => percent(loads[id] ?? 0)).join(' / ') : '—';
      const actual = data?.accepted;
      const requested = data?.requested;
      const history = sim.savedPosture;
      const joint = data?.joints;
      assign(manual, [
        `${enabled ? '腿部姿态' : '移动'} · ${LIMB_LABELS[subject]} · 墙段 ${data?.panel ?? '—'}`,
        `姿态 ${history.phase} · 偏好权重 ${percent(history.weight)} · 控制 ${history.foot ?? '自动'} · 结束原因 ${history.reason ?? '—'}`,
        `摇杆屏幕 ${data ? `${data.input.screen.x.toFixed(2)} / ${data.input.screen.y.toFixed(2)}` : '—'} · 墙面 ${data?.input.wall.x.toFixed(2) ?? '—'} / ${data?.input.wall.y.toFixed(2) ?? '—'}`,
        `Pole 请求 ${data?.requestedPole ? vector(data.requestedPole) : '—'} · 实际 ${rig ? vector(limbPole(rig)) : '—'}`,
        `骨盆旋转 XYZ ${degrees(requested?.wallRotation)} → ${degrees(actual?.wallRotation)} · 躯干扭转 ${angle(actual?.torsoTurn ?? 0)}`,
        `髋部旋转 ${requested && foot ? angle(requested.jointTurn?.[foot] ?? 0) : '—'} → ${actual && foot ? angle(actual.jointTurn?.[foot] ?? 0) : '—'}`,
        `当前关节限幅 ±${angle(manualJointRange(sim.abilities.Flexibility))} · 身体旋转限幅 ±${angle(manualBodyRange(sim.abilities.Flexibility))}`,
        limit && rig ? `根关节 ${angle(rig.baseAngle)} / ${angle(limit.baseLimit)} · 肘膝 ${angle(rig.flex)} [${angle(limit.minFlex)}, ${angle(limit.maxFlex)}] · 手腕脚踝 ${angle(rig.terminalAngle)} [${angle(limit.terminalRange.min)}, ${angle(limit.terminalRange.max)}]` : '',
        rig ? `髋 ${vector(rig.root)} · 膝 ${vector(rig.joint)} · 鞋尖 ${vector(rig.end)}` : '',
        joint ? `弯曲平面请求 ${angle(joint.requested)} · 当前 ${angle(joint.bend)} / ±${angle(joint.sector)} · 膝轴向自由度 ${angle(joint.axial)}` : '',
        joint ? `踩点 ${joint.planted ? vector(joint.planted) : '自由'} · 鞋底 ${joint.shoe === undefined ? '—' : angle(joint.shoe)} · 骨盆请求 Δ ${vector(joint.pelvisDelta)} m` : '',
        `重心 m ${data ? vector(data.before) + ' → ' + vector(data.after) : '—'} · 核心 ${data?.coreBefore == null ? '—' : percent(data.coreBefore)} → ${data?.coreAfter == null ? '—' : percent(data.coreAfter)}`,
        `负荷 左手 / 右手 / 左脚 / 右脚 · ${rates(data?.loadBefore)} → ${rates(data?.loadAfter)}`,
        `结果 ${data?.outcome ?? '—'} · ${data?.reason ?? data?.postureLimit ?? '—'} · ${data?.result?.collision?.part ?? '—'} / ${data?.result?.collision?.obstacle ?? '—'}`,
        `已检查候选 ${data?.trials ?? 0} · ${data?.milliseconds.toFixed(2) ?? '—'} ms`,
        ...(data?.rejected.map(({ layer, reason, candidates, part, obstacle, boundary }) => `${layer} · ${reason} · ${candidates} · ${part ?? '—'} / ${obstacle ?? '—'}`
          + (boundary ? ` · ${LIMB_LABELS[boundary.limb]} ${(boundary.jointStep * 100).toFixed(1)} cm / ${angle(boundary.swing)}` : '')) ?? []),
      ].filter(Boolean).join('\n'));
    }
    const posture = sim.posture;
    const check = sim.checkCurrentPose();
    const report = sim.poseReport;
    const action = sim.actionTelemetry;
    const reach = sim.reachDebug;
    const phase = sim.dynamic?.stage ?? sim.motion?.stage;
    const error = Math.max(0, ...Object.values(check.contactErrors));
    const collision = sim.lastDynamicCollision ?? report?.collision ?? check.collision;
    const top = sim.topStatus;
    const qualities = LIMBS.flatMap((id) => {
      const pin = sim.limbs[id].contact;
      if (!pin) return [];
      return [`${LIMB_LABELS[id]} ${pin.optimalDistance === undefined ? '—' : (pin.optimalDistance * 100).toFixed(1) + ' cm'} · ${(pin.quality * 100).toFixed(0)}%`];
    });
    const checkFeet = sim.footSupportCheck;
    const detour = sim.avoidance;
    const active = sim.support?.limbs[input('#debug-limb').value as Limb];
    const product = (factors: number[]) => factors.map((value) => value.toFixed(2)).join(' × ');
    const factors = active ? `接触 ${product([active.holdQuality, active.positionQuality, active.directionQuality, active.fitFactor,
      active.engagement, active.fatigueFactor])} · 肌力 ${product([active.jointFactor, active.fatigueFactor])}` : '—';
    const ratings = [...BODY_ABILITIES, ...BODY_GROWTH].map((attribute) => readAbility(sim.profile, attribute));
    for (const limb of LIMBS) {
      const strength = isHand(limb) ? ['Strength', 'FingerStrength', 'GripStrength'] as const : ['LegStrength'] as const;
      for (const attribute of [...strength, 'Power', 'Endurance', 'Recovery'] as const) {
        ratings.push(readAbility(sim.profile, attribute, { limb }));
      }
    }
    const highest = Math.max(...ratings);
    const profileLabel = ratings.every((rating) => rating === highest) ? String(highest) : `自定义 · 最高 ${highest}`;
    const releaseLabels = { ...FAILURE_LABELS, manual: '主动释放', constraint: '运动约束', impact: '抓点冲击', push: '蹬离', load: '负荷' };
    const drive = sim.wholeBodyDrive;
    const staticPose = sim.wholeBodyStatic;
    const driveSample = drive?.samples.at(-1);
    const intent = drive?.intent ?? sim.lastReachInput;
    const bodyTension = sim.support?.bodyTension;
    const leftFoot = sim.limbs.leftFoot.contact?.placement?.footprint;
    const rightFoot = sim.limbs.rightFoot.contact?.placement?.footprint;
    const levels = sim.reachLevels;
    const planName = drive ? ({ Frontal: '正身协同', Rotational: '侧身协同', Supported: '其他有支撑发力' } as const)[drive.plan.kind]
      : staticPose ? staticNames[staticPose.technique] : '—';
    const technicalFailure = drive?.failure ?? levels?.result ?? reach?.failure;
    const values = [vector(posture.pelvis), vector(posture.center), vector(posture.centerVelocity), vector(posture.chest),
      [posture.depths.pelvis, posture.depths.shoulders[0], posture.depths.center].map((n) => n.toFixed(3)).join(' / '),
      [posture.wallAngle, deg(posture.lean), deg(posture.pitch)].map((n) => n.toFixed(1) + '°').join(' / '),
      vector(posture.gravity), `${posture.contacts.length} / ${posture.axes.length}`,
      check.reason ? poseFailureText[check.reason] : phase ? '可行 · ' + phaseText[phase] : '可行',
      report ? `${report.reason ? poseFailureText[report.reason] : '通过'} · ${report.milliseconds.toFixed(2)} ms · ${report.candidates} 候选 · Δ ${report.displacement.toFixed(3)} m` : '—',
      `${check.boneError.toExponential(1)} / ${error.toExponential(1)}`, check.jointError.toExponential(1),
      action.tier ? `${ACTION_LABELS[action.tier]} · ${action.drive === 'hand' ? '手部出手' : '脚部蹬伸'}` : '—',
      action.peakSpeed.toFixed(3), vector(action.launchVelocity), vector(action.landingVelocity),
      `${(action.force * 100).toFixed(0)}% / ${(action.charge * 100).toFixed(0)}%`, vector(action.contactVelocity),
      action.impactSpeed.toFixed(3), vector(action.centerChange), sim.bodyState, sim.dynamic?.effectiveMass.toFixed(1) ?? '—',
      sim.dynamic?.energy.toFixed(1) ?? '—', sim.dynamic?.impactForce.toFixed(1) ?? '—',
      ...(sim.dynamic ? [sim.dynamic.impactShares, sim.dynamic.impactResidual, sim.dynamic.loads, sim.dynamic.instability]
        .map((sample) => typeof sample === 'number' ? sample.toFixed(2) : LIMBS.map((id) => sample[id].toFixed(2)).join(' / ')) : ['—', '—', '—', '—']),
      reach ? LIMB_LABELS[reach.limb] + ' · ' + (reach.failure ?? '通过') : '—', reach ? vector(reach.root) : '—',
      reach ? vector(reach.goal) : '—', reach ? reach.distance.toFixed(3) + ' / ' + reach.maximum.toFixed(3) : '—',
      collision ? `${collision.part} / ${collision.obstacle} / ${(1000 * collision.depth).toFixed(1)} mm` : '—',
      collision ? ((sim.lastDynamicCollision?.corrected ?? report?.corrected) ? '已接受合法姿态' : '保留最后合法姿态') : '—',
      top.holdId ? `${top.holdId} · ${top.hands.map((id) => LIMB_LABELS[id]).join('、') || '无'}` : '—',
      `${sim.topTime.toFixed(2)} / ${top.seconds.toFixed(2)} s`,
      sim.completed ? '已完成' : sim.lastTopInterruption || top.reason || '—', qualities.join(' ｜ ') || '—',
      checkFeet ? `${checkFeet.feasible ? '可站立' : checkFeet.reason} · 支撑 ${Math.round(100 * checkFeet.lift)}% · 力/力矩残差 ${checkFeet.force.toFixed(2)}/${checkFeet.moment.toFixed(2)}` : '—',
      sim.supportCascade.map(({ limb, cause }) => LIMB_LABELS[limb] + ' ' + releaseLabels[cause]).join(' → ') || '—',
      detour ? `${detour.obstacle} · ${detour.candidates.length} 条 · ${detour.reason || '已采用'}` : '—',
      detour ? detour.extra.toFixed(2) : '—', `${angle(sim.pose.turn ?? 0)} / ${angle(sim.pose.torsoTurn ?? 0)} / ${angle(sim.yawVelocity)}/s`,
      factors, profileLabel,
      intent ? `${LIMB_LABELS[intent.limb]} · ${intent.direction.x.toFixed(2)} / ${intent.direction.y.toFixed(2)} · ${percent(intent.charge ?? 0)}` : '—',
      `${planName} · ${phase ? phaseText[phase] : sim.bodyState}${staticPose?.kneeDrive && !drive
        ? ` · 膝降 ${(staticPose.kneeDrive.kneeDrop * 100).toFixed(1)} cm · 同侧髋近墙 ${(staticPose.kneeDrive.hipIn * 100).toFixed(1)} cm · 足压 ${staticPose.kneeDrive.footPressure.toFixed(1)} U` : ''}`,
      drive ? [drive.plan.pushFoot, drive.plan.releaseFoot, drive.plan.tensionFoot, drive.plan.supportHand].map((id) => id ? LIMB_LABELS[id] : '—').join(' / ') : '—',
      drive?.releaseTime !== undefined ? `${drive.releaseTime.toFixed(3)} s` : '—',
      driveSample ? vector(driveSample.reaction, 1) : '—',
      drive ? `${vector(sub(sim.pose.pelvis, drive.start.pose.pelvis))} ｜ ${vector(sub(sim.rig.limbs[drive.intent.limb].root,
        drive.start.limbs[drive.intent.limb].root))}` : '—',
      drive ? vector(sub(sim.rig.centerOfMass, drive.start.centerOfMass)) : '—',
      driveSample ? LIMBS.map((id) => percent(driveSample.loads[id])).join(' / ') : '—',
      sim.support && bodyTension ? `${percent(sim.support.core.ratio)} / ${percent(bodyTension.ratio)}${bodyTension.feet.length
        ? ` · ${bodyTension.feet.map((id) => LIMB_LABELS[id]).join('、')}` : ''}` : '—',
      `${[leftFoot, rightFoot].map((foot) => foot ? angle(foot.angle) : '—').join(' / ')} ｜ ${[sim.rig.limbs.leftFoot, sim.rig.limbs.rightFoot]
        .map((foot) => angle(foot.flex)).join(' / ')}`,
      drive?.flag ? `${LIMB_LABELS[drive.flag.limb]} · 外展 ${(drive.flag.side * 100).toFixed(1)} cm · 重力力臂 ${drive.flag.before?.toFixed(4) ?? '—'} → ${drive.flag.after?.toFixed(4) ?? '—'} m`
      : staticPose?.flag ? `${LIMB_LABELS[staticPose.flag.limb]} · ${flagNames[staticPose.flag.style]} · Δ ${vector(sub(staticPose.centerAfter, staticPose.centerBefore))} m`
        + (staticPose.benefit ? ` · 重力臂 ${staticPose.benefit.leverBefore.toFixed(3)}→${staticPose.benefit.leverAfter.toFixed(3)} m · 力矩残差 ${staticPose.benefit.momentBefore.toFixed(3)}→${staticPose.benefit.momentAfter.toFixed(3)}` : '') : '—',
      drive?.catch ? `${drive.catch.holdId} · ${vector(drive.catch.point)} · ${drive.catch.bodySpeed.toFixed(2)} / ${drive.catch.handSpeed.toFixed(2)} m/s · ${length(drive.catch.force).toFixed(1)} · ${percent(drive.catch.ratio)}` : '—',
      `${levels ? `L${levels.allowed}` : '—'} · ${technicalFailure ?? '—'}${drive?.failurePhase ? ` · ${phaseText[drive.failurePhase]}` : ''}${technicalFailure && report?.reason ? ` · ${poseFailureText[report.reason]}` : ''}`,
      driveSample ? `${vector(driveSample.velocity)} m/s · ${driveSample.pressure.toFixed(1)} U` : '—',
      ['leftFoot', 'rightFoot'].map((id) => {
        const foot = id as Limb;
        return `${LIMB_LABELS[foot]} ${(drive?.energy ? drive.energy.points * drive.energy.shares[foot] : 0).toFixed(2)} / ${sim.limbs[foot].staminaChangeRate.toFixed(2)}/s`;
      }).join(' ｜ '),
      drive?.catch ? `${length(sub(drive.start.limbs[drive.intent.limb].root, drive.catch.point)).toFixed(3)} → ${length(sub((drive.end?.limbs[drive.intent.limb] ?? sim.rig.limbs[drive.intent.limb]).root, drive.catch.point)).toFixed(3)} / ${drive.start.limbs[drive.intent.limb].maxReach.toFixed(3)} m` : '—',
      drive ? LIMBS.map((id) => `${LIMB_LABELS[id]} ${drive.start.limbs[id].stamina.toFixed(1)}→${(drive.end?.limbs[id].stamina ?? sim.limbs[id].stamina).toFixed(1)}`).join(' ｜ ') : '—'];
    outputs.forEach((output, index) => assign(output, values[index]));
    for (const id of LIMBS) {
      const { root, joint, wrist, end, lengths, extension, bend, baseAngle, minReach, maxReach, state } = posture.limbs[id];
      const contact = sim.limbs[id].contact;
      const fingers = contact?.placement?.fingers;
      const hold = contact ? contact.hold.id + (fingers ? ` · ${fingers} 指` : '') : state;
      const target = (sim.actionLimb === id ? sim.actionTarget : undefined) ?? contact?.point ?? sim.limbs[id].point;
      const data = [hold, vector(target), vector(end), vector(root), vector(joint), vector(wrist),
        lengths.map((n) => n.toFixed(4)).join(' / '), `${(extension * 100).toFixed(1)}% · ${minReach.toFixed(3)}–${maxReach.toFixed(3)} m`,
        [baseAngle, bend, sim.rig.limbs[id].terminalAngle].map((angle) => deg(angle).toFixed(1) + '°').join(' / '),
        check.contactErrors[id]?.toExponential(1) ?? '—'];
      cells[id].forEach((cell, index) => assign(cell, data[index]));
    }
    assign(document.querySelector('#sim-fps')!, fps ? `${Math.round(fps)} FPS` : '— FPS');
    const state = document.querySelector<HTMLElement>('#global-state')!;
    assign(state, check.feasible ? '姿态可行' : '姿态异常');
    state.dataset.tone = check.feasible ? 'normal' : 'warn';
    drawPoseSide(canvas, sim, { com: input('#draw-com').checked, mass: input('#draw-mass').checked,
      gravity: input('#draw-gravity').checked, contacts: input('#draw-contacts').checked, bones: input('#bones').checked });
  };
}
