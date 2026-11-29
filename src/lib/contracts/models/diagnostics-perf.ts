//! 从 `models.ts` 拆出的性能诊断与事件保留契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface LatencyPercentiles {
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  max_ms: number;
  samples: number;
}

export interface PipelineDiag {
  running: boolean;
  submissions: number;
  events_received: number;
  events_processed: number;
  events_merged: number;
  events_sampled: number;
  overload_rejects: number;
  commit_failures: number;
  fallback_jobs: number;
  batches: number;
  queue_capacity: number;
  queue_depth_events: number;
  queue_depth_jobs: number;
  merge_buffer: number;
  last_batch_size: number;
  coalesce_ms: number;
  ingest_latency: LatencyPercentiles;
  db_write_latency: LatencyPercentiles;
  uptime_secs: number;
}

export interface PerformanceDiagnostics {
  enabled: boolean;
  generated_at?: string;
  pipeline?: PipelineDiag;
  http?: Record<string, number | string | null>;
  file_drop?: Record<string, number | string | null>;
  sqlite?: { pool_size: number; calls: number; avg_ms: number; slow_queries_100ms: number };
  retention?: Record<string, number | string | boolean | null>;
  hub?: { sources: number; sessions: number; runs: number; worst_state: string };
}

export interface RetentionReport {
  ran_at: string;
  cutoff: string | null;
  candidates: number;
  deleted: number;
  archived: number;
  archive_file: string | null;
  archive_error: string | null;
  prunable_remaining: number;
  protected_rows: number;
}

/**
 * 运行包的可核对身份（底部状态栏「包信息」与 AI/脚本读取同一份数据）。
 *
 * - `version` / `identifier` / `platform` 来自运行期包元信息；
 * - `build` 来自编译期注入：同版本号的不同构建靠 `commit` + `built_at_unix` 区分；
 * - 安装包产物、构建 ID、包含任务属于构建台账（`tmp/integration/builds/`），
 *   运行时不可得，故不在这里出现。
 */
export interface AppBuildInfo {
  name: string;
  version: string;
  identifier: string;
  /** `流程-架构`，如 `windows-x86_64`（std::env::consts 口径） */
  platform: string;
  build: {
    /** 短 commit；git 不可用时为 "unknown" */
    commit: string;
    /**
     * 40 位完整 commit（同一次 build.rs 采集）；旧版本包未注入该字段时为
     * undefined，前端必须显示「未知」，不得用运行期 git 现算冒充。
     */
    commit_full?: string;
    /** "true" | "false" | "unknown"：构建时工作树是否存在未提交改动 */
    dirty: string;
    /** Unix 秒的字符串形式；构建脚本没取到时为 "unknown" */
    built_at_unix: string;
    /** "debug" | "release" */
    profile: string;
    /** 当前运行的可执行文件路径 */
    exe: string;
  };
}

/** 当前运行环境的 Git 现场（实时读取，与安装包内的构建元数据相互独立）。 */
export type AppRuntimeGitStatus =
  | "ok"
  | "not_a_repo"
  | "git_unavailable"
  | "path_missing"
  | "not_applicable";

export interface AppRuntimeGitInfo {
  status: AppRuntimeGitStatus;
  /** 由 exe 向上找到的仓库根；not_applicable 时为 null。 */
  repoRoot: string | null;
  branch: string | null;
  detached: boolean;
  /** 40 位 HEAD；无仓库/git 不可用时为 null。 */
  headSha: string | null;
  /** 未提交改动行数（含未跟踪）；null = 未能统计，不得显示为 0。 */
  dirtyCount: number | null;
  /** 探测时间（ISO8601），用于说明这是「打开时的现场」。 */
  probedAt: string;
}

/**
 * 组内条目定位（`clipboard_group_item_position`）：返回条目在组内「图片序列」中的
 * 0-based 序位与组内容版本（revision 与 `clipboard_group_page` 完全一致）。
 * 组不存在时后端返回 NotFound；条目不在组内或不是图片时 `found=false`、`index=null`。
 * Lite 原图预览用它按图片 ID 恢复身份，组内容变化后不静默换成另一张图。
 */
export interface ClipboardGroupItemPosition {
  found: boolean;
  index: number | null;
  imageCount: number;
  totalCount: number;
  revision: string;
}
