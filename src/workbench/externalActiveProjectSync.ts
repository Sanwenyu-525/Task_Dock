//! CLI 等外部入口提交项目操作后，工作台把「外部写入的活跃项目」同步到当前选择。
//!
//! 工作台自己切换项目时同时更新本地 state 与活跃项目设置；但本机 CLI 直接写库，
//! 不会经过 Tauri 事件。外部操作同步发现新的 committed 项目操作时调用本模块：
//! 1. 重读项目列表（新项目才可能出现在选择器里）；
//! 2. 重读设置（拿到 CLI 写入的 `workspace_active_project`）；
//! 3. 仅当活跃项目确实存在、且与当前已选不同，才走 `selectProject` 的既有草稿守卫与落库。
//!
//! 纯编排依赖全部由调用方注入，便于单测；不直接读写 store 或 IPC。

export interface ExternalActiveProjectSyncDeps {
  /** 当前工作台已选项目 ID（null = 尚未选择）。 */
  selectedId: string | null;
  /** 重读权威项目列表；失败时返回空数组（既有 refreshProjects 行为）。 */
  refreshProjects: () => Promise<readonly { id: string }[]>;
  /** 重读设置；失败时 reject，由本模块放弃本轮同步。 */
  reloadSettings: () => Promise<void>;
  /** 读取刚重读到的活跃项目 ID（空串 = 未设置）。 */
  getActiveProjectId: () => string;
  /** 工作台既有项目切换入口（含脏稿守卫、活跃项目写入与布局记录）。 */
  selectProject: (projectId: string) => Promise<boolean>;
  /** 重读期间是否出现了更新的显式项目意图（例如导航提交）；过期则放弃本轮采纳。 */
  isStale?: () => boolean;
}

/** 返回本次实际采纳的活跃项目 ID；无需切换或切换被拒绝时返回 null。 */
export async function adoptExternalActiveProject(
  deps: ExternalActiveProjectSyncDeps,
): Promise<string | null> {
  const projects = await deps.refreshProjects();
  try {
    await deps.reloadSettings();
  } catch {
    return null;
  }
  const active = deps.getActiveProjectId().trim();
  if (deps.isStale?.()) return null;
  if (!active || active === deps.selectedId) return null;
  if (!projects.some((project) => project.id === active)) return null;
  const applied = await deps.selectProject(active);
  return applied ? active : null;
}