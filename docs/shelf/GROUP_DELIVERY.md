# 文件暂存：分区级投递

> 文档状态：Active
> 文档类型：Feature / API Contract / Security
> 责任模块：Shelf
> 维护角色：Shelf Maintainer
> 最后更新：2026-12-03
> 最后源码核对：2026-12-03
> 核对基准：`82ca810` + 当前未提交工作树
> 适用范围：Desktop
> 实现状态：Implemented（P2 代码已落地：preview + deliver + UI；本轮之前为 NOT_IMPLEMENTED）
> 验证证据：定向用例见 2026-12-03 验收报告 §5（`docs/acceptance/collection-notes-v2-2026-12-03/report.md`）；本轮 Rust 定向用例通过数以验收报告为准，真实 Tauri 运行态未验证。
> 验收结论：CONDITIONAL_PASS（自动化到模块级；真实 Tauri 运行态与 Windows 文件系统多尺寸验收待 P7）
> 事实依据：`shelf/group_delivery.rs`、`commands/shelf.rs::shelf_group_delivery_preview/shelf_group_deliver`、`ShelfGroupDeliveryDialog.tsx`、`ShelfGroupManager.tsx`、`fsops::copy_items/move_items`
> 替代关系：无

## 0. 与 Capture → Shelf 投递的区别

| 链路 | 来源 | 目标 | 幂等键 | 是否动真实文件 |
|---|---|---|---|---|
| Capture → Shelf | `quick_capture_items` | `shelf_groups` | `capture_shelf_deliveries` | 否 |
| **本文档：Shelf Group → DropTarget** | `shelf_groups` 的条目集合 | `shelf_drop_targets` 目录 | 无（重复投递会产生新副本，靠冲突策略处理） | copy 复制 / move 移动 |

本文档只描述后者。前者见 `docs/collection/CONTENT_FLOW_V2.md` 与 `docs/collection/CAPTURE_INTEGRATION.md`。

## 0.1 实现状态对照（2026-12-03）

- 已实现：`shelf_group_delivery_preview(group_id, target_id)`、`shelf_group_deliver(group_id, target_id, ids?)`、
  分区标题菜单「投递到…」、预览计数与逐项原因、执行结果分组、失败项子集重试。
- 已实现：目标只由 `target_id` 解析；执行前重新校验；`copy/move` 与冲突策略取目标配置；`removeAfter=false`；
  单批 200 条超限整批拒绝；link/text/失效引用/managed+move/随父文件夹条目逐项标记 skipped 并给出原因。
- 未实现（明确标注）：link/text 自动导出 `.url` / `.txt`；超过 200 条的可恢复后台批次；父子目录的显式合并预览项（当前以 skipped 原因表达）。

## 1. 目标

让用户在分区标题上直接执行“将这个分区的资料投递到某个真实目录”，不必先进入分区、全选、打开文件操作面板、再次选择目录。

分区是来源集合；投递目标仍然使用当前 `shelf_drop_targets`，不新建第二套目录目标管理。

## 2. 当前基础

已有：
- `shelf_drop_targets`：用户配置的真实目录目标。
- DropTarget 管理 UI。
- 目标具有可用状态、`op_mode`、冲突策略、最近使用信息。
- `shelf_copy_to(ids, target_dir, conflict_strategy, remove_after)`：复制暂存条目到目录。
- `shelf_move_items(ids, target_dir, conflict_strategy, remove_after)`：移动原文件/文件夹。
- `fsops::copy_items` / `move_items`：路径占用、父子路径识别、冲突处理和逐项报告。
- fsops 单批上限为 200 个条目。
- `ShelfOpReport` 有成功、跳过、失败、部分完成等逐项结果。

现有命令接受 `target_dir` 路径字符串；新的分区级入口不应让前端重新传递或拼接路径。

## 3. 目标交互

```text
分区标题菜单
  → 选择现有 DropTarget
  → 后端预览（按 group_id + target_id）
  → UI 显示操作模式、数量、不可处理项和冲突提示
  → 用户确认
  → 后端再次解析目标并校验
  → 复用 fsops copy_items / move_items
  → 逐项结果报告
  → 更新目标 last_used_at（仅成功后）
```

分区标题菜单增加：
- 投递到…
- 预览投递内容；
- 无目标时进入“管理投递目标”。

## 4. 目标与操作模式

### 4.1 目标目录

- UI 只提交 `target_id`。
- 后端通过 `target_id` 从 `shelf_drop_targets` 读取目标。
- 后端重新验证目标仍存在、启用、可访问且为目录。
- 后端规范化路径并复用现有安全检查。
- 不信任 UI 缓存的绝对路径。
- 目标目录位于暂存根内部时继续拒绝。

### 4.2 copy / move

沿用目标配置中的 `op_mode`：

| 模式 | 文件系统行为 | Shelf 记录 |
|---|---|---|
| copy | 复制到目标目录 | 保留原记录和来源 |
| move | 移动原文件/文件夹 | 保留条目 ID，更新引用路径与存在状态 |

首期固定 `remove_after=false`。投递成功不等于从暂存架删除记录。

### 4.3 冲突策略

沿用目标配置：
- `skip`：目标同名时跳过；
- `rename`：生成安全的新名称；
- 不覆盖已有文件；
- UI 预览必须展示策略；
- 逐项失败必须保留，不能因一个条目失败而伪造全批成功。

## 5. 支持范围

| Shelf 条目类型 | copy | move | 首期说明 |
|---|---|---|---|
| reference 文件 | 支持 | 支持 | 使用原始路径 |
| reference 文件夹 | 支持 | 支持 | 复用递归目录校验和父子路径去重 |
| managed 文件/图片 | 支持 | 不支持 | copy 为导出副本；move 沿用后端拒绝 |
| link | 不支持 | 不支持 | 后续可显式导出 `.url` |
| text | 不支持 | 不支持 | 后续可显式导出 `.txt` |
| missing reference | 跳过（skipped） | 跳过（skipped） | 不进入落架链路，执行报告记 skipped 并附失效原因 |

预览区分可处理、不支持类型、原文件失效、目标不可用、父子目录重复、托管条目与 move 不兼容。

## 6. 批次限制

分区投递使用本模块常量 `MAX_DELIVER_BATCH=200`（`group_delivery.rs`，与 fsops 落架链路的
`MAX_BATCH` 相互独立）：
- 分区条目数 ≤200：允许整分区投递；
- 分区条目数 >200：整批拒绝，要求用户选择不超过 200 项或分批选择；
- 不得静默只投递前 200 项；
- 未来若需要超大分区一键投递，应另行设计可恢复的批次任务。

## 7. 实际 API

```ts
// bridge.ts
shelfGroupDeliveryPreview(groupId, targetId) -> GroupDeliveryPreview
shelfGroupDeliver(groupId, targetId, ids?) -> ShelfOpReport
shelfUngroupedStats() -> ShelfGroupCounts   // 未分组区域真实统计，见 GROUPS_AND_DRAG
```

```text
GroupDeliveryPreview = {
  group_id, group_name, target_id, target_name, target_path, available,
  operation: "copy" | "move",
  conflict_strategy: "skip" | "rename",
  total, eligible, unsupported, missing, managed_move_blocked,
  over_batch_limit, max_batch: 200,
  entries: [{ id, display_name, kind, storage_mode, eligible, reason? }]
}
```

`ShelfOpReport` 复用现有文件操作报告：`success / skipped / failed / partial / removed / entries[]`
（`entries` 为 `id / display_name / source / target / status / reason`）。
`ShelfOpEntry` 契约不含 `kind` 字段：条目类别（链接/文本/失效/托管移动不兼容/随父目录）只能由
`reason` 文案区分，不要在 entry 上扩展或读取 `kind`。

契约：
- 未传 `ids` 时使用分区全部条目，`total > 200` 整批拒绝；
- 传 `ids` 时后端逐条验证这些条目当前仍属于 `groupId`，并重算 eligible；
- 不允许前端传 `targetDir`、任意文件路径、任意冲突策略或 `removeAfter=true`；
- 后端根据数据库目标配置决定 copy/move 和冲突策略；
- 执行前重新解析目标（`drop_targets::resolve_dir`：存在、目录、可访问、不在暂存根内）；
- 未进入 eligible 的条目（link/text、失效引用、managed+move、随父目录）在执行结果中
  逐条记为 `skipped` 并附原因，顺序与 `ids`/预览清单一致；
- 仅当 `success > 0` 时更新 `last_used_at`；
- `traceId` 不参与幂等或鉴权；命令层只记录计数与错误类别。

## 8. 失败与重试

- 部分成功：展示成功/跳过/失败/部分完成数量，并逐项展示原因。
- 重试只允许选择失败项；不得对已成功项盲目重跑，避免 copy+rename 产生重复文件。
- 纯 skipped 子集重试（只有失效/不支持项）会被后端整批拒绝并提示「没有可投递的内容」。
- move 失败时遵循现有 fsops 恢复语义。
- 目标失效时整批在执行前拒绝。
- 不能把目标管理里的“可用”缓存当作执行时授权；执行时必须重新校验。

## 9. 安全要求

- 目标目录路径只由后端从 target ID 解析。
- 执行前重新检查目标路径。
- 复用现有路径规范化、路径占用、系统目录保护、符号链接/重解析点策略。
- 不允许路径穿越、UNC/设备路径绕过或暂存根自引用。
- 不自动下载链接。
- 不自动永久删除。
- 诊断日志只记录 operation、计数和错误类别，不记录正文或不必要的完整路径。

## 10. 验收

- copy 后源文件和 Shelf 记录保留；
- move 后源路径变化、Shelf ID 不变、分区归属不变；
- managed move 明确失败，copy 正常导出；
- link/text 不会被当成真实文件处理；
- 超过 200 项时不发生静默截断；
- 预览后目标被删除/不可访问，执行拒绝；
- 部分失败报告完整，重试失败项不会重复成功项；
- 目标最近使用时间只在成功后更新；
- Windows 真实文件系统与 Tauri/WebView2 环境需实测。
