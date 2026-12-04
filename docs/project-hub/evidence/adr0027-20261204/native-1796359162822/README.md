# ADR-0027 Windows Dev 原生验收记录

- 原始运行：native-1796359162822。实际退出码：0；9 PASS / 0 FAIL。
- 原生 Tauri Debug + Windows WebView2，前端读取当前工作树的本机 Vite。
- 源码 HEAD、脏工作树差异摘要、未跟踪源码 SHA-256 和当前可执行文件 SHA-256：见 source-and-binary.json。
- 原生命令可用性与构建自报信息：见 native-preflight.json。
- 逐项判定与断言：见 results.json 和 acceptance.log。
- Case 02 新增真实落库断言：小说根目标与结构化目标都是新生成的小说目标，未沿用前一份游戏草案。02 和 09 截图分别显示切换后表单与已落库的结构化目标。
- Case 08 旧深链精确展开「核心循环与系统」；08 原图已经滚动至目标卡片区域，和 DOM 断言一致。
- 运行中数据库及 WebView 资料放在独立临时目录；这些未进入证据归档。
- 截图只展示隔离数据库的合成项目，包含合成的短计划 ID；未复制数据库、WebView 用户配置或原始原生日志。
- 文件路径中的本机账户和签出根目录以占位符代替。此次为 Dev，非 Release。

截图：
- 01-game-draft-lock.png
- 02-novel-draft-after-clear.png
- 03-existing-plan-recovery.png
- 04-no-plan-recovery-after.png
- 04-no-plan-recovery-before.png
- 05-plan-switch.png
- 06-project-goal-saved.png
- 07-project-a-b-c-final.png
- 08-roadmap-deep-link.png
- 09-global.png
- 09-immersive.png
- 09-narrow-920.png
