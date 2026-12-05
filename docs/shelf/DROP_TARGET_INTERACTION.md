# 文件暂存分区：折叠展示、拖拽目标与投递反馈规范

> 文档状态：Active Specification（P0/P1/P2 已实施）
> 责任模块：File Shelf
> 最后更新：2026-12-05
> 源码核对范围：`ShelfWorkspace.tsx`、`shelf-ui.css`、`useShelfInternalDrag.ts`、`useShelfStore.ts`、`fileDrop.ts`、`CollectionRail.tsx`、Shelf bridge / Rust commands
> 实施状态：P0 外部拖入分区落点、P1 折叠展开与计数口径、P2 内部 Alt 完整选择集已完成；定向自动化通过，生产构建被其他模块 TS 错误阻断，真实 Tauri 运行态未验收
> 验收证据：`docs/acceptance/shelf-group-drop-2026-12-05/report.md`
> 本文不替代：`GROUPS_AND_DRAG.md`、`GROUP_DELIVERY.md`、`README.md`；本文补充拖拽落点与分区呈现的最新契约

---

## 1. 目标与边界

文件暂存分区是 Shelf 主区域中的**逻辑收纳空间**，不是磁盘目录。用户应能：

1. 快速辨认每个分区的边界、名称、内容数量与展开状态。
2. 将 Windows / WebView 原生拖入的内容准确放进鼠标指向的分区。
3. 将已暂存条目通过 `Alt + 拖动` 移入其他分区。
4. 在任何拖拽状态下清楚知道“松开后会发生什么”。
5. 在不拖拽的情况下，通过现有菜单/筛选入口完成同样的整理操作。

本轮不新增分区表、不创建磁盘目录、不复制文件来实现逻辑归组，不改变现有引用/托管存储语义，不重写统一拖放仲裁器。

## 2. 实施前基线与已关闭缺口（2026-12-05）

下表是实施前的源码核对记录，不代表测试结果；缺口已在 2026-12-05 按 §3–§7 关闭，
剩余运行态验收见 §9。

| 能力 | 当前实现 | 缺口 |
|---|---|---|
| 分区看板 | `ShelfWorkspace.tsx` 的 `showGroupBoard` 在全部类型、全部分区、无收藏筛选、无搜索时启用 | 视图外拖入没有明确的当前筛选分区语义 |
| 分区分页 | 展开分区独立加载，折叠分区不加载内容 | 本轮不改分页模型 |
| 折叠偏好 | `collapsedGroups` 从本地偏好读取并持久化 | 标题主要只有小箭头按钮可操作；折叠时仍可能显示“查看全部” |
| 内部 Alt 拖动 | `useShelfInternalDrag` 已支持垃圾桶和分区命中；`ShelfWorkspace` 使用 `data-shelf-group-id` | hook 在调用 `onGroupDrop` 前静默过滤 folder，导致用户无法知道混合选择中有文件夹被排除 |
| 外部本地路径拖入 | `fileDrop` 仲裁后走 `onDrop(paths, point)`，最终 `stageDropped(paths)` | 未按分区命中；`addPaths` 未传 `groupId`，后端落入默认分区 |
| 外部原生载荷拖入 | `onPayload` 进入 `routeDropPayload`；通用载荷走 `commitDragPayload` | 通用载荷未传目标分区 |
| 外部网页图片 | 根落点走 `shelf_download_image_to_folder`；Rust `shelf::url_image::add_url_image` 已支持 `group_id` | 命令当前以 `None` 调用，不能归入指定分区 |
| 拖入反馈 | `.shelf-dropzone` 使用 `inset: 0` 覆盖整个工作区 | 大面积紫色遮罩不能说明具体目标 |
| 统计 | `ShelfGroup.item_count` 包含文件夹；`file_count` 不含文件夹；`folder_count` 单独统计 | `CollectionRail` 用 `item_count`，主看板用 `file_count`，同一分区出现 21 / 20 的视觉差异 |

### 2.1 已存在且应复用的能力

- `useShelfStore.addPaths(paths, mode, source, groupId)` 已接受 `groupId`。
- `useShelfStore.commitDragPayload(operationId, mode, groupId)` 已接受 `groupId`。
- `shelf_group_assign_many` 与 `useShelfStore.moveToGroup` 已提供批量逻辑归组。
- `shelf::url_image::add_url_image(db, root, url, group_id)` 已接受分区 ID。
- `fileDrop.ts` 已将系统物理像素转换为 CSS 像素；`dropTargetAt(point, attribute)` 可按 DOM 属性命中。
- `fileDrop` 的 `onAccepted` 已提供 `operationId` 与落点坐标，`onPayload` 会把该会话坐标传回来。
- `useShelfInternalDrag` 已在 pointerup 时重新命中目标，并处理 blur、pointercancel、visibilitychange、卸载清理。

因此本轮应以**补齐路由参数与反馈**为主，不新增另一套 drag-and-drop 框架。

### 2.2 公共分区能力提取后的调用链（2026-12-05）

```text
ShelfGroupManager（暂存架适配）
→ src/grouping/GroupManager（公共管理 UI）
→ src/grouping/order（moveGroupByOffset / reorderGroupBefore）
→ onReorder → shelf_group_reorder

shelfGroupVisuals.tsx（兼容导出）
→ src/grouping/visuals.tsx（图标/颜色白名单与映射）

ShelfWorkspace 分区 section / useShelfInternalDrag
→ 仍保留暂存架专属：Alt 手势、垃圾桶优先级、OLE 拖出、文件夹固定区、整组投递
→ 公共 GroupSection 已可复用，但暂存架本轮未整体替换（避免与运行态验收冲突）
```

边界：公共层不解析文件落点、不调用 `shelf_group_assign_many`、不投递文件；
暂存架也不反向依赖浏览器 Store。`useShelfInternalDrag` 本轮未重写，
仅由 `ShelfGroupManager` 适配层接入公共管理 UI；通用拖拽核心提取列为后续阶段。

## 3. 分区展示规范

### 3.1 折叠状态

折叠分区应呈现为一条紧凑、完整的分区行：

- 左侧：展开/折叠箭头、分区图标、名称、内置标识。
- 右侧：文件数量、文件夹数量（非零时单独显示）、更多操作入口（若该分区已有可用操作）。
- 整个“箭头 + 图标 + 名称 + 计数”主区域应是一个足够大的展开/折叠按钮；不要只让 13px 的箭头可点击。
- `aria-expanded` 必须与实际状态一致；`aria-controls` 指向对应内容容器。
- 折叠时不渲染文件卡片，不发起该分区的内容分页请求。
- 折叠时隐藏“加载更多”和“查看全部”等只对展开内容有意义的操作。
- 折叠状态仍是合法的外部拖入目标和 Alt 拖动目标，命中范围至少覆盖完整标题行。

### 3.2 展开状态

- 分区头部与内容区域构成一个轻量容器。
- 使用细边框、轻量背景和稳定圆角建立边界，不做厚重卡片，不给整个分区铺大面积强调色。
- 内容区沿用现有 ShelfItemCard，不创建第二套卡片。
- 展开时只加载该分区当前页；分页仍由现有独立 `groupPages` 管理。
- 空分区保留明确的可投递区域，提示“拖入文件，或使用添加入口”；空态不得占据不成比例的大面积。
- 列表/网格切换只改变条目呈现，不改变分区组织与目标命中范围。

### 3.3 标题交互结构

建议结构：

```text
section.shelf-section--group[data-shelf-group-id]
  header.shelf-group-section-head
    button.shelf-group-section-toggle
      chevron + icon + name + builtin + count
    div.shelf-group-section-actions
      load-more / view-all / existing actions
  div#shelf-group-content-{id}
    existing item list OR empty/error/loading state
```

不要把一个 button 嵌套在另一个 button 内。动作区与折叠按钮必须是兄弟节点。点击“加载更多”等动作不得触发折叠。

### 3.4 数量口径

- `item_count`：该分区全部条目数，包含文件夹。
- `file_count`：文件、图片、链接、文本的数量，不包含文件夹。
- `folder_count`：文件夹条目数。文件夹实际显示在“固定文件夹”区域。
- 主看板与左侧 `CollectionRail` 应采用同一语义：
  - 主数字统一显示 `file_count`；
  - `folder_count > 0` 时另显示“X 个文件夹（固定区）”或等价的紧凑说明；
  - 不得让一侧显示 `item_count`、另一侧显示 `file_count`，却不给出解释。
- 不改数据库字段、不把文件夹迁入普通分区卡片流，不静默修改历史 folder 的 `group_id`。

## 4. 外部拖入：目标识别与路由契约

### 4.1 目标命中

外部拖入仍由 `registerFileDropConsumer` 统一认领，不允许 Shelf 再独立订阅 `onDragDropEvent`。

- 逻辑分区 DOM 使用现有 `data-shelf-group-id={group.id}`。
- 命中使用 `dropTargetAt(point, "data-shelf-group-id")`。
- `point` 已是 CSS 像素，不要重复除 DPI scale。
- 命中后必须验证目标仍存在于当前分区集合中。
- 展开和折叠分区都必须可命中；折叠时标题行就是投递区域。
- `__none__` 是 UI 虚拟分区 ID，不是数据库分区 ID。

### 4.2 外部拖入优先级

一次拖入只允许执行一个动作，优先级固定：

1. **垃圾桶**：命中即走既有回收站预览/确认；不再归组或暂存。
2. **固定文件夹卡片**：命中即复制到该物理目录；不再归入逻辑分区。
3. **投递目标管理视图中的目标卡片**：仅在 `targetsOpen` 时命中，沿用既有目录投递流程。
4. **可见逻辑分区**：命中 `data-shelf-group-id` 后，归入该分区。
5. **根区域默认落点**：没有命中上述目标时，沿用“暂存到默认分区”的旧行为。

当分区看板未显示、但用户正处于单一分区筛选（`filter.group_id` 为真实分区 ID 或 `none`）时，根区域默认落点应跟随当前分区筛选；`group_id=all` 时落入 `shelf-default`。搜索/类型/收藏筛选本身不应推断一个不存在的目标。

### 4.3 group_id 的三种语义必须区分

这是实现中最容易出错的契约：

| 场景 | 前端传给新增/拖入提交 API 的值 | 说明 |
|---|---|---|
| 默认暂存 | `"shelf-default"`（推荐显式传入） | 也可由 `None` 触发后端默认，但本轮优先显式传入 |
| 自定义/内置分区 | 实际 group ID | 后端验证分区存在 |
| 未分组虚拟区域 | 字符串 `"none"` | `shelf::resolve_group_id` 将其解析为 `group_id IS NULL` |

不要把未分组传成 `null`：在 `shelf_add_paths` / `drag_payload_commit_shelf` 语义中，`None` 表示默认分区；字符串 `"none"` 才表示显式未分组。

内部 `moveToGroup(ids, groupId)` 使用另一套契约：`groupId=null` 表示未分组。不要把这两种 API 的语义混为一谈。`__none__` → `null` 只适用于 `moveToGroup`；外部新增 API 应映射为 `"none"`。

### 4.4 各种外部载荷必须使用同一目标

| 载荷 | 现有提交路径 | 必须补齐 |
|---|---|---|
| 本地路径 / 文件夹路径 | `stageDropped(paths)` → `addPaths` | `addPaths(paths, mode, "drag", groupId)` |
| 原生桥 `local-files` | `discardOperation` + `stageDropped(paths)` | 传相同 `groupId` |
| 通用图片/链接/文本/虚拟载荷 | `stageOperation(operationId)` → `commitDragPayload` | `commitDragPayload(operationId, mode, groupId)` |
| 网页图片 URL | `deliverImageUrlToShelf(url)` | `shelf_download_image_to_folder` 根目录分支接受可选 `group_id`，传给已有 `add_url_image` |
| 不支持载荷 | `discardOperation` | 明确拒绝，不创建条目，不假装成功 |

网页图片命令扩展要求：

- `shelf_download_image_to_folder(folder_path, url, group_id?)` 保持旧调用兼容。
- `folder_path` 为空时，作为 Shelf 根图片入库：调用 `add_url_image(..., group_id.as_deref())`。
- `folder_path` 非空时，仍是物理目录保存；不允许 `group_id` 改变其语义。若调用同时传入 `group_id`，应拒绝或在 bridge 层确保不传。
- 不新增下载器、不绕过既有 SSRF / 重定向 / 魔数 / SVG 安全策略。

### 4.5 松手时重新解析与异步载荷快照

- `onEnter` / `onOver` 只负责预览目标与反馈，不提交数据。
- 本地路径 `onDrop(paths, point)` 在松手时根据 point 重新解析目标。
- 原生桥载荷在 `onAccepted(probe, point, {operationId})` 时，按松手坐标解析目标，并以 `operationId` 保存一次路由快照；`onPayload(payload, point, meta)` 消费快照后删除。
- 快照至少包含目标类型与目标 ID / groupId，不保存路径、正文或敏感载荷。
- 快照 Map 必须有界（建议最多 8 项，与 fileDrop pending 上限一致），组件卸载时清空；迟到/缺失快照必须 fail-closed 或按明确的默认策略处理，不能随机命中当前鼠标位置。
- 在载荷异步读取期间，用户可能切换筛选、折叠分区或删除分区；不得用“旧坐标 + 新 DOM”把内容悄悄放进另一个目标。目标失效时提示失败并释放 operation，不得自动改投默认分区。

## 5. 外部拖入视觉反馈

### 5.1 禁止整页紫色遮罩作为唯一反馈

当前 `.shelf-dropzone` 的 `position:absolute; inset:0` 会把整个右侧工作区染成紫色，无法说明具体落点。本轮应改为目标级反馈：

- 指向某个分区：只高亮该分区。
- 指向固定文件夹：只高亮该文件夹卡片，沿用 `dropInto`。
- 指向垃圾桶：只高亮垃圾桶。
- 指向投递目标：只高亮目标卡片。
- 指向根区域：显示一个紧凑的状态提示，例如“松开后放入默认暂存”，不覆盖整个工作区。
- 没有坐标：不高亮任何具体分区；状态提示明确说明将使用默认/当前筛选分区，不伪造鼠标位置。

### 5.2 分区目标状态

- 采用边框、标题左侧标记、轻量背景之一或组合表达。
- 强调色只用于当前唯一目标；其他分区保持普通状态。
- 不要把整个展开内容铺成高饱和紫色。
- 目标高亮必须有文字或图标辅助，不能只靠颜色。
- `pointer-events` 不得阻断 `elementFromPoint` / `dropTargetAt`。
- 内部 Alt 拖动与外部 OS 拖入可共用视觉 token，但应有明确状态来源，避免两个拖拽会话互相清理对方状态。

### 5.3 紧凑根区域提示

根区域提示不应拦截鼠标、不遮挡工具栏或分区内容。建议使用靠近列表顶部的轻量横幅/状态条，包含图标、目标名称和“松开以暂存”文案；拖拽离开、drop、cancel、窗口失焦后立即清除。

## 6. 内部 Alt 拖动契约

- 普通拖动仍由 Windows OLE 拖出负责；不要添加 HTML5 `draggable`。
- `Alt + 左键拖动` 仍由 `useShelfInternalDrag` 负责。
- 垃圾桶优先于分区；松手时重新命中。
- 命中分区后只调用一次 `moveToGroup(ids, groupId)`，不逐条 IPC。
- 内部虚拟分区 `__none__` 映射为 `moveToGroup(ids, null)`。
- `moveToGroup` 已会把 folder 作为 rejected 返回。hook 不得先静默过滤 folder；必须把完整 ID 集交给 Store，由 Store 返回拒绝原因，UI 提示“X 个文件夹固定在固定文件夹区，未参与归组”。
- 全部选中项都是 folder 时也必须有明确反馈，不允许静默无操作。
- 垃圾桶路径仍允许文件夹删除；folder 限制只针对逻辑分区归组。
- 未命中任何目标时取消，不修改数据。
- blur、pointercancel、visibilitychange、pointerout、卸载必须清理状态与监听器。
- 拖拽完成后短时吞掉 click，避免误开详情。

## 7. 代码实施边界

### 7.1 主要文件

| 文件 | 责任 |
|---|---|
| `src/components/shelf/ShelfWorkspace.tsx` | 目标解析、外部拖入路由快照、各载荷传 groupId、分区标题交互、目标状态合并 |
| `src/components/shelf/shelf-ui.css` | 折叠/展开容器、分区目标高亮、紧凑根提示 |
| `src/components/shelf/shelfDependencyTypes.ts` | `downloadImageToDirectory` 可选 groupId |
| `src/components/shelf/shelfDependencies.production.tsx` | 将 groupId 传给 bridge |
| `src/lib/bridge.ts` | `shelfDownloadImageToFolder` 可选 groupId |
| `src-tauri/src/commands/shelf.rs` | 根图片入库分支把 groupId 传给 `add_url_image` |
| `src/hooks/useShelfInternalDrag.ts` | 不静默过滤 folder，保留完整归组报告 |
| `src/hooks/useShelfInternalDrag.test.tsx` | 内部拖拽分区、混合选择、松手重命中与垃圾桶优先级 |
| `src/components/shelf/ShelfWorkspace.drop.test.tsx` | 外部本地路径/原生 payload/网页图片分区路由 |
| `src/components/shelf/ShelfWorkspace.interaction.test.tsx` | 分区标题折叠交互、键盘与内部归组回归 |
| `src/components/collection/CollectionRail.tsx` | 统一 file_count / folder_count 展示语义 |

`useShelfStore.addPaths`、`commitDragPayload`、`moveToGroup` 与 Rust `add_url_image` 已有目标参数能力；除非源码复核发现契约不一致，不应重写这些业务方法。

### 7.2 不允许的改动

- 不新增分区表、成员表或迁移。
- 不新增第二个拖放订阅器。
- 不改变 `fileDrop` 的单消费者仲裁规则。
- 不改 OLE 拖出线程/COM 生命周期。
- 不将逻辑归组实现成文件系统移动/复制。
- 不改变物理文件夹卡片“复制到目录”的语义。
- 不改变垃圾桶回收站确认流程。
- 不把 group_id 或路径写入诊断日志。
- 不通过清空/重置/checkout/stash 等方式处理共享工作区已有未提交修改。

## 8. 自动化验收矩阵

| ID | 场景 | 预期 |
|---|---|---|
| UI-01 | 折叠分区 | 标题行完整、紧凑；无“查看全部/加载更多”残留 |
| UI-02 | 点击分区名称/图标/箭头 | 均能展开/折叠；动作按钮不误触发折叠 |
| UI-03 | 折叠分区拖入 | 标题行仍是合法目标 |
| UI-04 | 空分区 | 空态明确且可投递，布局不过度留白 |
| UI-05 | 左侧与主区计数 | file_count 一致；folder_count 单独解释 |
| DROP-01 | 外部本地文件拖到自定义分区 | `shelf_add_paths` 收到对应 groupId |
| DROP-02 | 外部本地文件拖到默认分区 | 显式落入 `shelf-default` |
| DROP-03 | 外部本地文件拖到未分组 | API 收到字符串 `"none"`，最终 group_id 为 NULL |
| DROP-04 | 外部通用 payload 拖到分区 | `drag_payload_commit_shelf` 收到相同 groupId |
| DROP-05 | 网页图片 URL 拖到分区 | `add_url_image` 入库到目标 group_id |
| DROP-06 | 拖到固定文件夹卡片 | 仍复制到物理目录，不归组 |
| DROP-07 | 拖到垃圾桶 | 仍进入回收站确认，不暂存 |
| DROP-08 | 投递目标管理视图 | 仍优先命中目标卡片，不被分区截获 |
| DROP-09 | 搜索/类型筛选且单分区筛选 | 根区域使用当前明确的分区筛选 |
| DROP-10 | `group_id=all` 且落在分区外 | 使用默认暂存并显示根提示 |
| DROP-11 | 无坐标 | 不伪造 `(0,0)`；不高亮具体分区；按明确默认策略处理 |
| DROP-12 | 拖拽期间分区被删除 | 目标失效时拒绝并释放载荷，不悄悄转入默认 |
| DROP-13 | 异步 payload 迟到 | 按 operationId 路由快照，不用新 DOM 猜目标 |
| DROP-14 | `operationId` 重复 payload | 仍由 fileDrop 的一次性语义保护，不重复入库 |
| INTERNAL-01 | Alt 拖到自定义分区 | 一次批量归组，文件路径/字节不变 |
| INTERNAL-02 | Alt 拖到未分组 | `moveToGroup(ids, null)` |
| INTERNAL-03 | 混合 folder + file | file 按业务规则处理，folder 明确 rejected；不得静默过滤 |
| INTERNAL-04 | 仅 folder 拖到分区 | 不归组，显示原因 |
| INTERNAL-05 | Alt 拖到垃圾桶 | 原有删除确认不回归 |
| INTERNAL-06 | 普通拖动 | 仍可 OLE 拖出 |
| INTERNAL-07 | 未命中 / blur / pointercancel / unmount | 不写数据，状态与监听器清理 |
| THEME-01 | Light / Dark | 对比度、边框、强调色一致 |
| LAYOUT-01 | 1280 / 960 / 719 / 600 / 360 内容宽 | 不横向溢出，标题和操作不重叠 |
| LAYOUT-02 | 列表 / 网格 | 分区边界与拖拽命中一致 |

## 9. 测试与运行态证据

建议实施 Agent 按当前 `package.json` 实际脚本执行：

```bash
npm run test -- src/hooks/useShelfInternalDrag.test.tsx src/components/shelf/ShelfWorkspace.drop.test.tsx src/components/shelf/ShelfWorkspace.interaction.test.tsx src/store/useShelfStore.test.ts src/lib/fileDrop.test.ts
npm run typecheck
npm run build
npm run docs:check
git diff --check
```

Rust 至少执行与根图片分区入库相关的定向用例：

```bash
cd src-tauri
cargo test --lib shelf::url_image::tests
```

若修改 `dragdrop::commit`，追加对应模块测试。不得把历史日志当成本轮结果；报告每条命令的退出码与实际覆盖范围。

**本轮执行结果（2026-12-05）**：

- 定向前端测试：`npx vitest run src/components/shelf src/components/collection src/hooks/useShelfInternalDrag.test.tsx`
  → 20 文件 / 228 用例全过（含新增落点、快照、折叠、计数、完整选择集用例）。
- `npm test`：34 文件 / 87 用例失败，617 文件 / 8561 用例通过；失败集中在本轮未改模块
  （`folderPicker`、`FileTextPreview`、`GitRiskPanel`、`CharactersPanel`、`RevisionPanel`）。
- `npm run typecheck` / `npm run build`：被 `GitRiskPanel` 的 2 处既有错误阻断
  （状态比较无重叠、`ShieldCheck` 未导入）；本轮文件无 TS 错误。
- `npm run docs:check`：report 模式 22 条既有错误，无 shelf 相关错误。
- `cargo test --lib shelf::url_image::tests`：工作树前期 `part_04.rs` 引用不存在的
  `crate::commands::novel_sources` 无法编译；其他任务修复后可进入测试阶段，但测试
  二进制启动即退出 `-1073741511`（STATUS_ENTRYPOINT_NOT_FOUND），未产生用例结果
  → ENVIRONMENT BLOCKED（不得记为测试通过）。
- 真实 Tauri 运行态：未执行（同上），结论 NOT_ASSESSED。

证据：[分区落点与折叠修复报告](../acceptance/shelf-group-drop-2026-12-05/report.md)。

自动化通过不等于 Windows 运行态通过。还需在真实 Tauri / WebView2 环境检查：

- Windows Explorer 文件拖入默认/自定义/未分组；
- 拖入折叠与展开分区；
- 拖入固定文件夹卡片、垃圾桶、投递目标管理视图；
- 普通 OLE 拖出与 Alt 内部归组；
- 100% / 125% / 150% / 200% DPI；
- 双屏、窗口边缘、拖拽离开窗口、失焦取消；
- 图片 URL / 链接 / 文本 / 虚拟文件 payload；
- 归组后重启应用，确认 group_id 持久化。

没有真实运行态证据时，结论只能为 CONDITIONAL_PASS 或 BLOCKED，不得写 PASS。

## 10. 文档维护

实施时同步：

1. 将本文纳入 `docs/shelf/README.md` 的专题索引。
2. 更新 `docs/shelf/GROUPS_AND_DRAG.md` 的当前实现状态与过期描述：
   - 主区已是分区看板；
   - 批量归组已使用 `shelf_group_assign_many`；
   - 内部 Alt 分区拖拽已存在；
   - 外部拖入分区目标是本次补齐项；
   - folder 混合选择反馈按源码实际修正。
3. 更新 `docs/shelf/README.md` §6，明确外部拖入目标优先级、分区命中与根区域反馈，移除“整页遮罩就是分区投递”的误导。
4. 更新 `docs/collection/README.md` 中相关索引（如需），但不要把 Shelf 的分区规则混写成 Capture 收集箱规则。
5. 在 `docs/acceptance/` 新建本轮报告，区分实现、自动化测试、Windows 运行态与未验证项。

本文不记录“已通过”结论；只有实际执行后才回写验收状态。
