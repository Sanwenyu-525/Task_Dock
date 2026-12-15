//! 工作空间面板（胶囊内）。
//!
//! 工作空间是**项目级独立窗口**（`open_project_workspace_window`）。胶囊里能做的
//! 只有两件事：看最近项目、点一个直接开它的窗口。项目的创建/编辑留在项目中心，
//! 这里不提供第二套表单。
//!
//! 数据：`projectHubListProjects()`（真实项目列表）。读取失败显示错误态 + 重试，
//! 不把失败渲染成「还没有项目」。

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, FolderKanban, RefreshCw } from "lucide-react";
import {
  openProjectWorkspaceWindow,
  projectHubListProjects,
} from "../../lib/bridge";
import type { ProjectHubProjectSummary } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { EmptyState, PanelHead } from "./PanelKit";

/** 面板里最多列几个项目：按更新时间倒序，超过就滚动。 */
const MAX_PROJECTS = 5;

function formatDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function WorkspaceLite() {
  const { t } = useLocale();
  const [projects, setProjects] = useState<ProjectHubProjectSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await projectHubListProjects();
      setProjects(list);
    } catch (e) {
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

  const sub = error
    ? t("capsule.workspace.subError")
    : loading
      ? t("capsule.workspace.loading")
      : t("capsule.workspace.sub", { count: projects?.length ?? 0 });

  const empty = !loading && !error && recent.length === 0;

  return (
    <>
      <PanelHead
        title={t("capsule.workspace.title")}
        sub={sub}
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={t("capsule.workspace.refresh")}
            data-tip={t("capsule.workspace.refresh")}
            data-tip-placement="left"
            onClick={() => void load()}
          >
            <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
          </button>
        }
      />

      <div className="cap-list cap-list--rows">
        {error ? (
          <EmptyState
            icon={<FolderKanban size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.workspace.loadFailed")}
            tone="error"
            actionLabel={t("capsule.workspace.retry")}
            onAction={() => void load()}
          />
        ) : null}

        {empty ? (
          <EmptyState
            icon={<FolderKanban size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.workspace.empty")}
            actionLabel={t("capsule.workspace.openWindow")}
            onAction={() => void openWindow()}
          />
        ) : null}

        {recent.map((p) => (
          <button
            key={p.id}
            type="button"
            className="cap-file-row"
            title={p.description || p.name}
            aria-label={t("capsule.workspace.openProjectAria", { name: p.name })}
            disabled={opening !== null}
            onClick={() => void openWindow(p.id)}
          >
            <span className="cap-file-icon" aria-hidden="true">
              <FolderKanban size={15} strokeWidth={1.8} />
            </span>
            <span className="cap-file-text">
              <span className="cap-file-name">{p.name}</span>
              <span className="cap-file-path">
                {t("capsule.workspace.projectMeta", { kind: p.kind, day: formatDay(p.updatedAt) })}
              </span>
            </span>
            <ArrowUpRight size={13} strokeWidth={1.9} className="cap-file-copy" aria-hidden="true" />
          </button>
        ))}
      </div>

      {notice ? (
        <p className="cap-file-notice" role="status" aria-live="polite">
          {notice}
        </p>
      ) : null}

      {!empty ? (
        <div className="cap-foot">
          <span className="cap-foot-note">
            <FolderKanban size={12} strokeWidth={1.8} aria-hidden="true" />
            {t("capsule.workspace.footNote")}
          </span>
          <button type="button" className="cap-link" onClick={() => void openWindow()}>
            {opening === "all" ? t("capsule.workspace.opening") : t("capsule.workspace.openWindow")}
            <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </>
  );
}