//! 左栏：Agent 与目录来源导航。
//!
//! - Adapter 安装检测（installed）、Task Dock 接入（registered）、授权（authorized）
//!   三态独立展示；发现结果不伪装成已加载。
//! - 静态目录规则来自后端 Adapter；实际解析/扫描状态来自扫描报告 roots。
//! - 自定义目录增删启停与重扫；扫描入口与历史诊断。

import {
  FolderPlus,
  FolderSearch,
  Minus,
  RotateCw,
  ShieldCheck,
} from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import type {
  SkillAdapterInfo,
  SkillCustomRoot,
  SkillScanReportV2,
  SkillScanRunRecord,
} from "../../../lib/contracts/models/capability-workspace";
import { Checkbox, Select, StatusBadge, Switch, type SelectOption } from "../../ui";
import { SCOPE_ORDER, rootStatusTone, supportTone } from "./types";

interface SkillSourceNavProps {
  adapters: SkillAdapterInfo[];
  customRoots: SkillCustomRoot[];
  runs: SkillScanRunRecord[];
  lastReport: SkillScanReportV2 | null;
  activeAgentId: string | null;
  onSelectAgent: (agentId: string | null) => void;
  projects: SelectOption[];
  scanProject: string;
  onScanProjectChange: (id: string) => void;
  scanBusy: boolean;
  onScanAll: () => void;
  onScanSelected: () => void;
  includeUserRoots: boolean;
  onToggleIncludeUserRoots: (value: boolean) => void;
  onAddCustomRoot: () => void;
  onRemoveCustomRoot: (id: string) => void;
  onToggleCustomRoot: (id: string, enabled: boolean) => void;
  onRescanCustomRoot: (id: string) => void;
}

function StateBadge({ active, activeLabel, inactiveLabel }: {
  active: boolean;
  activeLabel: string;
  inactiveLabel: string;
}) {
  return (
    <StatusBadge tone={active ? "success" : "neutral"} size="sm">
      {active ? activeLabel : inactiveLabel}
    </StatusBadge>
  );
}

export default function SkillSourceNav({
  adapters,
  customRoots,
  runs,
  lastReport,
  activeAgentId,
  onSelectAgent,
  projects, scanProject, onScanProjectChange,
  scanBusy,
  onScanAll,
  onScanSelected,
  includeUserRoots,
  onToggleIncludeUserRoots,
  onAddCustomRoot,
  onRemoveCustomRoot,
  onToggleCustomRoot,
  onRescanCustomRoot,
}: SkillSourceNavProps) {
  const { t } = useLocale();

  return (
    <nav className="sk-nav" aria-label={t("cap.skill.navTitle")}>
      <div className="sk-nav-section">
        <div className="sk-nav-head">
          <span>{t("cap.skill.navTitle")}</span>
        </div>
        <button
          type="button"
          className={`sk-nav-agent${activeAgentId === null ? " active" : ""}`}
          onClick={() => onSelectAgent(null)}
        >
          <span className="sk-nav-agent-name">{t("cap.skill.navAllAgents")}</span>
        </button>

        {adapters.map((adapter) => (
          <div key={adapter.agentId} className="sk-nav-agent-group">
            <button
              type="button"
              className={`sk-nav-agent${activeAgentId === adapter.agentId ? " active" : ""}`}
              onClick={() =>
                onSelectAgent(activeAgentId === adapter.agentId ? null : adapter.agentId)
              }
            >
              <span className="sk-nav-agent-name">{adapter.displayName}</span>
              <span className="sk-nav-agent-version">{adapter.adapterVersion}</span>
            </button>
            <div className="sk-nav-badges">
              <StatusBadge tone={supportTone(adapter.support)} size="sm">
                {t(`cap.skill.support.${adapter.support}` as "cap.skill.support.supported")}
              </StatusBadge>
              <StateBadge
                active={adapter.installed}
                activeLabel={t("cap.skill.state.installed")}
                inactiveLabel={t("cap.skill.state.notInstalled")}
              />
              <StateBadge
                active={adapter.registered}
                activeLabel={t("cap.skill.state.registered")}
                inactiveLabel={t("cap.skill.state.notRegistered")}
              />
              <StateBadge
                active={adapter.authorized}
                activeLabel={t("cap.skill.state.authorized")}
                inactiveLabel={t("cap.skill.state.notAuthorized")}
              />
            </div>
            {adapter.roots.length > 0 && (
              <details className="sk-root-disclosure">
                <summary>{t("cap.skill.directoryRules")}</summary>
                <div className="sk-nav-roots">
                  {SCOPE_ORDER.map((scope) => {
                    const roots = adapter.roots.filter((root) => root.scope === scope);
                    if (roots.length === 0) return null;
                    return (
                      <div key={scope} className="sk-nav-root-scope">
                        <span className="sk-nav-root-scope-label">
                          {t(`cap.skill.scope.${scope}` as "cap.skill.scope.user")}
                        </span>
                        {roots.map((root) => (
                          <span key={root.sourceRootId} className="sk-nav-root-path" data-tip={root.pathTemplate}>
                            {root.pathTemplate}
                          </span>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </details>
            )}
          </div>
        ))}
      </div>

      <div className="sk-nav-section">
        <div className="sk-nav-head">
          <span>{t("cap.skill.customTitle")}</span>
        </div>
        <div className="sk-nav-custom-list">
          {customRoots.map((root) => (
            <div key={root.id} className="sk-nav-custom">
              <div className="sk-nav-custom-path" data-tip={root.path}>{root.path}</div>
              <div className="sk-nav-custom-actions">
                <Switch
                  checked={root.enabled}
                  onChange={(checked) => onToggleCustomRoot(root.id, checked)}
                  label={t("cap.skill.customRescan")}
                  ariaLabel={t("cap.skill.customTitle")}
                />
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => onRescanCustomRoot(root.id)}
                  aria-label={t("cap.skill.customRescan")}
                >
                  <RotateCw size={12} /> {t("cap.skill.customRescan")}
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  onClick={() => onRemoveCustomRoot(root.id)}
                  aria-label={t("cap.skill.customRemove")}
                >
                  <Minus size={12} /> {t("cap.skill.customRemove")}
                </button>
              </div>
            </div>
          ))}
          <button
            type="button"
            className="btn sm"
            onClick={onAddCustomRoot}
          >
            <FolderPlus size={12} /> {t("cap.skill.customAdd")}
          </button>
        </div>
      </div>

      <div className="sk-nav-section">
        <div className="sk-nav-head">
          <FolderSearch size={13} />
          <span>{t("cap.skill.rootsTitle")}</span>
        </div>
        <p className="cap-muted">{t("cap.skill.scanRange")}</p>
        <div className="sk-nav-scan-actions">
          <Checkbox
            checked={includeUserRoots}
            onChange={onToggleIncludeUserRoots}
            label={t("cap.skill.includeUserRoots")}
          />
          <button
            type="button"
            className="btn sm primary"
            disabled={scanBusy}
            onClick={onScanAll}
          >
            <FolderSearch size={12} /> {t("cap.skill.scanAll")}
          </button>
          <Select value={scanProject} options={projects} size="sm"
            ariaLabel={t("cap.skill.scanProject")} placeholder={t("cap.skill.scanProject")}
            onChange={onScanProjectChange}
          />
          <button
            type="button"
            className="btn sm"
            disabled={scanBusy || !scanProject}
            onClick={onScanSelected}
          >
            <ShieldCheck size={12} /> {t("cap.skill.scanSelected")}
          </button>
        </div>

        {lastReport ? (
          <div className="sk-nav-diag">
            <div className="sk-nav-diag-title">{t("cap.skill.rootsDiagTitle")}</div>
            {lastReport.roots.map((root) => (
              <div key={root.sourceRootId} className="sk-nav-diag-root">
                <StatusBadge tone={rootStatusTone(root.scanStatus)} size="sm">
                  {t(`cap.skill.rootStatus.${root.scanStatus}` as "cap.skill.rootStatus.complete")}
                </StatusBadge>
                <span className="sk-nav-diag-path" data-tip={root.path}>{root.path}</span>
                <span className="sk-nav-diag-count">
                  {t("cap.skill.rootDiscovered", { count: root.discovered })}
                </span>
                {root.diagnostic ? <span className="sk-nav-diag-note">{root.diagnostic}</span> : null}
              </div>
            ))}
          </div>
        ) : null}

        <div className="sk-nav-runs">
          <div className="sk-nav-diag-title">{t("cap.skill.runsTitle")}</div>
          {runs.length === 0 ? (
            <p className="sk-nav-empty">{t("cap.skill.runsEmpty")}</p>
          ) : (
            runs.map((run) => (
              <div key={run.id} className="sk-nav-run">
                <StatusBadge tone={rootStatusTone(run.status)} size="sm">
                  {t(`cap.skill.rootStatus.${run.status === "running" ? "not_scanned" : run.status}` as "cap.skill.rootStatus.complete")}
                </StatusBadge>
                <span className="sk-nav-run-time">{formatRunTime(run.startedAt)}</span>
                <span className="sk-nav-run-count">{run.rootCount} 根</span>
              </div>
            ))
          )}
        </div>
      </div>
    </nav>
  );
}

function formatRunTime(iso: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return iso;
  return time.toLocaleString();
}
