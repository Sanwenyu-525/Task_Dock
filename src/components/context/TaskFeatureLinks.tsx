import { useCallback, useState } from "react";
import { Select } from "../ui";
import { workspaceProjectList, projectHubGetProject, PLANNING_FEATURE_STATUS_LABELS,
  type WorkspaceProject, type PlanningFeatureStatus } from "../../lib/bridge";
import { listTaskFeatureLinks, relationLabel, type TaskFeatureLink } from "../../lib/featureTaskLinks";
import { openPlanningFeature } from "../../workspace/featureTaskNavigation";
import { useFeatureTaskQuery } from "../../hooks/useFeatureTaskQuery";
import { useOptionalProjectContext } from "../../workbench/ProjectContext";
import { errorMessage } from "../../lib/errors";
import "../roadmap/feature-task-links.css";

/** A global task doesn't inherit whichever unrelated project happens to be selected. */
export function TaskFeatureLinks({ taskId, workspaceProjectId, projectName, onNavigate, recovery = false }: {
  taskId: string; workspaceProjectId?: string; projectName?: string;
  onNavigate?: () => void; recovery?: boolean;
}) {
  return <div className="feature-task-trace" aria-label="关联功能">
    <h4>关联功能</h4>
    {workspaceProjectId ? <ScopedTaskFeatureLinks key={JSON.stringify([taskId, workspaceProjectId])}
      {...{ workspaceProjectId, projectName, taskId, onNavigate, recovery }} /> :
      <TaskProjectChooser key={taskId} {...{ taskId, onNavigate }} />}
  </div>;
}

function TaskProjectChooser({ taskId, onNavigate }: { taskId: string; onNavigate?: () => void }) {
  const load = useCallback(async () => (await workspaceProjectList()).projects, []);
  const { query, reload } = useFeatureTaskQuery<WorkspaceProject>(taskId, load);
  const [selected, setSelected] = useState("");
  const root = query.rows.find((project) => project.id === selected);
  return <>
    {query.kind === "loading" && <p role="status">正在读取可选项目…</p>}
    {query.kind === "error" && <p role="alert">读取项目失败：{query.message} <button className="btn sm" onClick={reload}>重试</button></p>}
    {query.kind === "ready" && query.rows.length === 0 && <p>没有可以查询的项目。</p>}
    {query.kind === "ready" && query.rows.length > 0 && <Select ariaLabel="选择关联功能项目"
      value={selected} onChange={setSelected} placeholder="先选择项目"
      options={query.rows.map((project) => ({ value: project.id, label: project.name }))} />}
    {root && <ScopedTaskFeatureLinks key={root.id} taskId={taskId} workspaceProjectId={root.id}
      projectName={root.name} onNavigate={onNavigate} recovery={false} />}
  </>;
}

function ScopedTaskFeatureLinks({ taskId, workspaceProjectId, projectName, onNavigate, recovery }: {
  taskId: string; workspaceProjectId: string; projectName?: string;
  onNavigate?: () => void; recovery: boolean;
}) {
  const projectContext = useOptionalProjectContext();
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const [navigationBusy, setNavigationBusy] = useState(false);
  const load = useCallback(async () => {
    let name = projectName;
    if (!recovery) {
      const snapshot = await projectHubGetProject(workspaceProjectId);
      if (snapshot.project.id !== workspaceProjectId) throw new Error("项目作用域与任务查询不匹配");
      name = snapshot.project.name;
      if (!snapshot.tasks.some((task) => task.id === taskId)) {
        return [{ name, member: false, links: [] as TaskFeatureLink[] }];
      }
    }
    const links = await listTaskFeatureLinks(workspaceProjectId, taskId);
    return [{ name, member: true, links }];
  }, [taskId, workspaceProjectId, projectName, recovery]);
  const { query, reload } = useFeatureTaskQuery(JSON.stringify([workspaceProjectId, taskId]), load);
  const result = query.rows[0];
  const actualName = result?.name ?? projectName;

  async function open(link: TaskFeatureLink) {
    setNavigationBusy(true);
    setNavigationError(null);
    try {
      const selectRoot = projectContext ? async (rootId: string) => {
        // The drawer reads fresh project membership independently of the shell cache.
        // Refresh before selecting a new root that the shell cannot yet render.
        if (!projectContext.projects.some((project) => project.id === rootId)) {
          const refreshed = await projectContext.refreshProjects();
          if (!refreshed.some((project) => project.id === rootId)) return false;
        }
        return projectContext.selectProject(rootId);
      } : undefined;
      const opened = await openPlanningFeature({
        workspaceProjectId, featureId: link.feature_id, planId: link.project_id,
      }, selectRoot, onNavigate);
      if (!opened) setNavigationError("未打开功能，当前操作已保留。");
    } catch (cause) {
      setNavigationError(errorMessage(cause));
    } finally {
      setNavigationBusy(false);
    }
  }
  return <>
    {actualName && <p>当前项目：{actualName}</p>}
    {query.kind === "loading" && <p role="status">正在读取关联功能…</p>}
    {query.kind === "error" && <p role="alert">读取失败：{query.message} <button className="btn sm" onClick={reload}>重试</button></p>}
    {query.kind === "ready" && result && (result.links.length ? <ul className="feature-task-trace-list">
      {result.links.map((link) => <li key={link.id}>
        <button className="btn sm feature-task-trace-title" disabled={navigationBusy} type="button"
          onClick={() => void open(link)} aria-label={`打开功能详情：${link.feature_title}`}>{link.feature_title}</button>
        <span>{link.project_name} · {PLANNING_FEATURE_STATUS_LABELS[link.feature_status as PlanningFeatureStatus] ?? link.feature_status} · {link.feature_priority} · {relationLabel(link.relation)}</span>
      </li>)}
    </ul> : <p>{!result.member ? "此任务不属于所选项目。请重新选择，或先通过任务关联建立归属。" : "此项目暂无关联功能。"}</p>)}
    {navigationError && <p role="alert">{navigationError}</p>}
  </>;
}

