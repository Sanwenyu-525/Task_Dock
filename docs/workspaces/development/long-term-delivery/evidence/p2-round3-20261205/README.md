# P2 第三轮整改证据（2026-12-05）

本目录保存 `12-P2双向追溯验收报告.md` §15 的原始日志与退出码。日志按命令命名，`.exit` 文件记录实际退出码；
不修改、不美化原始输出。

| 证据 | 命令 | 结果 |
|---|---|---|
| `vitest-planning-focus.log` / `.exit` | `npx vitest run src/components/roadmap/PlanningWorkspace.focus.test.tsx` | 32/32 通过，exit 0 |
| `vitest-feature-task.log` / `.exit` | `npx vitest run src/components/roadmap/FeatureTaskLinks.test.tsx src/workbench/ProjectTaskLinksPanel.test.tsx src/lib/errors.test.ts src/i18n/errors.test.ts` | 49/49 通过，exit 0 |
| `typecheck.log` / `.exit` | `npm run typecheck` | exit 2；本轮文件 0 错误，4 条属其他并行任务（files 预览面板、GitRiskPanel） |
| `styles-guard.log` / `.exit` | `npm run styles:guard -- src/components/roadmap/feature-task-links.css` | 无待检查改动，exit 0 |
| `docs-check.log` / `.exit` | `npm run docs:check` | 报告模式 exit 0，本专题 0 问题 |
| `docs-check-strict.log` / `.exit` | `npm run docs:check:strict` | exit 1；21 errors / 63 warns（缺 Git PATH 的噪声运行曾报 23），均不属本专题 |
| `arch-guard.log` / `.exit` | `node scripts/architecture/architecture-guard.mjs` | 报告模式 exit 0 |
| `rust-project-workspace.log` / `.exit` | `cargo test --lib project_workspace` | exit 101，ENVIRONMENT BLOCKED：`navigation/favicon.rs` 语法错误，整库测试无法编译 |
| `rust-build-bin.log` / `.exit` | `cargo build --bin task-dock` | exit 101，ENVIRONMENT BLOCKED：同一文件报 `E0599`（缺 `image::GenericImageView`），Dev 启动前置不成立 |
| `rust-test-norun.log` / `.exit` | `cargo test --lib project_workspace --no-run`（19:14 复跑） | exit 101，ENVIRONMENT BLOCKED：`notes/store/tests/core.rs:225` 未闭合分隔符（另一并行任务），仍未进入本轮用例编译 |

说明：全仓处于多 Agent 并行修改状态，`typecheck`、严格文档检查与 Rust 编译的失败需按文件归属区分；
不能把其他任务的失败记为本轮通过，也不能据此宣布全局 PASS。
