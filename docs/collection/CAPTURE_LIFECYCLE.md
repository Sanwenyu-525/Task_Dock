# 捕获记录生命周期（Capture Lifecycle）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented｜
> 验证证据：`test_executed`（Rust store 专项；前端基线见 [CAPTURE_TESTING](CAPTURE_TESTING.md)）

## 1. 记录状态机（当前真实）

```text
                    quick_capture_submit
 idea/text/link ─────────────────────────────► inbox
                                                 │
                    mark_handled                 │  convert_to_task
                                                 ├──────────────► handled
                                                 │
                                                 └──────────────► converted (+ task_id)

 task/todo ── submit（同一事务建任务）──────────► converted (+ task_id)
```

```text
inbox ── mark_handled ──► handled
inbox ── convert_to_task ──► converted
converted ── mark_handled ──► converted（后端显式保持，不降级）
handled/converted ── delete ──► 删除（不可恢复）
```

- 只有三个持久状态：`inbox`、`handled`、`converted`。没有 `delivered_note` 或
  `delivered_shelf` 状态。
- 转笔记、转暂存、复制都是**外部动作**，不修改 `status`；原始记录保留。
- 状态变化是单行 `UPDATE`；`task_id` 只由建任务链路写入。

## 2. 为什么没有「已投递」状态

用户任务书建议的「已转任务 / 已投递到笔记 / 已投递到暂存」不能直接当成现有状态：

| 候选状态 | 现有事实 | 结论 |
|---|---|---|
| 已转任务 | `status='converted'` + `task_id` 已存在 | 可表达，保留 |
| 已投递到笔记 | `notes.source_capture_id` 唯一索引可追踪 | 不需要在捕获表加状态；同一 capture 最多一条笔记 |
| 已投递到暂存 | `shelf_items` 没有 `source_capture_id`；同一 capture 可多次投递文本/链接 | 单状态无法表达「投递了几次、投到哪」；不新增状态 |
| 已处理 | `status='handled'` | 保留，与「投递」正交 |

**决策**：`status` 继续表示「处理状态」，投递结果通过目标模块自身的数据追踪或即时反馈表达；
不新增枚举值、不新增投递列、不做迁移。若未来需要多目标审计，应新增独立关系表（future），
不能把 `status` 当多选标签。

## 3. 提交生命周期

| 阶段 | 数据变化 | 失败行为 |
|---|---|---|
| 输入 | 内存正文/类型/附件；草稿防抖写 `quick_capture_draft` | 不阻塞输入 |
| 提交 | 单事务：查重 → 条目 → 任务（task/todo）→ 附件转移 → 删草稿 | 整体回滚；草稿与附件保留 |
| 成功 | `items` 新增/已存在；`task_id/status` 按类型；草稿删除 | 前端清空并隐藏窗口 |
| 重复提交 | 唯一索引命中，返回已有记录 `duplicate=true` | 不重复建任务/不重复转移附件 |
| 自动建任务 | kind=task 解析 NLP 时间/重复；kind=todo 只取标题 | 标题超长/内容空等校验失败 → 整个事务失败，不留半条记录 |

## 4. 处理动作生命周期

| 动作 | 前置 | 结果 | 原记录 | 附件 |
|---|---|---|---|---|
| 转任务 | 后端接受非 `converted`（含 `handled`）；当前 UI 只给 `inbox` 显示按钮 | 新 task + `status=converted` + `task_id` | 保留 | 不迁移 |
| 转笔记 | 任意 status | 新 note（`source_capture_id` 唯一） | 保留、状态不变 | 不迁移 |
| 转暂存（文本/链接） | kind=text/idea/link | 新 shelf 条目（独立） | 保留、状态不变 | 不迁移 |
| 图片逐张存暂存 | 条目有附件 | 新 shelf 托管副本 | 保留、状态不变 | 原附件保留 |
| 标记已处理 | `status=inbox` | `status=handled` | 保留 | 不动 |
| 删除 | 任意 | 记录与附件行删除；文件提交后删除 | 删除，无回收站 | 删除 |
| 复制 | 任意 | 系统剪贴板 | 不变 | 不动 |

### 4.1 重复投递

| 目标 | 幂等 | 说明 |
|---|---|---|
| 任务 | 后端 `convert_to_task`：已 converted 直接返回，不重复建任务 | 重复点击返回同一条 |
| 笔记 | `source_capture_id` 唯一索引 + 并发冲突兜底 | 重复返回已有笔记 `duplicate=true` |
| 暂存 | **不幂等**：每次点击生成新的独立 shelf 条目 | UI 连点用 `busyId` 防在同一页面重复；跨页面/重复打开仍可能重复，文档不承诺去重 |
| 标记已处理 | 重复调用返回同一 handled 记录 | 幂等 |

## 5. 删除与恢复边界

- 收集箱删除是**硬删除**：无回收站、无撤销；删除前 UI 行内二次确认（3 秒自动收起）。
- 删除事务只删 `quick_capture_items` 与该条目的附件行；附件文件在提交后删除，删不掉由
  `cleanup_orphans` 按「未引用且 >1 小时」回收。
- `notes.source_capture_id` 不是外键；捕获删除后笔记保留，来源 ID 成为历史指针。
- 暂存副本独立：删除捕获不影响已保存的暂存条目；删除暂存不影响原捕获附件。
- 任务删除：`quick_capture_items.task_id` 是软引用，不级联；历史记录保留悬空 `task_id`，
  UI 不把悬空引用当成任务仍存在。

## 6. 状态展示与计数

- 列表默认 `filter='inbox'`，显示未处理；切「全部」显示所有状态。
- `inbox_count` 是后端全表 `status='inbox'` 计数；`total_count` 是全表计数。
- 类型计数当前按**已加载条目**统计，不是全量；UI 必须保留该提示，不能把类型数字说成总数。
- 空态区分（目标）：真正无记录 / 无未处理但有历史 / 当前类型无结果 / 搜索无结果。
  见 [CAPTURE_INTERACTIONS §4](CAPTURE_INTERACTIONS.md#4-空态矩阵目标)。

## 7. 生命周期不变量

1. 原始捕获记录在转换时默认保留；不得未经用户确认自动删除。
2. 重复提交由 `client_id` 唯一索引兜底；重复转换由目标模块自身幂等键兜底。
3. `status` 只有三值；新增状态或列必须单独评审迁移，不在本任务范围。
4. 删除不可恢复；UI 必须明确二次确认，文档不得写「可撤销」。
5. 附件归属：草稿 → 条目在同一事务转移；转换不搬附件。
