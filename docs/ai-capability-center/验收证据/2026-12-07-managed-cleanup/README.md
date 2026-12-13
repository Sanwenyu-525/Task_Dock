# 知识库最终验收整改：历史文件夹托管副本

- 日期：2026-12-07
- 源码基线：本轮开始时 `main@d636ccd`，共享工作区；知识库生产及专项测试目标文件起初无差异。
- 结论：清理过滤已修复；实际 SQLite 语句核对通过，Rust/Windows 联调尚无本轮证据。ADR-0042 继续 **Proposed**。不改变数据库版本、IPC、授权和文件安全规则。

## 根因和变更

旧登记 SQL 把来源分类 `source_kind='file'` 当成托管副本的前置条件，误排除了具有真实副本路径的历史 `folder` 记录；只有 `IS NOT NULL` 又不排除空字符串。新规则要求 `source_mode='imported'`，且托管相对路径非空（NULL、空字符串或全空格均跳过）。谓词只辨认待处理行，保存路径原字符串，既不规范化它也不从 `source_path` 推断。旧版已经删除文档、丢失路径的孤立副本不属于恢复范围。

- `src-tauri/src/capability/knowledge/cleanup.rs`：不按来源分类筛选；现有整库和单文档删除共用该查询。
- `src-tauri/src/capability/knowledge/tests/managed_cleanup.rs`：用真实导入产生文件副本，再构造历史 `folder` 行；单文档清理、整库两个文件夹来源副本一成功一失败、空路径和引用模式、原件保存和持久化状态。
- `docs/adr/0042-knowledge-managed-delete.md`、`docs/ai-capability-center/技术架构与数据模型.md`：更新归属判据与证据链接。

## 安全复核（静态）

| 项目 | 当前代码约束 | 尚未实际验证 |
| --- | --- | --- |
| 路径与越界 | `managed_name` 要求精确库 ID 与两段路径、规范 v4 UUID 和受限扩展名；原件路径不传给删除器。绝对路径、父级跳转、ADS 和畸形别名拒绝。 | 本轮 Rust 路径测试 |
| Windows 句柄 | 以可信数据目录固定锚点，逐级持有不共享删除/写入的目录句柄，拒绝重解析点；同一独占文件句柄核对最终路径与元数据后设删除标志，不再解析叶子字符串。被别的进程占用的副本按失败记账。 | 本轮真实 Windows 占用、重解析点、文件句柄测试 |
| Unix 句柄 | 固定目录描述符后使用 `openat`、`O_NOFOLLOW`，叶子必须是普通文件；`unlinkat` 前按设备和 inode 再核对。POSIX 最终核对至删除之间仍可能被替换，但删除不跟随叶子链接；不会访问链接外部目标。Unix 普通打开文件与 Windows 共享冲突语义不同。 | Unix 实机 |
| 中断、重复执行 | 业务删除和登记同事务；逐项处理，失败不会回滚已提交的业务删除或阻断下一个任务。若磁盘删除成功而未记账，重试遇缺失即可完成，`done` 不再执行。 | 本轮 Rust 级联、回滚、重启测试 |
| 活动文档重用 | 删除前在单任务写事务内检查本库现存文档是否使用相同相对路径（`COLLATE NOCASE`）；若使用则保留文件并记录失败，防止删除恢复或重新绑定的当前副本。 | 本轮 Rust 活动归属重试测试 |

本轮没有改动 `managed_file.rs`、后台调度、v140 模型或备份策略。完成任务表仍按既有契约积累；不存在日志时不估算原生测试为通过。

## 执行记录

| 命令或范围 | 本轮结果 |
| --- | --- |
| `python -`：提取 `git show d636ccd:src-tauri/src/capability/knowledge/cleanup.rs` 和工作树中的实际登记 SQL，用真实 SQLite 3.45.3 执行 | 退出 0，10 条断言通过；见 [原始输出](enqueue-sql.log)。这不等同 Rust 套件。 |
| `npm run arch:guard` | 退出 0，**报告模式**，见 [输出](arch-guard.log)。报告包括已有平行源码树及循环依赖，未宣称强制门禁全绿。 |
| 知识库组件定向 Vitest | 7 个知识库测试文件、94/94 通过。使用单进程合并运行，完整命令和逐文件结果见[联合日志](../../../workspaces/development/evidence/lifecycle-operations-20261207/combined-vitest.log)；该次总退出 1 来自无关的 Lifecycle 测试匹配器，两条随后修复复跑通过。 |
| `npm run typecheck` | NOT_RUN：当前 Windows 有并行编译，未另起重型全仓类型检查。 |
| `cargo test --lib capability::knowledge`；`cargo test --lib db::tests::knowledge_delete_jobs` | NOT_RUN：Windows 同时已有构建，本机可用内存有限；不并行起重型 Rust 构建。 |
| `cargo test --lib agent_access::tests::knowledge`；`cargo test --lib mcp::tests::knowledge`；`cargo test --lib agent_access::rest::knowledge_transport_tests`；`cargo test --test mcp_knowledge_transport` | NOT_RUN：同一资源门槛。启用 `TASK_DOCK_TEST_MANIFEST=1` 后串行验证；原始输出需列出匹配测试数量。 |
| 新构建 / 隔离 Windows Dev 真实 IPC | NOT_RUN：未构建新二进制，不用旧二进制做代码验收。 |
