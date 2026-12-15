# 生命周期操作专项 · 2026-12-07

- 基线：`main@d636ccdb1229845972df58086d316fb5e4d6d904`，Windows 共享工作树。启动前 815 条状态记录。本轮无提交、无暂存、无迁移、无正式包。
- 规格、字段与取舍：[生命周期操作与验收](../../LIFECYCLE-OPERATIONS.md)。

## 实际运行

| 命令 | 结论 |
|---|---|
| `npm run test -- --run --maxWorkers=1 src/workbench/creative/development/lifecycle src/components/roadmap/PlanningWorkspace.focus.test.tsx` | 首轮 13 文件 / 131 测试通过，退出 0，[原始日志](vitest.log)。不是 L4/L5 最终回归。 |
| `npm run test -- --run --maxWorkers=1` 加 Lifecycle、Planning、Game、Knowledge 定向路径（完整参数见日志首部） | 24 文件：23 通过 / 1 失败，269 通过 / 2 失败，退出 1；两条失败均是新测试误用未安装的 jest-dom matcher，不是产品断言。保留[未改写日志](combined-vitest.log)。 |
| `npm run test -- --run --maxWorkers=1 src/workbench/creative/development/lifecycle/LifecyclePlanningTask.test.tsx src/workbench/creative/game/GameContentDialog.test.tsx` | 保留同一断言意图，改用标准 DOM 判断；同时验证游戏对话框最后的写入导航保护。2 文件、33 通过，退出 0，[复跑日志](vitest-recheck.log)。生命周期包括 Planning 共 135 个不同用例已通过（132 来自合并批次其他文件、3 来自复跑）。 |
| `python docs/workspaces/development/evidence/lifecycle-operations-20261207/check_read_models.py` | 真实 SQLite 3.45.3，直接提取本轮 L4/L5 源码 SQL，7 条断言通过（项目隔离、真实记录、上限、样本及缺失值），退出 0。[日志](sqlite-read-models.log)。不是 Rust 或 IPC 测试。 |
| `rustfmt --edition 2021 --config skip_children=true`（五个新增 Rust 文件） | 退出 0，只证明语法可解析。[日志](rustfmt-new-files.log)。 |
| `npm run docs:check` | 退出 0，但报告模式 5 项错误，均集中于共享树的移动端迁移和备份架构登记；未改这些文件。[日志](docs-check.log)。 |
| `npm run typecheck` | NOT_RUN；不与共享编译争用内存，不能判通过。 |
| `$env:TASK_DOCK_TEST_MANIFEST='1'; cargo test --test development_lifecycle` 及 Planning/Task/MCP/备份回归 | NOT_RUN；预检时 Rust 正在编译，只有数百 MiB 可用。[预检](windows-preflight.log)。历史错误码失败既未复跑也未计入本轮通过。 |
| Windows Dev / WebView2 / 新编译二进制、隔离 SQLite、多项目和归档写；1440×900、1280×720、1000×900、实际最小窗、深浅主题与 125% DPI | ENVIRONMENT BLOCKED，未启动新实例、没有截图，不能使用旧 Debug 证据。 |

## 实际修改范围

- Rust：`development_lifecycle/` 的 `item_write.rs`、`detail.rs`、`sql.rs`、`projection.rs`、`types.rs`、`mod.rs`、`links.rs`、`agent_projection.rs`、`quality.rs`、`quality_queue.rs`、`releases.rs`、`graph.rs`、`graph/types.rs`、`graph/artifacts.rs`；`commands/tasks/lifecycle.rs` 只提取现有事务内切换；`collab/mcp_tools.rs`、`collab/mcp_tools/lifecycle.rs`、`mcp/tools/part_01.rs`；共享 `src-tauri/src/lib.rs` 只新增一条 IPC 注册。
- React：`LifecycleObjectDetail.tsx`、`LifecyclePlanningTask.tsx`、`LifecycleWorkspace.tsx`、`LifecycleViews.tsx`、`LifecycleGraphView.tsx`、`LifecycleQualityView.tsx`；`src/lib/developmentLifecycle{,Trace,Delivery}.ts`。
- 测试：`LifecyclePlanningTask.test.tsx`、`LifecycleVisualViews.test.tsx`、`src-tauri/tests/development_lifecycle.rs` 及 `development_lifecycle/item_operations.rs`。组件交互覆盖 Feature 冲突保留输入、归档、Task 确认写入与真实证据来源；Rust 新增了并发、归属、审计、重放与 grant 撤销等测试，但本轮未执行。
- 文档：`ARCHITECTURE.md`、`LIFECYCLE-OPERATIONS.md`、此报告和原始证据。保留其他任务的未提交修改，ADR-0031 未改状态。

## 分阶段结论

- **L1 部分验证**：统一详情、Feature/Task 看板真实目标态，前端通过；SQLite/Rust/原生验收未完成。
- **L2 待模型确认**：已可改现有日期，真正开始时间与依赖方案列在架构说明中，还未迁移。
- **L3 已实现、未验收**：接入受限读写和重复请求；真实 MCP 授权及错误码测试待运行。
- **L4 部分验证**：组件和只读 SQL 已验；Git 快照尚无逐对象真实绑定，未接入；不做全项目历史扫描。
- **L5 部分验证**：交付周期、返工的 SQL 已验；其余四项无可靠统计契约，显示未统计。不得据此宣称全生命周期完成。

未验证并非通过。构建空闲后按一个 Windows 验收窗口集中运行所有尚缺的检查；确认为新产物后再采集真实页面与数据写入证据。

