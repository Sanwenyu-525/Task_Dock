# 暂存分区拖入落点与折叠交互修复验收报告（2026-12-05）

> 验收结论：**PASS（定向自动化）**；**NOT_ASSESSED（真实 Tauri 运行态）**
> 任务书：`docs/acceptance/shelf-group-drop-2026-12-05/MASTER.md`
> 规范：`docs/shelf/DROP_TARGET_INTERACTION.md`
> 分支/基线：`main`（`b7b7fd0` 之后的当前工作树）
> 执行环境：Windows 本地工作树；无头测试

## 1. 本轮目标与结论

修复文件暂存架三类缺口：

- **P0 外部拖入落点**：原来所有拖入都落暂存架根，UI 提示与真实落点不一致；现改为
  垃圾桶 → 文件夹卡片 → 投递目标 → 可见分区 → 当前筛选/默认暂存的唯一解析，三路载荷
  （本地路径、虚拟内容、网页图片/文件链接）都携带目标分区。
- **P1 分区折叠与计数**：标题主区域整体可折叠、动作区不嵌套、`aria-expanded/controls`
  完整、折叠不加载内容；计数统一用 `file_count`，`folder_count` 单独说明。
- **P2 内部 Alt 归组**：hook 不再静默过滤文件夹，完整选择集交给 Store 判定并反馈。

结论：P0/P1/P2 代码与定向自动化完成；`npm test` 全量仍有本轮未改模块的历史/并行
改动失败，真实 Tauri 运行态因 Rust 工作树无法编译而 **ENVIRONMENT BLOCKED**。

## 2. 变更清单

### 2.1 业务代码

| 文件 | 变更 |
|---|---|
| `src/components/shelf/ShelfWorkspace.tsx` | 新增 `ShelfExternalDropTarget` 与唯一落点解析；operationId→落点快照（最多 8、卸载清空）；提交前复核；删除整页遮罩，改轻量状态条；分区高亮分离；分区标题整体按钮化、折叠隐藏动作、未分组可折叠；计数改 `file_count`/`folder_count` |
| `src/components/shelf/shelf-ui.css` | 折叠按钮、动作区、外部落点描边/标题底色、轻量提示条；全部使用语义 token |
| `src/components/collection/CollectionRail.tsx` | 左栏分组计数 `item_count` → `file_count`，`folder_count` 作为辅助说明 |
| `src/components/collection/collection-page.css` | 计数/辅助说明布局，窄栏省略 |
| `src/components/shelf/shelfDependencyTypes.ts` | `downloadImageToDirectory(directory, url, groupId?)`，注明目录分支不传 groupId |
| `src/components/shelf/shelfDependencies.production.tsx` | 仅在无目录落点（暂存架根）时把 groupId 传给 bridge |
| `src/lib/bridge.ts` | `shelfDownloadImageToFolder(folderPath, url, groupId?)`；空 groupId 不发送字段，旧调用兼容 |
| `src-tauri/src/commands/shelf.rs` | `shelf_download_image_to_folder` 新增可选 `group_id`，仅根入库分支使用；目录分支语义不变 |
| `src-tauri/src/shelf/url_image.rs` | 新增 `"none"` 显式未分组与 `shelf-default` 分区落库测试 |
| `src/hooks/useShelfInternalDrag.ts` | 删除文件夹静默过滤；完整 ids 交给 `onGroupDrop`；更新契约注释 |
| `src/store/useShelfStore.ts` | 更新 `moveToGroup` 文件夹 rejected 的职责注释（行为未改） |

### 2.2 测试

| 文件 | 新增/调整 |
|---|---|
| `src/components/shelf/ShelfWorkspace.drop.test.tsx` | 默认落点改 `shelf-default`；新增分区命中/空白回退/单分区筛选/`none`/删除分区拒绝/accepted 快照抗迟到/网页图片带 groupId 共 7 例 |
| `src/components/shelf/ShelfWorkspace.interaction.test.tsx` | 新增折叠 aria/动作不嵌套/折叠隐藏动作/折叠不加载/分页深度保持/未分组折叠 5 例；用例间清 localStorage 折叠偏好 |
| `src/components/shelf/ShelfWorkspace.test.tsx` | 网页图片根入库期望补 `shelf-default` |
| `src/hooks/useShelfInternalDrag.test.tsx` | 新增完整选择集/垃圾桶优先/松手重命中 3 例 |
| `src/components/collection/CollectionRail.test.tsx` | 新增 2 例分区计数；该文件随后被并行任务追加 3 例空间口径用例，合计 5 例（本轮不认领空间口径行为） |

### 2.3 文档

- 新增 `docs/shelf/DROP_TARGET_INTERACTION.md`（规范，状态改为已实施）。
- 新增本报告与任务书 `docs/acceptance/shelf-group-drop-2026-12-05/MASTER.md`。
- `docs/shelf/README.md`：顶部状态、§6 拖入/拖到文件夹/新增「拖入分区」。
- `docs/shelf/GROUPS_AND_DRAG.md`：纠正失真的「当前真实实现」；更新内部手势、混选、
  `GroupAssignReport.rejected`；状态/证据更新为 2026-12-05。
- `docs/README.md`：V2 索引加入本规范与本报告。

## 3. 测试与检查结果

| 命令 | 结果 | 说明 |
|---|---|---|
| `npx vitest run src/components/shelf src/components/collection src/hooks/useShelfInternalDrag.test.tsx` | **PASS**（exit 0）：20 文件 / 228 用例全过 | 本轮直接相关范围 |
| `npm test` | **FAIL**（exit 1）：34 文件 / 87 用例失败；617 文件 / 8561 用例通过 | 失败示例：`folderPicker.test.ts`、`FileTextPreview.test.tsx`、`development.test.tsx`（GitRiskPanel）、`CharactersPanel.test.tsx`、`RevisionPanel.cli.test.tsx`；均在本轮未改模块，属工作树并行改动/历史失败 |
| `npm run typecheck` | **FAIL**（exit 2）：2 处错误 | 均在 `GitRiskPanel.tsx`（状态比较无重叠、`ShieldCheck` 未导入），属其他任务未完成改动；本轮文件无 TS 错误 |
| `npm run build` | **BLOCKED**（exit 2） | `tsc --noEmit` 被上述 2 处 `GitRiskPanel` 错误阻断，`vite build` 未执行 |
| `npm run size:guard` | **report 模式**（exit 0）：`ShelfWorkspace.tsx` 4270 行（基线 3306，+964，含本轮前已有增长） | 超限文件不得净增长；报告模式不阻断。本轮未拆分巨型文件（超出本任务最小改动边界），列为后续专项 |
| `npm run docs:check` | **ERRORS**（exit 0，report mode，22 条） | 本轮新增链接已可解析且无 shelf 相关错误；剩余为 `db/migrations.rs` 解析、`component-library/13` 历史证据、`files-workspace` 证据目录等既有错误 |
| `git diff --check` | **FAIL**（exit 2） | 3 条「new blank line at EOF」均在 `docs/files-workspace`、`docs/novel-workspace` 的他人改动；本轮文件无空白错误 |
| `cargo test --lib shelf::url_image::tests` | **ENVIRONMENT BLOCKED** | 工作树前期因 `part_04.rs` 引用不存在模块无法编译；其他任务修复后可进入测试阶段，但测试二进制启动即退出 `-1073741511`（0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND），未产生用例结果；后续 `--no-run` 复验受并行 cargo 构建锁影响未完成。Rust 侧仅有编译通过迹象，**不得记测试通过** |

> 工作树提醒：`src/components/collection/CollectionRail.tsx` 与 `src/lib/bridge.ts` 在本轮开始前已有
> 其他任务的未提交改动；本轮只叠加计数行与 groupId 参数，未还原、覆盖或提交他人改动。
> 定向测试在现有工作树状态下执行。

### 3.1 真实运行态

- 未启动真实 Tauri 实例：Rust 当前工作树无法编译，且真实 OS 拖入需要人工从资源管理器
  拖拽，自动化无法替代。
- 因此以下未验证（不得记为通过）：
  - Windows OLE 真实拖入分区（含 13/24 寸、多 DPI、多显示器）；
  - 拖拽中途删分区/切筛选的实时视觉清除；
  - 网页图片从真实浏览器拖入后落库分区；
  - 折叠分区在真实滚动容器中的高度/焦点行为。
- 无头 jsdom 只验证逻辑与 DOM 状态，不代表原生窗口几何与命中。

## 4. 已知风险与后续

1. **快照生命周期**：按 operationId 保存最近 8 条，载荷正常到达即删除；若上游连续
   丢弃载荷，最多残留 8 条，下次 accepted 会淘汰最旧。运行态需验证「接受后无载荷」
   的清理时序。
2. **分区高亮时机**：Windows 只在鼠标移动时补 `over`，进入瞬间已主动解析一次；
   真实快速拖动仍需确认没有闪烁或错区。
3. **折叠按钮命中**：标题整体成为按钮后，拖入标题区域即命中分区；需要在真机确认
   不误触折叠（拖拽手势与点击分离）。
4. **计数口径迁移**：左栏已改 `file_count`；若其他页面仍读 `item_count`，会出现
   「文件数」与「全部条目」不一致，需在后续全仓检索中收敛。
5. **视觉验收**：本轮未做 13/24 寸与 320/400px 的浏览器实测，只保留 CSS 约束
   （绝对定位提示、不加流内节点、不使用 `filter`/`opacity` 改变几何）。

## 5. 提交状态

- 2026-12-05 按用户指令提交本轮精确文件；只暂存本报告列出的本轮改动，
  不纳入并行任务的 `bridge.ts` 其他改动、`CollectionRail` 空间口径、
  `ShelfItemCard*` 等改动。
- 提交前全量检查仍受其他任务阻断（见 §3）；提交哈希见当轮交付说明。
