# ADR-0027 Windows Dev 原生验收记录

- 原始运行：native-1796358874606。实际退出码：1；8 PASS / 1 FAIL。
- 原生 Tauri Debug + Windows WebView2，前端读取当前工作树的本机 Vite。
- 源码 HEAD、脏工作树差异摘要、未跟踪源码 SHA-256 和当前可执行文件 SHA-256：见 source-and-binary.json。
- 原生命令可用性与构建自报信息：见 native-preflight.json。
- 逐项判定与断言：见 results.json 和 acceptance.log。
- 截图只展示隔离数据库的合成项目，包含合成的短计划 ID；未复制数据库、WebView 用户配置或原始原生日志。
- 文件路径中的本机账户和签出根目录以占位符代替。此次为 Dev，非 Release。

失败案例：
- 08 旧 roadmap 深链落到 workspace/项目管理，精确展开功能（保留失败截图与真实错误；不计入通过）

截图：
- 01-game-draft-lock.png
- 02-novel-draft-after-clear.png
- 03-existing-plan-recovery.png
- 04-no-plan-recovery-after.png
- 04-no-plan-recovery-before.png
- 05-plan-switch.png
- 06-project-goal-saved.png
- 07-project-a-b-c-final.png
- 09-global.png
- 09-immersive.png
- 09-narrow-920.png
- failure-08.png
