# 工作篮命令与回执

事实源为 [Tauri 命令](../../../src-tauri/src/commands/transfer.rs)、[Rust 模型](../../../src-tauri/src/transfer/mod.rs)、[调用封装](../../../src/lib/crossTab/transferClient.ts) 和 [前端类型](../../../src/lib/crossTab/types.ts)。下表按前端参数名列出，省略 Tauri 注入的状态和窗口。查看调用方用 `node scripts/architecture/ipc-context.mjs transfer_execute`。

## 1. 工作篮 IPC

### 1.1 条目

| 调用 | 返回与边界 |
|---|---|
| `transfer_add(items)` | `TransferAddReport`。分开处理新增、去重、拒绝，不能只看命令是否成功 |
| `transfer_list(filter?)` / `transfer_get(itemId)` | `TransferPage` / `TransferItem`。列表先对账在途批次，完整正文按 ID 取 |
| `transfer_update(itemId, patch)` / `transfer_pin(itemId, pinned)` | `TransferItem`。在途认领的内容不能修改或移除 |
| `transfer_remove(ids)` / `transfer_reorder(ids)` | `{ removed }` / 无返回值 |
| `transfer_clear_temporary()` / `transfer_counts()` | 清除未固定的 ready、expired，返回数量 / `TransferCounts` |

`transfer_list` 的 `filter.trayOnly` 是可选查询条件，省略或为 false 时保留原有历史查询。为 true 时，统计和分页都排除未固定的已发送记录，保留固定项。面板首屏 80 条，继续按 `offset` 读取。旧后端无法识别此条件，交付时前后端应配套更新，回退可一起换回前版，无数据迁移。Breaking Change: No。

### 1.2 目标校验与预览

`transfer_validate_target(target)` 返回 `TargetValidation`。文件目标为 `{ module: "files", ref: 目录绝对路径 }`。`transfer_preview(ids, target, options?)` 返回 `TransferPreview`，按 `targetValid`、`targetMessage`、`conflicts`、`unsupported`、`moveRemovesSources` 和 `warnings` 展示预览。校验通过仍需执行时复查。

### 1.3 执行

`transfer_execute(ids, target, options?, operationId?, previewKey?)` 返回 `TransferBatch`。预览与执行使用同一份规范化选择、目标和选项。默认自动改名、复制、文本单独保存为 txt、网址保存为 url。合并文本按原条目回写，一条剪贴板记录的多个文件合为一条回执。

预览返回 `previewKey` 和 `reviewItems[]`。每项包括 `itemId`、`title`、`reason` 和上次发送目录 `target`，缺失或同刻有多个目标时为 null。前端逐项展示，用户勾选核对后才允许重新发送。每次更新预览都取消上一次勾选。提交时带回当前预览键，后端检查条目版本、选择顺序、目录和选项，在认领事务内再次核对版本。它用于防止过时操作，不能证明磁盘内容没有变化。

接口字段为兼容扩展，普通调用仍能省略预览键。例外是上次结果不明或部分完成的条目，缺少匹配预览会返回冲突，旧客户端应升级后再人工核对。Breaking Change: Yes（仅限这类重发行为）。前后端同批切换。回退时保留库和原目录，先核对未结算项，禁止用旧客户端直接重放。

### 1.4 批次、重试与撤销

| 调用 | 结果 |
|---|---|
| `transfer_batch(batchId)` | 对账并返回 `TransferBatch`。`pending`、`running` 仍需等待，监控超时不等于失败 |
| `transfer_batches(limit?)` | 已落库的批次摘要列表，调用封装默认请求 10，命令省略参数默认 20 |
| `transfer_retry(batchId, options?)` | 原批次已结束且仍有明确失败条目才创建新批次。优先原选项，旧记录缺选项才用入参 |
| `transfer_undo(batchId)` | `BatchUndoResult`。读 `ok`、`moved`、`message` 并回查批次，部分撤销可能只回收一部分文件 |

没有单独的工作篮批次取消命令。实际文件作业由 fsops 管理。撤销条件见[文件边界](SECURITY.md)。

### 1.5 窗口上下文

`transfer_context_get()`、`transfer_context_update(patch)`、`transfer_context_clear()` 均返回 `TransferContext`。由调用窗口 label 隔离，只在内存保存。`transfer:context-changed` 按窗口过滤，推荐目录不能替代用户确认。

### 1.6 实体关联

`entity_link_create(input)` 返回 `EntityLink`，`entity_link_batch(inputs)` 分别返回 `created`、`failed`。`entity_link_remove(linkId)` 返回布尔值，`entity_link_unlink(sourceType, sourceId, targetType, targetId, relation?)` 返回数量。`entity_link_related(entityType, entityId)` 返回 `RelatedEntity[]`。已有专用领域关联继续走原接口。

## 2. 前端入口

- [装配](../../../src/services/crossTab/initialize.ts) 在各窗口安装动作和订阅。[动作注册表](../../../src/lib/crossTab/actionRegistry.ts) 用 `resolveAvailableActions` 选择可用动作，`executeAction` 复查可用性和确认。
- [上下文](../../../src/lib/crossTab/contextResolver.ts) 负责窗口、模块和当前对象。[事件订阅](../../../src/lib/crossTab/eventBus.ts) 的 `subscribe` 返回释放函数。`transfer:batch-changed` 的批次标识是 `id`。
- [工作篮 store](../../../src/store/useTransferStore.ts) 负责命令和轮询，事件到达后仍按当前批次 ID 与监控代次回查。展示按 [TransferBatchEntries](../../../src/components/transfer/TransferBatchEntries.tsx) 处理。

## 3. 结果解释

命令级错误沿用 `AppError`。逐项以 `entries[].status`、`code`、`message`、`target` 为准。单文件成功时展示实际路径，多文件条目按摘要核对目录。`failed` 是明确失败数，`skipped` 包括无法确认的结果。`partial` 可能没有成功项。

| 条目结果 | 处理 |
|---|---|
| `sent` | 查看实际目标。只有经过核实的新文件才可撤销 |
| `FS_OP_CONFLICT` 且 `skipped` | 按冲突策略跳过，用户可调整后另发 |
| `FS_OP_CANCELLED` | 已取消，不能自动重发 |
| `FS_OP_UNKNOWN`、`FS_OP_UNVERIFIED`、`FS_OP_PARTIAL` | 核对源和目标，不对整条重试。多文件部分成功时仅对有凭据的成功文件开放撤销 |
| `failed` | 通过原批次重试，后端重新检查条目状态 |
