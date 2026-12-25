# 技术架构：分层、复用与装配

## 1. 总体结构

```
┌───────────────────────────────────────────────────────────────┐
│ UI 层                                                          │
│  主窗口与工作台  ── TransferPanel / TransferDrawer                      │
│  WorkbenchShell（工作台） ── 文件工作区工具栏/右键              │
│  各页面只调用 lib/crossTab 与自身 store                        │
└───────────────▲───────────────────────────────┬───────────────┘
                │ 订阅/查询                      │ 命令调用
┌───────────────┴───────────────────────────────▼───────────────┐
│ 跨 Tab Integration Layer（前端，src/lib/crossTab/）             │
│  ActionRegistry  useTransferStore           ContextResolver     │
│  IntegrationEventBus   TransferClient（命令封装）             │
└───────────────▲───────────────────────────────┬───────────────┘
                │ Tauri 事件                     │ invoke
┌───────────────┴───────────────────────────────▼───────────────┐
│ Rust 服务层                                                    │
│  transfer（items/links/batches/context/execute）               │
│  fsops（文件任务调度：copy/move/delete/**write**）              │
│  clipboard（历史/图片缓存）  shelf（暂存架）  planning/tasks…    │
│  SQLite（单一写连接 + 读连接池，WAL）                           │
└───────────────────────────────────────────────────────────────┘
```

## 2. 复用映射：需求里的每项能力实际落在哪

| 需求中提到的能力 | 项目中的真实实现 | 本系统如何使用 |
|---|---|---|
| ClipboardService | `src-tauri/src/clipboard/*`、`clipboard_*` 命令 | 只读引用；图片按 id 取缓存路径；文本按需 `clipboard_item` 读取 |
| FileOperationService | `src-tauri/src/fsops/mod.rs`（Scheduler + JobRegistry）+ `file_workspace` | 工作篮写入和复制使用 fsops 的有回执入口，移动沿用 `start_move`，撤销复用同一队列 |
| File safety | `file_workspace::validate_abs_path/sanitize_name/Conflict`、`fs_safety` | 所有目标目录与文件名必须经过这些函数 |
| TaskService | `commands/tasks.rs`、`bridge.createTask` | 动作 handler 调用既有 createTask，不新建任务表 |
| ProjectService | `workspace_projects`、`project_hub`、`workspace_task_links`、`shelf_project_links` | 关联走既有表；不复制项目资料 |
| PlanningService | `planning_projects/features/steps` | 规划↔任务关联落 `entity_links`；进度计算仍由 planning 提供 |
| KnowledgeService | `capability::knowledge`（kb/doc/import/search/link/backlink） | 文本建文档、文件导入、关联走既有 `knowledge_links` |
| EventBus | 前端 `createSubscriptionScope` + Tauri `listen` | 新增类型安全 `IntegrationEventBus`；**不**替代后端事件 |
| ContextMenu | `src/components/ui/PointerMenu`（右键）、`DropdownMenu`（下拉） | `SendToMenu` 基于 DropdownMenu；右键菜单复用 PointerMenu |
| DragDrop | `dragPayload.ts` + Rust `dragdrop`（OS 拖入）、`useDropTargetsStore` | P1 采用应用内 HTML5 载荷（`application/x-taskdock-transfer`），不新建 OS 拖拽通道 |
| PanelManager | 无统一实现（各页各自管理右栏/抽屉） | 新增 `panelState.ts`，**只管理全局工作篮**，不接管页面自身右栏 |
| CommandRegistry | `src/lib/commandRegistry.ts`（命令面板，白名单动作） | 不复用其执行白名单；新增 `ActionRegistry` 专管跨模块动作，两者职责不同 |

## 3. 前端服务职责

### 3.1 TransferClient（`transferClient.ts`）

- 唯一允许调用 `transfer_*` 命令的前端模块；
- 只整形参数并调用命令。预览确认在 `TransferConfirmDialog`，执行、监控和结果刷新在 `useTransferStore`。
- 不做 UI 文案以外的业务判断；权限/合法性由后端与 `ActionRegistry` 双重校验。

工作篮 `useTransferStore` 的删除/撤销与批次响应规则（2026-11-29）：

- 删除前逐条调用 `getItem()` 取最新完整正文，不能在读取失败后用列表缓存兜底并删除。
  只有后端报告实际删除数量大于 0 时才替换恢复快照，空操作不覆盖上一份快照。
- `undoRemove()` 根据 `TransferAddReport` 保留未恢复的条目；部分失败且去重返回其他 ID 时，无法可靠对应的原快照
  保守保留，不靠标题推测对应关系。全部无拒绝时按后端成功/去重结果完成恢复。快照更新前检查对象身份，旧响应不覆盖新删除。
- 事件/撤销触发的 `refreshBatch()` 同样检查监控代次与当前批次 ID；旧查询不得复活已关闭批次、覆盖新批次或停止其轮询。
  此前只有定时轮询具备该保护，事件分支遗漏。公开 IPC、返回类型和数据库不变。

### 3.2 ActionRegistry（`actionRegistry.ts`）

- `registerAction` 拒绝重复 ID，窗口装配用 `ensureAction` 幂等安装。`resolveAvailableActions` 只返回当前内容与上下文可用的动作。需要解释不可用原因时调用 `evaluateAction`。
- `executeAction` 再做可用性和确认检查，通过后调用动作自身的 `run`。具体业务仍归所属模块，命令面板白名单与跨模块动作分开维护。

### 3.3 ContextResolver 与事件

`contextResolver.ts` 通过 `transferClient.ts` 读写窗口上下文。`useTransferStore` 保存当前窗口、面板和批次状态。`eventBus.ts` 为同一事件复用 Tauri 监听，装配和释放见 §5。实体关联按领域已有入口或 `entity_link_*` 命令处理，详见[接口](API_SPEC.md)。

## 4. Rust 服务职责

### 4.1 transfer 模块

| 文件 | 职责 |
|---|---|
| `store.rs` / `batches.rs` | 条目内容、去重、在途认领、批次和撤销凭据。创建批次与标记发送中同事务，收尾时批次和条目也同事务 |
| `execute/target.rs` / `plan.rs` | 验证目标并生成计划，预览与执行共用规划逻辑 |
| `execute/start.rs` | 先保存计划与条目映射，再提交 fsops 并关联作业 ID。关联失败时向作业请求取消，并在原句柄保留批次归属 |
| `execute/monitor.rs` / `finalize.rs` | 监控最多等 30 分钟，超时保留在途状态。查询单批次或打开列表时零等待对账，列表一次最多核对 64 批。按原状态、计划和作业 ID 条件写入，只有提交方广播结果 |
| `execute/undo.rs` | 仅撤销核实过的新文件。前台等待上限 20 秒，后台仍持有批次锁并提交结果 |
| `context.rs` / `links.rs` | 按窗口保存内存上下文 / 实体验证、关联和查询 |

### 4.2 fsops 的扩展点

工作篮复用 `JobRegistry`、调度器和逐文件回执。只有需要文件撤销凭据的写入和复制才记录成功时的文件身份。非覆盖策略在最终提交文件时仍禁止替换同名目标。复制、写入按实际落点返回，移动及覆盖无恢复原件的承诺。撤销边界见[文件保护](SECURITY.md)。

文件系统和 SQLite 不能组成同一事务。作业尚在执行时保留认领。重启或作业淘汰后若无法取回回执，按未知结果提示核对目录，不从路径推测成功，不重放整项。旧计划连条目 ID 都未保存时，历史孤项无法自动匹配。

### 4.3 事件

| 事件 | 载荷与用途 |
|---|---|
| `transfer:context-changed` | `TransferContext`，按窗口过滤 |
| `transfer:batch-changed` | `TransferBatch`，提交收尾或撤销结果后通知。当前批次按 `id` 匹配并经 `transfer_batch` 回查 |
| `recycle:job-progress` | fsops 的作业进度，不据此宣布批次成功 |

## 5. 模块装配与扩展

- 窗口级装配点：`src/services/crossTab/initialize.ts` 的 `initializeCrossTabModules()`；
  主窗口 `App` 与完整工作台 `WorkbenchShell` 各自挂载时调用，卸载调用 `disposeCrossTabModules()`。
  每个 WebView 独立注册，启动/释放均幂等。
- 上下文事件必须等待本窗口 label 就绪后再过滤，不得在 label 为空时接受其他窗口广播。
  本次初始化已收到本窗口新事件后，迟到的初始 `getContext()` 快照不再写回；释放后的所有异步响应
  也不得写回。每次装配的有效标记独立，旧请求不能污染重新装配后的新上下文。
  原因：旧实现的初始请求与事件分支无顺序保护，且退订不能取消已在途的 Promise。
  自动化回归见 `src/services/crossTab/initialize.test.ts`，不代表已完成真实双窗口验收。
- 当前任务/工作篮适配器以 `installTaskActions()` / `installTrayActions()` 注册动作，
  与对应 `uninstall*` 配对；页面上下文经 `contextResolver` 更新，事件订阅由窗口级装配管理。
- 新增 Tab 不需要改 `FullView`：面板与菜单都从 `ActionRegistry` 动态生成。

## 6. 已知取舍

1. 主窗口与工作台各自装配，复用工作篮面板。停靠列和抽屉互斥。当前目录只用于推荐，执行需要明确传入目标。
2. 条目和批次跨窗口共用 SQLite，草稿、活动批次和上下文按窗口管理。不从其他窗口的事件接管当前操作。
3. 历史批次可读不等于可撤销。旧记录缺少成功文件身份时，优先保留文件。
