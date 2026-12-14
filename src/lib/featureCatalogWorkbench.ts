// 功能目录 · 工作台本体（数据分区）
//
// category="workbench" 的前 4 条：统一工作台、外壳布局、规划中心、能力中心。
// 项目与专业创作（projects / files / novel / game / ai-comic）在
// featureCatalogProjects.ts；workflow 分类在 featureCatalogWorkflow.ts。
// 三段的先后顺序即规划页展示顺序，由 featureCatalog.ts 统一拼装。
import type { FeatureEntry } from "./featureCatalogMeta";

export const FEATURES_WORKBENCH: FeatureEntry[] = [
  {
    id: "workbench.unified",
    category: "workbench",
    title: "统一大型工作台",
    description: "全部完整功能页与专业模块统一由大型工作台承载，贴边胶囊、桌面微件和提醒窗口保留轻量入口。",
    detail:
      "完整功能统一在工作台中使用，旧浮动业务面板已退出主窗可见外壳；主窗仅保留胶囊和常驻服务。" +
      "胶囊、通知、微件与旧入口均直接导航到工作台对应页面，任务编辑和对象定位随导航门禁提交，取消时不残留意图。" +
      "统一导航直接复用 navigationRegistry 与 navVisibility，不维护第二份入口清单；" +
      "工作台外壳布局用版本化协议 workbench_layout 恢复上次路由、当前项目、右栏显隐与分栏宽度；" +
      "模块启停由 ModuleRunControl + useLifecycleStore 串行管理，意图写回 SQLite 设置，胶囊/设置/资源管理共享同一份状态；" +
      "专业模块接入协议为「tabs 注册 → 工作台路由；workspaceProfiles 声明类型/模块/能力；仅工作台可见的页面标 workbenchOnly」。" +
      "注意：本条目是产品架构，不等于某个具体开发工作台（后者见 core.dev-workbench）。" +
      "2026-11-15 的 20 路由验收矩阵结论为部分通过（Windows 原生通道未执行），因此验证状态保持 unverified。",
    status: "implemented",
    priority: "P0",
    existingFeatures: [
      "单一完整宿主：工作台承载完整业务，胶囊、桌面微件与提醒窗口保留快捷操作",
      "工作台首页：真实任务统计、今日重点、Agent 快照、工作空间项目、暂存资源统计、工作流进度与快速操作；空态如实展示，不放假图表",
      "唯一大型工作台窗口承载首页及全部已登记功能路由，任务栏可见、可缩放并记忆几何",
      "统一导航：左侧导航与胶囊共用 navigationRegistry + navVisibility 配置，不另建入口数组",
      "跨页面状态恢复：workbench_layout 版本化协议恢复上次路由、当前项目、右栏显隐与分栏宽度，非法字段逐项回默认",
      "模块状态管理：ModuleRunControl + useLifecycleStore 串行暂停/恢复，意图写回 SQLite 设置，多入口同步",
      "专业模块接入协议：tabs 注册 → 工作台路由；workspaceProfiles 声明类型/模块/能力；仅工作台页面用 workbenchOnly 标记",
      "每个路由有独立 RouteBoundary，单页异常不拖垮外壳；关闭工作台不影响胶囊",
    ],
    missingFeatures: [],
    dependencies: [
      "workspace.html 独立窗口与工作台路由契约（workbenchRoutes）",
      "navigationRegistry / navVisibility 统一入口清单",
      "workbench_layout 设置键（ALLOWED_KEYS 已登记）",
    ],
    acceptanceCriteria: [
      "完整功能入口一步定位工作台，后台主窗不重新显示旧小面板",
      "已登记功能路由均可从工作台导航到达并正确渲染",
      "关闭重开工作台后恢复上次路由、项目、右栏状态与分栏宽度",
      "单个页面异常不影响其他路由与窗口外壳",
    ],
    verification: "unverified",
    entryPoints: [
      "胶囊轨道「工作台」入口",
      "托盘菜单「打开完整工作台」与 Ctrl+Alt+T",
      "独立工作台窗口（workspace.html）",
    ],
  },
  {
    id: "workbench.shell",
    category: "workbench",
    title: "窗口形态与贴边胶囊",
    description:
      "保留四边贴边胶囊、极简标签与快捷面板；完整业务统一进入工作台，桌面微件和提醒窗口独立运行。",
    detail:
      "从托盘或「设置 → 窗口与快捷键 → 显示胶囊」启用胶囊，没有历史停靠记录也可使用。" +
      "胶囊的原生几何与首帧就绪后才揭示窗口；拖离或进入完整功能会打开工作台，不恢复旧浮动业务面板。" +
      "四边贴边吸附用 Win32 SetWindowRgn 在「轨道」与「轨道∪面板」之间切换，" +
      "停靠期间窗口不移动、不缩放，避免唤出时命中区来回跳动；胶囊轨道按分类承载任务、收集箱、剪贴板、应用与路线图协作，并提供工作空间入口，" +
      "Agent 由顶部状态球直达；展开面板朝屏幕内部展开；显示器移除、DPI 或分辨率变化时收敛到可见工作区，重启恢复胶囊与吸附边；" +
      "停靠失败有几何回滚与 300/600/1200ms 有界重试，绝不把「发出了区域请求」当成原生已生效。" +
      "边界：真实拖拽手感、边缘磁吸、多显示器插拔与混合 DPI 的桌面合成仍需原生真机验收，页面截图不能替代。",
    status: "implemented",
    priority: "P0",
    existingFeatures: [
      "胶囊与极简标签保留快捷操作，旧模式设置兼容读取，完整功能全部进入工作台",
      "四边贴边吸附：左 / 右 / 上 / 下，停靠期间只切换 Win32 区域，窗口位置与尺寸固定",
      "分类胶囊轨道：任务 / 收集箱 / 剪贴板 / 应用 / 路线图与协作，并可直达工作空间；Agent 由顶部状态球直达",
      "胶囊展开 / 收起、解除吸附、重新吸附；Esc 与点击外部可收起",
      "胶囊停靠边、位置与尺寸记忆；多显示器移除后收敛到可见工作区",
      "停靠几何事务与失败回滚：尺寸 / 移动 / 区域任一步失败恢复事务起点，并抑制错误矩形落库",
    ],
    missingFeatures: [],
    dependencies: [
      "window_shape.rs（SetWindowRgn + GetWindowRgn 回读）",
      "useEdgeSnap / capsuleLayout（相位与区域提交协议）",
      "show_capsule / take_capsule_show_request / apply_window_capsule / save_snap_state 命令",
    ],
    acceptanceCriteria: [
      "首次显示胶囊和重新唤出不露出空的旧主窗",
      "四边吸附可用，拖离后打开工作台且后台主窗隐藏",
      "重启恢复胶囊与吸附边，旧完整停靠偏好按胶囊兼容",
      "区域回读失败不推进相位，按上限重试后保持上一已确认形态",
      "多显示器移除、DPI 变化后窗口收敛到可见工作区",
    ],
    verification: "unverified",
    entryPoints: [
      "托盘菜单「显示胶囊」",
      "胶囊轨道与分类面板",
      "设置 → 窗口与快捷键 → 显示胶囊",
    ],
  },
  {
    id: "workbench.planning-center",
    category: "workbench",
    title: "路线图与协作",
    description: "系统级入口：查看 Task Dock 内置路线图或进入协作中心，不在这里管理工作空间项目。",
    detail:
      "完整工作台的「路线图与协作」（Ctrl+9）保留 roadmap 稳定路由，提供两个独立入口：" +
      "内置路线图读取 featureCatalog.ts 的只读功能目录，协作中心提供需求、Bug、方案与可视化的协作流程。" +
      "用户项目由「工作空间」统一承载：项目概览、项目管理、专业模块及项目设置；" +
      "在「项目管理 → 目标与计划」复用 PlanningWorkspace，不另建项目根或规划编辑器。" +
      "MCP 仅在显式授权范围内访问项目数据，不可通过内置目录取得或修改项目数据。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "Ctrl+9 保留 roadmap 路由；只读内置路线图与协作中心分别呈现",
      "内置目录可搜索、筛选或展开功能资料，计数由目录派生",
      "协作中心可查看需求、Bug、方案及可视化，并可定位项目工作空间中的画布",
      "用户项目计划在工作空间的「项目管理 → 目标与计划」维护，复用功能列表、看板与里程碑",
    ],
    missingFeatures: [],
    dependencies: [
      "PlanningCenterPanel / FeatureRoadmapPanel / CollabPanel",
      "项目工作空间与 PlanningWorkspace（ADR-0027）",
      "MCP 项目授权与规划数据服务",
    ],
    acceptanceCriteria: [
      "Ctrl+9 打开路线图与协作；内置路线图与协作中心可分别进入",
      "内置目录可搜索、筛选和展开，只读且不影响项目数据",
      "工作空间的项目管理可进入既有规划视图；不会在系统级路线图创建第二套项目根",
      "MCP 未授权时不能读写项目数据，且不能写入内置目录",
      "旧 roadmap 路由与项目/功能定位兼容",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「路线图与协作」（Ctrl+9）",
      "工作空间 → 选择项目 → 项目管理 → 目标与计划（用户项目规划）",
    ],
  },
  {
    id: "capability.center",
    category: "workbench",
    title: "知识与 AI 能力中心",
    description:
      "统一管理知识库、Skill、外部 MCP 服务、上下文装配与能力配方，供 Agent 读取与复用。",
    detail:
      "2026-11-17 / 18 落地的独立能力面（导航「能力中心」），包含五个子页：" +
      "知识库（引用 / 导入文档、索引、搜索、关联任务 / 项目 / 笔记 / Agent 会话 / 工作流 / 文件）、" +
      "Skill（扫描本机 Skill、导入文件夹、启用 / 禁用、风险与作用域标注、正文预览，不执行脚本）、" +
      "外部 MCP 服务（stdio 连接、工具与资源清单、高风险调用确认、调用日志与失败回退）、" +
      "上下文装配（按任务 / 项目选择知识、Skill、MCP 工具与最近上下文，生成可复核的装配清单）、" +
      "能力配方（knowledge_search / mcp_tool / save_note 等步骤的白名单配方，运行前确认）。" +
      "所有能力默认最小授权：不把扫描到的 Skill 当可执行代码，不自动向外部服务发送数据；" +
      "高风险 MCP 工具逐次确认，调用日志与失败原因可查。" +
      "边界：PDF / DOCX 等二进制解析、向量嵌入、HTTP MCP、移动端编辑与云端同步未实现（P2，不渲染假入口）。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "知识库：引用 / 导入文档、索引状态、全文检索、文档关联任务 / 项目 / 笔记 / Agent 会话 / 工作流 / 文件",
      "Skill 管理：扫描本机 Skill、导入文件夹、启用 / 禁用、风险等级与作用域标注、正文预览，不在 Task Dock 内执行脚本",
      "外部 MCP 服务：stdio 连接、工具 / 资源 / 提示清单、启停、高风险调用确认、调用日志与失败回退",
      "上下文装配：按任务 / 项目选择知识、Skill、MCP 工具与最近上下文，生成可复核清单",
      "能力配方：knowledge_search / mcp_tool / save_note 等白名单步骤，运行前确认与逐项回执",
      "统一检索新增 knowledge 分类，知识文档可直接跳转",
    ],
    missingFeatures: [],
    dependencies: [
      "capability_* 迁移与知识库存储（v72–v75）",
      "Skill 扫描器与外部 MCP 客户端",
      "统一检索 knowledge 分类与任务 / 项目关联服务",
    ],
    acceptanceCriteria: [
      "知识库导入、索引、搜索与关联后重启数据一致",
      "Skill 只读展示，未确认时不能执行任何脚本",
      "外部 MCP 高风险工具每次调用都需要确认，拒绝后不重试",
      "上下文装配清单与实际使用来源一致，不夹带未选择的内容",
      "未实现的 P2 能力不出现可点击的假入口",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「能力中心」",
      "知识库搜索（统一检索 knowledge 分类）",
      "任务 / 项目详情中的知识关联入口",
    ],
  },

];
