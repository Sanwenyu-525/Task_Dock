//! 知识库分组、选择及文档索引统计。

import { Star } from "lucide-react";
import type {
  KnowledgeBase,
  KnowledgeStats,
} from "../../../lib/bridge";
import { OWNERSHIP_GROUPS, type OwnershipGroup, type Translator } from "./shared";

interface ProjectMeta {
  id: string;
  name: string;
}

interface KbNavColumnProps {
  t: Translator;
  bases: KnowledgeBase[];
  projects: ReadonlyArray<ProjectMeta>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** 由当前作用域列表聚合出的视图统计。 */
  viewStats: { docs: number; indexed: number; failed: number };
  /** 后端全局统计（无作用域参数），仅在显式「全局统计」标注下展示。 */
  globalStats: KnowledgeStats | null;
  loading: boolean;
  /** 列表加载失败；错误不得伪装成空库。 */
  error: string | null;
  onRetry: () => void;
  busy: boolean;
  activeProjectId: string | null;
  onToggleFavorite: (base: KnowledgeBase) => void;
  onRecover: (base: KnowledgeBase, target: "global" | "project") => void;
}

const GROUP_LABEL_KEY: Record<OwnershipGroup, "cap.kb.nav.group.global" | "cap.kb.nav.group.project" | "cap.kb.nav.group.workspace" | "cap.kb.nav.group.unowned"> = {
  global: "cap.kb.nav.group.global",
  project: "cap.kb.nav.group.project",
  workspaceLegacy: "cap.kb.nav.group.workspace",
  unowned: "cap.kb.nav.group.unowned",
};

export default function KbNavColumn({
  t,
  bases,
  projects,
  selectedId,
  onSelect,
  viewStats,
  globalStats,
  loading,
  error,
  onRetry,
  busy,
  activeProjectId,
  onToggleFavorite,
  onRecover,
}: KbNavColumnProps) {
  const projectName = (id: string | null): string | null =>
    projects.find((project) => project.id === id)?.name ?? null;

  const grouped = OWNERSHIP_GROUPS.map((group) => ({
    group,
    items: bases.filter((base) => base.ownership === group),
  }));

  return (
    <div className="cap-col kb-nav">
      <div className="cap-col-head">{t("cap.kb.nav.title")}</div>
      {loading && bases.length > 0 ? (
        <div className="kb-nav-refresh" role="status">
          {t("cap.kb.refreshing")}
        </div>
      ) : null}

      {error && bases.length > 0 ? (
        <div className="kb-nav-error" role="alert">
          <span className="cap-ellipsis" title={error}>
            {t("cap.kb.loadError")}
          </span>
          <button type="button" className="btn xs" onClick={onRetry}>
            {t("common.retry")}
          </button>
        </div>
      ) : null}

      <div className="cap-list">
        {grouped.map(({ group, items }) => {
          if (items.length === 0) return null;
          return (
            <div key={group} className="kb-nav-group">
              <div className="kb-nav-group-title">{t(GROUP_LABEL_KEY[group])}</div>
              {items.map((base) => {
                const active = base.id === selectedId;
                return (
                  <div key={base.id} className={`kb-nav-item${active ? " active" : ""}`}>
                    <button
                      type="button"
                      className="kb-nav-select"
                      aria-pressed={active}
                      onClick={() => onSelect(base.id)}
                    >
                      <span className="cap-list-title">
                        <span className="cap-ellipsis">{base.name}</span>
                      </span>
                      <span className="cap-list-meta">
                        {base.ownership === "project" || base.ownership === "workspaceLegacy"
                          ? projectName(base.projectId ?? base.workspaceId) ?? "—"
                          : null}
                      </span>
                      <span className="cap-list-meta">
                        {t("cap.kb.nav.counts", {
                          docs: base.docCount,
                          indexed: base.indexedCount,
                          failed: base.failedCount,
                        })}
                      </span>
                    </button>
                    <div className="kb-nav-actions">
                      <button
                        type="button"
                        className="icon-btn sm kb-favorite-button"
                        aria-label={
                          base.favorite ? t("cap.kb.favorite.remove") : t("cap.kb.favorite.add")
                        }
                        aria-pressed={base.favorite}
                        data-tip={
                          base.favorite ? t("cap.kb.favorite.remove") : t("cap.kb.favorite.add")
                        }
                        disabled={busy}
                        onClick={() => onToggleFavorite(base)}
                      >
                        <Star size={12} fill={base.favorite ? "currentColor" : "none"} />
                      </button>
                    </div>
                    {base.ownership === "unowned" ? (
                      <div className="kb-nav-recover">
                        <button
                          type="button"
                          className="btn xs"
                          disabled={busy}
                          onClick={() => onRecover(base, "global")}
                        >
                          {t("cap.kb.owner.toGlobal")}
                        </button>
                        {activeProjectId ? (
                          <button
                            type="button"
                            className="btn xs"
                            disabled={busy}
                            onClick={() => onRecover(base, "project")}
                          >
                            {t("cap.kb.owner.toProject")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      <div className="kb-nav-stats" role="status" aria-busy={loading}>
        <div className="kb-stat-line">
          <span className="cap-muted">{t("cap.kb.nav.viewStats")}</span>
          <strong>
            {t("cap.kb.nav.counts", {
              docs: viewStats.docs,
              indexed: viewStats.indexed,
              failed: viewStats.failed,
            })}
          </strong>
        </div>
        <div className="kb-stat-line">
          <span className="cap-muted">{t("cap.kb.nav.globalStats")}</span>
          <span className="cap-muted">
            {globalStats
              ? t("cap.kb.nav.counts", {
                  docs: globalStats.docCount,
                  indexed: globalStats.indexedCount,
                  failed: globalStats.failedCount,
                })
              : "—"}
          </span>
        </div>
      </div>
    </div>
  );
}
