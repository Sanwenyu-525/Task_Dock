//! 工作空间面板（胶囊内）。
//!
//! 工作空间是**项目级独立窗口**（`open_project_workspace_window`）。胶囊里做两件事：
//! 看最近项目（标题下补真实任务/阶段/能力缺口摘要）、点项目打开它的窗口；以及
//! 「新建项目」入口——胶囊不复制第二套创建表单，导航到完整工作台并自动打开既有
//! 新建项目弹层（`workspace + sub:"new-project"`，由工作台导航事务在成功后执行）。
//!
//! 数据：`projectHubListProjects()`（真实项目列表）。摘要只用返回的
//! `taskCount/completedTaskCount/phaseCount/capabilityGapCount`：没有阶段名/进度百分比
//! 就不显示，不推算「当前阶段」；字段缺失时回落到原有的类型 · 更新日期。
//! 刷新失败时保留已有项目行 + 顶部过期错误条；只有从未成功加载才显示错误空态。

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, FolderKanban, Plus, RefreshCw } from "lucide-react";
import {
  openProjectWorkspaceWindow,
  projectHubListProjects,
} from "../../lib/bridge";
import type { ProjectHubProjectSummary } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { EmptyState, PanelHead } from "./PanelKit";
import { openWorkbenchTarget } from "./actions";

/** 面板里最多列几个项目：按更新时间倒序，超过就滚动。 */
const MAX_PROJECTS = 5;

function formatDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 只用返回的真实计数字段拼摘要：缺失/0 的段省略，不写假 0 或推算进度。 */
function projectSummary(
  project: ProjectHubProjectSummary,
  t: ReturnType<typeof useLocale>["t"],
): string {
  const parts: string[] = [];
  if (typeof project.taskCount === "number" && project.taskCount > 0) {
    parts.push(
      t("capsule.workspace.taskSummary", {
        done: project.completedTaskCount ?? 0,
        total: project.taskCount,
      }),
    );
  }
  if (typeof project.phaseCount === "number" && project.phaseCount > 0) {
    parts.push(t("capsule.workspace.phaseSummary", { count: project.phaseCount }));
  }
  if (typeof project.capabilityGapCount === "number" && project.capabilityGapCount > 0) {
    parts.push(t("capsule.workspace.gapSummary", { count: project.capabilityGapCount }));
  }
  if (parts.length > 0) return parts.join(" · ");
  return t("capsule.workspace.projectMeta", {
    kind: project.kind,
    day: formatDay(project.updatedAt),
  });
}

export default function WorkspaceLite() {
  const { t } = useLocale();
  const [projects, setProjects] = useState<ProjectHubProjectSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await projectHubListProjects();
      setProjects(list);
    } catch (e) {
      // 已有成功列表时保留旧行，由顶部错误条提示过期重试
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const recent = useMemo(() => {
    const list = projects ?? [];
    return [...list]
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
      .slice(0, MAX_PROJECTS);
  }, [projects]);

  const openWindow = async (projectId?: string) => {
    if (opening !== null) return;
    setOpening(projectId ?? "all");
    setNotice(null);
    try {
      const res = await openProjectWorkspaceWindow({ projectId: projectId ?? null });
      // 后端如实回执：没打开就说没打开，不留「点了没反应」
      if (!res?.opened) setNotice(t("capsule.workspace.openFailed"));
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setOpening(null);
    }
  };

  const createProject = async () => {
    if (creating) return;
    setCreating(true);
    setNotice(null);
    try {
      // 导航事务成功后工作台自动打开既有新建项目弹层；失败/取消不宣称已打开
      const outcome = await openWorkbenchTarget({ tab: "workspace", sub: "new-project" });
      if (outcome?.status === "failed") {
        setNotice(outcome.error || t("capsule.workspace.createOpenFailed"));
      }
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setCreating(false);
    }
  };

  const firstLoadError = error !== null && projects === null;
  const staleError = error !== null && projects !== null;
  const sub = firstLoadError
    ? t("capsule.workspace.subError")
    : loading && projects === null
      ? t("capsule.workspace.loading")
      : t("capsule.workspace.sub", { count: projects?.length ?? 0 });
  const empty = !loading && !firstLoadError && recent.length === 0;

  return (
    <>
      <PanelHead
        title={t("capsule.workspace.title")}
        sub={sub}
        actions={
          <>
            <button
              type="button"
              className="cap-iconbtn"
              aria-label={t("capsule.workspace.newProject")}
              data-tip={t("capsule.workspace.newProject")}
              data-tip-placement="left"
              disabled={creating}
              onClick={() => void createProject()}
            >
              <Plus size={15} strokeWidth={2.1} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="cap-iconbtn"
              aria-label={t("capsule.workspace.refresh")}
              data-tip={t("capsule.workspace.refresh")}
              data-tip-placement="left"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </>
        }
      />

      <div className="cap-list cap-list--rows">
        {firstLoadError ? (
          <EmptyState
            icon={<FolderKanban size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.workspace.loadFailed")}
            tone="error"
            actionLabel={t("capsule.workspace.retry")}
            onAction={() => void load()}
          />
        ) : null}

        {staleError && (
          <div className="cap-item cap-error-row" role="alert">
            <span className="cap-error-text">{t("capsule.workspace.staleText")}</span>
            <button
              type="button"
              className="cap-mini"
              aria-label={t("capsule.workspace.retry")}
              disabled={loading}
              onClick={() => void load()}
            >
              {t("capsule.workspace.retry")}
            </button>
          </div>
        )}

        {empty ? (
          <EmptyState
            icon={<FolderKanban size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.workspace.empty")}
            actionLabel={t("capsule.workspace.newProject")}
            onAction={() => void createProject()}
          />
        ) : null}

        {recent.map((p) => {
          const summary = projectSummary(p, t);
          const metaTitle = `${p.description ? `${p.description} · ` : ""}${p.kind} · ${formatDay(p.updatedAt)} · ${summary}`;
          return (
            <button
              key={p.id}
              type="button"
              className="cap-file-row"
              title={metaTitle}
              aria-label={t("capsule.workspace.openProjectAria", { name: p.name })}
              disabled={opening !== null}
              onClick={() => void openWindow(p.id)}
            >
              <span className="cap-file-icon" aria-hidden="true">
                <FolderKanban size={15} strokeWidth={1.8} />
              </span>
              <span className="cap-file-text">
                <span className="cap-file-name">{p.name}</span>
                <span className="cap-file-path cap-ws-summary">{summary}</span>
              </span>
              <ArrowUpRight size={13} strokeWidth={1.9} className="cap-file-copy" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {notice ? (
        <p className="cap-file-notice" role="status" aria-live="polite">
          {notice}
        </p>
      ) : null}

      <div className="cap-foot">
        <span className="cap-foot-note">
          <FolderKanban size={12} strokeWidth={1.8} aria-hidden="true" />
          {empty ? t("capsule.workspace.footEmpty") : t("capsule.workspace.footNote")}
        </span>
        <button type="button" className="cap-link" onClick={() => void openWindow()}>
          {opening === "all" ? t("capsule.workspace.opening") : t("capsule.workspace.openWindow")}
          <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
