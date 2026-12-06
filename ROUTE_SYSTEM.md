# 第六阶段 · 线路游玩系统

## 当前公开线路

公开选择页只提供「折角」（`folded`），难度为「进阶」，风格为「综合」。旧短线路只保留在自动测试。`?route=folded` 可直接打开预览，随后可返回选择页。选择页只列出已登记且可用的线路。

| 墙段 ID | 墙面 | 倾角 |
| --- | --- | --- |
| `slab` | 平衡墙 | −12° |
| `vertical` | 垂直墙 | 0° |
| `slope` | 小仰角 | 15° |
| `steep` | 大仰角 | 45° |
| `roof` | 屋檐 | 90° |

整墙宽 10.4 米，垂直高度约 5.07 米。12 个岩点中有 10 个主要岩点和 `C02`、`H01` 两个可选岩点。`J01`、`J02` 为起始手点，`F01`、`F02` 为起始脚点。`V01` 是可踩踏的 Volume，`M01` 和 `R03` 可以并手。屋檐 Jug `R03` 为结束点，默认要求双手分别抓住有效区域并连续稳定控制 1 秒。

## 线路配置

用 `defineRoute()` 定义线路。公开入口从 `ROUTES` 读取 `available` 线路。「折角」以 `GYM_ROUTE` 为场地基础。新增线路时使用唯一且稳定的 `id`，成绩将按该 ID 归档。[线路配置](src/route-data.ts) · [场地几何](src/test-wall.ts)

| 配置 | 内容 |
| --- | --- |
| `id`、`name`、`label`、`difficulty`、`style`、`description`、`status` | 稳定编号、卡片名称、墙面显示名、难度、风格、描述和 `draft`、`available`、`archived` 状态 |
| `segments` | 墙段 ID、尺寸、厚度、角度、世界起点、偏转、材质和实体碰撞。`after` 引用已经声明的上一段，未设置 `origin` 时沿用上一段的结束边作为起点 |
| `holds` | 岩点 ID、墙段、形状、旋转、表面位置、摩擦、受力方向、接触区和并点容量 |
| `initialPose`、`initialContacts`、`startHoldIds` | 初始人物姿态、每只手脚对应的岩点及岩点局部偏移、预览的起点标记 |
| `startSpawnPosition`、`landingZone` | 返回起点的骨盆世界坐标，以及保护垫的世界 X/Z 范围和表面高度 |
| `routeHoldIds`、`optionalHoldIds` | 主要与可选岩点。两组均可使用，场景中的其他岩点仍可显示并阻挡动作 |
| `specialHolds`、`progress`、`top` | 特殊岩点标签、进度里程碑与结束点规则 |
| `rules`、`segments[].routeRules`、`holdRules` | 线路默认规则覆盖及墙段、岩点局部覆盖 |

岩点 `position.x`、`position.y`、`position.z` 使用墙段局部坐标，单位为米，依次对应墙面横向、沿墙向上、向墙外。`position.z` 表示岩点外表面最远处，`baseDepth` 表示底部深度，`size.x` 和 `size.y` 分别是半宽和半高。手脚可用区及最佳区域沿用 `contactPatches`，并点能力沿用 `contactCapacity`，Volume 各面沿用 `volumeSurfaces`。墙段材质可以配置颜色，墙面摩擦参与实际抵墙支撑。

`Simulation` 由同一份 `RouteData` 构建墙段 `SegmentFrame` 与岩点 `HoldVolume`。3D 全墙预览、Canvas 爬墙、碰撞及接触都读取这一组几何。预览可看起终点、墙面折角、岩点及 Volume，并支持旋转缩放。3D 不可用时显示同一场景的 2D 全墙图。正式攀爬使用人物跟随镜头。

下面的配置片段可放在 `FOLDED_ROUTE` 定义之后。它演示如何修改岩点、墙段和风格。将线路设为 `available` 并登记到 `ROUTES` 后，选择页才会列出该线路。

```ts
const draft = defineRoute({
  ...FOLDED_ROUTE,
  id: 'folded-balance',
  name: '折角平衡草稿',
  label: '折角平衡草稿',
  style: 'Balance',
  status: 'draft',
  holds: FOLDED_ROUTE.holds.map((hold) => hold.id === 'C02'
    ? { ...hold, position: { ...hold.position, x: .59 }, rotationDeg: -12 }
    : hold),
  segments: FOLDED_ROUTE.segments.map((segment) => segment.id === 'slope'
    ? { ...segment, angle: 17, routeRules: { staminaCostMultiplier: 1.10 } }
    : segment),
  rules: { minimumContactQuality: { foot: .35 }, timeLimitSeconds: 90 },
  holdRules: { C02: { minimumContactQuality: { hand: .40 } } },
  top: { ...FOLDED_ROUTE.top, requiredHands: 2, controlSeconds: 1.2 },
});
```

作者可在 `initialContacts` 中逐一替换四肢起点，同步维护 `startHoldIds`。替换结束点时，同步修改 `top.holdId`、`finishHoldIds` 和最后一个进度里程碑。`defineRoute()` 检查标识、引用、几何范围和规则参数。正式开始时还会验证四肢锚点在实际姿态下的可行性。

## 风格和规则

规则优先级从低到高为风格默认值、线路覆盖、当前目标墙段覆盖、目标岩点覆盖。手与脚的质量下限可分开写。整条线路共用的力量、核心、计时和 Dyno 次数条件写在 `rules`。墙角、接触力和骨骼继续按实际三维几何计算。

| 风格 | 手部/脚部最低质量 | 力量/核心下限 | 完攀前 Dyno 次数 | 体力消耗倍率 | MATCH 窗口倍率 |
| --- | --- | --- | --- | --- | --- |
| `Power` 力量 | 0.12 / 0.12 | 55 / 55 | 0 | 1.16 | 1.00 |
| `Balance` 平衡 | 0.18 / 0.45 | 0 / 0 | 0 | 0.90 | 1.00 |
| `DynamicCoordination` 动态协调 | 0.20 / 0.16 | 0 / 0 | 1 | 1.06 | 0.88 |
| `Mixed` 综合 | 0 / 0 | 0 / 0 | 0 | 1.00 | 1.00 |

默认允许 Dyno，`timeLimitSeconds: null` 表示不限时。`top` 可配置手数、有效区域、稳定控制时间、最大平移和角速度及持续负荷率。

- 直接移动、蓄力及 Dyno 分别检查操作肢体的 `minimumStrength` 和人物的 `minimumCore`。建立接触时按该手部或脚部规则检查实际位置质量 `K_position`。配置的初始锚点在开始挑战时走独立的几何检验。
- `allowDyno` 可控制全线或特定目标的动态动作。`minimumDynos` 只累计获得真实支撑发力且超过最小起跳阈值的动作，用于完攀条件。成绩中的 Dyno 次数另外累计实际发动的动态动作事件。`matchWindowMultiplier` 从目标或起始支点解析，给空中并手计时乘以指定倍率。
- 持续体力消耗按当前接触点所在墙段和岩点计费，自由肢体沿用线路倍率。单次移动按实际或计划目标计费，必要时沿用起始接触。换点、并点与抓点冲击用实际岩点，动态起跳用计划目标或原支撑。倍率只作用于正向消耗。
- 线路计时到达 `timeLimitSeconds` 后进入实体掉落流程。`slowMotion` 和 `specialHolds` 中的自定义标签是扩展字段。Volume 和并手由各岩点现有几何与接触定义驱动。

## 游玩状态转换

| 当前状态 | 下一状态 | 条件 |
| --- | --- | --- |
| `RouteSelection` | `RoutePreview` | 选择已开放线路 |
| `RoutePreview` | `Ready` | 首次点击开始 |
| `Ready` | `Climbing` 或 `RoutePreview` | 重置当前尝试并通过起始校验后开始，校验失败返回预览 |
| `Climbing` | `Completed` | 实际结束点接触满足稳定控制和线路规则 |
| `Climbing` | `Falling` | 已确定失去有效支撑，或触发线路时间上限 |
| `Falling` | `Failed` | 继续运行已有掉落与落地过程，结束后记录失败 |
| `Completed` | `Result` | 完攀反馈后显示结算 |
| `Failed` | `Retry` → `Ready` | 保存一次失败并显示简短反馈，随后自动回到同线路的起始姿态 |
| `Failed` | `Result` | 比赛模式的总时限耗尽 |
| `Result` | `Retry` → `Ready` | 重新挑战，同线路重新校验起步 |
| `Result` | `RoutePreview` 或 `RouteSelection` | 查看线路或返回选择 |

正在进行的 Dyno 与有效的空中补抓窗口可以继续完成。确认掉落后停止攀爬输入，计时冻结在判定掉落时刻，画面继续播放下坠及落地。开始新尝试时重建起步锚点、动作、惯性与碰撞状态，练习模式恢复四肢体力与疲劳。原有模拟层仍可按模式继承疲劳，公开游玩流程使用练习语义。

## 进度和成绩

`progress` 按顺序排列目标里程碑。`holdIds` 可列出同一层级的多个可替代岩点，`limbs` 可限制哪些肢体的合法抓点或踩点计入进度。进度保留尝试内达到的最高层级，允许玩家用不同走法越过中间点。对于 N 层里程碑，首次达到第 k 层计为 `k / (N + 1)`，只有受控完攀才记为 100%。世界高度、摄像机位置和瞄准目标不会计入成绩。

「折角」的顺序为 `C02` → `H01` 或 `E01` → `M01` → `P02` 或 `S02` → `R03`，这五层都使用有效手部接触。最后一层触点计为约 83%，双手稳定完成才记为 100%。

结算保存线路 ID、尝试编号、成功或失败、用时与成功完攀用时、最高进度、四肢剩余体力、实际总消耗、Dyno 次数、掉落次数、结束时间及失败原因。实际总消耗累计已支付的动作成本与持续成本，期间恢复的体力不冲减该值。每条线路在浏览器独立保留最近 50 次结算和曾经最快的成功时间。结果页显示最近 5 次。开始尝试即预留编号，刷新后继续递增。存储不可用时仍可在当前页面结算。
