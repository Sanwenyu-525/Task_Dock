# 收集与暂存 V2：产品边界与总体架构

> 文档状态：Proposed
> 文档类型：Architecture / Product Scope
> 责任模块：Collection / Shelf / Notes
> 维护角色：Collection Domain Maintainer（主）+ Shelf / Notes Maintainers
> 最后更新：2026-12-02
> 最后源码核对：2026-12-02
> 核对基准：`b7b7fd0` + 当前未提交工作树
> 适用范围：Desktop / Shared
> 实现状态：partial（P1–P6 代码已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（定向自动化与静态检查；运行态未执行）
> 验收结论：NOT_ASSESSED（待 P7 真实运行态验收）
> 替代关系：无

## 1. 产品定位

「收集与暂存」是 Task Dock 的个人信息入口与中间处理层，不是另一个文件管理器、任务管理器或知识库。

| 子页 | 核心职责 | 用户问题 | 生命周期 |
|---|---|---|---|
| 快速收集 | 接收、判断、处理 | 先把内容记下来，之后再决定去向 | 短期处理队列 |
| 文件暂存 | 组织、整理、调度、投递 | 这些资料近期要用，如何快速分类和送到目标位置 | 临时资料区 |
| 笔记 | 加工、记录、沉淀 | 哪些信息值得长期保留和持续编辑 | 长期个人记录 |

三个子页不合并 Store，不合并主表，不创建万能内容实体。

## 2. 页面入口

当前入口 `src/components/collection/CollectionPanel.tsx` 实际包含：

```text
CollectionPanel
├── inbox → CaptureInboxPanel
├── shelf  → ShelfPanel → ShelfWorkspace
└── notes  → NotesPanel → NoteEditor
```

页面外壳负责子页切换、共用标题和布局；不负责维护三套业务数据，也不应把跨模块动作塞入一个万能 Store。

## 3. 领域边界

### 3.1 Capture

当前数据：`quick_capture_items`、`quick_capture_draft`、`quick_capture_attachments`。

状态仅有 `inbox / handled / converted`。状态表示处理状态，不代表是否投递到某目标。

禁止：
- 新增 `delivered_to_note` / `delivered_to_shelf` 作为互斥状态；
- 转笔记或转暂存时自动删除捕获；
- 批量动作中静默迁移附件。

### 3.2 Shelf

当前数据包括 `shelf_items`、`shelf_groups`、`shelf_tags`、`shelf_drop_targets`、`shelf_trash` 和既有关系表。

职责：
- 保存用户主动收集的临时资料；
- 以 `group_id` 表达逻辑分区；
- 以真实目录投递目标表达物理输出位置；
- 复用既有文件操作、回收站、重复检测、OCR、标签和关系能力。

分区不是磁盘目录，不创建真实目录，不改变源文件路径。

### 3.3 Notes

当前 `notes` 表保存标题、Markdown 正文、置顶/收藏、任务/工作现场弱关联、单个 `source_capture_id` 和正文 `revision`。
v121 起增加 `category_id`（单选分类）、`note_tags`（多标签）、`note_capture_sources`（多来源）与
`note_shelf_links`（暂存弱引用）。

职责：
- 记录长期内容；
- 支持编辑、预览、自动保存和并发冲突保护；
- 通过显式关系关联捕获来源和暂存资料；
- 分类与标签是桌面端本地元数据，首期不下发移动端协议。

### 3.4 两种「投递」不是一回事（必须分开描述）

| 动作 | 来源 | 目标 | 判定依据 | 是否移动真实文件 |
|---|---|---|---|---|
| Capture → Shelf | `quick_capture_items` 条目 | `shelf_groups` 分区 | `capture_shelf_deliveries` 幂等映射 | 否（生成 `shelf_items` 文本条目） |
| Shelf Group → DropTarget | `shelf_groups` 分区的条目集合 | `shelf_drop_targets` 真实目录 | `shelf_group_delivery_preview` / `shelf_group_deliver` | copy 复制；move 移动原文件 |

前者是「收集箱内容进入暂存分区」，后者是「暂存分区整体投递到磁盘目录」。两者共用
Shelf 分区概念，但 API、事务、失败语义、幂等键完全不同，文档与 UI 不得混用「投递」一词指代另一条链路。

## 4. 目标内容流

```text
外部输入
  ├── 快捷捕获 / 剪贴板 / 手动输入
  │       ↓
  │   Capture Inbox
  │       ├── 标记已处理
  │       ├── 转任务（已有）
  │       ├── 新建笔记（已有）
  │       ├── 追加到已有笔记（目标）
  │       └── 发送到指定暂存分区（已有单条基础，目标增强幂等/批量）
  │
  ├── 文件 / 图片 / 链接 / 文本
  │       ↓
  │   Shelf
  │       ├── 自定义逻辑分区
  │       ├── 标签 / 收藏 / 备注
  │       ├── 批量归组
  │       ├── 分区级投递到真实目录
  │       └── 被笔记引用
  │
  └── 个人记录 / 总结
          ↓
       Notes
          ├── 分类 / 标签
          ├── 追加捕获来源
          ├── 引用暂存条目
          └── 后续显式发布到知识库（不在本轮）
```

## 5. 核心不变量

1. Capture、Shelf、Notes 各自拥有数据和生命周期。
2. 跨模块关系使用稳定 ID，不使用显示名称、磁盘路径或文件名作为主键。
3. 跨模块动作只有在目标模块写入成功后才能反馈成功。
4. 原始捕获默认保留；转任务、转笔记、转暂存不自动删除捕获。
5. 暂存分区变化只更新逻辑归属，不移动真实文件。
6. 分区投递只在用户明确选择目标和操作模式后执行。
7. 笔记正文自动保存与分类/标签/引用关系写入分离。
8. 笔记追加必须通过 revision 检查，不能覆盖用户未保存的编辑。
9. 关联失效必须可见，不把不存在的文件显示为正常附件。
10. 不因本次功能自动把全局数据绑定到当前项目。

## 6. 作用域

当前收集、暂存、笔记是全局个人信息空间。切换项目不应自动切换这三个子页的数据全集。

- Shelf 继续使用现有项目关联机制；一条资料可关联多个项目。
- Notes 当前 `workspace_id` 指向工作现场快照，不是 project_id。
- Notes 不新增 `project_id`，除非项目实体与笔记项目关系经过独立架构评审。
- Capture 当前无 `project_id`；全局入口继续保持全局。
- “当前项目”只作为筛选/关联上下文，不作为数据归属的隐式来源。

## 7. 当前事实与目标缺口

| 项目 | 当前事实（2026-12-03 源码核对） | 目标 |
|---|---|---|
| 子页 | 三个子页已存在 | 保持独立 |
| 分组 | `shelf_groups` + 命令 + Store + 可视化管理 UI 已存在 | 名称唯一性改为单事务、默认分区锁定首位 |
| 分组 CRUD UI | `ShelfGroupManager` 已提供新建/重命名/外观/删除/排序 | 增加「投递到…」入口 |
| 分组移动 | `shelf_group_assign_many` 单事务批量归组 | 拒绝文件夹并逐项回报原因 |
| 分区投递 | 只有目录目标与 copy/move 引擎；**分区级 preview/deliver 未实现** | P2 本轮实现 |
| 收集箱选择 | 已支持当前已加载条目多选 | 语义统一到专注/批量互斥 |
| 专注处理 | 已存在专注页，但会话上界用可复用 `rowid` | v123 `ingest_seq` 冻结会话 |
| 笔记追加 | `notes_append_captures` 已存在 | CAS 契约、多来源、预览与幂等 |
| 笔记分类/标签 | `note_categories`、`note_tags`、`category_id` 已落地 | UI 完整筛选与自动补全 |
| 笔记引用暂存 | `note_shelf_links` 已落地 | 分页多选、失效态与安全显示名 |

## 8. 明确不做

- 不把 Shelf 改造成第二个文件资源管理器。
- 不把 Capture 变成文件夹管理器。
- 不把 Notes 变成完整知识库或多人协作文档系统。
- 不引入统一万能内容表。
- 不引入无限层级分区/笔记目录。
- 不自动移动、删除或下载文件。
- 不自动把私人笔记开放给 Agent。
- 不在本轮扩展移动端笔记元数据协议。
- 不做自由画布式文件摆放。

## 9. 评审必须确认

1. 分区图标/颜色是否为 P1 必需能力，还是先使用默认图标和语义 Token？
2. 文件夹是否继续独立显示在固定文件夹区？本方案建议继续。
3. 分区级投递是否首期仅支持文件/图片/文件夹，链接/文本后续导出为 `.url` / `.txt`？
4. 专注模式是否仅处理 `inbox` 状态？本方案建议是。
5. 笔记分类/标签首期是否接受桌面端独有？本方案建议先不改移动端协议。
6. 是否接受“批量删除暂缓，待收集箱回收站完成后再开放”？

## 10. 关联文档

- [分区与拖拽](../shelf/GROUPS_AND_DRAG.md)
- [分区级投递](../shelf/GROUP_DELIVERY.md)
- [专注处理](FOCUS_MODE.md)
- [批量处理](BATCH_OPERATIONS.md)
- [捕获追加到笔记](CAPTURE_TO_NOTE_APPEND.md)
- [笔记分类与标签](../notes/CATEGORIES_AND_TAGS.md)
- [笔记引用暂存](../notes/SHELF_REFERENCES.md)
- [迁移与兼容](DATA_MIGRATION_AND_COMPATIBILITY.md)
- [UI 规范](UI_UX_SPEC.md)
- [实施计划](IMPLEMENTATION_PLAN.md)
- [验收计划](TESTING_ACCEPTANCE.md)

