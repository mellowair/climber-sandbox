# 攀岩核心系统设计 V0.2

## 数据流

```mermaid
flowchart LR
  I[摇杆与肢体蓄力] --> A[单槽输入缓冲]
  A --> S[目标解析与候选搜索]
  W[岩墙与角色配置] --> S
  S --> T[30 Hz 约束过渡]
  T --> R[三维定长 IK 与部件重心]
  R --> P[姿态特征]
  P --> D[正视画布 侧视调试]
```

| 模块 | 职责 |
| --- | --- |
| `config.ts`、`model.ts`、`test-wall.ts` | 世界单位、骨骼和搜索参数、墙区、岩点及初始接触 |
| `holds.ts` | 命中、接触权限、Match 间距、岩点表面 Z 及实际接触位置 |
| `rig.ts`、`pose.ts` | 15 部件骨骼、四条三维解析 IK、固定接触检查和路径限制 |
| `pose-solver.ts` | `solvePose` 选择终点姿态，`solvePoseTick` 校验运动子步，`checkPose` 报告当前有效性和误差 |
| `center-of-mass.ts` | 逐部件质量中心和归一化三维重心，可用 `Simulation.setMass` 更新分布 |
| `wall-geometry.ts` | 单墙区角度、单位重力方向、侧面坐标变换和自动深度偏好 |
| `posture-metrics.ts` | 实时姿态、接触三维几何、支撑轴和重心数据 |
| `simulation.ts` | 接触和动作生命周期、失效反馈、调试自由目标、骨盆与躯干微调 |
| `pose-debug.ts`、`pose-side.ts` | 观测实际误差、部件与接触数据和侧视图 |
| `clock.ts`、`input.ts`、`limb-gestures.ts` | 固定计算步、鼠标键盘及多指操作、蓄力、短按和单槽输入缓冲 |
| `camera.ts`、`landscape.ts`、`renderer.ts` | 世界至像素投影、全墙预览和平滑跟随、横屏提示、贴图锚点 |

`main.ts` 使用 `new Simulation(TEST_WALL, { geometryOnly: true })`。旧实验入口及 `loads.ts`、`energy.ts` 继续运行既有自动回归测试。试玩的动作推进只使用几何约束。

## 状态与过渡

松手捕获方向、力度和微调意图。动作依次为 `Preparing → Detaching → Moving → Following → Contact → Settling`。蓄力和准备时保留当前接触，正式换点开始时释放移动肢体，其余肢体世界锚点贯穿所有子步。岩点内微调更新活动肢体的真实触点。中间子步无法保持骨长、有效关节和固定接触时保留最后合法姿态。到位后才建立新接触，缓冲在动作退出后的同一个计算步重新解析。

暂停和调试窗口冻结自动步进。`Simulation.stepPose()` 单步推进 1/30 秒并恢复之前的暂停标记。页面切到后台或转屏时清空计时与指针缓冲。视口变化只改变投影，原有摄像机 `inspect` 和 `zoomAt` 接口可供后续地图使用。

## 第三阶段数据接口

- 使用 `Simulation.posture` 的 `PostureMetrics`。它包含 `center`、`centerVelocity`、`pelvis`、`chest`、`head`、`lean`、`pitch`、`depths`、`wall` 和 `gravity`。位置以米为单位，速度为 m/s，姿态角以弧度为单位，`wall.angleDeg` 以度为单位。
- `limbs` 提供肩髋、肘膝、腕踝和末端，逐段实测长度、单位段方向、伸展率、关节角、当前绑定状态与自由肢体质心。肢体方向是几何量。
- `contacts` 提供肢体、岩点 ID、墙区、世界接触点、重心到接触点的向量和末端误差。`axes` 给出每对接触点的轴向、长度和正交重心力臂，可供后续静力系统选用。
- `checkCurrentPose()` 校验已接受姿态。`poseReport` 提供最近尝试的失败原因、候选数量、耗时和位移。`debugReach(limb, point, 'free' | 'grip')` 区分主动配重输入和目标抓空。`shiftBody(delta, leanDelta, pitchDelta)` 用于独立身体微调。

接入新测试墙时向 `Simulation` 提供新的 `WallLayout`，岩点 `wallRegion` 可用于多墙区扩展。贴图用按骨骼名称索引的 `Skin` 注册，保存 `image`、`pivot`、`offset`、`angleOffset` 和 `layer`。世界坐标和贴图像素规格保持独立。
