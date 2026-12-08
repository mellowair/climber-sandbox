# 登峰造极 V0.6.0

在中等精度像素抱石馆挑战 12 点测试线「折角」。约 10.4 米宽的主墙连接五种倾角，斜侧预览可观察两侧训练墙及错层。攀爬时镜头跟随人物，两种视图共用三维墙体和岩点切面。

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
4. 长按手键并松开执行有支撑发力，脚键松开执行静态伸脚。想触发 Dyno，按住手键后用同一根手指向上划。蓄力决定发力大小，摇杆或标记的岩点决定方向。电脑可按住手键再按 Shift，Esc 取消。系统预测双手有合法接触机会时会出现限时 MATCH，点按或按 M 尝试补抓。
5. 左下摇杆控制移动，右下四肢按钮显示接触及各自体力。用 POSE 切换所选肢体的姿态控制。顶栏显示总体耐力及可恢复上限，右上可以暂停、重试和设置。

电脑用 `1`–`4`、方向键和 Esc。点按岩点可标记出手位置。实际挡住目标或动作肢体的身体部位会独立淡化。体力条的灰区表示累计疲劳造成的暂时不可恢复部分。浏览器支持时可在设置进入全屏。

iPhone 可在 Safari 打开「分享」菜单，选择「添加到主屏幕」。系统显示「作为网页 App 打开」时将它开启。[Apple 使用手册](https://support.apple.com/en-az/guide/iphone/iphea86e5236/26/ios/26)

## 测试与调试

攀爬默认使用三维像素化人物。开发者面板的「人物渲染实验」可在原有人物、三维普通与三维像素化之间切换。 [模型授权与验证记录](CHARACTER_RENDER_TEST.md)

试玩版只开放五墙段、10 个主要岩点和 2 个可选点的「折角」。掉落落地后自动回到起点。双手稳定控制结束点后可查看成绩并直接重试。历史及最佳成绩按线路保存在当前浏览器。

重试恢复初始姿态和训练体力。打开本地地址加 `?dev=1&lab=reach-comparison&matchSeed=625` 可重复测试同一目标及按钮位置。开发者面板可单独打开稳定性提示并导出 Dyno 回放数据。设置里的负荷暗角、抖动及呼吸音效可以独立调整。

正式游玩使用 `public/audio/` 下的 `breathing_idle`、`breathing_medium`、`breathing_heavy` 与 `recovery` 录音，随负荷、危险及恢复顺序切换，同一时间只播放一条呼吸。手部 PERFECT 抓点另播放 `perfect_hand_tap.wav`。

## 项目文档

- [PROJECT_STATUS.md](PROJECT_STATUS.md) 记录完成情况、验证场景和已知限制。
- [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) 记录模块、固定步长和第四阶段数据接口。
- [NUMERICAL_MODEL.md](NUMERICAL_MODEL.md) 记录求解公式和默认参数。
- [ROUTE_SYSTEM.md](ROUTE_SYSTEM.md) 记录线路配置、风格、状态与成绩。
- [CORE_SYSTEM_ACCEPTANCE.md](CORE_SYSTEM_ACCEPTANCE.md) 记录 Part 1 至 Part 6 的验收及手机复测入口。
