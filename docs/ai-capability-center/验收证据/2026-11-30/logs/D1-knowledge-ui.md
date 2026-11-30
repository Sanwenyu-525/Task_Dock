# D1 知识库专业工作台 UI — 验收证据

- 时间：2026-11-30 19:50 (Asia/Shanghai)
- 任务：AI 能力中心 v118 整改 · 子任务 D1（知识库专业工作台）
- 执行环境：Windows 本地，pwsh 7，仓库 `D:\Develop\task_dock`
- 工作树纪律：未执行 `git clean / reset --hard / checkout / restore / add . / add -A / commit -a / stash`；**未提交任何改动**；未改 `bridge.ts`、contracts、后端 Rust、`capability.css`、`CapabilityCenterPanel.tsx`、其它 Section 与 locales index。

## 1. 独占改动文件

| 类型 | 绝对路径 |
| --- | --- |
| 主组件（重写） | `D:\Develop\task_dock\src\components\capability\KnowledgeSection.tsx` |
| 测试（重写扩展） | `D:\Develop\task_dock\src\components\capability\KnowledgeSection.test.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\knowledge\KbNavColumn.tsx`（左栏作用域导航） |
| 子目录 | `D:\Develop\task_dock\src\components\capability\knowledge\DocListColumn.tsx`（中栏列表/检索） |
| 子目录 | `D:\Develop\task_dock\src\components\capability\knowledge\DocDetailColumn.tsx`（右栏阅读/诊断/关联） |
| 子目录 | `D:\Develop\task_dock\src\components\capability\knowledge\ImportDialog.tsx`（五类导入 + 报告/重试） |
| 子目录 | `D:\Develop\task_dock\src\components\capability\knowledge\LinkPickerField.tsx`（关联实体搜索选择器） |
| 子目录 | `D:\Develop\task_dock\src\components\capability\knowledge\KbEditDialog.tsx`（新建/编辑知识库） |
| 子目录 | `D:\Develop\task_dock\src\components\capability\knowledge\shared.tsx`（纯函数/高亮/格式化） |
| 子目录 | `D:\Develop\task_dock\src\components\capability\knowledge\knowledge.css`（域内样式，仅语义 Token） |
| i18n | `D:\Develop\task_dock\src\locales\zh-CN\capability-knowledge.ts` |
| i18n | `D:\Develop\task_dock\src\locales\en-US\capability-knowledge.ts` |

## 2. 后端契约使用情况

只调用 bridge 既有函数，未新增后端命令、未改签名：

- 知识库：`capabilityKnowledgeStats`、`capabilityKbList`（scope/projectId 下推）、`capabilityKbCreate`、`capabilityKbUpdate`、`capabilityKbDelete`、`capabilityKbSetFavorite`、`capabilityKbRebuild`
- 文档：`capabilityDocumentList`（query/status/sourceKind/offset/limit/projectId 过滤分页）、`capabilityDocumentGet`、`capabilityDocumentReindex`、`capabilityDocumentDelete`
- 检索：`capabilityKnowledgeSearch`（kbIds/projectId/limit）
- 关联：`capabilityKnowledgeLinkAdd`、`capabilityKnowledgeLinkRemove`
- 选择器数据源：`capabilityPickerOptions`（任务）、`workspaceProjectList`（项目）、`notesList`（笔记）、`workflowList`（工作流）
- 导入：`capabilityDocumentImportFile`、`capabilityDocumentImportFolder`、`capabilityDocumentImportNote`、`capabilityDocumentImportCapture`、`capabilityDocumentCreateText`

## 3. 自动化测试结果

### 3.1 命令：`npx vitest run src/components/capability`

- 退出码：**0**
- 结果：**Test Files 6 passed (6)，Tests 49 passed (49)**，Duration 25.18s。
- 分文件：RecipesSection 5 / AgentAccessSection 9 / ContextSection 8 / **KnowledgeSection 10** / McpServersSection 11 / SkillsSection 6。

### 3.2 命令：`npx vitest run src/components/capability/KnowledgeSection.test.tsx`

- 退出码：**0**；**10 passed (10)**，Duration 16.56s（含环境启动）。
- 覆盖断言（与任务要求一一对应）：
  1. **统计口径标注**：左栏同时出现「当前视图」（由本作用域列表聚合）与「全局统计」（后端全局 stats，单独标注）。
  2. **作用域切换触发不同查询参数**：初始 `capabilityKbList(undefined, undefined, "all", undefined)`；切「全局」→ `"global", undefined`；切「未归属」→ `"unowned", undefined`；项目作用域无上下文时按钮禁用。
  3. **检索结果展示 rank/片段与点击定位**：命中项展示「第 1 位」、片段高亮节点、`分块偏移 3`、来源知识库/类型；点击命中调用 `capabilityDocumentGet("d1")` 定位文档。
  4. **导入部分失败展示失败原因**：报告展示 imported/skipped/duplicates/failed 计数；失败条目 `b.md` 展示 reason「[parse] 不支持的格式」并提供「重试」按钮，不是只弹 toast。
  5. **索引诊断展示 chunk/error**：详情卡「索引诊断」展示分块数 0、失败原因（alert）、索引时间位。
  6. **关联选择器不出现「输入 ID」输入框**：关联类型 Select + 搜索 Combobox + 可选标签输入；全量 input 无 placeholder 匹配「目标 ID / ID 或文件路径 / 数据库 ID」。
  7. **空态入口存在**：无知识库 → 「新建知识库」入口；知识库为空 → 文件/文件夹/笔记/收集箱/文本五个导入入口。
  8. 回归：创建 personal 知识库不绑定项目/工作区；作用域切换后旧列表响应被代次隔离丢弃，不覆盖新列表。

### 3.3 命令：`npx vitest run src/i18n`

- 退出码：**0**；**4 files / 39 tests passed**（zh/en 键集合一致、占位符一致、无未注册插值）。

### 3.4 命令：`npx tsc --noEmit`

- 退出码：**2**（全量仓库存在其它任务文件的历史/在途错误，非本任务引入）。
- 本任务独占文件（`KnowledgeSection.tsx`、`knowledge/**`、两个 `capability-knowledge.ts`）：**0 个类型错误**（按路径过滤无匹配）。
- 全量错误归属（按文件分组）：`componentLibrary/builtinManifest.generated.ts` 661（生成文件，任务说明豁免）、`componentLibrary/scanner.ts` 10、`skills/*` 6、`RecipesSection.tsx` 1；均不在 D1 独占范围，未修改。

## 4. 实现要点对照

- **左栏作用域导航**：全部 / 全局 / 当前项目 / 未归属 chips；知识库按 global/project/workspaceLegacy/unowned 分组；每项展示文档数/已索引/失败数；收藏星标；未归属项提供恢复到全局/当前项目；头部常驻「新建知识库」入口；无项目上下文时项目作用域禁用并提示。
- **中栏列表与检索**：列表分页（50/页 + 加载更多），支持 query/status/sourceKind 过滤；检索命中展示 rank、片段高亮（查询词 `<mark>`）、知识库名、来源类型、状态、分块偏移；点击命中直接定位文档；空态按「未选库 / 库内无文档 / 无检索结果」分别给出可执行入口。
- **导入**：文件、文件夹、笔记、收集箱、纯文本五个入口；笔记/收集箱通过 Combobox 从真实列表选择，不手输 ID；报告按 `KnowledgeImportReport` 展示四类计数与每条 item 状态/reason，失败项可重试。
- **右栏阅读与诊断**：正文（content/truncated）、元信息（来源路径、mime、大小、哈希、更新时间、来源模式）；索引诊断（状态、error、chunkCount、indexedAt、检索分块定位偏移）；关联列表（任务/项目/笔记/会话/工作流/文件）与移除；重建索引、删除（确认框区分引用/导入模式，提示不删原文件）。
- **选择器边界**：任务/项目/笔记/工作流接入真实域接口；Agent 会话、文件当前无可用搜索接口，UI 显式标注不支持并给出替代路径，同样不提供 ID 输入框。
- **样式与状态**：复用 `src/components/ui` 基础组件；新样式仅写入 `knowledge/knowledge.css`，颜色/间距/圆角走语义 Token；加载、错误、部分成功、禁用、空态均有覆盖；左右栏可折叠，窄宽度三栏降级为单/双栏。

## 5. 未完成项与限制

- **Agent 会话 / 文件关联无搜索接口**：bridge 当前未提供会话列表、文件选择命令；UI 已标注「当前不支持」，未伪造选项，也未提供手输 ID 入口。待后端补接口后在 `LinkPickerField` 接入。
- **分块明细列表**：冻结契约的文档详情未返回分块数组（chunk 级 start_offset/内容）；当前分块定位依赖检索命中的 `chunkOffset`，右栏展示 chunkCount 与最近一次命中偏移，未渲染逐块明细。
- **导入进度为批次报告**：后端接口按批次返回 `KnowledgeImportReport`，UI 在批次完成后展示每项结果；未实现逐条增量进度条（契约无增量进度事件）。
- **未做真实 Tauri/后端联调**：列表、检索、导入、关联均为 jsdom + `vi.mock("../../lib/bridge")` 验证；真实策略以后端为准。
- 契约状态枚举无「过期」状态，UI 未单独实现过期横幅；未新增长期常驻横幅提示。

## 6. 与冻结契约的偏差

- 无功能性契约偏差：未新增 IPC 命令、未改 bridge 签名、未改 contracts 类型。
- 展示层补充：左栏分组标题/统计口径标注、检索命中 rank 与高亮、导入报告逐条重试、关联类型不支持说明、侧栏折叠与窄区降级，均为 UI 增强，不改变后端契约。
