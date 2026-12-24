//! 工作空间面板（胶囊内）。
//!
//! 工作空间是**项目级独立窗口**（`open_project_workspace_window`）。胶囊里不再只是
//! 「点一下开窗」的跳板，而是分两层：
//!
//! 1. 列表层：全部项目（按更新时间倒序、可滚动），每行给出真实任务进度与计数摘要；
//!    行主体进「项目速览」，行尾按钮仍是一键开窗（原来的快路径保留）。
//! 2. 速览层（`WorkspaceLite.Detail`）：任务/阶段进度、待我验收的交付物（可当场
//!    通过 / 驳回）、最近动态；底栏把「打开工作空间」作为离开胶囊的出口。
//!
//! 数据：`projectHubListProjects()`（真实项目列表）+ `projectHubGetProject()`（速览）。
//! 摘要只用返回的 `taskCount/completedTaskCount/phaseCount/capabilityGapCount`：
//! 没有阶段名/进度百分比就不显示，不推算「当前阶段」；字段缺失时回落到
//! 类型 · 更新日期。刷新失败时保留已有项目行 + 顶部过期错误条；只有从未成功
//! 加载才显示错误空态。
//!
//! 「新建项目」仍走导航事务到完整工作台并自动打开既有新建项目弹层
//! （`workspace + sub:"new-project"`）：胶囊不复制第二套创建表单。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { projectSummary, taskProgress } from "./WorkspaceLite.shared";
import WorkspaceDetail from "./WorkspaceLite.Detail";

/** 返回列表前留给返回箭头描线收回动画的时长（与 .cap-ws-back-draw-out 对齐）。 */
const BACK_LEAVE_MS = 180;

export default function WorkspaceLite() {
  const { t } = useLocale();
  const [projects, setProjects] = useState<ProjectHubProjectSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** 当前打开速览的项目 ID；null = 列表层。 */
  const [detailId, setDetailId] = useState<string | null>(null);
  /** 返回列表过渡中：先让返回箭头播完离场动画，再真正切回列表。 */
  const [leavingDetail, setLeavingDetail] = useState(false);
  const backTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (backTimer.current !== null) window.clearTimeout(backTimer.current);
    };
  }, []);

  const openDetail = (id: string) => {
    if (backTimer.current !== null) {
      window.clearTimeout(backTimer.current);
      backTimer.current = null;
    }
    setLeavingDetail(false);
    setDetailId(id);
  };

  const closeDetail = () => {
    if (leavingDetail) return;
    setLeavingDetail(true);
    backTimer.current = window.setTimeout(() => {
      backTimer.current = null;
      setDetailId(null);
      setLeavingDetail(false);
    }, BACK_LEAVE_MS);
  };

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

  // 全部项目都列出来：胶囊是找项目的地方，截断到 5 个会让后面的项目在胶囊里消失
  // （列表区自己滚动，不跟面板抢高度）。
  const ordered = useMemo(
    () =>
      [...(projects ?? [])].sort((a, b) =>
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
      ),
    [projects],
  );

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

  const detailProject = detailId
    ? (ordered.find((p) => p.id === detailId) ?? null)
    : null;

  if (detailProject) {
    return (
      <WorkspaceDetail project={detailProject} leaving={leavingDetail} onBack={closeDetail} />
    );
  }

  const firstLoadError = error !== null && projects === null;
  const staleError = error !== null && projects !== null;
  const sub = firstLoadError
    ? t("capsule.workspace.subError")
    : loading && projects === null
      ? t("capsule.workspace.loading")
      : t("capsule.workspace.sub", { count: projects?.length ?? 0 });
  const empty = !loading && !firstLoadError && ordered.length === 0;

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

      <div className="cap-list cap-ws-list">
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

        {ordered.map((p) => {
          const summary = projectSummary(p, t);
          const progress = taskProgress(p);
          const metaTitle = `${p.description ? `${p.description} · ` : ""}${p.kind} · ${summary}`;
          return (
            <div className="cap-card cap-ws-item" key={p.id}>
              <button
                type="button"
                className="cap-file-row cap-ws-main"
                data-tip={metaTitle}
                data-tip-full=""
                aria-label={t("capsule.workspace.openRowAria", { name: p.name })}
                onClick={() => openDetail(p.id)}
              >
                <span className="cap-file-icon" aria-hidden="true">
                  <FolderKanban size={15} strokeWidth={1.8} />
                </span>
                <span className="cap-file-text">
                  <span className="cap-file-name">{p.name}</span>
                  <span className="cap-file-path cap-ws-meta">
                    <span className="cap-ws-meta-text">{summary}</span>
                    {/* 进度条排在文案右侧：每行文案都从同一 x 起排，不因「有没有任务」左右跳 */}
                    {progress ? (
                      <span className="cap-ws-bar" aria-hidden="true">
                        <i style={{ width: `${progress.pct}%` }} />
                      </span>
                    ) : null}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="cap-mini is-icon cap-ws-trail"
                aria-label={t("capsule.workspace.openProjectAria", { name: p.name })}
                data-tip={t("capsule.workspace.openWindow")}
                data-tip-placement="left"
                disabled={opening !== null}
                onClick={() => void openWindow(p.id)}
              >
                <ArrowUpRight size={13} strokeWidth={1.9} aria-hidden="true" />
              </button>
            </div>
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