# 快速收集：批量处理

> 文档状态：Proposed
> 文档类型：Feature / API Contract
> 责任模块：Collection / Capture
> 维护角色：Capture Maintainer
> 最后更新：2026-12-02
> 最后源码核对：2026-12-02
> 核对基准：`b7b7fd0` + 当前未提交工作树
> 适用范围：Desktop
> 实现状态：partial（P1–P6 代码已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（定向自动化与静态检查；运行态未执行）
> 验收结论：NOT_ASSESSED（待 P7 真实运行态验收）
> 事实依据：`CaptureInboxPanel.tsx`、`useCaptureStore.ts`、`quick_capture/store.rs`、`CAPTURE_LIFECYCLE.md`、`CAPTURE_INTEGRATION.md`
> 替代关系：无

## 1. 目标

允许用户在收集箱中选择多条已加载记录，对这些记录执行安全、可追踪的批量操作。

批量不是“循环点击按钮的视觉包装”。每个操作必须有明确事务语义、部分失败语义和逐项反馈。

## 2. 选择范围

首期：
- 支持当前已加载列表条目多选；
- 支持单选、Ctrl/Cmd 切换、Shift 范围选择；
- 支持“选择当前已加载”；
- 不提供“全数据库全选”；
- 当前 query/filter 改变时清理选择或要求用户确认；
- 建议最大选择数 100；超过上限时明确提示；
- 选择状态不写数据库。

原因：当前列表分页；全库选择需要后端快照、权限和长任务状态；首期不应把页面上 50/100 条误当作全库。

## 3. 支持的批量动作

| 动作 | 首期 | 语义 |
|---|---|---|
| 标记已处理 | 是 | 只处理 inbox；handled/converted 跳过 |
| 转为任务 | 是 | 每条独立事务，允许部分成功 |
| 发送到暂存分区 | 是 | 仅 idea/text/link；指定目标分区 |
| 追加到已有笔记 | 是 | 同一目标笔记；整体事务；重复来源跳过 |
| 复制内容 | 可选 | 首期可只支持合并为纯文本 |
| 批量删除 | 否 | 当前硬删除，无回收站；先完成可恢复删除体系 |
| 批量新建多篇笔记 | 否 | 容易生成大量碎片笔记，优先追加到已有笔记 |

## 4. 动作语义

### 4.1 批量标记已处理

建议命令：`quick_capture_batch_mark_handled(ids)`

- 后端去重并限制最多 100 个 ID。
- 在一个 SQLite 事务中查询并更新。
- 只将 `status='inbox'` 更新为 `handled`。
- `handled` 返回 unchanged/skipped。
- `converted` 返回 skipped，不得降级。
- 缺失 ID 返回 not_found。
- 数据库错误时整批回滚。
- 返回 requested / changed / skipped / missing。

### 4.2 批量转任务

建议命令：`quick_capture_batch_convert_to_task(ids)`

- 每条捕获使用现有 `convert_to_task` 的校验和事务。
- 每条独立事务，避免一条标题异常使其他记录全部失败。
- 已 converted 的记录按现有幂等语义返回已有 task_id。
- 某条失败不回滚其他已成功记录。
- 最大 100 条。
- 前端不能显示单一“全部成功”；必须展示成功/已存在/失败数量及逐条原因。
- 运行并发建议串行或低并发（≤3），避免一次创建大量任务造成 UI/DB 峰值。

### 4.3 批量发送到 Shelf

仅支持：
- `idea` / `text` → Shelf text；
- `link` → Shelf link；
- `task` / `todo` 若已 converted，不作为文本再次投递，除非用户显式选择“复制原始描述”。

用户必须选择目标分区；默认可以是 `shelf-default`，但确认面板必须显示目标名称。

附件不自动转移。结果必须提示附件仍保留在收集箱；用户可在附件操作中单独保存到 Shelf。

幂等建议：
- 新增 `capture_shelf_deliveries` 关系表，唯一键 `(capture_id, group_id)`。
- 同一捕获重复发送到同一分区时返回已有 Shelf item，不重复创建。
- 若记录的 shelf item 已不存在，可在显式重试后重建并更新映射。
- 若用户确实需要复制第二份，必须走显式“再创建一份”动作，而不是靠重复点击实现。
- 单条发送和批量发送共用同一后端服务，不能保留两套逻辑。

### 4.4 批量追加到笔记

- 选择多条 Capture；
- 选择一篇已有 Note；
- 预览追加内容和总字符数；
- `notes_append_captures` 在一个事务中写正文和来源关系；
- 任一来源不存在、revision 冲突或正文超过上限时整批失败；
- 重复来源按关系表唯一键跳过；
- 详情见 `CAPTURE_TO_NOTE_APPEND.md`。

## 5. 统一结果契约

```ts
type BatchItemResult = {
  id: string;
  status: "success" | "duplicate" | "skipped" | "failed";
  reason?: string;
  targetId?: string;
};

type BatchReport = {
  requested: number;
  succeeded: number;
  duplicated: number;
  skipped: number;
  failed: number;
  entries: BatchItemResult[];
};
```

这是 API 草案，不是当前存在的 DTO。错误详情不得包含敏感文件内容或完整捕获正文。批量结束后只清除成功项的选择；失败项保留，便于重试。

## 6. 删除策略

首期不实现批量删除。

当前 `quick_capture_delete`：
1. 在事务中删除捕获记录；
2. 删除附件元数据行；
3. 提交后删除附件文件；
4. 无收集箱回收站和撤销能力。

因此：
- 批量删除会放大不可恢复损失；
- 不允许简单循环调用 `quick_capture_delete` 后显示“可撤销”；
- 应先单独设计 capture_trash 快照、附件保留、撤销、过期清理、备份恢复；
- 在这项基础能力完成前，批量工具栏不出现删除动作。

## 7. UI 规范

- 选择态下出现固定批量工具栏，不挤压列表内容。
- 显示已选数量与“清除选择”。
- 动作按安全性分组：标记/投递/转任务；不把删除作为主按钮。
- 不支持的类型应显示禁用原因，而不是点击后才失败。
- 执行中显示进度和取消边界；若后端事务已开始，不承诺可中断。
- 结果按成功、重复、跳过、失败区分。
- 窄容器将动作收进菜单，但已选数量保持可见。

## 8. 验收

- 空选择时工具栏不显示。
- 选择当前已加载条目不误称全库全选。
- 超过 100 条拒绝且有提示。
- 标记已处理只改变 inbox。
- converted 不降级、不重复建任务。
- 批量转任务部分失败有逐项结果。
- 批量发送到同一分区重试不产生重复 Shelf item。
- 附件不被静默复制/删除。
- 批量追加到笔记遵守 revision 和来源幂等。
- query/filter 切换不会把旧选择作用到新列表。
- 页面卸载、切换 Tab、操作失败时不会遗留 busy 状态。
