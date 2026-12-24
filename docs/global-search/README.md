# 全局搜索（Global Search，v0.9）

Task Dock 的统一本地检索层：一个搜索入口查找分散在各模块中的内容，并直接跳转到对应功能与具体条目。

- 命令：`global_search`（Tauri IPC，只读）
- 快捷键：`Ctrl + Shift + F`（应用内获得焦点时可用，非系统级常驻热键；再按一次关闭）
- 代码：`src-tauri/src/global_search/`（查询与排序）、`src-tauri/src/commands/global_search.rs`（命令薄壳）、
  `src/lib/globalSearchBridge.ts`、`src/store/useGlobalSearchStore.ts`、`src/hooks/useGlobalSearchShortcut.ts`、
  [命令执行](../../src/services/globalSearchCommands.ts)、[结果导航](../../src/services/globalSearchNavigation.ts)、
  `src/components/global-search/`（弹窗 / 结果列表 / 定位工具 / 样式）

## 1. 架构

```
GlobalSearchDialog（常挂载，open 控制渲染）
  ├─ 工作台顶栏：锚定搜索字段的下拉层（ui/Popover，overlayStack "menu" 层）  ← 2026-11-16
  └─ 主窗口：居中模态弹窗（overlayStack "dialog" 层 + 焦点陷阱）
  └─ useGlobalSearchStore（防抖 220ms → seq 乱序防护 → globalSearchBridge）
        └─ invoke("global_search", { query, categories?, limitPerCategory?, workspaceProjectId? })
              └─ commands::global_search（spawn_blocking，不阻塞主线程）
                    └─ global_search::run_search_scoped（run_search 为其无作用域兼容入口）
                          └─ Db::with_read（同一个只读连接，PRAGMA query_only）
                                ├─ tasks / clipboard_items / quick_capture_items / shelf_items
                                ├─ navigation_targets / agent_sessions+runs / workspace_snapshots
                                ├─ planning_projects / features / milestones
                                ├─ 笔记 / 生活 / 知识文档
                                └─ components（全局作用域 component_entries / component_tokens）
```

- **一次请求复用一条连接**：全部已选分类在一个 `with_read` 闭包中顺序查询。没有跨分类读事务，并发修改时不同分类可能观察到不同版本。
- **按字面量匹配**：[db::like_pattern](../../src-tauri/src/db/mod.rs) 统一处理包含匹配的反斜杠、百分号与下划线。全局搜索、收集箱、笔记、生活、Skill、Agent 历史、命令句式和回收站复用，SQL 继续使用参数绑定和 `ESCAPE '\'`。空词、裁剪、排序、作用域和加密内容过滤留在各领域。
- **不建第二套数据库**：直接查询现有业务表；无复制表、无派生索引（见 §10 性能）。
- **只读**：搜索不写任何业务表；`with_read` 连接本身 `query_only`。

## 2. 数据源列表（13 类）

| 分类 | 表 | 搜索字段 | 备注 |
|---|---|---|---|
| tasks | `tasks` | 标题、描述、分类、标签（JSON） | 覆盖待办+已完成；SQL 层未完成优先 |
| clipboard | `clipboard_items` | 正文、预览、标题、来源应用、来源窗口标题、文件路径 | 不返回正文/HTML/二进制，只给 preview；置顶收藏优先 |
| capture | `quick_capture_items` | 内容、链接、备注、类型 | 覆盖 inbox/handled/converted；未处理优先 |
| shelf | `shelf_items` | 显示名、内容（含链接 URL）、备注、原始/托管路径 | 不读文件内容；`exists_state=missing` 如实标注「文件已失效」 |
| apps | `navigation_targets` | 显示名、分类、URL、路径、app_key、窗口标题提示、exe 路径 | 仅已保存目标（`hidden=0`）且排除网址（`target_type='url'`）；已发现（未登记）应用暂不搜索，见 §11 |
| websites | `navigation_targets` | 显示名、分类、URL | 仅 `target_type='url'` 的已保存网址（`hidden=0`），与「应用与网址」页的网址口径一致；结果带目标 id，可解析站点 favicon |
| components | `component_entries` + `component_tokens`（JOIN `component_sources`） | 名称、导出名、描述、路径、分类、来源名；Token 名与值 | 只搜全局作用域（`scope='global'`）组件源的已发布扫描索引；内置组件目录由前端按需合并（组件 / Hook / Token） |
| agents | `agent_sessions` + `agent_runs`（JOIN `agent_sources`） | 会话标题、外部 ID、来源名、轮次任务标题 | 强制 `origin='real'` 且来源 `hidden=0`（对齐 snapshot_query 隔离）；不触碰对话内容/payload/meta |
| workspace | `workspace_snapshots`（LEFT JOIN `tasks`） | 现场名、备注、关联任务标题 | 恢复现场绝不因点击搜索结果触发 |
| planning | `planning_projects` + `planning_features` + `planning_milestones` | 名称/标题、描述 | 含归档项目（副标题标注「已归档」）；与 featureCatalog 内置功能目录无关 |
| notes | 笔记存储的 `search_in_conn` | 笔记搜索结果 | 携带笔记 ID，定位到笔记 |
| life | 商品、生活事件和票据 | 商品名、事件或票据等来源字段 | 查询有效记录，按对象类型定位 |
| knowledge | 知识文档与知识库 | 已编入搜索的知识文档信息 | 返回文档和知识库 ID |

## 3. 查询接口

```ts
globalSearch(
  query: string,
  categories?: string[] | null,
  limitPerCategory?: number | null,
  workspaceProjectId?: string | null,
) → GlobalSearchResponse
```

- `query`：后端 trim、按字符截断到 100 字符；空白返回空结果（不发 SQL）。
- `categories`：缺省/空数组 = 全部分类；非法值返回 Validation 错误；选中分类只查该类。
- `limitPerCategory`：缺省 6、上限 20（越界收敛）；SQL `LIMIT limit+1` 探测 `has_more`。
- `workspaceProjectId`：可选项目作用域（`workspace_projects.id`，沉浸工作空间 P1）。
  提供时只搜与该项目存在**显式关联**的数据：`workspace_task_links`（任务/工作现场）、
  `shelf_project_links`（暂存）、`planning_projects.workspace_project_id`（规划根）；
  其余分类不返回（后端 `SCOPE_CATEGORIES` 收敛，前端同步隐藏分类按钮）。空串/未知 id
  分别按「无作用域」和「空结果」处理。去空白后超过 64 个字符的非空 ID 同样返回空组，防止无效项目查询扩大到全局。Breaking Change: No，命令签名和返回结构不变。
  弹窗内「搜索全部」只临时放宽并保留默认作用域，可直接点「仅当前项目」收回，关窗后自动恢复。

## 4. 搜索结果结构（serde snake_case，前端逐字段镜像）

```ts
interface GlobalSearchResult {
  id: string;            // 结果自身 id（跳转主键；run=轮次id、session=会话id…）
  category: string;      // 八类之一
  kind: string;          // 子类型：task/session/run/snapshot/project/feature/milestone/text/image…
  title: string;         // 截断 80 字符
  subtitle: string;      // 来源/状态标注（如「会话 · Codex」「已失效」「已归档」）
  snippet: string;       // 摘要，截断 160 字符
  occurred_at: string | null;
  status: string | null;
  priority: number | null;  // 任务 0-3；规划功能 P0→0/P1→1/P2→2
  target_id: string | null; // 跳转目标（通常即定位 id）
  parent_id: string | null; // 父级（run→session、snapshot→task、feature/milestone→project）
  workspace_project_id: string | null; // 规划分类的项目根；项目作用域下的 tasks/shelf/workspace 也回填作用域 id
}
interface GlobalSearchGroup { category: string; items: GlobalSearchResult[]; has_more: boolean; }
interface GlobalSearchResponse { query: string; groups: GlobalSearchGroup[]; total_returned: number; }
```

组顺序固定（tasks → clipboard → capture → shelf → apps → websites → components → agents → workspace → planning → notes → life → knowledge），
只返回有命中的分组；项目作用域下顺序不变，只是无关联分类整体缺席。

## 5. 分类规则

前端分类筛选（全部 + 13 类）与后端一一对应；选择分类后仅查询该类别，避免无用请求。
分类名常量：后端 `global_search::CATEGORIES`、前端 `GLOBAL_SEARCH_CATEGORIES`，两侧一一对应。
`components` 分类由两条来源合并：后端返回全局作用域外部组件源索引（`component_entries` / `component_tokens`），
前端在「全部 / 组件库」分类且无项目作用域时按需动态加载内置静态目录（组件 / Hook / Token）并按匹配等级合并、
截断到每类上限（`src/lib/globalSearchComponents.ts`）。
项目作用域下只剩 `SCOPE_CATEGORIES`（tasks / shelf / workspace / planning）；前端
`GLOBAL_SEARCH_SCOPE_CATEGORIES` 与后端同名常量必须同步修改。

`components` 的结果与组件库卡片同一口径：上下文容器 `*Provider`、错误边界 `*Boundary`、
全大写常量别名、函数体内取到的私有图标变量（`Icon` / `GroupIcon` 等）、只转投 children 或 portal 的容器
不进入结果（内置目录按名称 + 可见性 + 稳定 ID 判定，外部来源只有名称可判，因此不猜图标变量）。
判定实现在 `src/lib/componentLibrary/catalogVisual.ts`，由 `catalogVisual.test.ts` 对着真实内置目录守住。

## 6. 结果排序（确定性，可测试）

1. 匹配等级（纯函数 `rank_match`）：标题精确匹配(0) > 标题前缀(1) > 标题包含(2) > 摘要/正文命中(3) > 其他列命中(4)；
2. 同等级内保持 SQL 业务次序（稳定排序）：任务未完成优先、剪贴板置顶→收藏→时间、暂存架置顶→时间等；
3. 记录的 `updated_at` 变化不会改变匹配等级。

SQL 全部参数绑定；LIKE 模式转义 `\ % _` + `ESCAPE '\'`（对齐 `clipboard::store::like_pattern`），
用户输入不会变成通配符；SQLite LIKE 对 ASCII 不区分大小写，对中文等多字节无大小写概念（第一版口径，见 §11）。

### 6.1 结果卡片与分类色（弹窗形态）

弹窗结果每条是**扁平卡片**（`--dialog-face` 卡面、1px 描边、`--radius-lg` 圆角、无投影、4px 间隔），
分类色只用在四处：组头色点、图标底衬、命中高亮、选中态。不画左侧粗色条。

- 分类色挂分组：`.gs-group[data-category]` 只给一个色相 `--gs-cat`；浅底、细边、选中描边都由
  `color-mix(in srgb, var(--gs-cat) …%, …)` 从它派生，因此跟随主题表面色，不需要为深浅主题各写一套底色。
  深色主题只把 12 个色相提亮一档（`:root[data-theme="dark"]`）。
- 图标底衬（2026-12-24 用户确认方案 C）：数据结果图标位 = 分类色 10% 混入卡面 + 1px 同色系 26% 内描边，
  边界清晰、不再像模糊阴影；真实应用/网址 favicon 仍透明底不套底衬；命令组与短语组保留强调色底衬。
- 选中态：卡面→分类浅底渐变（12%）+ 分类色描边（68%），不加投影/光晕（`aria-selected` 与样式同源），
  分类不同、选中色不同；选中时图标底衬反转为面板面 + 38% 同色系细边，`mark` 也收成面板面，避免同色相叠色。
- 悬停：结果列表里鼠标悬停即切为选中态，复用选中样式；仅悬停未选中（键盘选中别处）时只加深中性描边
  `--border-strong`，不改卡面与图标底衬，不叠第三种颜色。
- 分组头吸顶：实色 `--color-bg-elevated` 打底 + `--dialog-face` 外观，`--z-sticky` 层级，任何主题下都不透出下方内容。
- 滚动：悬停只改选中项、不触发 `scrollIntoView`（仅键盘导航滚动），避免滚轮划过条目时列表与吸顶组头
  按整张卡片高度跳动。
- 胶囊面板（`.cap-gs-results`）沿用 `styles.css` 的 `.cap-card`，这套扁平卡片只作用于 `.gs-panel`。
- 设计依据与对照截图：`output/global-search-cards/preview.html`（用户确认稿）、
  `impl-check.html` + `capture-impl.mjs`（用生产 CSS 渲染的方式核对落地效果，含深色主题）。

### 6.2 静息态：问候 + 大搜索胶囊 + 建议行

「无关键词 · 无句式 · 无错误」时面板进入 `.gs-panel.is-hero`，按 [26 §6](../ui-themes/26-visual-variant-decisions-20261218.md) 的场景分配落地
（对齐参考稿「随时可以开始」的形态，2026-12-18 用户确认）：

- **问候**：`.gs-hero-greet` 按本地时间段取一句（`globalSearchGreeting`，纯函数）；
  副标题只在无项目作用域时给「输入关键词，或直接说一句话」，项目作用域下换成「在「X」里找什么？」。
- **大搜索胶囊**：面板自有输入行时（模态形态）`.gs-panel.is-hero > .gs-input-row` 升格为胶囊
  （`--radius-pill`、1px 环走 `box-shadow`、输入 15px、高 50px）；**下拉形态不复制第二个输入框**——
  输入行 portal 在顶栏字段里，面板只出现问候与建议行。
- **建议行**（`.gs-suggest`）：4 条，点一下就写入关键词并聚焦输入框。三条句式建议
  （今天要做什么 / 本周完成了什么 / 逾期任务）走帧表解析，一条（组件库 · Select）走普通检索；
  `globalSearchSuggestions.test.ts` 用 `looksLikePhrase` 守住「点了不会空转」。
  建议行不参与 flat 键盘序（与最近搜索/命令组的序号无关），只按 Tab 可达。
- **不铺灰色画布**：用户明确排除，结果区/建议区底色保持透明、卡片与面板同面；
  `.gs-body` / `.gs-suggest` 背景必须为 `transparent`（`capture-hero.mjs` 回读计算样式守住）。
- **替代关系**：原「句式示例」静态条与「输入关键词开始搜索」空态不再渲染，可发现性由可点建议行承担；
  命令组与最近搜索仍在建议行之下，顺序与 flat 键盘序不变。
- **核对**：`output/global-search-cards/hero-check.html` + `capture-hero.mjs`（生产 CSS，
  浅色 / 深色 / 360 窄宽三张）；组件用例见 `GlobalSearchDialog.test.tsx` 的「静息态」一组。

## 7. 目标跳转机制

`openResult` 记录最近搜索并关闭弹层。站内定位与句式查询经 `globalSearchNavigation` 调用 `setTab`，只在其 `after` 回调里投递一次性意图或切换子页。草稿待确认时先等用户选择，取消或保存中不投递。目标模块消费 `pendingLocate` 后用 `consumeLocate()` 清除。命令入口的快速录入、展开设置、运行工作流和进入场景也遵守同一门禁。

| 分类 | 跳转实现 | 消费方 |
|---|---|---|
| tasks | 切任务页 + 按 keyword 过滤（view=all/status=all）→ 滚动到 `data-task-id` 高亮 | TasksPanel |
| clipboard | 切剪贴板页 → 直接按 id 打开条目详情（`ClipboardItemDetail` 独立取数，不依赖当前过滤） | ClipboardWorkspace |
| capture | 切收集箱 → 切「全部」筛选确保已处理/已转可见 → 滚动高亮 `data-capture-id` | CaptureInboxPanel |
| shelf | 切暂存架 → 清搜索过滤（详情数据源是当前列表）→ `setDetail(id)` 打开详情 | ShelfWorkspace |
| apps | `navNavigate` 返回 `success:false` 或抛异常都显示原因。新搜索已经开始时用独立提示，保留新输入 | globalSearchNavigation |
| components | 切组件库页 → 切回「全部资产」页签并选中目标来源（内置或外部来源 id），按资产 key 收窄关键词、选中并打开详情 | ComponentLibraryPanel / CatalogWorkbench |
| agents | 会话：`focusAgent({sourceId, sessionId, refId:null})`；轮次：`refId=runId`（复用既有定位全链路） | AgentPanel（零新增） |
| workspace | 找关联任务 → 打开上下文抽屉（`openContext`）→ 展开目标快照；**绝不自动恢复现场**；未关联任务时如实提示 | TaskContextDrawer |
| planning | 工作台按项目根与计划 ID 进入工作空间的项目管理。功能展开并滚到标题，里程碑定位筛选栏。Agent 关联入口共用 [定位逻辑](../../src/workbench/useWorkbenchSearch.ts)。不可用、未关联或归属冲突时提示，取消离开则保留原页，不自动激活历史计划 | PlanningWorkspace |
| notes | 切到收集箱后再选笔记子页，按笔记 ID 定位 | 笔记列表与编辑器 |
| life | 切到生活页，保留商品、事件、票据子类型及目标 ID | 生活模块 |
| knowledge | 切到能力中心，按文档与知识库 ID 定位 | KnowledgeSection |

发出定位意图只能证明已分发。验收还需核对目标模块是否展示了正确对象。

## 8. 搜索限制

- 只读：不修改任务状态、剪贴板记录、Agent 状态、暂存数据、现场、规划进度。
- 不返回大正文：剪贴板正文/HTML 不出 IPC；暂存架 `content` 不返回（可参与命中）；
  不读取文件内容做全文检索；图片/文件二进制完全不加载。
- 每类默认 6 条、上限 20；总结果 = 分类数 × 每类上限。
- Agent 只搜标题/外部 ID/来源名/任务标题；mock/benchmark/selftest 数据按既有隔离规则排除。
- 已发现（未登记）应用不进入搜索结果（见 §11）。
- 组件库只读元数据与短摘要：不读源码正文，不加载详情分片，不执行用户组件代码；项目作用域组件源不进入全局搜索；
  内置目录只检索组件 / Hook / Token，1.7 万条 CSS 样式资产不参与（避免噪声）。

## 9. 隐私策略

- 全部搜索只在本地 SQLite 执行，无网络请求、无云端服务、无 AI 总结。
- 搜索词与命中内容不写入运行日志（后端无 query 日志；错误只带错误类别）。
- 最近搜索仅存 `localStorage`（key `taskdock.global_search.recent`，≤10 条，去重、最新在前、
  可一键清除），随 WebView 数据目录留存，不出本机。

## 10. 性能设计

- 前端防抖 220ms。关键词、分类、有效项目变化或关闭时，立即清除可选的旧结果、作废在途响应并取消待触发查询。仅同条件重试失败保留已有结果。重开时保留输入，按当时的项目范围重新查询。
- 后端：`spawn_blocking` 包裹；单一只读连接；`LIMIT limit+1`；不读大字段；无新线程/轮询。
- 实测（2026-11-04，debug 构建，`search_scale_benchmark_10k_rows`，Windows 本机）：
  **10k 任务 + 10k 收集箱 + 2k 剪贴板 + 1k 暂存架（共 23k 行）全分类一次查询：命中 19ms / 空结果 12ms**。
  LIKE 扫描在该量级远低于可感知阈值，**暂不引入 FTS5**；若未来数据量级显著增长再评估
  （索引只能作为派生索引，需单独评估备份一致性并交主 Agent 协调）。

## 11. 当前边界与后续接入

- **已发现（未登记）应用**：第一版只搜索已保存导航目标（`navigation_targets`）。搜索已发现应用需要
  只读的扫描缓存访问器（现有 `scan_installed_apps` TTL 内只读、过期会同步重扫，不适合在按键路径触发）
  与 AppPicker 确认登记链路，留待下一轮以「弹窗打开阶段后台刷新一次缓存」的方式接入。
- **大小写**：LIKE 对 ASCII 不区分大小写；如需全 Unicode 折叠，引入 `LOWER()` 表达式索引或 FTS5 时一并处理。
- **快速笔记**：模块实现后按 §2 末尾的适配器步骤接入，分类自动出现（无虚假数据源）。
- **FTS5**：见 §10，有实测依据后再议。
- **组件库**：内置目录由前端首次命中组件库搜索时动态加载（约 3 MB 生成物，独立 chunk）并缓存归一化搜索行，
  不进入首屏主包；项目作用域组件源与 CSS 样式资产暂不参与，后续按需再评估。

## 12. 测试与证据

- Rust：`src-tauri/src/global_search/tests.rs`（转义/等级/全类命中/Agent 隔离/
  排序/limit+1/空查询/特殊字符/超长/非法分类/同名异 ID/Unicode/失效标注/万级基准/项目作用域收敛）；
  `component_tests.rs`（组件库组件 / Hook / Token 命中与项目作用域来源排除）。
- 前端：`src/lib/globalSearchBridge.contract.test.ts`（前后端分类、参数和响应字段）、
  `src/lib/globalSearchComponents.test.ts`（内置目录搜索与 components 分组合并）、
  `src/store/useGlobalSearchStore.components.test.ts`（组件库来源触发条件）、
  `src/components/component-library/ComponentLibraryPanel.locate.test.tsx`（组件库定位跳转）与
  `src/store/useGlobalSearchStore*.test.ts`（防抖、作用域、失败重试、门禁和最近搜索）、
  `src/components/global-search/GlobalSearchDialog.test.tsx`（渲染/键盘循环/Enter/Escape 弹层/最近搜索/点击；
  2026-11-16 起含 5 个下拉形态用例：无遮罩+输入框聚焦、Escape 一次收起、层外点击收起、
  输入行 portal 到顶栏字段且面板不重复输入框、字段内输入的 ↑↓ 仍走同一键盘处理；
  2026-12-13 起再含 5 例：武装态 Escape 两段式、最近搜索进键盘序、最近搜索与命令组序号不串位、
  清空复位分类、重开整段选中）。
- 验收资料：`tmp/acceptance/global-search/`。

## 13. 变更记录

### 2026-12-24（续）：结果卡片扁平化、图标底衬方案 C、滚动不跳动

- **结果卡片去阴影**：去掉 `.gs-panel .gs-item` 默认/悬停/选中的 `box-shadow`（卡片投影、选中光晕与图标投影），
  只保留 1px 描边、圆角与选中渐变，列表更轻更干净。
- **图标底衬方案 C**：数据结果图标位由「14% 纯色填充」改为「分类色 10% 混入卡面 + 同色系 26% 内描边」，
  选中态反转为面板面 + 38% 同色细边，避免和选中渐变叠色；命令/短语组与真实应用图标不受影响。
- **滚动时吸顶组头跳动修复**：`GlobalSearchResults` / `GlobalSearchCommands` / `GlobalSearchPhrase` /
  最近搜索的 `scrollIntoView` 仅由键盘导航触发；悬停改选中项不再滚动，避免滚轮划过条目时列表按整卡高度吸回。
  回归测试：`GlobalSearchResults.test.tsx`「悬停改选中项不触发 scrollIntoView」。

### 2026-12-24：应用与网址拆分、吸顶组头遮罩、输入行单清除按钮

- **应用 / 网址拆分**：新增 `websites` 分类（`navigation_targets.target_type='url'`），`apps` 排除网址目标；
  分类顺序 `apps → websites → components`。网址结果复用应用的真实图标链路（站点 favicon）、统一启动
  （后端按 `target_type` 打开网址）与打开计划，工作台、桌面舱、开始菜单与胶囊同步兼容。
- **吸顶组头完全不透明**：`.gs-group-head` 先铺实色 `--color-bg-elevated` 再叠 `--dialog-face`，
  并抬到 `--z-sticky` 层；个别主题的 `--dialog-face` 是带 3–4% 透明的渐变，此前滚动内容会从组头下透出。
- **输入框只保留右侧清除按钮**：删除左侧 CircleX 与常驻关闭 X；有关键词时显示右侧 `X`（`清空搜索`），
  点击清空输入并把分类复位「全部」。关闭走 Esc / 点击外部 / 模态遮罩点击（模态不再有可见关闭按钮）。

### 2026-12-18：胶囊搜索交互打磨

- **快捷键**：胶囊窗口内 `Ctrl+F` 打开搜索（兼容 `Ctrl+Shift+F`；key repeat 不来回翻转）；tooltip 同步「全局搜索 (Ctrl+F)」。
- **Esc 逐级返回 + 焦点归还**：搜索视图内 Esc 先退回当前分类面板（与「返回面板」同一出口），再按一次才收面板；返回 / Esc / 快捷键退出后焦点还给面板头部的搜索入口 `[data-cap-search-trigger]`（走轨道切分类、收起面板不抢焦点）。
- **输入法**：拼音/假名组合期间不发请求、不按 Enter 打开条目；`compositionend` 用最终落字文本立即检索（0ms 调度）。
- **连续输入不闪空**：输入新关键词时保留上一份结果淡化占位（`.cap-gs-results[data-stale="true"]`，0.55 透明度 + 不可点 + `aria-busy`），刷新中 Enter 不开旧条目，新结果返回即替换。
- **细节**：鼠标点分类 chip 后焦点回输入框可续打；新结果 / 切分类 / 重试后结果区回顶；`sr-only role=status` 播报结果数。
- 测试：`CapsuleSearchLite.test.tsx` 17 例、`CapsuleDock.test.tsx`「全局搜索入口」8 例全过。

### 2026-12-18：弹窗结果落成「独立浮卡 × 分类色」

- 按用户确认稿（`output/global-search-cards/preview.html`）把弹窗结果从扁平行改成独立浮卡：
  卡面/描边/圆角/投影 + 4px 间隔；分类色只进组头色点、图标底衬、命中高亮与选中态，不加左侧粗色条。
- 分类色挂 `.gs-group[data-category]` 的单一色相 `--gs-cat`，浅底/描边/光晕由 `color-mix` 派生并跟随主题表面色；
  `:root[data-theme="dark"]` 只提亮 12 个色相。选中态渐变、描边、光晕全部跟随所属分类。
- 胶囊面板沿用 `.cap-card`，浮卡规则只作用于 `.gs-panel`，两个形态互不影响。
- 校验：`impl-check.html` + `capture-impl.mjs` 用生产 CSS 渲染浅色/深色两版截图并回读计算样式；
  `GlobalSearchResults.test.tsx` 增补「分组带 data-category」用例；样式守卫未新增字面值。

### 2026-12-18：组件库结果与卡片统一可见性口径

- 新增 `src/lib/componentLibrary/catalogVisual.ts`：按目录元数据判定五类不可单独呈现 UI 的条目
  （上下文容器 / 错误边界 / 常量别名 / 函数内私有图标变量 / 只转投 children 的容器）。
- 组件库「全部资产」卡片与全局搜索 `components` 分类都跳过这些条目；外部扫描来源按名称过滤，
  可见性未知的图标变量不猜。工程索引、资产详情与覆盖情况里的「非视觉条目」数量保持完整事实。

### 2026-12-17：胶囊面板内全局搜索（面板内二级视图 + 跨窗定位）

- **入口**：胶囊一级面板头部统一增加「全局搜索」图标按钮（`PanelSearchProvider` → `PanelHead`，二级视图与搜索视图自身隐藏，不占轨道槽位）；胶囊窗口内 `Ctrl+Shift+F` 打开 / 再按一次退出；折叠态先展开面板再呈现搜索视图；切换分类槽位或收起面板时清掉搜索视图。
- **形态**：不走弹窗/下拉层（胶囊窗口被 Win32 `SetWindowRgn` 裁剪），在面板区渲染 `CapsuleSearchLite`（`src/components/capsule/`）：`SearchField` 胶囊变体 + 分类横向滚动 `Segmented` + 结果区复用 `GlobalSearchResults` + 最近搜索（同一 `taskdock.global_search.recent`）+ 面板内 `.cap-gs-notice`（启动/导航失败不依赖被裁掉的 Toast）。
- **数据**：直接复用 `global_search` 只读命令与 `lib/globalSearchComponents` 的组件库合并；输入防抖 220ms、`seq` 乱序防护、分类切换立即重查。
- **跳转**：`apps` 在胶囊内 `navNavigate(..., { action: "focus_or_launch" })` 直接启动；`agents` 走既有 `agents + sourceId/sessionId/refId`；其余分类经 `openWorkbench({ tab, locate })` 跨窗提交。`WorkbenchNavTarget` 新增可选 `locate`（Rust `WorkbenchNavLocate`，camelCase），工作台导航提交后调用 `navigateToSearchTarget(..., requestLocate)` 复用现有 `pendingLocate` 定位链路；`WORKBENCH_TABS` 同步补上 `component-library`，与前端 `WORKBENCH_ROUTES` 对齐。
- **测试**：`CapsuleSearchLite.test.tsx`、`CapsuleDock.test.tsx`（入口 / 快捷键 / 收起复位）、`WorkbenchShell.test.tsx`（locate 写入与无效拒绝）、Rust `workbench_nav_locate_normalizes_and_serializes_camel_case`。

### 2026-12-17：接入组件库分类

- `CATEGORIES` / `GLOBAL_SEARCH_CATEGORIES` 新增 `components`（组件库），位于 `apps` 之后。
- 后端新增 `search_components`：查询全局作用域组件源的 `component_entries` / `component_tokens`
  （组件 / Hook / 样式 / Token），返回类型、来源名与定位 id；不读源码正文，项目作用域组件源不进入。
- 前端新增 `src/lib/globalSearchComponents.ts`：按需动态加载内置静态目录（组件/Hook/Token），
  与后端结果合并排序并截断到每类上限；未进入项目作用域时不触发内置目录加载。
- 结果跳转：`components` 切到组件库页，`ComponentLibraryPanel` 消费定位意图，`CatalogWorkbench`
  收窄关键词并选中目标资产、打开详情面板。

### 2026-12-13：交互减摩擦（Esc 两段式、最近搜索前置、清空复位、重开整段选中）

- **武装态 Escape 只做一件事**：写意图按过一次 Enter 后，下拉形态按 Escape 仅取消二次确认，
  面板、输入、结果都保留；再按一次才收起整层（内层 `menu` overlay 比 Popover 外壳更内层，先命中）。
  此前下拉形态一次收起，而底栏写的是「Esc 取消确认」，按提示操作等于把整句重打一遍。
  武装在别的候选上时底栏同样按真实行为写「Esc 取消确认」。
- **最近搜索前置并进键盘序**：空查询时「最近搜索」排在命令组之前（默认命令十余条，压在末尾要滚过一整组），
  并纳入同一条 flat 序：↑↓ 选中、Enter 用该历史重搜、焦点回输入框、选中项自动滚入视野。
  序号 0 现在是最近一条历史；没有历史时仍是首条命令。
- **清空 = 回到默认浏览态**：清空按钮同时把分类复位「全部」，命令组与句式示例条立即恢复
  （旧行为停在数据分类清空后只剩一句空态，还得再点回「全部」）。
- **重开整段选中**：保留关键词重开时把输入整段选中，直接打字即重新搜索，
  不再把新字接在旧词尾巴上（此前需先手动全选或删一遍）。

### 2026-11-16：工作台搜索入口由居中弹窗改为顶栏下拉层

- 工作台（`workspace` 窗口）顶栏搜索字段点击后，面板锚定在字段下方展开（`ui/Popover`，
  `placement=bottom-start`，6px 间距）：**无遮罩、不锁 Tab 焦点、点击层外或 Escape 一次收起**，
  不再是页面中央的模态框。
- `GlobalSearchDialog` 增加可选 `anchorRef`：传入即下拉形态，缺省仍为居中模态——主窗口只有快捷键、
  没有可见搜索字段，保留原形态；两种形态共用同一份面板内容与 store，不做第二套搜索实现。
- **输入框只有一处**：下拉形态下字段本体就是搜索框——`GlobalSearchDialog` 把输入行 portal 进顶栏
  字段（`inputHost`），面板从分类行开始，不再重复一个搜索框；关闭态该字段恢复成「占位 + 快捷键」按钮。
- 焦点：打开时聚焦顶栏字段里的输入框（不用 `ui/Popover` 的自动归还，避免 StrictMode 首次挂载的
  effect 重放把焦点抢回触发按钮）；关闭后若焦点落在 body 则归还字段里的触发按钮（`returnFocusRef`）。
- 聚焦描边只有一圈：字段内层 1px 边框在聚焦时透明，外圈 `outline` 内收 1px 压在原边框位置；
  字段内输入框去掉全局 `input[type="text"]:focus` 的 1px 描边 + 5px 光晕，避免「大圈套小圈」。
- 下拉面板宽 560px（随窗口收敛），高度受基元 `--popover-max-h` 约束（上限 520px），
  长结果在面板内滚动，分组头保持 sticky。

