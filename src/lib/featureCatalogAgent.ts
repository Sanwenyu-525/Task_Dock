// 功能目录 · Agent 扩展（数据分区）
//
// 从 featureCatalog.ts 按分区拆出：本文件只存该分区的条目，顺序即规划页的
// 展示顺序。主文件按固定顺序把七个分区的数组拼成 FEATURE_CATALOG，
// 因此「调整分区顺序」等于调整页面顺序，不能随意改动 import 顺序。
import type { FeatureEntry } from "./featureCatalogMeta";

export const FEATURES_AGENT: FeatureEntry[] = [
  {
    id: "agent.monitoring",
    category: "agent",
    title: "Agent 监控与接入中心",
    description:
      "发现本机 Agent、安装接入、实时查看实例 / 会话 / 运行状态，并把需介入事项接入行动中心。",
    detail:
      "导航「Agent」是 Agent 相关能力的主入口；各适配器单独登记，本条目只登记监控与接入宿主。" +
      "已实现：扫描本机已安装 Agent 与配置根；状态树 Agent → 实例 → 会话 → 运行；" +
      "实时快照与 keyset 历史；接入向导（Hooks / 插件 / HTTP Bridge / 文件投递）与安装前预览、备份、回滚、卸载；" +
      "自定义 Agent 来源与手动上报；链路自测 nonce；模拟数据与真实数据隔离，并在 UI 与通知中标注「模拟」；" +
      "等待 / 失败事项进入行动中心，待处理项可转任务；Agent 与任务、规划功能弱关联。" +
      "边界：各适配器的真实会话联调覆盖不同（见各自条目）；系统级托盘、通知与任务关联的整体真机组合未走查。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "本机 Agent 发现：配置根、可执行文件、运行进程与已安装状态",
      "状态树：Agent → 实例 → 会话 → 运行，六种状态与阶段如实展示",
      "实时快照 + keyset 历史；状态变化事件驱动，不靠轮询猜测",
      "接入向导：Hooks / 插件 / HTTP Bridge / 文件投递，安装前预览、备份、失败回滚与卸载",
      "自定义 Agent 来源与手动上报；链路自测 nonce",
      "模拟数据与真实数据隔离，UI 与通知标注「模拟」",
      "等待 / 失败事项进入行动中心；待处理项转任务，Agent 与任务 / 规划功能弱关联",
      "统一的连接诊断与健康徽标，断连如实显示而不是假装在线",
    ],
    missingFeatures: [],
    dependencies: [
      "AgentHub 与 agents/pipeline.rs 有界事件管线",
      "各 Agent 适配器与 HTTP Bridge / 文件投递通道",
      "行动中心、任务与规划功能关联服务",
    ],
    acceptanceCriteria: [
      "安装接入后真实事件进入管线，状态树与事件一致",
      "卸载只移除本产品条目，保留用户原有配置",
      "模拟数据不混入真实统计或通知",
      "断连、超时、无事件分别显示可解释状态",
      "等待 / 失败事项可在行动中心确认并跳转会话",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「Agent」",
      "悬浮胶囊 Agent 面板",
      "设置 → Agent 接入",
    ],
  },
  {
    id: "agent.codex-app-server",
    category: "agent",
    title: "Codex App Server 深度接入",
    description: "经 codex app-server stdio JSON-RPC 获得线程恢复与完整对话事件。",
    detail:
      "当前 Codex 走 hooks 接入（7 个事件、真实联调通过），会话恢复用 codex resume。深度接入指 App Server 的 stdio JSON-RPC 通道：线程恢复、中断回合、完整对话事件（参考 mxyhi/AgentMonitor，MIT）。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "Codex hooks 接入：SessionStart / UserPromptSubmit / PreToolUse / PostToolUse / PermissionRequest / Stop / Notification（二进制核验 + 真实联调）",
      "会话恢复：codex resume <id>（新终端进程打开）",
    ],
    missingFeatures: [
      "app-server stdio JSON-RPC 通道（线程恢复、中断回合）",
      "完整对话事件流（当前仅有状态类事件）",
      "App 形态与 CLI 形态的来源区分",
    ],
    dependencies: ["真实 Codex 环境联调", "app-server 接口稳定性确认"],
    acceptanceCriteria: [
      "经 app-server 恢复指定线程且不产生重复事件",
      "中断回合在 UI 正确呈现",
      "hooks 链路不受影响（两通道可并存）",
    ],
    verification: "unverified",
    entryPoints: ["设置 → Agent 接入 → Codex 会话钩子", "Agent 会话详情「恢复会话」（codex resume）"],
  },
  {
    id: "agent.claude-code-adapter",
    category: "agent",
    title: "Claude Code 专用适配器",
    description: "基于 ~/.claude/settings.json Hooks 的专用接入（已实现，真实会话待验证）。",
    detail:
      "Claude Code 适配器已落地：检测配置根 / 可执行文件 / 运行进程，向 ~/.claude/settings.json 的 hooks 字段安装 9 个官方基线事件（二进制实扫命中时以实扫结果为准），支持安装前备份、原子写入、失败回滚、第三方 hooks 原样保留与一键卸载；Hook 信任/权限确认仍由 Claude Code 自身把关。实现状态为已实现，真实会话事件尚未联调（verification=unverified）。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "发现：~/.claude 配置根 + claude 可执行文件 + 进程检测",
      "官方 Hooks：9 个基线事件自动安装 / 卸载，支持能力实扫覆盖",
      "备份、原子写入、失败回滚与第三方 hooks 条目保留",
      "链路自测（nonce 入库）与接入向导；不绕过 Claude Code 自身授权",
    ],
    missingFeatures: [],
    dependencies: ["Claude Code 官方 Hooks 机制"],
    acceptanceCriteria: [
      "安装后真实事件进入管线",
      "卸载还原配置且不影响用户已有 hooks",
    ],
    entryPoints: ["Agent → Claude Code 卡片 → 接入 / 验证 / 卸载"],
    verification: "unverified",
  },
  {
    id: "agent.cursor-adapter",
    category: "agent",
    title: "Cursor 专用适配器",
    description: "基于 ~/.cursor/hooks.json 的专用接入（已实现，真实会话待验证）。",
    detail:
      "Cursor 适配器已落地：只写用户级 ~/.cursor/hooks.json（保留 version 等既有字段），安装 8 个官方 camelCase 事件（二进制实扫命中时以实扫结果为准），支持备份、回滚、第三方条目保留与一键卸载；项目级 .cursor/hooks.json 不由 Task Dock 修改，Hook 授权确认由 Cursor 自身完成。实现状态为已实现，真实会话事件尚未联调（verification=unverified）。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "发现：~/.cursor 配置根 + Cursor 可执行文件 + 进程检测",
      "用户级官方 Hooks：8 个 camelCase 事件自动安装 / 卸载",
      "保留 version 与第三方 hooks 条目，写入前备份、失败回滚",
      "链路自测（nonce 入库）与接入向导；不修改项目级 hooks",
    ],
    missingFeatures: [],
    dependencies: ["Cursor 官方 Hooks 机制"],
    acceptanceCriteria: ["安装后真实事件进入管线", "事件字段与覆盖矩阵一致"],
    entryPoints: ["Agent → Cursor 卡片 → 接入 / 验证 / 卸载"],
    verification: "unverified",
  },
  {
    id: "agent.gemini-cli",
    category: "agent",
    title: "Gemini CLI 接入",
    description: "基于 Google Gemini CLI 官方 Hooks 的专用接入（已实现，真实会话待验证）。",
    detail:
      "Gemini CLI 适配器已落地：官方 Hooks（https://geminicli.com/docs/hooks）在 ~/.gemini/settings.json 的 hooks 字段定义 11 个生命周期事件（SessionStart / SessionEnd / BeforeAgent / AfterAgent / BeforeModel / AfterModel / BeforeToolSelection / BeforeTool / AfterTool / PreCompress / Notification），Task Dock 自动安装 / 卸载并支持备份、失败回滚与第三方条目保留；事件经 stdin JSON 上报，由统一模型映射。已知限制：SessionEnd 为 best-effort（CLI 不等待）、无进程退出码 / 失败专用事件，结束与失败状态以进程旁路与事件证据为准，不虚构状态。实现状态为已实现，真实会话事件尚未联调（verification=unverified）。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "发现：~/.gemini 配置根 + gemini 可执行文件 + 进程检测",
      "官方 Hooks：11 个生命周期事件自动安装 / 卸载，支持能力实扫覆盖",
      "备份、原子写入、失败回滚与第三方 hooks 条目保留",
      "链路自测（nonce 入库）与接入向导；缺失事件时如实显示未知",
    ],
    missingFeatures: [],
    dependencies: [
      "本机安装 Gemini CLI（官方文档对应 v0.66.0 起）",
      "settings.json Hooks 配置在目标版本生效",
    ],
    acceptanceCriteria: [
      "安装后 SessionStart / SessionEnd / BeforeTool / AfterTool 等事件进入有界管线",
      "工具调用前后与回合结束状态在 UI 如实显示，无法获取时显示「未知」",
      "SessionEnd best-effort 未触发时由进程旁路兜底，不虚构状态",
      "事件字段与 AGENT_COVERAGE_MATRIX.md 记录一致",
    ],
    entryPoints: ["Agent → Gemini CLI 卡片 → 接入 / 验证 / 卸载"],
    verification: "unverified",
  },
  {
    id: "agent.zcode-integration",
    category: "agent",
    title: "ZCode 官方 Hooks 接入",
    description: "通过 ZCode 用户级配置式 Hooks 读取真实执行状态。",
    detail:
      "ZCode 支持用户级配置式 hooks（~/.zcode/cli/config.json → hooks.events，需 hooks.enabled=true）。Task Dock 在 Agent 页安装时写入 7 个生命周期事件（SessionStart / UserPromptSubmit / PreToolUse / PermissionRequest / PostToolUse / PostToolUseFailure / Stop），并保留用户已有的 mcp / plugins / 第三方 hooks；卸载只移除自身条目。首次安装后需新开 ZCode 会话，已打开的会话不会热加载。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "发现：配置根 ~/.zcode/cli + Programs(ZCode) + 进程检测",
      "官方配置式 Hooks：7 个事件自动安装/卸载，安装时自动启用 hooks.enabled",
      "嵌套 hooks.events 写入、备份、失败回滚与第三方条目保留",
    ],
    missingFeatures: [
      "真实 ZCode 会话事件的端到端真机验证（需安装后新开会话，当前尚未执行）",
    ],
    dependencies: ["ZCode 用户级 config.json hooks 机制"],
    acceptanceCriteria: [
      "安装后新开 ZCode 会话，SessionStart / UserPromptSubmit / Stop 等真实事件进入有界管线",
      "Agent 页显示真实执行状态，无事件时如实显示「未知」",
      "卸载后仅移除 Task Dock 条目，用户 hooks 与 mcp/plugins 配置保持原样",
    ],
    entryPoints: ["Agent → ZCode 卡片 → 接入 / 验证 / 卸载"],
    verification: "unverified",
  },
  {
    id: "agent.work-time-stats",
    category: "agent",
    title: "Agent 工作时间统计",
    description: "按来源 / 会话统计运行时长、等待时长与失败率。",
    detail:
      "已交付（v0.10）：只读聚合命令 agent_work_time_stats，按来源与会话统计执行时长、等待时长与失败率；" +
      "Agent 面板「统计」tab 支持近 7 / 30 天与真实 / 模拟来源隔离，并提供口径说明与空态；" +
      "集成测试 tests/agent_work_time_stats.rs（23 用例）。真机走查（2026-11-04）覆盖范围切换与真实数据来源。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "agent_work_time_stats 聚合：执行时长、等待时长、失败率，按来源与会话维度",
      "Agent 面板「统计」tab：近 7 / 30 天切换，真实 / 模拟数据来源隔离",
      "空态与统计口径说明；只读连接，不阻塞 Agent 实时管线",
    ],
    missingFeatures: [],
    dependencies: ["agent_runs 时间水位（last_event_at / ingest_seq）已具备"],
    acceptanceCriteria: ["统计口径可解释、可复核", "大数据量下查询有上限"],
    verification: "verified",
    entryPoints: ["Agent 面板 → 统计 tab"],
  },
  {
    id: "agent.execution-timeline",
    category: "agent",
    title: "Agent 执行时间轴",
    description: "按运行（run）可视化的执行时间轴与时长统计。",
    detail:
      "历史页已有统一时间轴（通知 + Agent 事件、按日分组、连续重复事件聚合、keyset 分页）。本项目标是从「事件流水」升级为「按运行可视化」：每个 agent_run 的时间轴、时长与轮次展开。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "统一时间轴：通知 + Agent 事件、按日分组",
      "连续重复事件聚合、来源 / 类型 / 时间过滤",
      "keyset 分页 + 实时订阅刷新",
    ],
    missingFeatures: ["按 agent_run 的时间轴可视化", "运行时长统计", "轮次内步骤展开"],
    dependencies: ["agent_runs / agent_events 数据模型已具备"],
    acceptanceCriteria: ["一次运行的首尾事件可定位且时长正确", "与历史页共存不重复加载"],
    verification: "unverified",
    entryPoints: ["历史页（现有事件时间轴）"],
  },
  {
    id: "agent.mcp-server",
    category: "agent",
    title: "Agent MCP Server",
    description: "外部 MCP 客户端经授权读写规划中心：身份、权限、审计与乐观并发。",
    detail:
      "已交付（v0.11 后端最小安全闭环 + 设置页管理界面）：taskdock.exe --mcp-server stdio 子命令（手写 JSON-RPC 2.0 + " +
      "MCP 最小子集 initialize / tools/list / tools/call，不引入 SDK）→ 127.0.0.1 HTTP loopback bridge" +
      "（独立端口与 token，256KB 体积上限、20s 超时、连接/在途并发上限，日志不含请求体与凭据）→ 规划服务层 → SQLite。" +
      "身份存 SHA-256（明文仅创建时返回一次）；scope = disabled / readonly / project_rw + 逐项目授权，撤销即时生效；" +
      "每次调用写 mcp_audit_log，写工具 requestId 幂等（重复返回原结果）。原始 18 个规划读写工具全部复用 planning 服务层，" +
      "强制 expected_revision 乐观并发（冲突明确返回）；update_feature 拒绝置 completed，submit_for_review 只置 review。" +
      "写入成功 emit planning-changed，前端去抖合并 + 代际守卫局部刷新，无新增轮询。设置键 mcp_server_enabled 默认关闭。" +
      "设置 → Agent 接入 → MCP 已提供开关、身份/凭据、授权项目、配置片段与分页审计查询。" +
      "2026-11-16 扩展：新增任务 6 / 笔记 7 / 工作流 5（只读+预览）/ 文件工作区 5（只读）共 23 个 taskdock_* 工具，" +
      "复用 commands::tasks 与 notes::store 的 _in_conn/_tx 服务函数，不复制业务 SQL；能力授权（tasks/notes/workflows/workspace 的 read/write）" +
      "与项目 scope 分离，默认无能力；笔记按创建者归属，其他 Agent 需精确授权；工作区根目录 + canonicalize 组件级路径边界，" +
      "拒绝网络路径/敏感目录/过大与二进制读取；工作流只做 check/preview，不提供执行（执行须在 UI 内确认）。" +
      "审计新增 last_call、保留策略 prune（元数据 7–3650 天、幂等载荷 1–3650 天且不短于载荷窗口）；" +
      "设置页新增 7 步真实连接诊断（开关/bridge 运行态/传输文件/真实 HTTP 探测/工具注册表/数据库/身份）、能力与工作区管理与 Agent 搜索。" +
      "测试：本轮 mcp 单测 51 passed / 0 failed（2026-11-16，日志 m-mwj6ah3k-d40fea.log），McpAccessSection vitest 11 passed；" +
      "真实客户端联调、长时间稳定性与真机 UI 走查仍未执行（ENVIRONMENT BLOCKED / 未执行）。" +
      "内置路线图（featureCatalog.ts）与用户项目（planning_*）是两个数据源，MCP 工具不能写内置目录。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "stdio MCP 子命令 + loopback bridge（按设置开关启停，关闭即释放）",
      "agent 身份 / scope / 逐项目授权 / 撤销即时生效 / 审计与幂等",
      "原始 18 个规划读写工具 + 23 个任务/笔记/工作流/工作区工具（taskdock_*）",
      "资源能力授权（tasks/notes/workflows/workspace）+ 笔记归属 + 工作区根目录路径边界",
      "乐观并发控制 + 防越权（completed 不可由 Agent 判定；任务用 expected_updated_at、笔记用 expected_revision）",
      "设置 → Agent 接入 → MCP：开关、身份创建（明文仅一次）、轮换、撤销、scope、逐项目授权与撤权、五家客户端配置片段与位置说明、分页审计查询、7 步连接诊断、能力/工作区管理、Agent 搜索",
      "planning-changed 事件 → 前端局部刷新（去抖 + 代际守卫，无轮询；task/note kind 分别刷新对应 store）",
      "审计保留策略：区分安全元数据与幂等结果载荷，先清载荷后删元数据",
    ],
    missingFeatures: [
      "真实 MCP 客户端端到端联调（本机未安装 Claude Code / Codex CLI / Cursor / Trae 客户端，未执行；MCP Inspector 未确认安装）",
      "长时间运行稳定性、异常中断恢复、多 Agent 高并发与性能数据（均未采集）",
      "桌面端 MCP 设置页真实窗口/窄窗/键盘/屏幕阅读器验收（jsdom 测试不能替代）",
      "工作流执行与文件写入/移动/重命名：本轮明确不开放，执行需 UI 内确认",
      "审计清理尚无调度入口，只能由命令手动触发",
    ],
    dependencies: ["planning_* 服务层与 v37/v38 迁移", "http_ingest 的 hyper + Bearer 既有模式"],
    acceptanceCriteria: [
      "未授权请求被拒绝且不降级为无认证",
      "并发冲突明确返回，后写不无声覆盖",
      "撤销凭据后既有会话立即失效",
      "task_dock 未运行时子进程返回明确不可用错误",
    ],
    verification: "unverified",
    entryPoints: [
      "taskdock.exe --mcp-server（外部 MCP 客户端 stdio 接入）",
      "设置 → Agent 接入 → MCP（开关 / 凭据 / 授权 / 审计）",
    ],
  },

  {
    id: "agent.builtin",
    category: "agent",
    title: "内置 Agent：目标推进与任务接续",
    description: "在 Task Dock 内部持续执行目标、拆解任务、跨会话接续工作现场，而不只是观测外部 Agent。",
    detail:
      "这是长期方向，当前没有内置执行循环，因此登记为 planned：" +
      "Agent 行动中心只聚合外部 Agent 的需介入状态，MCP Server 只让外部客户端读写规划数据，" +
      "开发工作台只提供任务锚点与快速继续入口，三者都不能等同于完整内置 Agent。" +
      "本条目定义的目标是「目标的持续推进、任务的接续、工作现场的恢复」：" +
      "用户给出目标后由 Task Dock 拆解为可执行任务，按计划推进，跨会话恢复上下文，" +
      "在执行受阻或需要危险操作时请求人工审批，最终以可复核证据判定完成。" +
      "已有基础（复用不重建）：交接状态机与工作报告（agent_access/handoff.rs，agent_handoffs " +
      "五态 pending→accepted|rejected|completed|cancelled + revision 乐观并发 + agent_work_reports）、" +
      "权限与版本控制（agent_access/permissions.rs 身份/Token/能力授权/项目范围/导入审核，" +
      "任务与交接均带 expected_revision）、审计三表、Agent 事件有界管线与适配器、" +
      "工作现场快照/恢复、任务与项目数据模型、Agent 导入包与验收工作台。" +
      "长期目标管理归项目中枢（project-hub v78 project_goals），本条目不另建目标库。" +
      "缺少的是自主执行循环、自动分工与冲突仲裁、面向执行循环的审批策略与完成判定本身。",
    status: "planned",
    priority: "P1",
    existingFeatures: [],
    missingFeatures: [
      "可持续的执行循环（计划 → 执行 → 验证 → 复盘），不是一次性会话",
      "任务中断恢复与工作现场接续（跨重启、跨窗口、后续跨设备）",
      "多 Agent 自动分工与冲突仲裁（agent_handoffs 交接状态机已实现，缺的是自动分配与仲裁）",
      "执行结果归集、进度追踪与风险发现",
      "面向执行循环的审批策略（权限五要素与导入审核已实现，缺执行前审批编排）",
      "完成判定与失败重试策略（以证据而非自述为准）",
    ],
    dependencies: [
      "Agent 事件管线 + 各适配器（提供状态与动作回执）",
      "工作现场快照/恢复与任务、项目数据模型",
      "交接状态机、工作报告与权限审计（agent_access 已实现，复用不重建）",
      "内置执行器与调度器（尚未设计）",
    ],
    acceptanceCriteria: [
      "目标可拆解为任务并保留依赖关系",
      "进程重启后任务从断点继续，不重复执行已确认步骤",
      "危险动作在执行前进入人工审批，拒绝后状态可回退",
      "完成判定有可复核证据，未达条件不标记完成",
      "多 Agent 交接不丢上下文，冲突有明确仲裁结果",
    ],
    verification: "unverified",
  },
  {
    id: "agent.relay",
    category: "agent",
    title: "Relay Agent 集成",
    description: "与独立 Relay 中转服务协作，实现 Agent 间通信、任务交接与执行结果回传。",
    detail:
      "Relay 是独立的中转与协作方向，当前只有预研文档（docs/RELAY_INTEGRATION.md，2026-11-14），" +
      "仓库中没有 Relay 服务端、客户端连接器或协议实现，因此登记为 planned，不能把 MCP Server 的已有能力冒充为 Relay 集成。" +
      "职责边界：MCP Server 是外部客户端读写 Task Dock 规划数据的本地接口；Relay 负责 Agent 之间的消息路由、任务交接与结果回传，" +
      "两者信任模型、生命周期与失败语义不同，不合并。立项前必须先确定协议、身份与权限模型、幂等与失败恢复策略，" +
      "以及与行动中心/任务系统的边界，缺少安全设计与验收方案时不得直接排期。",
    status: "planned",
    priority: "P1",
    existingFeatures: [],
    missingFeatures: [
      "Relay 协议与信任模型（消息格式、身份、授权）",
      "Task Dock 侧连接器：配对、鉴权、重连与断线补偿",
      "任务交接与执行结果回传（幂等、可追溯）",
      "失败恢复与重试策略（不重复执行、不丢结果）",
      "权限分级与审计日志",
      "与 MCP Server、Agent 行动中心的职责边界与去重",
    ],
    dependencies: [
      "Relay 独立立项与协议冻结",
      "TLS/身份与凭据存储（复用既有安全边界）",
      "任务/项目模型与 Agent 事件管线",
    ],
    acceptanceCriteria: [
      "交接任务在断线重连后不重复执行且结果可追溯",
      "未授权 Agent 无法读取或改写任务",
      "失败有明确回执与恢复路径，不静默丢弃",
      "MCP 与 Relay 的能力边界在文档与代码中一致",
    ],
    verification: "unverified",
  },

];
