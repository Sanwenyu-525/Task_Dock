//! 装配预览面板（右栏）：调用真实后端装配，展示 profile/项目身份、分节、来源、
//! 预算占用、截断提示与被排除资源及逐条原因。
//!
//! 本面板只做预览展示，不自行拼装上下文；Agent 实际权限以 agent_access 为准。

import { AlertTriangle, FileSearch } from "lucide-react";
import { EmptyState, StatusBadge } from "../../ui";
import type { CapabilityAssemblyPreview } from "../../../lib/bridge";
import type { Translator } from "./shared";

export interface AssemblyPreviewPanelProps {
  t: Translator;
  preview: CapabilityAssemblyPreview | null;
  loading: boolean;
  error: string | null;
  query?: string;
  maxChars?: string;
  taskTitle?: string;
  projectName: string | null;
  onQueryChange?: (value: string) => void;
  onMaxCharsChange?: (value: string) => void;
  onRun: () => void;
}

export default function AssemblyPreviewPanel({
  t,
  preview,
  loading,
  error,
  query = "",
  maxChars = "4000",
  taskTitle,
  projectName,
  onQueryChange,
  onMaxCharsChange,
  onRun,
}: AssemblyPreviewPanelProps) {
  return (
    <div className="cap-detail ctx-preview">
      <div className="cap-card">
        <div className="cap-card-title">{t(taskTitle === undefined ? "cap.ctx.previewTitle" : "cap.ctx.taskPreviewTitle")}</div>
        {taskTitle === undefined ? <div className="cap-form ctx-preview-fields">
          <label>
            {t("cap.ctx.queryLabel")}
            <input
              className="ws-input"
              value={query}
              placeholder={t("cap.ctx.queryPlaceholder")}
              aria-label={t("cap.ctx.queryPlaceholder")}
              onChange={(event) => onQueryChange?.(event.target.value)}
            />
          </label>
          <label>
            {t("cap.ctx.budgetTitle")}
            <input
              className="ws-input"
              type="number"
              min={200}
              max={40000}
              value={maxChars}
              aria-label={t("cap.ctx.budget")}
              onChange={(event) => onMaxCharsChange?.(event.target.value)}
            />
          </label>
          <button type="button" className="btn sm" disabled={loading} onClick={onRun}>
            {t("cap.ctx.previewRun")}
          </button>
        </div> : (
          <div className="cap-sources">
            <span className="cap-list-title">{t("cap.ctx.taskPreviewTask", { task: taskTitle })}</span>
            <p className="cap-muted">{t("cap.ctx.taskPreviewHint")}</p>
            <button type="button" className="btn sm" disabled={loading} onClick={onRun}>
              {t("cap.ctx.previewRun")}
            </button>
          </div>
        )}
      </div>

      {loading ? <p className="cap-muted">{t("cap.ctx.previewLoading")}</p> : null}
      {error ? (
        <div className="cap-warning" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      {!loading && !error && !preview ? (
        <EmptyState
          title={t("cap.ctx.previewEmpty")}
          icon={<FileSearch size={18} />}
          size="sm"
        />
      ) : null}

      {preview ? (
        <>
          <div className="cap-card">
            <div className="cap-sources">
              {taskTitle !== undefined && preview.profileSource ? (
                <span className="cap-list-title" role="status">
                  {t("cap.ctx.profileSource", { source: t(`cap.ctx.profileSource.${preview.profileSource}`) })}
                </span>
              ) : null}
              <span className="cap-muted">{t("cap.ctx.previewProfile", { name: preview.profileName || "—" })}</span>
              <span className="cap-muted">
                {preview.projectId && projectName
                  ? t("cap.ctx.previewProject", { project: projectName })
                  : t("cap.ctx.previewNoProject")}
              </span>
            </div>
          </div>

          <div className="cap-card">
            <div className="cap-card-title">
              <span>{t("cap.ctx.budgetTitle")}</span>
              <span className="cap-muted">
                {t("cap.ctx.budgetUsed", {
                  used: preview.budget.usedChars,
                  max: preview.budget.maxChars,
                })}
              </span>
            </div>
            <meter
              className="ctx-budget-meter"
              aria-label={t("cap.ctx.budgetTitle")}
              min={0}
              max={preview.budget.maxChars}
              value={preview.budget.usedChars}
            />
            {preview.budget.truncated ? (
              <StatusBadge tone="warning" size="sm">
                <AlertTriangle size={10} aria-hidden="true" /> {t("cap.ctx.budgetTruncated")}
              </StatusBadge>
            ) : null}
            <div className="cap-sources">
              {preview.budget.sections.map((section) => (
                <span key={section.kind} className="cap-inline">
                  <span>{preview.sections.find((item) => item.kind === section.kind)?.title ?? section.kind}</span>
                  <span className="cap-muted">
                    {t("cap.ctx.sectionChars", { chars: section.chars })}
                  </span>
                </span>
              ))}
            </div>
          </div>

          {preview.sections.length === 0 ? (
            <p className="cap-muted">{t("cap.ctx.noSections")}</p>
          ) : (
            preview.sections.map((section) => (
              <div key={section.kind} className="cap-card">
                <div className="cap-card-title">
                  <span>{section.title}</span>
                  <span className="cap-muted">
                    {t("cap.ctx.sectionChars", { chars: section.chars })}
                  </span>
                </div>
                {section.items.map((item) => (
                  <div key={`${section.kind}:${item.id}`} className="cap-source">
                    <span className="cap-list-title cap-ellipsis">{item.title}</span>
                    <span className="cap-muted">{item.source}</span>
                    <pre className="cap-content">{item.excerpt}</pre>
                  </div>
                ))}
              </div>
            ))
          )}

          <div className="cap-card">
            <div className="cap-card-title">{t("cap.ctx.sources")}</div>
            <div className="cap-sources">
              {preview.sources.map((source) => (
                <span key={`${source.kind}:${source.id}`} className="cap-source-line">
                  {source.kind} · {source.label}
                  {source.path ? ` · ${source.path}` : ""}
                </span>
              ))}
              {preview.sources.length === 0 ? <span className="cap-muted">—</span> : null}
            </div>
          </div>

          <div className="cap-card">
            <div className="cap-card-title">{t("cap.ctx.excludedTitle")}</div>
            {preview.excluded.length === 0 ? (
              <p className="cap-muted">{t("cap.ctx.excludedEmpty")}</p>
            ) : (
              <div className="cap-sources">
                {preview.excluded.map((item) => (
                  <div key={`${item.kind}:${item.id}`} className="cap-source">
                    <span className="cap-list-title cap-ellipsis">
                      {item.kind} · {item.label}
                    </span>
                    <span className="cap-danger">
                      {t("cap.ctx.excludedReason", { reason: item.reason })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
