# 2026-12-07 本轮验证日志

| 命令 | 结果 |
| --- | --- |
| `npm run docs:check` | [日志](docs-check.log)，退出 0 为报告模式，存在文档错误，不记为通过。 |
| `npm run arch:guard` | [日志](arch-guard.log)，退出 0 为报告模式，不代表严格门禁通过。 |
| `npm run arch:boundary` | [日志](arch-boundary.log)，退出 0 为报告模式，未报告越界。 |
| `npm run arch:dupes` | [日志](arch-dupes.log)，退出 0 为报告模式，已跟踪项目仍需人工复核。 |
| `npm run styles:guard` | [日志](styles-guard.log)，退出 0，本轮无 CSS 改动。 |
| `node -` 源码提取验证 | [日志](syntax-time.log)，退出 0：三个 TSX 的转译语法检查，四个实际时区/夏令时断言；**不是 TypeScript 类型检查，也不是 Vitest**。 |
| `git diff --check`（本轮已跟踪文档路径） | [日志](diff-check.log)；新增文件另做行尾检查。 |
| `npm test -- --maxWorkers=1 src/workbench/creative/development/lifecycle src/workbench/creative/development/projectSwitchIsolation.test.tsx` | NOT_RUN，现有 Cargo/rustc 持续占用，本机可用内存不足。 |
| `npm run typecheck` | NOT_RUN，同上。 |
| `npm run cargo -- test --test development_lifecycle` | NOT_RUN，同上；未启动第二套 Cargo，不使用旧 exe。续跑须先设 `TASK_DOCK_TEST_MANIFEST=1`。 |
| 当前源码的隔离 Windows Dev / WebView2 | NOT_RUN；没有本轮截图。不能用历史验收替换。 |

[机器和 Git 起始检查](preflight.log)。报告生成时没有安排自动补跑，不结束他人的 Cargo 进程。
