# 攀岩实验场 V0.5.3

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

1. 横屏打开游戏，选择「折角」并进入预览。在 3D 观察场景拖动旋转，双指或滚轮缩放。点按岩点查看尺寸和手脚接触区。绿圈表示起步，屋檐金圈是需双手合点的结束点。点「开始攀爬」进入 2D。
2. 点按一枚肢体按钮即可持续选中。推摇杆直接移肢，轻推可微调。剩余支撑稳定时可边推边自动确认接触，回中也可尝试确认。换点成功时会选中刚让位的手脚，摇杆回中后即可继续移动。
3. 选中脚后，持续把摇杆推离原脚点可主动松脚。双手支撑足够时，可依次松开双脚进入悬挂。
4. 长按肢体键并松开可做较远的静态动作。手键蓄满显示「爆发就绪」，这时松开执行 Dyno，脚键满蓄仍为静态。蓄力时滑出按钮仍可继续，电脑上可按 Esc 取消。Dyno 释放后即显示 MATCH，点按或按 M 可让另一只手尝试同一目标。首手抓住后仍可在约 0.8～1 秒内补抓。
5. 攀爬画面铺满可用屏幕，摇杆在左下，四肢与体力在右下。右上可以暂停、继续和重新挑战，音量与静音位于「设置」。浏览器支持时也可进入全屏。桌面按 `Shift+F2`，或用 [开发者模式](https://mellowair.github.io/climber-sandbox/?dev=1) 调整墙段、岩点、镜头、试验动作速度与查看吸附范围。

电脑用 `1`–`4`、方向键和 Esc。点按岩点可标记出手位置，摇杆或方向键可以改回手动瞄准。实际挡住目标或动作肢体的身体部位会独立淡化。肢体按钮下方是体力条，灰区表示累积疲劳降低的可恢复上限。

iPhone 可在 Safari 打开「分享」菜单，选择「添加到主屏幕」。系统显示「作为网页 App 打开」时将它开启。[Apple 使用手册](https://support.apple.com/en-az/guide/iphone/iphea86e5236/26/ios/26)

## 测试与调试

试玩版只开放五墙段、10 个主要岩点和 2 个可选点的「折角」。掉落后或双手稳定控制结束点后可查看成绩，并直接重试。历史及最佳成绩按线路保存在当前浏览器。

重试恢复初始姿态和体力。用开发者面板检查抓点速度、冲击、摆荡、并手窗口、体力和疲劳。顶栏「反馈」可调整负荷暗角及抖动强度，并开关呼吸音效。

人物声音可直接替换 `public/audio/` 下同名 WAV。呼吸用 `breathing_idle`、`breathing_medium`、`breathing_heavy`。动作使用 `effort_light`、`effort_heavy`、`dyno_effort`、`catch_effort`、`recovery` 和 `fall_effort`。

## 项目文档

- [PROJECT_STATUS.md](PROJECT_STATUS.md) 记录完成情况、验证场景和已知限制。
- [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) 记录模块、固定步长和第四阶段数据接口。
- [NUMERICAL_MODEL.md](NUMERICAL_MODEL.md) 记录求解公式和默认参数。
- [ROUTE_SYSTEM.md](ROUTE_SYSTEM.md) 记录线路配置、风格、状态与成绩。
