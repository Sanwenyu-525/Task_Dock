//! 左栏：知识库作用域导航。
//!
//! - 作用域（全部 / 全局 / 当前项目 / 未归属）切换即下推后端查询，不做前端过滤；
//! - 每个知识库显示文档数、已索引、失败数；统计口径与当前作用域一致；
//! - 全局统计单独标注，不与当前视图口径混用。

import { FilePlus2, Plus, Star } from "lucide-react";
import { EmptyState } from "../../ui";
import type {
  KnowledgeBase,
  KnowledgeListScope,
  KnowledgeStats,
} from "../../../lib/bridge";
import { OWNERSHIP_GROUPS, type OwnershipGroup, type Translator } from "./shared";

interface ProjectMeta {
  id: string;
  name: string;
}

interface KbNavColumnProps {
  t: Translator;
  scope: KnowledgeListScope;
  onScopeChange: (scope: KnowledgeListScope) => void;
  bases: KnowledgeBase[];
  projects: ReadonlyArray<ProjectMeta>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** 由当前作用域列表聚合出的视图统计。 */
  viewStats: { docs: number; indexed: number; failed: number };
  /** 后端全局统计（无作用域参数），仅在显式「全局统计」标注下展示。 */
  globalStats: KnowledgeStats | null;
  loading: boolean;
  busy: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  activeProjectId: string | null;
  onToggleFavorite: (base: KnowledgeBase) => void;
  onRecover: (base: KnowledgeBase, target: "global" | "project") => void;
  onNewKb: () => void;
}

const GROUP_LABEL_KEY: Record<OwnershipGroup, "cap.kb.nav.group.global" | "cap.kb.nav.group.project" | "cap.kb.nav.group.workspace" | "cap.kb.nav.group.unowned"> = {
  global: "cap.kb.nav.group.global",
  project: "cap.kb.nav.group.project",
  workspaceLegacy: "cap.kb.nav.group.workspace",
  unowned: "cap.kb.nav.group.unowned",
};

export default function KbNavColumn({
  t,
  scope,
  onScopeChange,
  bases,
  projects,
  selectedId,
  onSelect,
  viewStats,
  globalStats,
  loading,
  busy,
  collapsed,
  onToggleCollapse,
  activeProjectId,
  onToggleFavorite,
  onRecover,
  onNewKb,
}: KbNavColumnProps) {
  const projectName = (id: string | null): string | null =>
    projects.find((project) => project.id === id)?.name ?? null;

  const grouped = OWNERSHIP_GROUPS.map((group) => ({
    group,
    items: bases.filter((base) => base.ownership === group),
  }));

  const scopeChips: Array<{ value: KnowledgeListScope; label: string; disabled?: boolean; hint?: string }> = [
    { value: "all", label: t("cap.kb.scope.all") },
    { value: "global", label: t("cap.kb.scope.global") },
    {
      value: "project",
      label: t("cap.kb.scope.project"),
      disabled: !activeProjectId,
      hint: activeProjectId ? undefined : t("cap.kb.scope.projectNone"),
    },
    { value: "unowned", label: t("cap.kb.scope.unowned") },
  ];

  return (
    <div className={`cap-col kb-nav${collapsed ? " collapsed" : ""}`}>
      <div className="cap-col-head">
        <span>{t("cap.kb.nav.title")}</span>
        <span className="cap-inline">
          <button
            type="button"
            className="icon-btn sm"
            aria-label={t("cap.kb.new")}
            title={t("cap.kb.new")}
            onClick={onNewKb}
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label={collapsed ? t("cap.kb.expand") : t("cap.kb.collapse")}
            onClick={onToggleCollapse}
          >
            {collapsed ? "›" : "‹"}
          </button>
        </span>
      </div>

      <div className="kb-nav-stats" role="status">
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

      <div className="cap-scope-chips" role="group" aria-label={t("cap.kb.scopeLabel")}>
        {scopeChips.map((chip) => (
          <button
            key={chip.value}
            type="button"
            className={`btn xs${scope === chip.value ? " primary" : ""}`}
            aria-pressed={scope === chip.value}
            disabled={chip.disabled}
            title={chip.hint}
            onClick={() => onScopeChange(chip.value)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      <div className="cap-list">
        {grouped.map(({ group, items }) => {
          if (items.length === 0) return null;
          return (
            <div key={group} className="kb-nav-group">
              <div className="kb-nav-group-title">{t(GROUP_LABEL_KEY[group])}</div>
              {items.map((base) => (
                <button
                  key={base.id}
                  type="button"
                  className={`cap-list-item${base.id === selectedId ? " active" : ""}`}
                  onClick={() => onSelect(base.id)}
                >
                  <span className="cap-list-title">
                    <Star
                      size={12}
                      fill={base.favorite ? "currentColor" : "none"}
                      aria-hidden="true"
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleFavorite(base);
                      }}
                    />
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
                  {base.ownership === "unowned" ? (
                    <span className="kb-nav-recover">
                      <button
                        type="button"
                        className="btn xs"
                        disabled={busy}
                        onClick={(event) => {
                          event.stopPropagation();
                          onRecover(base, "global");
                        }}
                      >
                        {t("cap.kb.owner.toGlobal")}
                      </button>
                      {activeProjectId ? (
                        <button
                          type="button"
                          className="btn xs"
                          disabled={busy}
                          onClick={(event) => {
                            event.stopPropagation();
                            onRecover(base, "project");
                          }}
                        >
                          {t("cap.kb.owner.toProject")}
                        </button>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          );
        })}
      </div>

      {!loading && bases.length === 0 ? (
        <EmptyState
          title={t("cap.kb.empty")}
          hint={t("cap.kb.emptyHint")}
          icon={<FilePlus2 size={18} />}
          action={
            <button type="button" className="btn sm primary" onClick={onNewKb}>
              {t("cap.kb.new")}
            </button>
          }
        />
      ) : null}
    </div>
  );
}
