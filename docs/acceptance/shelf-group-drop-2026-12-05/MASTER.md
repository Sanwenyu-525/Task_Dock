# Task Dock 文件暂存分区交互完善｜专家开发执行任务书

你现在负责 Task Dock 的 File Shelf 专项开发。你不是只修改 CSS 的页面美化 Agent，而是负责 React 交互、Tauri 拖放桥接、Rust 命令参数、数据归属一致性和独立测试的高级工程师。

## 0. 任务授权与硬边界

用户已授权开始本轮开发。目标是修复文件暂存分区折叠展示、外部文件拖入指定分区、内部 Alt 归组反馈和计数口径。

**先读并遵循：**

1. `docs/shelf/DROP_TARGET_INTERACTION.md`（本任务规范）
2. `docs/shelf/GROUPS_AND_DRAG.md`
3. `docs/shelf/GROUP_DELIVERY.md`
4. `docs/shelf/README.md`
5. `docs/collection/README.md`（只核对索引和跨模块边界）

### 绝对禁止

- 不执行 `git reset`、`git checkout`、`git restore`、`git clean`、`git stash`。
- 不覆盖、删除、格式化或回退其他 Agent 的未提交修改。
- 不批量格式化全仓，不顺手重构共享 `bridge.ts` 或全局 CSS。
- 不新增分区数据库表、迁移或第二套拖放订阅器。
- 不通过“只改颜色”掩盖目标路由缺失。
- 不声称测试通过，除非本轮实际执行并记录命令和退出码。
- 若目标文件已有未提交改动，先读完整 diff，基于当前工作树做最小增量修改；不得假设这些改动属于本任务或可以覆盖。

当前基线曾观察到 `main` 分支存在大量未提交及未跟踪内容。开工时必须重新运行 `git status --short`，并逐个检查本任务目标文件的 diff。不要清理这些内容。

## 1. 交付目标

### P0：外部拖入必须命中具体分区

目前 `ShelfWorkspace.tsx` 的外部拖入流程：

- `onEnter` / `onOver` 设置 `dragOver`；
- `.shelf-dropzone` 通过 `inset: 0` 覆盖整个工作区；
- 本地路径 `onDrop` 最终调用 `stageDropped(paths)`，没有传 groupId；
- 原生桥 payload 经 `routeDropPayload`，本地文件走 `stageDropped`，其他载荷走 `stageOperation`，同样没有目标 groupId；
- 网页图片根落点调用 `downloadImageToDirectory("", url)`，Rust 命令当前把 `None` 传给 `add_url_image`。

必须让鼠标所在的分区成为明确投递目标，并使所有可支持载荷真正写入该分区。

### P1：分区折叠 / 展开更自然

- 整个分区主标题区域（箭头、图标、名称、计数）可点击展开/折叠。
- 保留独立操作区，不允许嵌套 button。
- 折叠状态隐藏“查看全部”“加载更多”等展开态动作。
- 折叠分区仍可接收外部拖入和 Alt 内部拖动。
- 空分区有明确、紧凑的容纳提示。
- `aria-expanded`、`aria-controls`、键盘焦点完整。

### P2：内部 Alt 归组反馈与数量口径

- `useShelfInternalDrag.ts` 当前在调用 `onGroupDrop` 前过滤 folder，导致 `moveToGroup` 无法返回 rejected 结果。
- 修改为把完整选择集交给 `onGroupDrop` / `moveToGroup`，由已有 Store 产生 rejected 报告。
- folder 仍可拖到垃圾桶；仅逻辑归组不允许 folder。
- `CollectionRail` 与主看板统一使用 `file_count`；`folder_count` 非零时单独说明。不要继续一侧显示 `item_count`、另一侧显示 `file_count`。

## 2. 开工调查

必须重新检查：

```bash
git status --short
git diff -- src/components/shelf/ShelfWorkspace.tsx src/components/shelf/shelf-ui.css src/hooks/useShelfInternalDrag.ts src/hooks/useShelfInternalDrag.test.tsx src/components/shelf/ShelfWorkspace.drop.test.tsx src/components/shelf/ShelfWorkspace.interaction.test.tsx src/components/collection/CollectionRail.tsx src/components/shelf/shelfDependencyTypes.ts src/components/shelf/shelfDependencies.production.tsx src/lib/bridge.ts src-tauri/src/commands/shelf.rs
```

然后从入口追踪以下链路，不能只读组件：

```text
Tauri Webview onDragDropEvent
  → src/lib/fileDrop.ts
  → registerFileDropConsumer
  → ShelfWorkspace onEnter/onOver/onDrop/onAccepted/onPayload
  → routeDropPayload
  → addPaths / commitDragPayload / downloadImageToDirectory
  → bridge.ts
  → commands/shelf.rs / commands/dragdrop.rs
  → shelf::items::resolve_group_id / shelf::url_image::add_url_image
  → SQLite shelf_items.group_id
```

同时确认：

- `fileDrop.ts` 的 DropPoint 已从物理像素转换为 CSS 像素，不要重复缩放。
- `dropTargetAt(point, attribute)` 使用 `document.elementFromPoint` 和 `closest`。
- `shelf::url_image::add_url_image` 已有 `group_id: Option<&str>` 参数。
- `useShelfStore.addPaths`、`commitDragPayload` 已支持 `groupId`。
- `moveToGroup` 已复用 `shelf_group_assign_many`，不要重新实现。
- `ShelfGroup` 已包含 `item_count / file_count / folder_count`。

## 3. 必须遵守的 groupId 契约

新增条目 API 和内部归组 API 语义不同，必须在实现与测试中钉住：

### `addPaths` / `commitDragPayload` / `shelf_add_paths` / `drag_payload_commit_shelf`

- 默认分区：传 `"shelf-default"`。
- 实际分区：传真实 group ID。
- 未分组：传字符串 `"none"`。
- 不要把未分组传成 `null`。`resolve_group_id(None)` 会落入默认分区；`Some("none")` 才解析为 `group_id IS NULL`。

### `moveToGroup`

- `moveToGroup(ids, null)` 才表示内部归组到未分组。
- UI 虚拟目标 `__none__` 映射为 `null`。
- 不要把 `moveToGroup` 的 null 语义复制到新增 API。

## 4. 实施要求：外部目标解析

在 `ShelfWorkspace.tsx` 建立统一的目标解析函数，建议类型：

```ts
type ShelfExternalDropRoute =
  | { kind: "trash" }
  | { kind: "folder"; folderId: string }
  | { kind: "target"; targetId: string }
  | { kind: "group"; groupId: string }
  | { kind: "reject"; reason: string };
```

实现细节：

1. 统一目标优先级：
   - 垃圾桶；
   - 固定文件夹卡片；
   - `targetsOpen` 时的投递目标卡片；
   - 可见分区；
   - 当前单分区筛选；
   - 默认分区。
2. 使用 `dropTargetAt(point, "data-shelf-group-id")` 命中分区；校验 group ID 仍存在。
3. `data-shelf-group-id="__none__"` 对新增 API 映射成 `"none"`。
4. `filter.group_id` 为真实 group ID 或 `"none"` 且看板未显示时，根区域落点跟随该筛选；`all` 时落入 `"shelf-default"`。
5. 在分区看板中，鼠标位于某个分区内容卡片、空态或折叠标题行时，都应通过 `closest` 命中对应分区。
6. 如果目标在松手后已失效，明确拒绝并释放 payload；不能悄悄 fallback 到默认分区。
7. 无坐标不得伪造 `(0,0)`。沿用明确的默认/当前筛选分区策略，并在 UI 提示实际目标。

### 防止拖放消费者重注册

`registerFileDropConsumer` 的 effect 不能因为 `groups`、`filter`、`showGroupBoard` 等状态变化而在拖拽中途重新注册。当前代码已用 `copyOnAddRef`、`targetsOpenRef` 处理同类问题。

请将最新分区集合、筛选状态、看板可见性等写入稳定 ref，在稳定 callback 中读取。不要为了省事把这些状态直接加入注册 effect 依赖，导致 active owner 被释放。

### 异步 payload 路由快照

原生桥的 payload 可能在 drop 后异步到达。用户可能在等待期间切换筛选、折叠分区或删除分区。

- 在 `onAccepted(probe, point, {operationId})` 按 drop 时的坐标解析目标。
- 使用 `operationId` 保存目标路由快照。
- `onPayload(payload, point, meta)` 优先消费该快照，不要用旧坐标命中“新 DOM”。
- 快照 Map 必须有界（建议 8 项），payload 到达后删除，组件卸载时清空。
- 目标 ID 在提交前再次验证；失效则 `discardOperation` 并显示错误。
- 快照不存路径、正文、URL 或文件字节。

## 5. 实施要求：各载荷提交

修改 `stageDropped`，使其接受明确 groupId：

```ts
stageDropped(paths, groupId)
  → addPaths(paths, copyOnAdd ? "managed" : "reference", "drag", groupId)
```

修改 `stageOperation`：

```ts
stageOperation(operationId, groupId)
  → shelfStore.getState().commitDragPayload(operationId, mode, groupId)
```

修改 `routeDropPayload`：

- `local-files`：先按既有规则 discard 临时 operation，再调用 `stageDropped(paths, groupId)`。
- 普通图片 URL：根落点调用 `deliverImageUrlToShelf(url, groupId)`。
- 链接、文本、虚拟文件等：走 `stageOperation(operationId, groupId)`。
- unsupported：保持明确拒绝与 discard，不创建任何条目。
- 文件夹卡片、垃圾桶、投递目标仍按既有优先级处理，不能因为新增分区路由而被截获。

### 网页图片 groupId 参数

需要最小扩展以下接口：

1. `src/components/shelf/shelfDependencyTypes.ts`
   - `downloadImageToDirectory(directory, url, groupId?)`
2. `src/components/shelf/shelfDependencies.production.tsx`
   - 将可选 groupId 传给 `shelfDownloadImageToFolder`
3. `src/lib/bridge.ts`
   - `shelfDownloadImageToFolder(folderPath, url, groupId?)`
4. `src-tauri/src/commands/shelf.rs`
   - `shelf_download_image_to_folder` 新增可选 `group_id: Option<String>`；
   - `folder_path` 为空时调用 `shelf::url_image::add_url_image(&db, &root, &url, group_id.as_deref())`；
   - `folder_path` 非空时继续调用 `save_url_image`，不允许 groupId 改变物理目录投递语义；
   - 旧调用不传 groupId 必须继续兼容。
5. 不改 `shelf::url_image` 的 SSRF、重定向、魔数、SVG 与尺寸安全策略。

## 6. 实施要求：视觉反馈

- 外部拖入指向分区：仅当前分区显示强调边框/轻量背景/目标文案。
- 指向文件夹卡片、垃圾桶、投递目标：只显示对应目标高亮。
- 根区域 fallback：使用紧凑状态条，例如“松开后放入默认暂存”。
- 移除 `.shelf-dropzone` 对整个工作区 `inset: 0` 的大面积紫色遮罩；不能让页面整体看起来像唯一投递目标。
- 分区 `is-drop-target` 不要给整个内容区铺高饱和背景。
- 外部拖入与内部 Alt 拖动状态需分开保存，最终组合成目标 class；一个会话清理不能误清另一个会话。
- 高亮层必须 `pointer-events: none`，不能遮挡命中。
- drop、leave、cancel、accepted、失焦、卸载都必须正确清理对应状态。

## 7. 实施要求：分区标题与数量

### 标题

- 主标题区使用一个独立 button，包含 chevron、icon、name、builtin 标识与主数量。
- 右侧动作区与主 button 同级；不要嵌套 button。
- `aria-expanded` / `aria-controls` 正确。
- 折叠时隐藏 `查看全部`、`加载更多`。
- 空分区内容区可投递。
- 不改变分区独立分页和折叠不加载的现有行为。

### 数量

- 主数量显示 `file_count`。
- `folder_count > 0` 时显示单独说明，例如“1 个文件夹在固定区”。
- `CollectionRail.tsx` 与 `ShelfWorkspace.tsx` 采用同一口径。
- 不修改 `item_count` 的后端含义，不迁移历史 folder 归属。

## 8. 实施要求：内部 Alt 归组

`useShelfInternalDrag.ts` 当前 `finish()` 在调用 `onGroupDrop` 前过滤 folder：

```ts
const groupIds = session.ids.filter((id) => !isFolder(id));
```

删除这层静默过滤，把完整 `session.ids` 和 group target 交给 `onGroupDrop`。`ShelfWorkspace` 的 `moveToGroup` 已会识别 folder 并返回 rejected；让已有业务层给出统一反馈。

必须验证：

- mixed file + folder：文件按现有规则归组，folder 明确 rejected，并显示数量/原因；
- folder-only：不产生归组写入，但显示“文件夹固定在固定文件夹区”；
- trash：folder 仍可走删除确认；
- no target / cancel：无写入；
- pointerup 时重新命中，不能只依赖最后一次 pointermove。

## 9. 测试任务

### `src/hooks/useShelfInternalDrag.test.tsx`

新增/调整：

- Alt 拖到分区触发一次 `onGroupDrop`。
- pointermove 命中 A、pointerup 在 B：最终目标是 B。
- 垃圾桶与分区同时可能命中时垃圾桶优先。
- mixed folder/file 将完整 IDs 交给 `onGroupDrop`，不在 hook 层静默过滤。
- folder-only 仍调用上层报告路径或能显示明确拒绝。
- 未命中 / pointercancel / blur / visibilitychange / pointerout / unmount 清理。
- 普通未按 Alt 的拖动不启动内部手势。

### `src/components/shelf/ShelfWorkspace.drop.test.tsx`

用真实 `fileDrop` 仲裁与假 Webview 事件源，新增：

- 本地路径拖到自定义分区，断言 `shelfAddPaths(paths, mode, "drag", groupId, traceId)`。
- 拖到 `shelf-default`，断言明确默认 groupId。
- 拖到 `__none__`，断言 API 参数为 `"none"`。
- 折叠分区标题仍能命中。
- 空分区仍能命中。
- 通用 `local-files` payload 归入目标分区。
- URL 图片 payload 归入目标分区，断言 bridge 第三个参数 groupId。
- link/text payload 通过 `dragPayloadCommitShelf` 传 groupId。
- unsupported payload 被 discard，不产生条目。
- 固定文件夹、垃圾桶、targetsOpen 的优先级不回归。
- no-coordinate drop 不伪造坐标，默认行为有明确断言。
- 异步 payload 在筛选/折叠 DOM 变化后仍使用 operationId 路由快照。
- 目标删除后拒绝并 discard，不 fallback 到默认。
- drop / leave / accepted / payload 后无残留遮罩或高亮。

测试命中可以通过 `vi.spyOn(document, "elementFromPoint")` 返回带 `data-shelf-group-id` 的元素；不要 mock 掉 `registerFileDropConsumer` 的真实仲裁链。

### `src/components/shelf/ShelfWorkspace.interaction.test.tsx`

- 标题主区域点击折叠/展开。
- 动作区按钮不触发折叠。
- `aria-expanded` / `aria-controls` 正确。
- 折叠时没有“查看全部/加载更多”。
- folder_count 与 file_count 文案语义正确。
- 内部归组 folder rejected 有用户反馈。

### `CollectionRail` 测试

如现有测试缺少计数契约，补充 `file_count` 主计数与 `folder_count` 辅助说明用例。

## 10. 验证命令

先查看 `package.json`，按当前项目脚本执行。至少：

```bash
npm run test -- src/hooks/useShelfInternalDrag.test.tsx src/components/shelf/ShelfWorkspace.drop.test.tsx src/components/shelf/ShelfWorkspace.interaction.test.tsx src/store/useShelfStore.test.ts src/lib/fileDrop.test.ts
npm run typecheck
npm run build
npm run docs:check
git diff --check
```

Rust：

```bash
cd src-tauri
cargo test --lib shelf::url_image::tests
```

如果改动了 `dragdrop::commit`，追加其定向测试。若 Windows 环境可用，必须做真实 Tauri/WebView2 手工验收；如果当前环境无法操作真实桌面，明确标记 BLOCKED，不以 jsdom 代替。

## 11. 文档先行与同步要求

在业务代码修改前：

1. 将 `docs/shelf/DROP_TARGET_INTERACTION.md` 纳入 `docs/shelf/README.md`。
2. 修正 `docs/shelf/GROUPS_AND_DRAG.md` 中与当前源码不符的状态：
   - 主区域已经有分区看板；
   - `shelf_group_assign_many` 已存在；
   - 内部 Alt 分区归组已存在；
   - 本轮补的是外部拖入分区目标与反馈；
   - 混合 folder/file 的拒绝行为按真实代码更新。
3. 更新 `docs/shelf/README.md` §6 的拖入说明，准确描述外部目标优先级与根 fallback。
4. 若 `docs/collection/README.md` 的链接语义不准确，只调整索引，不把 Shelf 逻辑混入 Capture。
5. 文档不得把待实施项写成“已实现”，不得引用历史测试日志冒充本轮证据。

代码实施完成后：

- 更新 `GROUPS_AND_DRAG.md`、`README.md` 与本规范的实现状态。
- 新增 `docs/acceptance/shelf-group-drop-2026-12-05/report.md`。
- 报告写明本轮真实 diff 文件、测试命令、退出码、失败、未覆盖、Windows 实机证据与最终结论。

## 12. 最终交付报告结构

1. 需求理解与额外发现。
2. 开工 Git 状态及保护措施。
3. 原始调用链与根因。
4. 技术方案及复用点。
5. 实际修改文件与方法级变更。
6. 数据归属语义（default / group / none）验证。
7. 自动化测试命令、退出码、测试数量。
8. typecheck / build / docs / diff-check 结果。
9. Windows 运行态证据或 BLOCKED 原因。
10. 未解决风险。
11. 回滚范围（只列本任务文件；不得执行回滚）。
12. 最终结论 PASS / CONDITIONAL PASS / FAIL / BLOCKED。

任何一项未执行，都必须明确写“未执行”，不能用推测填补。
