//! 中栏：Skill 搜索结果与安装实例列表。
//!
//! - 按 packageId 分组：同内容多安装并列展示，各实例启停/作用域/删除独立；
//!   同名不同内容分别成组，不合并身份。
//! - 状态徽标：解析失败 / 目录丢失 / 已禁用 / 结果过期 / 同名冲突；
//!   空态必须给出扫描、添加目录、导入三个可执行入口。

import { ChevronDown, ChevronRight, FolderInput, FolderPlus, FolderSearch, Layers3 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../../../hooks/useLocale";
import type { SkillSummary } from "../../../lib/bridge";
import { EmptyState, SearchField, Select, StatusBadge, Switch } from "../../ui";
import type { SkillScanReportV2 } from "../../../lib/contracts/models/capability-workspace";
import { SCOPE_ORDER, isSkillDescriptionMarker, rowScope, type SkillRow } from "./types";
import "./skillListDescription.css";

interface SkillInstanceListProps {
  rows: SkillRow[];
  loading: boolean;
  listError: string | null;
  query: string;
  onQueryChange: (value: string) => void;
  scopeFilter: string;
  onScopeFilterChange: (value: string) => void;
  riskFilter: string;
  onRiskFilterChange: (value: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToggleEnabled: (row: SkillRow, enabled: boolean) => void;
  onChangeScope: (row: SkillRow, scope: SkillSummary["scope"]) => void;
  onDelete: (row: SkillRow) => void;
  onImport: () => void;
  onScanAll: () => void;
  onAddCustomRoot: () => void;
  scanReport: SkillScanReportV2 | null;
  conflicts: Set<string>;
}

function riskTone(risk: SkillSummary["riskLevel"]): "success" | "warning" | "danger" {
  return risk === "high" ? "danger" : risk === "medium" ? "warning" : "success";
}

function SkillListDescription({ name, description, expand, collapse }: {
  name: string; description: string; expand: string; collapse: string;
}) {
  const textId = useId();
  const textRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    const text = textRef.current;
    if (!text || expanded) return;
    const measure = () => setClipped(text.scrollHeight > text.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [description, expanded]);

  if (!description || isSkillDescriptionMarker(description)) return null;

  return (
    <div className="sk-instance-description">
      <p ref={textRef} id={textId} className={`sk-instance-desc${expanded ? "" : " sk-instance-desc-preview"}`}>
        {description}
      </p>
      {clipped || expanded ? (
        <button type="button" className="sk-instance-desc-action" aria-expanded={expanded}
          aria-controls={textId} onClick={() => setExpanded((current) => !current)}>
          <ChevronDown size={14} aria-hidden="true" />
          {expanded ? collapse : expand}<span className="sr-only"> {name}</span>
        </button>
      ) : null}
    </div>
  );
}

export default function SkillInstanceList({
  rows,
  loading,
  listError,
  query,
  onQueryChange,
  scopeFilter,
  onScopeFilterChange,
  riskFilter,
  onRiskFilterChange,
  selectedId,
  onSelect,
  onToggleEnabled,
  onChangeScope,
  onDelete,
  onImport,
  onScanAll,
  onAddCustomRoot,
  scanReport,
  conflicts,
}: SkillInstanceListProps) {
  const { t } = useLocale();

  const scannedRoots = new Set(scanReport?.roots.map(root => root.sourceRootId));
  const groups = new Map<string, SkillRow[]>();
  for (const row of rows) {
    const key = row.packageId ?? row.id;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  return (
    <section className="sk-list" aria-label={t("cap.skill.instancesTitle")}>
      <div className="sk-list-toolbar">
        <SearchField
          value={query}
          onChange={onQueryChange}
          ariaLabel={t("cap.skill.search")}
          placeholder={t("cap.skill.search")}
          size="compact"
        />
        <Select
          value={scopeFilter}
          ariaLabel={t("cap.skill.filterScope")}
          size="sm"
          options={[
            { value: "", label: t("cap.skill.guide.allScopes") },
            ...SCOPE_ORDER.map((scope) => ({
              value: scope,
              label: t(`cap.skill.scope.${scope}` as "cap.skill.scope.user"),
            })),
          ]}
          onChange={onScopeFilterChange}
        />
        <Select
          value={riskFilter}
          ariaLabel={t("cap.skill.guide.riskFilter")}
          size="sm"
          options={[
            { value: "", label: t("cap.skill.guide.allRisks") },
            { value: "low", label: t("cap.skill.risk.low") },
            { value: "medium", label: t("cap.skill.risk.medium") },
            { value: "high", label: t("cap.skill.risk.high") },
          ]}
          onChange={onRiskFilterChange}
        />
      </div>

      {listError ? (
        <div className="sk-list-error" role="alert">
          {t("cap.skill.listError", { error: listError })}
        </div>
      ) : null}

      {loading && rows.length === 0 ? (
        <p className="sk-list-loading">{t("cap.skill.listLoading")}</p>
      ) : null}

      {!loading && rows.length === 0 && !listError ? (
        <EmptyState
          title={t("cap.skill.emptyTitle")}
          hint={t("cap.skill.emptyHint")}
          icon={<Layers3 size={18} />}
          action={
            <div className="sk-empty-actions">
              <button type="button" className="btn sm primary" onClick={onScanAll}>
                <FolderSearch size={12} /> {t("cap.skill.emptyActionScan")}
              </button>
              <button type="button" className="btn sm" onClick={onAddCustomRoot}>
                <FolderPlus size={12} /> {t("cap.skill.emptyActionAddRoot")}
              </button>
              <button type="button" className="btn sm" onClick={onImport}>
                <FolderInput size={12} /> {t("cap.skill.emptyActionImport")}
              </button>
            </div>
          }
        />
      ) : null}

      <div className="sk-list-groups">
        {[...groups.entries()].map(([packageId, groupRows]) => (
          <div key={packageId} className="sk-group">
            {groupRows.length > 1 ? (
              <div className="sk-group-count">
                {t("cap.skill.installationCount", { count: groupRows.length })}
              </div>
            ) : null}
            {groupRows.map((row) => {
              const stale = Boolean(scanReport && row.sourceRootId && scannedRoots.has(row.sourceRootId) && row.lastScanId !== scanReport.scanId);
              const hasParseError = Boolean(row.parseError);
              const conflict = conflicts.has(row.name) || row.nameConflict;
              return (
                <article key={row.id} className={`sk-instance${row.id === selectedId ? " active" : ""}`}>
                  <button type="button" className="sk-instance-open" aria-pressed={row.id === selectedId}
                    onClick={() => onSelect(row.id)}>
                    <span className="sk-instance-head">
                      <span className="sk-instance-name">{row.name}</span>
                      <StatusBadge tone={riskTone(row.riskLevel)} size="sm">
                        {t(`cap.skill.risk.${row.riskLevel}` as "cap.skill.risk.low")}
                      </StatusBadge>
                      <ChevronRight className="sk-instance-open-icon" size={14} aria-hidden="true" />
                    </span>
                    <span className="sk-instance-meta">
                      <span>{t(`cap.skill.scope.${rowScope(row)}` as "cap.skill.scope.user")}</span>
                      {row.version ? <span>v{row.version}</span> : null}
                      {row.fileCount != null ? <span>{t("cap.skill.fileCount", { count: row.fileCount })}</span> : null}
                    </span>
                    <span className="sk-instance-badges">
                      {hasParseError ? (
                        <StatusBadge tone="danger" size="sm">
                          {t("cap.skill.status.parseFailed")}
                        </StatusBadge>
                      ) : null}
                      {row.missing ? (
                        <StatusBadge tone="danger" size="sm">{t("cap.skill.missing")}</StatusBadge>
                      ) : null}
                      {!row.enabled ? (
                        <StatusBadge tone="neutral" size="sm">{t("cap.skill.status.disabled")}</StatusBadge>
                      ) : null}
                      {stale ? (
                        <StatusBadge tone="warning" size="sm">{t("cap.skill.status.stale")}</StatusBadge>
                      ) : null}
                      {conflict ? (
                        <StatusBadge tone="warning" size="sm">{t("cap.skill.status.conflict")}</StatusBadge>
                      ) : null}
                    </span>
                  </button>
                  <SkillListDescription
                    name={row.name}
                    description={row.description}
                    expand={t("cap.skill.guide.expandDescription")}
                    collapse={t("cap.skill.guide.collapseDescription")}
                  />
                  <footer className="sk-instance-actions">
                    <Switch
                      checked={row.enabled}
                      onChange={(checked) => onToggleEnabled(row, checked)}
                      label={t("cap.skill.lifecycleEnable")}
                      ariaLabel={t("cap.skill.lifecycleEnable")}
                    />
                    <Select
                      value={row.scope}
                      ariaLabel={t("cap.skill.lifecycleScope")}
                      size="sm"
                      options={[
                        { value: "global", label: t("cap.skill.scope.global") },
                        { value: "project", label: t("cap.skill.scope.project") },
                        { value: "workspace", label: t("cap.skill.scope.workspace") },
                        { value: "agent", label: t("cap.skill.scope.agent") },
                      ]}
                      onChange={(value) => onChangeScope(row, value as SkillSummary["scope"])}
                    />
                    {row.sourceKind === "imported" ? (
                      <button type="button" className="btn sm danger" onClick={() => onDelete(row)}>
                        {t("cap.skill.lifecycleDelete")}
                      </button>
                    ) : null}
                  </footer>
                </article>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
