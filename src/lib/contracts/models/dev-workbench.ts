//! 从 `models.ts` 拆出的开发现场、任务交接与验收工作台契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

/** 开发项目：本地代码仓库目录的元数据。`exists` 由后端保存/读取时校验目录。 */
export interface DevProject {
  id: string;
  name: string;
  rootPath: string;
  note: string;
  createdAt: string;
  updatedAt: string;
  /** false = 目录已不存在：前端显示失效徽标，不自动删除。 */
  exists: boolean;
}

/** dev_project_probe 的 Git 摘要状态：非 ok 时其余字段为空值，前端按状态降级展示。 */
export type DevGitStatus = "ok" | "not_a_repo" | "git_unavailable" | "path_missing";

/** 只读 Git 现场摘要：分支 / 未提交数 / worktree 标记。不读取任何文件内容。 */
export interface DevGitInfo {
  status: DevGitStatus;
  branch: string | null;
  detached: boolean;
  isWorktree: boolean;
  mainRepoPath: string | null;
  headSha: string | null;
  /** null = 未能统计（如 git 不可用），前端不得显示为 0。 */
  dirtyCount: number | null;
  probedAt: string;
}

/** 任务交接包的一个历史版本（追加式：只新增版本，不覆盖旧版）。 */
export interface DevHandoffPack {
  id: string;
  /** null = 无当前任务的草稿交接包。 */
  taskId: string | null;
  title: string;
  version: number;
  contentMd: string;
  /** 保存时的来源清单（JSON 字符串），用于回溯预填依据。 */
  sourceSummary: string;
  /** 保存时的敏感扫描结论摘要（非命中原文）。 */
  secretScan: string;
  createdAt: string;
  /** v50：该交接包要交给哪个 Agent 会话执行（与 task_agent_links 同一身份口径）。 */
  agentSourceId: string | null;
  agentSessionExternalId: string | null;
  /** 读时派生：会话标题；会话被删除时为 null。 */
  agentSessionTitle: string | null;
  /** 读时派生：该会话当前是否仍存在。 */
  agentSessionAvailable: boolean;
}

/** 验收记录：追加式历史，无更新/删除入口。 */
export interface DevAcceptanceRecord {
  id: string;
  subjectKind: "task" | "planning_feature";
  subjectId: string;
  verdict: "pass" | "fail" | "blocked" | "not_verified";
  summary: string;
  /** 证据描述数组（只存用户登记的元数据描述，不存正文/截图本体）。 */
  evidence: string[];
  createdAt: string;
  /** v50：本记录针对的 Agent 轮次（人工登记时可选标注；历史记录为 null）。 */
  agentSourceId: string | null;
  agentSessionExternalId: string | null;
  agentRunExternalId: string | null;
}

/**
 * 「Agent 已完成、可人工验收」的轮次候选（后端只读派生，不落库、不自动通过）。
 * 已登记过验收的轮次仍会返回，并带 accepted* 字段。
 */
export interface DevAgentRunCandidate {
  sourceId: string;
  sessionExternalId: string;
  /** agent_sessions 行 ID（供按会话继续查轮次）。 */
  sessionId: string;
  sessionTitle: string;
  sessionStatus: string;
  /** user = 手工关联；auto = 导航目标影子关联；handoff = 由交接包绑定的会话。 */
  linkOrigin: "user" | "auto" | "handoff" | string;
  runExternalId: string;
  runTaskTitle: string | null;
  runStatus: string;
  endedAt: string | null;
  updatedAt: string;
  acceptedRecordId: string | null;
  acceptedVerdict: "pass" | "fail" | "blocked" | "not_verified" | null;
  acceptedAt: string | null;
}

/** 敏感扫描命中：只给类型与位置（第几段文本第几行），绝不回传原文。 */
export interface SecretFinding {
  /** 命中的第几段输入文本（0 起）。 */
  textIndex: number;
  /** 命中行号（1 起，按该段文本计）。 */
  line: number;
  /** 命中的敏感模式类型（如 token / password）。 */
  kind: string;
}
