# TaskDock 全局复用清单（组件 / 样式 / 功能入口 / 前后端代码）

> 生成日期：2026-12-13
> 扫描范围：`src/`（2895 个源文件，含 230 个 CSS）、`src-tauri/src/`（1674 个 .rs）、`apps/mobile/src/`（322 个源文件）
> 判断口径：同名文件跨目录重复、同名导出符号重复、CSS 规则/类名跨文件重复、同一语义的多套实现（按钮/空态/状态类/入口清单/工具函数/类型/命令包装）
> 本文只列**能落地**的条目：每条给出现状证据、全局落点、改法与风险。仅报告，不改动任何代码。

---

## 一、结论速览

| 层 | 现状 | 可收敛项 |
|---|---|---|
| UI 原子组件 | `ui/index.ts` 导出 30+ 组件，但缺 Button / IconButton / Input / Field / Card / DialogActions；业务层约 **190 处裸 `<button className="btn …">`**，`.btn` 在 **28 个 CSS 文件**里被局部改写 | 补齐 6 个原子组件，替换 4 套按钮体系 |
| 样式 | 230 个 CSS 文件，`styles.css` 单文件 **501 KB**；`.is-*` 状态类在 **42 / 36 / 16… 个文件**重复定义；品牌紫 hex 在 4–6 个文件重复 | 状态类单一实现、色值 token 化、全局样式按域拆载 |
| 逻辑 | `format*` 类函数 4 份、状态映射表 3 份；Escape 处理 **54 处 / 38 文件**，ResizeObserver **34 处 / 29 文件**，原生 `confirm()` **14 处 / 9 文件** | 收敛到 `lib/format`、`lib/domainLabels`、`hooks/use*` |
| 数据入口 | `bridge.ts` 单文件 **3800 行 / 671 个命令包装**；后端 **1286 个 `#[tauri::command]`**，`lib.rs` 里注册 **1148 行**；另有 **13+ 个直连 invoke 旁路** | bridge 按域拆分 + 命令注册按域装配 |
| 类型契约 | TS **2739** 个类型、Rust **1836** 个 struct，**645 个同名交叉**；前端 10 处绕过 `contracts/` 重复定义；移动端 20 个同名类型 | 契约单一源（生成或快照校验） |
| 功能入口 | `NAV_ENTRIES`（权威）与 `RAIL_ORDER`、`TAB_ORDER`、`NAV_ENTRY_KEYWORDS` 并存；7 个窗口各写一套 bootstrap | 全部由 `NAV_ENTRIES` 派生 + 统一 `mountWindow` |

---

## 二、P0（低风险、纯机械收敛，建议先做）

落地状态（2026-12-13）：

| 项 | 状态 | 说明 |
|---|---|---|
| P0-1 类型收敛 | 已落地 | 6 组同义并入契约；8 组同名不同义保留，改名待排期 |
| P0-2 纯函数去重 | 已落地 | `formatBytes`/`formatSize`、`bytesToBase64`、`clamp` 已单一实现；状态映射表复核为误报，仅 MCP 与 `ShelfKind` 两处真重复收敛到 `lib/domainLabels` |
| P0-3 入口清单 | 已落地 | 脚本侧契约补齐、关键词改穷尽映射；顺序快照按快照定位保留 |
| P0-4 多窗口 bootstrap | 已落地 | `boot/mountWindow` 统一 6 个小窗样板；`main` / `workspace` 有自己的启动诊断协议，不纳入 |
| P0-5 IPC 出口拆分 | 已落地 | barrel 26 行 + 17 个域文件（743 导出守恒，最大域 400 余行）；旁路实为 33 文件 / 176 处，已登记只许减不许增 |
| P0-6 后端工具函数 | 已勘察 | 实测 `now_iso` 11 处含 4 种输出口径、`now_ms` 10 处、`validate_text` 12 处、`validate_enum` 10 处、`map_row` 7 处；落点 `util/{time,validation}`，待后端工作区干净后分三步落地 |
| P0-7 `confirm()` 收敛 | 已落地 | 真实只有 1 处原生调用（初扫 14 处里 13 处是同名按钮回调）；已换 `ConfirmDialog` + 新增原生对话框守卫 |

### P0-1 前端类型：收敛绕过 `contracts/` 的重复定义
初扫得到「10 处同名重复」，逐组比对字段结构后分成两类：

**A. 同一语义，已收敛为单一源（6 组）** —— 对外导出名保持不变，只把实现指向契约：

| 类型 | 原重复位置 | 收敛方式 |
|---|---|---|
| `DeliverableStatus` | `lib/projectHub/types.ts` ↔ `lib/contracts/models/project-hub.ts` | 字段完全一致 → 别名指向契约 |
| `ReminderLinkKind` | `notifications/notificationTypes.ts` ↔ `lib/contracts/models/workspace.ts` | 字段完全一致 → 别名指向契约 |
| `AudioEventItem` | `lib/audioNotification.ts` ↔ `lib/contracts/models/tts.ts` | 字段完全一致 → 别名指向契约 |
| `NovelChapterSummary` | `workbench/creative/novel/types.ts` ↔ `lib/contracts/models/project-content.ts` | novel 版是契约版子集 → 别名指向契约（100+ 引用零改动） |
| `NoteSummary` | `store/useNotesStore.ts` ↔ `lib/contracts/models/project-content.ts` | store 版是契约版超集 → `extends` 契约版 + 2 个可选扩展字段 |
| `ShelfSendToStatus` | `components/shelf/shelfDependencyTypes.ts` ↔ `lib/contracts/models/shelf.ts` | UI 只读 `enabled` → `Pick<契约版, "enabled">` |

**B. 同名不同义，不合并（8 组）** —— 字段结构完全不同，属「领域模型 vs 传输契约」命名撞车。合并会强绑两端演进：

`DeliverableInput`、`CapabilityRequirementInput`、`TransferTarget`、`FocusSnapshot`、`ScanProgress`、`TrendPoint`、`Evidence`、`TaskDraft`

后续可选改进：把这 8 个改名为领域侧专属名（如 `GameDeliverableDraft`），让 grep 同名时不再误导。风险：改名触及引用面较广，需单独排期。

验收：`npm run typecheck` + 相关模块测试（已通过）。

### P0-2 纯函数与常量去重
**已收敛（同一语义）**

| 符号 | 原份数 | 落点 |
|---|---|---|
| `formatBytes` / `formatSize` | 4 + 3 份 | `lib/format.formatBytes`（核心）+ 7 处薄封装 |
| `bytesToBase64` | 2 份 | `lib/bytes.bytesToBase64`（0x8000 分块） |
| `clamp` | 2 份 | `lib/bytes.clamp`（含 `max < min` 保护） |

`formatBytes` 的关键取舍：7 个调用点的精度/单位策略本就不同（capture 一律 KB 且至少 1 KB；clipboard 用 B/KB/MB 一位、GB 两位；进度与文件列表用 ≥100 取整否则 1 位；小说/知识库用二进制 KiB/MiB 顶格）。因此核心实现只做换算，精度与顶格单位由参数（`binary` / `digits` / `minUnitIndex` / `maxUnitIndex`）表达，**边界文案（0/负数/无效值显示什么）留在各调用点**，显示零回归由 `src/lib/byteSizeDisplay.test.ts` 逐条锁定。

**判定为同名不同义，不合并**

- `formatDuration`：移动端签名是 `(startedAt, now)`，桌面端是毫秒时长。
- `formatWordCount`：一个输出「万字」量级，一个输出千分位数字。
- `formatTime`：一个走 i18n、一个硬编码 `zh-CN`；合并会改变显示格式（`2026/12/13 10:00:00` → `2026年12月13日 10:00:00`）。
- `normalizeKind`：`CaptureKind` 与 `NotificationKind` 两套枚举。

这批要动需先统一「谁来决定显示格式」，属产品决策，不进 P0。

**状态映射表：复核后大部分是误报，只收敛 2 组真重复**

原清单按名字匹配得出「`statusTone` 3 份、`CATEGORY_LABELS` 3 份、`KIND_LABEL` / `fileVisual` 各 2 份」，逐个比对后的实况：

| 符号 | 实际份数 | 结论 |
|---|---|---|
| `statusTone` | 10 处定义 | 只有 MCP 列表与 MCP 详情栏两家**字符级相同**，已合并；其余全是各域自己的状态词表 |
| `CATEGORY_LABELS` | 4 处 | 值域分别是 `ActionCategory` / `CapsuleCategory` / 项目能力分类 / 应用分类，互不相同 |
| `KIND_LABEL(S)` | 13 处 | 各域自有：视觉文档、Agent transport、`ShelfKind`、`ProjectKind`、文件 kind、素材、小说搜索、研究对象、复核历史… |
| `FileVisual` / `fileVisual` | 2 套 | 字段名与语义都不同，不能合并（见下） |

不合并的判定依据：

- `statusTone` 各家的状态词表没有交集：开发看板是 `todo/doing/blocked/done/archived`，游戏交接是 `verified/rejected/delivered/cancelled`，时间线是 `confirmed/disputed/cancelled`，移动同步是 `MobileSyncStatus`，知识库是 `KnowledgeDocStatus`；返回类型也分 `D1Tone`、`StatusTone`、CSS 类名、空字符串四种。
- `CATEGORY_LABELS` 四份的语义是「动作中心分类 / 轨道分区 / 能力缺口分类 / 应用分类」，只是名字撞上。
- `FileVisual` 两套：`lib/filesWorkspace/fileMeta` 是 `{ icon, tone }`，纯后端 category 映射；`components/files/preview/fileVisuals` 是 `{ tone, Icon, label }`，扩展名优先 + office 家族回退。合一会改变图标（`FileMusic` vs `FileAudio`、`FileIconBase` vs `FileIcon`）与类型标签，属显示回归。

**已落地**：新建 `src/lib/domainLabels.ts`，只放两组真重复——

- `mcpServerTone(status, enabled)`：MCP 列表与详情栏共用；未启用或已停用一律中性，不显示成「失败」。
- `SHELF_KIND_LABELS`：剪贴板列表、右栏事实表、组件库预览三处共用同一套词（文件 / 图片 / 文件夹 / 链接 / 文本）。

`domainLabels.ts` 不 import `components/`：tone 值域是 `StatusTone` 的子集（`neutral | success | danger`），组件侧接收天然兼容，也避免 lib 反向依赖 UI 层。

顺带修掉一处自己引入的口径偏离：P0-7 的 `ConfirmDialog` 最初直连 `components/ui/Dialog`，触发 `UI-IMPORT-001`（业务文件应统一从 `ui/index.ts` 引入），已改为走桶（`d403b0a`）。

验收：`typecheck` 0 错；剪贴板四组件测试 189 项全绿；`arch:guard` 总违规 390 / 生效 373 与改动前一致，`domainLabels.ts` 零违规。

### P0-3 功能入口清单单一源
复核后修正了原清单口径，实际情况分三种：

1. **`scripts/rail-contract.mjs` 是真正的第二来源，且已经漂移**（Playwright 脚本无法导入 TS，故手工镜像）：缺「安全保险箱」「组件库」两个入口，`roadmap` 展示名还停在旧的「规划中心」，导致 `FullView.navigationContract.test.tsx` 两条断言长期为红。已补齐（含 `RAIL_ONLY_TABS`）→ 契约测试转绿。
2. **`useUiStore.RAIL_ORDER` 与注册表派生结果逐项一致**（`entriesForSurface("left").flatMap(e => e.tabs)` 实测 23 项完全相同）。它现在的角色是「已发布视觉顺序快照」：删掉或改成派生，会让 `navigationRegistry.test.ts` 的断言退化成自证（恒真），反而失去对 `defaults.left.order` 改值的回归保护。**保留**，并在注释里写明定位。
3. **`TAB_ORDER` 不从 `shortcut` 派生**：`shortcut` 明确只是展示文案（合并入口是 `"Ctrl+5 / Ctrl+6"`），真实语义是 Ctrl+1…9 / Ctrl+0 的发布契约，派生会引入脆弱解析。**保留**。

**已落地**：`commandRegistry` 的 `NAV_ENTRY_KEYWORDS` 从「只覆盖 16/23 的集中映射表」改为 `src/lib/navEntryKeywords.ts` 的**穷尽映射** `Record<NavEntryId, readonly string[]>` —— 新增入口漏配直接类型报错。不放进入口定义里是因为 `navigationRegistry.ts` 已超体积上限（历史文件不得净增长）。

验收：`navigationRegistry.test.ts`、`FullView.navigationContract.test.tsx`、`commandRegistry.test.ts`（均通过）。

### P0-4 多窗口入口 bootstrap 统一
`src/{capture,context-menu,notifications,tab-hint,toolbar,widgets}/main.tsx` 各自重复：CSS 导入清单、`initLocale()`（参数不一致：`{preferences:false}` 与默认混用）、`installGlobalErrorHandlers()`（有无不一致）、`TooltipLayer` 有无挂载、`createRoot` 结构。

落点：`src/boot/mountWindow.tsx`，签名 `mountWindow(Component, { scope, tooltip?, locale?: "full" | "light", nativeDrag?, errors? })`，返回 `Root` 供调用方卸载。

原方案的 `css: string[]` 参数**没有采用**：Vite 只认静态 `import`，改成运行时数组会让 CSS 失去构建期依赖与拆包，所以 CSS 仍留在各窗口 `main.tsx` 顶部静态导入，统一层只覆盖语言、错误兜底、提示层、错误边界、`createRoot`、宿主判空、原生拖拽桥。

实现口径（与原清单的差异，均已落地）：

- 六个窗口改为一行调用：`capture {tooltip,nativeDrag}`、`notifications {tooltip}`、`widgets {tooltip,locale:"light",nativeDrag}`、`context-menu {}`、`tab-hint {}`、`toolbar {}`（未列到的开关即默认）。
- 错误边界固定 `variant="compact"`：这些小窗只有标题栏+浮层，`full` 版空态排版会溢出。
- 装配顺序固定为「先语言/错误处理器，后取宿主」：原 `widgets` 在宿主缺失时静默 `return`（整窗白屏无诊断），现在抛 `缺少 #root 宿主：<scope>`，进入全局诊断。
- `widgets` 之前既没有 `installGlobalErrorHandlers` 也没有 `ErrorBoundary`，本轮首次纳入（`{toast:false}`，只写诊断不弹 Toast，避免打断桌面浮层）。
- `main.tsx`（主窗）与 `workspace/workspaceEntry.tsx`（工作台）**不纳入**：两者各有 `bootProtocol` 的 `bootStage/bootInit` 阶段记账与 watchdog，属于另一层启动协议，硬塞进统一层会把阶段语义压平。
- `TooltipLayer` 在这层直连模块路径而不走 `components/ui` 桶：走桶会把这些小窗的依赖图拉进全部原子组件，违背窗口轻量约束（`UI-IMPORT-001` 既有告警已知）。

风险：低（窗口间互不影响，已逐窗迁移）。验收：`mountWindow` 契约测试 6 项 + 入口样式契约 11 项 + 作用域 12 项 + `typecheck` 全绿；六个窗口的实机冒烟需 Tauri 启动，留给发版前逐窗开关一次。

### P0-5 IPC 出口：bridge 按域拆分 + 旁路登记

**已落地（拆分）**：`src/lib/bridge.ts` 3837 行 / 743 个导出，拆成 barrel（26 行）+ `src/lib/bridge/` 下 17 个域文件，导出名与命令一字未改（脚本校验 `lost=0  added=0`，743 → 743）。

域划分（比原清单的 10 个多 7 个，都是实拆时发现不拆就混的）：`tasks` / `agents` / `agentPlanning` / `clipboard` / `files` / `shelf` / `shelfDrag` / `novel` / `workbench` / `project` / `capability` / `capture` / `notifications` / `workflow` / `projection`（投屏与虚拟设备）/ `mobile` / `system`。原清单没有 capture、notifications、workflow、projection、mobile 的位置，若并进 `system` 会让 `system` 逼近 800 行。

搬迁口径：块级机械搬运（730 个单行/小组函数原样保留），每域自行裁剪 import（`../errors` 的 `invokeCommand as invoke`、`../contracts/models` 的类型），域内 `import("./x")` 的内联类型引用同步补 `../`。跨域引用共 20 处，全部落在同域内，没有产生域间循环依赖。

守卫 `src/lib/bridge.contract.test.ts`：barrel ≤ 60 行且必须聚合目录下每个域文件；域间导出名不得重复（`export *` 遇同名只静默丢，不报错）；域文件不得直连 `@tauri-apps/api/core`。

**已登记（旁路）**：真实旁路是 **33 个文件 / 176 处 `invokeCommand`**，原清单的「13 处」只数了 `invoke(` 直连 tauri core 的调用，漏掉了经 `lib/errors` 的 `invokeCommand`。最大头是 `lib/vault.ts`(38)、`store/useNotesStore.ts`(29)、`lib/crossTab/transferClient.ts`(20)、`lib/componentLibrary/ipc.ts`(10)。

176 处收敛属独立批次（改的是业务层命令名与参数，风险与量级都不是一次提交的量），本轮改为登记制 `src/ipc-bypass-registry.test.ts`：每个文件带调用数上限与应并入的桥域，新增一处即失败，归零后必须从表里删掉（有第二条断言盯着过期登记）。

风险：低（导出名不变）。验收：`typecheck` 0 错误、全量测试与基线一致、`size:guard` 中 `bridge.ts` 不再超限、`arch:guard` 的 LAYER-002 无新增。

### P0-6 后端工具函数抽取（只读勘察完成，未落地）

`src-tauri` 当前有 133 个未提交改动，本轮只做只读核查，不写代码。

**真实份数（与原清单的差异）**

| 符号 | 清单 | 实测定义 | 全仓提及 |
|---|---|---|---|
| `now_iso` | 8 | 11 | 980 次 / 399 文件 |
| `now_ms` | 8 | 10 | 77 次 / 20 文件 |
| `validate_text` | 8 | 12 | 271 次 / 81 文件 |
| `validate_enum` | 7 | 10 | 115 次 / 56 文件 |
| `map_row` | 6 | 7 | 43 次 / 12 文件 |
| `check_text` | 未列 | 5 | 67 次 / 22 文件（清单漏项，与 `validate_text` 同族） |

**判定一：`now_iso` 不是同一个函数，有 4 种输出口径**

| 口径 | 实现 | 出现处 |
|---|---|---|
| UTC + 默认精度（纳秒）+ `+00:00` | `Utc::now().to_rfc3339()` | `collab/util`、`secure_vault`、`agents`、`mobile_sync/sync` |
| UTC + 毫秒 + `Z` | `Utc::now().to_rfc3339_opts(Millis, true)` | `shelf/paths`、`commands/life` |
| UTC + 毫秒 + `+00:00` | `Utc::now().to_rfc3339_opts(Millis, false)` | `mobile_sync/files` |
| **本地时区** + 毫秒 | `Local::now().to_rfc3339_opts(Millis, false)` | `diagnostics` |

另有两处（`capability`、`commands/game_handoff`）只是转发 `crate::agents::now_iso()`，属真重复，可直接删掉改引用。

合并成单个 `now_iso()` 会改变落库字符串（精度、时区、后缀都不同，历史数据本身就是混合格式），进而影响字符串排序与前端解析。正确做法是保留 4 个具名函数、各调用点按现口径选一个，**行为零变化**。

**判定二：`now_ms` 混了两种性质**

- 墙钟 7 处：`SystemTime::now().duration_since(UNIX_EPOCH).as_millis()`，仅返回类型不同（`i64` 6 处、`u64` 1 处）。
- 单调 1 处：`magnetic/win.rs` 用 `TRACE_START.elapsed()` 返回 `f64`，语义是「相对进程起点的耗时」，与墙钟无关。
- `diagnostics` 那处是 `&self` 方法，依赖结构体状态。

可收敛的是墙钟那 7 处（统一 `i64`，`u64` 调用点加 `as u64`）；单调与方法保留。

**判定三：`validate_text` 分三族，只有严格族能直接合并**

| 族 | 行为 | 出现处 |
|---|---|---|
| 严格 | trim + 非空 + 字符上限 + **控制字符检查**，返回 `AppResult<String>`，参数名 `allow_empty` | `project_workspace`、`comic_workspace`、`novel_workspace/gate`、`game_workspace`、`general_workspace`、`novel_continuity`、`novel_timeline_scene`、`novel_story_planning` |
| 宽松 | 同上但**不查控制字符**，参数名 `required`，文案「超过 {max} 字符上限」 | `collab/util`、`novel_arcs_threads`、`novel_revisions` |
| 只校验 | 返回 `AppResult<()>`，不 trim，只比字符数 | `commands/life` |

严格族多份实现字符级相同，可直接并成一份；宽松族与只校验族合并会改错误文案（用户可见）与返回值，需单独决定。

**判定四：`validate_enum` 文案与参数顺序都不统一**

- 文案三种：`"只允许 {} 之一，收到 {:?}"`（project / comic）、`"取值非法"`（novel_workspace）、`"非法：{value}（允许 {}）"`（collab，且不 trim）。
- 参数顺序两种：`(value, allowed, field)` 与 `(value, field, allowed)`。

统一必须先定一份文案与签名，属契约变更（错误信息是前端可见文本），列入待拍板，不属自动去重。

**判定五：`map_row` 同名不同义，不合并**

7 处返回类型全不同（`VisualAsset` / `Evidence` / `Issue` / `Plan` / `VisualLink` / `AgentOperation` / 生命周期投影），每行对应的表结构、列序号、默认值都不同。抽宏收益低于维护成本，**判定不做**。

**建议落点与分步**

`src-tauri/src/util/{mod.rs,time.rs,validation.rs}`，`lib.rs` 加 `pub mod util;`（当前模块树没有 util）；错误类型直接用既有 `error::AppError::Validation`（全仓唯一，无需新增）。

1. 零风险批：`now_iso` 的两处转发改为直接引用 `agents::now_iso`；`now_ms` 墙钟 6 处合并为 `util::time::now_ms() -> i64`。
2. 严格族批：`validate_text` 的 8 处严格实现并为 `util::validation::validate_text(value, field, max, allow_empty)`。
3. 待拍板批：`validate_enum` 文案与参数顺序统一、`check_text` 并入 `validate_text`。

不做：`map_row`、单调 `now_ms`、`diagnostics` 的本地时区 `now_iso`、`commands/life` 的只校验版。

**风险与验收**：`now_iso` 合并若误用口径会静默改变时间字符串格式，逐个调用点核对是可做但繁琐的活；`cargo test` 对时间格式覆盖不足，落地时应补 4 条格式断言（各口径一例）再改调用点。验收口径：`cargo test` 全绿 + 受影响模块的 `cargo check`。

### P0-7 原生 `confirm()` 收敛

**范围修正**：初扫的「14 处 / 9 文件」是对 `confirm(` 做字面匹配的结果，其中 13 处是**自定义按钮回调**恰好叫 `confirm()`（`RebindSourceButton.tsx`、`FailureBugs.tsx`、`NovelNoteExcerpt.tsx`、`ProjectSettingsLifecycle.tsx`、`ProjectWorkFolderChange.tsx`、`NoteShelfLinkDialog.tsx`、`useWorkspaceItemDeletion.ts`、`GenericItemsPanel.tsx`），它们早已走应用内 `Dialog` / `ConfirmDialog`，不是原生调用。真正的原生 `window.confirm(` 只有 1 处：`workbench/creative/development/ItemsPanel.tsx`（级联删除父事项）。

已落地：

- `ItemsPanel` 的级联删除改走 `ui/ConfirmDialog`（`danger`、标题写明「及其 N 个子事项」、取消默认聚焦），确认后才执行删除；无子事项的删除不弹窗，保持原一步删除的手感。删除逻辑收成一个 `remove(item, confirmed?)`，确认回调传 `confirmed=true`，避免二次确认。
- 新增守卫 `src/native-dialog-guard.test.ts`：扫描 `src/` 实现代码（跳过测试）禁止 `window.confirm(` / `globalThis.confirm(` / `window.prompt(` / `window.alert(`，例外一律登记在 `ALLOWED` 并写理由。只查带前缀的调用是刻意为之——裸 `confirm(` 会撞上面那 13 个自定义回调。
- 移动端不在范围内：`apps/mobile` 的 RN `Alert.alert` 是该平台唯一的系统确认，不阻塞 WebView，替换成 Web 组件反而破坏原生体验。

风险：低。验收：`ItemsPanel.test.tsx` 新增 3 项（级联需确认 / 取消不落库 / 无子项直接删）11 项全绿，守卫 1 项全绿。

已知账目：`ItemsPanel.tsx` 在并行会话里已从 778 行基线涨到 908 行（`legacy-high-growth` 早已 blocking），本轮再 +11 行；确认框的三段状态（待确认 / 确认后执行 / 步骤合并）无法在不加行的前提下内联，删减无关代码不在本轮范围。

---

## 三、P1（收益大，但要分域推进）

### P1-1 补齐 UI 原子组件，替换 4 套按钮体系
现状：
- `ui/index.ts` 未导出 `Button` / `IconButton` / `Input` / `Textarea` / `Field` / `Label` / `Card` / `DialogActions`。
- 裸按钮骨架（出现 ≥4 次的写法）：`btn sm`(59+21)、`btn`(24)、`btn primary`(13)、`btn small`(10+10)、`btn ghost small`(10) —— 合计约 190 处。
- 并行按钮体系：`.ws-btn`（15 个 CSS 文件）、`.ws-btn-quiet`(14 处)、`.novel-btn`/`.novel-btn-ghost`(22 处)、`.cap-link`(9 处)。

改法：`ui/Button.tsx`（`variant: primary|secondary|ghost|quiet`、`size: sm|md`、`icon`、`loading`），样式继续由 `styles-components.css` 的 `.btn` 承载，组件只做 props→类名映射；`ui/IconButton.tsx` 收敛 `.icon-btn`（15 文件重复）。分域替换顺序：settings → capability → files → workbench → novel（由小到大）。
风险：中（视觉回归面大）。验收：13/24 寸宽度 + 深/浅主题截图逐页比对。

### P1-2 输入控件与表单行
- `.input` 在 14 个 CSS 文件重复定义；`.ui-select-trigger` 17 个；`.ws-input` 14 个。
- `.setting-row` 17 处、`.setting-note` 17 处，settings 域 6 个文件各自拼装。

落点：`ui/Field.tsx`（label + hint + error + 必填标记）、`ui/Input.tsx`、`ui/Textarea.tsx`、`ui/SettingRow.tsx`（label/description/control 三栏）。保留 `ws-input` 仅做尺寸微调，禁止再写第二套外观。
风险：中。验收：设置页、能力中心、文件工作区表单回归。

### P1-3 空态 / 提示条 / 错误条收敛
等价实现：`empty-hint`(13)、`endpoint-hint`(8)、`cap-foot-note`(9)、`clip-hint`(11)、`novel-banner novel-banner-error`(9)、`novel-field-error`(9)、`cap-muted`(16)、`gc-muted`(16)。
`ui/EmptyState`、`ui/WorkspaceState`（`kind: empty|error|loading|hint`）已具备，且 `components/capsule/PanelKit.tsx` 内又自建了一份 `EmptyState`。

改法：全部改用 `WorkspaceState`/`EmptyState`，删除 `PanelKit` 的本地 `EmptyState`；错误条改用 `WorkspaceState kind="error"`。
风险：低–中。验收：各域空态/错误态截图。

### P1-4 状态修饰类单一实现
`.is-active` 42 文件、`.is-selected` 36、`.is-open` 16、`.is-warn` 16、`.is-error` 15、`.is-ok` 13、`.is-danger` 11、`.is-disabled` 10、`.is-on` 10、`.is-failed` 10 —— 每个页面各写一份同名状态样式。
落点：`src/styles-ui/state.css`（唯一实现，挂在组件根类上，如 `.ui-state.is-active`）；各域 CSS 只保留尺寸/位置差异。
风险：中（选择器优先级可能改变外观，需逐域比对）。验收：全主题截图 + 关键交互态手测。

### P1-5 硬编码色彩 token 化
品牌紫系：`#4f46e5`(6 文件)、`#7c3aed`(6)、`#4338ca`(5)、`#6d28d9`(4)、`#6366f1`(4)、`#8b5cf6`(3)、`#c4b5fd`(4)、`#3730a3`(3)、`#1d4ed8`(4)；
语义色系：`#b91c1c`(5)、`#dc2626`(4)、`#e5484d`(3)、`#15803d`(4)、`#d97706`(5)、`#fb923c`(4)、`#f97316`(3)、`#64748b`(5)、`#94a3b8`(3)；
尺寸硬编码：`border-radius: 3px`(17)、`6px`(17)、`8px`(15)、`999px`(17)。
改法：补 `--accent-{50…900}` 与 `--status-{success,warning,error,info}-{face,text,border}`，删除域内 hex。
风险：中（深色主题下对比度需复核）。验收：双主题 × 13 寸/24 寸 视觉验收。

### P1-6 重复动画与基础 reset
- `to { opacity: 1; transform: translateY(0) }` 在 5 个 CSS 重复（`styles.css`、`bootSplashCss.css`、`notifications`、`context-menu`、`projection-controls`）。
- `to { opacity: 1; transform: none }` 4 个；`from { opacity: 0; transform: translateY(6px) }` 3 个。
- `html, body { margin:0; padding:0; background:transparent; overflow:hidden }` 3 个窗口重复；`body { font-family: "Segoe UI Variable" … }` 2 份。
落点：`styles-ui/motion.css`（`@keyframes ui-fade-in` 等）+ `styles-ui/window-base.css`（多窗口共用 reset）。
风险：低。验收：动画时长/缓动开关前后一致。

### P1-7 领域 ipc 层与 bridge 双份包装
`src/workbench/creative/{comic,development,game,general,novel}/ipc.ts` 5 份 + `workbench/creative/ipc.ts` + `lib/componentLibrary/ipc.ts`；其中与 `lib/bridge.ts` 同名重复的包装：`workspaceItemList/Save/Delete`、`novelVolumeList/ChapterList`、`fsOpen`。
改法：域 `ipc.ts` 只保留参数整形/类型收窄，命令本身调用 bridge；删除重复同名包装。
风险：中。验收：各 creative 页面读写链路回归。

### P1-8 Rust Agent 适配器样板收敛
9 个 `src-tauri/src/agents/*.rs` 都各自实现 `adapter`、`detect_impl`、`supported_events`、`hooks_files`（`adapter` x10、`supported_events` x8、`detect_impl` x8）。
改法：`AgentAdapter` trait 提供默认方法，各适配器只保留差异（事件名映射、hooks 路径、检测命令），能配置化的下沉到 JSON/常量表。
风险：中。验收：`AGENT_COVERAGE_MATRIX.md` 对应用例 + `cargo test agents`。

### P1-9 Rust 窗口创建工厂
窗口创建/定位分散 8 处：`context_menu/mod.rs`(`ensure_menu_window`)、`widget_windows.rs`(`create_window`/`show_widget_window`)、`project_workspace_window.rs`(`open_project_workspace_window`)、`project_workspace_window/workbench.rs`（4 个 open 变体）、`projection_window/part_01.rs`、`notification_window.rs`、`tab_hint.rs`、`tab_popups.rs`、`window_shadow.rs`。
落点：`src-tauri/src/window_factory.rs`（统一 `WindowSpec { label, url, size, deco, transparent, focusable, shadow }` + 位置/DPR 计算），各入口只声明 spec。
风险：中（窗口行为回归面大）。验收：6 类窗口逐一手测 + 960/1272 宽度。

---

## 四、P2（结构性重构，需排期）

### P2-1 大域样式骨架抽全局
CSS 规则规模（prefix / 规则数 / 涉及文件）：`.novel` 2335/47、`.fw` 1300/14、`.cl` 998/11、`.ws` 977/31、`.wb` 955/25、`.clip` 780/7、`.cap` 775/11、`.d1` 694/9、`.shelf` 684/5、`.resource` 681/3。
问题不在"域前缀"，而是每个域都**重写了一遍**按钮/输入/卡片/空态/列表头：`workspace-rail-head` + `workspace-rail-eyebrow` 各 10 处、`cap-card-title` 10、`cap-list-title` 10、`novel-form-actions` 25、`novel-field-grid` 13、`lifecycle-actions` 11、`flex-spacer` 20。
改法：抽 `ui/ListColumn`（rail 头 + 眉标 + 工具栏）、`ui/FormGrid`、`ui/FormActions`、`ui/PanelToolbar`、`ui/Card`；域 CSS 只保留布局/尺寸差异。
风险：高。验收：13/24 寸 + 双主题逐页截图，novel/files/workbench 三域专项回归。

### P2-2 组件目录 CSS 碎片化合并
- `src/workbench/creative/novel/`：**54 个 CSS 文件**（`novel.css` 73 KB、`manuscript.css` 46 KB、`novelOverview.css` 34 KB、`sceneBoard.css` 24 KB…），且 `.novel-cand-*` 5 条规则在 `sceneBoard.css` 与 `timelineAxis.css` 完整重复。
- `development`：15 + `lifecycle/` 12；`files`：8；`capability/skills`：5。
改法：每域合并为 `{域}.css`（页面）+ `{域}-shared.css`（复用骨架），共用档并入 `styles-ui`；`@import` 顺序由 `styles.css` 统一声明。
风险：中。验收：样式体积与首屏时间对比（`npm run size:guard`）。

### P2-3 全局样式按域拆载
`src/styles.css` 单文件 **501 KB**；`styles-themes.css` 167 KB 与其重复定义 `.titlebar-title { display:none }`、`.overview-card.warn .overview-value`、`:root[data-theme="dark"] .dock-window.material-glass`；`styles-flat.css` 与 `styles-themes.css` 重复 `.pp-card`/`.snap-feedback`/`.preset-card.active`。
改法：`styles.css` 拆为 `styles/{base,motion,layout,nav,panel,form,table}.css` + `@layer base,components,theme,page` 固定层序；重复块只保留主题层一份。
风险：中（层序改变会引发外观漂移）。验收：双主题四宽度截图比对 + 关键页面 LCP。

### P2-4 前后端契约生成链路
TS 2739 个类型 / Rust 1836 个 struct，**645 个同名交叉**，当前全靠手写对齐；后端 1286 个命令、前端 671 个包装（差额说明存在未封装命令或字符串直调）。
改法：以 Rust 为源生成 `contracts/generated/*.ts`（或至少生成"命令名 + 参数/返回类型"快照），`bridge.ts` 只在生成层做语义封装；CI 加"命令集合一致性"断言（前端包装 ⊆ 后端注册，且无未知命令名）。
风险：高（引入构建步骤）。验收：生成物与手写一致，`arch:guard` 新增 IPC 契约检查。

### P2-5 后端命令注册模块化
`src-tauri/src/commands/` **644 文件 / 6.1 MB**；`lib.rs` 178 KB，`with_production_workspace_commands![…]` 内 **1148 行**命令清单。
改法：每个域导出 `pub fn commands() -> Vec<CommandDef>`（或 `register_<域>` 宏片段），`lib.rs` 只做装配与顺序声明；命令清单由域模块持有，lib.rs 不再逐条罗列。
风险：中–高（涉及启动装配）。验收：`cargo check/test` + 命令覆盖率对比脚本（前后数量一致）。

### P2-6 后端测试脚手架
`fixture` 24 处、`preview` 20 处、`temp_dir` 13 处、`memdb` 9 处、`input` 8 处、`payload` 11 处、`seed_project` 6 处分散在 `agent_access/*_tests.rs`、`commands/*/tests` 等。
落点：`src-tauri/src/testkit/`（`fixture_db()`、`temp_dir()`、`seed_project()`、`preview()`、`payload()`）。
风险：低–中（纯测试侧）。验收：`cargo test` 全绿且用例数不变。

### P2-7 跨端契约（桌面 ↔ 移动）
`apps/mobile/src` 322 文件自成一套：47 个 RN 组件、`theme/tokens.ts`、`lib/format.ts`、`lib/errors.ts`、`lib/entryRegistry.ts` + `navigationMap.ts` + `nav.ts`。与桌面同名类型 20 个：`Task`、`Note`、`RecurrenceRule`、`TaskFilter`、`CaptureKind`、`CaptureDraft`、`WidgetSize`、`StatusTone`、`Priority`、`ResourceKind`、`LifeItemHistory`、`LifeDocumentLink`、`LifeEventItem`、`ReceiptAction`、`ToastAction`、`PendingOp`、`WorkspaceProjectStatus`、`LifeCurrencyTotal`、`LifeEventDetail`、`LifeDocumentLinkInput`。
改法：抽 `packages/contracts`（或把 `src/lib/contracts` 供 mobile 引用）承载实体与状态枚举；`theme/tokens.ts` 与桌面 `styles-tokens.css` 共用一份"语义 token 表"（平台各自渲染）；入口 ID 清单共用，布局各自持有。
风险：中–高（跨仓/跨构建）。验收：mobile 类型检查 + 桌面 `typecheck`。

---

## 五、已在做对的（不要重复治理）

- `navigationRegistry.NAV_ENTRIES` 已是左侧导航与胶囊入口的单一元数据源，`commandRegistry` 已从它派生页面命令。
- `lib/overlayStack.ts` 统一弹层关闭优先级，`ui/overlay.ts` 提供 `useOverlayLayer`/`useFocusTrap`/`useFocusRestore`。
- `lib/errors.ts` 的 `invokeCommand` 是 IPC 唯一出口（bridge 之外仅剩上文 P0-5 的旁路）。
- `styles-ui/*` 已承载 dialog/dropdown/form-controls/date-picker/overlay/primitives 的全局实现。
- `ui/positioning.ts`（18 KB）统一浮层定位，`ui/SectionNavigation`/`SectionTabs`/`WorkspaceState` 已是跨域共用件。

---

## 六、建议执行顺序

1. **第一周（P0 全部）**：类型收敛 → 纯函数去重 → 入口清单单一源 → 多窗口 bootstrap → bridge 拆分 → 后端 util → confirm 收敛。全部是"删重复 + 改引用"，可用 `typecheck`/`vitest`/`cargo test` 卡住。
2. **第二、三周（P1-1…P1-6）**：Button/Field/SettingRow/空态/状态类/色彩 token，按域替换，逐域截图验收。
3. **第四周起（P1-7…P2）**：creative ipc 收敛、Rust adapter/窗口工厂、大域样式骨架、契约生成、命令注册模块化、跨端契约。每项独立排期，不打包上线。

每完成一项，把对应条目从本文移入 `docs/ARCHITECTURE.md` 的"已收敛"章节，并把 `scripts/architecture/architecture-rules.json` 里对应例外删掉（附带 `exitWhen` 已达成）。
