// 功能目录 · 任务与交互增强（数据分区）
//
// 从 featureCatalog.ts 按分区拆出：本文件只存该分区的条目，顺序即规划页的
// 展示顺序。主文件按固定顺序把七个分区的数组拼成 FEATURE_CATALOG，
// 因此「调整分区顺序」等于调整页面顺序，不能随意改动 import 顺序。
import type { FeatureEntry } from "./featureCatalogMeta";

export const FEATURES_TASK: FeatureEntry[] = [
  {
    id: "tasks.stats-trends",
    category: "workflow",
    title: "任务统计与效率分析",
    description: "完成率趋势、分类效率分析与日 / 周 / 月统计图表。",
    detail:
      "已交付（v0.10）：task_analytics 只读统计命令 + v24 task_completion_events（纳入 BACKUP_TABLES）；" +
      "任务页「任务统计」子视图支持日 / 周 / 月切换，展示完成率、逾期率、完成与逾期趋势、分类效率；" +
      "空数据给出明确空态。2026-11-04 增加 history_complete：调度器自动推进、停机补偿跳期或主动改期" +
      "导致无法还原的重复期次会明确标注「不完整统计」，不伪造分母；提前完成未来期次、当前 due 在窗口外" +
      "不会被误判。真机走查（2026-11-04）覆盖日 → 周 → 月切换、空数据边界、重复任务推进与提前完成。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "task_analytics：日 / 周 / 月范围，待办、今日到期、逾期、完成计数与完成率 / 逾期率",
      "完成与逾期趋势、分类效率分析",
      "v24 task_completion_events 记录完成事实（纳入备份，旧备份缺表时按空表处理）",
      "history_complete：无法还原的重复期次显式标记不完整，分清实际统计与不完整统计",
      "任务页「任务统计」子视图：4 张概览卡 + 轻量图表，空数据显示空态",
    ],
    missingFeatures: [],
    dependencies: ["tasks 表时间字段查询", "轻量图表方案（避免引入重型依赖）"],
    acceptanceCriteria: ["统计口径与概览卡一致", "时间范围可切换"],
    verification: "verified",
    entryPoints: ["任务页右上「任务统计」（TaskAnalyticsPanel）"],
  },
  {
    id: "ux.custom-hotkeys",
    category: "workflow",
    title: "自定义全局快捷键",
    description: "设置界面录制全局与应用内快捷键，含冲突检测。",
    detail:
      "已交付（v0.10）：hotkeys_snapshot / hotkeys_change / hotkeys_reset 三个命令 + 设置页录制控件；" +
      "应用内与全局热键分组管理，录制时即时校验冲突与系统占用，无修饰键组合被拒绝；" +
      "配置持久化到 hotkeys.json，改键立即生效、重启保持。配置随完整/快速备份迁移（bundle header 可选 config），" +
      "恢复时逐项重新校验并注册；组合被占用/重复时降级或禁用并保留原配置，不伪装恢复成功。" +
      "真机走查（2026-11-04）覆盖录制 Ctrl+Shift+J 生效、无修饰键被拒、系统级改键 Ctrl+Alt+F12、" +
      "组合冲突提示与重置；完整备份→恢复后快捷键立即回来且重启保持。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "设置页「快捷键」录制控件：逐动作编辑 / 重置 / Esc 取消，应用内与全局分组",
      "冲突检测与系统占用提示；无修饰键组合拒绝保存",
      "后端热键即时重新注册，配置持久化 hotkeys.json，重启保持",
      "配置随完整/快速备份迁移；恢复时重新注册，冲突降级/禁用并给出警告",
      "快捷键总开关 set_hotkeys_enabled 保留",
    ],
    missingFeatures: [],
    dependencies: ["tauri_plugin_global_shortcut 重新注册能力已具备"],
    acceptanceCriteria: ["录制冲突时明确提示", "改键后立即生效且重启保持"],
    verification: "verified",
    entryPoints: ["设置 → 窗口与快捷键 → 快捷键"],
  },
  {
    id: "ux.image-fullscreen",
    category: "workflow",
    title: "图片放大及全屏预览",
    description: "剪贴板图片灯箱：缩放、平移、双击切换与另存为。",
    detail: "剪贴板图片的放大查看已实现为图片灯箱：滚轮缩放、拖拽平移、双击切换缩放、复制原图、另存为，并接入统一弹层栈（Escape 逐层关闭）。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "滚轮缩放 / 拖拽平移 / 双击切换",
      "复制原图 / 另存为",
      "弹层栈隔离，Escape 只关当前层",
    ],
    missingFeatures: [],
    dependencies: ["统一弹层栈 overlayStack"],
    acceptanceCriteria: ["大图不卡顿、不溢出", "Escape 正确关闭"],
    verification: "verified",
    entryPoints: ["剪贴板图片详情 → 放大查看"],
  },
  {
    id: "ux.clipboard-viewers",
    category: "workflow",
    title: "剪贴板多类型专用查看器",
    description: "文本 / HTML / 图片 / 文件 / 链接各有专属详情视图。",
    detail: "按内容类型提供专用查看器：HTML 白名单只读阅读器（防 XSS、不渲染可点击链接）、图片灯箱、文件路径预览与打开、URL 详情、文本完整正文；详情内支持收藏、置顶、任务关联与 Agent 导出。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "HTML 白名单只读预览（防 XSS）",
      "图片灯箱 + 缩略图缓存",
      "文件列表预览、路径存在性检查、打开 / 定位",
      "详情内收藏 / 置顶 / 任务关联 / Agent 导出",
    ],
    missingFeatures: [],
    dependencies: ["剪贴板多类型条目模型"],
    acceptanceCriteria: ["HTML 预览不执行脚本", "文件路径不泄露到日志"],
    verification: "verified",
    entryPoints: ["剪贴板条目详情"],
  },
  {
    id: "ux.help-center",
    category: "workflow",
    title: "帮助与教程中心",
    description: "可随功能演进校验失效的内置教程：搜索、分类、功能关联与状态提示。",
    detail:
      "已交付（v0.11，2026-11-08 第二轮收口）：src/help 教程注册中心（结构化 TS 正文，heading/paragraph/steps/tip/note/callout，零新依赖）" +
      "+ 8 分类 28 篇教程（24 verified / 1 needs_review / 3 draft），全部 zh 正文、en-US 全覆盖" +
      "（缺失时明确显示「暂无英文版」徽标并回退中文的回退 UI 由测试 fixture 保留验证），不伪称国际化完成；完整模式第 13 个 rail 入口（help，不占 Ctrl+数字）；" +
      "搜索（标题/关键词/正文）、分类浏览、最近浏览（上限 8）、文章头显示适用版本/最近更新/翻译状态；" +
      "相关功能跳转对 planned / blocked / hidden / 停用分别给出状态提示而非死链接；复制操作步骤；" +
      "npm run help:check 契约校验（19 用例 = registry-contract 13 + health 6，覆盖 featureId / routeId / 正文完整性 / " +
      "en 结构平行 / 核心功能覆盖 / 内容版本 / 操作契约版本），引用失效即报错；0 blocker。" +
      "ContextHelpButton（? 弹出轻量说明）已接入 8 个业务页面共 9 处；帮助中心与设置页均可重新打开首次引导。" +
      "剩余 warning 仅「在途源文件变化触发的人工复核提示」（mcp-authorization 届时转 verified）；" +
      "2026-11-16 复核：教程实际为 28 篇，其中 3 篇 draft（句式命令、开发工作台、能力导览）待人工界面核对。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "8 分类 28 篇教程（24 verified / 1 needs_review / 3 draft）+ 搜索 / 分类 / 最近浏览（上限 8）",
      "en-US 正文全覆盖；状态徽标：功能未实现 / 受阻 / 导航隐藏 / 停用 / 翻译缺失分别如实提示",
      "help:check 契约校验阻断引用失效（featureId / routeId / 翻译 / 版本 / 操作契约），当前 0 blocker",
      "第 13 个 rail 入口 + 从教程跳转实际功能 + 返回来源页面",
      "ContextHelpButton 已接入 Agent / 剪贴板 / 规划中心 / 设置（MCP 与备份）/ 暂存架 / 任务 / 场景 / 工作流编辑器 9 处",
      "帮助中心与设置页均提供「重新打开引导」入口；新增通知聚合 / 帮助中心 / 引导 / 微件 / 命令面板教程",
    ],
    missingFeatures: [
      "教程正文语义漂移无自动检测：契约层只校验引用/版本，不校验语义（2026-11-08 已人工复核 7 篇并按代码更正，如暂存架「剪贴板添加默认复制」过时表述）",
      "2 篇 draft 待人工界面核对：句式命令（help.quickstart.command-phrases）、开发工作台（help.tasks.dev-workbench）",
      "mcp-authorization 待相关契约源稳定后转 verified（当前保持 needs_review）",
      "真实 WebView2 / 真机双主题与窄窗走查（现有证据为 A 自动化 + B 隔离预览）",
    ],
    dependencies: ["featureCatalog.ts（功能元数据事实源）", "navigationRegistry.ts（入口寻址）", "overlayStack 弹层栈"],
    acceptanceCriteria: [
      "引用不存在的功能或路由时校验报错",
      "功能隐藏 / 停用 / 未实现时教程入口不误导",
      "帮助中心不引入常驻后台且不要求主窗变大",
    ],
    verification: "unverified",
    entryPoints: ["完整模式左栏「帮助」（Ctrl 无绑定）", "npm run help:check（教程契约校验）"],
  },
  {
    id: "ux.onboarding",
    category: "workflow",
    title: "首次使用引导",
    description: "首次启动三步入门：认识界面、完成第一个任务、按需启用功能。",
    detail:
      "已交付（v0.11）：useOnboardingStore（localStorage taskdock.onboarding.v1）+ OnboardingOverlay 页内卡片" +
      "（非全屏 Modal），仅完整模式且未完成时显示；三步（认识 task_dock → 完成第一个任务 → 选择需要的功能）均可跳过 / 返回，" +
      "Escape 经 overlayStack，键盘可操作；不创建任何业务数据（步骤按钮只做页面跳转）；升级版本只置「有新内容」红点" +
      "由帮助中心呈现，不自动重播；可从帮助中心与设置页（「重新打开引导」）重新打开。测试覆盖步骤流转 / 跳过 / 持久化 / 不重播。" +
      "剩余事项：真机双主题 / 窄窗 / DPI 走查未执行。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "三步引导：可跳过、可返回、可从帮助中心与设置页重新打开",
      "状态持久化，升级版本不重复强制展示",
      "页内卡片形态 + overlayStack + 键盘操作 + 双主题 Token",
    ],
    missingFeatures: [],
    dependencies: ["useUiStore tab 调度", "overlayStack", "帮助中心与设置页（重新打开入口）"],
    acceptanceCriteria: ["首次启动出现且仅出现一次", "跳过后不再自动弹出", "不创建不可辨别的永久测试数据"],
    verification: "unverified",
    entryPoints: ["首次启动完整模式自动呈现", "帮助中心 → 重新打开引导", "设置 → 帮助与引导 → 重新打开引导"],
  },
  {
    id: "ux.command-palette",
    category: "workflow",
    title: "全局命令面板",
    description: "全局搜索弹窗内建命令层：键盘直达页面、新建与运行，命令与数据结果分组区分。",
    detail:
      "已交付（v0.11 第三轮）：不新建第二个弹窗、不建第二套索引——命令能力层挂在全局搜索弹窗" +
      "（Ctrl+Shift+F）内，命令组仅在「全部」分类展示；静态命令派生自导航注册表与设置分组元数据" +
      "（不复制第二份入口清单），动态实体（场景/工作流）弹窗打开时从既有 store 水合（加载失败静默降级为静态命令）；" +
      "动作白名单只含打开/跳转/新建草稿/运行工作流/进入场景，删除、覆盖、批量、停用类永不进面板" +
      "（EXECUTABLE_ACTION_KINDS 白名单 + 契约测试双重拦截）；运行工作流直接执行并复用工作流页单槽反馈，" +
      "创建提醒为草稿类导航（不静默写默认时间）；纯前端连续子串匹配（与数据搜索同口径），上限 12 条。" +
      "测试 59 用例（契约 19 + store 10 + 弹窗 8 等）；i18n 双语。剩余事项：独立快捷键未注册（共用 Ctrl+Shift+F）、" +
      "跳转子页并高亮的外部定位意图未做、真机双主题/窄窗走查未执行。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "全局搜索弹窗命令组：打开页面 / 新建任务 / 创建提醒 / 打开设置分组 / 进入场景 / 运行工作流",
      "静态命令派生自 NAV_ENTRIES 与 SETTINGS_SECTION_META；动态场景/工作流列表水合",
      "动作白名单 + 契约测试拦截危险操作；命令与数据结果分组区分",
    ],
    missingFeatures: [],
    dependencies: ["navigationRegistry（NAV_ENTRIES 唯一入口清单）", "settingsCategories", "useGlobalSearchStore", "overlayStack"],
    acceptanceCriteria: ["命令与数据搜索结果明确区分", "危险操作不能通过模糊命令执行", "空查询有默认命令列表且键盘可完成全部操作"],
    verification: "unverified",
    entryPoints: ["全局搜索弹窗（Ctrl+Shift+F）→ 命令组"],
  },
  {
    id: "ux.command-phrases",
    category: "workflow",
    title: "句式命令",
    description: "全局搜索内的确定性短语层：任务域只读查询与单步修改，帧表外零损失回退搜索。",
    detail:
      "已交付（2026-11-11）：不接模型、不做多轮——Rust 封闭帧表解析（完成 / 改期 / 优先级 / " +
      "本周完成 / 逾期 / 今日到期 / Agent 失败），时间复用 nlp.rs 既有确定性解析；候选与查询在数据库侧完成，" +
      "写意图最多 5 个未完成任务候选，第一次 Enter 只展示差异预览、第二次才落库，Esc 取消确认；" +
      "执行前复核状态（完成前若任务已完成则不反开），改期/优先级先读全量任务再只写目标字段，" +
      "不清空描述、提醒与重复规则。整句精确命中任务标题时回退普通搜索；帧表外说法同样回退，" +
      "由空输入示例与近似命中提示承担可发现性。独立于 commandRegistry 的第二通道（注册表白名单禁止写入，契约不变）。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "单步写句式：完成 / 改期 / 优先级（两段式确认 + 差异预览）",
      "只读查询：本周完成汇总、逾期任务、今日到期、失败的 Agent",
      "候选匹配在数据库侧完成（排除已完成，最多 5 条）；整句标题冲突与帧表外输入回退普通搜索",
      "执行安全：完成前状态复核；改期/优先级先取全量任务再局部更新",
    ],
    missingFeatures: [],
    dependencies: ["command_phrases.rs（帧表解析）", "nlp.rs（时间解析）", "任务命令与 task_analytics", "useGlobalSearchStore", "overlayStack"],
    acceptanceCriteria: [
      "帧表内句式给出候选或查询结果，帧表外与无法解析的时间回退普通搜索且不报错",
      "写意图必须二次确认，确认时展示将发生的差异",
      "执行只改目标字段，不清空描述、提醒与重复规则",
    ],
    verification: "unverified",
    entryPoints: ["全局搜索弹窗（Ctrl+Shift+F）→ 输入句式"],
  },
  {
    id: "ux.history-center",
    category: "workflow",
    title: "事件历史与通知中心",
    description:
      "通知与 Agent 事件统一时间轴：按日分组、重复聚合、筛选、分页与已读管理。",
    detail:
      "历史页（导航「历史」，Ctrl+8）已落地：通知与 Agent 事件合并为统一时间轴，按本地日期分组；" +
      "连续重复事件（失联 / 重连等）聚合；来源 / 类型 / 时间（今天 / 3 天 / 7 天 / 全部）筛选；" +
      "通知与事件各自 keyset 分页，has_more 与 filtered_total 使用同一筛选口径；" +
      "未读数来自全库统计，不受首页 100 条限制；点击展开详情、通知标已读 / 全部已读、清空二次确认；" +
      "订阅 notification / agent-changed 实时刷新，后台刷新只合并时间上连续的页，出现空隙时保留旧页并提示，" +
      "不把有缺口的列表伪装成完整时间轴。" +
      "边界：按 run 的可视化时间轴仍是 agent.execution-timeline 的缺口，不在本条目重复登记。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "通知 + Agent 事件统一时间轴，按本地日期分组",
      "连续重复事件聚合（失联 / 重连等），来源 / 类型 / 时间筛选",
      "通知与事件各自 keyset 分页；has_more / filtered_total 同口径",
      "未读数来自全库统计，不受首页条数限制",
      "详情展开、通知标已读 / 全部已读、清空二次确认",
      "实时订阅刷新；只在连续页合并，出现空隙保留旧页并提示",
    ],
    missingFeatures: [],
    dependencies: [
      "notification_history / agent_events 数据模型",
      "keyset 分页与未读统计命令",
      "notification / agent-changed 事件订阅",
    ],
    acceptanceCriteria: [
      "按日分组与重复聚合顺序正确，不丢事件",
      "筛选后分页 has_more 与总数口径一致",
      "实时刷新不把有缺口的列表当成完整时间轴",
      "清空需二次确认且不影响业务数据",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「历史」（Ctrl+8）",
      "通知窗口「查看历史」",
    ],
  },

];
