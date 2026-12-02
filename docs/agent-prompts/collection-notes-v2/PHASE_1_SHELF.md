# Phase 1 Agent：自定义可视化分区与跨分区归组

> 执行授权：仅在用户明确批准实施后执行。
> 当前状态：Proposed / Not Run。

负责实现：
- `docs/shelf/GROUPS_AND_DRAG.md`
- `docs/collection/UI_UX_SPEC.md` 中 Shelf 部分
- `docs/collection/TESTING_ACCEPTANCE.md` 中 SG 场景

## 1. 开工调查

重新核对：
- `ShelfWorkspace.tsx`
- `CollectionRail.tsx`
- `ShelfFilters.tsx`
- `ShelfToolbar.tsx`
- `ShelfItemCard.tsx`
- `useShelfStore.ts`
- `useShelfInternalDrag.ts`
- `useShelfDragOut.ts`
- `src-tauri/src/shelf/mod.rs`
- `src-tauri/src/commands/shelf.rs`
- `src-tauri/src/db/migrations.rs`
- `src/lib/bridge.ts`
- 对应测试和当前 Git diff

确认 group CRUD 是否仍未接 UI、`moveToGroup` 是否仍逐条更新、folder group_id 是否有历史数据。

## 2. 实施要求

1. 复用 `shelf_groups` 和 `shelf_items.group_id`。
2. 实现创建/重命名/删除/排序 UI。
3. 分区主区展示所有分区标题，空分区仍可见。
4. 固定文件夹继续作为真实目录区域。
5. 分区只改变 group_id，不改变磁盘路径和文件内容。
6. 分区图标/颜色使用白名单 key 和语义 Token。
7. 分区计数区分普通文件和 folder，不能用当前已加载条数冒充全量。
8. 实现原子批量归组命令；不能在前端 for-loop 逐条调用 shelfUpdate。
9. 扩展现有 Alt 内部拖拽命中目标，不得破坏垃圾桶和 OLE。
10. 键盘菜单必须提供与拖拽等价的“移动到分区”能力。
11. 每个展开分区按需加载，不能全量加载所有分区条目。

## 3. 禁止项

- 不创建真实文件夹作为分区。
- 不新建第二套 group Store。
- 不使用 HTML5 draggable 覆盖 OLE。
- 不清空历史 folder group_id。
- 不静默移动/复制真实文件。
- 不修改 Capture 或 Notes 业务。

## 4. 测试

覆盖 SG-01..SG-17：CRUD、名称唯一、内置保护、排序、原子批量归组和回滚、Alt+拖动分区、Alt+垃圾桶、普通 OLE、多选混合 folder/file、分区分页、深浅主题、列表/网格和窄容器。

## 5. 交付

提交文件变更、测试命令和结果、未验证项、截图、Git 状态。完成后停止，不擅自开始分区级投递。
