# 文件工作区技术架构与数据模型

> Windows Phase 1 当前复核（2026-12-04），基线 `main@ec779f3`：见 [独立验收报告](../files-workspace/windows-integration/02-Phase1修复与独立验收报告-20261204.md)。原 2026-12-03 文档并入、编译阻断及旧 Dev 结果为历史证据，不继承为当前结果；Dev 不替代 Release。

- 日期：2026-11-19
- 阶段：R10 开发前方案（三层会话模型重构；三层数据模型/边界/接口冻结；未改代码）
- 功能台账：[docs/features/files-workspace.md](../features/files-workspace.md)
- 既有实现细节：[docs/ARCHITECTURE.md 文件工作区章节](../ARCHITECTURE.md)、
  [docs/files-workspace-marquee-selection.md](../files-workspace-marquee-selection.md)、
  [docs/files-workspace-list-columns.md](../files-workspace-list-columns.md)（表头对齐与列宽拖拽）
- Windows 系统能力目标设计：[docs/files-workspace/windows-integration/](../files-workspace/windows-integration/README.md)（Proposed，2026-12-03 并入）

> 本文只描述架构、边界、接口与数据模型；功能状态与验收结论分别见功能台账与验收矩阵。
> 任何实现与本文冲突时，以代码为准并更新本文。

---

## 1. 现状架构（事实）

### 1.1 分层与所有权

```
React UI（src/components/files/*）
  ├─ FilesWorkspacePanel.tsx   外壳：工具栏/布局/拖拽协调/冲突对话/各对话框
  ├─ FilePane.tsx              单窗格：标签栏/面包屑/筛选/选择条/右键菜单/属性
  ├─ FileList.tsx              列表与网格：虚拟化、框选、滚动锚点
  └─ 对话框                    BatchRename / QuickPreview / DuplicateFinder /
                               FolderCompare / WorkspaceSearch / RecycleWorkspaceView
        │
        ▼
前端领域层（src/lib/filesWorkspace/*）
  ├─ model / layoutTransfer / persist      布局树、容量分配、持久化
  ├─ dirCache / volumeCache                目录缓存、真实卷键
  ├─ select 相关：marqueeSelection         框选几何与选择合并
  ├─ interactions / fileDrop / transfer    应用内拖拽、外部投递、冲突探测
  ├─ operationQueue / fileJobs / opReport  前端队列视图、后端任务订阅、报告聚合
  ├─ workspaceSearch / folderCompare       递归搜索、重复候选、目录对比
  ├─ batchRename / folderPicker / pathUtils
  └─ fileMeta / fileTypeUi / fsOpFeedback
        │
        ▼
IPC 桥（src/lib/bridge.ts）
  fs_* / recycle_* / mobile_file_* / shelf_*
        │
        ▼
Rust 后端（src-tauri/src/）
  ├─ file_workspace/       路径校验、列目录分页、复制/移动/删除、预览、缩略图、卷
  ├─ fsops/                统一任务队列（复制/移动/删除/重命名/回收站恢复/清空）
  ├─ recycle/              回收站索引、扫描、Shell 恢复/清空
  ├─ shelf/                暂存架（文件引用/托管副本）
  └─ mobile_sync/          局域网配对与文件互传
        │
        ▼
SQLite（db/mod.rs MIGRATIONS 末尾追加） + 设置键 file_workspace_layouts
```

- **唯一 Store**：`src/store/useFilesWorkspaceStore.ts`（树、标签、选择、收纳、固定/最近目录、
  布局撤销栈、持久化键）。目录列表数据不放进 Store，而在 `dirCache` 按路径缓存。
- **首页目录与分区**（2026-12-25）。胶囊与完整页通过 `hooks/useHomeDirs.ts` 读取，
  `services/filesWorkspace/homeDirs.ts` 协调写入，路径去重、分区规则和设置快照操作归 `lib/filesWorkspace/homeDirs.ts`。
  已加载的现场立即更新并串行保存完整快照。连续操作以最后一次成功保存的完整快照为准，
  后一笔可能包含前一笔未保存的改动。失败时仅当前项目且仍持有该次目录数组的现场可回滚，
  避免迟到的失败覆盖新操作或重新载入的现场。未加载时仍只改设置，跨页定位走 `services/filesWorkspace/reveal.ts`。
- **唯一布局持久化键**：`file_workspace_layouts`（`ALLOWED_KEYS` 注册；states≤8、模板≤20、
  ≤256KB）。不写 `workbench_layout` / `navigation_layout` / `workspace_instances.layout_json`。
- **唯一文件 mutation 通道**：`bridge.ts` → Tauri 命令 → `file_workspace` / `fsops`。
  UI 不直接调用 Win32；`fs_open/fs_reveal` 是只读系统动作。
- 快速预览与独立编辑共用 `FileBrowseStage` 的两侧文件导航、`FileBrowsePosition` 的标题栏序号和 `fileBrowseStepForKey` 的按键判定。内容组件负责自己的工具栏和滚动区，文件导航固定在滚动区外。对话框打开时，底层文件列表暂停选区导航与文件快捷键，以免抢先消费方向键或对后台选区执行操作。两个窗口各自持有打开时的文件列表，编辑会话负责保存、冲突和放弃修改确认。
- **唯一回收站通道**：`recycle_*` 命令；普通文件工作区不得直接操作 `$Recycle.Bin`。
- **唯一暂存架**：`shelf` 模块；文件工作区只调用 `shelf_add_paths` 与接收 `taskdock-fw-deliver`。
- **唯一设备传输**：`mobile_sync` + `mobile_files` 表；不新建协议。

### 1.2 现有 IPC 契约（摘要）

| 域 | 命令 | 说明 |
|---|---|---|
| 列目录/元数据 | `fs_list_dir`、`fs_dir_signature`、`fs_places`、`fs_stat`、`fs_volume_keys` | `fs_list_dir` 的 `offset` 是绝对磁盘序；`nextOffset` 才可翻页（r6 冻结） |
| 创建/重命名 | `fs_create_dir`、`fs_create_file`、`fs_rename`、`fs_batch_rename` | 名称清洗、冲突策略显式 |
| 复制/移动/删除 | `fs_copy_paths`、`fs_move_paths`、`fs_delete_paths` | 逐条报告；删除默认回收站 |
| 任务 | `fs_copy_job_start`、`fs_move_job_start`、`fs_delete_job_start`、`fs_job_status`、`fs_job_cancel`、`fs_job_pause`、`fs_job_resume`、`fs_job_retry`、`fs_job_report`、`fs_batch_rename_job_start` | 事件 `recycle:job-progress`；`paused` 为协作式暂停，在条目/批次边界生效；retry 仅复制/移动/删除失败项 |
| 预览 | `fs_preview_image`、`fs_read_text`、`fs_preview_media_url`、`fs_release_preview_url`、`fs_thumbnail` | 短期 token + Range；只读 |
| 独立编辑 | `fs_editor_read({path})`、`fs_editor_save({path,base64,expectedRevision})` | 完整文本 ≤8 MiB，DOCX ≤32 MiB。读取返回字节、格式、只读状态及版本。保存遇到 `CONFLICT` 时保留草稿；已写入但未能复核新版本时返回 `revision: null`，下次保存前须重读。如有未清理的恢复副本，返回 `backupPath`。新增命令，Breaking Change: No。见 ADR-0040 |
| Windows 新建 | `fs_windows_new_menu_list({parent})`、`fs_windows_new_menu_create({session,id})`、`fs_windows_new_menu_dismiss({session})` | 读取 Windows New 菜单并返回项目与会话。项目可附带 `iconDataUrl`，为原生菜单位图编码的 PNG。项目 ID 绑定同一窗口、原始目录和同一 Shell 处理程序。支持主动释放，未操作的会话到期释放。沿用既有缓存和目录刷新。新增命令，向后兼容。见 ADR-0044 |
| 系统 | `fs_open`、`fs_open_with`、`fs_reveal`、`fs_show_properties`、`fs_open_terminal`、`fs_drag_out` | `fs_show_properties` 走常驻 STA + `SHObjectProperties`；`fs_open_with` 走主线程 `SHOpenWithDialog`（UTF-16，IPC 先返回）；均不写文件 |
| 回收站 | `recycle_stats/list/sync/sync_status/sync_cancel/restore/purge/empty` | 索引只是缓存，Shell 为准；清空按 `EmptyOutcome` 五态收口，取消/未核实不得当成功 |
| 手机文件 | `mobile_file_list/offer/delete/reveal/open_inbox/import_shelf/thumbnail` | 文件本体在 `data_dir/mobile_files` |
| 暂存架 | `shelf_add_paths`、`shelf_paste_current`、`shelf_move_items`、`shelf_copy_to`、`shelf_drop_to_directory` 等 | 引用/托管两种模式 |

### 1.3 现有安全边界（不可破坏）

1. 只接受绝对路径；`normalize_lexical` 处理 verbatim/UNC/`.`/`..`，盘符与 UNC server/share
   为不可越过基底；设备路径 `\\.\` 拒绝。
2. `real_path` 防 junction/symlink 绕过保护目录；`is_under` 分量边界比较。
3. 受保护目录（应用数据目录）拒绝删除/移动/复制的源或目标。
4. 删除默认回收站；永久删除独立命令语义，重解析点不跟随，深度 64/总量 20 万上限。
5. 目录复制/移动有界递归；父目录优先去重；自引用/子目录投递拒绝；跨卷回退复制+删除。
6. 冲突策略必须显式给定，绝不静默覆盖；报告逐条 ok/failed/skipped/partial。
7. 文件剪贴板是 TaskDock 内部状态，不写系统剪贴板；外部 OS 拖入恒复制。读取方向唯一例外
   （2026-11-29 专项）：用户主动粘贴时经 `clipboard_read_files_for_paste` 只读当前 CF_HDROP
   文件列表与序列号，不注册事件、不轮询；复制/剪切时刻可经 `clipboard_sequence_now` 只取
   `GetClipboardSequenceNumber` 元数据。两个接口都不记录路径到日志/事件。
8. 预览只读；文本最多 2 MiB；二进制拒绝；媒体 token 有界并显式释放。
9. 诊断/事件不记录文件正文、完整路径列表或用户敏感内容（报告只给 label/计数/错误码）。

---

## 2. 目标架构

### 2.1 原则

1. **不推倒重来**：保留现有布局树、dirCache、fsops、recycle、shelf、mobile_sync。
2. **新增薄 facade，不造第二套实现**：`FileWorkspaceService` 组合既有模块，UI 只依赖 facade；
   高风险 mutation 不得再从组件直接调用 `bridge`。
3. **唯一状态源**：运行中的文件任务以 Rust `JobRegistry` 为准；前端 `fileJobs` 只做订阅与视图。
   收藏/集合/标签/自动化等持久化数据以 SQLite 为准；Store 只缓存。
4. **所有高风险操作走预演**：delete/move/overwrite/archive/automation 必须先
   `previewFileOperation`（或明确豁免并记录原因）。
5. **可取消、有上限、可回收**：搜索/扫描/自动化/传输都有取消、预算、终态清理。

### 2.2 目标模块图

```
src/components/files/
  FilePane / FileList / FilesWorkspacePanel（保留）
  FileToolbar / FileBreadcrumb / FileSearchBar / FileFilterPanel   （可从 FilePane 拆出）
  FileDetailsPanel（新） / FileOperationQueue（现有 OperationQueueBar）
  FileOperationPreviewDialog（新） / FileContextMenu（可从 FilePane 抽出）
        │
        ▼
src/lib/filesWorkspace/
  service.ts                 facade：navigation/selection/clipboard/ops/search/filter/
                             favorites/collections/tags/archive/automation/transfer
  navigation.ts             （新）每标签历史与路径输入
  selection.ts              （新）选择 facade + marquee 适配
  clipboard.ts              （新）FileClipboardPayload、TTL、源窗格
  operations.ts             （新）fsops 任务 wrapper、重试/暂停/恢复
  operationPreview.ts       （新）计划、冲突、无权限、重复、字节统计
  operationHistory.ts       （新）撤销/重做与可逆判定
  search.ts                 （新）搜索会话与范围
  filters.ts                （新）统一 FileFilter 模型与预设
  favorites.ts              （新）收藏/分组/排序
  collections.ts            （新）收藏集
  tags.ts                   （新）TaskDock 文件标签
  archive.ts                （新）压缩/解压 IPC wrapper
  automation.ts             （新）规则 CRUD/预演/执行/日志
  deviceTransfer.ts         （新）配对设备/传输状态
  activity.ts               （新）TaskDock 观测时间线
  relations.ts              （新）文件关系（白名单解析器）
  （现有模块保持不变，按需被 facade 调用）
        │
        ▼
src/store/useFilesWorkspaceStore.ts（唯一 Store；新增字段见 §3）
        │
        ▼
src/lib/bridge.ts（新增命令；既有命令签名不变）
        │
        ▼
src-tauri/src/
  file_workspace/           + plan.rs（预演）/ metadata.rs / activity.rs / archive/（或独立模块）
  fsops/                    + 字节进度、速度、ETA、当前项、pause/resume/retry、compress/extract
  recycle/                  不变（仅复用）
  shelf/                    不变（仅复用）
  mobile_sync/              不变（仅复用）
  db/mod.rs                 MIGRATIONS 末尾追加新表（不修改已发布迁移）
```

### 2.3 已实现与目标结构的边界（r9 校准，防止第二套实现）

> §2.2 的「目标模块图」是**长期目标**，不是本轮的开工清单。下表把每个目标模块映射到
> 它**当前的唯一实现**；在本轮及后续轮次里，扩展一律落在既有模块内，禁止按目标图
> 另起一套平行实现。目标文件只有在既有模块被证明不够用、且拆分收益明确时才创建。

| 目标模块（§2.2 标「新」） | 当前唯一实现（事实） | 边界约定 |
|---|---|---|
| `plan.rs`（操作预演） | `src-tauri/src/file_workspace/mod.rs` 的 `measure_tree` / `preview_transfer` | 预演只有一个实现。`plan.rs` 拆分仅在预演逻辑增长到 mod.rs 无法承载时评估；拆分前必须证明收益（测试隔离/编译时间），且移动而非复制 |
| `clipboard.ts`（文件剪贴板） | `src/lib/filesWorkspace/interactions.ts` 的 `fwClipboard`（`getFwClipboard / setFwClipboard / clearFwClipboard / hasFwClipboardItems / getFwClipboardOperation` + r9 新增 `subscribeFwClipboard`） | 剪贴板权威数据源只有 interactions.ts 模块级单例；**Store 不新增 `clipboard` 字段**（§3.2 的对应目标项作废）。订阅经 `useSyncExternalStore`（`useFwClipboard`），不在 Hook 内复制状态 |
| `operations.ts`（操作队列） | `operationQueue.ts`（前端会话视图 + 单并发槽）+ `fileJobs.ts`（`fsops` 订阅）+ `operationProgress.ts`（字节进度/速度/ETA）+ `OperationQueueBar.tsx`（唯一 UI） | 任务队列只有一个：Rust `fsops::JobRegistry` 为权威，前端只订阅与展示；字节进度只读 `bytesDone/bytesTotal` 派生，无字节总量时不得伪造 |
| `search.ts`（搜索会话） | `workspaceSearch.ts`（多目录/大小/隐藏/深度/条目/结果上限、AbortSignal、`complete` 四态）+ `fileSearchSession.ts`（统一会话控制器）+ `WorkspaceSearchDialog.tsx` | 搜索引擎只有一个。W1 已落 `start/cancel/status` 控制器（代际丢弃旧结果）；后续 facade 必须包 `workspaceSearch` 而非重写扫描 |
| `selection.ts`（选择 facade） | Store `selection: Record<paneId, PaneSelection>` + `marqueeSelection.ts` | facade 只允许薄封装既有 Store action，不复制状态 |

**r9 实际改动**（对应上表）：只扩展 `interactions.ts`（剪贴板订阅）与
`file_workspace/mod.rs`（预演完整性），未创建任何新模块、未新增 Store 字段、
未新增 IPC 命令、未动数据库。

### 2.4 `FileWorkspaceService` 边界

- 只做**编排与类型收敛**，不持有 React 状态，不直接操作 DOM。
- 方法按域分组；UI 可以只导入需要的子模块，但跨域业务流程（如「暂存→预演→执行→历史」）
  必须走 facade，避免组件各自拼 IPC。
- 只读动作（列目录、统计、预览 URL）可继续由 `dirCache` / 组件调用 bridge；**写操作**
  （copy/move/delete/rename/archive/automation/tag/collection）必须经 facade。
- facade 不吞错：返回 `Result` 风格（`{ ok, report, error }`）或抛出已分类错误，由 UI 显示。
- 不在 facade 内做 `setTimeout` 重试；取消/超时由底层任务或显式 AbortController 承担。

### 2.5 双剪贴板互通、跨视图滚动与网格卡片（2026-11-29 专项设计）

#### 2.5.1 双剪贴板关系与统一粘贴入口（FW-FILE-005）

**关系**：文件工作区内部剪贴板（`fwClipboard`，`interactions.ts` 模块单例）与 Windows 系统文件
剪贴板（`ClipboardPayload::Files → CF_HDROP`）是两个独立事实源。内部剪贴板只服务应用内
复制/剪切（不写系统剪贴板）；智能剪贴板「复制为文件」与外部程序写入系统剪贴板。
两者不合并、不互相覆盖；文件工作区粘贴时做**最近写入来源决策**。

**新增 IPC（严格受限，`commands/clipboard.rs` 薄壳 + `lib.rs` 注册）**：

| 命令 | 输入 | 输出 | 边界 |
|---|---|---|---|
| `clipboard_sequence_now` | 无 | `u32` | 只读 `GetClipboardSequenceNumber`，不读内容；Ctrl+C/X 记录元数据用 |
| `clipboard_read_files_for_paste` | 无 | `{ sequence: u32, files: string[] } \| null` | 复用 `platform::read_clipboard` + `parse_hdrop`；仅当前载荷为 Files 时返回；用户主动粘贴时调用；无事件、无轮询、无路径日志 |

**来源决策算法**（`resolvePasteSource(targetDir)`，面板层唯一粘贴执行入口）：

```
内部 fwClipboard 非空 且 当前序列号 == fwClipboard.sysSeqAtSet → 内部来源（copy/cut 语义原样）
内部 fwClipboard 非空 且 序列号已变：
    系统当前为 CF_HDROP → 系统来源（恒复制语义）
    系统非文件载荷     → 回落内部来源
内部为空：系统为 CF_HDROP → 系统来源；否则 → 无可粘贴（不 preventDefault）
```

- 已知窄窗口竞态：`sysSeqAtSet` 在复制后、外部程序紧接着改写系统剪贴板的瞬间可能取到
  新序列号，导致一次「内部优先」误判；影响为多按一次 Ctrl+V，可接受并在此登记。
- 系统来源恒为复制语义：首版不读 Preferred DropEffect，不解释为移动；
  内部 cut 的「成功项清理」只作用于内部载荷。
- 执行统一收敛：`filterTransferablePaths → detectTransferConflicts → needsRecursivePreview →
  requestTransfer → applyFileDrop → fsCopyJobStart/fsMoveJobStart → finishFileJob`；
  不新增第二套复制/移动 IPC。CF_HDROP 路径仍受既有安全边界约束（绝对路径、受保护目录、
  自引用拒绝）；超过 fsops 批量上限时如实报错，不静默截断。
- `clipboard_probe`（能力探测、受授权门禁）与 `shelf_paste_current`（暂存架业务）不复用为
  粘贴接口。
- 2026-11-29 实现落点：薄壳命令在 `commands/clipboard.rs`（`clipboard_read_files_for_paste`
  复用 `platform::read_clipboard(false)`，仅 `KIND_FILES` 载荷返回 `{sequence, files}`）；
  决策入口是面板 `resolvePasteSource(targetDir)`（requestTransfer 前置，全来源统一收敛）。
  Ctrl+V 的 `preventDefault` 是同步决策：仅内部剪贴板非空时拦截；纯系统来源为异步探测，
  不拦截默认行为（无载荷时两者皆无操作）。右键菜单粘贴可用性按「内部非空 ∨ 系统探测
  未确认无文件」乐观判定，探测只在菜单打开瞬间执行一次（无轮询）。已知窄窗口竞态
  （复制瞬间取到新序列号）维持上文登记，多按一次 Ctrl+V 可恢复。

**粘贴目标解析**：空白右键=当前目录；文件夹右键「粘贴到此文件夹」=该文件夹完整路径；
Ctrl+V=恰好选中一个文件夹时该文件夹，否则 `tab.path`；键盘处理器只在实际存在可粘贴载荷时
`preventDefault`，且忽略来自可编辑目标（重命名输入等）的按键。

#### 2.5.2 滚动锚点跨视图恢复（FW-WORKSPACE-002）

- 锚点定义统一：`anchorOffset` = 锚点行顶到视口顶的像素偏移，**不含**列表吸顶表头
  （`LIST_HEAD_H`）与内容顶部留白（`TOP_PAD`，2026-11-29 验收补充）；列表与网格同一口径，
  恢复时 `scrollTop = row * rowH(新视图) + offset + headOffset + TOP_PAD`（网格 headOffset=0）。
- 跨视图恢复：移除 `saved.viewMode === viewMode` 匹配条件；列表↔网格、网格三档、列数变化
  都按同一文件重新换算；`PersistedScrollAnchor.viewMode` 保留只写不比对（版本 1 兼容不变）。
- 锚点定位改为「名称→索引」Map（O(1)），修复 `findAnchorIndex` 在文件夹优先/日期/大小/类型
  排序下二分失配的问题；锚点缺失（删除/筛选）时按当前排序取最近邻（候选索引钳制到界内）。
- `restoredRef` 重置条件：会话键、viewMode、gridSize、entries 代际（目录签名）任一变化；
  几何未就绪（网格字体/列宽未测得）时延迟一帧重试，不落回顶部。
- 会话缓存（`scrollCache`）与持久化锚点同一套换算函数，避免两套口径。

#### 2.5.3 网格卡片几何与视觉规范（P1）

- `GRID_METRICS`（`FileList.tsx`）是唯一几何事实源：`width/height/gap/thumb/docThumb/folderThumb/icon/fontSize`
  全部随三档切换；卡片视觉只允许消费这些值 + 语义 Token，不在 CSS 里另立尺寸。
- 卡片结构：普通文档 = 紧凑类型图标 + 两行文件名 + 明确边界卡片；文件夹 = 固定较大视觉区域 +
  突出的文件夹图形 + 适度强调色底（语义 Token 的容器色，非硬编码 hex）；图片/视频 = 真实缩略图
  为主体；音频 = 类型图标 + 类别视觉。
- 六态：default / hover / selected / focus-visible / cut（`is-cut` 沿用）/ drop-target；
  全部用全局 hover/selected/focus 语义色，不建独立色板；暗色主题必须过。
- 命中与虚拟化：卡片边界变化必须同步 `GRID_METRICS` 的行高/列数换算、框选命中、拖拽命中、
  滚动总高与锚点换算；不允许 CSS 视觉尺寸与几何事实源分叉。
- 左右对称（2026-11-29 验收补充）：列数按容器宽取整后，余数由 `gridLayout()` 对半分到行的
  左右内边距（floor 差 ≤1px 落在一侧），不再全部落在右侧；首列起点 `gridPaddingX` 与行内联
  padding 同源于该函数，框选命中共用同一结果；CSS 不另写水平内边距
  （`.fw-body` 的 `var(--space-1-5)` 与 `BODY_PAD_X=6` 互为镜像，改动需两处同步）。
- 顶部留白（2026-11-29 验收补充）：`TOP_PAD=12` 与 `BOTTOM_PAD=14` 成对计入虚拟化换算——
  内容总高、可见行范围、锚点恢复、框选内容 y 坐标（`toMarqueeContentPoint` 传入
  `scrollTop - TOP_PAD`）全部同源，scrollTop=0 时首行视觉起点下移，不贴工具栏/表头。
- 行/卡片悬停删除（2026-11-29 验收补充）：列表行右带预留 28px（`--space-7`，行与表头同步收缩
  保列对齐）、卡片右上角绝对定位；hover-reveal + `:focus-visible` 常显；pointerdown/双击
  stopPropagation 不破坏选择/框选/拖拽；点击只回调条目，确认对话框与
  `fsDeleteJobStart(paths,false,…)` 链路由 FilePane 统一执行。

#### 2.5.4 垃圾桶拖放目标职责（P1）

- `TrashDropTarget` 职责收窄为「拖放删除落点」：外层 44–48px 独立视觉容器、图标 20–24px、
  armed/over 两级强调；位置靠近「文件/回收站」导航。点击打开回收站的职责归还 Tabs 导航
  （组件不再挂 `onClick` 导航）；键盘用户经 Tabs 进回收站，组件提供 `data-tip` 与
  拖放状态语义。
- 删除执行不变：落点由面板统一出口 `recycleDroppedFiles() → fsDeleteJobStart(paths, false, …)`
  走回收站；取消不删除、部分失败保留并反馈；右键删除与 Delete 键路径不受影响。
- 命中区与视觉边界一致（不再依赖 +6px 隐形外扩作为主要命中手段，外扩 ≤4px 仅作容差）；
  极窄窗格不溢出工具栏。

#### 2.5.5 工具栏入口去重（P1）

- 宽窗格：分段（列表/网格）+ 密度菜单（仅网格）+ 排序菜单（仅网格）；不渲染综合设置菜单。
- 窄窗格（≤620px）：分段切换保留，密度/排序等收进综合设置菜单。
- 实现要点：`.fw-icon-btn.fw-narrow-view-trigger` 提高特异性压制通用按钮样式；
  禁止用加载顺序依赖修复层叠；层叠结果用真实浏览器 `getComputedStyle` 断言
  （jsdom 不算层叠，不能作为通过依据）。

#### 2.5.6 系统剪贴板文件导出（FW-CLIP-002）

**定位**：工作区条目的「复制到系统剪贴板」是**单向导出**，与内部 `fwClipboard`、系统→工作区
的 `FW-FILE-005` 读取方向互不影响；不写 CUT 标记，不改 `Ctrl+C` / `Ctrl+X` 语义。

**真实调用链**：

```
FilePane.menuItems（仅 Windows 宿主展示该入口）
  → systemFileClipboard.exportPathsToSystemClipboard(paths)
  → invoke fs_copy_paths_to_system_clipboard({ paths })
  → commands/file_workspace.rs：supports_file_export() 早退 / protected_dirs 快照 /
     current_sequence() 快照
  → file_workspace::clipboard_export::dispatch(slot, EXPORT_DEADLINE, work)
  → 原生线程内 export_paths：绝对路径 → 受保护目录及父目录 → 存在性 → 数量上限 → 去重
  → platform::write_guarded_notifying(Files, WriteGuard::Sequence(before)) → 真实 CF_HDROP
```

**单任务执行槽**：`ExportSlot` 由进程内 `OnceLock<Arc<ExportSlot>>` 持有，`try_reserve()` 非阻塞
占用；凭证随原生线程栈持有，**只有原生工作返回（含 panic 展开）才释放**。等待超时只放弃调用方
等待，不取消工作、不释放槽；超时后再次请求得到 `busy`，绝不启动第二个重复任务。

**调用方截止**：`EXPORT_DEADLINE = 6s`（在 `spawn_blocking` 内 `recv_timeout` 等待）。这是
**等待上限**而非取消语义：超时后原生写入可能稍后完成，UI 不得假定剪贴板已更新。

**状态契约**（序列化字段 `status`）：

| status | 含义 |
|---|---|
| `written` | 已写入 CF_HDROP；`copied` 为平台实际写入数量，`copied < requested` 是部分成功，不得报完成 |
| `empty` / `tooMany` / `invalidPath` / `unavailablePath` / `protectedPath` | 校验期拒绝，未触达平台、未改剪贴板 |
| `changed` | 写入期间序列号变化（用户复制了新内容），本次没有覆盖 |
| `busy` | 已有原生任务占槽；本次没有启动第二个任务 |
| `timeout` | 调用方等待超限；原生任务仍在执行并持续占槽 |
| `unsupported` | 当前平台无 CF_HDROP 写入能力 |
| `writeFailed` | 写入失败 / 剪贴板被其他程序占用 / 内容无法验证；辅助文本格式不算成功 |

`busy`、`timeout`、`unsupported`、`writeFailed` 是四个不同事实，前端分别映射文案，不合并为
一个「失败」；中英文文案保持一致。

**平台能力**：`platform::supports_file_export()`（Windows `true`，非 Windows `false`）。前端另按
宿主平台隐藏入口（`supportsExplorerFileExport()`）；两层各守一侧、互不替代，非 Windows 仍返回
`unsupported`。

**安全边界**：路径在原生任务内重新校验；拒绝把包含应用数据目录的父目录交给 Explorer；不记录
路径内容；调用前快照序列号，写入期间用户复制其他内容即取消，不覆盖用户新内容。

---

## 3. 数据模型

### 3.1 前端核心类型（目标）

```ts
type FileClipboardPayload = {
  operation: "copy" | "cut";
  items: string[];              // 规范化绝对路径
  sourcePaneId?: string;
  createdAt: number;
};

type FileOperationProgress = {
  operationId: string;
  status: "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  totalItems: number;
  completedItems: number;
  totalBytes: number;
  completedBytes: number;
  speedBytesPerSecond: number;
  estimatedRemainingMs?: number;
  currentItem?: string;         // 仅展示名，不写完整路径到事件
  error?: { code: string; message: string; retryable: boolean };
};

type FileOperationPreview = {
  id: string;
  effect: "copy" | "move" | "delete" | "archive" | "extract";
  itemsToProcess: number;
  bytesToProcess: number;
  conflicts: FileConflict[];
  inaccessible: string[];
  duplicates: string[];
  overwrittenItems: string[];
  warnings: { code: string; message: string }[];
};

type FileOperationHistory = {
  id: string;
  operation: "copy" | "move" | "rename" | "delete" | "archive" | "extract";
  sourceItems: string[];
  targetPath?: string;
  timestamp: number;
  reversible: boolean;
  inverse?: { operation: string; items: unknown };
};

type WorkspaceFolderState = {
  id: string;
  path: string;
  label: string;
  role?: "source" | "assets" | "documents" | "build" | "export" | "reference" | "cache" | "custom";
  viewMode: "list" | "grid";
  sortField: "name" | "modified" | "type" | "size";
  sortAsc: boolean;
  filter: FileFilter;
  // r9 校准：选择状态属于窗格（Store `selection: Record<paneId, PaneSelection>`），
  // 这里不再重复维护 selectedItems——两处并存必然漂移。
  // Phase 1B 决策：只持久化 path/viewMode/sort/filter + 滚动锚点；selectedItems 保持会话态。
  // 滚动锚点存 `{anchorName, anchorOffset, viewMode}`，不存绝对 scrollTop，避免条目变化后错位。
};

type FileFilter = {
  kinds: string[];
  extensions: string[];
  minSize?: number;
  maxSize?: number;
  modifiedAfter?: number;
  modifiedBefore?: number;
  name?: string;
  includeHidden: boolean;
  includeFolders: boolean;
};

type FileSearchQuery = {
  text?: string;
  extensions?: string[];
  types?: string[];
  minSize?: number;
  maxSize?: number;
  modifiedAfter?: number;
  modifiedBefore?: number;
  includeHidden?: boolean;
  scope: "pane" | "workspace" | "project" | "favorites";
  maxDepth?: number;
  maxResults?: number;
  maxDirs?: number;
};
```

### 3.2 Store 扩展（不建第二个 Store）

在 `FilesWorkspaceState` 追加（按需分阶段）：

```ts
// r9 校准：clipboard 字段目标作废——剪贴板唯一权威在 interactions.ts（见 §2.3），
// 组件经 useFwClipboard 订阅，不在 Store 里复制一份状态。
favorites: FavoriteItem[];
favoriteGroups: FavoriteGroup[];
recentPaths: RecentPath[];              // 与现有 recentDirs 迁移对齐
filters: Record<string, FileFilter>;    // 按 tabId
filterPresets: FileFilterPreset[];
workspaceFolders: WorkspaceFolderState[];
collections: FileCollection[];
tags: Record<string, string[]>;          // 只做缓存，持久化在 DB
searches: FileSearchSession[];           // 只保留活跃/最近会话
operations: FileOperationProgress[];     // 视图缓存，权威在 Rust JobRegistry
operationHistory: FileOperationHistory[];// 只读历史缓存
deviceTransfers: DeviceFileTransfer[];
automations: FileAutomation[];
```

- 现有 `pinnedDirs` **迁移**为 `favorites(kind="folder")`；迁移后不再并行维护两套。
  `pinnedDirs`/`recentDirs` 当前已有持久化实现（`file_workspace_layouts` 的 states 内）——
  收藏功能落地时若改存 SQLite，**必须先给出**：迁移脚本（旧键→新表）、回滚路径（旧版本
  读不到新表时的降级）、兼容窗口（两版共存期谁为准）与数据验证（迁移前后条目数/顺序
  校验）；未满足这四项不得迁移，禁止把现有持久化直接搬走。
- `selection` 保持现有 `Record<paneId, {paths, anchor}>`；不复制到新字段。
- 运行中任务不放入 Store 持久化；刷新/重启后以 `fs_job_status` 查询，进程退出即丢失（如实）。

### 3.3 SQLite 表（新增，全部追加迁移）

> 命名暂定，落地前在 `db/mod.rs` 末尾追加并登记 `BACKUP_TABLES`；路径键统一
> `COLLATE NOCASE` 并保存规范化绝对路径；不存文件正文。

| 表 | 用途 | 关键字段 |
|---|---|---|
| `file_workspace_folders` | 工作区目录注册 | `id, path, label, role, sort_order, created_at` |
| `file_favorites` | 收藏（文件/目录） | `id, path_key, kind, name, group_id, sort_order, created_at` |
| `file_favorite_groups` | 收藏分组 | `id, name, sort_order` |
| `file_recent_paths` | 最近访问 | `path_key, kind, last_used_at`（有界清理） |
| `file_filter_presets` | 筛选预设 | `id, name, filter_json, sort_json, created_at` |
| `file_tags` | TaskDock 文件标签 | `path_key, tag, color, created_at, updated_at` |
| `file_collections` | 虚拟收藏集 | `id, name, created_at` |
| `file_collection_items` | 集合条目 | `collection_id, path_key, added_at`，唯一键 |
| `file_operation_history` | 可撤销操作 | `id, operation, source_json, target_path, reversible, inverse_json, created_at` |
| `file_activity_events` | TaskDock 观测时间线 | `id, path_key, kind, operation_id, at`（有界） |
| `file_automations` | 自动化规则 | `id, name, enabled, trigger_json, conditions_json, actions_json, last_run_at` |
| `file_automation_logs` | 自动化日志 | `id, automation_id, status, detail, at` |
| `project_folders` | 项目多目录 | `project_id, folder_id, path, role, sort_order` |
| `file_relations` | 可靠解析的文件关系 | `from_path, to_path, kind, parser, confidence, updated_at` |

- 回收站继续使用 `recycle_index/recycle_volume_state/recycle_restored_metadata`（已存在）。
- 手机文件继续使用 `mobile_files`（已存在）。
- 暂存架继续使用 `shelf_items/shelf_groups/shelf_task_links`（已存在）。
- 布局**不**迁入 DB：继续使用设置键 `file_workspace_layouts`（公开契约）。

#### 3.3.1 分表决策（2026-11-27 已定）

`file_workspace_folders` 与 `project_folders` **分表**，不采用「单表 + nullable project_id」：

- `file_workspace_folders`：用户级目录注册表，跨项目存活；字段 `id, path, label, role,
  sort_order, created_at`；`path TEXT NOT NULL COLLATE NOCASE UNIQUE`，规范化绝对路径；
  删除项目不影响本表。
- `project_folders`：项目级多目录绑定；`project_id TEXT NOT NULL REFERENCES
  workspace_projects(id) ON DELETE CASCADE`；`path TEXT NOT NULL COLLATE NOCASE`，
  `UNIQUE(project_id, path)`；`role` 限定 `source|assets|documents|build|export|reference|cache|custom`；
  `folder_id` 仅作**可选软引用**（可为 NULL、不建外键、不参与权限判定），路径本身才是事实源。
- 两表共享同一套路径规范化与 `COLLATE NOCASE` 语义；不共享行、不做级联删除。
- 只追加迁移，两表都登记 `BACKUP_TABLES`（`restore_order` 先 `file_workspace_folders` 后
  `project_folders`，后者 `depends_on` 前者仅在需要软引用时声明）。
- 现有 `pinnedDirs/recentDirs` 继续留在 `file_workspace_layouts`，Phase 1B 不迁移；迁移随
  FAV-001（P1）单独评估，必须先给迁移脚本、回滚路径、兼容窗口、条目数/顺序校验。
- 项目模块所有权：`project_folders` 的 UI/CRUD 归项目模块；Phase 1B 只做最小
  bind/unbind/list API 作为 `FW-SEARCH-001` 依赖切片。用户已批准纳入（2026-11-27），
  项目模块 Owner 确认前只落 API 与契约，不把项目目录接进文件工作区侧栏。
- 共享类型冻结在 `src/lib/filesWorkspace/contracts.ts`（`WorkspaceFolder` / `ProjectFolderBinding`），
  后端 JSON 字段与 TypeScript 一一对应。

**命令签名（W0 冻结，W1 实现）**

| 命令 | 参数（camelCase） | 返回 |
|---|---|---|
| `file_workspace_folders_list` | 无 | `WorkspaceFolder[]` |
| `file_workspace_folder_add` | `path, label?, role?` | `WorkspaceFolder` |
| `file_workspace_folder_update` | `id, patch{label?,role?,sortOrder?}` | `WorkspaceFolder` |
| `file_workspace_folder_remove` | `id` | `void` |
| `project_folders_list` | `projectId` | `ProjectFolderBinding[]` |
| `project_folder_bind` | `projectId, path, role?, folderId?` | `ProjectFolderBinding` |
| `project_folder_unbind` | `projectId, path` | `void` |

路径写入前统一规范化并拒绝相对路径；`project_folder_bind` 不因 `folderId` 不存在而失败
（软引用只做提示），但 `projectId` 必须存在。所有删除只删本表行，不碰磁盘目录。

**W1 落地（2026-11-27）**：迁移 111 建两表；Rust 命令在
`src-tauri/src/commands/file_workspace_folders.rs`，前端包装在 `bridge.ts`；
两表已登记 `EXTENDED_TABLES` / `BACKUP_TABLES`（恢复顺序 437 → 438）。
Store 与 `WorkspaceFoldersDialog` 已接（登记/角色/打开/移除/状态），
`project_folders` 的完整 CRUD 仍归项目模块，尚未接侧栏。

---

## 4. 函数级实现清单

> 标注：`现有` = 已有函数/模块；`新增` = 本轮计划新增；`扩展` = 在现有函数上追加参数/分支。
> 文件路径以当前仓库为准，新增文件在落地时创建。

### 4.1 导航与选择

| 目标函数 | 实现位置 | 方式 |
|---|---|---|
| `getPanePath(paneId)` | `lib/filesWorkspace/navigation.ts` | 新增（读 Store） |
| `setPanePathInput / commitPanePathInput / cancelPanePathInput` | 同上 + `FilePane.tsx` | 新增（把组件内 `pathEdit` 上移） |
| `navigatePaneToPath / Back / Forward / Up` | `navigation.ts` | 新增（包 `store.navigate/openInPane`） |
| `getPaneNavigationHistory / clearPaneNavigationHistory` | `navigation.ts` | 新增 |
| `canNavigateBack/Forward/Up` | `navigation.ts` | 新增 |
| `getSelectedItems / setSelectedItems / add / remove / clear / selectAll` | `lib/filesWorkspace/selection.ts` | 新增（薄封装 Store） |
| `begin/update/commit/cancelMarqueeSelection` | `selection.ts` + `marqueeSelection.ts` | 扩展 facade |
| `openInPane / navigate / splitPane / ...` | `useFilesWorkspaceStore.ts:195-278` | 现有 |

### 4.2 文件剪贴板与操作

| 目标函数 | 实现位置 | 方式 |
|---|---|---|
| `getFileClipboard / setFileClipboard / clearFileClipboard / hasClipboardItems / getClipboardOperation` | `lib/filesWorkspace/interactions.ts` | **已实现**（`getFwClipboard` 等，见 §2.3；clipboard.ts 目标作废） |
| `subscribeFwClipboard` / `useFwClipboard` | `lib/filesWorkspace/interactions.ts` | r9 新增（订阅 + `useSyncExternalStore`，不复制状态） |
| `copySelectedFiles / cutSelectedFiles` | `clipboard.ts` + `FilesWorkspacePanel.tsx` | 新增 |
| `canPasteFiles / pasteFiles` | `clipboard.ts` + `transfer.ts` | 新增 |
| `resolvePasteSource(targetDir)` | `FilesWorkspacePanel.tsx`（粘贴唯一执行入口） | 2026-11-29 新增：双来源决策（内部/系统 + 序列号），统一走 `requestTransfer/applyFileDrop` |
| `clipboardSequenceNow / clipboardReadFilesForPaste` | `bridge.ts` + Rust `commands/clipboard.rs`（复用 `platform::current_sequence/read_clipboard/parse_hdrop`） | 2026-11-29 新增：受限只读接口，仅用户主动操作时调用 |
| `enqueueFileOperation / startFileOperation` | `lib/filesWorkspace/operations.ts` | 新增（包 `fileJobs.ts` / bridge） |
| `pauseFileOperation / resumeFileOperation` | `operations.ts` + Rust `fsops` | 新增（后端能力） |
| `cancelFileOperation / retryFileOperation` | `operations.ts` | 扩展（现有 cancel） |
| `getFileOperation / getFileOperations` | `operations.ts` | 新增 |
| `previewFileOperation / confirm / cancelPreview` | `lib/filesWorkspace/operationPreview.ts` + Rust `file_workspace/mod.rs`（`preview_transfer`；plan.rs 拆分见 §2.3） | 已实现（r9 补完整性门禁） |
| `resolveFileConflict / resolveAllFileConflicts` | `operationPreview.ts` / `operations.ts` | 新增（后端 conflict 策略扩展） |
| `fs_undo_delete_job_start` | `bridge.ts` + Rust `fsops/undo_delete.rs` | 会话内撤销回收站删除 |
| 文件移动与重命名撤销、文件重做 | 计划中的文件操作历史 | 待实现 |
| `fsCopyPaths / fsMovePaths / fsDeletePaths` | `bridge.ts:5830-5838` | 现有（保留兼容） |
| `fsCopyJobStart / fsMoveJobStart / fsDeleteJobStart / fsJobStatus / fsJobCancel / fsJobReport` | `bridge.ts:6056-6080` | 现有（扩展字段） |

当前的删除撤销调用 `fs_undo_delete_job_start(jobId)`，返回既有还原任务快照。普通删除任务在进程内保留最多 500 项的文件身份凭证，成功项均有凭证时通过可选的 `canUndoDelete` 字段开放入口。撤销核对原始路径、删除时间和 Windows 卷及文件标识，仅将唯一匹配项登记回现有索引，随后按同名跳过策略派发还原任务。目录菜单和 Ctrl+Z 共用该流程。记录随任务历史淘汰，冲突项可在回收站继续处理。接口向后兼容，沿用既有回收站索引表。

### 4.3 搜索、筛选、信息与预览

| 目标函数 | 实现位置 | 方式 |
|---|---|---|
| `searchFiles / searchPaneFiles / searchWorkspaceFiles / searchProjectFiles` | `lib/filesWorkspace/search.ts` | 新增（包 `workspaceSearch.ts:94`） |
| `startFileSearch / updateFileSearch / cancelFileSearch / getFileSearchStatus / getFileSearchResults` | `search.ts` | 新增（会话 + AbortController） |
| `setPaneFileFilter / clearPaneFileFilter / getPaneFileFilter` | `lib/filesWorkspace/filters.ts` | 新增（兼容 `FolderTab.filter`） |
| `saveFileFilterPreset / update / delete / apply` | `filters.ts` + DB | 新增 |
| `getFileMetadata / getSelectionMetadata` | `lib/filesWorkspace/metadata.ts` + Rust `fs_stat` | 扩展（访问时间/属性/多选聚合） |
| `canPreviewFile / getFilePreview / openFilePreview / closeFilePreview` | `QuickPreviewDialog.tsx` + `preview.ts` | 新增 facade（现有类型扩展） |
| `getFileTags / setFileTags / addFileTag / removeFileTag` | `tags.ts` + DB | 新增 |
| `createFileCollection / ...` | `collections.ts` + DB | 新增 |

### 4.4 工作区、项目、暂存与设备

| 目标函数 | 实现位置 | 方式 |
|---|---|---|
| `addWorkspaceFolder / removeWorkspaceFolder / getWorkspaceFolders / updateWorkspaceFolder` | `favorites.ts` 或 `workspace.ts` + DB | 新增 |
| `searchAcrossWorkspace` | `search.ts` | 新增（复用现有 sources） |
| `collectFile(s) / removeCollectedFile / clearCollectedFiles / getCollectedFiles` | `collect.ts` | 新增（底层 `shelf_add_paths`） |
| `buildFileTransferPlan / preview / execute / cancel` | `collect.ts` + `operations.ts` | 新增 |
| `bindProjectFolder / unbindProjectFolder / getProjectFolders / getProjectFolderByRole` | Rust `commands/project_workspace.rs` + `project_folders` | 新增 |
| `getPairedDevices / sendFilesToDevice / getFileTransferStatus / pause / resume / cancel / retry` | `deviceTransfer.ts` + `mobile_sync` 扩展 | 新增 |

### 4.5 系统、压缩、自动化、历史

| 目标函数 | 实现位置 | 方式 |
|---|---|---|
| `openWithDefaultApp` | 复用 `fs_open` | 现有 |
| `openWithApp / openTerminalAtPath / showNativeFileProperties` | Rust `commands/system.rs` 或 `file_workspace.rs` | 新增 |
| `openInWindowsExplorer` | 复用 `fs_reveal` | 现有 |
| `createArchive / previewArchive / extractArchive / canExtractArchive` | Rust `archive/` + `archive.ts` | 新增（依赖授权） |
| `createFileAutomation / ... / getFileAutomationLogs` | `automation.ts` + Rust `automation/` | 新增 |
| `getFileActivityTimeline / getFileActivity` | `activity.ts` + Rust `file_workspace/activity.rs` | 新增 |
| `analyzeFileRelations / getFileDependents / getFileDependencies` | `relations.ts` + Rust | 新增（白名单解析器） |

### 4.6 Rust 扩展点

1. **`fsops`**：`JobSnapshot` 追加 `total_bytes/completed_bytes/speed_bps/eta_ms/current_item`；
   新增 `pause/resume` 状态与命令；新增 `kind=compress|extract`；`retry` 以失败项创建新任务，
   不复活旧任务。调度仍为固定 worker + 有界队列；暂停只能在条目边界生效。
2. **`file_workspace/plan.rs`（新）**：只读预演。输入计划（源、目标、效果、冲突策略），
   输出计数、字节、冲突/无权限/重复/覆盖与警告；统计使用 `fs_stat`/`fs_list_dir`，
   不复制内容；对目录递归设深度/条目上限，超限返回 `incomplete` 而不是假装完整。
   **r9 现状**：预演唯一实现在 `file_workspace/mod.rs` 的 `measure_tree` / `preview_transfer`
   （见 §2.3）；元数据读取失败已计入 `inaccessible` 并置 `complete=false`，`plan.rs` 拆分
   仅在收益证明后进行。
3. **`file_workspace/archive/`（2026-12-06 接入）**：ZIP 创建/预览/解压；路径穿越与 Windows
   名称校验、条目/单文件/总展开字节预算，重解析点不跟随；算法不进入 UI。
   现行任务与接口见 §28.3，ZIP 不另建队列或沿用未发布的覆盖策略。
4. **`file_workspace/activity.rs`（新）**：写 `file_activity_events`，只记录 TaskDock 自己发起
   的操作（copy/move/delete/rename/archive/transfer）；外部修改不伪造。
5. **`commands/`**：新命令薄壳，全部 `validate_abs_path` + 受保护目录校验；异步/阻塞线程
   与现有约定一致；在 `lib.rs` 注册。
6. **`db/mod.rs`**：末尾追加迁移；新表登记 `BACKUP_TABLES`/`EXTENDED_TABLES`；不改已发布迁移。
7. **`commands/clipboard.rs`（2026-11-29 专项）**：`clipboard_sequence_now` 与
   `clipboard_read_files_for_paste` 两个只读薄壳，复用 `platform::current_sequence`/
   `read_clipboard`/`parse_hdrop`，不新增 Win32 调用面；只允许用户主动粘贴路径调用，
   不注册事件与轮询；CF_HDROP 解析不得在 platform.rs 之外重写。

---

## 5. 事件与错误契约

- 任务进度：沿用 `recycle:job-progress`（事件名已公开），追加字段必须向后兼容；
  前端按 `jobId` 去重，终态后停止轮询。
- 搜索：前端 AbortController + 请求代际；后端单次 IPC 不可抢占，前端停止后续调度。
- 错误分类：沿用 `FS_OP_*` 稳定码（`fsOpFeedback.ts`）；新增 `FS_OP_PAUSED`、
  `FS_OP_CONFLICT`、`FS_OP_PREVIEW_INCOMPLETE`、`FS_OP_ARCHIVE_*` 时必须在前端映射。
- 不允许吞异常：IPC 失败必须进入 `fsOpFeedback` 或可见 toast；禁止只 `console.log`。

---

## 6. 性能与资源约束

1. 选择/框选：只遍历虚拟可见范围；不得 `mousemove → 全量遍历 → setState`。
2. 搜索：深度/目录/结果三重上限；连续输入只保留最后一个会话；取消后不再调度。
3. 任务：固定 worker + 有界队列；失败明细有界；终态任务按上限淘汰。
4. 预览：大图按需解码；文本≤2 MiB；媒体 token 有界并释放；50 次切换不泄漏。
5. 事件监听：每个功能一个订阅源，不在每个文件行上挂全局监听器。
6. 大目录：1000/5000/25000 三档回归；新增功能不得破坏现有虚拟化。
7. 自动化/关系分析：必须可取消、有预算、后台执行；不得在 UI 线程扫描磁盘。

---

## 7. 并行开发所有权（按任务规范 §35）

| 角色 | 范围 | 独占写入 |
|---|---|---|
| 主 Agent | 架构、Store、API 契约、集成、构建、最终验收 | `useFilesWorkspaceStore.ts`、`bridge.ts`、`persist.ts`、`docs/architecture`、`docs/acceptance` |
| Agent A | 导航、搜索、筛选、收藏 | `navigation.ts`、`search.ts`、`filters.ts`、`favorites.ts`（新增） |
| Agent B | 文件操作引擎 | `clipboard.ts`、`operations.ts`、`operationPreview.ts`、`operationHistory.ts`、Rust `fsops/file_workspace/plan.rs` |
| Agent C | 文件 UI | `FileToolbar/Breadcrumb/SearchBar/FilterPanel/DetailsPanel/ContextMenu/OperationQueue` 组件 |
| Agent D | 多目录与项目 | `workspace.ts`、`collect.ts`、`tags.ts`、`collections.ts`、`project_folders` |
| Agent E | 设备与智能 | `deviceTransfer.ts`、`automation.ts`、`activity.ts`、`relations.ts`、`archive.ts` |

共享枢纽文件（`FilePane.tsx`、`useFilesWorkspaceStore.ts`、`operations.ts`、`bridge.ts`、
`src-tauri/src/lib.rs`、`commands/mod.rs`、`db/mod.rs`、全局样式/locales）只能由唯一所有者
串行写入；其他 Agent 先读后提改动建议，不并行写。

---

## 8. 兼容性与迁移

- **布局设置键**：`file_workspace_layouts` 结构只追加可选字段；旧 states 归一化后可用。
- **pinnedDirs → favorites**：迁移时保留原路径与顺序；失败则保留旧字段只读，不丢数据。
- **recentDirs → recentPaths**：旧数组迁移为 `kind="dir"`；上限仍为 8，可配置。
- **DB**：只追加迁移；新表登记备份；旧版本回退需使用迁移前数据库副本（与既有约定一致）。
- **IPC**：既有命令签名不变；新增命令独立；`JobSnapshot` 只追加字段。
- **文件系统**：不移动/覆盖用户文件；删除默认回收站；标签/收藏/集合均为 TaskDock 元数据。
- **设备协议**：复用现有 TLS + SPKI 固定；不改配对二维码格式。

---

## 9. 风险与未决项（Phase 1 登记）

| 风险/未决项 | 影响 | 处理 |
|---|---|---|
| 共享工作树存在其他任务未提交改动 | 文件工作区文件可能被他人在途修改 | 开工前/交付前 `git status`；按文件所有权串行；不覆盖他人 diff |
| r7 结论为 PARTIAL，b09 正式构建全部失败 | 当前无可作为正式验收的安装包 | Phase 2 先走快照+构建，不在共享工作树打临时包冒充正式包 |
| `fs_stat` 访问时间语义（Windows 延迟更新） | FW-INFO-001 可能显示不准确 | 实现前用原生实验确认；必要时标注「最后访问时间仅供参考」 |
| ZIP 依赖引入 | 供应链/体积/安全 | 单独依赖授权；优先评估现有依赖或 Windows Shell 能力 |
| 撤销的可逆性 | 永久删除/外部修改不可逆 | 只对可证明可逆的操作提供撤销；其余明确置灰 |
| 自动化误伤 | 数据风险 | 强制预演 + 确认 + 日志 + 暂停；默认关闭 |
| 25k+ 大目录下新增筛选/搜索 | 性能回退 | 复用现有有界扫描；新增基准测试；不新增全量遍历 |
| 设备传输进度/暂停 | 移动端协议可能要扩展 | 先复用 `mobile_files` 状态；协议变更需移动端协同 |
| 多窗口并发写同一设置键 | 读-改-写竞态（既有已知限制） | 保持窗口内串行；跨窗口问题另行评估，不在本轮扩面 |
| `FilePane.tsx` 体量过大 | 并行冲突与维护成本 | 只做「按功能抽组件」的低风险拆分，不整文件重写 |

---

## 10. 本轮实现记录（2026-11-18，P0 批次 1）

本批只做低风险、可独立验证的 P0 缺口，未引入新依赖、未改数据库迁移。

### 10.1 导航与剪贴板

- `FilesWorkspacePanel.tsx`：新增 `Alt+Left / Alt+Right / Alt+Up`（活动窗格前进/后退/上一级），
  在布局撤销分支之前处理，输入框内不消费。
- `useFilesWorkspaceStore.ts`：新增 `clearRecentDirs()`；地址栏新增「路径历史」下拉
  （最近目录，可清除），复用 `recentDirs`，不新建第二套历史状态。
- `interactions.ts`：文件剪贴板升级为 `FwClipboardPayload`
  `{ mode, paths, sourcePaneId, createdAt }`；新增 `clearFwClipboard /
  hasFwClipboardItems / getFwClipboardOperation`；空路径等同清空。复制/剪切调用点带来源窗格。

### 10.2 文件详细信息

- Rust `FsStat` 追加 `accessed_ms` 与 `attributes: Vec<&'static str>`；新增
  `attribute_names()` 把 Windows 属性位转稳定代码（readonly/hidden/system/directory/
  archive/reparse/compressed/encrypted/offline/sparse/temporary/normal）。
- `bridge.ts` 同步 `FsStat` 类型；`FilePane.tsx` 属性对话框展示访问时间与属性；
  多选时选择条新增「选中项」摘要（数量/总大小/文件与文件夹/类型分布），只读现有条目，
  不额外发 IPC。

### 10.3 系统集成

- `commands/file_workspace.rs` 新增：
  - `fs_open_with`：调用官方 `SHOpenWithDialog`，`OPENASINFO` 使用 UTF-16 的
    `pcszFile/pcszClass`，flags 为 `OAIF_ALLOW_REGISTRATION | OAIF_EXEC`（`0x1 | 0x4`）。
    系统对话框是模态循环，会冻结 WebView 消息泵，因此命令先校验路径并立即返回 IPC；
    独立线程延迟约 800ms 后用 `AppHandle::run_on_main_thread` 投递到主线程执行。
    owner 优先取当前进程的前台窗口（工作台窗口常抢回前台），只有前台不属于本进程时才
    `ShowWindow(SW_RESTORE) + SetForegroundWindow` 还原发起窗口；Shell 只在调用方拥有
    可见前台窗口时激活真实选择器，否则只创建屏幕外 dummy；
  - `fs_show_properties`：常驻 STA 专用线程调用 `SHObjectProperties(SHOP_FILEPATH)`；
    线程以 10ms `recv_timeout` 循环消费任务并持续 `PeekMessage/Translate/Dispatch`，
    否则回复后停在阻塞 `recv` 会把属性页抽掉；
  - `fs_open_terminal`：优先 `wt.exe -d <dir>`，回退 `cmd.exe /K`（`current_dir`，不拼 cd）。
  - 全部先过 `validate_local_path` + 受保护目录校验；只调用系统 Shell/进程，不写文件。
- 已知边界：`ShellExecuteW` 的 `properties`/`openas` 动词对普通文件不可用；真实
  「打开方式」窗口是 `class="Open With"`、标题为空、约 448×624，进程为 `OpenWith`。
  同进程还会有一个离屏 `Open With Dummy Window Class For Interim Dialog`（159×27、
  标题「选取应用」），**永远不能当作成功证据**。本机 `EnumWindows` 有时枚举不到真实
  `Open With` 窗口，探针需显式补前台窗口；验收按 class + 尺寸 + 截图判定，不能只看
  进程名或标题。属性页是模态窗口，关闭后需留出 Shell 收尾时间再拉起打开方式。
  若机器上残留无窗口的 `OpenWith.exe` 进程，会挡住新的选择器，验收前应清理。
- `lib.rs` 注册三个命令；`bridge.ts` 新增 `fsOpenWith/fsShowProperties/fsOpenTerminal`；
  `FilePane` 右键菜单新增对应入口（与内部只读「属性」区分）。

### 10.4 操作预演（FW-OPS-003）

- Rust `file_workspace::preview_transfer(paths, target_dir, effect)`：只读统计
  `items/files/dirs/bytes`、同名冲突、无权限源、重复源、警告与 `complete`；
  有界（50,000 条目 / 深度 64 / 不跟随重解析点），移动进自身子树直接拒绝。
- 命令 `fs_preview_operation`（`spawn_blocking`，源与目标都过保护目录校验）；
  `bridge.ts` 新增 `fsPreviewOperation` 与 `OperationPreview` 类型。
- 前端新增 `operationPreview.ts`（阈值：复制 ≥20、移动 ≥10）与
  `OperationPreviewDialog.tsx`；`FilesWorkspacePanel.requestTransfer` 先预演，
  确认后进入既有冲突决策/`applyFileDrop`，取消不产生写入。

### 10.5 搜索条件与范围

- `SearchOptions` 新增可选 `minSize/maxSize/includeHidden`；`matchesHit` 对文件按字节过滤、
  目录不受大小限制；`fsListDir` 透传 `includeHidden`。
- `WorkspaceSearchDialog` 新增最小/最大 MB 与「包含隐藏项」；旧调用不传新字段时行为不变。
- `workspaceSearchSources`：在已打开窗格外增加项目根目录与固定目录作为可选搜索来源；
  非真实窗格来源定位时回落到活动窗格，不新建窗格。

### 10.6 验证状态（本批）

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过（exit 0；期间曾被其他任务在途文件阻塞，非本批错误） |
| 定向 Vitest | 剪贴板/预演/对话框/键盘导航/搜索条件/Store 共 6 个文件、约 90 用例通过 |
| 全量文件工作区 Vitest | `src/lib/filesWorkspace` + `src/components/files`：36 文件 / 341 用例全部通过 |
| Rust `cargo check` | 通过（exit 0，`Finished dev profile`） |
| Rust 单测 | `cargo test file_workspace::` 被其他任务在途测试代码（capability/recipes.rs、mcp/tests.rs）编译错误阻塞，未执行 |
| 构建 / 原生验收 | 未执行 |
| 提交 | 未提交（共享工作树，等待授权/集成流程） |

---

## 10.5 R9 实现记录（2026-11-19，缺陷修复与架构收敛）

**没有**新增 Service、Store 字段、IPC 命令、数据库表；没有修改现有文件协议；
`bridge.ts` 零改动。全部改动落在既有模块内：

1. **剪贴板订阅（FW-FILE-004）**：`interactions.ts` 追加 `subscribeFwClipboard` 通知与
   `useFwClipboard`（`useSyncExternalStore` 透传）。权威状态仍只有模块级 `fwClipboardValue`
   一份；Store 无 clipboard 字段（§3.2 目标项作废）。
2. **剪切视觉（FW-FILE-004）**：`FileList` 新增 `cutPaths?: ReadonlySet<string>`（调用方
   小写归一化，行做 O(1) 命中）；`.fw-row.is-cut` / `.fw-cell.is-cut` 内容降透明度，
   不碰选中/焦点/落点视觉通道。面板新增 `FwCutBanner`（唯一清理入口 + 空白菜单「取消剪切」）。
3. **属性兜底（FW-INFO-001）**：`FilePane` 属性对话框 `(attributes ?? [])`；
   `make-preview.mjs` 夹具补齐 `accessedMs/attributes`。
4. **系统动作统一出口（FW-SYS-001）**：`FilePane.runFileSystemAction`——不吞异常、
   toast + 单条诊断（`isLogged` 去重）；Rust 侧路径/保护目录校验未放宽。
5. **预演完整性（FW-OPS-003）**：`measure_tree` 增加 `inaccessible` 与 `max_items` 参数，
   元数据失败 → inaccessible + incomplete（未知字节不再当零字节成功）；顶层路径校验失败
   与源消失置 `complete=false`。对话框新增完整性门禁（勾选确认，随新预演重置）；
   `confirmPreview` 二次验证：目标存在 + `transfer.checkSourcesExist` + 重新检测冲突。
   「预演不是授权凭证」：后端执行阶段校验不变。

**兼容性**：`OperationPreview`/`FsStat`/`JobSnapshot`/IPC 签名全部不变；
`measure_tree` 为模块私有函数；`cutPaths` 为新增可选 prop（缺省不渲染 cut 视觉）。
验证状态见 [测试矩阵 §8.4](../testing/files-workspace.md)。

## 11. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-18 | 建立 Phase 1 架构基线：现状分层、目标 facade、数据模型、函数级清单、所有权与风险 |
| 2026-11-18 | P0 批次 1：导航快捷键/路径历史、文件剪贴板 payload、FsStat 属性、系统集成命令、操作预演、搜索大小/隐藏条件与项目/固定目录来源 |
| 2026-11-19 | R9 架构收敛与缺陷修复：新增 §2.3「已实现与目标结构的边界」（clipboard/plan/search/operations 目标项作废或推迟，唯一实现锁定）；WorkspaceFolderState 移除 selectedItems（选择属窗格）；pinnedDirs 迁移四项前置条件；`measure_tree` 元数据失败计入 inaccessible 且置 incomplete；预演确认门禁 + `checkSourcesExist` 二次验证；剪贴板 `subscribeFwClipboard`/`useFwClipboard`（Store 不新增 clipboard 字段）；无新增模块/IPC/表 |

## 12. R10 标签会话模型架构（2026-11-19，方案冻结，未改代码）

### 12.1 三层职责边界（本轮最重要约束）

```
Layout（布局）  → SplitNode 树：窗格的横向/纵向组织、分割比例、窗格 ID
                   只组织窗格，不持有目录会话内容
      │ 持有 paneId 引用
      ▼
Pane（窗格）    → PaneState { tabs: FolderTab[], activeTabId }
                   会话容器：承载多个标签、标记当前激活标签；不复制会话内容
      │ 持有 tab
      ▼
FolderTab（标签会话）→ 一个独立、可恢复的目录浏览会话
                   openedPath（起始目录身份）/ path（当前浏览位置）/ history /
                   historyIndex / viewMode / sortField / sortAsc / search / filter / showHidden
```

- **禁止混淆**：起始目录身份（`openedPath`）、当前路径（`path`）、窗格位置（树中的 paneId）
  三者是三个正交概念，不得合并成一个字段。
- **禁止第二套机制**：不加第二个标签 Store、第二个布局管理器、第二套历史系统、第二套持久化、
  第二套文件操作队列。`FilePaneTabs.tsx` 在本仓库**不存在**（核对确认），标签栏内联在
  `FilePane.tsx:1480-1522`，本轮不新建同名组件。
- 唯一 Store `useFilesWorkspaceStore.ts`；唯一布局树 `lib/filesWorkspace/model.ts`；
  唯一持久化 `lib/filesWorkspace/persist.ts`（设置键 `file_workspace_layouts`）。

### 12.2 核对发现的事实（与旧文档的差异，按代码为准）

| 方法/字段 | 真实实现（代码为准） | 旧文档描述 | R10 处理 |
|---|---|---|---|
| `makeTab(path, history=[])` | Store 内私有函数，仅 `{tabId,path,history,historyIndex,viewMode,sortField,sortAsc,search,showHidden}`，`filter` 可选；**无 openedPath** | §数据模型称含完整状态 | 增 `openedPath` 参数/字段，初始化两者相同 |
| `tabTitle(tab)` | 导出函数，`basename(tab.path) || tab.path` | 未记录 | 改为 `basename(tab.openedPath)`；保留兜底链 |
| `duplicateTab(paneId,tabId)` | Store 已有，语义是「同窗格内复制标签」 | 未记录 | 新增纯函数 `duplicateTab(sourceTab)`（深拷贝）供 `splitPane` 调用；Store action 语义保持并复用纯函数 |
| `splitPane(paneId,dir,openPath?,side?)` | Store 取当前 path → `makeTab(path)` 重建新标签（丢会话状态） | 称「复制当前路径」 | 改用 `duplicateTab()` 深拷贝；无有效激活标签则拒绝 |
| 空态 | `FilePane.tsx:1385` `if(!tab||!dirPath) return` 提前返回，空窗格无工具栏/关闭入口 | 未记录 | 拆分公共框架+空态内容；补空窗格关闭入口 |
| 持久化 | `PersistedTab={tabId,path}`，`snapshot()` 只存两字段；history 不落库 | 称「含 viewMode 等随 panes 持久化」 | `PersistedTab` 可选扩展；以代码为准，差异登记 |

### 12.3 FolderTab 数据模型变更

```ts
interface FolderTab {
  tabId: string;
  /** R10 新增：用户最初添加的目录（会话身份 + 标签显示来源）；非权限边界。 */
  openedPath: string;
  /** 当前实际浏览位置（导航只改这个，绝不覆盖 openedPath）。 */
  path: string;
  history: string[];
  historyIndex: number;
  viewMode: ViewMode;
  /** 网格档位；仅 viewMode="grid" 时有意义，旧数据缺省回落 medium（2026-11-28 §20）。 */
  gridSize?: GridSize;
  sortField: SortField;
  sortAsc: boolean;
  search: string;
  filter?: FileFilter;
  showHidden: boolean;
}
```

- `makeTab(path, history=[])`：`openedPath = normalizePath(path)`，`path` 同值；两者后续独立变化。
- `tabTitle(tab)`：`basename(tab.openedPath) || tab.openedPath || basename(tab.path) || tab.path`
  （用户自定义标题若已存在则保留最高优先级——核对确认当前**无**自定义标题字段，本轮不新增）。
- `openInPane(..., "replace")` / `navigate("back"|"forward"|"up")`：只改 `path/history/historyIndex`，
  不触碰 `openedPath`。
- `remapTabPaths(tab, oldPath, newPath): FolderTab`（新增纯函数，放 model.ts 或 pathUtils 邻近）：
  精确分量匹配 + 子路径映射；Windows 大小写不敏感（`samePath` / `isSubPath` 已有的分量边界语义）；
  `D:\Projects\A` 不误匹配 `D:\Projects\AB`。映射范围：`openedPath`、`path`、`history[]` 每项。

### 12.4 函数级改动清单（R10）

| 函数 | 位置 | 改动 | 要点 |
|---|---|---|---|
| `makeTab` | `useFilesWorkspaceStore.ts` | 扩展 | 增 `openedPath` 字段，与 path 同初始值 |
| `tabTitle` | `useFilesWorkspaceStore.ts` | 修改 | 取 `openedPath`；保留兜底链 |
| `duplicateTab(sourceTab)` | `model.ts`（纯函数）+ Store action 调用 | 新增 | 深拷贝 history/filter 等可变引用；新 tabId；不复制选中/拖拽/临时态 |
| `splitPane(paneId, dir, openPath?, side?)` | Store | 修改 | 取当前激活标签 → `duplicateTab()` 深拷贝入新窗格；源窗格不动；无有效激活标签则拒绝（返回 null，不产生错误状态） |
| `extractTabToPane` | Store | 保持 | 移动语义、保留 tabId、源窗格移除，与 duplicate 严格区分 |
| `closeEmptyPane(paneId)` | Store | 新增 | 校验 `tabs.length===0` 且 `paneCount>1`，一次 setState 移除 |
| `closeAllEmptyPanes()` | Store | 新增 | 一次性移除所有空窗格、至少留一个（全空时留 active）、一次持久化；不触发文件 IPC |
| `snapshot()` | Store | 扩展 | `PersistedTab` 增 `openedPath` 及会话字段；排除临时态 |
| `hydrate()` | Store | 扩展 | `openedPath = persisted.openedPath ?? persisted.path`；恢复会话字段 |
| `normalizePanes()` | `useFilesWorkspaceStore.ts` | 新增/复用 | 校验 tabId 不重复、activeTabId 有效、至少一窗格、openedPath 不被 path 覆盖；旧数据迁移 |
| `applyTemplate/saveCurrentAsTemplate` | Store | 扩展 | 模板保留 openedPath/path/会话字段，不重新 makeTab(path) 丢会话 |
| `remapTabPaths` | model/pathUtils 邻近 | 新增 | 目录改名/移动的精确路径映射 |
| `closePane/closeOtherPanes` | Store | 复用 | 既有容量保护/lastPane 保护，空窗格关闭复用而非另起 |

2026-12-06 修正 `splitPane` 对显式目录的处理：`openPath` 为有效非空目录时用 `makeTab(path)`
建立独立会话，不要求来源有活动标签；省略或传 `null` 时仍用 `duplicateTab(activeTab)`。
空白路径、无活动标签的直接分割及树容量/深度阻止均不写布局或历史。两条路径继续共用原布局树、
`createdTabIds` 撤销和持久化，不新增 Store、IPC、数据库字段或迁移。Breaking Change: No。

### 12.5 持久化兼容（设置键 `file_workspace_layouts` 稳定）

- `PersistedTab` 以**可选字段**追加：`openedPath?`、`history?`、`historyIndex?`、`viewMode?`、
  `gridSize?`、`sortField?`、`sortAsc?`、`search?`、`filter?`、`showHidden?`、`scroll?`。版本保持 `1`
  （`FILE_WORKSPACE_VERSION`），不引入破坏性迁移；旧数据缺字段时 `normalizePanes`/`hydrate`
  用 `path` 兜底 `openedPath`、其余用默认值。
- `scroll` 只存滚动锚点 `{anchorName, anchorOffset, viewMode}`；切目录时清空，选择仍会话态。
  恢复优先使用同会话缓存（用户刚滚过的位置），其次持久化锚点；跨列表/网格不混用。
- 不写临时态：悬停、拖拽、临时焦点、未提交重命名、执行中 IPC Promise 一律不进 snapshot。

### 12.6 UI 修复方案（截图标记项，根因已定位）

| 问题 | 根因（核对确认） | 修复 |
|---|---|---|
| 筛选栏下方空白过大 | `files.css:551` `.fw-filter-bar` `max-height:78px` + `flex-wrap`，chip 仅单行时预留多行高度；需复核 `.fw-body` 顶边距 | 收紧筛选条高度/间距，不压缩行高、不用负 margin；虚拟滚动/固定定位不受影响 |
| 搜索框双重聚焦边框 | `.fw-searchbox:focus-within` 画容器边框（`files.css:964`），其内 `input` 未挂 `.input-embedded`、不在 `styles-ui.css:397-422` 豁免清单 → 主题层 `input:focus{box-shadow:--control-shadow-focus}`（`styles-themes.css:2670`）与 `input[type=text]:focus{box-shadow:--inset-shadow-focus}`（3364）仍生效 → 两层 | 把 `.fw-searchbox input` 纳入「内层不画焦点层」规则，只保留容器一层焦点反馈；Tab/点击聚焦与 focus-visible 保留 |
| 表头对齐 | `FileList.tsx:877-883` 表头 span 与 `FilePane` 列宽需共用同一份 `--fw-col-*`（`files.css:1015-1030` 已定义 grid 列）；日期/大小 `justify-self:end`，名称左对齐 | 表头与文件行共用同一列定义（已具备则需复核窄栏/滚动同步），表头文字在列内居中或按类型一致对齐，禁止两套百分比/固定 margin |
| 窗格关闭 vs 标签关闭 | 空窗格提前返回 `FilePane.tsx:1385`（`!tab || !dirPath`）导致空窗格无统一工具栏/关闭入口 | 拆分「公共窗格框架 + 空态内容」：空窗格顶部右侧保留更多菜单 + `x` 关闭按钮（`totalPanes<=1` 禁用 + Tooltip），标签关闭仅在 `fw-tab-close`；两种状态严格区分 |

2026-12-06 将专用窗格关闭按钮统一到无标签、空白标签和正常目录三种状态的顶部右侧，
替代 R10 只在无标签时显示的规则。按钮复用 `requestClosePane → closePane` 的标签转移、容量提示
和收纳流程，最后一个窗格禁用；标签 `x` 继续只关闭标签。`closeEmptyPane/closeAllEmptyPanes`
及空窗格专属右键仍以 `tabs.length===0` 为边界。标签滚动区与操作区分开布局，关闭和菜单控件不随标签横向滚走。
最大化同步切换活动窗格，目录快捷键随可见窗格生效。按钮获得键盘焦点时，Enter 和 Space 交给按钮处理。
分割比例在容器首次取得有效尺寸后才按实际边界收敛并写回，避免恢复时按估算尺寸覆盖已保存比例。

### 12.7 性能与安全约束（R10）

1. 只在执行 `duplicateTab()` 时深拷贝目标标签，不在渲染期深拷贝全部标签。
2. `closeEmptyPane/closeAllEmptyPanes` 单次 setState + 单次持久化；批量关闭不循环触发全布局落盘。
3. 分割只复制浏览会话（纯数据），绝不调用任何文件复制 IPC；`duplicateTab` 不是文件操作。
4. 分割后不重新加载无关标签、不重复列目录（dirCache 按 path 复用）。
5. 临时选择状态不进持久化；最后一个窗格 Store 层与 UI 层双重校验。

### 12.8 并行所有权（R10，避免同文件写入冲突）

| 角色 | 独占写入 | 备注 |
|---|---|---|
| Agent A（数据模型/持久化） | `useFilesWorkspaceStore.ts`、`model.ts`、`persist.ts`、对应 `.test.ts` | Store 由 A 独占，B/C 只提接口需求 |
| Agent B（窗格/分割 UI） | `FilesWorkspacePanel.tsx`、`FilePane.tsx`、组件 `.test.tsx` | 通过 A 暴露的 Store action 调用，不改 Store |
| Agent C（视觉/文档） | `files.css`、四份 `docs/*/files-workspace.md` | 焦点样式涉及 `styles-ui.css` 时须与全局所有者协调，优先在 `files.css` 局部覆写 |
| 主 Agent | 审核模型、集成、统一测试/构建/原生验收、最终报告 | 写入范围冲突时裁定唯一所有者串行 |

### 12.9 R10 实现记录（2026-11-19，代码完成 + 前端验证通过）

**无新增 Store / 无新增 IPC / 无数据库迁移 / `bridge.ts` 零改动**；全部落在既有模块内。

1. **数据模型（Agent A）**
   - `FolderTab` 新增 `openedPath`；`makeTab` 初始化为 `normalizePath(path)`，导航只改 `path/history`。
   - `tabTitle = basename(openedPath) || basename(path) || path`。
   - `model.ts` 新增泛型纯函数 `duplicateTab<T>(source)`：新 `tabId` + `history` 深拷贝，不复制临时态。
   - Store action `duplicateTab` **改名** `duplicateTabInPane`，内部复用纯函数；`splitPane` 改为
     `duplicateTab(activeTab)` 复制完整会话，无有效激活标签返回 `null` 且不建窗格/不写历史；
     `createdTabIds` 撤销机制保留。`extractTabToPane` 移动语义保持不变。
   - 新增 `closeEmptyPane(paneId): boolean`、`closeAllEmptyPanes(): number`（单次 setState + 单次
     `schedulePersist`，至少保留一个窗格，不触发任何文件 IPC）、`remapTabPaths(old,new): number`
     （覆盖所有窗格标签 + stashed 的 `openedPath/path/history`，`samePath` 精确 + `isSubPath` 分量边界）。
2. **持久化（Agent A）**
   - `PersistedTab` 追加 9 个**可选**字段（openedPath/history/historyIndex/viewMode/sortField/
     sortAsc/search/filter/showHidden）；版本仍为 `1`，旧数据 `openedPath ?? path` 兜底。
   - `snapshot()` 写入完整会话字段；`hydrate()`/`applyTemplate()` 共用 `restoreTab` 恢复逻辑；
     `normalizePanes` 跨窗格 tabId 去重、activeTabId 校验回落、字段形状白名单。
3. **UI（Agent B）**
   - 两处 `duplicateTab` 调用改 `duplicateTabInPane`；标签 Tooltip `data-tip` 含完整 `openedPath`。
   - 空窗格保留统一窗格框架：真·空窗格（`tabs.length===0`）顶部右侧「更多 + 关闭（x）」，
     `totalPanes<=1` 禁用；空白标签（`tabs>0` 但无目录）不显示关窗格按钮，关闭走标签 x；
     空窗格右键含打开文件夹/输入路径/关闭空窗格；原有 pinned/recent/project chips 与拖拽提示保留。
   - 布局菜单新增「关闭所有空窗格」，禁用条件 `emptyPaneCount>=1 && paneCount>1`。
   - 目录改名成功（`fsRename` 后、try 内）调用 `remapTabPaths(old, joinPath(parentOf(old), name))`；
     失败分支不调用。
4. **视觉（Agent C）**
   - 搜索框：`.fw-searchbox input` 的 `:focus/:focus-visible` 局部覆写
     `box-shadow/outline/border: none`，只保留容器 `:focus-within` 一层（无需改 styles-ui 豁免清单）。
   - 筛选栏：`flex-wrap: wrap→nowrap`，去掉 `max-height:78px/overflow:auto`，改
     `overflow-x:auto; overflow-y:hidden` + 隐藏滚动条，单行固定高度；chip `flex:0 0 auto`。
   - 表头：复核确认已与文件行共用 `--fw-col-*` 与共享 grid 轨道、断点成对改写，无两套列宽；
     新增契约测试固化。
   - 空窗格操作区 `.fw-pane-tabbar-actions` 正式样式（`margin-left:auto` 等）；关闭按钮
     `focus-visible` 内缩 2px 避免被 `overflow-x:auto` 裁切。
5. **主 Agent 收口**
   - 补齐 3 个 locale key（zh/en）：`fw.pane.closeEmptyPane`、`fw.layout.closeEmptyPanes`、
     `fw.layout.closeEmptyPanesDone`；去除 FilePane 内联样式。
   - `.ui-tooltip` 加 `white-space: pre-line`，让「名称\n完整路径」两行生效（与 `line-clamp:2`+
     `overflow:hidden` 配合，超长仍截断）。
   - 修正新增测试的断言口径：测试 mock `useLocale` 为 identity，断言用 locale key 而非中文。

**验证**：`npx tsc --noEmit` exit 0；文件工作区全量 Vitest **45 文件 / 475 用例通过**
（r9 基线 38/370 → +7 文件 / +105 用例；2026-11-19 更正：原记 474/+104，以 round10 原始
Vitest 日志 `tmp/acceptance/files-workspace/round10/logs/r10-vitest-full-2.log` 为准）；
`npm run cargo -- check` exit 0（109s）。
**未执行**：集成快照、正式构建、Windows 原生验收（见 round10 报告）。

### 12.10 R11 空目录右键修复（2026-11-19）

**根因**：内容区三个分支（错误 / 加载 / 空）里，只有 `FileList` 的 `.fw-body` 绑定了
`onBodyContextMenu`；`visibleEntries.length === 0` 的 `.fw-body-empty` 分支没有任何右键事件，
于是真实空目录（以及搜索无结果）的空白区域直接落到 WebView2 原生菜单（返回/刷新/另存为/打印/检查）。

**修复（最小改动）**：`.fw-body-empty` 直接复用 `onBodyContextMenu` —— 同一套「阻止默认 + 激活
窗格 + 记录指针坐标 + `entry: null`」，复用既有 `menuItems`、`menu` 状态与 `FreeMenu`。不新增
空目录专用菜单状态、不重复定义菜单项、不改 IPC/复制/移动/删除逻辑、不加全局 document 右键拦截，
也不改动 `.fw-empty-pane` 与 `onEmptyContextMenu` 的语义。

**四种情况边界**：

| 情况 | 处理函数 | 菜单 |
|---|---|---|
| A 正常目录 + 文件/文件夹条目 | `onEntryContextMenu` | 条目菜单（进入/打开、复制、剪切、重命名、删除等） |
| B 正常目录 + 列表空白 | `onBodyContextMenu` | 目录空白菜单（新建文件夹/新建文件/粘贴/取消剪切/刷新/隐藏文件） |
| C 真实空目录或搜索无结果 + 内容区空白 | `onBodyContextMenu`（本轮接入） | 同 B |
| D 真·空窗格（`tabs=[]`，无目录） | `onEmptyContextMenu` | 空窗格菜单（浏览文件夹/输入路径/关闭空窗格） |

**右键菜单基元现状（盘点，本轮不做迁移）**：

- 已使用 `PointerMenu`：`ShelfContextMenu`、`RecycleWorkspaceView` 的本地 `FreeMenu`、
  `FilesWorkspacePanel` 分割线比例菜单（`trapFocus=false`，焦点必须留在分割线的特殊语义）。
- 仍使用 `DropdownMenu`：`FilePane` 的 `FreeMenu`（零尺寸 `position:fixed` 触发器 + `bottom-start`
  + `flipToSide={false}`），以及各工具栏/卡片「⋯」按钮菜单（元素锚定，非指针菜单）。
- 定位策略：`PointerMenu` 走 `positioning.ts#resolvePointerMenuPosition`（指针右下展开 → 空间不足
  翻转 → 四边夹取）；`FilePane` 的 `FreeMenu` 走 Popover/floating-ui（零尺寸锚点 + 边界收敛）。
  两者都做视口夹取，但锚点模型不同；重复定义的是 `FreeMenu` 这层包装（`FilePane` 与
  `RecycleWorkspaceView` 各一份，后者已指向 PointerMenu）。
- 结论：本次缺陷根因是**空目录分支缺少 `onContextMenu`**，与定位算法无关。把 `FilePane` 纳入
  全局 `PointerMenu` 属于独立改造评审，不与本次 Bug 修复混合。

**验证**：新增 `FilePane.emptyDirectoryContextMenu.test.tsx` 6 例（空目录默认行为阻止 + 真实菜单、
空目录新建文件夹、搜索无结果、列表空白回归、文件夹条目回归、真·空窗格区分）；文件工作区全量
Vitest 46 文件 / 481 用例通过；`npm run typecheck` exit 0。Windows 原生与正式构建结论见
`tmp/acceptance/files-workspace/round11/empty-directory-context-menu.md`。

## 13. 变更记录（续）

| 日期 | 变更 |
|---|---|
| 2026-11-19 | R10 实现：FolderTab.openedPath、tabTitle 取起始目录、纯函数 duplicateTab 深拷贝、Store action 改名 duplicateTabInPane、splitPane 完整会话复制、closeEmptyPane/closeAllEmptyPanes、remapTabPaths、PersistedTab 可选会话字段、空窗格 UI 框架与关闭入口、搜索框单层焦点/筛选栏收紧/表头契约、Tooltip 两行；无新 Store/IPC/迁移 |
| 2026-11-19 | R11 修复：`.fw-body-empty` 接入 `onBodyContextMenu`，真实空目录/搜索无结果不再落到 WebView2 原生右键菜单；四种右键边界（条目/列表空白/空目录/空窗格）固化测试；新增 6 例，文件工作区 46/481，tsc 0；无新 Store/IPC/迁移 |

---

## 14. R12 文件内容预览与刷新反馈架构（2026-11-19，方案冻结）

### 14.1 第一阶段预览支持矩阵（唯一口径）

| kind | 扩展名 | 数据来源 | 渲染方式 | 失败回退 |
|---|---|---|---|---|
| image | png jpg jpeg webp gif bmp **svg** avif ico tif tiff | `fs_read_binary`（原始字节 → Blob URL） | `<img>`，2D/contain/缩放/双击 | `<img>` 解码失败或超限 → `fs_preview_image`（Windows Shell 解码为 PNG）→ 仍失败则错误态 + 「用默认程序打开」 |
| text/code | txt md markdown json csv log yaml yml toml xml html css js ts jsx tsx py rs sql ini cfg conf sh bat ps1 c cpp h java go | `fs_read_text`（≤2 MiB，默认 512 KiB） | 等宽字体 + 行号 + 轻量高亮（React 文本节点，无 innerHTML） | 二进制/超限/编码异常 → 错误或截断提示，保留文件名与错误信息 |
| pdf | pdf | `fs_read_binary`（≤64 MiB） | pdfjs-dist 本地渲染当前页 canvas（逐页，不整本渲染） | 超限/损坏/加密 → 错误态 + 「用默认程序打开」 |
| video | mp4 webm mov m4v mkv avi | `fs_preview_media_url`（短期 token + Range） | `<video controls>` | 编码不支持 → `onError` 错误态 |
| audio | mp3 wav flac m4a aac ogg oga | `fs_preview_media_url` | `<audio>` + 自定义控制条（播放/进度/音量/时长） | 同上 |
| office | Word、Excel、PowerPoint 新旧格式、OpenDocument、RTF | `fs_read_binary`（≤64 MiB） | 共享预览组件按需加载本地 Worker。文档按页、演示按张、表格按工作表呈现 | 旧二进制文件遇到不支持的版式时尝试提取正文。RTF 直接显示正文；加密、超限和读取异常保留各自的错误状态 |
| unsupported | 压缩包、可执行文件等 | 不读取内容 | 明确「暂不支持内嵌预览」+ 外部打开入口 | 不得把二进制丢给 `fs_read_text` |

格式识别唯一入口：`src/components/files/preview/previewKind.ts`
（`getPreviewKind(entry)` / `isPreviewSupported(entry)` / `getPreviewSizeLimit(kind)` / `previewLanguage(ext)`）。
组件内禁止再维护扩展名白名单。

### 14.2 组件职责（不新建第二套预览系统）

| 文件 | 职责 |
|---|---|
| `QuickPreviewDialog.tsx` | 唯一容器：请求 → 当前索引 → 异步代际控制 → 键盘 → 生命周期；不含各类型渲染细节 |
| `preview/previewKind.ts` | 纯函数：kind 判定、文本语言标签、大小上限、MIME |
| `preview/FileImagePreview.tsx` | 原始字节 Blob / Shell 回退、缩放/适应/双击、错误态 |
| `preview/FileTextPreview.tsx` | 编码/截断/语言信息、行号高亮、复制内容 |
| `preview/FilePdfPreview.tsx` | pdf.js 动态加载、单页渲染、翻页/缩放/适应、进度与错误 |
| `preview/FileOfficePreview.tsx`、`lib/filesWorkspace/officePreview*.ts` | 检查器和弹窗共用只读视图。按文档类型加载本地排版资源，切换文件或关闭时销毁会话。旧 Office 的正文回退与 RTF 在可终止的独立 Worker 中处理，展示前 512 Ki 个 UTF-16 码元并标注截断 |
| `preview/FileVideoPreview.tsx` | 视频播放与错误反馈（沿用 token URL） |
| `preview/FileAudioPreview.tsx` | 自定义音频控制条（play/pause、seek、volume、时长） |

`QuickPreviewDialog` 仍是唯一入口；容器统一头部（文件名/类型/大小）与底部（上一个/下一个/序号/
缩放/适应/默认程序打开/关闭）。媒体 token 生命周期仍由 `createPreviewTokenTracker` +
`fsReleasePreviewUrl` 管理，不新增第二套释放机制。

### 14.3 IPC 变更（只增不改语义）

| 命令 | 变更 | 边界 |
|---|---|---|
| `fs_read_binary` | **新增**：返回 `{ path, size, truncated, mime, base64 }` | 复用 `validate_abs_path` + `ensure_not_protected`；默认上限 32 MiB、最大 64 MiB；只读；超限返回 `truncated=true` 且只含前缀字节，由前端决定「不支持内嵌预览」 |
| `fs_read_text` | 返回结构**新增** `encoding` 字段（`UTF-8` / `UTF-8 BOM` / `UTF-16 LE` / `UTF-16 BE` / `UTF-8 (lossy)`） | 兼容新增；BOM 文本按 UTF-16 正确解码，不再误判为二进制；上限与二进制拒绝语义不变 |
| `fs_preview_image` | 行为保持：Shell 解码为 PNG data URL | 仅作为图片解码回退；SVG 由原始字节路径渲染，不进 innerHTML |

SVG 安全：SVG 只以 `Blob(image/svg+xml)` 喂给 `<img>`；不在 DOM 注入 SVG 源码，不使用
`dangerouslySetInnerHTML`；SVG 大小上限 8 MiB（原始字节路径）。

### 14.4 PDF 技术路线（冻结）

- 依赖：`pdfjs-dist@6.5.438`（本地 npm 依赖，随 Vite 打包；**禁止 CDN / 禁止上传**）。
- 加载：`FilePdfPreview` 内 `import("pdfjs-dist")` 动态加载（独立 chunk，不增加首屏体积）；
  worker 用 `import("pdfjs-dist/build/pdf.worker.min.mjs?url")` 交给 Vite 生成本地资源 URL；
  `GlobalWorkerOptions.workerSrc` 指向该 URL。
- 数据：`fs_read_binary(path, 64 MiB)` → base64 → `Uint8Array` → `getDocument({ data })`；
  不使用自定义协议跨域 fetch，不扩大 asset 协议范围。
- 渲染：只渲染当前页；`page.render({ canvas, viewport })`；页面切换/关闭时 `renderTask.cancel()`，
  `pdf.destroy()` 释放文档与 worker 资源；加载进度用 `loadingTask.onProgress`。
- 适应尺寸：宽度取预留竖向滚动条位置后的 `clientWidth`，高度用不受底部滚动条扣减的 `offsetHeight`。旧口径在 200% 附近会因横向滚动条交替显隐而反复改变画布尺寸。现在只在有效测量值变化时重绘，窗口或分栏实际变化仍会重新计算。
- 页面拖拽复用 `usePointerPanScroll`，将指针位移写入 PDF 原有 `scrollLeft` / `scrollTop`。起手限定在溢出的画布上，滚动条保留原生命中。
- 超限/损坏/加密：错误态 + 外部打开入口；不逐页预渲染，不做编辑器能力。

### 14.5 异步竞态与资源释放

1. **代际控制**：容器持有 `requestSeqRef`；每次文件切换/关闭递增。晚到结果先比对代际，
   不一致则丢弃；媒体 token 在丢弃分支立即 `release`（既有行为保留）。
2. **图片**：Blob URL 在切换/关闭/卸载时 `URL.revokeObjectURL`；同一 URL 只吊销一次
   （`createObjectUrlTracker`，语义同媒体 tracker）；SVG/大图上限见 14.3。
3. **文本**：只保留当前文件内容，切换即覆盖；无外部资源。
4. **PDF**：`pdf.destroy()` / `loadingTask.destroy()` 幂等；关闭后不再 `setState`。
5. **音频/视频**：沿用媒体 token tracker；切换/关闭/卸载释放一次，不重复 IPC。
6. **预览关闭**：`request=null` 时释放全部资源并清空内容态；文件选择状态由 FilePane 独立持有，
   不受预览影响。

### 14.6 刷新反馈（R12）

- 唯一入口：`dirCache.refreshDir(path, showHidden): Promise<boolean>`。
  - 同一 `path+showHidden` 的并发刷新**合并为同一个 Promise**，连续点击不产生额外 IPC；
  - 请求序号（`reqSeq`）裁决乱序响应，旧响应不能覆盖新目录结果（既有机制保留）；
  - 刷新失败时**保留上一次成功列表**，只写 `error`；首次加载失败才显示整块错误态；
  - `invalidateDirs`（文件操作后）内部复用 `refreshDir`。
- UI（FilePane）：
  - 工具栏刷新按钮读取 `dirState.loading` 显示旋转与 `aria-busy`；
  - 刷新期间保留旧列表，不闪空态；
  - 用户手动刷新成功后状态条短暂显示「已更新」，失败显示可重试的行内错误条（不打断列表）；
  - 右键菜单刷新、分页停滞重试、目录错误重试与工具栏共用同一刷新函数。

### 14.7 右键菜单关闭生命周期（R12 收尾）

- 不重复实现关闭机制：`DropdownMenu → Popover` 已提供
  `pointerdown`（捕获阶段）外部点击关闭、`scroll` 外部关闭、`window blur` 关闭、
  `useOverlayLayer` Escape 单层关闭，卸载时自动移除监听。
- `FilePane.FreeMenu` 增加位置 `key`（`x:y`）：连续右键不同位置时重建菜单实例，
  同一时刻只存在一个 `role="menu"`，且在新位置展开。
- 补测试锁定：外部点击 / Escape / 菜单项执行后关闭 / 重新打开 / 连续右键唯一实例 /
  卸载无残留 / 菜单内部 pointerdown 不误关。

### 14.8 兼容性与性能

- `FsTextPreview` 新增 `encoding` 为兼容性新增字段；旧前端忽略该字段仍可工作。
- `fs_read_binary` 只读、上限 64 MiB、不落盘、不缓存；关闭预览即释放引用。
- 为覆盖未安装 Office 或缺少 Windows 预览组件的设备，两种 Office 预览路径均随应用分发，按需在本机解析。排版引擎、旧 Office 和 OpenDocument 扩展锁定同一版本并保留相对模块路径。Office 预览沿用已有 IPC 和文件保护规则。Breaking Change: No。
- 图片/PDF 均不进入缩略图 LRU 缓存；PDF 单页 canvas 尺寸受容器与最大缩放约束。
- 不改变现有虚拟列表、多窗格、标签、拖拽、dirCache 轮询与缓存机制。

### 14.9 验证口径

- 单元/组件：`QuickPreviewDialog.test.tsx`（token 生命周期）、`QuickPreviewDialog.preview.test.tsx`
  （类型/错误/切换/竞态/PDF 渲染链路/50 次切换）、`dirCache.refresh.test.ts`、
  `FilePane.refresh.test.tsx`、`FilePane.contextMenuClose.test.tsx`。
- 回归：文件工作区全量 Vitest、`npm run typecheck`；Rust `cargo test file_workspace::`。
- 真实交互：B 通道预览 harness（含 PDF/图片/文本夹具）+ C 通道隔离实例（截图与日志）；
  正式包只从集成快照构建。

### 14.10 实际实现清单（2026-11-19 R12 落地）

| 文件 | 职责 | 关键约束 |
|---|---|---|
| `src/components/files/preview/previewKind.ts` | 唯一格式判定：`getPreviewKind / isPreviewSupported / getPreviewSizeLimit / previewLanguage / extOf / isCodeLike` | 扩展名优先、category 兜底；`doc/sheet/slide/archive/program` 不做文本读取 |
| `src/components/files/preview/mediaToken.ts` | 媒体 token 跟踪器、Blob URL 跟踪器、`base64ToBytes` | 媒体 URL 恰好释放一次；Blob URL 同一对象只吊销一次 |
| `src/components/files/preview/useMediaPreviewUrl.ts` | 音视频 URL 获取 + 生命周期（video/audio 共用） | 关闭后才返回的 URL 先登记再立即释放 |
| `src/components/files/preview/FileImagePreview.tsx` | 原始字节 → Blob URL；Shell 解码回退；适应/缩放/1:1/双击 | SVG 只作为 `<img>` 资源；大图（>24 MiB）直接走 Shell，避免整文件入内存 |
| `src/components/files/preview/FileTextPreview.tsx` | 编码/语言/行数/截断提示、行号 + 轻量高亮、复制内容 | 无 `dangerouslySetInnerHTML`；>160k 字符关闭高亮；读取失败保留文件名与错误 |
| `src/components/files/preview/FilePdfPreview.tsx` | pdf.js 动态加载、单页 canvas、页码统一入口（`goToPage` / `stepPage`）、适应宽度/适应页面/缩放 | 只渲染当前页；切页/卸载取消 `renderTask`；`loadingTask.destroy()` 释放文档与 worker；翻页后页首恢复由渲染代际守卫 |
| `src/components/files/preview/FileVideoPreview.tsx` | 原生 `<video controls>` + 错误/加载态 | 编码不支持 → 错误态 + 外部打开 |
| `src/components/files/preview/FileAudioPreview.tsx` | 自定义控制条：播放/暂停、进度、时长、音量、静音 | `<audio controls>` 不直接展示（`display:none`） |
| `src/components/files/preview/PreviewState.tsx` | 加载/错误/不支持三种统一占位 | 错误态带可操作指引与重试 |
| `src/components/files/preview/FileInfoHeader.tsx` | 弹窗头部与检查器共用的文件信息头 | 弹窗内作为 Dialog 头插槽内容（不再单独占 body 一行）；面板内保留路径行 |
| `src/components/files/QuickPreviewDialog.tsx` | 唯一容器：请求身份、文件索引、会话外壳、合并头部、灯箱文件导航、键盘归属、返回面板交接 | 只做编排，不含渲染细节；文件级导航只调 `selectIndex` / `stepIndex`，不持有第二份文件数组；`key=path` 保证切换不闪旧内容 |

### 14.11 PDF 静态资源本地化（禁止 CDN）

- `pdfjs-dist@6.5.438` 的 worker 通过 `import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url"`
  交给 Vite 生成本地资源 URL，`GlobalWorkerOptions.workerSrc` 指向它（独立 chunk，不进首屏）。
- CMap / 标准字体 / WASM 编解码器由 `scripts/pdfjs-assets.mjs` 从依赖复制到 `public/pdfjs/`
  （`cmaps/`、`standard_fonts/`、`wasm/`，约 3.6 MiB，带版本戳，版本未变直接跳过）；
  该函数在 `vite.config.ts` 配置求值时调用，dev 与 build 走同一路径，产物落 `dist/pdfjs/`。
- `getDocument({ data, cMapUrl: "/pdfjs/cmaps/", cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/", useSystemFonts: true })`。
- 生成目录已加入 `.gitignore`（`public/pdfjs/`），不把依赖产物入库；
  离线/内网环境同样可用，因为资源随包发布。

### 14.12 控制条布局决策（2026-12-05 修订）

**现行决策**：控制条按「谁拥有导航语义」分三层，同一语义不得出现在两层：

| 层 | 归属 | 位置 | 承担内容 |
|---|---|---|---|
| 文件级导航 | `QuickPreviewDialog`（预览外壳） | 预览舞台左右两侧的灯箱轨道 | 上一个 / 下一个文件；文件序号与关闭在弹窗头部 |
| 内容级导航 | 各类型渲染器 | 内容区顶部的类型工具条 | PDF 页码/适应/缩放；图片适应/缩放；文本模式与查找 |
| 会话级动作 | `QuickPreviewDialog` | Dialog footer | 快捷键说明、在面板中预览、默认程序打开 |

**废除旧决策（2026-11-19 ~ 2026-12-04）**：旧方案把「上一个 / 序号 / 下一个」固定在 Dialog footer，
外部打开与关闭并列。废除原因有三条，均为真实运行态观察：

- 文件切换是「容器级」动作，与内容区脱离后距离预览主体过远（PDF 阅读时指针要跨过整个内容区）；
- 与 footer 的「用默认程序打开 / 关闭」混在同一动作层，文件导航被读成普通表单按钮，
  与 PDF 页码（内容级导航）语义混淆；
- 计数器与关闭占用 footer 后，底部出现两个高权重关闭入口（右上 × 与主要按钮「关闭」），
  重复表达同一动作。

**替代方案与取舍**（本轮不采用）：

| 方案 | 取舍 |
|---|---|
| footer 居中放置左右箭头 + 计数器 | 距离内容仍远；与动作按钮同层，语义混淆未解决 |
| 把箭头挂到 PDF canvas / 图片 / `<video>` 上 | 随内容滚动/缩放/尺寸变化移动；内容铺满时遮挡正文或媒体控件；违反「导航属于外壳」 |
| 内容区上方新增独立文件切条 | 再占一行垂直空间，与头部重复；文件级导航仍不是「舞台」语义 |
| 在每种渲染器内部各放一对箭头 | 重复实现，新增文件类型必须重写导航 |

**兼容性约束**：文件级导航只改变现有 `nav.index`，不新增文件数组、当前文件索引或灯箱状态；
内容级工具条继续由各渲染器持有；Dialog 关闭按钮、Escape、焦点陷阱与弹层栈行为不变。

### 14.13 刷新入口最终签名

`refreshDir(path: string, showHidden: boolean, force = false): Promise<boolean>`

- 默认（用户点击）：同键并发合并为同一 Promise，连续点击不产生额外 IPC；
- `force=true`（`invalidateDirs`，文件操作后）：不复用正在进行的手动刷新，保证拿到操作后内容；
- 两种模式都递增 `reqSeq`，旧响应晚到一律丢弃；
- 返回 `true/false`；被更新请求取代时返回 `false`，调用方不得据此显示错误。

### 14.14 右侧预览面板 ↔ 独立预览弹窗契约（2026-12-01）

**唯一预览系统**：两种展示形态共用 `preview/FilePreviewContent` 与同一套类型渲染器；
不允许为「面板 → 弹窗」再建第二套预览组件、第二套请求或第二套媒体会话。

#### 形态与所有权

| 形态 | 容器 | 数据来源 | 生命周期 |
|---|---|---|---|
| 右侧预览面板 | `FilePreviewPane`（工作区唯一实例） | 活动窗格选择 → `FilePreviewTarget` | 跟随工作区页面挂载 |
| 独立预览弹窗 | `QuickPreviewDialog`（工作区唯一实例） | 唯一容器 `FilesWorkspacePanel` 生成的 `PreviewRequest` | 打开到关闭 |

- 面板不自行生成弹窗请求，弹窗也不读 `useFilesWorkspaceStore.selection`；
- 请求身份 `requestId` 由面板（唯一容器）生成，递增序号 + 时间戳；
- 关闭后重开同一文件必须得到新的 `requestId`，不得复用上一次的浏览位置。

#### 请求结构

```ts
interface PreviewRequest {
  requestId: string;   // 每次发起预览唯一
  paneId: string;      // 来源窗格，仅用于诊断/归属
  path: string;        // 目标文件绝对路径
  dir: string;         // 目标所在目录
  entries: FsEntry[];  // 打开时的同目录可见条目快照
}
type PreviewRequestDetail = Omit<PreviewRequest, "requestId">;
```

- 唯一快照口径：用户发起预览时**来源窗格中可见文件的有序快照**——遵循当前排序、
  过滤、搜索与隐藏文件设置，排除目录条目，保留不支持内嵌预览的普通文件
  （`getPreviewKind` 判定仍只在 `previewKind.ts`）；
- 从窗格发起（Space / 菜单 / 双击）时由 `FilePane.previewSelected()` 携带 `visibleEntries`；
- 从右侧面板发起时，`FilesWorkspacePanel.openPreviewFromPanel()` 使用 `previewSelection.entries`
  （`FilePane` —— 活动窗格上报的选择快照已携带同一份可见列表，见 §14.14.1）；
  快照不可用或目标不在快照中时退化为 `[target.entry]`，**不得改用目录缓存**；
- 目录刷新/排序变化在会话打开后不改变 `entries`；新会话才取最新快照；
- 弹窗只在 `entries` 中按 `samePath()` 定位目标；目标无法定位时退化为单文件预览
  （合成目标条目）并提示「无法定位当前文件」，绝不静默打开列表第一个文件；
- 弹窗的「文件 N / 共 M」与左右切换只基于 `entries` 快照，不隐式刷新目录。


#### 面板 → 弹窗 → 返回

1. 面板标题栏「在独立窗口中打开」只在有预览目标时出现（多选/空选不渲染）；
2. 点击 → `onOpenWindow(target)` → 容器生成新请求并 `setPreviewRequest`；
3. 面板进入 `suspended`：内容组件**卸载**（不是 CSS 隐藏），媒体暂停并释放 token、
   PDF 销毁文档、图片吊销 Blob URL；头部与选择状态保留；
4. 弹窗打开，使用同一 `FilePreviewContent`；
5. 关闭与返回是**两个不同语义**的动作：

| 动作 | 入口 | 结果 |
|---|---|---|
| 普通关闭 | 右上 × / Escape / 遮罩 | 面板恢复为**原选择 A**；不得擅自改变文件工作区选择 |
| 主动返回面板 | footer「在面板中预览」 | 把**当前正在预览的文件 B**作为交接目标：`onReturnToPanel(target)` → 容器校验来源窗格与目录 → 选中 B → 关闭弹窗 → 面板预览 B |

6. 面板恢复挂载后目标为交接结果；文件列表滚动位置未受影响（列表从未卸载）。
   `FilesWorkspacePanel.returnPreviewToPanel(target)` 是交接的唯一入口，弹窗不直接写
   `useFilesWorkspaceStore`；来源窗格已关闭、目录已变化时给出可读提示并保留弹窗，
   不返回不相关的文件（文件已被删除时由面板自身的刷新/错误态给出反馈）。


#### 状态归属

| 状态 | 权威位置 | 说明 |
|---|---|---|
| 文件选择 / 活动窗格 | `useFilesWorkspaceStore` | 面板与弹窗都不复制选择 |
| 面板预览目标 | `previewSelection`（由选择派生） | 多选/无选择为 `null`；携带来源窗格可见列表 `entries` |
| 弹窗当前索引 | `QuickPreviewDialog.nav`，绑定 `requestId` | 请求变化首次渲染即用新索引；按钮与键盘共用 `stepIndex()` |
| 弹窗会话外壳 | `previewSessionLayout(files.length, 目标条目)` 纯函数 | 多文件 → 通用浏览外壳；单文件 → 类型尺寸策略；按 `request` 派生，不用 effect 修正 |
| 弹窗文件序号 | 由 `index` 与 `files.length` 派生 | 显示在 Dialog 头插槽；不维护第二份计数状态 |
| 文件级导航控件 | `QuickPreviewDialog` 舞台外壳 | 左右轨道；只调 `stepIndex`，不进入内容滚动容器 |
| 目录最新列表 | `dirCache` 订阅（弹窗） | 只用于「已修改」提示，不自动换内容 |
| 显式刷新版本 | 弹窗 `overrides` | 用户点刷新才换 revision |
| 面板宽度 | `previewPaneWidth`（持久化设置） | 打开弹窗不改宽度 |

#### 元数据与资源生命周期

- 面板「详细信息」按 `revisionKey(path+size+mtime)` 缓存 `fs_stat`（LRU 32 条），
  外部改写后版本变化自然重取；
- 图片：原始字节 → Blob URL，组件卸载/切换文件时吊销一次；
- PDF：`loadingTask.destroy()` 释放文档与 worker；切页取消未完成的 `renderTask`；
- 视频/音频：`useMediaPreviewUrl` 获取的媒体 URL 登记在同一 token 跟踪器，
  释放恰好一次；`key={currentPath}` 保证切换文件先卸载旧实例；
- 弹窗与面板同一时刻只有一个活动实例（面板挂起），因此不存在两个播放器同时播放；
- 迟到的异步结果（图片/媒体/PDF/文本）在卸载后一律丢弃，不写入已卸载状态。

#### 类型差异

| 类型 | 面板 | 弹窗 | 特殊边界 |
|---|---|---|---|
| 图片 | 适应/缩放/1:1 | 同左，尺寸更大 | 大文件走 Shell 解码回退；SVG 仅 `<img>` |
| 文本 | 行号 + 高亮 + 截断提示 | 同左，阅读布局 | >160k 字符关闭高亮；只读 |
| PDF | 单页 + 翻页 + 适应 | 同左，宽松布局 | 每页取消前一渲染任务 |
| 视频/音频 | 原生媒体控件 + 自定义音频条 | 同左 | 同时只允许一个活动播放器 |
| 其他 | 不支持占位 | 同左 | 提供「用默认程序打开」 |

#### 异常场景

| 场景 | 行为 |
|---|---|
| 当前文件被删除 | 刷新时提示「文件已不存在」；不关闭面板/弹窗，保留错误与重试 |
| 文件不可读 | 渲染器错误态 + 可操作指引；切到下一个文件可恢复 |
| 预览失败 | 组件内错误态；`onNotice` 只提示一次（同一错误 2s 去重） |
| 面板被关闭（弹窗打开期间） | 弹窗继续使用自身请求快照；关闭弹窗后不重新打开面板 |
| 弹窗被关闭 | 面板恢复挂载；文件选择不变 |
| 快速切换多个文件 | 请求身份/`key` 变化使旧实例卸载，旧异步结果丢弃 |
| 主动返回面板时来源窗格已关闭 / 目录已切换 | 可读提示；保留弹窗；不把弹窗目标交给其他窗格 |
| 请求目标不在可见快照中（目录刚刷新/筛选变化） | 退化为单文件预览并提示「无法定位当前文件」；不打开列表第一个文件 |
| 多选导致主预览目标变化 | 面板显示统计空态；「在独立窗口中打开」入口消失，不会用旧目标打开弹窗 |
| 目录事件更新 | 只显示「文件已修改」提示，用户点击刷新才换内容 |

### 14.15 快速预览灯箱化与内容级导航（2026-12-05）

**定位**：在保留「唯一预览系统」（`previewKind` 类型判定、`FilePreviewContent` 渲染入口、
媒体 token / Blob URL / PDF loadingTask 生命周期、`requestId` 请求身份）的前提下，把快速预览
的外壳从「普通表单 Dialog」重构为「内容型灯箱」：文件内容为视觉主体，文件级导航贴舞台两侧，
内容级导航留在渲染器工具条。不新建预览系统、不复制文件类型规则、不在渲染器内部重复文件导航。

#### 会话外壳与尺寸稳定

- `previewPanelLayout(kind, ext)` 保留为**单文件**初始尺寸策略（reading 980 / work 1360 /
  media 1240 / compact 560）。
- 新增纯函数 `previewSessionLayout(fileCount, targetEntry)`：
  - `fileCount > 1` → 通用浏览外壳 `media`（宽 `min(1240px, 100vw - 48px)`，
    高 `calc(100dvh - 40px)`；所有文件类型共用同一外壳）；
  - 单文件 → `previewPanelLayout(...)`。
- 外壳在 `QuickPreviewDialog` 中由 `request` 快照派生（`requestId` 生命周期内不随 `current`
  改变），**不是**依赖 `currentPath` 的 effect：新请求首帧即用正确外壳，不出现「旧会话尺寸 → effect 修正」闪动。
- 加载、错误、不支持、版本变化状态只改变舞台内容，不改变外壳宽高；图片/PDF 定高不再靠
  `:has(data-kind)` 按当前类型切换（该规则已由 media 外壳统一定高取代）。
- 用户手动改变应用窗口尺寸时，`dvh / vw` 随视口响应；不写死像素高度。
- 兼容性：单文件仍沿用原类型尺寸，旧截图/旧验收中的阅读型、紧凑型单文件行为不变。

#### 舞台外壳与灯箱轨道

```text
.fw-preview-stage-shell
├─ .fw-preview-navigation-rail.is-left   （左侧独立列，垂直居中；单/零文件不渲染）
├─ .fw-preview-stage                      （唯一内容容器，现有 FilePreviewContent）
└─ .fw-preview-navigation-rail.is-right
```

- 轨道与舞台是**兄弟**，导航按钮不属于 PDF / 图片 / 视频内容容器；滚动、缩放、canvas 尺寸、
  视频控件都不会让按钮位移，文件切换时按钮节点不重新挂载（焦点得以保留）。
- 舞台在外壳内承担剩余空间（`min-width: 0; min-height: 0`），只有内容区内部滚动；
  Dialog body 不产生第二个纵向滚动。
- `FileBrowseStage` 将左右导航列与中间内容并排。每侧常规占 56px，≤900px 时占 44px，≤720px 时占 40px。
  宽表、源码以及媒体进度条都在中间列显示和滚动。
- 单文件或无文件时不渲染轨道，也不保留占位（舞台拿回完整宽度）。
- 边界：首文件仅左侧禁用；末文件仅右侧禁用；默认**不循环**。
- 尺寸：常规 40×40、紧凑（≤900px）32×32，图标 20–22px；圆形；颜色取现有 Token，
  普通文件导航不使用高饱和紫色；Hover/Active/Focus-visible/Disabled 复用全局按钮状态。

#### 头部合并

- Dialog 扩展**向后兼容**的头部插槽（`header` / `headerAside`）：仍由 Dialog 渲染关闭按钮、
  焦点陷阱、Escape 与 `aria-label`；未传插槽时行为与旧版完全一致（不影响其他业务弹窗）。
- 快速预览把「文件信息头（`FileInfoHeader`）+ 文件序号 + 关闭」合并进 Dialog 头：
  第一行 `[类型图标] 文件名（省略号 + 悬停全文）  文件 N / 共 M  ×`，
  第二行 `类型 · 大小 · 修改时间 · 所在目录`；不再单独一行显示「快速预览」。
- 文件序号由 `index` 与 `files.length` 派生，`aria-live="polite"`；等宽数字 + 固定最小宽度，
  文件名变化时计数器与关闭按钮不抖动。头部目标高度 64–80px（常规），≤720px 收紧元数据。

#### 键盘归属

| 层级 | 归属 | 按键 | 约束 |
|---|---|---|---|
| 文件级 | `QuickPreviewDialog` | `ArrowLeft` / `ArrowRight` | 复用 `ownsKey()`；`event.defaultPrevented`、IME `isComposing`、Ctrl/Alt/Meta/Shift 一律不处理；仅当前预览为最上层弹层时生效；连续按键走函数式 `stepIndex`，不丢步 |
| 内容级 | `FilePdfPreview` | `PageUp` / `PageDown` | 仅 PDF 就绪且事件属于当前预览（无更高层弹层）；输入框/文本域/select/contentEditable/video/audio/role=slider 不劫持；无纵向溢出直接翻页，有溢出先滚动，到边界才翻页；单次事件只做一件事 |
| 缩放 | 各渲染器 | `Ctrl/⌘ + 滚轮` | 继续由 `useCtrlWheelZoom` 提供；PDF 与缩放按钮共用 `zoomStep()` |
| 关闭 | 全局弹层栈 | `Escape` | 不改优先级；一次只关一层 |

- 文件级导航与 PDF 页码是两套状态：一次按键绝不既改文件索引又翻 PDF 页。
- 其他弹层（确认框、菜单）打开时，底层预览不响应箭头/翻页；不新建全局键盘管理器。

#### PDF 内容级导航

- 页码工具条：`页码 [‹] [输入] / 总页数 [›]` 形成控制组；输入框保留直达，回车/失焦提交；
  合法整数钳制到 `[1, numPages]`，空/非法输入恢复当前页，重复提交当前页不重渲染。
- 所有页码路径（上一页、下一页、输入提交、PageUp/PageDown）复用同一个 `goToPage/stepPage`
  入口：钳制、去重、输入草稿同步、滚动恢复只有一份实现。
- 翻页后从新页顶部展示：页码提交时置「页首恢复」标记，等新渲染任务完成且仍是当代结果后
  `scrollTop = 0`；旧页异步结果代际不匹配时丢弃，不覆盖新页滚动。纯缩放、窗口尺寸变化不重置位置；
  点击当前页不重置。
- 缩放语义：`mode` 是基准（page / width），`zoom === 100` 才是「完整执行当前适应模式」；
  非 100% 时两个适应按钮都不呈选中态（`aria-pressed=false`），百分比显示自定义状态并用
  Tooltip 说明「相对于适应基准的倍率」；点击适应按钮 = `setMode(...)+setZoom(100)`。
- 总页数使用等宽数字与固定最小宽度，加载完成前后不抖宽；单页 PDF 保留页码信息、翻页按钮禁用。

#### 兼容性与禁止项

- 继续复用：`FilePreviewContent`、`previewKind`、`revisionKey`、`requestId`、`useMediaPreviewUrl`、
  媒体 token tracker、图片 Blob URL tracker、PDF `renderTask` 取消 / `loadingTask` 销毁、
  面板 `suspended` 互斥、文件大小上限与本地资源策略。
- 禁止：第二套文件数组/索引/灯箱状态；在渲染器内复制文件导航；用 CSS 隐藏旧 footer 导航再渲染新导航；
  用全局 CSS 覆盖其他 Dialog；用隐藏溢出解决响应式；在预览会话内预读整个目录内容。
- 文件级导航只改现有 `selectIndex` 派生索引，不预加载文件内容；PDF 仍只渲染当前页。

#### 验证口径

- 组件：`QuickPreviewDialog.navigation.test.tsx`（索引/边界/单文件/连续操作/尺寸稳定/头部序号）、
  `QuickPreviewDialog.preview.test.tsx`（回归）、`previewKind.test.ts`（会话外壳纯函数）、
  `FilesWorkspacePanel.previewPane.test.tsx`（A→B 交接）、PDF 页码/滚动/快捷键用例。
- 纯 CSS 规则守卫只能证明策略存在，不能替代真实像素布局；真实尺寸与视觉稳定性必须走运行态检查。


## 11. 回收站可靠性收敛（2026-11-21）

本轮不新增 IPC 命令，也不改变删除范围；改动集中在清空结果语义、扫描准入、占用声明、普通文件批量回收验证、异常条目索引语义与前端选择缓存。

### 11.1 分层资源锁

`fsops::RecycleClaims` 用两张表表达两个层级：

- `volumes: HashMap<bin_root, ClaimEntry>`：整卷清空；
- `entries: HashMap<(bin_root, record_key), ClaimEntry>`：单条恢复/永久删除。

`try_claim_entry` 先检查同卷是否被整卷独占（`volume_wide=true`），再检查同条目是否被其他任务占用；同一任务重复声明同一 ID 幂等。`try_claim_volume` 在该卷已被清空、或仍存在任何条目操作时拒绝。冲突不再用「字符串完全相同」判断。

| 请求 A | 请求 B | 结果 |
|---|---|---|
| D 盘 A 条目 | D 盘 A 恢复/删除 | 拒绝 |
| D 盘 A 条目 | D 盘清空 | 拒绝 |
| D 盘清空 | D 盘 A 恢复、D 盘 B 删除 | 拒绝 |
| D 盘清空 | C 盘 A 恢复 | 允许 |
| C 盘 A 条目 | D 盘 A 恢复 | 允许 |
| D 盘 A 条目 | D 盘 B 恢复 | 允许 |

不同卷仍然并行。`ClaimsGuard::drop` 调用 `release_job`，覆盖正常结束、取消、失败与 panic 展开；`Scheduler` 用 `catch_unwind` 捕获执行体 panic，把任务收尾为 failed（`"任务执行体异常中止"`），避免 worker 线程消失后占用声明永久残留。

### 11.2 清空取消语义

`recycle/volume.rs::EmptyOutcome` 把单卷清空分为五态：

| 结果 | 含义 |
|---|---|
| `CancelledBeforeStart` | 执行指令未下发，没有任何条目被删除 |
| `CancelledAfterStart { batches }` | 指令已下发，已确认 `batches` 批完成，其余未知 |
| `Completed` | 子进程退出码 0，且复核已无配对条目 |
| `Failed { code, message }` | 明确失败（`EMPTY_REMAINS` 或 4/5 之外的其他非零码），可能已删一部分 |
| `Unverified { code, message, batches }` | 退出码 4/5、无退出码或 15 分钟无进展；不能当作成功 |

`may_have_deleted()` 只有 `CancelledBeforeStart` 返回 false。`fsops::plan_empty_outcome` 是纯函数：

- 启动前取消 → skipped + `RECYCLE_CANCELLED`，不标 stale；
- 启动后取消 → skipped + `RECYCLE_CANCELLED_AFTER_START`，标 stale 并重新对账；
- `Completed` + 索引对账失败 → partial + `INDEX_UPDATE_FAILED`，不是纯 Shell 失败；
- `Failed` / `Unverified` → failed + 原始码，标 stale 并重新对账。

`RecycleService::follow_up` 保证扫描进行中不并发启动第二个扫描：只置位标记，`run_sync` 收尾并发出 `recycle:sync-done` 后取走一次；若仍有 `state='stale'` 的卷，再 `start_sync(true)` 补跑一次。标记只取一次，不形成轮询或重试环。`SyncAdmission::Throttled` 与 `Running` 分开，节流不登记补扫。

### 11.3 普通文件批量回收的三态验证

`file_workspace/mod.rs` 新增 `SourceState { Gone, Present, Unknown }` 与 `source_state(path)`：

- `NotFound`、Win32 2/3 → `Gone`；
- `PermissionDenied`、共享冲突及其他错误 → `Unknown`；
- 刻意不使用 `Path::exists()`，它会把权限错误吞成 false，误判为「已删除」。

`classify_recycle_outcome(state, code, aborted)` 的判定：

| 源状态 | Shell 整批结果 | 结果 |
|---|---|---|
| Gone | code 0 或未中止 | ok |
| Gone | aborted | ok（中止前已处理的条目确实已移走） |
| Gone | code != 0 | `FS_OP_UNVERIFIED`（无法证明是本次移入回收站还是其他进程删除） |
| Present | code 0 | `FS_OP_IO`（Shell 说成功但源仍在） |
| Present | aborted | `FS_OP_CANCELLED` |
| Present | code != 0 | `shell_delete_code(code)` |
| Unknown | 任意 | `FS_OP_UNVERIFIED` |

新增稳定错误码 `FS_OP_UNVERIFIED`（`fs_op_category` → `unknown`）。`shell_delete_code` 补全 `DE_*`（0x71/0x78 拒绝访问、0x72 路径过长 → VALIDATION、0x7C/0x74 源不存在、0x75/0x76 占用、0x7A 只读）与 Win32 5/2/3/32/33/1223。

仍保留**每批一次** `SHFileOperationW`（500 项 1 次），未改为 `IFileOperation`：逐项证明需要 sink 的 `PostDeleteItem`，整条普通文件删除链路要重写；本轮把不可证明的情况标成 `unverified`，不伪造成功。这是已评估的取舍，不是遗漏。

### 11.4 `missing_data` / `unreadable` 的索引移除语义

`recycle::index::supports_native_action(state)` 只有 `present` 返回 true。`start_purge` 据此分流：

- `present`：走 Shell 真删除；
- `missing_data`（`$I` 在、`$R` 已丢失）与 `unreadable`（元数据损坏或只有 `$R` 的孤儿）：**不调用 Shell**，只写墓碑并移除索引行，逐条返回 `status=ok` + `code=RECYCLE_INDEX_ONLY`。

文案分别说明「数据已不存在」「孤儿数据仍在回收站目录」「$I/$R 未改动」。禁止直接删除未知 `$I`/`$R`；索引移除不是磁盘清理。

墓碑（`recycle_restored_metadata`）保证旧扫描快照不把已移除条目写回。只有 `$R` 的孤儿使用 `(meta_len, meta_mtime) = (0,0)` 墓碑；扫描的 `forget_tombstones` 阶段不会丢弃 `(0,0)` 墓碑，否则下一轮扫描会把孤儿重新写回。`ResolvedItem` 新增 `anomaly` 字段（如 `ORPHAN_DATA`）。

### 11.5 前端选择与缓存解耦

`RecycleWorkspaceView.tsx` 的选择改为 `selectedIds: Set<string>` + `selectedMeta: Map<string, RecycleItem>`，不再从页面缓存派生：

- 页面缓存按 6 页淘汰时不丢选择；批量恢复与批量删除使用同一范围 `[...selectedIds]`；
- 详情新增 `detailSnapshot`：缓存页淘汰后仍能显示打开时的快照；查询条件变化、任务终态、同步完成、关闭详情都会清空，不显示过期详情；
- 异常项全选时按钮与确认文案为「从索引移除」+ `fw.recycle.purgeBodyIndexOnly`；混合选择使用 `fw.recycle.purgeBodyMixed`；详情对异常项隐藏「恢复」按钮并显示 `fw.recycle.indexOnlyHint`；双击异常项不再发起恢复；
- 删除「部分选中项尚未加载」提示——选择已不依赖缓存。

### 11.6 测试清单

| 命令 | 结果 |
|---|---|
| `npm run cargo -- test --lib recycle::` | 62 passed / 0 failed / 3 ignored |
| `npm run cargo -- test --lib fsops::` | 26 passed |
| `npm run cargo -- test --lib file_workspace::` | 84 passed / 0 failed / 1 ignored |
| `npx vitest run src/components/files/RecycleWorkspaceView.test.tsx` | 21 passed |

本轮新增：清空处置计划 4 个、准入与补扫 3 个、分层锁 5 个、孤儿/缺失数据不复活 2 个、状态判定 1 个、回收站验证 11 个。普通单测不触碰真实回收站：清空用纯状态机 + 子进程退出码映射；批量回收用 `shell_seam` 测试替身（mock 内真实删除临时文件）；符号链接用例在环境无法创建链接时跳过并打印「未执行」，不伪造通过。

## 15. R14 专业预览与目录内嵌检查器架构（2026-11-23，R14.2 修订 2026-11-24）

### 15.1 组件职责（没有第二套预览引擎）

```text
FilePane（活动窗格）
  ├─ effect: buildPreviewSelection(selectedPaths, visibleEntries, paneId, dirPath)
  │     → onPreviewSelectionChange(snapshot)            [逐层透传 SplitRender → SplitWithDivider]
  └─ renderInspector(availableWidth) 插槽 → 渲染在 .fw-pane-body 右列
FilesWorkspacePanel
  ├─ handlePreviewSelectionChange（校验 paneId === activePaneId）
  ├─ QuickPreviewDialog → FilePreviewContent → File{Text,Image,Pdf,Video,Audio}Preview
  └─ FilePreviewPane（内嵌检查器，实例唯一）→ FilePreviewContent（同一个组件）
```

- `previewKind.ts` 仍是类型判定的唯一入口（新增 `isMarkdownExt` / `isDelimitedExt` / `isJsonExt`，不新建词表）。
- `FilePreviewContent` 是弹窗与检查器**唯一**的内容分发点：谁都不再直接调用 `FileTextPreview` 等。
- `FileTextPreview` 是文本/Markdown 的唯一渲染通道；`useTextPreview` 是唯一读取点。
- CSV/TSV 表格与 JSON 树形是 `FileTextPreview` 的**模式分支**（`CsvTableView` / `JsonTreeView`
  只接收已解析结构），不是新的预览器，`FilePreviewContent` 仍只按 `kind=text` 分发。
- 检查器的**实例归属**是面板层（`FilesWorkspacePanel` 持有唯一 `FilePreviewPane` 元素与状态），
  但**渲染位置**在活动目录窗格内（R14.2）：`FilePane` 的 `renderInspector(availableWidth)` 插槽
  把它放进 `.fw-pane-body` 的右列，`SplitRender` 只对 `activePaneId` 对应窗格传入插槽。
  实例唯一 ⇒ N 个窗格不会产生 N 套播放器/PDF worker；位置随活动窗格移动 ⇒ 检查器仍然属于「正在看的那个目录」。
- 布局契约（R14.2）：`.fw-pane`（列）→ 标签栏 / 工具栏 / `.fw-pane-body`（行：`.fw-pane-content` + 检查器）
  / `.fw-pane-footer`（行：条目计数在左，`DetailsSummary` 紧随右侧，共用一条上边框）。
  `.fw-pane-content` 仍是 `position: relative`，供拖拽方向预览等覆盖层锚定；选中操作条已按 §22.1
  改为 pane 真实布局行，不再依赖浮层定位。`.fw-pane-body` 不再设 `position: relative`，检查器也没有 `is-overlay` 浮层分支。
  检查器自身不画边框/圆角（外框由窗格卡片提供），分隔线由 8px `ui-resizer` 画，避免双线。
- 顶部工具栏按 `.fw-root` 内容宽度做容器查询：`≤1240px` 隐藏按钮文字、模板入口，把次要操作
  收成图标（动作保留 `data-tip` 与「更多」菜单）；`≤760px` 再把页名视觉隐藏；`>1240px` 恢复完整文案。
  「保存为布局模板」不再固定占用宽窗工具栏，只在「更多」菜单与布局抽屉内提供，避免与抽屉按钮重复；
  撤销/重做也不再常驻，统一收进「更多」菜单。页名 `.fw-toolbar-name` 在窄区用 1px + `clip-path`
  视觉隐藏而不用 `display:none`，保留读屏文本；761–1240px 仍显示页名，因为 734px 的工具行能单行放下。
  1200×760 原生窗口（内容区 690px）实测工具栏高 **48.8px**（原两行 84.8px），垃圾桶仍 30×30
  位于动作组内、右缘 844.4px，未溢出 879.2px 的组右缘。
- 顶栏垃圾桶是独立拖放目标 `.fw-trash-drop`（30×30，常态可见、虚线边框，命中区向四周扩 6px），
  只在 `files` 数据源渲染；文件拖拽进入矩形时由组件登记 `FwDropZone = {type:"trash", paneId:TRASH_DROP_PANE_ID}`，
  松手后 `FilesWorkspacePanel` 统一调用 `fsDeleteJobStart(paths, false, operationId)`，语义固定为
  「移入回收站」，不复用目录移动/复制，也不触发永久删除。垃圾桶不使用绝对定位浮层，不遮挡列表；
  标签拖拽和外部载荷不登记该落点，`finishFwDrag` / 取消 / 卸载都会清空落点。
- 宽度基准是窗格主体实测宽度（`FilePane` 内 ResizeObserver，只在有插槽时建立，4px 粒度），
  不再用整页宽度：`fitPreviewPaneWidth(width, availableWidth)` 先按「列表至少 340px」收敛；
  检查器始终内联，没有 `previewPaneOverlay` 或浮层状态；`availableWidth = 0` 表示未实测，
  退回持久化宽度。
- 密度契约（R14.2）：检查器是窄列（280-720px），内部 chrome 必须按宿主降级，不能靠整页宽度办事。约定：
  ① 紧凑规则按**宿主类** `.fw-preview-pane` 命中（`preview.css` / `files.css`），不按容器宽度：
  检查器宽度是动态的（280-720，还要再被「列表 340px」收敛），把阈值写成容器查询会在边界附近时紧时松
  （R14.2 实测：上限 520px 时 `(max-width: 520px)` 在用户窗口下就未命中）；快速预览弹窗是
  `.fw-preview-dialog`，不含该宿主类，天然不受影响；
  ② 隐藏文字必须补可访问名（`aria-label` + `data-tip` 由组件提供，CSS 只做 `display: none`），
  否则图标按钮在窄宽度下失去语义；③ 信息头元信息按语义分组：`fw-file-head-facts`（大小 · 时间）
  作为一组 `inline-flex`，路径与它**并排**（`flex: 1 1 60px` + 省略号截断，完整路径在
  「详细信息」页和 `复制路径` 里），禁止让分隔符 `·` 成为独立 flex 子项（会独占一行）；
  ④ 页签、头部、底部操作的内边距在同一宿主作用域里收紧，但控件命中高度不得低于 24px（WCAG 2.5.8）；
  ⑤ 预览内的缩放条（HUD）按钮 `white-space: nowrap` + `flex: 0 0 auto`，容器 `flex-wrap: wrap`——
  宁可整块换行，也不允许把「适应窗口」拆成两行把 HUD 撑高。
  目标是顶部固定 chrome ≤200px：360px 实测 180px，404-720px 实测 149px（工具栏 404px 起压到一行）。

### 15.2 选择联动时序与竞态

1. `FilePane` 只在 `isActivePane` 为真时上报；离开活动态时清空签名。
2. 上报内容是**纯函数快照**（目标 + 统计），不读文件、不写 Store。
3. 面板只接受 `snapshot.paneId === store.activePaneId` 的上报；旧窗格晚到回调直接丢弃。
4. 渲染时再次校验 `previewSelection.paneId === activePaneId`，因此活动窗格切换的同一帧内
   旧目标不会闪现（无需在 effect 里清状态，避免「子 effect 先发布、父 effect 后清空」）。
5. 目录轮询每 4s 刷新 listing（对象身份变化）：`FilePane` 用签名字符串去重，
   同一选择不会周期性重推。

### 15.3 文本渲染管线

```text
fsReadText(path, 512 KiB)            ← 唯一磁盘读取
  → normalizeNewlines（CRLF→LF）      ← 展示/搜索/解析共用同一份文本
  → 行切片（≤5000 行渲染预算）
  → highlightSource（≤160k 字符；否则降级）
       / parseMarkdown（阅读模式，≤5000 行 / 20000 节点）
       / parseCsvText（表格模式，完整文本 → 行 / 列 / 单元格预算）
       / buildJsonTree（树形模式，完整文本 → 节点 / 子项 / 层级预算）
  → renderTokens / Markdown AST / CsvTableView / JsonTreeView → React 节点
  → 搜索命中：findTextMatches → renderTextWithMatches（mark.is-active）
```

- 高亮与命中都只生成 React 节点，绝不拼 HTML 字符串。
- 模式切换（阅读 ↔ 源码、表格 ↔ 源码、树形 ↔ 源码）、换行、行号、字号、搜索全部只操作内存数据，不触发 IPC。
- 复制使用原始读取内容；搜索/渲染使用规范化文本，两者偏移口径一致（同一份 LF 文本）。
- **结构化视图必须吃完整文本**：CSV/JSON 用 `viewContent` 而不是 5000 行切片——JSON 切片会被截成非法、
  CSV 会静默漏行；行/列/节点预算由各自解析器承担并回报截断标记。
- 表格与树没有字符偏移，因此**不显示**文件内查找；查找能力在源码模式（以及 Markdown 阅读模式）保留。

### 15.4 安全检查表

| 风险 | 处置 |
|---|---|
| Markdown 内嵌 HTML / 脚本 | 不解析为 HTML；按源码块展示并标注「不执行」 |
| `javascript:` / `data:` 链接 | `sanitizeLinkHref` 白名单（http/https/mailto）；其余渲染为不可点击文本 |
| 相对链接 | 本地文件预览无可靠基准，拒绝并降级为文本 |
| 远程图片 | 不自动加载，只显示替代文本 |
| 链接点击导航整个应用 | `<a>` 一律 `preventDefault`，交 `openExternalUrl`（系统浏览器，`opener:default`） |
| 超大文件 DOM 膨胀 | 512 KiB 读取上限 + 160k 高亮上限 + 5000 行渲染上限 |
| 旧请求覆盖新文件 | 组件以 `key={path}` 重挂载；读取回调带 `cancelled` 守卫 |

### 15.5 性能预算与已知边界

| 项 | 预算/边界 | 行为 |
|---|---|---|
| 文本读取 | 512 KiB | 超出显示截断提示；复制只含已读部分 |
| 语法高亮 | 160,000 字符 | 超出关闭高亮，保留纯文本与搜索 |
| 渲染行数 | 5,000 行 | 超出只渲染前缀并提示；复制仍为完整内容 |
| 搜索 | 500 命中 / 2,000,000 字符 / 200 字符查询 | 超出标记截断，不阻塞 UI |
| Markdown 解析 | 5,000 行 / 20,000 节点 / 深度 6 | 超出标记 `truncated`，不抛错 |
| CSV 解析 | 2,000,000 字符 / 2,000 行 / 120 列 / 400 字符单格 | 逐级标记 `chars/rows/cols/cellTruncated` |
| CSV 渲染 | 600 行 × 40 列 | 超出提示切源码视图（不假装渲染了整张表） |
| JSON 结构 | 2,000,000 字符 / 3,000 节点 / 200 子项 / 64 层 | 超字符上限 → `too-large` 不解析；超节点/子项/层级 → `truncated` |
| 详细信息 | 每路径 1 次 `fs_stat`，LRU 32 | 切换选择不重复 IPC；失败可重试 |
| 面板宽度 | 280-720 硬天花板的范围内再受「列表至少 340px」收敛 | 始终内联，不再有按宽度切换的浮层抽屉 |

### 15.6 持久化与兼容

- 只扩展既有设置键 `file_workspace_layouts` 的 `PersistedState`：新增可选
  `previewPane { open: boolean, width: number }`。**不新增设置键、不新增 SQLite 表。**
- 归一化：非对象 → 视为缺失（关闭 + 360）；`open` 非布尔 → false；`width` 非有限数 → 360；
  宽度钳制 280-720 并取整（旧存档 520 及以下照常读取，不需要迁移）。
- 旧数据/旧备份缺少该字段 → 面板关闭，布局、标签、收藏目录完全不受影响（版本号仍为 1）。
- 每次开关/宽度提交走既有 600ms 防抖串行写入链；拖拽过程只改本地草稿。

### 15.7 禁止的第二套实现（R14 复核）

| 能力 | 唯一实现 | 本轮确认 |
|---|---|---|
| 预览类型判定 | `preview/previewKind.ts` | 新增 `isMarkdownExt` 后仍唯一 |
| 预览内容分发 | `preview/FilePreviewContent.tsx` | 弹窗/检查器都走它 |
| 文本读取 | `preview/useTextPreview.ts` | 模式切换不重新读盘 |
| 语法高亮 | `preview/codeHighlight.ts` | 不含第二份关键字表 |
| Markdown 解析 | `preview/markdownParse.ts` | 零依赖，不引入第三方引擎 |
| CSV/TSV 解析 | `preview/csvParse.ts` | 组件内不再写引号/分隔符逻辑 |
| JSON 结构解析 | `preview/jsonTree.ts` | 不做第二套树构建或 JSON 美化器 |
| 搜索 | `preview/textSearch.ts` | 不调用文件 IPC |
| 选择状态 | `useFilesWorkspaceStore.selection` | 检查器不建 selectedPaths |
| 暂存架/回收站/传输 | 既有 `shelf` / `recycle` / `mobile_sync` | 检查器只调用既有命令 |

### 15.8 结构化视图（CSV / TSV / JSON，FW-PREVIEW-005）

- 归属：`FileTextPreview` 的模式分支，不新建预览器、不新增读取通道；`FilePreviewContent` 仍只认 `kind=text`。
- 判定：`isDelimitedExt`（csv/tsv）、`isJsonExt`（仅 `json`；`jsonc` 允许注释，保持源码视图）。
- 口径：RFC 4180 引号（引号只在字段起始生效、`""` 还原、引号内允许分隔符与换行）；
  分隔符嗅探（`.tsv` 固定 Tab，其余取引号外出现最多的候选）；表头是启发式且**可手动纠正**。
- 失败策略：JSON `invalid` / `too-large` 强制回源码并展示解析器消息与位置，树形按钮 `disabled`，
  绝不显示半成品树；CSV 解析不会失败，只有预算降级标记。
- 能力边界（明确不做）：文件内查找、排序、列宽拖拽、冻结列、虚拟滚动；超宽表提示切源码视图。

---

### 15.9 快速预览会话、键盘与交接边界（2026-12-05）

- `PreviewSelectionSnapshot.entries` 来自 `FilePane.visibleEntries`；直接预览事件与 `openPreviewFromPanel` 都复制这份实际可见顺序，不从目录缓存建立第二份导航列表。`QuickPreviewDialog.snapshot` 只在 requestId 改变时排除目录并定位目标；失败不伪造命中，保留原路径并提供诊断。
- 弹窗独占文件索引，按钮与方向键共用 `stepIndex → selectIndex`；同步游标只解决同一提交前的连续事件。舞台轨道是内容的兄弟节点，文件切换不会重挂载按钮。`previewSessionLayout` 在首次渲染由请求快照确定外壳，不依赖 current 的 effect 修正尺寸。
- `keyboardOwnership` 统一输入、contenteditable 祖先、滑块、媒体、复合控件及最上层弹层判定。弹窗只处理左右键，PDF 只处理 PageUp/PageDown，IME 与修饰键不穿透。PDF 的 goToPage/stepPage 负责页码去重与边界；滚动复位由当前 renderSeq 的有效渲染完成消费，不使用定时器。
- `mode + zoom` 中 100% 完整执行当前适应模式；其他百分比代表相对于该基准的自定义缩放，不显示适应按钮选中态。
- `returnPreviewToPanel` 是唯一选择写入点：先 fsStat 按 samePath 校验目标，再检查 requestId、交接尝试序号及来源目录；成功才写 store 选择并关闭弹窗。临时构造目标不得把来源 entries 覆盖为单文件。弹窗用局部 pendingReturn 同步阻止交接期间继续切文件，业务选择和有效性仍归容器。
- 检查器在弹窗打开时通过 suspended 卸载内容；交接成功才重新挂载。继续由各渲染器释放 token、停止媒体元素、吊销 Blob URL 和取消 PDF renderTask。没有新增预览引擎、全局键盘管理器或持久化状态。
- 从快速预览进入内置编辑沿用当前请求与来源目录校验，以当前文件及预览会话中仍可编辑的条目启动来源窗格的编辑会话。列表中的原选区保留。CodeMirror 的查找栏作为编辑对话框的子层注册到弹层栈，避免外层提前截获 Esc 并触发关闭编辑器。

## 16. 全局 / 项目文件现场作用域（2026-11-23，数据作用域 Phase 1）

依据：`docs/architecture/TaskDock-Global-Project-Data-Scope-Architecture.md` §7 / §14 Phase 1。
目标只有一条：**文件工作区可以在页内切换「当前项目 / 全局文件」两种浏览现场**，而项目隔离只作用于
浏览现场与布局状态，不代表目录被项目拥有，也不构成目录访问权限边界。

### 16.1 现场键与默认规则

| 项 | 规则 |
|---|---|
| 现场键 | `global` 或 `project:<projectId>`，与既有 `file_workspace_layouts.states` 完全一致，不新增键、不升级版本 |
| 默认 | 顶栏已选项目 → `project:<id>`；未选项目 → `global`（不自动选第一个项目） |
| 用户显式切换后 | 项目切换不再改写作用域：全局现场在所有项目之间共用（A → B 保持 `global`） |
| 作用域 vs 项目选择 | 页内切换只改 `viewScope`，不清空、不改写 `workspace_active_project`，不新增第二个项目选择器 |

`global` 是常驻键：`states` 仍受 `MAX_STATES = 8`（设置校验与服务端 `settings.rs` 同口径）限制，
但超限时 **LRU 只淘汰最旧的项目态，绝不裁掉 `global`**（`persist.ts` 读取侧与写入侧同一规则）。
因此最多保留 7 个项目现场 + 1 个全局现场。

### 16.2 hydration 与竞态

- 项目切换与作用域切换共用一条 hydration 通道，以 `hydrateGenRef` 代次令牌丢弃过期落地。
- `hydrate()` 先 `flushPendingPersist()`：待写的 ≤600ms 编辑按**旧键**落盘，不会串到新键。
- 全局现场不订阅 `project.rootPath`：项目根变化不会重载全局现场（避免把项目现场混进全局浏览）。
- 只有项目现场把 `project.rootPath` 作为首个窗格的默认落点，并作为 `projectRoot` 传给 `FilePane`
  （空态「当前项目」入口与打开文件夹的默认目录）；全局现场该值为 `null`。

### 16.3 UI

- 工具栏标题区新增分段控件：`当前项目 · {项目名}` / `全局文件`；回收站数据源不显示该控件
  （回收站是全局视图，仍显示项目标识）。
- 未选项目时「当前项目」段不可用，`data-tip` 说明原因；全局段恒可用。
- 长项目名按 `max-width: 320px` 截断，完整路径走 `data-tip`；不做第二套分段控件样式
  （复用 `fw-source-switch` / `fw-source-btn`，只补截断与禁用态）。

### 16.4 明确不做

- 不复制、不移动、不删除任何文件；不改项目根目录，不做 `rootPath` 权限沙箱。
- 不合并项目收藏夹与全局收藏夹：`pinnedDirs` / `recentDirs` 仍按现场保存。
- 不改模板语义：自定义模板与最近模板仍在 `states` 之外，全局共享。
- 搜索对话框的项目根来源（`workspaceSearchSources`）保持现状；全局现场不自动打开项目根。

### 16.5 验证（本批）

- `src/components/files/FilesWorkspacePanel.scope.test.tsx`（新增 5 例）：默认进项目现场、
  切全局不清项目选择、全局现场跨项目保留、项目现场 A→B 立即换场、未选项目时项目段禁用。
- `src/lib/filesWorkspace/persist.test.ts`（+2 例）：读取侧与写入侧超限时均保住 `global`。
- 定向执行：`npx vitest run src/components/files src/store/useFilesWorkspaceStore.test.ts src/lib/filesWorkspace`
  → 64/65 文件通过；唯一失败 `columnWidths.test.ts` 与本批无关（该测试与其被测源码相对 HEAD 均无改动，
  属基线失败，待列宽任务处理）。
- `npx tsc --noEmit` 只剩 `src/workbench/ProjectWorkspacePanel.tsx(877,11)`（他人未提交的
  `NovelOverviewSummary` 改动引入，本批文件无类型错误）。

## 17. R14.1 预览版本、生命周期与搜索范围（2026-11-23）

### 17.1 预览版本（PreviewRevision）

- 类型：`{ path, size: number | null, modifiedMs: number | null }`，由 `lib/filesWorkspace/previewRevision.ts`
  从目录条目构造，**零额外 IPC**；`revisionKey()` 小写归一路径并拼接 size/mtime，用于 `key`、签名与缓存键。
- 参与范式：`FilePane` 选择快照签名、`FilePreviewContent` 组件 key、`useTextPreview` /
  `useMediaPreviewUrl` / `FilePdfPreview` / `FileImagePreview` 的 effect 依赖、`FilePreviewPane` 的
  `statCache` 键。任何一处只按路径缓存都会导致同路径改写后显示旧内容。
- 刷新来源：目录工具栏刷新 / 目录事件（增删改名）/ **页面重新激活时强制重列一次**。
- 已知限制：FAT 2s、网络盘 1s 的 mtime 粒度内做「等长改写」时两字段都不变，revision 判为未变；
  显式刷新路径为「刷新目录后重新选择」或「离开页面再回来」，不新增轮询源，也不假装完全可靠。

### 17.2 active / suspended 生命周期

- `WorkbenchShell` 页面 keep 挂载，切页只是 `hidden`；`FilePreviewPane` 把 `pageActive=false` 与
  弹窗挂起合并成同一条 `contentSuspended`，**卸载内容组件**：音视频停止并释放媒体 token、
  PDF 取消渲染/销毁文档、图片吊销 Blob URL；不做 `display:none` 假暂停。
- 重新激活按同一 revision 重新挂载；代价是每次进页面重读一次正文（≤ 512KB）与重建 PDF，
  换取「后台绝无仍在播放的媒体 / 不持有 worker」。
- 弹窗与侧栏仍互斥：`suspended` 由面板传入，任何时刻只有一个播放器实例。

### 17.3 搜索范围与渲染范围

- 方案二（有界 + 明示）：搜索只扫描**实际渲染**的 `visibleContent`（最多 5000 行），命中计数、
  上一个/下一个、滚动定位与高亮全部基于同一偏移口径；超出渲染预算时工具栏出现范围警示，
  不显示未渲染区域的命中数。
- 方案一（有界虚拟化）保留为后续优化；当前未实现，理由是 5000 行文本 + 高亮 + 命中的虚拟化
  会改动渲染主链，收益低于本轮缺陷修复的稳定性要求。

### 17.4 路径边界与无障碍

- `selectedPaths` 过滤改用 `isSameOrChildPath`（路径分量比较）：`D:\Projects\A` 不再包含
  `D:\Projects\AB`；盘符根与 UNC 根同样成立。
- 检查器 `aside#fw-preview-pane` 与工具栏 `aria-controls` 真实对应（关闭时不声明）；
  tab 只在活动页声明 `aria-controls` 并指向存在的 tabpanel，双向 `aria-labelledby`。

## 18. R14.2.1 预览生命周期、请求身份与检查器插槽（2026-11-26）

基线 `ffdfba6`；本轮只改生命周期/请求身份/竞态，不动分层与 IPC 契约（`renderInspector`、事件名不变）。

### 18.1 「单一活跃引用」的 token 模型

`preview/useMediaPreviewUrl.ts` 原先只在卸载/换版本时释放，`markError` 只改状态 → 错误态仍持有
后端凭证。现在：

- `activeUrlRef` 记录**当前活跃**的 token，与 `url` 同源；`markError` 依次做：置空活跃引用 →
  `setUrl(null)` → `setError` → `setLoading(false)` → `releaseMediaToken(tracker, active)`。
- effect cleanup 用 `if (activeUrlRef.current === acquired) activeUrlRef.current = null` 再释放
  `acquired`，因此「错误路径已释放」与「卸载释放」不会互相代表；`createPreviewTokenTracker`
  的 `released` 集合是幂等兜底，最多一次 IPC。
- 三条不变量：错误态不持凭证；同一 token 只释放一次；请求在途被取消后，晚到的 token 到手即释放
  （`markError` 不会因为「URL 还没落到 state」而漏放）。
- 不改的分层：URL 仍只由 `previewToken.ts` 生成，媒体元素仍由 `mediaLifecycle.stopMediaElement`
  停止——token 释放解决后端凭证，元素停止解决播放，两者不可替换。

### 18.2 `requestId` 作为快速预览的身份边界

**旧方案（R14.2.1 之前，已废弃）** `requestKey`（paneId+dir+path+entries.length+size+mtime）在「关闭后同版本重开」时完全相同，
而弹窗的 `nav` 状态跨关闭保留 → 复用上次浏览位置。现在：

- `PreviewRequest` 增加必填 `requestId`；`PreviewRequestDetail = Omit<PreviewRequest,"requestId">`
  作为事件 detail 的公开类型——产生方（`FilesWorkspacePanel`）负责身份，消费方（`QuickPreviewDialog`）
  只读身份，避免双方各自拼 key。
- 面板用 `previewRequestSeq` 自增 + 时间戳生成 `fw-preview-${seq}-${Date.now()}`；`nav` 变成
  `{ requestId, index }`，`index` 仅当 `nav.requestId === requestId` 才沿用，否则按新请求的
  `foundIndex` 在**首次渲染**直接派生（不用 `useEffect` 二次修正）。
- `overrides`/`live` 的复位依赖由 `requestKey` 改为 `requestId`；旧请求的 IPC 结果通过请求身份
  比对丢弃。
- 语义边界：`requestId` 只保证「同一次打开」的浏览位置延续；目录重排、同名不同目录、版本变化
  都属于新请求的重新定位，不复用旧 index。

### 18.3 播放请求与媒体实例绑定（R14.2.2 修订：错误分类见 §19.1）

`FileAudioPreview.togglePlay` 原先把任何 `play()` rejection 都当解码失败。现在：

- `playAttemptRef`（每次用户播放 +1，`media.url` 变化也 +1）与 `mediaUrlRef`（同步当前 URL）
  给每次播放请求一个身份；rejection 回调依次判断：尝试已过期 → 元素已换（`audioRef.current !== audio`）
  → URL 不一致或 `!audio.isConnected` → 才进入错误分类（R14.2.2 起为 `classifyPlayFailure`，
  见 §19.1；R14.2.1 阶段的 `isDecodeFailure` 只区分「是否解码失败」，会把 `NotAllowedError`
  等未识别异常静默吞掉）。
- 归因结果为 `null`（`AbortError` 等正常中断）时静默，不显示错误。
- `fail` 增加实例守卫（旧元素的错误不改新实例状态），视频侧 `onError` 同样只处理当前元素。

### 18.4 检查器插槽：`renderInspector` 只给活动窗格

- `SplitRender` 对 pane 节点计算 `active = getState().activePaneId === node.paneId`，
  仅在 `active` 时把 `renderInspector` 传下去（`FilePane` 两处插槽位于互斥分支），因此结构上
  不可能同时存在两个检查器。
- 活动窗格切换时旧 `FilePreviewPane` 卸载：其 effect 结束拖拽会话、`stopMediaElement` 停媒体、
  `useMediaPreviewUrl` 释放 token——「旧检查器消失」与「旧媒体停止」是同一次卸载的两个结果。
- 已知约束：`SplitRender` 用 `store.getState()` 读活动窗格（**非订阅**），依赖父级 `FilesWorkspacePanel`
  因 `activePaneId` 变化重渲染来刷新 `active`。当前所有激活入口（行/标签/右键/快捷键）都会触发父级
  重渲染，实测（`FilesWorkspacePanel.inspectorPanes.test.tsx` 5 例 + 原生 4 窗格切换）成立；
  若将来新增「不经过父级状态」的活动窗格变更路径，需要改成 `useFilesWorkspaceStore` 订阅。
- 宽度仍是 store 值，不随窗格变化；尺寸规则集中在 `FilesWorkspacePanel`（280 下限、720 硬上限、
  列表 340px 预留），检查器始终内联，没有 900/500 之类浮层阈值。

### 18.5 `live` 的目录身份

`live` 从 `{listing, fetchedAt}` 变为 `{dir, listing, fetchedAt}`：`accept` 用 `samePath(prev.dir, dir)`
比较，跨目录一律替换；`liveEntry` 只有 `samePath(live.dir, request.dir)` 时才参与 stale 判定。
这消除「切目录后同名文件沿用上一目录 size/mtime 误报已修改」的路径，同时保留「弹窗打开期间内容稳定」。

## 19. R14.2.2 音频 `play()` 失败分类与验收指纹（2026-11-26）

本轮是 R14.2.1 的小范围收尾：只补错误分类与证据可追溯性，不改分层、IPC 契约、
`requestId` 语义与检查器插槽（见 §18.1–§18.5，本轮无变更）。

### 19.1 `play()` 拒绝的三档归因（取代 R14.2.1 的 `isDecodeFailure`）

`preview/FileAudioPreview.tsx` 导出纯函数 `classifyPlayFailure(el, cause)`，返回
`AudioPlayFailure = "blocked" | "format" | "generic"` 或 `null`（忽略）：

- **优先级**：元素 `el.error?.code` 是权威信号——3（`MEDIA_ERR_DECODE`）/4（`MEDIA_ERR_SRC_NOT_SUPPORTED`）
  → `format`，其余非零码 → `generic`；只有元素无 `MediaError` 时才看 rejection 的 `name`。
- **按 `name` 归因**：`AbortError` → `null`；`NotAllowedError` → `blocked`；
  `NotSupportedError`/`EncodingError` → `format`；其余（含普通 `Error`、无名异常）→ `generic`。
- **统一错误路径**：三档都走 `fail(el, failure)`——先 `stopMediaElement(el)`，再 `media.markError(t(key))`；
  因此终止错误态仍然经过 `markError`，token 立即释放（§18.1 的不变量不变）。
- **文案 key**：`fw.preview.playbackBlocked`（权限/策略）/ `fw.preview.playbackFormat`（格式/解码）/
  `fw.preview.playbackError`（通用）。映射表 `FAILURE_MESSAGE_KEY` 用
  `as const satisfies Record<AudioPlayFailure, string>` 收窄，满足 `t()` 的字面量 key 类型。
- **忽略路径**：过期播放尝试、元素已被替换、元素已卸载仍静默；旧 Promise 在 `audioRef.current !== el`
  时直接返回，不清新媒体实例、不动新 token。
- **重试**：进入 `PreviewError` 后点重试重新 `fsStat` + 重新申请 token，旧 token 不复用。
- **禁止回归**：不得恢复「所有 rejection 一律当解码失败」；也不得把未识别异常静默吞掉。
- **验证边界**：三档均在真实 WebView2 端到端跑通（注入 rejection），但 WebView2 窗口创建即
  `hasBeenActive=true`，系统级 `NotAllowedError` 在本应用不可稳定构造；因此 `blocked` 分支的
  系统策略来源仍只有单测与注入证据，不能当作真机策略已验证。

### 19.2 验收来源指纹

`scripts/acceptance-files-r14-1.mjs` 的汇总新增「来源指纹」段，独立写 `provenance.json`：
Git HEAD、工作区脏状态（逐条 `git-status.txt`）、HEAD↔工作区差异 SHA256
（`sha256('HEAD-DIFF' + 'git diff HEAD --binary' + 每个未跟踪文件的 'UNTRACKED <path> <sha256>')`）、
二进制 SHA256、**Vite 实际地址（取自吸附页面 URL，不取配置值）**、开始/结束时间、PASS/FAIL 计数。
`FW_TYPECHECK=1` 时额外产出独立 `typecheck.log` 与退出码；默认不跑，保持脚本原有耗时。
git 不可用或命令失败时只写「未记录（原因）」，不使用推测值。

脚本另有两个硬约束：

- **HEAD 起止对比**：`headAtStart` 在模块初始化时取，`headAtEnd` 在汇总时取；不同则写
  `headChanged=true` 与说明，避免「跑的过程中 HEAD 已经换人提交」被当成同一次来源。
- **窗口尺寸**：`Browser.getWindowBounds` 只反映原生窗口，WebView2 视口重排滞后；`resizeWindow`
  在尺寸命中后还要等 `clientWidth/Height` 变化并稳定两次（最多 3s）才返回实测值，超时返回
  `ok:false`。**不能因为 `getWindowBounds` 命中就判定布局已生效**——这一点由 `run-20261126-222938`
  第 15 项实测 973（1200 宽旧布局）暴露。

## 20. 网格三档尺寸、视图下拉与表头排序（2026-11-28）

> **2026-11-29 §22 修订**：视图下拉已改为列表/网格分段控件，网格三档度量、缩略图分型和
> 非当前排序列箭头行为均已调整；本节保留当日历史记录，当前口径以 §22 为准。

### 20.1 数据模型：`gridSize` 与 `viewMode` 正交

`ViewMode` 保持 `"list" | "grid"` 不变（避免破坏旧持久化的 `viewMode:"grid"` 与布局模板），
新增独立可选字段：

```ts
type GridSize = "small" | "medium" | "large";
interface FolderTab {
  viewMode: ViewMode;
  /** 仅网格有意义；旧数据缺省时回落 medium。 */
  gridSize?: GridSize;
}
```

- 新标签默认 `gridSize: "medium"`，不再沿用历史的 104px 小卡片作为默认。
- `PersistedTab.gridSize?` 以 `GRID_SIZES` 校验，非法值丢弃；`FILE_WORKSPACE_VERSION` 仍为 `1`，
  旧数据缺字段时 `restoreTab` 用 `persisted.gridSize ?? "medium"`，空列宽/旧布局模板不受影响。
- 布局模板保存/恢复跟随 `gridSize`；模板本身不是新的持久化版本。
- 未新增 `"list-small"` 等枚举值；列表模式忽略 `gridSize`，切回网格时保留上次档位。

### 20.2 卡片度量与虚拟化

`FileList.tsx` 的 `GRID_METRICS` 为唯一事实源（CSS 通过内联宽高消费，不复制第二套常量）：

| 档位 | 卡片 | 间距 | 缩略图显示 / 请求 | 图标 | 字号 |
|---|---|---|---|---|---|
| small | 104×116 | 8 | 72 / 96 | 34 | 11 |
| medium（默认） | 144×160 | 10 | 100 / 136 | 46 | 12 |
| large | 208×232 | 12 | 156 / 208 | 72 | 13 |

- 列数：`inner = clientWidth - 6*2 - 2`（`clientWidth` 已排除滚动条，2px 只作边框/取整余量），
  `per = floor((inner + gap) / (width + gap))`；
  真实可见宽度下最小 `1` 列（large 在 280–500px 窗格必须允许单列，不能横向溢出）。
  `clientWidth === 0`（jsdom/隐藏容器）保留 2 列占位，可见后由 `ResizeObserver` 重算。
- 虚拟行槽 `rowH = height + gap`；框选几何、滚动锚点、键盘上下移动全部读同一档位的
  `width/height/gap`，不再有 104×116 的硬编码分支。
- 缩略图请求随档位为 96/144/208，可能三档缓存并存，仍受既有有界缓存约束。

### 20.3 视图下拉

`FilePane` 顶部原「列表/网格」双态按钮改为 `DropdownMenu`（非原生 `<select>`），触发按钮
`.fw-view-trigger` 显示当前视图图标 + `ChevronDown`，`aria-label` 为「视图模式」。菜单四项：

1. 列表
2. 网格 · 小
3. 网格 · 中（默认）
4. 网格 · 大

选择网格项一次写入 `{ viewMode: "grid", gridSize }`；选择列表只改 `viewMode`，不清 `gridSize`。
网格模式保留无表头时的独立排序菜单；列表模式隐藏该 chevron，避免与表头排序重复并省工具栏宽度。

### 20.4 表头排序

- 四个列名是真正的 `<button class="fw-head-sort">`，整列可点（不是只点箭头）；
  当前列 `.is-sorted` 高亮，降序显示 `ArrowDown`，升序/非当前列显示 `ArrowUp`。
- 同列再次点击切换 `sortAsc`；换列时 `name`/`type` 默认升序、`modified`/`size` 默认降序。
- `aria-pressed` 表示是否当前排序列；`aria-label`/`data-tip` 由 `fw.sort.byColumn`、
  `fw.sort.headerAria` 生成，读屏能读出「按某列排序，当前升/降序；再次点击切换」。
- 列宽拖拽手柄 `.fw-col-handle` 仍覆盖在列边界上，优先命中拖拽；表头按钮本身不画背景，
  保持一行文字观感。
- **ARIA 结构**：表头含交互按钮，不能作为 `role="listbox"` 子项。列表容器因此拆成
  「滚动外壳」+「表头」+「`display:contents` 的 listbox 包装（只包行/空态）」；
  `display:contents` 不生成盒，虚拟化绝对定位与滚动几何保持不变，表头在 DOM 上位于 listbox 之前；
  翻页「加载更多」按钮也放在 listbox 外（位于行之后），避免按钮成为 listbox 子项。

### 20.5 兼容与已知边界

- 滚动锚点仍只记录 `viewMode`，不记录 `gridSize`；跨档位重启后按文件名+像素偏移近似恢复，
  未逐档验证像素级精确。
- 旧 104×116 卡片只在 small 档保留；任何依赖默认 168 行高的测试需显式按 medium 计算。
- 列表表头排序与网格排序共用 `sortField/sortAsc`，不存在第二套排序状态。

## 21. 文件工作区 P0 功能正确性整改（2026-11-28）

本节记录对主 Agent 独立验收所发现 P0 缺陷的根因修复，不改变文件工作区的整体分层、Store、
任务服务或回收站实现。所有路径语义仍以 `pathUtils` 为唯一入口。

### 21.1 删除后的选择清理

- 三个入口（右键菜单、键盘 Delete/Shift+Delete、顶栏垃圾桶拖放）统一走
  `fsDeleteJobStart → registerFileJob → finishFileJob → showDeleteJobOutcome → removePathsFromSelections`。
  永久删除仍使用独立的 `deletePermanent` 确认与后端永久删除语义，不与回收站混用。
- `confirmedSucceededPaths(report, requestedPaths)` 只把 `entries[].status === "ok"` 且 source
  命中请求路径的条目视为成功；路径比较用 `normalizePath(...).toLowerCase()`，返回调用方原字符串，
  保持 Store 与 FileList 的路径键一致。
- 报告缺失、任务状态丢失、报告条目为空、报告仅覆盖部分请求时，不推断其余项目成功；
  删除路径显示 `fw.queue.reportUnavailable` 并返回 `unknown` / 空成功集合，选择集合保持不变。
- 失败、跳过、部分完成、取消的未执行项都保留选择；三处入口共用同一结果处理，不各自实现清理规则。
- 不论终态如何都失效父目录缓存，避免删除后列表仍显示旧条目。

### 21.2 Ctrl+A 的整目录语义

- `dirCache.loadAllDir` 的所有路径键统一经 `joinPath` 生成，分页使用后端 `nextOffset`；
  每页并入同一目录缓存并 `notify`，支持去重、进度回调与 `AbortSignal` 取消。
- 上限为 `SELECT_ALL_MAX_ENTRIES = 20_000`、`SELECT_ALL_MAX_PAGES = 64`。超限抛
  `DirLoadLimitError`，取消抛 `DirLoadAbortedError`，两者都不写入目录错误态，也不改变原选择。
- 缓存已完整时同步全选；缓存不完整时先弹出“全选整个目录”进度对话框，显示真实已加载项数/页数并可取消。
  完成后 `setSelection` 使用整目录真实路径；失败、超限、取消均不改选择，不允许把已加载分页伪装成完整全选。
- 该语义覆盖 `C:\` 根目录、普通目录与 UNC 目录；现有虚拟列表、大目录分页与缓存结构未改。

### 21.3 多选大小统计

- `selectionSummary.ts::summarizeSelection` 复用既有 `FsEntry` / `SelectionMetadata`：
  文件与目录分别计数；目录只计数、不递归扫描、不把目录大小计入总字节。
- 文件 `size === null`、非有限值或负值计入 `unknownSizeCount`，不再以 `entry.size ?? 0` 累加。
- `FilePane`、`DetailsSummary`、`previewSelection` 共用该统计。底栏在完整时显示总大小，不完整时显示
  “已知大小 + N 项大小未知 + 文件夹未计入大小”，保持紧凑布局。

### 21.4 大目录操作预演门禁

- `needsRecursivePreview(paths, effect)` 不再只按 `paths.length` 判断：先按复制 20 / 移动 10 的顶层阈值快速判定，
  否则调用一次 `fsStat(paths)`；只要存在 `kind === "dir"` 就强制走 Rust `preview_transfer` 递归预演。
- `previewRequiresConfirmation(preview, effect)` 在 `complete === false`、存在 `inaccessible` 或递归条目数达阈值时
  要求显式确认；确认按钮在“不完整统计”时必须先勾选确认。
- 预演异常直接中止操作，不静默降级为直接复制/移动。确认执行前再次验证目标目录仍存在且为目录、源文件存在性，
  并重新 `detectTransferConflicts`，不使用过期冲突列表。

### 21.5 队列控制反馈

- `OperationQueueBar` 的暂停、继续、取消统一经 `handleControl` `await` 调用；成功、后端 false、IPC 异常分别映射
  到 `actionPauseOk/actionResumeOk/actionCancelOk`、`actionRejected/actionEnded`、`actionFailed`。
- `actionBusyRef` 同步闸门与按钮禁用避免同一事件循环重复 IPC；点击前用 `currentFileJobs()` 检查最新状态，
  过期快照但任务已结束时只提示 `actionEnded`，不再发请求。
- 默认最多显示 2 条任务，其余通过 `fw.queue.more` 展开；活动、历史与 local 条目都可访问，后端 `JobRegistry`
  仍是唯一任务权威。

### 21.6 窄窗格检查器

- `previewLayout.ts` 固定 `PREVIEW_LIST_MIN_WIDTH = 340`、`PREVIEW_STACK_BREAKPOINT = 620`（280 检查器 + 340 列表）；
  `shouldStackPreviewPane(width)` 在宽度未知（0）时不误判。
- `FilePane` 按主体实测宽度给 `.fw-pane-body` 加 `is-inspector-stacked`；窄于断点时改为上下布局：
  列表全宽在上，检查器固定在底部 `height: clamp(150px, 38%, 260px)`、`width: 100%`，隐藏横向 resizer。
- 不恢复遮挡式浮层；宽窗格仍保持左右并排。320/400/527/619 走上下布局，620/900/1200 保持并排。

## 22. 文件工作区 UI 精修（2026-11-29）

本节只调整文件工作区内部的信息层级、密度和响应式收敛，**不改写 FilePane/FilesWorkspacePanel、
不新增 Store、不新增文件操作服务**；`useFilesWorkspaceStore`、`fileJobs`、`fsops` 和回收站仍是唯一实现。
第 20 节的网格度量与视图下拉、第 21.6 节的检查器宽度策略由本节覆盖，其余结论继续有效。

### 22.1 选中操作条：真实布局行与状态分层

`FilePane` 的选中操作条从 `.fw-pane-content` 内 `position:absolute; bottom:0` 的覆盖层，移到
`.fw-pane-body` 与 `.fw-pane-footer` 之间的 pane 子项：

```
.fw-pane
├─ tabbar / toolbar / filter
├─ .fw-pane-body（内容列 + 检查器列，可收缩）
├─ .fw-selection-bar（flex: 0 0 auto；仅 selectedPaths.length > 0）
└─ .fw-pane-footer（目录计数 + DetailsSummary）
```

- 操作条 `min-height:30px`、横向 `overflow-x:auto`，不再使用绝对定位、`bottom` 或 z-index；
  列表可用高度由 flex 真实收缩/恢复，不靠额外 `padding-bottom` 掩盖。
- 动作按选择状态分层：
  - 0 项：不渲染操作条；
  - 单选 + 检查器开启：只保留数量、“更多操作”、取消选择；打开/预览/定位/复制路径/暂存架/属性
    由检查器负责；
  - 单选 + 检查器关闭：主区提供打开、预览、定位、复制路径、暂存架；
  - 多选：主区提供复制、剪切、删除、批量重命名、暂存架；多窗格额外提供“移动到”。复制到、比较、
    复制路径和仅单文件可用的重命名/打开方式/终端/文件信息/系统属性收进“更多”。
- 多选时不会在主区和“更多”菜单里重复复制/剪切/删除；复制路径只在多选且主区没有该入口时出现。
- `fw.menu.nativeProps` 统一为“系统属性…”，内部元数据入口为“文件信息”，防止两套属性概念混用。
- 多选数量只由操作条显示一次；`DetailsSummary` 通过 `omitSelectedCount` 不再重复“已选 N 项”，
  仍展示文件/目录拆分、已知总大小、未知大小和目录未计入提示。

### 22.2 列表排序表头

- 只有 `sortField` 对应的当前列渲染 `.fw-head-sort-direction`：升序 `ArrowUp`、降序 `ArrowDown`，
  并使用 `--accent` 强调色。
- 非当前列只渲染 `.fw-head-sort-hint`，CSS 默认 `opacity:0`；hover / focus-visible 时 `opacity:0.4`，
  不再永久显示向上箭头。
- 列头仍是整列 `<button>`，`aria-pressed` 表示当前排序列；列宽拖拽手柄 `.fw-col-handle` 覆盖列边界，
  拖动不会触发排序。排序仍写 `FolderTab.sortField/sortAsc` 并随布局持久化。

### 22.3 网格卡片分型与度量

`GRID_METRICS` 仍是唯一几何事实源；CSS 只消费内联宽高，不复制常量：

| 档位 | 卡片 | 行距 | 媒体缩略图显示 / 请求 | 文档图标容器 | 图标 | 字号 |
|---|---|---|---|---|---|---|
| small | 104×110 | 8 | 64 / 88 | 56 | 28 | 11 |
| medium（默认） | 144×140 | 10 | 88 / 120 | 76 | 42 | 12 |
| large | 208×196 | 12 | 144 / 192 | 104 | 62 | 13 |

- `GridCell` 按类别选择绘制策略：图片/视频使用 `thumb` 真实缩略图；Markdown/TXT/JSON/CSV/XML/代码/
  其他文档和文件夹使用更小的 `docThumb` 图标容器，不为普通文档生成缩略图。文件夹以 `--accent`
  轻量底色区分；音频使用类型图标（无封面时不伪造）。
- 视频仅在已有真实缩略图时叠加 `.fw-cell-play` 播放标识；时长不额外扫描，不新增 IPC。
- 卡片高度与 `rowH = height + gap`、`gridCols`、滚动总高、锚点恢复、框选 `marqueeHitTest`、
  拖拽命中区全部继续读 `GRID_METRICS`，视觉尺寸与几何尺寸一致。
- 文件名最多两行：`-webkit-line-clamp: 2`、`word-break: normal`、`overflow-wrap: anywhere`，
  中文正常换行、英文优先按词换行，连续字符才强制断行；`data-tip` 提供完整文件名，不覆盖相邻卡片。
- 选中态沿用全局强调色背景/边框，焦点沿用列表同一 1px 强调色 outline；剪切态降低内容透明度，
  拖拽目标沿用虚线强调描边。

### 22.4 列表/网格切换与密度、排序

- 工具栏视图入口改为 `.fw-view-switch` 分段控件，列表/网格各一个按钮，当前档 `.is-active` +
  `aria-pressed=true`；不再需要先打开菜单。
- 网格模式新增独立密度菜单（`fw.pane.gridDensity`，小/中/大）与独立排序菜单（字段 + 升降序）；
  列表模式仍由表头排序，不重复渲染排序菜单。
- `<=620px` 隐藏直接密度/排序入口，合并为 `.fw-narrow-view-trigger`（`fw.pane.viewOptions`）；
  宽窗格不显示该折叠入口。
- 视图、密度、排序都写各自 `FolderTab`，保持每标签独立持久化；不新增 Store 或第二套状态。

### 22.5 检查器宽度、文件头与空态

- `previewLayout.ts` 新增 `PREVIEW_PANE_MAX_RATIO = 0.45`；`previewPaneMaxWidth(available)` 同时受
  720 硬上限、`available - 340` 列表保底、`floor(available*0.45)` 比例上限约束，下限 280：
  1200 → 540，900 → 405，700 → 315，620 → 280；`available=0`（未实测）仍按 720 处理。
- `FileInfoHeader` 的 panel 变体改为三层：图标 + 完整文件名（`flex:1`、单行省略、title 全文）、
  类型/扩展名合并（如 `Markdown · .md`，PDF 这类大小写相同只显示一次）+ 大小 + 修改时间、
  路径独占一行并省略；文件名不再与路径互挤。
- `FilePreviewPane` 新增可选 `directory: InspectorDirectoryOverview`。无选择时展示轻量目录概览：
  目录名、路径、已加载数量、当前可见文件/目录数量、列表/网格、是否仍有未加载项、加载中/真空目录/
  筛选无匹配提示与基础操作提示。统计来自 `visibleEntries` 一次 reduce 与现有 `dirState`，不递归扫描、
  不新增 IPC；无 `directory` 时回退原简洁空态。
- 关闭/重开检查器、拖拽宽度、双窗格切换仍沿用既有 store 与 ResizeObserver 生命周期，不新增浮层。

### 22.6 工具栏搜索与窄窗格收敛

- `.fw-searchbox` 宽度改为 `clamp(140px, 18cqw, 240px)`，`min-width:120px`、`max-width:240px`；
  地址栏 `.fw-crumbs` 保持 `flex:1 1 auto` 优先吃掉剩余宽度。
- `<=620px` 搜索框固定 140px 并收起低频视图设置；`<=460px` 搜索框落到第二行、地址栏保留最小 72px；
  `<=380px` 再收起历史、筛选、隐藏文件三个低频入口，并隐藏 footer 的次要元信息（大小/时间），
  只保留条目名/计数与“详细信息”，保证 320px 第一行不横向溢出、footer 不出现不可读残片。
- 以上只改工具栏与 footer 内部收纳，不改变搜索规则、筛选语义或历史目录数据。

### 22.7 兼容与边界

- 持久化契约不变：`file_workspace_layouts` 版本仍为 1，仅继续使用既有 `viewMode/gridSize/sortField/
  sortAsc/previewPane` 字段；旧数据缺字段按既有默认归一化。
- 网格新度量为视觉与几何同步变更，旧测试中 104×116 / 144×160 / 208×232 的断言更新为新值；
  small 档不再保留历史 116 高。
- 320/400/527 等窄窗格检查器仍走 21.6 的上下内嵌；操作条、工具栏和状态栏均不恢复遮挡式浮层。

### 22.8 选择视口保持与焦点清理

- 操作条出现会真实压缩列表高度；单选变化后，`FilePane` 只对唯一选中项调用
  `scrollIntoView({ block:"nearest", inline:"nearest" })`，确保底部行/卡片不会被新出现的操作条裁掉。
- 框选的 `cancel` / `commit` 阶段设置一次性 `skipSelectionScrollRef`，不让自动滚动打断拖拽；
  Ctrl+方向键只移动 roving focus、不改变选中数量，因此不会被这条规则拉回。
- 网格列数跨档（检查器开合、分隔条、窗格宽度）和底部内嵌检查器开合会改变换行/可视高度，只在
  下一帧把唯一选中卡片拉回视口；不跟随每个像素的 ResizeObserver 更新滚动。
- 选择从有到无时同步清空 roving focus；面板 Escape 与“取消选择”按钮同样清焦点，避免无选择时
  仍残留类似选中态的焦点轮廓。
- 以上均为布局/视口行为，不读写业务数据，不改变选择状态、不新增滚动持久化字段。

## 23. 文件工作区专项修复（2026-12-01）

> 完整缺陷清单、取舍、风险与回滚见
> [`docs/files-workspace/remediation-2026-12-01/README.md`](../files-workspace/remediation-2026-12-01/README.md)。
> 本节只固化**数据契约**，供实现与评审对照；接口契约不变。

### 23.1 目录分页与状态裁决

- 后端 `fs_list_dir` 契约不变：`nextOffset` 是绝对偏移，`hasMore` 只表示
  「因条数/扫描预算停止且目录尚有未读条目」；前端禁止 `offset + scanned` 累加。
- 前端 `DirState` 新增 `limitReached`（达到 100,000 条安全上限，停止自动翻页），
  其余字段语义不变；`loading` 只允许该键**最新 `reqSeq`** 清除。
- 请求开始必须同步 `loading=true` 并通知订阅者；响应与 `finally` 一律按 `reqSeq` 裁决，
  旧请求不得清除新请求的 `loading` / `inflight`，也不得写 `error`。
- `loadMore` 失败保留已加载条目；`loadDir(force=true)` 失败保留已有 `listing`，
  首次加载失败才进入整块错误态。
- `ensureDir` 是窗格挂载/切标签的唯一入口：30s 内复用缓存，过期走签名探测，
  不覆盖已加载分页；手动刷新与文件操作后的失效仍走 `refreshDir` / `invalidateDirs`。

### 23.2 搜索完整性

- 窗格搜索/筛选在 `hasMore=true` 时不得只过滤已加载分页：复用
  `FileSearchSessionController` + `searchWorkspace`（当前目录、`maxDepth=0`、
  `fs_list_dir` 分页遍历），支持取消与页级进度。
- 结果达到 `PANE_SEARCH_MAX_RESULTS`（20,000）或存在失败目录时必须显示
  「结果不完整」，禁止静默截断。
- 职责边界：`dirCache` 只做列表缓存；`workspaceSearch` 是遍历/匹配唯一实现；
  `FilePane` 只做条件映射与展示决策。

### 23.3 缩略图版本键

- 前端缓存键与后端缓存输入一致：`path + modifiedMs + size + maxPx`；
  列表刷新得到新版本即自动换键，旧图不再命中。
- 每键请求代次裁决乱序；显式失效入口 `invalidateThumbnail(path)` /
  `invalidateThumbnailDir(dir)`，用于手动刷新与文件操作完成。
- 队列满时丢弃最旧未执行任务必须回调一次 `null`（不写负缓存），
  可见卡片不得永久停留在等待态。

### 23.4 文件任务唯一事实源

- 后端 `fsops::JobRegistry` 是 job-backed 操作唯一权威；`fileJobs.ts` 是唯一前端投影。
- `OperationQueueBar` 按任务 ID 去重；本地 `operationQueue` 只服务无后端快照的遗留 IPC。
- 高 IO 并发由 Rust 固定 2 worker 控制；移除只包住 `*_job_start` 的前端并发槽。

### 23.5 事件与平台边界

- `taskdock-fw-*` 事件名与 detail 类型统一收敛到 `src/lib/filesWorkspace/events.ts`。
- `src-tauri/components/files/` 登记为旧源码副本（不参与构建、不再修改）；
  `src/components/files/` 是当前唯一实现入口。
- Windows 使用 `ReadDirectoryChangesW` 即时重载；非 Windows、监听预算耗尽或线程
  创建失败时降级为签名轮询 + 手动刷新，功能不阻塞。

### 23.6 后端分页性能结论（2026-12-01 实测）

- 100,000 条目录、生产页大小 8,000：13 页读完，总耗时 **1,760ms**，
  最慢单页 **231ms**（Windows 真机，测试临时目录）。
- 被 `offset` 跳过的条目只做迭代、不取 metadata，因此重复 `read_dir` 的成本
  在 100k 内可接受；**不引入**带 TTL/容量的后端枚举会话或游标分页。
- 继续保留 `nextOffset` 绝对偏移契约；若未来前端上限提高或出现慢盘退化，
  再以本基线为对照重新评估。

---

## 24. Windows 系统能力扩展（Proposed，2026-12-03）

### 24.1 定位

本章只登记目标设计与模块边界摘要，不改变 §1–§23 的现状事实。完整规范见
[`docs/files-workspace/windows-integration/`](../files-workspace/windows-integration/README.md)，
状态为 `Proposed`；目标 API、类型和错误码均为拟议，不代表已存在。

### 24.2 目标分层

```text
FilePane / FileList / Sidebar / Dialogs
  → src/lib/filesWorkspace/* Facades
  → bridge.ts（IPC 类型契约）
  → Tauri commands（薄适配器）
  → Rust 领域模块（known_folders / volume_catalog / attributes / folder_size / archive /
     network_drive / device_eject）
  → Windows Shell / COM / OLE / Win32 适配层
```

依赖方向不得反转：Rust 领域模块不依赖 React，Windows API 封装不依赖 UI，UI 不直接处理原生句柄。

### 24.3 边界摘要

- Known Folders 使用 `SHGetKnownFolderPath`，不以 `%USERPROFILE%` 拼接代替。
- 卷身份以 Volume GUID 为主，盘符与 mount path 是可变映射；容量不可读返回 `null`。
- 属性修改只开放 `readonly` / `hidden` / `archive`，逐项报告，不改 ACL。
- 目录大小分析后台、有界、可取消；2026-12-06 实际报告复用资源扫描的 `cancelled/truncated/skippedErrors/skippedLinks/excludedProtected`，不另加原拟议 `complete` 字段，当前实现见 §28.1。
- ZIP 复用 `FW-ARCHIVE-001`，解压前预览，禁止 Zip Slip、解压炸弹和静默覆盖。
- 网络驱动器与设备安全弹出不保存明文凭据、不强制卸载、不结束占用进程。
- 系统剪贴板导出写真实 `CF_HDROP`，不改变工作区内部 `Ctrl+C` / `Ctrl+X` 语义。
- 可选 Shell 原生菜单必须先 Spike，且不阻塞其他阶段。

### 24.4 与现状的关系

- 现有 `file_workspace`、`fsops`、`recycle`、`clipboard`、`shelf` 能力继续复用，不重建操作引擎。
- 新增 10 个 Feature（`FW-WIN-001`–`005`、`FW-VIEW-001`、`FW-CLIP-002`、`FW-NET-001`、
  `FW-DEV-001`、`FW-SHELL-001`）已在
  [`docs/features/files-workspace.md`](../features/files-workspace.md) 登记；本章不重复状态表。
- 2026-12-03 Phase 1 已落地 `file_workspace/known_folders.rs`、`file_workspace/volume_catalog.rs`
  与 `fs_known_folders_list` / `fs_volume_catalog_get` / `fs_volume_catalog_refresh` 命令；
  `resource_cleanup::volumes::collect` 通过适配器复用卷目录，文件工作区导航展示系统目录与
  卷容量/在线状态。上述为 2026-12-03 的实现记录；整体规范仍为 `Proposed`。后续 Windows Dev 验证与未执行的 Release 边界见[专项报告目录](../files-workspace/windows-integration/README.md)。

### 24.5 Phase 1 第二轮：阻塞域、真实快照与降级

第二轮的接口、前后调用链和证据见[专项报告](../files-workspace/windows-integration/03-Phase1第二轮收口与验收报告-20261204.md)。库存枚举、逐卷探测、逐 Known Folder 探测和 UI 状态是不同的故障域：不能用空列表掩盖错误，也不能因某 Win32 调用阻塞而无上限补起线程。

- Known Folder 解析和路径检查在有上限的后台槽执行，调用方异步等待；多个入口共享同一飞行中批次与短缓存。等待截止只撤销等待，不取消 Win32/文件系统调用，槽位在调用实际返回前不释放。
- 卷目录先收集库存，再按本地 4 个槽/800 ms 和远端 2 个槽/500 ms 探测；库存不完整与逐卷探测失败都可显式表达，合法成功项保留。只有稳定身份匹配时才能借用旧容量；远端盘符改绑的快照不能互相继承。
- 兼容命令与资源清理使用同一后端缓存，不自行探测；兼容 DTO 需要传达降级或失败，不能将未知容量归一成真实 0。
- 不自动建目录，不从路径推定读写权限，不实施设备级弹出。

## 25. Phase 1 最终收口：采样准入、工作槽与真实调用链（2026-12-05）

本章是 §24 的落地补充，只描述**当前代码事实**（`src-tauri/src/file_workspace/sample.rs`、
`known_folders/service.rs`、`volume_catalog.rs`、`volume_catalog/{probe,windows}.rs`）。
验收记录见 `docs/acceptance/files-workspace.md`，
测试口径见 [`docs/testing/files-workspace.md`](../testing/files-workspace.md)。

### 25.1 四个故障域与本轮边界

| 域 | 代码位置 | 是否有界 | 表达方式 |
| --- | --- | --- | --- |
| 库存枚举 | `volume_catalog/windows.rs::catalog`（`FindFirstVolumeW` 等） | 端到端等待有界（`CATALOG_WAIT`），原生调用不可取消 | `FS_VOLUME_ENUMERATION_*` / `FS_VOLUME_ENUMERATION_TIMEOUT` |
| 单卷探测 | `volume_catalog/probe.rs::probe_entries` | 有界（本地 4 槽/800 ms、远端 2 槽/500 ms） | 逐卷 `errorCode`，`FS_VOLUME_PROBE_PARTIAL` |
| 资源缓存 | `volume_catalog.rs::reconcile` / `publish_catalog` | 纯函数 | `partial` + 逐项 `stale` |
| IPC 等待 | `Sample::get` + `catalog_within` | 有界（每个调用方各自截止） | 陈旧快照或显式 `Err` |

四者不能互相替代：把库存失败写成空数组、把探测超时写成 0 容量、把 IPC 超时写成「没有卷」都是禁止的降级。

### 25.2 `Sample<T>`：唯一缓存与唯一飞行代

`Sample<T>`（`file_workspace/sample.rs`）只做四件事，**不是通用任务框架**：

1. **短 TTL 缓存**：`last: (Instant, T)` + `force` 绕过；TTL 命中直接返回克隆，不进入阻塞池。
2. **单飞（single-flight）**：`running: Option<watch::Sender>`；第一个调用方把构建闭包送进
   `spawn_blocking`，其余调用方 `subscribe()` 同一代。**每个领域只有一个 Sample 实例**
   （`known_folders` 的 `FolderService`、`volume_catalog` 的 `CatalogCache`，均为 `OnceLock`），
   因此不存在第二套缓存。
3. **代际由所有者发布**：构建闭包结束时写 `last` 并 `send_replace`；即使**所有**调用方都已放弃等待，
   结果仍写回 `last`，下一次请求直接命中。这是「调用方超时不等于取消原生调用」的落点。
4. **stalled 标记**：某一代已有调用方超时后 `stalled_at = Some(Instant)`；同代后续调用方
   立即返回陈旧结果，不必为同一个不可取消的原生调用反复等满截止时间。原生调用返回时
   `running = None; stalled_at = None` 一起清空。

`Sample::get` 里没有 `Condvar`、没有同步等待：等待点是 `watch::Receiver::wait_for` 的 async future。
每个领域最多只有一个 `spawn_blocking` 在跑（`running` 守卫），因此**枚举线程数上界是常量**
（卷目录 1、Known Folders 1），不随请求数增长。

### 25.3 `WorkerSlot`：谁持有槽，什么时候释放

两处工作槽的语义一致，但预算独立（不同故障域不能共用配额）：

| 归属 | 槽数 | 去重键 | 截止 | 释放时机 |
| --- | --- | --- | --- | --- |
| `volume_catalog/probe.rs::ProbeBudget` | 本地 4 / 远端 2（`OnceLock` 进程级） | `probe_path` 小写 | 本地 800 ms、远端 500 ms（请求级） | **worker 线程返回后** `drop(slot)` |
| `known_folders/service.rs::Budget` | 4（每实例） | `SPECS` 索引 | 800 ms（请求级） | **worker 线程返回后** `drop(slot)` |

规则：

- 槽由 **worker 线程**持有，请求返回/超时/窗口关闭都不释放；因此「请求超时」不会伪装成
  「原生调用已结束」，也不会把同一路径的第二次探测并发起来（`Claim::Busy` →
  `FS_VOLUME_PROBE_IN_FLIGHT`）。
- 队列满时直接 `Claim::Full` 并停止派发，不无限 spool 线程；剩余项以 `FS_VOLUME_TIMEOUT` 收尾。
- 结果的「是否准时」由 **worker 发送时刻**（`sent_at <= deadline`）判定，而不是请求读取顺序：
  worker 在截止前完成的探测必须被采纳，即使调用方是在截止后才取到它。
- 已发布过的身份（`Event::Identity`）在容量调用阻塞时仍然保留，避免「网络盘卡住 = 没有任何卷」。

### 25.4 库存枚举阶段的端到端阻塞风险（评估与处理）

**结论：风险现实存在，已修复；未引入独立枚举线程池，而是给代际加调用方截止时间。**

依据（源码 + Windows API 行为）：

- `FindFirstVolumeW` / `FindNextVolumeW` / `GetVolumePathNamesForVolumeNameW` / `QueryDosDeviceW`
  都在 **所有者线程内同步执行**（`windows.rs::enumerate_inventory`）。这些调用没有超时参数，
  也无法被取消。
- 失联的网络映射卷、被拔出的可移动介质、停滞的文件系统过滤驱动（同步/杀毒/加密）会让
  上述调用长时间不返回；`GetVolumePathNamesForVolumeNameW` 甚至会走 SMB 超时。
- 在 2026-12-04 的实现里，这一阶段**没有独立超时**：`Sample::running` 会一直是 `Some`，
  所有后续 `fs_volume_catalog_get` / `fs_places` / `resource_snapshot` 都 `subscribe` 到同一个
  永不完成的代 → 该进程的卷目录与资源快照**永久挂起**（不是慢，而是不再返回）。

处理（`volume_catalog.rs::catalog_within` + `Sample::{last_completed, stalled, mark_stalled}`）：

- `CATALOG_WAIT = 2500 ms` 只限制**调用方**等待；`tokio::time::timeout` 丢弃 future 不会取消
  `spawn_blocking`，代际继续跑完并写回 `last`。
- 超时结果不新建分支：走与「库存枚举失败」完全相同的 `publish_catalog(items: [], error_code)` →
  `reconcile` 把历史条目降级为 `stale` + `status=unknown` + `captured_at` 保留，外层
  `partial=true` + `FS_VOLUME_ENUMERATION_TIMEOUT`；**无历史时返回 `Err`**，不返回空列表。
- 不允许因超时产生重复枚举：`running` 守卫 + `stalled` 快路径；超时**不会**清空 `running`。
- 已知限制（必须保留在文档里）：一个真正永久挂起的原生调用会让该进程的卷目录**长期停留在
  陈旧状态**（每次刷新都返回 `FS_VOLUME_ENUMERATION_TIMEOUT`）。这是「不可取消的 Win32」的
  固有代价，比整体挂起可控：UI 有明确错误码、历史容量可见、导航不会把未验证卷当成可用。
  真正恢复只能等待原生调用返回或重启进程；**不通过**新建线程池绕过（那会随刷新次数无界增长线程）。

### 25.5 真实 IPC 调用链（Phase 1）

```text
文件工作区 UI（FilesWorkspacePanel / OpenFolderDialog / Sidebar）
  → src/lib/bridge.ts（fsPlaces / fsKnownFoldersList / fsVolumeCatalogGet / fsVolumeCatalogRefresh）
  → src-tauri/src/commands/file_workspace.rs（薄适配：force 解析、错误映射）
  → file_workspace::listing::places()            ─┬→ volume_catalog::catalog(force)
                                                   └→ known_folders::list()
  → volume_catalog::catalog_within → Sample<CatalogResult>::get
  → build_catalog → volume_catalog/windows.rs::catalog
       ├─ enumerate_inventory: FindFirstVolumeW / FindNextVolumeW（+ GetVolumePathNames…）
       │                        GetLogicalDrives / QueryDosDeviceW
       └─ probe::probe_entries（每卷一个 worker 线程，受 ProbeBudget 约束）
             └─ probe_volume: GetDriveTypeW / WNetGetConnectionW /
                              GetVolumeNameForVolumeMountPointW /
                              GetVolumeInformationW / GetDiskFreeSpaceExW
  → publish_catalog（reconcile：last-known-good、身份匹配、partial 计算）
```

资源清理侧与导航侧消费**同一个**后端快照，不自行枚举：

```text
resource_snapshot → catalog(false).await（先加入共享采样代）
                  → spawn_blocking(ResourceCleanupState::snapshot)
                  → resource_cleanup::volumes::collect(catalog) → project() → DiskSnapshot[]
fs_places        → listing::compose_places(catalog, folders) → Place[]（含 catalogPartial）
```

`fs_volume_keys`（`file_workspace::volume::volume_keys`）是**唯一**不经卷目录的旁路：它按路径
调 `GetVolumePathNameW` + `GetVolumeNameForVolumeMountPointW`，同步执行、只用于「同卷/跨卷」
判定，失败时回退盘符键并默认按跨卷复制。该旁路不参与导航与容量展示，本轮未改造，作为
§25.6 的残留风险登记。

### 25.6 残留边界（本轮不修）

- `fs_volume_keys` 为同步命令（最多 500 个路径），死链网络路径可能拖慢该次 IPC；它只影响
  「默认复制/移动」判断，不影响卷目录与导航。
- 目录挂载卷（无盘符）、USB、光驱、网络映射盘的真实枚举/探测只在有该设备时才能验证，
  本轮验收环境不具备，标记 `NOT_RUN`。
- 文件工作区完整面板标记 `workbenchOnly`：主窗口（`FullView`）不渲染该入口，页面挂在
  统一工作台宿主；主窗口 CDP 通道无法覆盖页面级布局走查（见验收记录）。

## 26. 地址栏命令意图与终端类型（2026-12-05）

专项规范见 [`windows-native-operations/`](../files-workspace/windows-native-operations/README.md)；本节只记结构与契约事实。

```text
FilePane 地址栏（编辑态）
  → classifyAddressInput(raw, dir)              纯函数：navigate | open-terminal | navigate-up | noop | invalid
      ├─ navigate      → useFilesWorkspaceStore.openInPane(pane, path, "replace")
      ├─ navigate-up   → store.navigate(pane, "up")
      ├─ open-terminal → fsOpenTerminal(dir, terminalKind)
      ├─ noop          → 关闭编辑态，不改导航历史
      └─ invalid       → 保留输入 + 行内说明（不导航、不执行）
  → bridge.ts fsOpenTerminal(path, terminalKind?: "cmd"|"powershell"|"pwsh"|"wt")
  → commands::file_workspace::fs_open_terminal(path, terminal_kind: Option<FsTerminalKind>)
      → terminal_working_dir(target)      目录用自身 / 文件用父目录
      → terminal_plan(dir, kind)          纯数据：program + args + fallback_to_cmd
      → spawn_in(dir, program, args)      Command::new + 逐项 arg + current_dir（无 Shell 字符串）
```

约束与事实：

- **解析与执行分离**：分类器是纯函数（无 IPC / 无文件系统 / 无进程）；后端仍是唯一安全边界，
  受保护目录与路径存在性仍由 `validate_local_path` / `ensure_not_protected` 决定。
- **类型即白名单**：`FsTerminalKind` 用 serde 枚举反序列化，未知值在进命令前就被拒绝
  （原生实测：`unknown variant bash, expected one of cmd/powershell/pwsh/wt`）。
- **默认与显式分离**：`None` = WT 优先 + CMD 回退；显式 = 只启动该终端，缺失返回
  `FS_TERMINAL_NOT_INSTALLED:<kind>`，其他失败返回 `FS_TERMINAL_LAUNCH_FAILED:<kind>`。
  参数只允许静态值（cmd `/K`、PowerShell `-NoLogo`、WT `-d <dir>`），不接受任何用户输入拼接。
- **入口位置**：条目右键保留原行为（文件→父目录、文件夹→自身）；目录空白处新增
  「在此文件夹中打开终端」，目标固定为当前窗格目录，不读也不改选择；无目录空态不提供该入口。
- **已知观测边界**：Windows 11 默认终端会把 conhost / Windows Terminal 交接给既有宿主，
  `cmd`/`wt` 可能没有独立子进程与主窗口标题，窗口级原生证据只能观测到 IPC 成功。

## 27. 条目菜单的路径文本（B1，2026-12-05）

`FilePane` 使用既有选择快照与当前窗格目录，调用 `pathCopyText` 生成每项一行的文本或禁用原因。解析 Windows 盘符和 UNC 共享根，仅做字符串处理；跨根整批拒绝。沿用 `copyText` 写入受控的文本剪贴板，和工作区内文件复制/剪切分离。菜单分组使用 `DropdownMenu` 既有分隔线，不影响危险操作确认。详见 [B1 边界](../files-workspace/windows-native-operations/03-分阶段实施计划与接口边界.md)。

### 本地操作菜单第一批（2026-12-05）

菜单打开时保留作用域、窗格、标签、目录和路径快照。目录空白、单文件、单文件夹和多选分别生成公共菜单项，回收站使用自己的数据源。新建模板只预填名称，确认时调用现有创建服务；Windows 文件创建和重命名均以拒绝覆盖方式提交。

`FW_EVENT.requestTransfer` 的 `target` 可指向窗格标签与目录快照，或要求打开原生目录选择器。菜单同时携带 `source`（作用域、窗格、标签、目录）。`useMenuTransfer` 校验来源和选区，目录选择成功后进入 `FilesWorkspacePanel.requestTransfer`。预演、冲突确认和入队前复核目标，后端队列负责已提交任务。旧事件省略目标时沿用窗格选择器。Breaking Change: No。IPC、数据库及内部剪贴板快捷键沿用原契约。

终端沿用受信程序解析与独立的工作目录参数。Windows 启动参数按 `CommandLineToArgvW` 规则编码，让带空格目录中的普通反斜杠、引号前反斜杠及末尾分隔符均能完整传给程序。

## 28. 磁盘、目录大小与 ZIP（2026-12-06）

### 28.1 目录大小复用资源扫描

`FilePane` 目录详细信息与 `VolumeDetails` 共同使用 `FolderSizeSummary`，经
`resourceDiskAnalyze(path, scanId?)` → `resource_disk_analyze` → `resource_cleanup/analysis.rs`。
资源管理页面继续使用同一引擎；不新增拟议的 `file_workspace/folder_size.rs` 或第二套递归算法。
`resource_disk_cancel(scanId)` 以扫描身份请求协作取消；报告沿用 `ResourceDiskScanReport` 并追加
`cancelled` / `excludedProtected`，前端可选兼容旧后端。Breaking Change: No；原单参数分析兼容，无数据库变化。

扫描只在用户启动时运行；协作时间预算为 8 秒，另有 24 万条目、深度 40、2 个扫描并发和每次扫描 64 个打开目录句柄的上限。
关闭、隐藏或换路径请求取消，代际隔离防止旧结果回填；检查点取消和时间预算均不等于打断单次系统 I/O。
不跟随链接/重解析点，UNC、映射网络盘、设备路径和带重解析点祖先的扫描根不支持；取消、截断、读取错误、跳过链接时展示已扫描范围。
命令层取得实际 `protected_dirs`，扫描根做保护校验，`ScanScope` 在遍历和打开目录前排除保护树及其别名；
结果不返回保护内容名称、字节或文件数，只显示排除说明，并视为部分统计。
大小为可读文件的逻辑字节和，不参与原有 `FsStat.size`、多选已知大小或整卷容量计算。

### 28.2 卷详情与系统动作

`OpenFolderLocations` 在每个卷行提供独立详情按钮，`VolumeDetails` 原地展示库存的卷标、文件系统、
类型、状态、容量、采集时间与全部合法挂载点。容量仍只取 `volume_catalog`，不新增卷探测缓存。
打开挂载点走原导航；Explorer 复用 `fs_reveal`；驱动器属性复用 `fs_show_properties`，仅传库存公布的
真实盘符根。无盘符时不把挂载目录属性标成驱动器属性。刷新复用 `fs_volume_catalog_refresh`；
无容量不填 0，stale/不可用状态可见。设备安全移除、格式化与卷标修改保持独立边界。

网络映射/断开由 `commands/file_workspace_network.rs` 单独承载。`fs_map_network_drive` 在一次性 STA
线程调用 `WNetConnectionDialog1W`，系统收集连接与凭据选项；不传用户名/密码。断开确认绑定盘符和
库存 `volumeId`，后端先 `WNetGetConnectionW` 复核身份，再 `WNetCancelConnection2W(force=false)`。
只断开所选本地盘符，不按 UNC 断开其他会话；成功同时移除该映射的持久化配置。共享在途槽保留到原生工作真正结束，
断开等待 10 秒超时只返回 pending 类错误，不假报取消或成功。完成后强制刷新库存并失效路径卷键缓存；
状态继续由 Volume Catalog 提供，不新增映射状态源。

### 28.3 ZIP 使用既有文件任务

`FilePane` / `useFileArchiveActions` → `bridge.ts` → 文件命令薄壳 → `fsops/archive.rs`
→ `file_workspace/archive/`。Rust `zip` 负责读写；路径/预算预校验、创建所有权、无覆盖与清理留在领域层，
ZIP 的创建、解压均使用既有 worker、`JobRegistry`、进度事件和按需报告，不新建队列。

ZIP 文件独立暂存后按句柄无覆盖发布；解压在预校验后独占创建最终目录，逐项写入和校验完成才报告成功，
运行中目录可能可见。失败/取消按本次创建身份倒序清理，保留外来内容并报告未清理数量与首个错误。
Windows 子句柄对整目录改名的影响、文件/目录策略分开维护及可见性代价见 ADR-0043。

任务 `kind=compress/extract`、`total=1`；当前引擎没有逐条/字节进度，`bytesTotal=0`，不得伪造速率或字节进度。
暂停/取消在条目与流式块检查点生效；成功完成后的晚到取消保留 completed，清理失败保留 failed。
ZIP 暂不支持失败项重试，既有复制/移动/删除重试不变。成功结果通过 `fs_archive_job_result` 按需查询；
详细失败沿用 `fs_job_report`，广播不含完整路径。

解压先预览再确认，预览返回 `sourceVersion`，入队回传 `expectedVersion`；原路径 ZIP 已替换或修改时拒绝并要求重新预览，防止确认内容与实际来源脱节。
创建和解压的目标重名均保留两者。完成后按后台实际结果路径刷新父目录，只有来源窗格、
标签、目录、项目、选区和搜索筛选仍与发起时匹配，才清除该标签的源搜索条件，并定位到产物。接口、命名规则和安全上限见[集成规范 §3.6](../files-workspace/windows-integration/01-Windows能力集成规范.md#36-zip)；
测试和原生证据见[测试 §37](../testing/files-workspace.md#37-磁盘目录大小与-zip2026-12-06)及验收记录。

原生产物曾已落盘却没有保留列表选中，源码核对确认两个清理入口：首次无持久化现场时，自己的设置写回
被当作迟到初始现场重新 hydrate；跨目录解压同步导航与选中后，`FilePane` 的目录变化 effect 又清掉新选区。
当前只保留最近一次写入的 key 与归一化版本识别 own echo，写失败回退，真正不同的外部初始现场仍恢复；
目录变化只清理旧目录选区，保留已同步选中的新目录产物。版本仅作写回身份，选区和设置仍以既有 Store 为权威；持久化 schema 不变。
