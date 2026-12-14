// 功能目录 · 工作流与效率（数据分区）
//
// category="workflow" 的条目：从「工作台与专业创作」分区尾部按分类拆出，
// 在 FEATURE_CATALOG 中紧接 FEATURES_WORKBENCH，保持规划页原有展示顺序。
import type { FeatureEntry } from "./featureCatalogMeta";

export const FEATURES_WORKFLOW: FeatureEntry[] = [
  {
    id: "ux.theme-system",
    category: "workflow",
    title: "主题与外观",
    description:
      "明暗、视觉预设与材质三个正交维度，统一语义 Token，并处理原生材质降级。",
    detail:
      "主题系统（docs/ui-themes/02-theme-architecture.md）已落地：" +
      "视觉预设 dream-gradient / liquid-glass、明暗 light / dark / system、材质 solid / glass 三个正交维度，" +
      "分别落到 html[data-preset|data-theme|data-material]；" +
      "所有入口（设置页、完整工作台标题栏、托盘右键玻璃菜单）都收敛到同一 settings store，没有第二条写 DOM 的路径；" +
      "原生 Mica / Acrylic 不可用、高对比度或系统要求减少透明时自动回退 solid，并用 data-native-glass 标注真实状态；" +
      "窗口圆角与材质经 apply_window_radius / material 落到原生窗口，界面只使用语义 Token。" +
      "边界：修复后的原生窗口像素验收（圆角、材质透出、Windows 10）仍为 UNVERIFIED，不能以页面截图替代。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "三个正交维度：视觉预设 / 明暗 / 材质，任意组合都有可读的回退",
      "设置页、完整工作台标题栏与托盘右键玻璃菜单共用同一 settings store，切换即时生效",
      "语义 Token 与 html[data-preset|data-theme|data-material] 落到 DOM，禁止硬编码颜色",
      "原生 Mica / Acrylic 可用性探测与 solid 自动回退，data-native-glass 标注真实状态",
      "窗口圆角与原生材质应用，高对比度 / 减少透明 / 减少动画的降级",
      "随备份迁移外观偏好，旧备份缺字段时保留本机值",
    ],
    missingFeatures: [],
    dependencies: [
      "settings store 与 application_settings 白名单",
      "styles-themes.css / styles-ui.css 语义 Token",
      "apply_window_radius / apply_window_material 原生命令",
    ],
    acceptanceCriteria: [
      "预设、明暗、材质任意组合下界面可读且对比度达标",
      "原生材质不可用时明确回退，不出现文字压壁纸",
      "所有入口切换后状态一致，重启保持",
      "恢复旧备份后外观偏好保留本机值而不是被清空",
    ],
    verification: "unverified",
    entryPoints: [
      "设置 → 通用与外观 → 外观与主题",
      "完整工作台标题栏主题菜单",
      "托盘右键玻璃菜单 → 浅色 / 深色 / 跟随系统",
      "system 模式下跟随系统深浅色变化",
    ],
  },
  {
    id: "ux.navigation-customization",
    category: "workflow",
    title: "导航自定义",
    description:
      "按稳定 ID 显示 / 隐藏与排序导航入口，新增入口自动合并，可一键恢复默认。",
    detail:
      "导航自定义已落地：导航偏好以稳定入口 ID 为身份，完整面板与停靠胶囊各自一份可见性与排序，" +
      "持久化在 SQLite 设置 navigation_layout（单一真源）；支持显示 / 隐藏、拖拽与长按连续排序、恢复默认；" +
      "「设置」是锁定入口，不可隐藏或排序，保证随时能回到配置页；" +
      "隐藏只影响该界面的导航入口，不等于停用功能：页面、后台模块、快捷键与通知跳转都不变；" +
      "新增导航项按默认可见性自动合并，不因旧配置丢失；" +
      "写入串行化，界面切换先停拖拽并把排序真正落库后才切换；保存失败留在原界面、显示真实错误并可重试；" +
      "配置非法、版本不符或损坏时回退默认，不白屏。" +
      "边界：只控制可见性与顺序，不做权限控制；无权限入口仍由后端拒绝。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "完整面板与停靠胶囊各自一份可见性与排序，navigation_layout 为单一真源",
      "显示 / 隐藏导航入口，按稳定 ID 识别，重命名标题不影响配置",
      "拖拽排序、长按连续上 / 下移动、固定调整条与 Esc 取消；松手一次落库，无中途写库抖动",
      "「设置」锁定入口不可隐藏或排序；隐藏当前页由统一逻辑安全切页",
      "隐藏只影响该界面入口：功能、快捷键（Ctrl+1…0）、通知跳转均不受影响",
      "新增入口自动合并默认可见性；恢复默认整份覆盖；非法配置回退默认",
      "写入串行化与保存失败提示，界面始终显示后端真实配置",
    ],
    missingFeatures: [],
    dependencies: [
      "navigationRegistry 统一入口清单",
      "navVisibility / navigation_layout 设置键（ALLOWED_KEYS）",
    ],
    acceptanceCriteria: [
      "完整面板与胶囊的隐藏 / 排序互不影响，重启保持",
      "新增入口在旧配置下仍按默认可见性出现",
      "隐藏入口后功能仍可用，快捷键与通知跳转不变",
      "「设置」入口始终存在且不可隐藏",
      "保存失败保留原界面并显示可重试的错误",
    ],
    verification: "unverified",
    entryPoints: [
      "设置 → 通用与外观 → 导航自定义",
    ],
  },
  {
    id: "core.file-shelf",
    category: "workflow",
    title: "文件暂存架",
    description: "独立的临时文件收纳区：拖入拖出、批量整理、自动过期清理。",
    detail:
      "为「临时资料」建立独立收纳空间：文件、截图、图片、文档、链接、文件夹都可暂存，支持拖入、批量整理、一键清理与自动过期，并可关联任务。" +
      "与剪贴板的边界：剪贴板被动记录复制历史；暂存架是用户主动管理。" +
      "资源策略：不共享 clipboard_assets（删除按路径反查、无跨模块引用计数），暂存架建独立托管目录，「从剪贴板添加」复制字节生成独立副本，两边删除与备份互不影响。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "暂存架实体与完整界面（完整模式侧边栏入口）",
      "四种添加方式：文件选择器（多选/文件夹）、OS 拖入、链接、文本片段",
      "从剪贴板条目添加（复制为独立副本，剪贴板清空不影响）",
      "引用 / 托管副本双存储模式（默认引用不复制；托管受配额与磁盘余量约束）",
      "搜索、类型筛选、分组筛选、收藏筛选、置顶排序、分页",
      "多选批量操作：移动分组、收藏、删除（保护收藏/置顶/场景引用）",
      "过期清理：自动清理默认关闭、可预览候选、收藏/置顶/已被场景引用的条目永不被自动清理、绝不删除用户原文件",
      "手动过期清理先自动 dry-run 预览并二次确认，确认前不执行删除；结果按后端报告区分保留项、托管文件残留与同步失败，并提供重试同步",
      "图片缩略图懒加载与灯箱预览；文本/HTML 安全只读预览；未知格式展示元数据",
      "任务关联（幂等；删除任务不删暂存资源）",
      "暂存条目与场景的软关联：shelf_items.scene_id，场景保存/删除时维护，删除场景只解绑不删文件",
      "纳入正式备份/恢复（托管副本全量打包、路径安全校验）",
      "系统级拖出：按住卡片拖到资源管理器/其他应用（OLE DoDragDrop + CF_HDROP）；引用文件允许 Windows 默认复制/移动，托管副本只复制",
      "删除条目不误删剪贴板/原文件；复制路径 / 复制文件（CF_HDROP）/ 所在文件夹作为键盘与回退入口",
    ],
    missingFeatures: [
      "真机拖入验收（无头环境不可模拟 OS 拖放，待真机复验）",
      "暂存架侧的场景归属展示与筛选（当前只有场景编辑器单向关联，暂存架看不到被谁占用）",
    ],
    dependencies: ["独立托管目录与配额策略", "Tauri 拖放事件（拖入）", "Windows OLE DoDragDrop/CF_HDROP（拖出）"],
    acceptanceCriteria: [
      "剪贴板历史与暂存架数据互不混淆",
      "暂存文件可拖出到资源管理器",
      "过期清理可配置且清理前有确认",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「收集与暂存」→「暂存架」",
      "外部文件 / 文件夹 / 图片 / 链接拖入暂存架",
    ],
  },
  {
    id: "core.one-click-workflow",
    category: "workflow",
    title: "一键工作流",
    description: "把重复的应用与任务操作编排为可重复执行的一键流程。",
    detail:
      "v0.9 已交付白名单动作编排（打开应用/网页/文件目录、创建任务、恢复工作现场），顺序执行引擎支持暂停/继续/取消、逐步骤状态反馈与失败策略；幂等由全局单运行槽 + 持久化操作 ID 保证，异常退出标记 interrupted 且不自动重放。不引入任意脚本执行系统。「进入场景」步骤已接入：类型 / 前端选择器 / 保存校验 / 执行调用 / 循环与深度保护均已落地（v0.11）。嵌套层数口径：一层 = 一条「场景 → 场景关联工作流」边，工作流步骤「进入场景」不计层；三层允许、第四层在保存与运行前均拒绝（2026-11-06 由回归测试锁定）。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "工作流与步骤 CRUD（SQLite 迁移 v23，完整/快速备份登记）",
      "步骤编排：白名单动作 + 单步启停 + 失败策略（停止/继续）+ 上下移排序",
      "「进入场景」步骤：场景下拉取真实场景列表，保存时校验场景存在与循环引用，执行时调用场景进入（工作流内不递归启动场景关联工作流）",
      "场景/工作流图保护：直接与间接循环独立拒绝；嵌套三层允许、第四层拒绝，保存与运行前共用同一校验；覆盖多入口共享子图与删除关联后的恢复（5 个回归用例）",
      "执行引擎：顺序执行、暂停/继续/取消、逐步骤状态与失败原因、事件推送",
      "幂等与恢复：同一时刻单运行、操作 ID 回执、异常退出标 interrupted 不重放副作用",
      "示例模板（开发/办公，应用目标由用户选择）",
      "运行历史分页与保留（每工作流最近 50 条）",
    ],
    missingFeatures: [
      "「进入场景」真实执行（LiveExecutor）无自动化测试；窗口跳转与现场恢复联动未真机验收",
    ],
    dependencies: ["场景工作区（进入场景作为工作流步骤）", "统一导航 nav_navigate", "任务创建命令"],
    acceptanceCriteria: [
      "工作流可创建、编辑、排序、一键执行、取消",
      "执行状态与失败步骤清晰可见",
      "不执行任何未经用户确认的外部命令",
    ],
    entryPoints: ["完整模式左侧导航「工作流」（Ctrl+7）"],
    verification: "unverified",
  },
  {
    id: "core.notification-aggregation",
    category: "workflow",
    title: "智能通知聚合",
    description: "任务、Agent 与系统通知统一聚合：合并、优先级、摘要与已读。",
    detail:
      "在现有通知治理（双额度限流、完成合并摘要、静音、历史持久化）之上，补齐跨来源聚合视图与优先级策略：同一来源合并、按优先级排序、重要异常突出、低优先级折叠、按来源筛选与频率控制。不重复开发已有合并与限流机制。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "双额度限流：关键通知（waiting/failed/disconnected）保底额度 + 可合并类独立额度",
      "独立通知窗口与系统原生通知双通道：任务提醒可查看 / 稍后提醒 / 完成，Agent 通知可跳转会话",
      "高频完成合并为一条摘要 + 窗口尾摘要（每窗口最多一条）",
      "全局静音 + 分类开关 + 限流窗口设置；通知窗口不抢前台",
      "通知历史全量持久化：已读 / 全部已读 / 清空（二次确认）",
      "行动中心三层优先呈现（需介入 > 通知 > 历史）",
    ],
    missingFeatures: [
      "跨来源统一聚合视图（任务 / Agent / 系统混合流单一收件箱）",
      "逐条优先级字段与排序策略（当前仅按分类分层）",
      "通知摘要视图（一段时间内发生了什么）",
      "按来源筛选的聚合面板与更细的频率控制",
    ],
    dependencies: ["通知系统 NotifyGate", "行动中心数据链路"],
    acceptanceCriteria: [
      "相同来源重复消息合并展示",
      "重要异常在聚合视图中突出显示",
      "已读 / 未读状态跨视图一致",
      "限流与静音行为不因聚合改变",
    ],
    verification: "unverified",
    entryPoints: ["历史页（通知 + Agent 事件时间轴）", "设置 → 通知"],
  },
  {
    id: "core.focus-timer",
    category: "workflow",
    title: "专注与休息",
    description: "轻量番茄钟与休息提醒：自定义时长、久坐提醒、每日专注记录。",
    detail:
      "已交付（v0.10）：独立专注域与 12 个 focus_* 命令，会话历史与按本地日期聚合落库（迁移 v27，" +
      "focus_sessions / focus_daily_stats 纳入 BACKUP_TABLES）；复用 1s 调度器派生剩余时间，不新增常驻线程；" +
      "任务关联专注保存任务标题快照，任务删除后历史仍可展示；完整模式胶囊徽标同步阶段与剩余时间；" +
      "久坐提醒可关闭、可稍后提醒。真机走查（2026-11-04）覆盖开始→暂停→继续→取消与历史记录，" +
      "以及杀掉进程重启后按 app_restart 自动暂停（不补记退出区间）。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "番茄钟 / 正计时：开始、暂停、继续、完成、取消；状态由 1s 调度器派生，快照可恢复",
      "休息与久坐提醒：会话结束自动进入休息，可延长 / 跳过；久坐可稍后提醒，均可在偏好中关闭",
      "每日专注记录与历史：focus_sessions + focus_daily_stats（v27，纳入备份），按本地日期聚合、最近记录可查",
      "任务关联专注：绑定任务并保存标题快照，完成后历史保留",
      "完整模式胶囊徽标展示当前阶段与剩余时间（FocusCapsuleBadge）",
    ],
    missingFeatures: [],
    dependencies: ["任务调度器复用（避免新增长驻线程）", "通知系统", "悬浮胶囊徽标"],
    acceptanceCriteria: [
      "计时跨窗口隐藏 / 恢复保持正确",
      "专注统计按日可查",
      "关闭休息提醒后不再打扰",
      "Agent 关键操作期间不弹出打断",
    ],
    verification: "verified",
    entryPoints: ["任务页右上「专注与休息」（FocusWorkspace）", "完整模式悬浮胶囊专注徽标"],
  },
  {
    id: "core.global-search",
    category: "workflow",
    title: "全局搜索",
    description: "一处搜索任务、剪贴板、应用、Agent 会话、现场、规划、笔记、生活与知识。",
    detail:
      "统一搜索入口：全局快捷键唤起、实时搜索、分类筛选、结果快速跳转、最近搜索记录。复用现有各面板数据查询能力（任务 LIKE 查询、剪贴板标题搜索、历史过滤、应用扫描缓存），不复制数据建立第二套数据库；必要时仅建轻量索引并限制查询规模。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "统一命令 global_search：单只读连接一次查询任务 / 剪贴板 / 收集箱 / 暂存架 / 应用 / Agent / 现场 / 规划中心 / 笔记 / 生活 / 知识十一类数据（v0.9；2026-11-18 扩至 11 类）",
      "Ctrl+Shift+F 应用内快捷键 + 工作台顶栏锚定下拉层（ui/Popover menu 层）/ 主窗居中弹窗（dialog 层、焦点陷阱）；防抖 220ms、乱序防护",
      "分类筛选（全部 / 任务 / 剪贴板 / 收集箱 / 文件暂存 / 应用 / Agent / 工作现场 / 规划中心 / 笔记 / 生活 / 知识）",
      "确定性排序：匹配等级（精确>前缀>包含>元数据）→ 待办/置顶优先 → 时间新优先",
      "结果跳转：任务滚动高亮、剪贴板条目详情、收集箱定位、暂存架详情、应用 navNavigate、Agent focusAgent、现场开上下文抽屉并展开快照、规划中心定位功能/里程碑/项目",
      "最近搜索本地保存（≤10 条，去重、可清除，仅 localStorage 不出网）",
      "SQL 全参数绑定 + LIKE 转义 + limit+1 探测 has_more；Agent 数据强制 origin=real 且来源 hidden=0",
    ],
    missingFeatures: [
      "已发现（未登记）应用的搜索：需只读应用扫描缓存访问器与 AppPicker 登记链路，当前仅搜索已保存导航目标",
      "FTS5 索引：LIKE 全表扫描在万级数据实测达标前不引入",
    ],
    dependencies: ["各面板现有查询命令", "防抖与查询上限（避免大库卡顿）"],
    acceptanceCriteria: [
      "快捷键唤起，输入实时出结果",
      "分类筛选准确，跳转直达条目",
      "大数据量下有查询限制且不阻塞界面",
    ],
    verification: "unverified",
    entryPoints: ["全局 Ctrl+Shift+F 搜索（工作台顶栏下拉 / 主窗居中弹窗）"],
  },

];
