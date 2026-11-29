# 捕获跨模块集成（Capture Integration）

> 文档生命周期：Proposed（2026-11-29）｜实现状态：partial｜
> 验证证据：`test_executed`（转换/全局搜索/MCP 合约）；端到端 `runtime_verified` 待第二阶段
>
> 本文说明捕获与其它模块的**真实接口**与边界。捕获数据模型见
> [CAPTURE_DATA_MODEL](CAPTURE_DATA_MODEL.md)，生命周期见 [CAPTURE_LIFECYCLE](CAPTURE_LIFECYCLE.md)。

## 1. 集成总表

| 模块 | 方向 | 当前实现 | 原始捕获是否保留 | 附件 |
|---|---|---|---|---|
| 任务 | 捕获 → 任务 | 提交 task/todo 时同事务建任务；收集箱转任务 | 是 | 不迁移 |
| 笔记 | 捕获 → 笔记 | `notes_convert_capture`，`source_capture_id` 唯一 | 是 | 不迁移 |
| 文件暂存架 | 捕获 → 暂存 | 文本/链接新建条目；图片逐张「保存到暂存架」 | 是 | 生成独立托管副本 |
| 剪贴板 | 捕获 ↔ 剪贴板 | 复制捕获内容到系统剪贴板；**不自动读取** | 不适用 | 不适用 |
| 文件工作区 | 无直接 | 暂存架在文件工作区内展示；捕获不直接投文件 | — | — |
| 项目中枢 | 无直接 | 捕获/笔记均无 `project_id`；项目可引用任务 | — | — |
| 全局搜索 | 搜索 → 捕获 | 分类 `capture`；定位收集箱 | 是 | 搜索结果不带附件 |
| Agent | 无捕获工具 | MCP 只有笔记工具；捕获未开放 | — | — |
| 移动端 | 同步 | `capture` 仅同步 `inbox`；状态变化对手机是 tombstone | 见 §7 | 不同步附件 |
| 备份 | 持久化 | 三表入 `BACKUP_TABLES`；图片文件不入包 | 是 | 不打包 |

## 2. 任务

### 2.1 自动建任务（提交时）

```text
kind=task: build_task_input("task", content) → 解析优先级/时间/重复 → create_task_tx
kind=todo: build_task_input("todo", content) → 仅标题（首行）→ create_task_tx
```

- 都在 `quick_capture_submit` 的同一事务内；任务创建失败 → 捕获不落库，草稿保留。
- 成功后 `quick_capture_items.task_id = 新任务 ID`、`status='converted'`。
- `task`/`todo` 记录不会进入 `inbox` 筛选；但会出现在「全部」。
- 事件 `quick-capture-created` 带 `task_id`，主窗同时刷新任务列表。

### 2.2 收集箱转任务

- `quick_capture_convert_to_task`：非 converted 时建任务 + 回写；converted 直接返回。
- 标题取正文首行（≤200），描述取剩余（≤1000 截断）；空正文返回校验错误。
- 原记录保留；附件不迁移；任务删除后 `task_id` 悬空，历史仍可读。
- 目标 UI：Toast「查看任务」；当前只有成功 Toast。

### 2.3 缺口

- 没有「转任务时携带附件/备注」的能力；不要在本期伪造。
- 没有批量转任务；逐条调用。

## 3. 笔记

- `notes_convert_capture(capture_id)`：读捕获的 `content` 作为正文；若存在 URL 且正文未包含，
  追加 `\n\n<url>`；若存在备注，追加 `\n\n备注：<note>`；标题取正文首行。创建 `notes` 行并写
  `source_capture_id`；重复调用返回已有笔记。
- 原 capture **不改 status、不删**；附件不迁移。
- 笔记标题默认取正文首行（≤200），正文为完整内容；用户可在笔记中继续编辑。
- 详细幂等/字段映射见 [NOTES CAPTURE_CONVERSION](../notes/CAPTURE_CONVERSION.md)。
- 当前 UI 转换成功后切到笔记子页并定位；目标保留。

## 4. 文件暂存架

| 动作 | 接口 | 结果 | 幂等 |
|---|---|---|---|
| 文本转暂存 | `shelf_add_text` | 新 shelf 条目 | 否（重复点击生成多条） |
| 链接转暂存 | `shelf_add_link(url, note/title)` | 新 shelf 条目 | 否 |
| 图片存暂存 | `quick_capture_attachment_to_shelf(id)` | 复制图片到 shelf 托管目录，新条目 | 每次生成新副本 |
| 原始附件 | 不移动 | 原捕获仍引用原文件 | — |

- 暂存条目没有 `source_capture_id`；无法从暂存反查捕获。文档不承诺来源追踪。
- 删除捕获不影响已复制到暂存的图片；删除暂存不影响捕获附件。
- 文件工作区只负责展示暂存架；捕获不直接写入文件库。

## 5. 剪贴板

- 捕获窗/收集箱的「复制」是显式用户动作：把 content（链接类型为 URL）写入系统剪贴板。
- 不自动监听剪贴板、不自动创建捕获；剪贴板模块的隐私边界独立。
- 复制不改变捕获状态；不记录剪贴板正文到日志。

## 6. 全局搜索

- `global_search` 的 `capture` 分类：字段 `content/url/note/kind`；默认 6、最大 20；
  `inbox` 优先、时间倒序；摘要不含附件。
- 定位：`pendingLocate(category='capture')` → 收集与暂存/inbox → 清筛选 → 列表定位。
- 越页定位缺口与修复见 [CAPTURE_SEARCH_AND_FILTER §4](CAPTURE_SEARCH_AND_FILTER.md#4-定位边界与修复方案)。
- 全局搜索不替代收集箱搜索：前者跨模块少量命中，后者在收集箱内分页/筛选。

## 7. 移动端同步

真实映射（`src-tauri/src/mobile_sync/sync.rs`）：

| 桌面 | 协议 | 说明 |
|---|---|---|
| `quick_capture_items.content` | `body` | 捕获正文 |
| `kind` | `kind` | 类型 |
| `status` | `status` | 仅 `inbox` 进入同步集合；`handled/converted` 在手机表现为删除（tombstone） |
| `created_at/updated_at` | 时间字段 | — |
| 附件 | 无 | 不同步图片字节/元数据 |
| 草稿 | 无 | 不同步 |

- 手机端新建捕获回到桌面后进入 `inbox`；桌面转任务/处理后，手机端不再显示该条。
- 这是**单向可见性**语义，不是手机端删除；文档不得写成「跨端删除同步」。
- 移动端没有笔记关系字段的完整映射（task/workspace/source 不随 patch 写入），见笔记文档。

## 8. Agent

- 当前 MCP **没有**捕获工具：Agent 不能列/读/建/转捕获。
- 笔记 MCP 工具见 [NOTE_RELATIONSHIPS](../notes/NOTE_RELATIONSHIPS.md)；捕获转笔记后，
  Agent 可经笔记工具读取（受权限约束）。
- 不新增捕获 MCP 工具；如未来开放，必须单独定义权限、正文脱敏、附件访问与审计，不能在
  本任务顺手加。

## 9. 项目/工作空间

- 捕获没有 `project_id`；全局入口不绑定项目。
- 笔记 `workspace_id` 是 `workspace_snapshots`（现场快照），不是项目 ID；项目中枢若需
  展示笔记，应使用既有引用/关联机制，不往 `notes` 加项目列。
- 任务本身属于项目/工作空间时，捕获建出的任务由任务系统决定归属；捕获不复制项目字段。

## 10. 备份与恢复

- `quick_capture_items` 依赖 tasks；`attachments` 依赖 items；恢复顺序由备份规则声明。
- 附件文件不入 bundle；恢复后元数据在、文件可能缺失，UI 显示占位，不报「数据损坏」。
- ADR 0024 仍为 Proposed；本任务不升级 `MANIFEST_VERSION`、不改恢复流程、不实施附件打包。
- 笔记备份规则见 [NOTES DATA_MODEL](../notes/DATA_MODEL.md)。

## 11. 集成不变量

1. 原始捕获默认保留；转换是复制/派生，不是移动。
2. 附件不随任务/笔记转换迁移；暂存副本是独立文件。
3. 捕获不自动读剪贴板、不自动写文件库。
4. 捕获不新增项目字段；笔记不把 workspace 当 project。
5. 移动端只同步 `inbox` 捕获；状态变化表现为 tombstone。
6. Agent 暂无捕获权限；不得用笔记工具越权读捕获。
