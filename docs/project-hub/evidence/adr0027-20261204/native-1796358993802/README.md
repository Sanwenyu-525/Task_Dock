# ADR-0027 Windows Dev 原生验收记录

- 原始运行：native-1796358993802。实际退出码：0；9 PASS / 0 FAIL。
- 原生 Tauri Debug + Windows WebView2，前端读取当前工作树的本机 Vite。
- 源码 HEAD、脏工作树差异摘要、未跟踪源码 SHA-256 和当前可执行文件 SHA-256：见 source-and-binary.json。
- 原生命令可用性与构建自报信息：见 native-preflight.json。
- 逐项判定与断言：见 results.json 和 acceptance.log。
- 旧深链 case 08 的原图显示「功能列表」已选中；目标卡的 ID 与展开态由运行时 DOM 断言核实（卡片位于截图首屏下方）。
- 截图复核另发现一处未被这 9 项断言捕获的问题：09 的小说项目「结构化目标」仍显示前次游戏草案的目标。该运行的 9 PASS 仅指脚本当时覆盖的断言，不代表这一现象通过；需要专门断言和复验。
- 旧深链前端修复文件的补充 SHA-256：见 legacy-focus-source.json；文件时间先于本次运行。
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
