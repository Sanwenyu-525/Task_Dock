# AGENTS.md — src-tauri

本文件约束 `src-tauri/`（Rust / Tauri 后端）。与根 `AGENTS.md` 同时生效；本目录规则更具体时以本文件为准。
分层、安全、数据兼容等红线先读 [架构开发边界](../docs/ARCHITECTURE.md#开发边界) 及对应模块章节。

## 1. 工具链与命令

- 工具链固定为 `stable-x86_64-pc-windows-msvc`（`rust-toolchain.toml`），不要改用 GNU 工具链。
- 在仓库根执行，统一经包装脚本做 Windows 物理内存准入：
  - 全量/定向测试：`npm run cargo -- test`、`npm run cargo -- test --lib <filter>`、`npm run cargo -- test --test <name>`
  - 涉及 rfd / TaskDialog 的 lib 测试需设 `TASK_DOCK_TEST_MANIFEST=1`（PowerShell：`$env:TASK_DOCK_TEST_MANIFEST="1"`，仅当前窗口生效）
  - 重型构建走 `npm run tauri dev`、`npm run tauri build` 或根集成构建；**不要用 `cargo build --release` 代替 Tauri 打包**（缺少 custom-protocol 特性会让 `is_dev()` 恒真，见 `Cargo.toml` 注释）
  - 正式 Release 只来自 `npm run integrate -- build --snapshot <快照> --platform desktop`（[集成手册](../docs/INTEGRATION_BUILD.md)）
- 其余命令与运行纪律见 [DEVELOPMENT](../docs/DEVELOPMENT.md)。

## 2. 配置与兼容红线

- `[profile.release]` 不得设置 `panic = "abort"`：`.lnk` 解析依赖 `catch_unwind` 隔离畸形快捷方式（见 `Cargo.toml` 注释）。
- `capabilities/*.json` 是 Tauri 权限边界：新增/收紧权限需与对应窗口、命令一起核对，不得为省事放宽。
- 数据库迁移只在 `src-tauri/src/db/migrations.rs` 末尾追加，不改已发布迁移与 `user_version` 语义；新设置项同步 `db::Settings` / `ALLOWED_KEYS`，新表登记 `src-tauri/src/commands/backup/schema.rs`。细则见 [数据库架构 §3](../docs/architecture/DATABASE_ARCHITECTURE.md)。
- 新增或修改 IPC 命令时同步前端类型、命令注册与权限，并运行 `node scripts/architecture/ipc-context.mjs --check`（CI 同款契约检查）；契约见 [IPC 架构](../docs/architecture/IPC_ARCHITECTURE.md)。
- 优先复用 `Cargo.lock` 中已有 crate 与版本；确需新增依赖按根规范说明理由、影响与回退路径。

## 3. 禁止区（遗留平行树）

- `src-tauri/components/` 与 `src-tauri/boot/` 是不参与当前构建的遗留平行源码树，受架构守卫 `DUP-001` 监控（`scripts/architecture/architecture-rules.json`）。
- 不要修改、迁移或删除其中文件，也不要从它们复制实现；除非任务明确要求清理并已获确认。

## 4. 模块指针

- Agent 适配器新增/修改：先读 [ADAPTER_DEVELOPMENT.md](../ADAPTER_DEVELOPMENT.md)；未做真实事件联调的来源在 `AGENT_COVERAGE_MATRIX.md` 标记「待验证」。
- 剪贴板、窗口、Agent 管线、异步生命周期等红线见 [ARCHITECTURE.md 开发边界](../docs/ARCHITECTURE.md#开发边界) 与对应专题文档。
- `vendor/native-tls/` 是带 TaskDock 补丁的本地 crate（`[patch.crates-io]`），改动前先读 [vendor/native-tls/AGENTS.md](../vendor/native-tls/AGENTS.md) 与 `TASKDOCK-PATCH.md`。