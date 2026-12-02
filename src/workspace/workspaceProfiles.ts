//! 工作空间 Profile / Capability 注册中心（P1-01，2026-11-13；A 阶段追加 novel，2026-11-15）。
//!
//! ## 为什么需要这一层
//! 上一轮工作空间类型只是同一个面板换个徽标：导航、首页、可用动作完全一样。
//! 本轮把「类型 → 导航 / 首页卡片 / 专业能力」收敛成**静态声明**，页面只消费声明，
//! 不再各自 `if (kind === ...)` 拼装。新增一种工作空间 = 在这里加一条 Profile，
//! 不改窗口状态机、不改项目数据接口。
//!
//! ## 两条硬规则
//! 1. **能力状态必须诚实**：`available` 只能给已接入且本轮可验证的实现；
//!    只有登记没有适配器的能力一律 `planned` / `unavailable`，UI 不得渲染可点击的
//!    「生成 / 构建」按钮，否则等于假装执行成功。
//! 2. **未知类型安全降级**：`resolveWorkspaceProfile` 对空值/旧版本/未知枚举回落到
//!    `general`，不抛错、不显示空白页；旧数据库里未来类型的登记仍可打开。
//!
//! 本模块是纯数据 + 纯函数（不依赖 React / Tauri / DOM），便于单测锁定
//! 「能力声明与真实实现一致」「五种类型的导航与首页不同」。

import type { WorkspaceKind } from "../lib/bridge";

/**
 * 工作空间模块 ID：页面路由单位，Profile 决定顺序与标题。
 *
 * 2026-11-16（创作工作台五线）：在原有 5 个通用模块之外，专业工作台各自追加
 * 自己的生产流程模块（人物 / 世界观 / 资源 / 构建 / 剧集 / 分镜 / 里程碑 / 资料 /
 * Git / Agent）。同一 ID 可被不同类型复用（如 `assets` 在游戏与漫剧各表其义），
 * 因为模块注册表按 `kind` 分桶（见 `src/workbench/creative/moduleRegistry.ts`）。
 */
export type WorkspaceModuleId =
  | "overview"
  // 2026-12-01（ADR-0027）：五种 Profile 共用的公共「项目管理」模块。
  // 目标与计划 / 能力与资源 / 交付与验收三个子视图由壳层自己渲染，
  // 不交给 CreativeModuleHost，也不进入任何专业领域注册表。
  | "projectManagement"
  // 2026-12-02（Visual Workbench P0）：五种 Profile 共用的可视化工作台。
  // 不进入任何专业 CreativeModuleHost 桶，由工作空间壳直接装配。
  | "visuals"
  | "manuscript"
  | "items"
  | "links"
  | "settings"
  // 小说 B2
  | "characters"
  | "worldview"
  // 小说 B2：地点（世界观条目 kind = location 的独立入口）
  | "location"
  // 小说 2026-11-27：设定详情入口（世界观条目 kind = faction/item/ability/event 的独立入口）
  | "faction"
  | "settingItem"
  | "settingAbility"
  | "historyEvent"
  // 小说 2026-11-27：设定关系总览
  | "settingsGraph"
  // 小说 Phase 1：故事企划 / 大纲 / 剧情线
  | "storyPlanning"
  // 小说 Phase 2：故事时间线 / 章节场景规划
  | "timeline"
  | "scenePlanning"
  // 小说 Phase 3：人物弧光与关系阶段 / 伏笔与线索
  | "characterArcs"
  | "threads"
  // 小说 Phase 4：正文版本 / 修订与审校
  | "revisions"
  | "review"
  // 小说 Phase 5：连续性检查
  | "continuity"
  // 小说 2026-11-27：出版与交付 / 项目推进（页面壳 + 真实派生，缺接口一律禁用）
  | "publish"
  | "projectProgress"
  // 游戏 G1
  | "assets"
  | "builds"
  // 漫剧 C1
  | "episodes"
  | "shots"
  // 漫剧 C3（v96）：提示词模板与 Skill 快照
  | "prompts"
  // 通用 U1
  | "milestones"
  | "materials"
  // 开发 D1
  | "git"
  | "agents";

/** 稳定能力 ID（跨版本不可改名；新增能力只能追加）。 */
export type WorkspaceCapabilityId =
  | "core.project"
  | "core.items"
  | "core.taskLinks"
  | "core.layout"
  | "dev.project"
  | "dev.git"
  | "dev.agents"
  | "dev.acceptance"
  | "game.items"
  | "game.assets"
  | "game.build"
  | "comic.episodes"
  | "comic.shots"
  | "comic.characters"
  | "comic.assets"
  | "comic.generate"
  | "novel.manuscript"
  | "novel.characters"
  | "novel.worldview"
  | "novel.storyPlanning"
  | "novel.timeline"
  | "novel.scenePlanning"
  | "novel.characterArcs"
  | "novel.storyThreads"
  | "novel.revisions"
  | "novel.review"
  | "novel.continuity"
  | "novel.aiAssist"
  // 创作工作台五线（2026-11-16）追加的专业能力
  | "game.projectDetect"
  | "game.test"
  | "comic.scripts"
  | "comic.review"
  | "comic.promptManagement"
  | "general.templates"
  | "general.milestones"
  | "general.materials"
  | "general.delivery"
  | "dev.gitRisk"
  | "dev.taskHandoff"
  | "dev.buildTrace"
  // 跨媒介预留：本轮只登记，不做实现，永远不得渲染可点击入口
  | "core.mediaLink";

/**
 * 能力实现状态（四态，互斥）：
 * - available：本轮已接入且可验证；
 * - limited：有部分实现，能力边界见 `fallback`；
 * - planned：只有登记，没有适配器；
 * - unavailable：本平台/本轮明确不提供（不是「以后再补」，而是当前不该有入口）。
 */
export type WorkspaceCapabilityState = "available" | "limited" | "planned" | "unavailable";

export interface WorkspaceCapability {
  id: WorkspaceCapabilityId;
  /** 用户可见名称（能力清单/降级提示用）。 */
  label: string;
  /** 一句话说明「做什么」。 */
  summary: string;
  state: WorkspaceCapabilityState;
  /** 真实实现提供者：写清楚复用了哪个既有系统，禁止写「内置」。 */
  provider: string;
  /** 可用条件（为空表示无额外条件）。 */
  condition?: string;
  /** 平台限制（为空表示全平台）。 */
  platforms?: Array<"windows" | "macos" | "linux">;
  /** 不可用/受限时的降级说明（UI 必须展示，不能静默隐藏）。 */
  fallback?: string;
  /** 可调用动作：只允许指向真实存在的入口。 */
  action?: { kind: "module" | "main-window" | "system-open"; target: string };
}

/**
 * 能力注册表：ID → 声明。
 *
 * `provider` 必须指向仓库里真实存在的实现层，写错等于给用户假承诺，测试会核对
 * 关键能力（见 `profiles.test.ts`）。
 */
export const WORKSPACE_CAPABILITIES: Record<WorkspaceCapabilityId, WorkspaceCapability> = {
  "core.project": {
    id: "core.project",
    label: "项目登记",
    summary: "工作空间项目与状态（进行中/已归档），数据在本地 SQLite。",
    state: "available",
    provider: "workspace_projects / workspace_project_*",
  },
  "core.items": {
    id: "core.items",
    label: "事项与阶段",
    summary: "项目内事项的增删、状态轮转与阶段标记，跨项目隔离。",
    state: "available",
    provider: "workspace_items",
  },
  "core.taskLinks": {
    id: "core.taskLinks",
    label: "任务关联",
    summary: "关联/解除关联既有任务；只建弱引用，不复制、不删除原任务。",
    state: "available",
    provider: "workspace_task_links + list_tasks",
    condition: "任务仍存在（被删除后关联行随数据库约束清理）",
  },
  "core.layout": {
    id: "core.layout",
    label: "模块布局持久化",
    summary: "每个项目独立保存当前模块、排序与显隐；概览固定首位，损坏 JSON 安全回退默认布局。",
    state: "available",
    provider: "workspace_instances.layout_json + 项目页「布局」编辑器",
    condition: "项目未归档（归档项目布局只读）",
  },
  "dev.project": {
    id: "dev.project",
    label: "开发项目与工作台",
    summary: "把工作空间项目关联到已登记的开发项目，并在主窗口开发工作台打开。",
    state: "available",
    provider: "dev_projects + DevWorkbench（复用既有开发工作台，不建第二套）",
    condition: "已关联 dev_projects 且登记未被删除",
    action: { kind: "main-window", target: "workbench" },
  },
  "dev.git": {
    id: "dev.git",
    label: "Git 只读摘要",
    summary: "按开发项目根目录探测分支与状态（只读，不执行写操作）。",
    state: "available",
    provider: "devwork::git::probe（dev_project_probe）",
    condition: "开发项目根目录存在且是 Git 仓库",
    fallback: "目录失效 / 非 Git 仓库 / 未安装 git 时只显示登记状态，不伪造分支",
  },
  "dev.agents": {
    id: "dev.agents",
    label: "Agent 运行状态",
    summary: "复用 AgentHub 实时快照展示运行/等待/失败计数（只读）。",
    state: "available",
    provider: "AgentHub::snapshot（agent_snapshot）",
    fallback: "主窗口未运行时快照可能为空，展示为 0 并注明来源",
  },
  "dev.acceptance": {
    id: "dev.acceptance",
    label: "验收入口",
    summary: "验收记录维护与结论展示在主窗口开发工作台。",
    state: "limited",
    provider: "dev_acceptance_records（主窗口验收工作台）",
    fallback: "本窗口只提供跳转，不在专业窗口内重复实现验收录入",
    action: { kind: "main-window", target: "workbench" },
  },
  "game.items": {
    id: "game.items",
    label: "制作事项",
    summary: "用事项的阶段字段承载关卡/系统/美术等制作阶段。",
    state: "available",
    provider: "workspace_items.stage",
  },
  "game.assets": {
    id: "game.assets",
    label: "游戏资源关联",
    summary: "资源登记与关联：图片/模型/音频/动画/场景/配置，只存路径引用不复制原文件。",
    state: "limited",
    provider: "game_assets（v60）+ 文件工作区只读打开",
    condition: "游戏项目且根目录存在",
    fallback: "路径失效会显示「文件缺失」提示；后端 Rust 用例已于 2026-11-17 实测通过；真实桌面窗口验收待统一构建后执行",
  },
  "game.build": {
    id: "game.build",
    label: "构建与测试",
    summary: "构建目标/引擎/配置/状态/时间/日志/产物与测试结果的手动登记体系。",
    state: "limited",
    provider: "game_builds / game_tests（v60）",
    condition: "游戏项目；归档只读",
    fallback: "本轮只支持手动登记；未接入 Unity/Unreal/Godot 引擎执行器，不渲染自动构建按钮",
  },
  "comic.episodes": {
    id: "comic.episodes",
    label: "剧集",
    summary: "剧集编号/标题/剧情简介/剧本正文/状态/顺序，真实独立表结构。",
    state: "limited",
    provider: "comic_episodes（v61）",
    condition: "AI 漫剧项目；归档只读",
    fallback: "前端交互与编译检查通过；后端 Rust 用例已于 2026-11-17 实测通过；真实桌面窗口验收待统一构建后执行",
  },
  "comic.shots": {
    id: "comic.shots",
    label: "镜头",
    summary: "分镜清单：编号/描述/角色/场景/台词/景别/运镜/时长/状态/素材/备注，可排序。",
    state: "limited",
    provider: "comic_shots（v61）",
    condition: "AI 漫剧项目；归档只读",
    fallback: "前端交互与编译检查通过；后端 Rust 用例已于 2026-11-17 实测通过；真实桌面窗口验收待统一构建后执行",
  },
  "comic.characters": {
    id: "comic.characters",
    label: "角色参考",
    summary: "角色设定、场景设定与参考素材关联（只存路径引用）。",
    state: "limited",
    provider: "comic_characters / comic_scenes（v61）",
    condition: "AI 漫剧项目；归档只读",
    fallback: "参考图路径失效时显示「文件缺失」，不复制原文件",
  },
  "comic.assets": {
    id: "comic.assets",
    label: "素材关联",
    summary: "本地图片/视频导入登记、候选与采用版本、修改意见、历史引用。",
    state: "limited",
    provider: "comic_media_versions（v61）",
    condition: "AI 漫剧项目；归档只读",
    fallback: "同一镜头同时只能有一个采用版本；生成管线未接入，不渲染生成按钮",
  },
  "comic.generate": {
    id: "comic.generate",
    label: "生成工具",
    summary: "调用图像/视频生成管线。",
    state: "unavailable",
    provider: "本轮明确不提供（生成管线尚未接入工作空间）",
    fallback: "不显示生成按钮；需要生成请在既有创作工具中进行",
  },
  // 小说专业能力（A 阶段只登记，没有适配器）：全部 planned，禁止可调用。
  // 下一阶段接入正文/章节编辑器、人物档案、世界观与 AI 辅助后再逐项升级状态。
  "novel.manuscript": {
    id: "novel.manuscript",
    label: "正文与章节",
    summary: "卷 → 章两级章节树、纯文本正文编辑、自动保存与字数统计。",
    state: "available",
    provider: "novel_volumes / novel_chapters（v58）+ 内置纯文本编辑器",
    condition: "小说项目；单章正文上限 8 MiB",
    fallback: "仅支持纯文本；Markdown/富文本、版本历史与导出尚未接入",
    action: { kind: "module", target: "manuscript" },
  },
  "novel.storyPlanning": {
    id: "novel.storyPlanning",
    label: "故事规划",
    summary: "故事企划、多层大纲树、剧情线与情节节点；目标章节弱引用，不改写正文。",
    state: "available",
    provider:
      "novel_story_briefs / novel_outline_nodes / novel_plotlines / novel_outline_node_plotlines（v102）",
    condition: "小说项目；同一分组最多 500 个节点；归档只读",
    fallback: "企划版本历史、人物/事件结构化关联与拖拽批量移动尚未接入；节点只存计划，不存正文",
    action: { kind: "module", target: "storyPlanning" },
  },
  "novel.timeline": {
    id: "novel.timeline",
    label: "故事时间线",
    summary: "故事内事件、绝对/相对/区间/未知时间、时间关系与叙事呈现；叙事顺序独立于故事时间。",
    state: "available",
    provider:
      "novel_timeline_events / novel_timeline_event_links / novel_timeline_event_relations / novel_event_presentations（v103）",
    condition: "小说项目；相对时间必须有同项目锚点；硬关系不得形成顺序循环；归档只读",
    fallback: "不精确/未知时间按语义分组，不强放日期刻度；冲突只定位不改时间；日历时区换算尚未接入",
    action: { kind: "module", target: "timeline" },
  },
  "novel.scenePlanning": {
    id: "novel.scenePlanning",
    label: "场景规划",
    summary: "章节内场景目的、冲突、结果、POV、地点、预计字数与状态；关联人物、剧情线、大纲 Beat 和时间事件。",
    state: "available",
    provider: "novel_scene_plans / novel_scene_links（v103）",
    condition: "小说项目；场景必须属于同项目章节；章节可零场景；归档只读",
    fallback: "场景只是计划，不复制正文、不保存字符 offset；正文仍写 novel_chapters.content",
    action: { kind: "module", target: "scenePlanning" },
  },
  "novel.characterArcs": {
    id: "novel.characterArcs",
    label: "人物弧光与关系阶段",
    summary:
      "同一人物多条成长轨迹、弧光节点与章节/场景/事件/大纲弱关联；关系变化保留阶段历史与唯一当前阶段。",
    state: "available",
    provider:
      "novel_character_arcs / novel_character_arc_nodes / novel_relation_stages（v106）",
    condition:
      "小说项目；弧光必须挂同项目人物；关系阶段必须挂同项目关系；每关系仅一个当前阶段；归档只读",
    fallback:
      "弧光是人物档案之上的轨迹，不复制身份；目标删除只置空节点引用并保留文字；状态不自动推进",
    action: { kind: "module", target: "characterArcs" },
  },
  "novel.storyThreads": {
    id: "novel.storyThreads",
    label: "伏笔与线索",
    summary:
      "区分伏笔/线索/悬念/未收束剧情；设置位置、预期回收、实际回收分开记录，状态变化留历史与检查提醒。",
    state: "available",
    provider:
      "novel_story_threads / novel_story_thread_links / novel_story_thread_status_history（v106）",
    condition:
      "小说项目；设置/回收只指向章节或场景；目标缺失保留证据并提示；归档只读",
    fallback:
      "章节写完或场景已写只提示检查，不自动标记已回收；实际回收必须由作者确认并保存",
    action: { kind: "module", target: "threads" },
  },
  "novel.revisions": {
    id: "novel.revisions",
    label: "正文版本",
    summary:
      "手动/里程碑快照、逐行对比与恢复；恢复前自动保留当前正文，旧版本不覆盖。",
    state: "available",
    provider: "novel_manuscript_revisions（v107）",
    condition:
      "小说项目；快照只对非空正文；恢复必须携带当前正文哈希；章节/卷删除级联清理该章快照，删除前影响在确认框预读；归档只读",
    fallback:
      "不做每次自动保存的全文快照，不提供直接删除命令、不做版本保留策略；行内稳定锚点与自动合并未接入",
    action: { kind: "module", target: "revisions" },
  },
  "novel.review": {
    id: "novel.review",
    label: "修订与审校",
    summary:
      "审校轮次定义范围与维度；问题记录严重度、证据与建议，状态历史留痕，正文变化提示定位失效。",
    state: "available",
    provider:
      "novel_review_rounds / novel_review_issues / novel_review_issue_history（v107）",
    condition:
      "小说项目；问题必须属于同项目轮次并符合轮次范围；状态变化必须填写原因；归档只读",
    fallback:
      "不做 AI 自动生成问题、不自动关单，也不做行内批注锚点；审校结论始终由作者确认",
    action: { kind: "module", target: "review" },
  },
  "novel.continuity": {
    id: "novel.continuity",
    label: "连续性检查",
    summary:
      "按范围与规则生成带证据的 Finding；作者可接受、驳回、标记修复，误报可驳回，结果不自动回写事实。",
    state: "available",
    provider:
      "novel_continuity_runs / findings / finding_evidence / finding_history（v112）",
    condition:
      "小说项目；运行范围与规则显式选择；状态变化必须填写原因；归档只读",
    fallback:
      "AI 只作为建议来源导入，不调用模型、不自动接受；规则按当前数据重算，可能产生需人工判断的启发式误报",
    action: { kind: "module", target: "continuity" },
  },
  "novel.characters": {
    id: "novel.characters",
    label: "人物设定",
    summary: "人物档案、人物关系，以及按章节记录实际出场/仅提及与本章专属备注。",
    state: "available",
    provider:
      "novel_characters / novel_character_relations / novel_entity_refs（v59 + v95 appearance_type/sort_order）",
    condition: "小说项目；章节关联需章节属于同一项目；归档只读",
    fallback: "出场类型为固定白名单（实际出场/仅提及/画外/声音/回忆），不做 AI 推断；人物关系图尚未可视化",
  },
  "novel.worldview": {
    id: "novel.worldview",
    label: "世界观设定",
    summary: "结构化设定库（地点/势力/事件/物品/规则/自定义），地点可关联到具体章节并记录场景用途。",
    state: "available",
    provider: "novel_worldview_entries / novel_entity_refs（v59 + v95 sort_order）",
    condition: "小说项目；地点候选只取 kind=location；归档只读",
    fallback: "设定以纯文本描述保存，不解析 Markdown；跨设定一致性检查尚未接入",
  },
  "novel.aiAssist": {
    id: "novel.aiAssist",
    label: "AI 创作辅助",
    summary: "续写、改写与灵感提示（需要独立授权与上下文管理）。",
    state: "planned",
    provider: "未接入（没有小说上下文装配与调用链）",
    fallback: "不显示生成/续写按钮；AI 辅助在后续阶段单独设计与授权",
  },
  // ── 创作工作台五线（2026-11-16）─────────────────────────────────────────
  // 状态规则不变：模块真正渲染出可操作入口、且有测试证据，才允许从 planned
  // 升级为 available / limited；集成负责人按各线交付证据逐项改，禁止提前宣称可用。
  "game.projectDetect": {
    id: "game.projectDetect",
    label: "游戏引擎识别",
    summary: "按真实文件特征识别 Unity / Unreal / Godot / 自定义项目，失败可手动指定。",
    state: "limited",
    provider: "game_project_facts（v60）+ 文件特征探测",
    condition: "项目已设置根目录",
    fallback: "识别不出时显示「未知」并提供手动指定，不猜测引擎类型",
  },
  "game.test": {
    id: "game.test",
    label: "测试记录",
    summary: "登记测试轮次、范围、结果与缺陷，关联构建记录。",
    state: "limited",
    provider: "game_tests（v60）",
    condition: "游戏项目；归档只读",
    fallback: "测试结果为人工登记，不自动执行引擎测试",
  },
  "comic.scripts": {
    id: "comic.scripts",
    label: "剧本",
    summary: "按集保存剧本正文与剧情简介。",
    state: "limited",
    provider: "comic_episodes.script（v61）",
    condition: "AI 漫剧项目；归档只读",
    fallback: "仅纯文本剧本；后端 Rust 用例已于 2026-11-17 实测通过；真实桌面窗口验收待统一构建后执行",
  },
  "comic.review": {
    id: "comic.review",
    label: "产物审核",
    summary: "导入本地素材、标记候选/采用版本、记录修改意见。",
    state: "limited",
    provider: "comic_media_versions（v61）",
    condition: "AI 漫剧项目；归档只读",
    fallback: "只登记素材引用与采用状态；未接入任何生成模型，不伪造产物",
  },
  // 漫剧第三阶段（v96）：只做提示词/Skill 版本管理、预览与外部生成追溯。
  // 能力状态诚实为 limited：`comic.generate` 仍为 unavailable，不渲染生成按钮。
  "comic.promptManagement": {
    id: "comic.promptManagement",
    label: "提示词与 Skill 版本",
    summary: "提示词模板 + 不可变版本、按真实剧集/镜头渲染预览、Skill 内容快照、外部生成追溯。",
    state: "limited",
    provider:
      "comic_prompt_templates / comic_prompt_versions / comic_skill_snapshots / comic_generation_runs（v96）+ capability_skills",
    condition: "AI 漫剧项目；归档只读；Skill 需在能力中心启用且未丢失",
    fallback:
      "只提供版本管理、纯文本渲染预览与外部生成记录；不调用图像/视频模型，生成仍由外部工具完成",
    action: { kind: "module", target: "prompts" },
  },
  "general.templates": {
    id: "general.templates",
    label: "项目模板",
    summary: "学习计划 / 个人计划 / 内容制作 / 活动筹备 / 研究项目等模板一次初始化。",
    state: "limited",
    provider: "general_apply_template（v62）+ 前端模板常量",
    condition: "通用项目且进行中",
    fallback: "模板生成真实事项与里程碑；后端 Rust 用例已于 2026-11-17 实测通过；真实桌面窗口验收待统一构建后执行",
  },
  "general.milestones": {
    id: "general.milestones",
    label: "阶段与里程碑",
    summary: "项目阶段、里程碑目标日期、完成情况与进度汇总。",
    state: "limited",
    provider: "general_milestones（v62）+ workspace_items 弱引用",
    condition: "通用项目；归档只读",
    fallback: "统计只取真实数据，无数据显示 0/空态",
  },
  "general.materials": {
    id: "general.materials",
    label: "项目资料",
    summary: "把文件、文件夹、链接、笔记关联到项目，只存引用不复制原文件。",
    state: "limited",
    provider: "general_materials（v62）+ 既有 notes 表",
    condition: "通用项目；归档只读",
    fallback: "删除关联不删原始文件；路径失效显示「文件缺失」",
  },
  "general.delivery": {
    id: "general.delivery",
    label: "交付物",
    summary: "交付物清单与完成状态，统计来自真实数据。",
    state: "planned",
    provider: "未接入（通用线开发中）",
    fallback: "交付物指标显示 0，不填充示例数据",
  },
  "dev.gitRisk": {
    id: "dev.gitRisk",
    label: "Git / Worktree 风险",
    summary: "只读探测分支、dirty、worktree 与多任务文件重叠风险。",
    state: "limited",
    provider: "dws_git_risk_probe / dws_workspace_probes（v63）",
    condition: "开发项目根目录是 Git 仓库",
    fallback: "非 Git 目录只显示登记状态；发现冲突只提示，不自动 reset/stash/clean",
  },
  "dev.taskHandoff": {
    id: "dev.taskHandoff",
    label: "Agent 任务接续",
    summary: "关联交接包、Agent 会话与执行记录，展示待验收/失败原因。",
    state: "limited",
    provider: "dws_task_handoff（v63）+ dev_handoff_packs / agent_runs",
    condition: "开发项目已关联且存在交接包或 Agent 会话",
    fallback: "Agent 自述完成只标「待人工验收」，结论只取 dev_acceptance_records",
  },
  "dev.buildTrace": {
    id: "dev.buildTrace",
    label: "构建与验收追溯",
    summary: "把开发任务关联到既有 buildId / commit / 测试与验收记录。",
    state: "limited",
    provider: "dws_build_trace（v63）+ 只读集成台账 tmp/integration",
    condition: "已有快照/构建记录",
    fallback: "台账缺失或不可解析时显示「不可用」，不创建第二套构建队列",
  },
  "core.mediaLink": {
    id: "core.mediaLink",
    label: "跨媒介引用（预留）",
    summary: "原始 IP 与改编实体之间的引用关系（小说人物 ↔ 漫剧角色 ↔ 游戏角色）。",
    state: "planned",
    provider: "本轮只预留稳定 ID 与数据所有权边界，未接入引用编辑器",
    fallback: "不显示任何跨媒介关联入口；修改源设定不会自动覆盖媒介改编数据",
  },
};

/** 首页卡片形态：决定渲染哪些真实数据，避免每个类型复制一套页面。 */
export type WorkspaceCardBody =
  | "project"
  | "note"
  | "items"
  | "links"
  | "devProject"
  | "git"
  | "agents"
  | "acceptance"
  | "build"
  | "assets"
  | "progress"
  | "characters"
  | "roadmap"
  | "generate";

export interface WorkspaceCard {
  id: string;
  title: string;
  body: WorkspaceCardBody;
  /** 关联能力；planned/unavailable 时卡片只显示状态说明，不渲染动作。 */
  capability: WorkspaceCapabilityId;
}

export interface WorkspaceModule {
  id: WorkspaceModuleId;
  label: string;
}

/**
 * 展示层导航分组（可选）。
 *
 * 只影响「一级 Tab 如何归并」，不是新的业务模块，也不写入 `layout_json`：
 * 保存时仍然按 `WorkspaceModuleId` 展平，旧布局（平铺数组）无需迁移。
 * 未声明分组的类型继续使用原有平铺导航。
 */
export interface WorkspaceNavGroup {
  /** 稳定分组 ID（只用于渲染与测试，不是模块 ID）。 */
  id: string;
  label: string;
  /** 组内模块；顺序只是默认值，实际顺序仍由 layout.moduleOrder 决定。 */
  modules: WorkspaceModuleId[];
}

/** 分组解析结果：已按 layout 顺序过滤掉隐藏模块，只包含真实可见的子模块。 */
export interface WorkspaceNavGroupView {
  id: string;
  label: string;
  modules: WorkspaceModule[];
  /** 进入该分组时的默认子模块（分组内第一个可见模块）。 */
  defaultModule: WorkspaceModuleId;
}

export interface WorkspaceProfile {
  kind: WorkspaceKind;
  label: string;
  /** 图标 token，由 UI 映射到 lucide 组件（保持本模块为纯数据）。 */
  icon: "code" | "gamepad" | "clapperboard" | "layers" | "book-open";
  /** 导航布局：顺序即渲染顺序；不同类型标题不同。 */
  modules: WorkspaceModule[];
  /**
   * 展示层一级导航分组：声明后一级 Tab 渲染分组、二级 Tab 渲染组内模块；
   * 未声明则保持原有平铺导航（其他工作空间类型不受小说调整影响）。
   */
  navGroups?: WorkspaceNavGroup[];
  /** 旧项目没有布局配置时的默认模块。 */
  defaultModule: WorkspaceModuleId;
  /** 首页卡片（顺序即渲染顺序）。 */
  homeCards: WorkspaceCard[];
  /** 该类型声明具备的能力（未列出的能力即使在注册表里也不得调用）。 */
  capabilities: WorkspaceCapabilityId[];
  /** 推荐工具（纯文案，供首页提示，不自动执行）。 */
  recommendedTools: string[];
}

const DEV_MODULES: WorkspaceModule[] = [
  { id: "overview", label: "概览" },
  { id: "projectManagement", label: "项目管理" },
  { id: "visuals", label: "可视化" },
  { id: "items", label: "开发事项" },
  // D1：开发项目关联 / Git 风险 / Agent 接续 / 构建验收追溯
  { id: "git", label: "仓库与风险" },
  { id: "agents", label: "Agent 接续" },
  { id: "builds", label: "构建与验收" },
  { id: "links", label: "任务关联" },
  { id: "settings", label: "设置" },
];

const GAME_MODULES: WorkspaceModule[] = [
  { id: "overview", label: "概览" },
  { id: "projectManagement", label: "项目管理" },
  { id: "visuals", label: "可视化" },
  { id: "items", label: "制作事项" },
  // G1：资源关联与构建/测试记录
  { id: "assets", label: "游戏资源" },
  { id: "builds", label: "构建与测试" },
  { id: "links", label: "任务关联" },
  { id: "settings", label: "设置" },
];

const COMIC_MODULES: WorkspaceModule[] = [
  { id: "overview", label: "概览" },
  { id: "projectManagement", label: "项目管理" },
  { id: "visuals", label: "可视化" },
  // C1：剧集（剧本）→ 分镜 → 角色与场景 → 素材与产物版本
  { id: "episodes", label: "剧集" },
  { id: "shots", label: "分镜" },
  { id: "characters", label: "角色与场景" },
  { id: "assets", label: "素材与产物" },
  // C3（v96）：提示词模板 / 不可变版本 / Skill 快照 / 渲染预览
  { id: "prompts", label: "提示词与 Skill" },
  { id: "links", label: "任务关联" },
  { id: "settings", label: "设置" },
];

const GENERAL_MODULES: WorkspaceModule[] = [
  { id: "overview", label: "概览" },
  { id: "projectManagement", label: "项目管理" },
  { id: "visuals", label: "可视化" },
  // U1：阶段/里程碑（含进度与交付）→ 项目资料 → 事项
  { id: "milestones", label: "阶段与里程碑" },
  { id: "materials", label: "项目资料" },
  { id: "items", label: "事项" },
  { id: "links", label: "任务关联" },
  { id: "settings", label: "设置" },
];

/** 小说项目（B1 + B2 + Phase 1/2/3/4/5）：正文/场景 → 版本/审校/连续性 → 故事规划/时间线 → 人物与弧光 → 世界观 → 线索 → 写作事项。 */
const NOVEL_MODULES: WorkspaceModule[] = [
  { id: "overview", label: "概览" },
  { id: "projectManagement", label: "项目管理" },
  { id: "visuals", label: "可视化" },
  { id: "manuscript", label: "正文" },
  { id: "scenePlanning", label: "场景" },
  { id: "revisions", label: "版本" },
  { id: "review", label: "修订与审校" },
  { id: "continuity", label: "连续性" },
  { id: "storyPlanning", label: "故事规划" },
  { id: "timeline", label: "时间线" },
  { id: "characters", label: "人物" },
  { id: "characterArcs", label: "弧光" },
  // 2026-11-28 导航收敛（P2）：地点/势力/物品/规则/历史事件五个旧一级入口并入「世界观资料」，
  // 详情按条目的 `kind` 分派模板。旧 id 仍在 WorkspaceModuleId / isModuleId 中保留，供旧布局迁移。
  { id: "worldview", label: "世界观资料" },
  { id: "settingsGraph", label: "关系图谱" },
  { id: "threads", label: "伏笔与线索" },
  { id: "items", label: "写作事项" },
  { id: "links", label: "任务关联" },
  { id: "publish", label: "出版与交付" },
  { id: "projectProgress", label: "项目推进" },
  { id: "settings", label: "项目设置" },
];

/**
 * 小说一级导航分组（2026-11-27，Phase 5 追加连续性检查；同日追加出版与交付 / 项目推进）：
 * 概览 / 写作工作台 / 修订与审校 / 故事规划 / 设定 / 推进 / 出版与交付 / 项目推进 / 项目设置。
 * 版本、审校与连续性独立成组：它们作用于已完成正文，不属于「写作」输入，也不属于设定。
 * 出版与交付、项目推进是「作品离开写作台之后」的两条独立链路，因此各自成组、单模块成组。
 *
 * 顺序默认与 NOVEL_MODULES 一致；实际渲染顺序由 `resolveNavGroups` 按
 * layout.moduleOrder 计算，因此用户排序仍然生效。
 */
const NOVEL_NAV_GROUPS: WorkspaceNavGroup[] = [
  { id: "overview", label: "概览", modules: ["overview"] },
  // 2026-12-01（ADR-0027）：项目生命周期（目标与计划 / 能力与资源 / 交付与验收）
  // 独立成组。它是所有 Profile 共用的公共模块，不归入写作或推进。
  { id: "projectManagement", label: "项目管理", modules: ["projectManagement", "visuals"] },
  { id: "manuscript", label: "写作工作台", modules: ["manuscript", "scenePlanning"] },
  { id: "revision", label: "修订与审校", modules: ["revisions", "review", "continuity"] },
  { id: "planning", label: "故事规划", modules: ["storyPlanning", "timeline", "threads"] },
  {
    id: "setting",
    label: "人物与世界观",
    // 2026-11-28 导航收敛（P2）：子项由 9 个收敛为 4 个。
    // 地点 / 势力 / 物品 / 规则 / 历史事件不再是独立一级入口，统一进「世界观资料」，
    // 由 WorldviewPanel 按 `entry.kind` 分派只读详情；关系图谱独立保留。
    modules: ["characters", "characterArcs", "worldview", "settingsGraph"],
  },
  { id: "progress", label: "推进", modules: ["items", "links"] },
  // 2026-11-27：出版与交付 / 项目推进各自成组，原型里是两条带支出的独立一级入口。
  // 两者都以「页面壳 + 真实派生」交付：无后端能力的入口在本组模块内禁用并标注未接入。
  { id: "delivery", label: "出版与交付", modules: ["publish"] },
  { id: "projectProgress", label: "项目推进", modules: ["projectProgress"] },
  { id: "settings", label: "项目设置", modules: ["settings"] },
];

export const WORKSPACE_PROFILES: Record<WorkspaceKind, WorkspaceProfile> = {
  development: {
    kind: "development",
    label: "开发",
    icon: "code",
    modules: DEV_MODULES,
    defaultModule: "overview",
    homeCards: [
      { id: "dev-project", title: "开发项目", body: "devProject", capability: "dev.project" },
      { id: "dev-git", title: "Git 摘要", body: "git", capability: "dev.git" },
      { id: "dev-agents", title: "Agent 状态", body: "agents", capability: "dev.agents" },
      { id: "dev-acceptance", title: "验收入口", body: "acceptance", capability: "dev.acceptance" },
      { id: "dev-items", title: "开发事项", body: "items", capability: "core.items" },
      { id: "dev-links", title: "关联任务", body: "links", capability: "core.taskLinks" },
    ],
    capabilities: [
      "core.project",
      "core.items",
      "core.taskLinks",
      "core.layout",
      "dev.project",
      "dev.git",
      "dev.agents",
      "dev.acceptance",
      "dev.gitRisk",
      "dev.taskHandoff",
      "dev.buildTrace",
    ],
    recommendedTools: ["在开发工作台打开", "打开开发项目根目录"],
  },
  game: {
    kind: "game",
    label: "游戏",
    icon: "gamepad",
    modules: GAME_MODULES,
    defaultModule: "overview",
    homeCards: [
      { id: "game-project", title: "游戏项目", body: "project", capability: "core.project" },
      { id: "game-items", title: "制作事项", body: "items", capability: "game.items" },
      { id: "game-build", title: "构建与测试", body: "build", capability: "game.build" },
      { id: "game-assets", title: "资源关联", body: "assets", capability: "game.assets" },
      { id: "game-links", title: "关联任务", body: "links", capability: "core.taskLinks" },
    ],
    capabilities: [
      "core.project",
      "core.items",
      "core.taskLinks",
      "core.layout",
      "game.items",
      "game.assets",
      "game.build",
      "game.projectDetect",
      "game.test",
    ],
    recommendedTools: ["用阶段字段记录关卡/系统制作进度"],
  },
  ai_comic: {
    kind: "ai_comic",
    label: "AI 漫剧",
    icon: "clapperboard",
    modules: COMIC_MODULES,
    defaultModule: "overview",
    homeCards: [
      { id: "comic-project", title: "漫剧项目", body: "project", capability: "core.project" },
      { id: "comic-progress", title: "制作进度", body: "progress", capability: "comic.shots" },
      { id: "comic-characters", title: "角色参考", body: "characters", capability: "comic.characters" },
      { id: "comic-assets", title: "素材关联", body: "assets", capability: "comic.assets" },
      { id: "comic-generate", title: "生成工具", body: "generate", capability: "comic.generate" },
      { id: "comic-links", title: "关联任务", body: "links", capability: "core.taskLinks" },
    ],
    capabilities: [
      "core.project",
      "core.items",
      "core.taskLinks",
      "core.layout",
      "comic.episodes",
      "comic.shots",
      "comic.characters",
      "comic.assets",
      "comic.generate",
      "comic.scripts",
      "comic.review",
      "comic.promptManagement",
    ],
    recommendedTools: ["用事项阶段 episode / shot 记录剧集与镜头"],
  },
  novel: {
    kind: "novel",
    label: "小说",
    icon: "book-open",
    modules: NOVEL_MODULES,
    navGroups: NOVEL_NAV_GROUPS,
    defaultModule: "overview",
    // 首页只展示真实存在的数据（项目/简介/写作事项/任务关联）；
    // 「后续创作功能」卡片只列出 planned 能力，不渲染任何编辑/生成入口。
    homeCards: [
      { id: "novel-project", title: "小说项目", body: "project", capability: "core.project" },
      { id: "novel-intro", title: "项目简介", body: "note", capability: "core.project" },
      { id: "novel-items", title: "写作事项", body: "items", capability: "core.items" },
      { id: "novel-links", title: "任务关联", body: "links", capability: "core.taskLinks" },
      {
        id: "novel-roadmap",
        title: "后续创作功能",
        body: "roadmap",
        // 该卡片只列 planned/unavailable 能力：用一个人物设定能力作徽标来源，
        // 避免把已可用的「正文与章节」标成「计划中」。
        capability: "novel.characters",
      },
    ],
    capabilities: [
      "core.project",
      "core.items",
      "core.taskLinks",
      "core.layout",
      "novel.manuscript",
      "novel.storyPlanning",
      "novel.timeline",
      "novel.scenePlanning",
      "novel.characterArcs",
      "novel.storyThreads",
      "novel.revisions",
      "novel.review",
      "novel.continuity",
      "novel.characters",
      "novel.worldview",
      "novel.aiAssist",
    ],
    recommendedTools: [
      "在「正文」里按卷 / 章写作，正文自动保存到本地数据库",
      "用写作事项记录章节 / 卷 / 线索的推进",
      "把写作任务关联到既有任务系统（不复制任务）",
    ],
  },
  general: {
    kind: "general",
    label: "通用",
    icon: "layers",
    modules: GENERAL_MODULES,
    defaultModule: "overview",
    homeCards: [
      { id: "general-project", title: "项目信息", body: "project", capability: "core.project" },
      { id: "general-items", title: "事项进度", body: "items", capability: "core.items" },
      { id: "general-links", title: "关联任务", body: "links", capability: "core.taskLinks" },
    ],
    capabilities: [
      "core.project",
      "core.items",
      "core.taskLinks",
      "core.layout",
      "general.templates",
      "general.milestones",
      "general.materials",
      "general.delivery",
    ],
    recommendedTools: [],
  },
};

/** 未知/旧版本类型安全降级到 general（不抛错、不留空白页）。 */
export function resolveWorkspaceProfile(kind: string | null | undefined): WorkspaceProfile {
  if (kind && Object.prototype.hasOwnProperty.call(WORKSPACE_PROFILES, kind)) {
    return WORKSPACE_PROFILES[kind as WorkspaceKind];
  }
  return WORKSPACE_PROFILES.general;
}

/** 某类型实际声明的能力清单（按 Profile 顺序）。 */
export function capabilitiesFor(kind: string | null | undefined): WorkspaceCapability[] {
  const profile = resolveWorkspaceProfile(kind);
  return profile.capabilities.map((id) => WORKSPACE_CAPABILITIES[id]);
}

/**
 * 能力是否「可调用」：只有 available / limited 且状态允许时，UI 才渲染动作按钮。
 * planned / unavailable 永远返回 false —— 这是「不能假装执行成功」的代码级闸门。
 */
export function canInvokeCapability(
  kind: string | null | undefined,
  id: WorkspaceCapabilityId,
): boolean {
  const profile = resolveWorkspaceProfile(kind);
  if (!profile.capabilities.includes(id)) return false;
  const state = WORKSPACE_CAPABILITIES[id]?.state;
  return state === "available" || state === "limited";
}

/** 能力状态文案（四态必须可区分，不能都写成「可用」）。 */
export const CAPABILITY_STATE_LABEL: Record<WorkspaceCapabilityState, string> = {
  available: "可用",
  limited: "受限",
  planned: "计划中",
  unavailable: "未接入",
};

// ── 模块布局（layout_json 的唯一解析入口）───────────────────────────────

export interface WorkspaceLayoutConfig {
  version: 1;
  /** 用户显式调整过的模块顺序（可能缺项，渲染时与 Profile 合并）。 */
  moduleOrder: WorkspaceModuleId[];
  /** 用户隐藏的模块（概览不可隐藏，保证有落点）。 */
  hiddenModules: WorkspaceModuleId[];
  /** 专业窗口的当前模块（与 workspace_instances.active_module 保持一致）。 */
  activeModule: WorkspaceModuleId;
}

export const WORKSPACE_LAYOUT_VERSION = 1;

export function defaultLayout(profile: WorkspaceProfile): WorkspaceLayoutConfig {
  return {
    version: WORKSPACE_LAYOUT_VERSION,
    moduleOrder: profile.modules.map((m) => m.id),
    hiddenModules: [],
    activeModule: profile.defaultModule,
  };
}

/**
 * 已并入「世界观资料」的五个旧设定入口（2026-11-28 导航收敛，P2）。
 *
 * 这五个 id **必须继续被 `WorkspaceModuleId` / `isModuleId` 接受**：旧项目布局里可能
 * `activeModule` / `moduleOrder` 就是它们，直接删类型会让旧布局静默丢入口。
 * 它们不再出现在 `NOVEL_MODULES` / `NOVEL_NAV_GROUPS` 里，也不再注册模块包装。
 */
export const LEGACY_SETTING_MODULE_IDS = [
  "location",
  "faction",
  "settingItem",
  "settingAbility",
  "historyEvent",
] as const;

/** 只在小说项目里做入口收敛：其它 profile 不共用这些 id，避免误迁移。 */
function isCollapsedLegacySettingModule(
  profile: WorkspaceProfile,
  id: WorkspaceModuleId,
): boolean {
  return profile.kind === "novel" && (LEGACY_SETTING_MODULE_IDS as readonly string[]).includes(id);
}

/** 旧设定入口 → `worldview`；非小说 / 非旧 id 原样返回。 */
function mapLegacySettingModule(
  profile: WorkspaceProfile,
  id: WorkspaceModuleId,
): WorkspaceModuleId {
  return isCollapsedLegacySettingModule(profile, id) ? "worldview" : id;
}

/** `moduleOrder` 收敛：旧 id 替换成 `worldview`，同序去重（保留首次出现位置）。 */
function collapseLegacySettingModules(
  profile: WorkspaceProfile,
  order: readonly WorkspaceModuleId[],
): WorkspaceModuleId[] {
  if (profile.kind !== "novel") return [...order];
  const collapsed: WorkspaceModuleId[] = [];
  for (const id of order) {
    const mapped = mapLegacySettingModule(profile, id);
    if (!collapsed.includes(mapped)) collapsed.push(mapped);
  }
  return collapsed;
}

function isModuleId(value: unknown): value is WorkspaceModuleId {
  return (
    value === "overview" ||
    value === "projectManagement" ||
    value === "visuals" ||
    value === "manuscript" ||
    value === "items" ||
    value === "links" ||
    value === "settings" ||
    value === "characters" ||
    value === "worldview" ||
    value === "location" ||
    value === "faction" ||
    value === "settingItem" ||
    value === "settingAbility" ||
    value === "historyEvent" ||
    value === "settingsGraph" ||
    value === "storyPlanning" ||
    value === "timeline" ||
    value === "scenePlanning" ||
    value === "characterArcs" ||
    value === "threads" ||
    value === "revisions" ||
    value === "review" ||
    value === "continuity" ||
    value === "publish" ||
    value === "projectProgress" ||
    value === "assets" ||
    value === "builds" ||
    value === "episodes" ||
    value === "shots" ||
    value === "prompts" ||
    value === "milestones" ||
    value === "materials" ||
    value === "git" ||
    value === "agents"
  );
}

/**
 * 解析 `layout_json`：损坏 / 旧版本 / 非对象一律回退默认布局，**绝不抛错**。
 * 旧版（本轮之前）存的是 `"{}"` 或空串——视为「未配置」，返回默认布局。
 *
 * 2026-11-28 导航收敛（P2）迁移：小说项目里五个旧设定入口（地点/势力/物品/规则/历史事件）
 * 已并入 `worldview`（展示名「世界观资料」）。为避免"直接删 id 导致旧项目布局丢入口"
 * （`resolveModuleOrder` 会把不在 Profile 里的 id 静默丢弃），这里对小说布局做三项迁移：
 * 1. `moduleOrder` 里的旧 id → `worldview`，同序去重（保留它第一次出现的位置）；
 * 2. `activeModule` 是旧 id 时 → `worldview`；
 * 3. `hiddenModules` **不整体映射**：旧 id 直接剔除，只保留显式 `worldview` 隐藏。
 *    理由：用户可能只隐藏过「势力」，整体映射会把整个世界观资料一起隐藏掉。
 */
export function parseWorkspaceLayout(
  json: string | null | undefined,
  profile: WorkspaceProfile,
): { layout: WorkspaceLayoutConfig; repaired: boolean } {
  const fallback = defaultLayout(profile);
  if (!json || !json.trim()) return { layout: fallback, repaired: false };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { layout: fallback, repaired: true };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { layout: fallback, repaired: true };
  }
  const obj = raw as Partial<WorkspaceLayoutConfig> & { version?: unknown };
  if (obj.version !== WORKSPACE_LAYOUT_VERSION) {
    // 旧版 / 未来版本：不猜测字段语义，回默认并标记 repaired
    return { layout: fallback, repaired: obj.version !== undefined };
  }
  const order: WorkspaceModuleId[] = [];
  if (Array.isArray(obj.moduleOrder)) {
    for (const value of obj.moduleOrder) {
      // 非法值与重复项都剔除：布局是「用户偏好」，不是可信输入
      if (isModuleId(value) && !order.includes(value)) order.push(value);
    }
  }
  const collapsedOrder = collapseLegacySettingModules(profile, order);
  const hidden = Array.isArray(obj.hiddenModules)
    ? obj.hiddenModules.filter(
        (m): m is WorkspaceModuleId =>
          isModuleId(m) && m !== "overview" && !isCollapsedLegacySettingModule(profile, m),
      )
    : [];
  const active = isModuleId(obj.activeModule)
    ? mapLegacySettingModule(profile, obj.activeModule)
    : profile.defaultModule;
  return {
    layout: {
      version: WORKSPACE_LAYOUT_VERSION,
      moduleOrder: collapsedOrder,
      hiddenModules: hidden,
      activeModule: active,
    },
    repaired: false,
  };
}

/**
 * 切换模块时保存布局：**只改 activeModule，保留 order/hidden**。
 * 历史缺陷：`switchModule` 传入固定 `"{}"`，把用户已有的 layoutJson 覆盖成空对象。
 */
export function withActiveModule(
  current: WorkspaceLayoutConfig,
  activeModule: WorkspaceModuleId,
): WorkspaceLayoutConfig {
  return { ...current, version: WORKSPACE_LAYOUT_VERSION, activeModule };
}

/**
 * 布局 → 实际渲染的模块清单：Profile 顺序为底，用户顺序覆盖，隐藏项剔除，
 * Profile 新增的模块自动追加（旧配置不会吞掉新导航）。
 */
export function resolveModuleOrder(
  profile: WorkspaceProfile,
  layout: WorkspaceLayoutConfig,
): WorkspaceModule[] {
  const base = profile.modules;
  const byId = new Map(base.map((m) => [m.id, m]));
  const ordered: WorkspaceModule[] = [];
  for (const id of layout.moduleOrder) {
    const m = byId.get(id);
    if (m && !ordered.some((x) => x.id === id)) ordered.push(m);
  }
  for (const m of base) {
    if (!ordered.some((x) => x.id === m.id)) ordered.push(m);
  }
  return ordered.filter((m) => !layout.hiddenModules.includes(m.id));
}

// ── 展示层导航分组（2026-11-20，小说）──────────────────────────────────
//
// 设计边界：
// - 分组只是「渲染时的归并」，不是业务模块；layout_json 仍保存模块 ID 数组，
//   旧布局（平铺 moduleOrder）不需要迁移；
// - 未声明 navGroups 的类型继续平铺导航，本组函数不会被调用；
// - 分组是否显示、默认子模块、回退目标全部由真实 layout 计算，不做猜测。

/** 该 Profile 是否声明了展示层分组（只有小说）。 */
export function hasNavGroups(profile: WorkspaceProfile): boolean {
  return Array.isArray(profile.navGroups) && profile.navGroups.length > 0;
}

/**
 * 模块所属分组（按声明查找，包含被隐藏的模块）。
 * 未声明分组或模块不在任何分组时返回 null。
 */
export function findNavGroup(
  profile: WorkspaceProfile,
  moduleId: WorkspaceModuleId,
): WorkspaceNavGroup | null {
  if (!profile.navGroups) return null;
  return profile.navGroups.find((group) => group.modules.includes(moduleId)) ?? null;
}

/**
 * 解析一级导航分组：
 * 1. 子模块按 `resolveModuleOrder` 的真实顺序排列（用户排序生效）；
 * 2. 隐藏模块剔除；
 * 3. 全部子模块被隐藏的分组不返回；
 * 4. 分组顺序 = 组内首个可见模块在 `moduleOrder` 中的位置。
 */
export function resolveNavGroups(
  profile: WorkspaceProfile,
  layout: WorkspaceLayoutConfig,
): WorkspaceNavGroupView[] {
  if (!profile.navGroups) return [];
  const visible = resolveModuleOrder(profile, layout);
  const position = new Map(visible.map((m, index) => [m.id, index]));
  const groups: WorkspaceNavGroupView[] = [];
  for (const group of profile.navGroups) {
    const modules = visible.filter((m) => group.modules.includes(m.id));
    if (modules.length === 0) continue;
    groups.push({
      id: group.id,
      label: group.label,
      modules,
      defaultModule: modules[0].id,
    });
  }
  groups.sort((a, b) => (position.get(a.modules[0].id) ?? 0) - (position.get(b.modules[0].id) ?? 0));
  return groups;
}

/**
 * 分组的有效默认模块：组内第一个可见模块；整组隐藏时返回 null。
 * 用于「用户隐藏了人物、保留世界观」时设定入口仍然落在世界观。
 */
export function resolveGroupDefaultModule(
  profile: WorkspaceProfile,
  layout: WorkspaceLayoutConfig,
  groupId: string,
): WorkspaceModuleId | null {
  const group = profile.navGroups?.find((item) => item.id === groupId);
  if (!group) return null;
  const visible = resolveModuleOrder(profile, layout);
  const first = visible.find((m) => group.modules.includes(m.id));
  return first?.id ?? null;
}

/**
 * 当前模块被隐藏后的安全回退目标：
 * 1. 当前模块仍可见 → 原样返回；
 * 2. 同组还有可见子模块 → 回退到组内第一个可见模块（设定/推进不会跳回概览）；
 * 3. 否则回退概览；概览不可用时取首个可见模块。
 */
export function resolveSafeActiveModule(
  profile: WorkspaceProfile,
  layout: WorkspaceLayoutConfig,
): WorkspaceModuleId {
  const visible = resolveModuleOrder(profile, layout);
  if (visible.some((m) => m.id === layout.activeModule)) return layout.activeModule;
  const group = findNavGroup(profile, layout.activeModule);
  if (group) {
    const sameGroup = visible.find((m) => group.modules.includes(m.id));
    if (sameGroup) return sameGroup.id;
  }
  if (visible.some((m) => m.id === "overview")) return "overview";
  return visible[0]?.id ?? "overview";
}
