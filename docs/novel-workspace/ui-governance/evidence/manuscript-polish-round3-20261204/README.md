# 小说正文第三阶段视觉精修验收（2026-12-04）

第二阶段（`../manuscript-polish-20261204/`）交付后复盘截图，问题是「正文区仍是一块带圆角边框的灰块浮在白色工作台里」，
三栏形成 白｜灰｜白 三段割裂；顶栏、底栏、目录头部与资料面板的信息层级偏弱。本轮只调视觉，不动布局算法与状态机。

## 改动

- [排版层](../../../../../src/workbench/manuscriptEditor.css)
  - `.manuscript-editor` 取消 `border` 与 `border-radius`，纸张灰连续铺满整个中间栏，分界只由两条 `ui-resizer` 1px 细线承担。
  - 焦点反馈从「面板边框换色」改为中间栏起始侧内缘的 `box-shadow: inset 2px 0 0 0 var(--color-border-focus)`，不包围纸面。
  - 顶栏：面包屑路径降为 `--text-tertiary`，章名提到 `--font-size-card-title` / 650 / `--text-primary`，保存胶囊加 500 字重。
  - 底栏：基准色提到 `--text-secondary`；「最近保存」与信息图标降 `--text-tertiary`；「全书 N 字」降 `--text-tertiary`，
    「本章 N 字」仍是唯一 primary + semibold。
- [目录与资料样式](../../../../../src/workbench/creative/novel/manuscript.css)
  - 新建卷输入框降到 28px / `--font-size-micro`。
  - 当前章选中态改 `--accent-soft` 实底（不再 72% 稀释），标题 650、序号 `--accent` 600。
  - 资料头部统计「人物 N」提到 `--text-secondary` / 500，其余分项保持 tertiary。
  - 分类页签：未选中提到 `--text-secondary`、悬停 `--text-primary`；选中态加 1px `--accent` 内描边。
  - 「其他设定」降为 `--font-size-11-5` / 600 / `--text-tertiary`，与人物 / 地点的 12.5px / 650 / primary 明确分级。
- [面板](../../../../../src/workbench/NovelManuscriptPanel.tsx)：新建卷按钮 `ws-btn-primary` → `ws-btn`（次级），不再与新建章节争权重。
- [布局契约测试](../../../../../src/workbench/creative/novel/manuscriptLayout.contract.test.ts)：改为断言面板 `border: 0` /
  `border-radius: 0`，焦点断言改为 inset 2px 强调线。
- [统一页面契约](../../05-四模块样板设计规范与统一页面契约.md) 与 [UIUX 规范](../../../09-UIUX与响应式规范.md)：先更新规范再改代码；
  修订了与「去边框」冲突的旧条款，新增 §3.1.3 第三阶段决策与未纳入项。

未修改正文 IPC、SQLite、自动保存状态机、切章保护、冲突处理、正文加载、专注模式快照算法、资料栏有效宽度算法、目录折叠算法。

## 验证

- [七档 × 普通/专注 × 明暗：28 组](native-1796396284808/results.json) 全部 PASS（1536×900、1450×1024、1280×800、1024×768、
  820×720、760×720、560×720）。新增断言：面板 `borderTopWidth === 0px` 且 `borderTopLeftRadius === 0px`。
  同批完成宽屏档共列、键盘焦点、真实自动保存落库与空章节交互。
- [资料面板与目录层级：5 组](native-1796396525551/results.json) 全部 PASS（外壳改动前，抽屉形态）：
  - 纸面占满中间栏（editor 右缘贴齐 workbench 右缘，误差 < 1.5px）；
  - 新建卷按钮不再是 `ws-btn-primary`；
  - 当前章无可见边框且标题字重 650；
  - 「其他设定」字号小于人物 / 地点分组标题；
  - 分类页签选中态有内描边。
- [同一脚本在外壳改动后重跑：5 组](native-1796399169281/results.json) 全部 PASS（停靠形态），并修正两处断言：
  - 第 1 组原断言「editor 右缘贴齐 workbench 右缘」是抽屉假设，资料栏转停靠后必然不成立
    （[native-1796399003585](native-1796399003585/results.json) 因此 FAIL）。改为验证停靠算术
    `editor.right + 6 + inspector.w = workbench.right`、资料栏不覆盖正文、宽度落在 260–380px 区间。
    实测 700.8 + 6 + 300 = 1006.8，与工作帧宽度完全吻合。
  - 第 4 组原用 `if(g.inspector)` 包裹断言，专注模式资料栏收起时**断言空过却仍记 PASS**（上一轮
    [native-1796396525551](native-1796396525551/results.json) 已如此）。改为明确断言专注形态：
    资料栏收起、正文右缘贴齐工作帧右缘、目录折叠轨占 48px。步骤名由 `inspector-docked-focus-1536`
    改为 `focus-editor-fullwidth-1536`，截图改名 `04-专注模式-正文占满-1536`。
- 截图：[普通模式资料栏停靠](native-1796399169281/01-普通模式-资料栏打开-1536.png)、
  [目录头部与选中态](native-1796399169281/02-目录-头部与选中态.png)、
  [本章资料层级（停靠 300px）](native-1796399169281/03-本章资料-层级.png)、
  [专注模式正文占满](native-1796399169281/04-专注模式-正文占满-1536.png)、
  [键盘焦点](native-1796396284808/keyboard-focus.png)、
  [暗色资料栏](native-1796399169281/05-暗色-资料栏.png)。
- Vitest 定向 3 文件 52/52 通过；`tsc --noEmit` 退出 0；`styles-guard` 两文件「未新增字面值」退出 0；
  `docs:check` 退出 0，19 个 error 全部为既有 component-library 断链与 `migrations.rs` 解析问题，本轮两份文档无新增错误。

## 外壳上下文栏（用户授权后追加实施）

问题：正文页自带「本章资料」右栏，再叠一层外壳通用上下文栏，把工作帧压到 1536 视口仅约 699px，
`E ≤ 820.5px` 导致资料栏只能走覆盖式抽屉；专注模式右侧还挂着沉浸态投送的「小说工作空间」信息卡。

- [外壳](../../../../../src/workbench/WorkbenchShell.tsx)：新增 `detailSuppressed` state 与 `registerDetailSuppressed` 通道，
  `contextVisible` 增加 `&& !detailSuppressed`（与既有 `route !== "component-library"` 同构）。宿主卸载后 `detailHost` 回到 `null`，
  页面自动停止投送。**不写回 `detailOpen` 偏好**，切到其它模块原样恢复。
- [项目工作空间面板](../../../../../src/workbench/ProjectWorkspacePanel.tsx)：新增 `registerDetailSuppressed` prop，
  只在 `profile.kind === "novel" && activeModule === "manuscript"` 登记 `true`；切换模块直接覆盖，卸载时复位。
  沉浸态投送逻辑未改 —— 宿主为 `null` 时 `WorkbenchPageDetail` 本来就返回 `null`。
- 实测（[native-1796397599072](native-1796397599072/results.json)）：1536 / 1450 普通模式资料栏 drawer → docked；
  专注模式正文区 952.8 → 1260.8px（1536）、867.2 → 1175.2px（1450）、696.8 → 1004.8px（1280，且 drawer → docked）。
  七档 × 普通/专注 × 明暗 28 组仍全部 PASS。
- 回归：WorkbenchShell 54 + ProjectWorkspacePanel.nav 87 = 141/141 通过；`tsc --noEmit` 退出 0。

## 遗留问题（未在本轮处理）

1. ~~**外壳右侧「上下文」详情栏占位**~~ —— 已在上方「外壳上下文栏」章节处理（用户授权后追加实施）。
2. **抽屉形态的白底面板**浮在灰纸上方，与「不出现白卡包灰纸」的原则有张力；这是既有抽屉形态的固有表现。
   外壳上下文栏隐藏后 1536 / 1450 / 1280 三档已转为停靠，此张力在主流档位不再出现，仅窄档仍走抽屉。
3. **专注模式进入时资料栏被收起**（实测 `inspector === null`，改动前后两轮一致）。这与「进入专注时拍真实快照、
   退出时优先恢复」的约定是否冲突未核实 —— 若用户进入专注前资料栏是打开的，预期应保持打开。
   本轮只修正了验收断言使其如实反映现状，**未改产品行为**，需确认预期后再定。
4. 使用程序化 WebView2 证据，不等同于 Win32 桌面合成、物理鼠标拖拽或多系统 DPI 验收。
