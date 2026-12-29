# 09｜UI/UX 与响应式规范

## 1. 设计目标

减少写作中断、保护正文、降低资料切换成本。视觉服务于写作效率与进度判断：指标卡、进度条只承载真实派生数据，不做装饰性数据大屏堆砌；颜色、圆角、间距复用全局语义 Token。

## 2. 页面信息架构

原型共 19 页（`docs/design-refs/workspaces/小说工作空间`，中文文件名），与当前模块的映射如下。模块全集与分组口径见 [08-导航沉浸与跨模块协作](08-导航沉浸与跨模块协作.md)；原型未覆盖的模块（如审校、弧光、线索、事项、关联、设置）仍在导航中保留。

| 原型页面 | 归属模块 | 备注 |
|---|---|---|
| 概览 | overview | 壳层挂载 |
| 故事规划-故事企划 | storyPlanning | 同面板「企划」标签 |
| 故事规划-故事大纲 | storyPlanning | 同面板「大纲」标签；面板另有「剧情线」标签 |
| 人物与世界-人物档案 | characters | |
| 人物与世界-世界观设定 | worldview | 统一页「世界观资料」 |
| 人物与世界-地点 | worldview | 世界观条目 `kind=location`；统一页内三栏只读骨架详情，非独立一级入口 |
| 人物与世界-势力组织 | worldview | `kind=faction`，只读详情视图（FactionDetailView） |
| 人物与世界-物品道具 | worldview | `kind=item`，只读详情视图（ItemDetailView） |
| 人物与世界-规则能力 | worldview | `kind=ability`，只读详情视图（AbilityDetailView） |
| 人物与世界-历史事件 | worldview | `kind=event`，只读详情视图（EventDetailView） |
| 人物与世界-设定关系总览 | settingsGraph | 关系图谱；只绘制本地可核对的两类关系 |
| 故事时间线-时间线 | timeline | 同面板时间线视图（页签统一叫「时间线」） |
| 故事时间线-事件详情 | timeline | 同面板事件详情视图（串行实现） |
| 场景与章节-场景管理 | scenePlanning | |
| 正文写作-正文编辑 | manuscript | 壳层挂载 |
| 修订与审校-修订总览 | revisions | |
| 故事连续性-检查详情 | continuity | |
| 出版与交付-出版总览 | publish | |
| 项目推进-项目总览 | projectProgress | |

> 2026-11-28 已变更：原型里的地点 / 势力 / 物品 / 规则 / 历史事件页面，不再是独立一级入口页，而是 `worldview`（世界观资料）模块内按条目 `kind` 分派的只读详情模板；原型页面本身保留在映射表中，归属模块列已按新口径改写。

### 2.1 各面板现状与未接入项

现状与缺口必须如实区分：下列「未接入 / 暂未提供」项在界面上禁用或标注，不渲染可点击的假按钮、不填充示例数据。

**概览（overview，2026-12-01 终验，2026-12-02 布局对齐修正）**

- 保留既有八块结构：书籍 Hero、全书统计、继续创作、创作进度、卷章结构、最近编辑、下一步重点、项目简介 / 快速操作；不为概览另造视觉体系，不修改全局 CSS。
- Hero 封面只做视觉识别，不重复完整书名；长书名在正文列内换行，不挤压封面。书名、题材、状态、故事方向保持明确层级。
- 全书统计统一 `DataCard`：全书字数为唯一主指标；无目标时不显示目标完成率。继续创作突出最近保存章节与主操作，归档项目使用「查看正文」语义。
- 概览按自身内容宽度排版。超过 1120px 时，统计下方首排依次为「卷章结构 / 最近编辑 / 快速操作」，约占剩余列宽的 44% / 24% / 32%；第二排「下一步重点 / 项目简介」按 1:2 分列。761–1120px 时第一排保留卷章和最近编辑两列，四个快捷入口作为一组另起一行。760px 及以下按这五块的阅读顺序单列显示。全新项目保留已有的简介与快捷入口。
- 创作进度只画真实数据：无章节时章节完成度为 null，不画 0%；目标完成率、进度条视觉宽度与 ARIA 使用同一原始值；近 7 天写「保存」不冒充新增字数。
- 卷章结构：卷与章分层；当前章节有选中态；卷展开与章节列表展开互相独立；长章节列表默认 6 条，可「展开其余 N 章」并「收起章节」，不让章节数无限撑高概览。章节列表 `truncated` 时标注 5000 条防御上限，不计算全量完成度。
- 最近编辑：章节 / 人物 / 世界观 / 时间线使用统一图标语义；按钮为「展开更多 / 收起」，不写「查看全部」；章节可精确打开对应章节；人物 / 世界观 / 时间线只诚实切换到模块，不伪装精确定位；读取失败就地报错并重试，不显示「还没有资料变更」。
- 下一步重点：外层写作事项优先；事项读取中 / 失败时显示真实状态与重试，不假定为空；无事项时按真实书稿数据生成建议；统计失败但事项成功时保留事项并就地提示统计失败；事项失败但统计成功时，保留失败提示，同时单独展示基于真实书稿数据的建议，不把事项失败解释成空事项。归档项目只提供「查看正文 / 查看故事企划 / 查看人物档案 / 查看世界观 / 查看时间线」等查看型动作。
- 请求状态：章节 / 分卷结构、最近章节 / 最近编辑、企划 / 人物 / 世界观 / 时间线三组数据各自独立结算；单路慢或失败不阻塞其他已返回数据，也不显示跨通道的统一 loading。统计接口 `null` / `undefined` 视为明确失败，不进入永久 loading，刷新失败保留旧统计并提供重试。
- 完全空项目（所有必要来源成功且为空，含写作事项）只渲染一个完整引导，「去写第一章」是第一视觉操作；不堆叠多组空态。1280×900 下主操作尽量位于首屏。全新项目判断不依赖无关的最近章节 / 最近编辑请求完成。
- 归档空项目（`archived=true` 且创作资料为空）不复用创建型完整引导，改为只读说明：「项目已归档」「当前没有可浏览的创作资料」，可进入正文、人物档案、世界观等模块查看现有内容；不出现创建、写作、设置目标等操作语义，不影响普通新项目引导。写作事项不属于创作资料；归档项目即使仍有事项，只要创作资料为空也进入只读说明，不展示事项操作。
- 概览使用 `novel-overview` 内容容器查询及全局 Token。桌面布局专项 `scripts/acceptance-novel-cli.mjs --overview-layout-only` 检查三列、两列与单列时的几何关系，并逐一打开正文、人物、世界观和时间线后返回。

**出版与交付（publish）**

- 真实派生：作品名、题材、当前字数、目标字数与完成率、卷章目录与章节字数、按选中章节读取的版本快照、审校轮次。
- 禁用并标「未接入」：EPUB / PDF / DOCX / TXT 格式导出、批量导出、封面与素材、排版与格式预览、发布渠道（电子书 / 文档交付 / 平台连载）、导出成品、准备发布、版本「查看全部」。
- 正文预览改为「在正文中打开本章」（携带章节 ID 定位到正文页）；「前往正文新建卷 / 章节」为真实跳转（归档项目仍禁用）。2026-11-29 更正：此前「IPC 层没有正文读取包装」的结论不成立，`novel_chapter_get` 一直存在。
- 出版准备进度按四态呈现：已完成 / 待处理 / 读取失败 / 未接入；失败项保留局部重试，不再与「未完成」混淆。
- 2026-11-29 已重做 `PublishOverviewPanel` 布局与状态口径（预览为主列、工具列有上限、四态进度）；原登记的「审校轮次读取失败置 0」「创作状态固定暂未提供」已修复。格式导出仍未实现，禁用与「未接入」标注保留。

**项目推进（projectProgress）**

- 真实派生：正文进度（有 targetWords 才算完成率）、章节完成（章节字数 > 0 口径）、场景总数（场景规划快照）、近 7 天更新字数 / 章节、最近更新章节。
- 2026-12-02 更正：阶段 / 里程碑不再是「未接入」。本页复用 `projectHubGetProject`（`project_hub_get_project`）的计划快照，在「项目计划摘要」只读展示阶段序号、里程碑数、功能 `已完成/总数`、交付物 `已完成/总数`，并提供跳转「项目管理」的真实入口（沿用现有导航与项目上下文）；不复制计划编辑器，不新建任务 / 里程碑模型。快照读取失败走局部错误 + 重试，刷新失败保留上次摘要并挂内联提示。
- 仍未接入：任务管理、创作计划（甘特排期视图）、创作日历、进度统计详情、当前重点（本周）、阶段时间轴、预估完稿日期、日均字数；复盘、风险与问题暂无数据模型。2026-11-29 起未接入项改为紧凑小卡（标题 + 一行原因），不再使用巨大空卡；空项目只渲染单一引导。
- 「近 7 天更新」是有保存记录的章节及其当前字数，不展示 ±% 环比，不写「本周新增」。
- 2026-11-29：整体进度改为全宽 Hero；正文进度 / 章节完成 / 场景总数 / 任务完成统一为 DataCard 网格，缺失显示「—」；章节/场景加载改为 `allSettled`，失败只降级对应卡片。

**故事时间线（timeline）**

- 不渲染：阶段箭头条、世界历史 / 主线 / 背景分类、事件定制图标、参与者头像、连续性绿勾。
- 时间类型只映射真实 timeKind 字段；不精确 / 未知时间按语义分组，不强放日期刻度。

**场景管理（scenePlanning）**

- 「暂未提供」：场景类型、镜头数、时长、星级（重要程度）、情绪数值（情绪曲线）、章节结构位置进度条 / 完成度百分比、主题 / 重点描写等本地无字段项；不编造数字、不放假色块与进度条。

**修订总览（revisions）**

- 一致性检查分组属连续性模块（continuity），不在本面板伪造；AI 摘要、评分、词级高亮不伪造；版本 diff 仍为后端行级 LCS。「修订摘要」仅展示作者创建快照时填写的备注，不是 AI 生成。

**正文编辑（manuscript）**

- 纯文本 textarea；目标字数进度环、富文本 / Markdown 工具栏、AI 续写未接入（`novel.aiAssist` 为 planned）。
- 编辑效率：底栏提供正文字号分段胶囊（`A− / 默认或当前字号 / A+`），与 `Ctrl+滚轮`、`Ctrl+加减`、`Ctrl+0` 共用档位；`Ctrl+S` 立即保存；`Alt+↑/↓` 切换上下章；选中正文时底栏显示「已选 N 字」；字号与阅读宽度写入本地偏好，重新打开沿用。提示统一收进底栏信息图标与按钮 `data-tip`。

**世界观资料详情（worldview，按 `kind` 分派只读模板，2026-11-28）**

- 选中条目先展示只读详情；点「编辑」才进表单。`faction / item / ability / event` 走各自 DetailView；`location` 走既有三栏骨架；`custom` 走通用只读块（名称 / 类型 / 标签 / 描述 + 章节引用 + 编辑入口）。`kindContext / locationContext` 保留为兼容入参；新入口统一由 `worldview` 统一页按 `entry.kind` 分派。
- 成员流转、持有流转、等级体系、事件时间线节点、影响评级等无字段项继续「暂未提供」；真实可用只有名称 / 描述 / 标签 / 类型与章节引用，可核对派生只有首次出现与出场记录。
- 引用顺序（P1-A）：`NovelEntityRef.sortOrder` 是**章节内资料顺序**，不可跨章比较；全书先后按 `volumeSortOrder → chapterSortOrder → chapterCreatedAt / chapterId` 稳定 tie-break（同卷序但不同卷时，再以卷创建时间 / 卷 id 区分）；未分卷排在所有卷之后。`chapterExists=false`（章节已删 / 悬空引用）或缺章序时顺序不可判定：只列章节标题、不渲染区间；`firstRef` 在任一引用不可判定时返回 null，显示「暂未提供」。重复排序逻辑已统一到 `settingDetailProps.ts` 共享 helper。
- 事件双语义：EventDetailView 的「章节呈现范围」由 refs 派生；「故事发生时间」本地无字段，独立一行显示「暂未提供」；二者不得互相顶替。
- 人物 / 关系 / refs 读取失败：显示「暂未提供」或省略区块，不显示「0 人 / 0 条」。

**人物 / 世界观列表（侧栏分页计数）**

- 人物侧栏人数用后端 `total`；世界观侧栏分母用 `filteredTotal`，类别计数用 `kindCounts`（服务端 SQL `GROUP BY` 聚合，禁止前端遍历条目统计）；`truncated` 时展示「加载更多」。
- 截断 / 范围文案统一口径：列表与成员区写「已加载 N / 共 M」；候选搜索写「仅显示匹配前 N 条，请继续输入关键词」；还有未加载成员 / 同类条目时追加「还有未加载成员 / 同类条目」。禁止以首屏条数充当总数。
- 读取失败或计数缺失：显示「暂未提供」或按「已加载」口径标注，禁止把加载失败显示成 0 人 / 0 条。
- 势力成员计数：0 人 →「0 人」；成员与总数一致（如 8 人）→「8 人」；截断（如共 205 人、已加载 200）→「已加载 200 / 共 205 人（还有未加载成员）」；人物档案未加载 / 读取失败时不计数，写「暂未提供」。

**关系图谱（settingsGraph）**

- 默认显示人物关系和成员归属。已保存的势力 ID 提供可核对的实线；旧接口缺少 ID 时的唯一名称推断用虚线并标注待确认。启用叙事来源后可查看有记录的场景、时间事件、大纲、剧情线和章节关系。
- 最短路径为真 BFS，≤2 跳；优先展示可达的 2 跳路径，没有 2 跳再退回 1 跳；路径标注「基于当前可见子图」，节点与边只来自已加载数据，不是全量。
- 人物 / 设定各自分页加载，展示 `charactersTotal / entriesTotal`；截断时明确「已加载子图，路径与计数不代表全量」，提供「加载更多子图」。
- 图谱中同类型同名的节点补充已有别名、所属或摘要，章节点和章节引用显示卷名。选择后支持键盘打开对应对象的详情；未提供对象定位的宿主会说明只能切换模块。从「本章资料」进入人物或设定时保留来源章，详情可一键返回停笔位置。

**故事连续性（检查详情，continuity）**

- 真实映射：严重度计数（high / medium / low 由 summary 派生）、上次检查时间与范围、检查规则列表（`rules` 的 title / description / severity / source）、问题列表与 `CONTINUITY_FILTERS`（待处理 / 已接受 / 需复核 / 已驳回 / 已修复 / 全部）、问题计数「n / total」、严重度与来源徽标、问题标题 / 说明 / 目标、证据条目（`refType` 标签 + 摘录）、关联章节 / 场景（scope 标题）、问题状态 / 处理备注 / 状态历史、处理动作按 `continuityActions(status)` 与必填原因写入。
- 「暂未提供」/未接入：通过项计数（summary 无 pass 字段，显示 `—`）、潜在影响条目、处理人（无 assignee）、可能原因独立分析与修复建议（未生成列表或「一键应用」）、三节点时间线状态（仅在有 timeline 类证据时列出）、关联设定的「查看」跳转（无导航 IPC，只读行）、顶部维度 Tab（人物一致性 / 时间与事件等，无对应筛选口径未复刻）。
- 口径：问题与证据全部来自 `reviews/continuity` 快照，规则运行由用户显式触发；不伪造证据正文、时间戳与影响范围。

**推进组：写作事项（items）与任务关联（links）（2026-12-24 统一原型接入）**

以 `output/novel-workspace-prototype.html`（round37 / round38 定稿）为视觉与交互准绳落地，正式代码既有的 IPC 状态、多 kind 兼容与真实能力全部保留。

- **像素级对齐（2026-12-25，仅 novel kind × 沉浸态 `immersiveMode`）**：小说项目沉浸态下的 items / links 两页不渲染 `ProjectWorkspaceHeader`（其蓝色归档条一并隐藏），根容器加 `wb-project-novel-progress`，主列 `.wb-project-main` 内边距改为 12px（视口 ≤1399 时 10px），页卡直接作为主列唯一子元素吃满可用高度；页头「页面标题 / 设置根目录 / 项目统计 / 概览」在这一组不出现。**Global 非沉浸模式不适用**：保留项目页头与旧布局（不挂 `wb-project-novel-progress`，不隐藏页头，内边距不改成 12/10），避免「页头隐藏但内边距未生效」的错位。两页的归档只读提示改为页内原型同款黄色警告条 `NovelProgressArchiveBanner`（`src/workbench/NovelProgressParity.tsx` + `novelProgressParity.css`，小说作用域类名 `.wb-novel-progress-banner` / `.wb-novel-progress-banner-links`：黄底黄边、14px 三角图标 1.8 线宽、12px/1.55、padding 8 10、圆角 10；items 文案「项目已归档，当前为只读状态，不能新增、修改或删除事项。」、links 文案「项目已归档，当前为只读状态，不能关联或解除任务关联。」），其他 kind 仍由外壳页头渲染归档 Notice。这两页的确认弹窗（删除事项 / 解除关联）使用 `ConfirmDialog variant="novel"`（`.ui-confirm-novel`）：480 宽、圆角 12、`--elev-3` 阴影、无警告三角与非红 16px 标题、无头/体分割线、头 16 18 10、体 2 18 14（13px/1.7）、底栏 12 18 16 + 1px 62% hair 上边线右对齐、按钮 28 高 / 左右 9 / 12.5px / 圆角 8、危险按钮默认白底 `--color-error` 字 + 40% 红描边、hover 实心 `--color-error` 白字；遮罩 scrim 浅 rgba(15,23,42,.36) / 深 rgba(2,6,23,.52)、padding 24。底栏统一白底/次级规则仅作用于 `button:not(.primary)`（含 hover）；`button.primary` 借用 28px 小尺寸并按共享 `.btn.primary`「悬浮胶囊」口径**显式补齐表面**（`--surface-raised` 底、`--accent` 文字、semibold、pill 圆角、`0 0 0 1px var(--border-subtle)` + `--elev-1` 描边环，hover 上抬 2px 并换 `--border-strong` + `--elev-3`，active 回弹 0.95）——原因是 `desktop-shell.css` 未分层的全局 `button { background: none; color: inherit; border: 0 }` reset 会盖掉 `@layer components` 里 `.btn.primary` 的表面（独立验收 B 在真实构建页实测：只设尺寸时主按钮为透明底/继承色）；`variant="novel"` + 非 danger 的确认按钮因此仍是主按钮样式（2026-12-25 独立验收 B 复验补正），危险按钮规则与 danger 弹窗视觉完全不变。仅 `variant="novel"` 生效，共享 `ConfirmDialog` 默认外观（400 宽、三角危险标题、实心红按钮）与其他模块不变。所有 novel 专属样式以 `.ws-items-page[data-kind="novel"]` / `.ws-links-page[data-kind="novel"]` 作用域限定，非 novel kind 的现有呈现保持不变。
- 写作事项（`GenericItemsPanel` + `GenericItemsQuickAdd`）：主栏白卡 + 右栏「写作概览」白卡。快速新增为白卡内联标题（裸线性 `ClipboardList` 14px，无紫色方底）+ 阶段 datalist 输入 + 添加按钮；novel 占位固定「事项标题」「阶段（可选）」、分区标题「添加写作事项」、按钮「+ 添加」（32px 高 / padding 0 12 / 12.5px；输入 32px、圆角 8、左右 padding 9px）、下拉/搜索 30px、8px 圆角；筛选用 `Select` 触发按钮 novel 下 `font-size: 12px / line-height: 18px / padding: 0 24px 0 8px`（外框 94×30、圆角 8），箭头绝对定位贴右 8px 垂直居中（原型背景图位置），不占内容宽度。快速新增标题/阶段输入与阶段输入 Enter 提交均带 IME 守卫（`nativeEvent.isComposing || keyCode === 229` 不提交）。清单按阶段分组：表头仅「事项 / 状态 / 更新 / 操作」四列，行内不再重复阶段列；行 min-height 42px（含边框实测 45）、padding 8 12、标题 12.5px/500、状态胶囊高 24px / 字号 11px/600；组头高度 34px，仅阶段名（12px/600）+ `完成 x/y`（11px/400）+ 72×5px 无节点胶囊进度条（`role="progressbar"`），无装饰竖条、数量徽标与百分比。状态 chip 点击循环（待办 → 进行中 → 受阻 → 完成 → 归档，`aria-label="切换「X」状态，当前：Y"`），删除沿用 `useWorkspaceItemDeletion` + `ConfirmDialog` 二次确认（novel 传 `variant="novel"`）。novel 空态为紧凑平铺空态（32px 圆角 10 图标底 + 「还没有写作事项」12.5px/600 + 描边小按钮「添加第一条」，无长说明、按钮 28px 高；归档时按钮禁用并带 `data-tip`），清单卡按内容收高不拉伸占满；非 novel 保留原空态（图标 + 标题 + `emptyHint` + 主色「添加第一条」）。归档时新增/状态/删除禁用并带 `data-tip`，搜索仍可用（与原型一致）。
- 写作概览右栏三卡：① 小说专属「写作节奏与全书目标」（主数字 21px + 近 7 天；全书目标为 null 时显示「未设置」且不渲染 6px 胶囊渐变进度条；保留 loading / 失败重试）；②「阶段与状态概览」（64px 环形完成率 + 待办/进行中/受阻/完成/归档五状态计数，五项之和即总数、不再重复总数徽标或「已完成」别名；阶段条四列；空显示「还没有阶段数据」，失败保留「阶段统计暂不可用」）；③「待推进事项」（受阻 → 进行中 → 待办，同状态按更新时间倒序，最多 6 项；徽标仅在 >0 时显示条数；空显示「没有待推进事项」）。原型卡内「概览 ↗」链接移除，`onOpenOverview` prop 保留以兼容调用方，项目概览由外壳导航进入。右栏配色 `color-mix(surface-secondary 55%, surface)`、卡圆角 12px、卡内边距 11/12/12、卡间距 10px。
- 多 kind 兼容：开发/漫剧/通用共用同一组件，文案走 `itemsNoun`/`emptyHint`/`stageHint`；游戏 kind 保留「制作事项管理」与 `GameProductionItemEditor`、`data-game-focus` 聚焦链路；`focusItem` 视觉聚焦 token、删除级联文案、props/回调签名不变。归档提示：novel 两页为页内黄色警告条（页头已隐藏），其他 kind 仍由外壳 `ProjectWorkspaceHeader` 统一渲染、页内不重复。
- 任务关联（`ProjectTaskLinksPanel`）：顶层双白卡「已关联任务」（0.9fr 窄）+「可关联任务」（1.1fr 宽），卡头只留卡名 + 分段筛选（全部 / 待办 / 已完成，带计数）与搜索；已关联计数基于搜索过滤后的集合，读写失败/无缓存时显示「—」；可关联计数取 picker 当前结果，错误且为空时显示「—」。表头统一「任务 / 优先级 / 状态 / 时间 / 操作」，时间列前缀为已关联「截止 / 关联于」、可关联「截止 / 更新于」。操作统一为文字+图标静默按钮（解除关联中性弱色、关联品牌色，无描边胶囊）；非重复标题的可访问名仍为「解除关联 / 关联」，重复标题才追加「：X · #code」。
- 解除关联二次确认复用共享 `ConfirmDialog`：标题「解除任务关联？」、危险确认按钮「解除关联」、取消按钮默认聚焦；说明为「将解除本书稿与「X」的关联。任务仍保留在任务系统，不会删除或修改原任务。」（非小说 kind 用「本项目的{subjectLabel}」）。取消不触发回调；确认后沿用原关联动作与失败恢复（阻断解除弹窗、恢复入口、banner 与错误码链路）。共享确认框约定核对：`Dialog` 底栏 `.ui-dialog-foot` 右对齐、按钮顺序 `[确认, 取消]`、`danger` 走 `.btn.danger`、取消按钮 `data-autofocus`；novel 两页通过 `variant="novel"` 使用原型独立外观（见上「像素级对齐」），共享默认外观未改。
- 任务关联保留能力：开发项目 `DevModuleHead`（任务关联 +「查找任务」）与「项目任务来源」卡（5 列来源表、来源 chip、加载/错误/空态、生命周期入口 `onOpenLifecycleObject`）仅在开发 kind 渲染；非开发 kind 按原型不渲染重复页头标题与来源卡。可关联卡底部 footer（范围提示 →「加载更多（最多 200 条）」→「重新查询」→「刷新 / 刷新中…」）在 **novel 默认态不渲染整条**（不占像素，双卡等高吃满工作区）；**仅当分页或窗口上限需要继续操作时露出**：`picker.canLoadMore` / `keepingLoadMore` / `picker.atWindowLimit`（「范围说明」仅非 novel 或 `atWindowLimit` 时显示）；`picker.loading`、`status === "loading"`、`picker.error`、`status === "error"` **不再**让 footer 露出——加载反馈留在卡内既有 loading/inline 状态与卡头刷新按钮（禁用 + 「刷新中…」提示），错误反馈由卡内内联错误态承担（见下）。非 novel kind 维持常驻 footer。**刷新入口（默认无 footer 也可达）**：① 手动——「可关联任务」卡 `.ws-links-title-row` 内 24×24 图标按钮（`aria-label="刷新任务关联"`、`data-tip`、`RefreshCw` 12px，`onClick=refreshAll`，`refreshing` 时 disabled），初始 `position: absolute`、`opacity: 0`、`pointer-events: none`，不占位不参与默认截图几何；卡头 `:hover` / `:focus-within` 时显现，`:focus-visible` 始终可见并带 2px `--accent` 焦点环；`@media (hover: none)` 触屏常显可点；② 自动——novel links 在 `window focus` 或 `document.visibilitychange` 变为可见时调用 `refreshAll`（`onRetry?.()` + `picker.reload()`），带 5s 节流（`NOVEL_LINKS_AUTO_REFRESH_THROTTLE_MS`）与在途（`refreshing`）保护，不重置/不丢当前搜索与状态分段，不对非 novel kind 生效；页面隐藏时忽略。**错误态去重**：已关联错误（`stale-error` 与无缓存 `error`）与可关联查询错误（`stale-error` 与无缓存 `error`）都在卡内渲染可达内联重试（已关联「重试」在 `onRetry` 缺失时退回刷新，可关联「重新查询」调 `picker.reload`）；novel 下 `picker.error` 时即使 footer 因 `canLoadMore`/`atWindowLimit` 同时露出，也不再渲染 footer 里的第二个「重新查询」按钮，保证页内只有一个「重新查询」入口。在途 `role="status"` 反馈仅在关联/解除进行中渲染。加载/错误/stale/空态/无结果/归档只读与现有 testId 保留；novel 空态/无结果用原型紧凑态（32px 图标底、标题、「去选择任务」或「清除筛选」描边小按钮，无长说明）；no-results 的 `.ws-state--block` 标题用 `var(--text-primary)`、动作区 `margin-top/gap: 6px`（原型 `.st-empty-acts`），仅 novel links 作用域。两卡 `<section>` 保留 `data-testid="links-stat-linked"` / `"links-stat-available"` 作为既有导航与测试锚点。
- 归档只读：novel 两页在页内渲染原型黄色警告条（见上），写入口禁用并解释原因（解除/关联按钮 `data-tip` 区分归档态）；items 快速新增两个输入框（`.ws-items-quick-form .ws-items-title:disabled` / `.ws-items-stage:disabled`）在归档态对齐原型 `.st-input:disabled`（`background: var(--surface-sunken)`、`color: var(--text-tertiary)`、`cursor: not-allowed`、`opacity: 1`，浅/深色由 token 自动切换）；links 两卡分段按钮同样 `disabled={archived}`（复用 `.ws-links-seg:disabled`，与原型 `.lk-seg:disabled` 一致），两个搜索框随原型禁用、items 搜索保持可用。**归档 + 200 条上限**时 footer 范围文案不得再引导已禁用的搜索，改为「已到 200 条查询上限：已加载最近 200 条任务（归档只读，筛选不可用）」。其他 kind 仍由外壳页头归档 Notice 唯一呈现。

## 3. 交互要求

- 创建/编辑/删除状态清楚。
- 删除必须确认；删除卷需明确提示会级联删除卷内章节。
- 保存失败保留草稿。
- 空数据和请求失败视觉不同。
- 分页 / 加载更多失败是局部错误态：保留已加载内容，给出独立错误提示与重试入口；不清空既有列表 / 图谱，不永久禁用按钮（首屏重载 / 刷新后恢复）。
- 竞态的用户可感知行为：切换搜索关键词、类型或项目后，旧请求结果不再追加进新列表；首屏加载中「加载更多」不可点。
- 归档项目禁用写入口并解释原因；概览的归档状态只保留查看型建议与只读导航，不出现「写下第一章 / 设置全书目标 / 建立人物 / 补充世界观」。
- 概览错误态就近展示：统计、卷章、最近编辑、写作事项各自有局部错误与重试，顶部横幅不能成为所有区域唯一的错误说明；有旧数据时保留并标注可能不完整，无旧数据时明确失败，不显示成空数据。
- 搜索走服务端，不加载全库后前端过滤。
- 切换对象后详情滚动回顶部。
- 键盘可完成关键操作。

## 4. 响应式

### 4.1 实测内容区宽度

外壳左侧工作空间导航常驻。小说项目的通用右侧「上下文」栏默认收起（用户可在顶栏手动展开，选择写入 `novelDetailOpen`，不影响其他类型项目）；默认收起后 1280 窗口内容区约 1020px，展开后约 712px。页面内容区实测（`.wb-project.ui-page-frame`）：

| 窗口宽度 | 内容区宽度 |
|---|---|
| 1920 | 1360px |
| 1536 | 976px |
| 760 | 508px |

1920 档内容区接近 1:1 还原原型（原型内容区 1364–1460px）；1536 / 760 档一律走容器查询收叠。

### 4.2 容器查询口径

- 面板只查询祖先 `.ui-page-frame`（`container-name: ui-page`），**不写视口断点**；容器不能查询自身尺寸。
- 常用容器档位：1180 / 1100 / 980 / 760 / 520，各面板按自身信息密度取用；更细分档位以面板 CSS 注释为准。
- 宽屏：正文为主，卷章树与资料检查器两侧辅助。
- 中屏：资料检查器收窄或可折叠；多栏面板按容器档位降级为两栏 / 单列。
- 窄屏：正文优先，正文页本章资料改为正文表面的侧向抽屉（不转为下方折叠区）；卡片网格单列。
- 不允许双向横向溢出挤出正文输入区；滚动职责清晰，避免窗口、面板、列表多层抢滚动。

具体规则以各面板 CSS（`@container ui-page …`）和全局响应式规范实测为准；本文件不把建议值冒充既有实现。

### 4.3 正文精修工作台

- `ProjectWorkspaceHeader` 使用项目名、类型与状态呈现项目上下文；根目录未设置、已失效、可用分别提供设置、重新设置、打开入口。窄窗口的次级项目设置放进现有更多菜单。
- `NovelManuscriptPanel` 复用一个 `WorkspaceSplit`：左侧卷章目录，主区内停靠正文与 `ChapterContextPanel`。面板以内部分隔线衔接，不叠加独立卡片；正文头部和页脚位于滚动区外。卷章搜索、创建及安全删除沿用原动作；资料区独立滚动。
- 正文表面使用现有主题 Token 派生的连续浅灰画布，暗色使用同一语义推导；输入控件无独立边框、圆角或控件阴影，聚焦只显示轻量强调。舒适模式下顶部章节信息、正文输入、底部状态共用 840px 上限和居中基准；宽屏模式三者一起占满 editor 内部可用列宽。正文聚焦保留文本插入光标，不点亮纸面边缘。卷章目录和本章资料保持克制的辅助层级及独立滚动，不改变 520px 停靠面板最小宽度。七档视口在普通／专注明暗主题分别检查对齐、纸面焦点、工具可用与状态不截断；保存、归档、空章和草稿恢复单独用真实交互或定向回归取证。
- **第三阶段（2026-12-04）纸面融合**：正文面板不再画边框与圆角，纸张灰连续铺满整个中间栏，直到左右两条 `ui-resizer` 1px 细线；
  正文聚焦不绘制竖线或描边，保留插入光标和文本选区。禁止再出现「带圆角边框的灰块浮在白色工作台里」的
  白｜灰｜白三段割裂，也禁止用单元素 margin 掩盖宽度契约。
- **沉浸专注写作正文工作台限宽（2026-12-21）**：沉浸模式已放开整页 1600px 页框；为避免 1920 宽屏下稿纸边界拉满整屏，`.wb-project-focus-novel .manuscript-root` 自身 `max-width: 1280px` 并居中，≤1280 时占满可用宽度。普通模式不受影响，继续使用整项目 1600px 页框与页头/模块导航对齐；限宽只作用于工作台卡片外框，内部 840px 正文列契约不变。
- **第三阶段信息层级**：顶栏位置行按「卷 > 章 > 序」分级——所属卷为最重一级（15px/650/primary），章名（唯一 h2）次之（13px/600/secondary），章序与保存状态为 tertiary（12px/400/tertiary）；章名只有章号（尚未起名）时按章序同级处理，不按主标题放大，任何情况下章都不得盖过所属卷；底栏唯一 primary 项是
  「本章 N 字」，其余数值 secondary、标签 tertiary，全部 `tabular-nums`。目录新建卷入口降为次级按钮，与新建章节不争权重；
  当前章用 `--accent-soft` 实底 + 650 标题；资料面板「其他设定」降一级（11.5px/600/tertiary），分类页签选中态加 1px `--accent` 内描边。
- **第三阶段外壳上下文栏**：小说正文模块通过 `registerDetailSuppressed` 让壳层整栏隐藏通用上下文栏（正文页自带「本章资料」右栏，
  再叠一层通用上下文栏会把工作帧压到 1536 视口仅约 699px，`E ≤ 820.5px` 只能走抽屉）。宿主为 `null` 后页面自动停止投送详情卡，
  沉浸态的「小说工作空间」信息卡随之消失；只在 `novel + manuscript` 生效，不写回用户 `detailOpen` 偏好。
- **2026-12-20 小说上下文栏默认收起**：小说项目下通用上下文栏由独立偏好 `novelDetailOpen` 控制，默认 `false`；顶栏按钮可展开并持久化，其他类型项目继续沿用原来的 `detailOpen`。展开后在 712px 内容列里出版与交付 / 项目推进的页头仍保持标题与「刷新」同行，620px 以下才纵向堆叠。
- 卷章目录默认 280px（可调 260–320px）；目录折叠不留竖轨，编辑区占满整列，E=W（W 是正文 workbench frame 实测内容宽度），展开入口「目录」位于正文顶栏工具簇首位（本章查找之前）。资料停靠时正文面板 B=E−I−6px，I 默认 300px、可调 260–380px，B 至少 520px（不是文字列）。资料关闭或覆盖时 B=E；覆盖区域位于顶部工具栏与底部状态栏之间；只遮写作区域，不遮卷章目录，资料关闭后焦点回触发器。窗口尺寸变化只改变资料形态，不覆盖明确的开合意图。遮罩与抽屉共用 `hidden` 生命周期和 160ms 离散 `display` 过渡，关闭时同步淡出；退出中的抽屉不可聚焦，遮罩不参与命中测试。
- 正常工作台最小尺寸 960×600 DIP；**窗口宽度硬下限 960**，低于 960 不属于产品支持与验收范围，也不再建立/运行窗口级测试。所有响应式验收从 960 起测；960 以下的历史 420/560 证据只作归档，不作为当前契约或通过条件。
- E≤820.5px 是资料抽屉档（目录展开或折叠都以 W≤820.5px 判定，折叠不再让出 48px）；临时抽屉或宽度夹紧不写回偏好。外层 WorkspaceSplit 的目录上下分区仍以 820px 为准，折叠不卸载编辑器。
- 尺寸测量负责布局形态，手动操作负责开合意图；专注模式真实快照及退出恢复优先，迟到的 ResizeObserver 回调不得把已恢复的意图当作宽窄默认。
- 专注写作默认收起两侧并隐藏全局导航，退出恢复普通模式的侧栏状态；编辑器不重挂，保存与切章守卫不变。顶部是唯一实时保存状态与异常操作入口；底部仅在确认已落盘且有可信时间时显示最近保存时间，保留字数和阅读宽度开关。

### 4.4 推进组（写作事项 / 任务关联）

两页均查询最近的 `ui-page` 容器（沉浸态为 `.wb-project-main`）。**仅沉浸态**下 novel 两页隐藏页头并挂 `wb-project-novel-progress`（Global 非沉浸模式保留页头与 16/20px 旧内边距，不挂此类），主列内边距 12px（视口 ≤1399 时 10px），2026-12-25 实测容器宽度：窗口 1920 → 1734px、1440 → 1254px、1280 → 1098px、960 → 778px（较 2026-12-24 的 16/20px 内边距口径每档 +16px/+20px）；其中 960 窗口在 r6 独立验收中实测主容器 **758px**、links 页内容 **738px**（原型 `.st-workspace` 740px，差 2px 外壳描边），按 960 验收时以 758/738 为准；原型 `@media (max-width: 1319px)` 对应生产 **`@container ui-page (max-width: 1100px)`**（1280 档仍命中窄容器）。`@container` 档位随容器变宽 16px，右栏 1400 / 1560 档对应视口约 1586 / 1746px（原型 1600 / 1760），仅该 16px 边界带可能差一档，1440 / 1920 / 960 验收宽度一致。

- **写作事项（items）**
  - 宽容器（>1100px）：`.ws-items-page` 吃满 `.wb-project-main` 剩余高度（`flex: 1 1 auto; min-height: 0`），两列 `minmax(0,1fr) var(--ws-items-rail-w)`：右栏宽 292px，`1400–1559px` 为 300px，`≥1560px` 为 310px（经 `@container ui-page` 命中）。主栏 `.ws-items-main` 为 16px 圆角白卡（阴影按原型 `--ms-card-shadow` 两层：浅色 `0 1px 2px rgba(15,23,42,.05), 0 14px 36px -16px rgba(15,23,42,.16)`，深色 `0 1px 2px rgba(0,0,0,.35), 0 18px 44px -20px rgba(0,0,0,.65)`），右栏 `.ws-items-rail` 为 `color-mix(surface-secondary 55%, surface)` 灰底、同主卡阴影、内三张侧卡 12px 圆角白卡；主栏页头（`h1` + 窄屏「概览」开关；novel 实测模块头 `.ws-items-main-head` 46px、padding 10 16、下分割线，与原型 `.pi-head` 一致）固定，`.ws-items-main-body` 内部滚动（`padding: 12px 16px 22px; scroll-padding-block: 2px`）；右栏 `.ws-items-rail-body` 内部滚动放三张侧卡。外层 `.wb-project-main` 不产生第二条滚动。novel 下快速新增/看板/侧卡（快速区圆角 12、padding 10 12、mb 10；看板圆角 12 且 `flex: 0 0 auto` 按内容收高，空态不撑满；内层卡片阴影用原型 `--st-card-shadow`：浅色 `0 1px 2px rgba(15,23,42,.06)`，深色 `0 1px 2px rgba(0,0,0,.4)`；空态图标 32px 圆角 10、标题 12.5px/600、无长说明、描边小按钮 28px）与行/胶囊/搜索字号/筛选下拉（12px/18px、padding 0 24 0 8、箭头绝对定位右 8px 居中）均由 `.ws-items-page[data-kind="novel"]` 作用域覆盖，非 novel 保持原值。
  - 窄容器（≤1100px，含 960 窗口）：单列；右栏改为相对 `.ws-items-page` 的右侧抽屉（`position: absolute; top/right/bottom: 0; z-index` 高于主栏），根节点 `data-rail-open="true"` 时显示，叠一层遮罩 `.ws-items-rail-scrim`；页头「概览」按钮仅在窄容器显示（`aria-expanded` / `aria-controls`），点遮罩或按 Esc 关闭并把焦点还给开关；宽容器隐藏开关与遮罩。
  - 断点注释与契约由 `GenericItemsPanel.layout.contract.test.ts` 锁定；jsdom 只验证开合状态与焦点，真实显隐由隔离预览在 1440 / 1920 / 960 核对。
- **任务关联（links）**
  - 宽容器（>1100px）：`.ws-links-page` 为纵向 flex（`flex: 1 1 auto; min-height: 0`），`.ws-links-grid` 吃满剩余高度，双卡列宽 `minmax(0,.9fr) minmax(0,1.1fr)`、间距 12px、`align-items: stretch` 上下对齐等高；卡片 `height: 100%; overflow: hidden`（novel 实测卡 padding 12 12 10、圆角 16、阴影按原型 `--ms-card-shadow` 两层（浅色 `0 1px 2px rgba(15,23,42,.05), 0 14px 36px -16px rgba(15,23,42,.16)`；深色 `0 1px 2px rgba(0,0,0,.35), 0 18px 44px -20px rgba(0,0,0,.65)`），卡头 `h2` 13px/650，分段 30 高 / 段按钮 24 高 / 11.5px，搜索 30 高，表头 padding 5 6 6，行 min-height 40 / padding 7 6 / 徽标高 21，操作按钮 26 高 / 11.5px，空态 32px 图标 / 12.5px 标题 / 描边 28px 小按钮，无结果态标题 `var(--text-primary)`、动作间距 6/6），卡内 `.ws-links-table-wrap` 内部纵向滚动（`padding: 2px; scroll-padding-block: 2px`，`overflow-x: hidden`），`.ws-links-thead` 吸顶（`position: sticky; top: 0; z-index: var(--z-sticky)`，白底 + 下边框，表头滚动时完全不透明）。开发 kind 在双卡上方额外有 `DevModuleHead` 与「项目任务来源」卡（`flex: none`），双卡填充其下剩余高度；novel 不渲染这两者（与原型一致），可关联卡 footer 仅在分页 / 窗口上限需要继续操作时渲染（见 §2.1；加载中/错误不再露出），默认状态下双卡等高吃满工作区、默认无外层滚动；默认无 footer 时的刷新入口为卡头悬停/聚焦显现的 24×24 刷新图标按钮（触屏常显）与窗口重新聚焦/回到前台的自动刷新。
  - 窄容器（≤1100px）：`.ws-links-page` 退回自然高度（`flex: 1 0 auto`），`.ws-links-grid` 变纵向堆叠（间距 12px，间距参考原型 1319 档），卡片 `height: auto; overflow: visible`，表格不内部滚动、整页由 `.wb-project-main` 滚动。**novel 下 `.ws-links-thead` 保持 `position: sticky; top: 0`**，相对 `.wb-project-main` 滚动容器吸顶（表头 sticky 跨断点保留，与原型一致）；非 novel 维持 `position: static`。工具栏仅遵循原型 `flex-wrap: wrap` + 搜索 `flex: 1 1 150px; min-width: 130px` 自然换行——novel 不再在 `@container ui-page (max-width: 760px)` 强制 `flex-basis: 100%`（960 / 700 与分段同行，toolbar 高 30、卡头约 56.19）；非 novel 保留原整行搜索。
  - 容器档位 1100 / 760（来源表）与两卡类名、`data-testid` 锚点由 `ProjectTaskLinksPanel.css` 与 `ProjectTaskLinksPanel.test.tsx` 维护。两条基础窄容器规则（1100 表头静态、760 搜索整行）均以 `:not([data-kind="novel"])` 排除小说，避免覆盖 novel 原型层。`ProjectWorkspacePanel.css` 仍有历史共享规则 `.ws-links-card` / `.ws-links-toolbar .ws-links-search` / `.ws-links-card .ws-links-toolbar`（加载更晚），故 `ProjectTaskLinksPanel.css` 内对应规则统一带 `.ws-links-page` 前缀提权，novel 像素覆盖再带 `.ws-links-page[data-kind="novel"]` 作用域；卡片自身 `margin: 0`（宽窄间距均由 `.ws-links-grid` 的 `gap: var(--space-3)` 负责），避免 legacy 的 `margin-bottom` / `padding` / `border-radius` / 搜索框 `flex` / `min-height` 覆盖。

## 5. 视觉规范

- 使用全局语义 Token（`--color-*` 等），不在小说 CSS 硬编码颜色。
- 正文行宽、行高和段落间距以长时间阅读为目标。
- 保存状态使用文字+图标，不只靠颜色。
- 人物全局状态与章节出现类型采用不同标签样式。
- 列表选中态统一使用全局选中底色 `--color-bg-selected`，正文卷章树与人物 / 世界观 / 线索列表不再绘制页面私有的左侧竖条。
- 长标签/长文本不得撑破布局。
- 支持主题、窗口 resize 和系统缩放。

## 6. 可访问性

输入有 label；图标按钮有 `aria-label`；局部错误用 `role="alert"` 暴露给辅助技术；提示文案用 `data-tip`，不用原生 `title`；焦点不被抽屉遮挡；颜色不是唯一状态编码；键盘可完成选择、编辑、保存、删除确认和引用。

## 7. UI 治理 2026-11-29：全页面空间利用率与状态规范

本节是小说工作空间全页面 UI 体验修复的基线。与 §4 响应式、§5 视觉规范、§6 可访问性重叠时，取更严格的一条；本节不替代验收门禁（[05 §7](ui-governance/05-四模块样板设计规范与统一页面契约.md#7-响应式验收基线)）。

### 7.1 页面骨架统一

每页固定为两段式：**页面标题区 → 内容区**，不按页面另造骨架。

- 标题区统一用 `PageHeader`（`src/components/ui/PageHeader.tsx`）：上下文（Eyebrow / 面包屑语义）→ 标题 → 副标题 → 主操作 / 次操作。页面内只有一个主标题；项目名、模块名与模块导航由外壳 `WorkbenchPageHeader` 承担，页面**不得**重复项目头或模块导航。
- 内容区根容器统一挂 `.ui-page-frame`（`container-name: ui-page`）；页面内容起始位置、内边距、卡片间距、标题层级、按钮高度、图标尺寸一律走全局 Token：
  - 内边距：`--layout-page-pad` / `--space-*`；
  - 卡片与区块间距：`--layout-gap` / `--layout-gap-compact`；
  - 标题层级：`--font-size-page-title` / `--font-size-section-title` / `--font-size-card-title`；
  - 按钮高度：`--btn-height` / `--btn-height-sm`；图标尺寸与描边走 lucide 统一档位（`styles-ui/primitives.css`）。
- **禁止页面私有固定宽度**（如用 `width: 1100px` / `max-width: 980px` 包住整个页面）。宽度由容器查询与自适应网格决定；只有阅读类正文列允许用 `max-width` 限制字符行宽。
- 面板外壳统一用 `WorkspacePanel`，指标/统计卡统一用 `DataCard`；不得为同一语义再写一套 `xxx-panel` / `xxx-stat-card` 包装。

### 7.2 八种布局模式与适用页面

| 模式 | 结构定义 | 适用页面 |
|---|---|---|
| Dashboard | 顶部真实派生指标带 + 主次内容区；指标只展示可核对数据，不做装饰性大屏 | 概览（overview）、项目推进（projectProgress） |
| Master-Detail | 左侧集合列表 + 右侧详情；两侧各自持有加载/错误/空态，互不顶替 | 人物（characters）、世界观（worldview）、伏笔 / 线索（threads） |
| Editor | 卷章结构树 + 正文编辑区 + 可收起辅助栏；正文是最大面积 | 正文（manuscript） |
| Workspace | 多个并列工作分区（画布 / 卡片 / 表单）共享剩余宽度，按容器档位降级 | 场景（scenePlanning）、人物弧光（characterArcs） |
| Analysis | 图谱 / 检查结果为主视觉，筛选与详情为辅助；辅助区不得挤压主图 | 关系图谱（settingsGraph）、连续性（continuity） |
| Form | 分组表单，单列或双列；主操作固定可达，字段不被拉成超长行 | 故事规划（storyPlanning）、设置类页面 |
| Timeline | 时间轴 / 泳道为主轴，事件详情为辅；主轴内部滚动 | 时间线（timeline） |
| Publishing | 卷章目录 + 预览 + 导出/发布状态；未接入能力明确标注 | 出版与交付（publish） |

模块与页面的完整映射见 §2 与 [08-导航沉浸与跨模块协作](08-导航沉浸与跨模块协作.md)。

### 7.3 空间利用率规则

1. **主视觉占满剩余宽度**：可视化、正文编辑、图谱、预览区域必须是视觉主体，使用 `flex: 1 1 auto` + `min-width: 0` 吃掉剩余宽度；不允许主区固定窄列、右侧留大片空白。
2. **辅助区有上限**：列表、表单、辅助栏必须声明 `min-width` / `max-width`（或交给 `WorkspaceSplit` 的 220–360px 轨道），不得随窗口无限拉宽。
3. **禁止为填满空间造内容**：不生成示例数据、装饰图表、空进度条或「即将上线」假模块来填补留白；没有真实数据就展示对应空态。
4. **卡片高度随内容**：网格使用 `align-items: start`（或等价写法），卡片不被同行最高项拉伸；卡片内部不写固定 `height` 撑满。
5. 960–1920 窗口区间内不得出现无业务意义的整块留白（与 05 §10.4 一致）。

### 7.4 响应式口径

- 区分三种宽度，不得混用：**应用窗口宽**（标准最小 960）→ **页面内容宽**（`ui-page` 容器）→ **工作区容器宽**（`workspace-split` 容器）。
- 容器查询宿主：页面级只允许查询 `.ui-page-frame`（`container-name: ui-page`）与 `.workspace-split-frame`（`container-name: workspace-split`）；弹窗经 Portal 脱离页面宿主时，允许在弹窗自身声明局部查询容器（如 `.ui-dialog.novel-sources-dialog` 的 `novel-sources`、`.novel-import-plan-dialog .ui-dialog-body` 的 `novel-import-plan`），查询只作用于其后代、不得自引用，仍不得以视口断点替代容器查询。
- 图标与紧凑操作按钮的命中区域不低于 `--layout-hit-target`（32px）；通过 `width/height/min-height` 或字号、横向内边距不变的方式补齐，不压缩操作热区换取视觉密度。
- 档位沿用现有 CSS，不新造平行断点：
  - `ui-page`：常规档位 **420–1180**（420 / 480 / 519 / 520 / 559 / 560 / 580 / 600 / 620 / 640 / 660 / 700 / 720 / 760 / 800 / 860 / 900 / 940 / 942 / 960 / 980 / 1080 / 1100 / 1180），另有 1320 超宽档沿用既有；含 min-width 变体，实际取值以各面板 CSS 注释为准；
  - `workspace-split`：**559 / 820 / 900**（含 `min-width: 560` 的反向档）。
- 多栏降级顺序固定为：**三栏 → 两栏 → 主区优先 + 辅助抽屉 / 折叠区**。任何档位都不允许正文输入区被横向挤出、被辅助栏压到不可用宽度。
- 960 以下窄窗只作降级策略标注，不作为通过条件（见 [05 §7.3](ui-governance/05-四模块样板设计规范与统一页面契约.md#73-960-以下降级策略标注不作为验收通过条件)）。

### 7.5 滚动与溢出

- 一个页面只保留**一个主滚动容器**（通常是 `.ui-page-frame` 的直接内容区）；标题区、工具栏、状态条固定，不跟随内容滚走。
- 面板 / 列表 / 详情内部需要滚动时各自声明 `overflow: auto` + `min-height: 0`，形成独立滚动区；不允许窗口滚动与面板滚动同时抢滚动条。
- 底部内容不得被工作台状态栏遮挡：页面内容区保留底部内边距（Token），最后一行可完整滚入视口。
- 禁止双滚动条：外层已经是 `overflow: auto` 时，内层不得再对同一内容重复声明滚动；横向滚动只在确有宽表 / 图谱时出现，且不得把正文挤出视口。

## 8. 变更记录

| 日期 | 结论 |
|---|---|
| 2026-11-29 | 新增 §7「UI 治理 2026-11-29：全页面空间利用率与状态规范」：页面骨架统一、八种布局模式、空间利用率、容器查询口径与滚动溢出规则；原「变更记录」顺延为 §8 |
| 2026-11-28 | 按 19 页原型与当前代码更新页面—模块映射表、各面板未接入项口径，响应式改为 `.ui-page-frame` 容器查询与实测内容区宽度 |
| 2026-11-28 | §2.1 补入故事连续性（continuity）面板的真实映射、未接入项与快照口径 |
| 2026-11-28 | 导航收口（P2）：19 页映射表按新归属改写，地点 / 势力 / 物品 / 规则 / 历史事件改为 `worldview` 模块内按 `kind` 分派的只读详情模板；补记列表分页计数、关系图谱 BFS / 可见子图口径、引用顺序（P1-A）与事件双语义；出版薄弱点如实登记为待办，未写成已实现 |
| 2026-12-01 | 概览终验：补记 Hero / DataCard / 继续创作 / 进度 / 卷章 / 最近编辑 / 下一步重点 / 空项目规则；归档只读语义与就近错误态；三档视口与窄容器验收口径 |
| 2026-12-02 | 概览宽屏对齐修正：统计卡与上下两排内容卡共用 0.77fr / 1fr、12px gutter；同排卡片 stretch 等高，消除短卡下方画布空白 |
| 2026-12-03 | 选中态去页面私有竖条：正文卷章树、人物 / 世界观 / 线索 / 故事线索列表与小说卡片列表统一改用全局选中底色 `--color-bg-selected`，不再画左侧 2px 竖条 |
| 2026-12-03 | 概览质量收口：统计 / 结构 / 活动 / 扩展独立结算；章节指标与分卷指标解耦；事项失败时展示真实书稿建议；归档空项目只读说明（创作资料为空即可，不要求事项为空）；三档宽度 × 浅深主题 × 双模式截图验收 |
| 2026-12-20 | UI 走查整改：小说项目默认收起通用上下文栏（独立 `novelDetailOpen` 偏好，可展开并记住）；二级模块「规划总览」与「时间线」页签统一命名；出版 / 推进页头刷新与标题同行；连续性规则说明改用中文枚举；概览 Hero 去掉重复「小说」类型标签；可视化空画布保留单一主空态 |
| 2026-12-20 | UI 规范整改：出版作品信息在 ≤560px 才纵排，960 / 展开上下文栏的 712px 保持封面与字段并列铺满；场景「时间定位 / 预计字数」输入关联 label；设置、人物、大纲、剧情线、弧光、世界观操作组的取消/放弃修改统一置于最右；旧状态色改用 `--color-error / warning / success`；外部资料与导入预览弹窗改用局部容器查询；图标与紧凑操作命中区补至 32px；故事规划页头「打开首章继续写」降为次按钮，单屏仅保留一个主操作 |
| 2026-12-20 | 修复小说项目切换模块页宽跳变：1600px 页帧由写作工作台组扩为小说项目整项目共用（`.wb-project-novel`），`scrollbar-gutter: stable both-edges` 同口径覆盖全部小说模块，页头 / 导航 / 主体外边界在模块切换时保持不变；其他工作空间仍为 1440px；新增 `projectFrameWidth.contract.test.ts` 守卫页宽只随项目类型变化，禁止模块级宽度覆盖 |
| 2026-12-21 | UI 精修：小说项目一级工具栏单行化（10 个模块与「布局」同行，窄内容区仅导航轨横向滚动）；概览「继续创作 / 创作进度」在 1280 内容区（≥900px）并排，首屏露出全书统计行，短卡内容垂直居中；故事规划页头标题与说明同基线、企划 lead 与摘录来源操作合并一行、提示降为辅助文字；统一项目内二级导航下间距并归零 `.novel-planning-root` 额外内边距，故事规划 / 时间线 / 弧光与概览 / 出版共用同一左边界；场景左栏「新建」降为次级按钮，计数与切换提示合并 |
| 2026-12-21 | 空态主操作唯一：大纲、时间线、剧情线空态只保留空态内的主按钮，工具栏 / 顶栏同名「添加节点 / 新建事件 / 新建剧情线」降为次级描边；列表有内容后恢复为主按钮 |
| 2026-12-23 | 统一原型同步（正文页，`output/novel-workspace-prototype.html`）：① 卷章目录章节条目改白底圆角卡片（`--color-bg-surface` + 1px hairline + 8px 圆角 + 34px 高 + 2px 行距，序号 20×20 码底；静息/悬停/聚焦/当前章均保持白底，hover 强描边 + 轻阴影，当前章 `--color-brand` 描边 + 1px 外环；去掉六点拖拽手柄与拖动排序，仅保留菜单「移动/上移/下移」），此为 §5「选中态统一 `--color-bg-selected`」在正文卷章目录卡片的特例；② 章名 `doc-title` 支持行内编辑（点击/Enter 进入，Enter/失焦保存、Esc 取消、IME 守卫、粘贴转单行、空值回退「未命名章节」，归档只读，无独立常驻铅笔按钮，tooltip「点击编辑章节名」）；③ 本章查找入口回到顶栏工具簇（`目录` 之后、`记问题` 之前），查找条独立 dock 固定在顶栏与正文滚动区之间、与阅读列同宽，关闭态 dock `:empty` 不占任何高度；上下命中改为 26×26 箭头图标按钮（保留 `aria-label`/tooltip）；正文用透明叠层 backdrop 实时高亮全部命中并区分当前命中（不破坏 textarea 编辑与提及高亮）；④ 版本与差异弹窗改为当前/上一版本两栏对应段落卡片，新增/改写柔绿 `+`、删除柔红删除线 `−`，带图例与「N 处改动」计数，元信息按当前章节动态生成（数据仍为行级 diff）；⑤ 纸脚本章字数目标进度条改 6px 胶囊轨道 + 圆角品牌渐变填充，无末端节点/滑块，0% 仅空轨道，达标转 `--color-success`；⑥ 右栏「本章资料」条目改白底圆角卡片（hairline + 8px 圆角 + 8px 10px 内边距 + 6px 间距，悬停白底只加深描边 + 轻阴影，深色用深色表面，添加行居中，分组标题留在卡片外）；⑦ 提及高亮三类色相拉开（人物 `--color-brand`、地点 `--color-success`、道具 `--color-warning`），默认「墨晕」样式（下半行 24% 类别色圆角柔光，无方框下划线，不改行高折行），筛选 chip 按压态同类别色；原型评审用三方案切换工具不进业务 UI |
| 2026-12-23 | 统一原型同步（场景页左栏）：章节行同步白底圆角卡片（序号码底 + 场景数胶囊 + 当前章品牌描边/外环，hover 保持白底）；场景行悬停操作只保留单个危险色垃圾桶「删除场景」（移除上移/下移入口，`onMove` API 保留），行高锁 54px、窄浮层不挤压标题与 meta、保留删除确认预览；删除图标统一为同一垃圾桶轮廓 SVG（盖 + 提手 + 圆角桶身 + 两条竖线，`SceneTrashIcon`）；每章场景列表左侧加 1px 竖向导引线（`::before` 绝对定位不占布局、不压选中描边与浮层，空列表隐藏） |
| 2026-12-24 | 统一原型同步（推进组：写作事项 / 任务关联，round37 / round38）：① 写作事项主栏白卡 + 右栏「写作概览」白卡（292/300/310px 三档），`@container ui-page (max-width:1100px)` 单列 + 右栏抽屉（页头「概览」开关、遮罩、Esc 关闭、焦点归还）；快速新增白卡内联标题改裸线性图标（去紫色方底），输入/主按钮 32px、下拉/搜索 30px、8px 圆角；清单表头改「事项 / 状态 / 更新 / 操作」四列并去掉行内重复阶段列，组头仅阶段名 + `完成 x/y` + 72×5px 无节点胶囊进度条；状态 chip 新 aria-label 含当前状态；右栏三卡改为「写作节奏与全书目标 / 阶段与状态概览（五状态计数、去重复总数与已完成别名）/ 待推进事项（受阻→进行中→待办、更晚更新优先、前 6 项、徽标仅 >0 时显示）」，移除卡内「概览 ↗」链接（prop 保留）；空态改无边框平铺空态，归档空态按钮改为禁用并带提示；外壳已渲染全局归档 Notice，页内不加重复横幅；游戏制作事项、删除确认、聚焦 token、props/回调不变。② 任务关联顶层双白卡 `minmax(0,.9fr) minmax(0,1.1fr)`（宽容器吃满工作区高度、卡内滚动 + 2px 安全留白 + 吸顶表头；≤1100px 上下堆叠自然高度），卡头只留卡名，计数移入分段筛选（已关联按搜索后集合计数，失败/无缓存显示「—」），表头统一「时间」列与「截止 / 关联于 / 更新于」语义前缀，操作改文字+图标静默按钮；解除关联新增二次确认并复用共享 `ConfirmDialog`（危险按钮、默认聚焦取消、说明不删除或修改原任务）；刷新按钮移入可关联卡 footer；开发 kind 才渲染 `DevModuleHead` 与「项目任务来源」卡；保留阻断解除/恢复、加载更多、查询/刷新/错误/stale/空态/无结果/归档只读/重复标题无障碍名与在读关联失败恢复；`links-stat-linked`/`links-stat-available` 保留为卡片锚点。③ 新增 §4.4 记录两页容器断点与滚动归属；共享确认框（`.ui-dialog-foot` 右对齐、`[确认, 取消]`、`.btn.danger`、取消 `data-autofocus`）核对符合原型，本任务未新增弹窗样式 |
| 2026-12-24 | 正文编辑效率：底栏新增正文字号分段胶囊（`A− / 默认或当前字号 / A+`），与 Ctrl/⌘+滚轮、Ctrl/⌘+加减、Ctrl/⌘+0 共用同一档位（14–26px，1px 一档，持久化到本地偏好；滚轮锚定正文指针位置）；编辑区支持 Ctrl/⌘+S 立即保存、Alt+↑/↓ 切换上下章（上下章 tooltip 同步提示）；选中正文时底栏显示「已选 N 字」；阅读宽度记忆到本地偏好；章名行内编辑去掉表单边框与焦点外环，输入框宽度随标题内容收缩，仅保留极淡品牌底 |
| 2026-12-25 | 推进组两页像素级对齐（仅 novel kind；对照 `output/novel-workspace-prototype.html` round37/round38 与 `output/novel-unified-prototype/items-links-compare/01..10`）：① 外壳：novel items / links 隐藏 `ProjectWorkspaceHeader`（含蓝色归档 Notice），根容器加 `wb-project-novel-progress`，`.wb-project-main` 内边距 12px（≤1399 视口 10px），页卡作为主列唯一子元素吃满高度；§4.4 容器实测宽度按新内边距更新（1920→1734 / 1440→1254 / 1280→1098 / 960→778）。② 共享前置：`ConfirmDialog` 新增 `variant?: "default" \| "novel"`，`novel` 走 `.ui-confirm-novel`（480 宽、圆角 12、elev-3、无三角标题 16/600、无头体分割线、头 16 18 10 / 体 2 18 14（13px/1.7）/ 底栏 12 18 16 + 1px 62% hair 上边线、按钮 28 高左右 9 字号 12.5、危险按钮白底红字红 40% 边 hover 实心 `--color-error` 白字、遮罩 padding 24 + scrim 浅 rgba(15,23,42,.36) / 深 rgba(2,6,23,.52)）；默认外观、焦点与回调不变。新增 `NovelProgressParity.tsx` + `novelProgressParity.css`：`NOVEL_CONFIRM_VARIANT` 与 `NovelProgressArchiveBanner`（原型 `.st-banner` 黄底黄边警告条，items / links 各有文案）。③ items：`GenericItemsQuickAdd` 增必传 `kind`，novel 占位固定「事项标题」「阶段（可选）」；`GenericItemsPanel` 根加 `data-kind`，novel+归档在页内渲染黄条（替换原页头），novel 空态去长说明改描边 28px 小按钮、无结果改 `EmptyState size="sm"`，删除确认传 `variant="novel"`；`ProjectWorkspacePanel.css` 事项段末尾追加 `.ws-items-page[data-kind="novel"]` 像素层（主卡/看板/quick/侧卡圆角与阴影、rail 混色底、看板 `flex:0 0 auto` 按内容收高、状态胶囊 11px/600、分组计数 11px/400/lh 1.4（根因：基础规则引用不存在的 `--font-size-11` token 导致继承 14px；分组头回收至 34px、board 高度回收 13px）、搜索外层 30px（覆盖 `.ui-search` 的 `min-height: var(--control-height)=32px`）/ 内层输入 12px / 搜索图标 14px、快速新增输入左右内边距 9px、空态 32px 图标 / 12.5px / 160 最小高、按钮 28px）。④ links：`ProjectTaskLinksPanel` 根加 `ws-links-novel` 与 `data-kind`，novel+归档把黄条作为 `.ws-links-page` 首子节点，novel 不渲染 `DevModuleHead` 与来源卡，**默认不渲染底部 footer**（仅 `canLoadMore`/`keepingLoadMore`/`atWindowLimit`/`picker.error`/`picker.loading`/`status` 为 error 或 loading 时露出；范围提示仅非 novel 或 `atWindowLimit`），novel 空态/无结果改原型紧凑态，解除确认传 `NOVEL_CONFIRM_VARIANT`；`ProjectTaskLinksPanel.css` 末尾追加 `.ws-links-page[data-kind="novel"]` 像素层（卡 padding 12 12 10 / r16 / 阴影、双列 0.9:1.1 gap 12、h2 13/650、分段 30/段 24/11.5、搜索外层 30、表头 sticky 5 6 6、行 40 最小高 / 7 6、徽标 21、操作 26/11.5、空态 32 图标等，窄容器 1100 堆叠 + 760 搜索占满）。⑤ 测试：`GenericItemsPanel.test.tsx` 新增 5 条 novel 回归、`ProjectTaskLinksPanel.test.tsx` 新增 6 组 novel 回归，既有断言与非 novel 行为不变；`Dialog.focus.test.tsx` / `ConfirmDialog.order.test.tsx` 保持通过。⑥ 仅 novel 两页生效，其他 kind/模块无样式与行为变更；`visualItemNotice`（深链聚焦失败提示）为真实错误反馈保留；归档态 links 搜索禁用、items 搜索可用与原型一致。验证证据见 `output/.tmp/items-links-parity/report.json`（实现方自测：items 41/41、links 54/54、nav 93/93、Dialog 焦点/确认框 8/8、tsc exit 0、styles-guard 4 CSS exit 0；独立验收代理隔离预览构建 exit 0，同 Chromium 原型对照 21 场景无失败，曾发现并修复的偏差：状态胶囊字号 14→11、分组计数 14→11（连带分组头 37→34、board 588→575）、搜索外层 32→30、快速新增输入 padding 10→9、搜索图标 13→14，均已复验闭环） |
| 2026-12-25（修复） | 验收缺陷修复（仅 novel items/links 及共享前置；不提交）：① 视觉 A1 links 搜索：删除 novel `@container ≤760` 强制整行规则（基础 760 规则同样 `:not([data-kind="novel"])` 排除），960/700 与分段同行、按原型自然换行；A2 items 筛选下拉：`.ws-items-filters .ui-select-trigger` novel 作用域改 `font-size: 12px / line-height: 18px / padding: 0 24px 0 8px`、外框仍 94×30/r8，箭头绝对定位右 8px 垂直居中；A3 links 无结果态：`.ws-state--block[data-state="no-results"]` 标题 `var(--text-primary)`、动作区 `margin-top/gap: 6px`（仅 novel links，不碰 items 与错误语义色）；A4 卡片阴影：novel items 主卡/右栏与 links 卡浅色改原型两层 `0 1px 2px rgba(15,23,42,.05), 0 14px 36px -16px rgba(15,23,42,.16)`、深色 `0 1px 2px rgba(0,0,0,.35), 0 18px 44px -20px rgba(0,0,0,.65)`（`[data-theme="dark"]` 覆盖），深色 items 快速区/看板/侧卡 `0 1px 2px rgba(0,0,0,.4)`；A5 links 窄容器表头不再 `position: static`，保持 sticky 相对 `.wb-project-main` 吸顶（基础 1100 静态规则 `:not([data-kind="novel"])` 限定）。② 行为 B：F-LINK-REFRESH —— 默认无 footer 时卡头 `.ws-links-title-row` 加 24×24 刷新图标按钮（`aria-label="刷新任务关联"`、绝对定位 `opacity:0; pointer-events:none` 不占默认几何，卡头 hover/focus-within 显现、`:focus-visible` 焦点环、`@media (hover:none)` 常显、`refreshing` 禁用），并在 window focus / visibilitychange 可见时自动 `refreshAll`（5s 节流 `NOVEL_LINKS_AUTO_REFRESH_THROTTLE_MS` + 在途保护 + 保留搜索筛选，仅 novel）；F-LINK-ARCH-SEG —— 归档态两卡分段按钮 `disabled={archived}`（原型 `output/novel-workspace-prototype.html` 的 `lkSegHtml(kind,status,counts,archived)` 与两处调用同步加 `disabled`；搜索保持禁用）。③ M：footer 露出条件收敛为 `canLoadMore / keepingLoadMore / atWindowLimit`（M-2 去掉 loading、M-5 去掉 error 并由卡内内联重试承担、`picker.error` 时不再渲染 footer「重新查询」避免重复）；M-1 快速新增标题/阶段输入 Enter IME 守卫（`nativeEvent.isComposing || keyCode === 229`）；M-3 `novelProgressFlatPage` 加 `immersiveMode` 条件，Global 非沉浸保留页头与旧布局；M-4 `.ui-confirm-novel` 底栏统一白底规则改 `button:not(.primary)`（含 hover）；`button.primary` 初版仅借小尺寸，r6 独立验收 B 在真实构建页实测发现未分层 `button` reset 会盖掉 `@layer components` 的 `.btn.primary` 背景/文字/边框（透明底、继承色），故补正为显式给出主按钮「悬浮胶囊」表面（`--surface-raised` / `--accent` / semibold / pill / 描边环 / hover 上抬 / active 回弹），danger 规则与弹窗视觉不变；M-6 归档 + 200 条上限文案不再引导搜索；M-7 归档黄条类名收敛为 `.wb-novel-progress-banner(-links)`，`ProjectTaskLinksPanel` 来源计数/行/来源查找对 `linkOrigins` 缺失与旧 `linkOrigin` 兜底。④ 新增/更新单测：`GenericItemsPanel.test.tsx`（IME）、`GenericItemsPanel.layout.contract.test.ts`（下拉/阴影契约）、`ProjectTaskLinksPanel.test.tsx`（刷新入口/自动刷新/错误去重/归档分段/上限文案/CSS 契约/来源旧字段）、`NovelProgressParity.test.tsx`（黄条类名 + ConfirmDialog primary 契约）、`ProjectWorkspacePanel.nav.test.tsx`（沉浸隐藏 vs Global 保留页头） |
