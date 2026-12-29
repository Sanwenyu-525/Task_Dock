# AI 作业路由（Task Dock）

> 目标：用最少的读取找到「规则 → 文档 → 代码入口 → 验证命令」，避免全仓扫描。
> 本页只列稳定入口；细节以源码、测试和代码注释为准。新增模块时同步补一行。

## 1. 使用说明

下表列出各模块的源码和文档入口，验证命令见第 3 节。

历史验收证据、截图与逐篇 ADR 已从仓库收敛（需要时用 `git log -- docs` 查历史）；当前架构决策摘要见 [docs/adr/README.md](adr/README.md)。

### 长任务与中断恢复

多阶段或跨模块任务可在 `tmp/acceptance/<task-name>/progress.md` 记录进度，也可复用已有台账。简单任务直接交付。
按原始需求逐项记录范围、完成判据、当前状态、关联改动与证据、阻塞原因和下一步。保留失败记录，敏感数据脱敏。
每阶段更新。恢复时核对用户最新要求、工作树差异和运行版本，重验受影响的旧结论。某项受阻时先推进独立项。
交付前对照原始需求补齐可执行的验证，区分已验证、已修改待验证、未处理与外部阻塞。

## 2. 任务 → 代码入口 → 文档

| 任务 | 前端 / 客户端入口 | Rust / 服务端入口 | 文档入口 |
|---|---|---|---|
| 应用启动、窗口与壳层装配 | `src/App.tsx`、`src/boot/`、`vite.config.ts`、根目录各窗口 HTML | `src-tauri/src/lib.rs`、`src-tauri/tauri.conf.json` | [ARCHITECTURE.md](ARCHITECTURE.md)、[DEVELOPMENT.md](DEVELOPMENT.md) |
| 导航、Tab 与页面入口 | `src/lib/navigationRegistry.ts`、`src/store/useUiStore.ts`、`src/components/navigation/`、`src/components/capsule/` | `src-tauri/src/navigation/`、`src-tauri/src/commands/navigation.rs` | [APP_NAVIGATION_MATRIX.md](../APP_NAVIGATION_MATRIX.md)、[ui-themes/README.md](ui-themes/README.md) |
| 任务、工作流、专注、提醒 | `src/components/tasks/`、`src/components/workflows/`、`src/components/focus/` | `src-tauri/src/commands/tasks/`、`src-tauri/src/commands/workflows.rs`、`src-tauri/src/focus/` | [ARCHITECTURE.md](ARCHITECTURE.md) 对应模块 |
| 收集、暂存、笔记 | `src/components/collection/`、`src/components/shelf/`、`src/components/notes/` | `src-tauri/src/shelf/`、`src-tauri/src/notes/`、`src-tauri/src/commands/notes.rs`、`src-tauri/src/commands/shelf.rs` | [collection/README.md](collection/README.md)、[shelf/README.md](shelf/README.md)、[notes/README.md](notes/README.md) |
| 文件工作区、预览与编辑器 | `src/components/files/` | `src-tauri/src/file_workspace/`、`src-tauri/src/commands/file_workspace*.rs`、`src-tauri/src/commands/file_editor.rs` | [files-workspace/00-总览与开发路线图.md](files-workspace/00-总览与开发路线图.md)、[features/files-workspace.md](features/files-workspace.md) |
| 剪贴板 | `src/components/clipboard/` | `src-tauri/src/clipboard/`、`src-tauri/src/commands/clipboard.rs` | [clipboard/README.md](clipboard/README.md) |
| 全局搜索 | `src/components/global-search/`、`src/services/globalSearchNavigation.ts` | `src-tauri/src/global_search/`、`src-tauri/src/commands/global_search.rs` | [global-search/README.md](global-search/README.md) |
| 项目工作空间与开发工作空间 | `src/workbench/ProjectWorkspacePanel.tsx`、`src/workbench/creative/development/` | `src-tauri/src/commands/project_workspace/`、`src-tauri/src/commands/development_workspace/`、`src-tauri/src/development_lifecycle/` | [WORKSPACE_PROJECTS.md](WORKSPACE_PROJECTS.md)、[workspaces/development/README.md](workspaces/development/README.md) |
| 小说工作空间（桌面 + 移动） | `src/workbench/creative/novel/`、`src/workbench/NovelManuscriptPanel.tsx`、`apps/mobile/src/screens/` | `src-tauri/src/commands/novel_workspace.rs`、`src-tauri/src/commands/novel_*` | [novel-workspace/00-总览与文档治理.md](novel-workspace/00-总览与文档治理.md)、[mobile/README.md](mobile/README.md) |
| 组件库、UI 组件与主题 | `src/components/ui/`、`src/components/component-library/`、`src/styles/`、`src/styles-ui/` | — | [ui-themes/README.md](ui-themes/README.md)、[component-library/README.md](component-library/README.md) |
| 桌面壳层与桌面层 | `src/desktop-shell/`、`src/desktop-layer/` | `src-tauri/src/desktop_shell/`、`src-tauri/src/desktop_layer/` | [features/desktop-shell/README.md](features/desktop-shell/README.md)、[features/desktop-layer/README.md](features/desktop-layer/README.md) |
| 数据库、迁移与备份恢复 | — | `src-tauri/src/db/`、`src-tauri/src/commands/backup/`、`src-tauri/src/commands/restore.rs` | [architecture/DATABASE_ARCHITECTURE.md](architecture/DATABASE_ARCHITECTURE.md) |
| Agent 接入、MCP 与外部访问 | `src/components/agents/`、`src/components/devwork/` | `src-tauri/src/mcp/`、`src-tauri/src/agent_access/`、`src-tauri/src/agents/` | [AGENT_ADAPTERS.md](AGENT_ADAPTERS.md)、[AGENT_SKILL_ROUTING.md](AGENT_SKILL_ROUTING.md) |
| 移动端（Android） | `apps/mobile/src/`、`apps/mobile/modules/` | — | [mobile/README.md](mobile/README.md) |
| Personal Hub 与控制面 | — | `services/personal-hub-control-plane/`、`src-tauri/src/personal_hub/` | [personal-hub/README.md](personal-hub/README.md) |

已知桌面命令名（IPC）找调用点、注册与实现：

```powershell
node scripts/architecture/ipc-context.mjs <command_name>
```

## 3. 验证命令速查

在仓库根运行（完整说明与前置条件见 [DEVELOPMENT.md](DEVELOPMENT.md) §2 与 [QUALITY_GATES.md](engineering/QUALITY_GATES.md)）：

| 目的 | 命令 |
|---|---|
| TypeScript 类型检查（桌面前端） | `npm run typecheck` |
| 前端单元测试（`src/**`） | `npm test`（定向：`npx vitest run <file>`） |
| 脚本测试 | `npm run test:scripts` |
| 文档链接与治理检查 | `npm run docs:check` / `npm run docs:check:strict` |
| 架构守卫 / 依赖 / 边界 / 重复源码 | `npm run arch:guard`、`npm run arch:deps`、`npm run arch:boundary`、`npm run arch:dupes` |
| 样式守卫 / 文件规模守卫 | `npm run styles:guard`、`npm run size:guard` |
| 移动端 / 控制面测试 | 分别在 `apps/mobile`、`services/personal-hub-control-plane` 下 `npm test` |

Rust / Tauri 构建与真机验收的内存准入规则见 [DEVELOPMENT.md](DEVELOPMENT.md)。

## 4. 目录约定（2026-12-25 精简后）

- `docs/`：只保留当前有效的规范、架构、接口与索引；历史证据、截图、验收报告与逐篇 ADR 正文不再入库，统一从 git 历史追溯。
- `tmp/`、`.tmp/`、`output/`：本地验收/调试/原型临时区，已在 `.gitignore` 排除；不要在其中保存长期文件，也不要提交。
- 长期证据如需保留：先确认归属文档需要，再放入对应模块文档目录并在模块索引登记；默认直接不新增，避免再次膨胀。
