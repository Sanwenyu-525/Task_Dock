# 文件暂存：自定义分区与跨分区拖拽

> 文档状态：Proposed
> 文档类型：Feature / Architecture / Contract
> 责任模块：Shelf
> 维护角色：Shelf Maintainer
> 最后更新：2026-12-02
> 最后源码核对：2026-12-02
> 核对基准：`b7b7fd0` + 当前未提交工作树
> 适用范围：Desktop
> 实现状态：partial（P1–P6 代码已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（定向自动化与静态检查；运行态未执行）
> 验收结论：NOT_ASSESSED（待 P7 真实运行态验收）
> 事实依据：`ShelfWorkspace.tsx`、`CollectionRail.tsx`、`ShelfFilters.tsx`、`useShelfStore.ts`、`src-tauri/src/shelf/mod.rs`、`migrations.rs`、`useShelfInternalDrag.ts`
> 替代关系：无

## 1. 需求目标

用户需要在不进入真实文件夹的情况下，把不同文件放进不同用途的区域，并且在同一页面看到这些区域。

目标不是创建真实磁盘目录，而是把现有 `shelf_groups` 从“筛选维度”升级成“可视化暂存分区”。

## 2. 当前真实实现

- `shelf_groups` 已存在，字段：`id / name / builtin / sort_order / created_at`。
- `shelf_items.group_id` 指向分组，允许 NULL。
- 三个内置分组：默认暂存、工作资料、图片截图。
- `shelf_group_create`、`shelf_group_rename`、`shelf_group_delete` 后端命令已存在。
- `useShelfStore` 已有 `createGroup`、`renameGroup`、`removeGroup`。
- 当前检索没有发现这些 CRUD Store 方法被实际管理 UI 调用。
- `CollectionRail` 显示分组并设置 `filter.group_id`。
- `ShelfFilters` 将分组作为筛选 chip。
- `ShelfWorkspace` 主区域仍是“固定文件夹”与“文件”两块。
- `list_groups` 的 `item_count` 当前统计分组下全部 shelf_items。
- `moveToGroup` 当前逐条调用 `shelfUpdate`，不具备整批原子性。

## 3. 目标交互模型

### 3.1 主区域组织

默认组织方式为“按分区”：

```text
固定文件夹（物理目录快捷入口）
  ├── 项目源码
  └── 参考资料目录

暂存分区
  ├── 默认暂存
  │    ├── 文件 A
  │    └── 图片 B
  ├── 工作资料
  │    └── 文档 C
  ├── 图片截图
  │    └── 图片 D
  ├── 自定义分区：待处理
  │    └── 文件 E
  └── 未分组（仅当存在条目时显示）
```

分区是主区内的视觉容器；分区内直接显示文件卡片，不进入文件夹。

### 3.2 文件夹与分区边界

- 真实文件夹继续位于独立的“固定文件夹”区域。
- 自定义分区是逻辑集合，不对应磁盘路径。
- 文件夹卡片仍可作为物理投递落点。
- 文件卡片移动到分区只修改 `group_id`，不调用文件系统移动/复制。
- 当前历史数据中可能存在 `kind=folder` 且 `group_id` 非默认的条目；迁移前必须审计。不得为了 UI 简化直接清空这些关联。
- 新 UI 中 folder 仍只显示在固定文件夹区，不进入普通文件分区 section；folder 卡片不提供“移动到分区”操作，分区 drop target 拒绝 folder。若历史 folder 已有非默认 group_id，保留原值并在 folder 卡片/分区统计中可辨识，不做静默迁移。
- 分区统计应区分普通文件项与文件夹项，避免主区只显示非 folder 条目却把 folder 数也算进可见文件数量。

建议 `ShelfGroup` DTO 增加：
- `file_count`：`kind != 'folder'` 的条目总数；
- `folder_count`：`kind = 'folder'` 的条目总数；
- 保留现有 `item_count`，兼容旧调用。

### 3.3 空分区

- 空分区必须显示标题和可投放区域。
- 空分区展示“拖入文件 / 添加文件”提示。
- 空分区不能因 `item_count=0` 被隐藏。
- 分区折叠状态只影响 UI，不删除数据。
- 折叠偏好按 group ID 存本地 UI 偏好，不写入业务数据库。

### 3.4 创建和管理

分区标题区提供：
- 新建分区；
- 重命名；
- 选择图标；
- 选择语义颜色；
- 上移/下移或拖动排序；
- 投递整个分区；
- 删除自定义分区。

规则：
- 名称 1–40 字符，trim 后非空。
- 名称唯一，建议不区分大小写。
- 内置分区不可删除；是否允许重命名沿用现有后端能力，UI 必须明确内置标识。
- 删除分区时条目归回 `shelf-default`，不删除条目和文件。
- 默认分区固定在首位；其他分区按 `sort_order` 排序。
- 未分组是 `group_id IS NULL` 的虚拟区域，不创建一条伪造分组记录。

## 4. 数据模型建议

### 4.1 扩展现有表，不新建分区实体

建议对 `shelf_groups` 追加：
- `icon_key TEXT NOT NULL DEFAULT 'folder'`
- `color_token TEXT NOT NULL DEFAULT 'neutral'`

颜色存语义 Token 名称，不存任意 RGB/HEX；图标使用前端白名单 key，不存 SVG 字符串。

建议新增唯一索引，保护分区名称唯一性。迁移前先检测既有重复名称并制定修复策略，不允许迁移时静默删除分区。

不建议首期新增：
- 分区层级；
- 分区成员单独关系表；
- 智能分区实体；
- 分区内二级文件夹树；
- 自动规则与分区的第二套映射表。

### 4.2 分区排序

新增 `shelf_group_reorder(ids)`：
- 输入必须是完整且无重复的分区 ID 列表；
- 后端核对 ID 集合与数据库现有分区集合一致；
- 在单一事务内重写 `sort_order`；
- 默认分区位置固定；
- 不接受前端任意传入 sort_order 数值以避免冲突；
- 并发重排失败时返回 Conflict，前端刷新分区元数据。

### 4.3 批量归组

新增 `shelf_group_assign_many(ids, group_id)`：
- `group_id` 支持真实分区 ID 或 `"none"`；
- 最大条目数建议 200，与现有文件操作批次上限一致；
- ID 去重；
- 事务内验证目标分区和全部条目；
- 任意 ID 不存在或目标分区不存在时整批回滚；
- 更新所有条目的 `group_id` 和 `updated_at`；
- 返回 `moved_count`、`unchanged_count`；
- 不触碰 `original_path`、`managed_path`、`storage_mode`、文件字节和缩略图；
- 成功后清空选择并刷新相关分区计数和当前可见分页。

这是逻辑归组，不得调用 `shelf_move_items`。

## 5. 跨分区拖拽

### 5.1 手势所有权

当前手势契约：
- 普通拖动：系统 OLE 拖出到其他应用。
- Alt+拖动：应用内手势，目前用于垃圾桶。
- `useShelfDragOut` 已明确忽略 Alt，避免同时进入 OLE。
- 不使用 HTML5 `draggable`。

目标：
- 继续使用 Alt+拖动作为应用内手势；
- 将命中目标扩展为“垃圾桶”或“分区”；
- 垃圾桶优先级高于分区，防止垃圾桶覆盖区域同时命中分区；
- 松手时重新计算目标，不依赖最后一次 pointermove；
- 未命中目标时取消，不修改数据；
- 失焦、pointercancel、窗口隐藏、卸载时清理会话；
- 拖拽完成后吞掉短时 click，避免误开详情。

建议扩展 `useShelfInternalDrag` 的目标解析能力，而不是再造一套与现有手势冲突的 HTML5 DnD。

### 5.2 拖拽反馈

- 拖动中显示拖动数量。
- 当前有效分区高亮。
- 不支持的条目显示不可投放状态和原因。
- 松手后显示成功/跳过/失败数量。
- 不允许只靠颜色表达状态；需要图标/文字/ARIA。
- 不得在拖动过程中写数据库；仅松手时提交一次批量归组。

### 5.3 混合选择

如果选择集中包含 folder 和普通文件：
- 普通文件可归组；
- folder 不作为分区拖拽成员；
- UI 必须在松手前显示“X 个文件夹不会移动到暂存分区”；
- 不得静默把 folder 当普通文件。
- 首期建议混合选择整批拒绝并提示重新选择，避免用户误以为全部移动。

## 6. 分页与性能

- 主区显示所有分区标题，但只加载展开分区的首屏内容。
- 每个分区分页状态独立：`items / cursor或offset / hasMore / loading / error`。
- 分区计数来自后端总数，不从已加载 items 推算。
- 折叠分区不发起后续分页请求。
- 分区切换、搜索和类型筛选必须明确重置相应分页。
- 不允许对每个分区先全量 `shelf_list` 后在前端 `groupBy`。
- 可复用现有 `shelf_list` 的 group_id 过滤能力，前端 Store 按 group ID 缓存页面；如现有 IPC 不支持所需过滤参数，先扩展契约。
- 大量分区时使用虚拟列表或按需展开，不能把所有条目全部挂载。

## 7. UI 与无障碍

- 分区头部至少包含图标、名称、普通文件数、文件夹数（若非零）、折叠按钮和更多菜单。
- 分区内容沿用现有 ShelfItemCard，不创建第二套文件卡片。
- 列表/网格切换是呈现方式；分区是组织方式，两者正交。
- 保留当前搜索、类型筛选、收藏、选择、灯箱和 OLE 拖出行为。
- 键盘必须有“移动到分区”菜单，不要求用户只能拖拽。
- `aria-expanded`、`aria-controls`、drop target label、焦点恢复必须完整。

## 8. 接口草案

| 命令 | 入参 | 返回 | 事务 |
|---|---|---|---|
| `shelf_group_reorder` | `ids: string[]` | groups/meta | 是 |
| `shelf_group_assign_many` | `ids: string[]`, `groupId: string` | `GroupAssignReport` | 是 |
| 现有 `shelf_groups` | 无 | 扩展后的 `ShelfGroup[]` | 读 |
| 现有 create/rename/delete | 沿用 | 沿用 | 后端保证约束 |

新增 DTO：
```ts
type GroupAssignReport = {
  requested: number;
  moved: number;
  unchanged: number;
};
```

## 9. 测试要求

- 空分区显示；
- 新建/重命名/删除/内置保护；
- 名称重复与并发创建；
- 分区排序完整性和重复 ID；
- 批量归组事务回滚；
- 目标分区删除与批量归组并发；
- Alt+拖动到分区；
- Alt+拖动到垃圾桶不回归；
- 普通拖动仍能 OLE 拖出；
- 未命中目标取消；
- pointercancel/blur/visibilitychange/unmount 清理；
- 多选混合 folder/file；
- 列表/网格、深浅主题、窄容器；
- 多分区独立分页和总数正确性。

## 10. 禁止项

- 不为分区创建真实目录。
- 不复制/移动文件内容来实现归组。
- 不用前端循环逐条 IPC 代替批量事务。
- 不把 group_id 筛选当作可视化分区完成。
- 不移除现有 OLE 拖出。
- 不改变垃圾桶 Alt+拖动语义。
- 不静默清理历史 folder group_id。
