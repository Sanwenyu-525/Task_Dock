# 后端架构（BACKEND ARCHITECTURE）

| 项目 | 内容 |
|---|---|
| 文档状态 | 生效（Phase 1，待评审） |
| 最后更新 | 2026-12-12 |
| 适用范围 | Rust 后端 `src-tauri/src/` |
| 上级 | [目标架构](TARGET_ARCHITECTURE.md) |
| 历史基线 | [当前架构审计](CURRENT_STATE_AUDIT.md) §2.2/§3.2/§4.2/§4.3 |

---

## 1. 分层职责（后端）

| 层 | 职责 | 禁止 |
|---|---|---|
| Commands (Interface) | Tauri IPC 入口：参数接收、必要校验、DTO 转换、调用下层、返回结果 | 不承担复杂业务编排、不直接写业务 SQL |
| Application | 用例执行、事务边界、跨领域流程（复杂用例才有） | 不依赖 UI/Tauri Command；不控制具体 SQL 方言 |
| Domain | 业务规则、实体、值对象、领域服务、状态机 | 不 import rusqlite/Tauri/Win32（纯） |
| Infrastructure | SQLite、文件系统、网络技术实现；Repository 实现 | 不被 Domain 依赖（Domain 定义 trait，Infrastructure 实现） |
| Platform | Win32 / DWM / WinRT 平台 API | 不承载业务规则 |
| App | 依赖装配、生命周期、窗口、插件注册 | 不写业务逻辑 |

**裁剪原则**：简单 CRUD（单个表、无跨实体规则）允许 Command → Repository 直连，不强制经过 Application/Domain 全套。只有涉及事务编排、跨实体规则、状态机的用例才引入 Application。

2026-11-30 小说 CLI 增量保留既有业务核心与公开命令路径，按职责拆出卷持久化、CLI 分发、写操作分类与操作清单；权限/版本/幂等仍由统一 Agent Access 层编排。当前模块路径与事务所有权见[Agent 领域接入架构](../agent-workspace/architecture.md#专业领域接入-phase-1novel--comic2026-11-23)，入口能力与验收进度由小说专题维护。

### 任务完成的事务边界

桌面和 Agent 共用 [tasks/completion.rs](../../src-tauri/src/commands/tasks/completion.rs)。普通任务按读取时的版本标记完成，同步关闭待触发提醒并写入完成事件。重复任务按原截止时间推进期次，只在推进成功时记录该期完成。调度器自动推进也使用同一个期次推进函数，但不写用户完成事件。

事务由入口持有，以便把各自的操作完整提交或回滚。

- [桌面切换](../../src-tauri/src/commands/tasks/lifecycle.rs) 支持完成和重新打开。重复任务的规则耗尽、消失或期次已被并发推进时，返回数据库中的当前任务。
- [Agent 完成](../../src-tauri/src/agent_access/service/part_02.rs) 对已完成的任务幂等返回。期次冲突时报告冲突，规则耗尽或消失时走普通完成。业务写入、版本推进与写入守卫在同一事务中提交。

## 2. lib.rs 上帝文件拆分（P0）

[main.rs](../../src-tauri/src/main.rs) 分流无头子命令和桌面启动。[lib.rs](../../src-tauri/src/lib.rs) 的 `run()` 仍负责插件、状态、窗口事件和应用生命周期的装配。桌面命令在 `invoke_handler` 汇合，具体注册方式见 §4。

按 [ADR-0002](../adr/0002-modular-monolith-no-rewrite.md) 逐项迁移，内部模块使用 `pub(crate)`，保留公开入口、命令名和行为。

| 目标模块 | 承接内容 | 当前定义 |
|---|---|---|
| `app/bootstrap.rs` | 插件注册、状态装配 | `run()` 的 `plugin`、`setup` 与 `manage` |
| `app/commands.rs` | 集中装配命令处理器 | `run()` 的 `invoke_handler` 与[专业工作空间注册宏](../../src-tauri/src/production_workspace_commands.rs) |
| `app/windows.rs` | 窗口创建、几何与恢复 | `restore_window`、[窗口布局](../../src-tauri/src/window_layout.rs)和[工作台窗口](../../src-tauri/src/project_workspace_window.rs) |
| `app/tray.rs` | 托盘创建与刷新 | `setup_tray`、`refresh_tray` |
| `app/lifecycle.rs` | 启动意图、窗口事件与退出握手 | `startup_intent_from_args`、`on_window_event`、`request_exit` 与[退出回执状态机](../../src-tauri/src/exit_handshake.rs) |
| `app/cli.rs` | 管理子命令 | `agentctl`。独立的 [taskdock CLI](../../src-tauri/src/bin/taskdock.rs) 由 [Agent Access](../../src-tauri/src/agent_access/cli.rs) 处理 |
| `lib.rs` | 保留模块声明和启动编排 | `run()` |

迁移时先将实现移入目标模块，`lib.rs` 保留薄包装。确认调用方已迁移、测试通过且行为不变后，再移除不再需要的包装。

## 3. db/mod.rs 与数据边界（P0）

[Db](../../src-tauri/src/db/mod.rs) 管理主写连接和只读连接池，[连接初始化](../../src-tauri/src/db/bootstrap.rs) 配置 WAL、外键、锁等待与只读限制。

- `with_read` 优先借用只读连接，池内连接全忙时等待。内存库或未能创建读连接时回退到主连接。多条查询需要共享同一快照时显式开启读事务，参见 [read_snapshot](../../src-tauri/src/agent_access/domains/policy.rs)。
- [全局搜索](../../src-tauri/src/global_search/part_02.rs) 在一次 `with_read` 内顺序查询各分类，不跨分类持有读事务。`db::like_pattern` 为字面量包含匹配转义反斜杠、`%`、`_` 并添加两端的 `%`，SQL 用参数绑定并指定 `ESCAPE '\'`。空词、长度、分类和项目范围由调用方处理。
- `with_conn` 串行访问当前实例的主连接，`with_transaction` 使用立即事务。长任务可经 `open_worker_connection` 取得独立连接。跨进程 CLI 和独立连接的写入仍受 SQLite 锁约束。

保留 `Db` 公开 API，后续按职责拆分连接管理、迁移与仓储。目标结构如下。

```
Db (保留公开 API 作为 Facade)
  ├── ConnectionManager      连接/读写池/WAL 配置（从 open/configure_writer 提取）
  ├── migrations/
  │     按版本存放 SQL 文件，include_str! 引用
  └── repositories/
        tasks_repo.rs  clipboard_repo.rs  backup_repo.rs ...
        trait XxxRepository { ... }   Domain 定义 trait，此处实现
```

**迁移与备份兼容**

- [迁移装配](../../src-tauri/src/db/migrations.rs) 的 `MigrationTable::as_slice` 依次合并分片和后续登记项。`apply_migrations` 将每步 SQL 与 `user_version` 更新置于同一事务。新迁移只追加到末尾，按 [ADR-0004](../adr/0004-migration-redline.md) 保留已发布版本、顺序和表结构，文件化时保留原 SQL。版本与登记口径见[数据库架构 §1.1](DATABASE_ARCHITECTURE.md#11-最小事实登记供-docs-check-机器核对)。
- 新表在[备份清单](../../src-tauri/src/commands/backup/schema.rs)的 `BACKUP_TABLES` 声明策略。扩展表还要按依赖顺序加入 `EXTENDED_TABLES`，供[写出](../../src-tauri/src/commands/backup/write_bundle.rs)与[恢复](../../src-tauri/src/commands/data/restore.rs)遍历。恢复时逆序清理、正序插入。仅声明 `restore_order` 无法让扩展表进入归档。
- 用隔离库回放迁移，检查[表覆盖](../../src-tauri/src/commands/backup/tests/part_04.rs)和[恢复依赖顺序](../../src-tauri/src/commands/backup/tests/restore_order.rs)，验证新旧备份以及 Full、Quick 的非空数据往返。受管原件与本机数据策略见 [ADR-0037](../adr/0037-capability-assets-backup.md)。

Application Service 迁移优先关注任务、备份及数据管理，原始 SQL 计数见[架构审计](CURRENT_STATE_AUDIT.md)。任务完成的当前事务边界见 §1。后续需要拆分持久化层的用例按 Repository trait、具体实现、Command 接入的顺序迁移，并验证原有行为。

## 4. 命令层规范

- [lib.rs](../../src-tauri/src/lib.rs) 将主命令列表传入 [`with_production_workspace_commands!`](../../src-tauri/src/production_workspace_commands.rs)，宏合并专业工作空间命令后调用 `tauri::generate_handler!`。新增命令只在所属列表登记一次。
- 按 [IPC 架构 §1](IPC_ARCHITECTURE.md#1-现状事实) 从仓库根运行 `node scripts/architecture/ipc-context.mjs --check`，对照桌面 TypeScript 中可静态识别的命令名与上述两处 Rust 注册，检查缺失和重复注册。参数、返回值、动态分发和其他宏展开需另行核实。不能用命令属性数量与注册数之差推断遗漏或死代码。
- 新增命令同步前端类型与 Rust 签名。前端顶层参数用 camelCase，嵌套 DTO 和返回值遵循各自的 serde 契约。例如 [globalSearch](../../src/lib/globalSearchBridge.ts) 传入 `limitPerCategory`，[结果](../../src-tauri/src/global_search/part_01.rs) 保留 `total_returned`。
- 命令内不记录剪贴板正文、密钥或敏感路径，错误经 [AppError](../../src-tauri/src/error.rs) 统一映射。

## 5. 异步并发规范

- 不跨 `.await` 持有 `std::sync::Mutex` 或不必要的 tokio 锁。
- `agents/pipeline.rs:632,650`：`shutdown()` 持 `shutdown_lock` 跨 `wait_for_stopped().await` → 缩小锁粒度（只在取/置标志时加锁，等待在锁外）。
- 长阻塞（Argon2 KDF、文件扫描、OCR）用 `spawn_blocking`；不占 Tokio 异步执行器。
- 有界队列 + 超时 + 可取消；任务退出与应用关闭关系明确（当前 pipeline 的 `spawn_blocking` 无取消语义，超时只报告不取消写入——需在文档中如实标注）。
- 37 处 shell 调用（含 `powershell.exe`/`cmd.exe`）：结构化参数、不拼 shell 字符串；逐一验证参数来源，保留并扩展元字符拒绝测试。

## 6. 安全规范（摘要，详见 SECURITY.md）

- CSP 现有 `'unsafe-inline'` 是放宽项，评估用 nonce/hash 收敛；不降低现有防护。
- Capability 按窗口隔离已到位；主窗 `default.json` 权限面偏宽，逐命令收敛。
- 路径校验统一 `canonicalize` + 边界检查（防符号链接逃逸，如 `mobile_sync/files.rs:255` 的 `starts_with` 需先 canonicalize）。
- SQL 一律参数化；`format!` 仅用于编译期常量列名；动态过滤来源需复核。
- origin 服务端判定机制保留（`agents/mod.rs`）；事件载荷客户端不可提升来源。

## 7. 测试要求

- `cargo test` 需先 `npm run build` 生成 dist；在 `src-tauri/` 内运行，不用 `--manifest-path`。
- `cargo fmt --check`、`cargo clippy` 无新增告警。
- 迁移回放测试（隔离库）、Repository 契约测试、Command→Service→Repository 集成测试。
- `#[ignore]` 的性能/真机套件不计入普通通过结论。
