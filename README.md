# 攀岩实验场 V0.2.6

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
3. 默认按住 Power 给上次选中的肢体蓄力，摇杆设方向，松开 Power 执行。也可先轻点另一枚肢体键选择。开发者面板的方案 B 则是点按 Power，随后才用一枚肢体键蓄力并松手。
4. 正式界面顶部可暂停、继续、重新挑战和静音。桌面按 `Shift+F2`，或用 [开发者模式](https://mellowair.github.io/climber-sandbox/?dev=1) 调整墙段、岩点、镜头、试验动作速度与 Power 方案。

电脑用 `1`–`4`、方向键和 `P`。点按岩点可标记出手位置，摇杆或方向键可以改回手动瞄准。正在移动的手臂或腿挡住岩点时会独立淡化。顶部四色条预留给四肢体力，目前固定满格。

本版试玩用于确认姿态和操作手感。负荷、体力、滑脱和复杂掉落仍由后续阶段接入。

## 项目文档

- [PROJECT_STATUS.md](PROJECT_STATUS.md) 记录完成情况、验证场景和已知限制。
- [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) 记录模块、固定步长和第三阶段调用接口。
- [NUMERICAL_MODEL.md](NUMERICAL_MODEL.md) 记录求解公式和默认参数。
