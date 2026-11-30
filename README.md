# 攀岩实验场 V0.3.2

在 12 点测试线「折角」出手、换脚和伸腿配重。3D 可看五段墙面的连接，进入 2D 后镜头跟随人物。两种视图共用三维墙体和岩点切面。

[打开 GitHub Pages 试玩](https://mellowair.github.io/climber-sandbox/)

## 本地启动

使用 Node.js 24。Windows 可双击 `启动攀岩沙盒.cmd`，或在仓库目录运行以下命令。

```powershell
npm.cmd ci
npm.cmd run dev
```

打开 Vite 显示的地址。局域网手机可在电脑上运行 `npm.cmd run dev -- --host 0.0.0.0` 后访问其局域网地址。使用 `npm.cmd test` 运行自动测试，`npm.cmd run build` 检查类型并生成生产构建。

## 操作

1. 横屏打开游戏，在 3D 观察场景拖动旋转，双指或滚轮缩放。点按岩点查看尺寸和手脚接触区。绿圈表示起步，屋檐金圈是需双手合点的结束点。点「开始攀爬」进入 2D。
2. 按住一枚肢体按钮并推动摇杆直接移动。轻推可微调，可在途中转向或把摇杆归零。松开肢体键时试着固定当前位置。
3. 默认按住 Power 给上次选中的肢体蓄力，点按岩点或用摇杆设方向，松开 Power 执行。爆发可起跳和失去支点，落地前还能用 Power 补抓。可先轻点另一枚肢体键选择。开发者面板的方案 B 则是点按 Power，随后用一枚肢体键蓄力并松手。
4. 正式界面顶部可暂停、继续、重新挑战和静音。桌面按 `Shift+F2`，或用 [开发者模式](https://mellowair.github.io/climber-sandbox/?dev=1) 调整墙段、岩点、镜头、试验动作速度与 Power 方案。

电脑用 `1`–`4`、方向键和 `P`。点按岩点可标记出手位置，摇杆或方向键可以改回手动瞄准。正在移动的手臂或腿挡住岩点时会独立淡化。顶部四色条预留给四肢体力，目前固定满格。

## 动态验证场景

先试[远距离抓握](https://mellowair.github.io/climber-sandbox/?lab=reach&dev=1)，点按上方岩点，默认右手蓄满 Power 后释放。也可测试[跨墙面](https://mellowair.github.io/climber-sandbox/?lab=cross&dev=1)、[扣点滑脱](https://mellowair.github.io/climber-sandbox/?lab=crimp&dev=1)、[越过 Volume](https://mellowair.github.io/climber-sandbox/?lab=volume&dev=1)和[大体积阻挡](https://mellowair.github.io/climber-sandbox/?lab=blocked&dev=1)。开发者面板可切换全部七个场景。

### 第四阶段 A 受力验证

打开开发者面板中的「受力、承载与掉落」，可看四肢实际支撑力、抓握和肌肉负荷率、核心负荷和力矩误差。「角色属性与身体参数」可独立设置每个肢体，也可选择五种预设。尝试在「扣点滑脱」用普通人物和极限右手执行相同爆发，两者的承载结果不同。调整脚点、重心和抓握位置也会改变支撑力。自动体力扣减与恢复留给第四阶段 B。

[并点与换点测试场](https://mellowair.github.io/climber-sandbox/?lab=contacts&dev=1) 提供可换脚的 `T01` 和带两个独立手位的 `T02`。开发者面板可查看当前占用及切换质量反馈样式。

[体型与岩点适配测试场](https://mellowair.github.io/climber-sandbox/?lab=fit&dev=1) 可用相同的两个 `T03` 位置对比小脚并点与大脚换点。开发者面板可查看足印、剩余空间与 K_fit。

## 项目文档

- [PROJECT_STATUS.md](PROJECT_STATUS.md) 记录完成情况、验证场景和已知限制。
- [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) 记录模块、固定步长和第四阶段数据接口。
- [NUMERICAL_MODEL.md](NUMERICAL_MODEL.md) 记录求解公式和默认参数。
