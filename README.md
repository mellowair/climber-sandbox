# 攀岩实验场 V0.4.5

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
2. 点按一枚肢体按钮即可持续选中。推摇杆直接移肢，轻推可微调。剩余支撑稳定时可边推边自动确认接触，回中也可尝试确认。换点成功时会选中刚让位的手脚，摇杆回中后即可继续移动。
3. 长按肢体键并松开可做较远的静态动作。手键蓄满显示「爆发就绪」，这时松开执行爆发，脚键满蓄仍为静态。蓄力时滑出按钮仍可继续，电脑上可按 Esc 取消。空中仍可用手部爆发补抓。
4. 顶部可暂停、继续、重新挑战和静音。浏览器支持时也可进入全屏。桌面按 `Shift+F2`，或用 [开发者模式](https://mellowair.github.io/climber-sandbox/?dev=1) 调整墙段、岩点、镜头、试验动作速度与查看吸附范围。

电脑用 `1`–`4`、方向键和 Esc。点按岩点可标记出手位置，摇杆或方向键可以改回手动瞄准。实际挡住目标或动作肢体的身体部位会独立淡化。肢体按钮下方是体力条，灰区表示累积疲劳降低的可恢复上限。

iPhone 可在 Safari 打开「分享」菜单，选择「添加到主屏幕」。系统显示「作为网页 App 打开」时将它开启。[Apple 使用手册](https://support.apple.com/en-az/guide/iphone/iphea86e5236/26/ios/26)

## 动态验证场景

线路预览的下拉菜单可切换到 [垂直墙](https://mellowair.github.io/climber-sandbox/?lab=vertical)、[25° 仰角墙](https://mellowair.github.io/climber-sandbox/?lab=overhang) 或 [专项训练](https://mellowair.github.io/climber-sandbox/?lab=technique&dev=1)。专项训练的 `E01` 可从中心到边沿练习完整踩踏、部分踩踏与轻抵。顶栏提供主音量和静音。

试[体块蹬伸](https://mellowair.github.io/climber-sandbox/?lab=volume-dyno&dev=1)时，点按高处 Jug，按住右手至「爆发就绪」后松开。[45° 可达对照](https://mellowair.github.io/climber-sandbox/?lab=reach-45&dev=1)可点按 `A01`，按住右手但在蓄满前释放，观察身体跟随。还可测试[跨墙面](https://mellowair.github.io/climber-sandbox/?lab=cross&dev=1)、[扣点滑脱](https://mellowair.github.io/climber-sandbox/?lab=crimp&dev=1)、[越过 Volume](https://mellowair.github.io/climber-sandbox/?lab=volume&dev=1)及[大体积阻挡](https://mellowair.github.io/climber-sandbox/?lab=blocked&dev=1)。

### 受力、疲劳和掉落验证

打开开发者面板中的「受力、体力疲劳与掉落」，查看逐肢体的体力、可恢复上限、疲劳系数、局部失稳及实际受力。可单独改四肢体力、累积疲劳、耐力和恢复，或应用满体力、右手疲劳、双手疲劳、高耐力和高恢复预设。

默认「自由练习」在重试时恢复满体力。在同一面板选择「五分钟比赛测试」，开始攀爬后倒计时按真实时间走。落地或点击「结束本次尝试并休息」后可在地面恢复，再次尝试继承休息后的体力和疲劳。「重置测试会话」清空疲劳、用时和尝试次数。可用「扣点滑脱」对比同一个抓点在满体力和右手疲劳下的结果。

[并点与换点测试场](https://mellowair.github.io/climber-sandbox/?lab=contacts&dev=1) 提供可换脚的 `T01` 和带两个独立手位的 `T02`。开发者面板可查看当前占用及切换质量反馈样式。

[体型与岩点适配测试场](https://mellowair.github.io/climber-sandbox/?lab=fit&dev=1) 可用相同的两个 `T03` 位置对比小脚完整并点和大脚部分并点。开发者面板可查看足印、剩余空间与 K_fit。

[并手专项训练](https://mellowair.github.io/climber-sandbox/?lab=match&dev=1) 可对照完整并手、部分并手和小点换手。

[25° 仰角训练](https://mellowair.github.io/climber-sandbox/?lab=overhang) 提供宽抓握区和大脚点。在结束点 T06 用双手各抓住一侧并稳定控制 1 秒，即可完攀。

[绕行训练](https://mellowair.github.io/climber-sandbox/?lab=avoidance) 可向 O01 持续推摇杆，或点选后做静态蓄力。角色会尝试绕过前方岩点或体块。[侧身与转髋训练](https://mellowair.github.io/climber-sandbox/?lab=body-turn&dev=1) 可在开发者面板转髋并对照 60、80、100 三档属性。

## 项目文档

- [PROJECT_STATUS.md](PROJECT_STATUS.md) 记录完成情况、验证场景和已知限制。
- [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) 记录模块、固定步长和第四阶段数据接口。
- [NUMERICAL_MODEL.md](NUMERICAL_MODEL.md) 记录求解公式和默认参数。
