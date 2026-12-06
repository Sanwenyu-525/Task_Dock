//! 配方运行检查器（右栏）：运行前准备检查、阻断原因、逐步确认摘要、
//! 实时进度、取消入口与运行历史/步骤输出。
//!
//! 授权只认后端下发的一次性令牌；前端布尔确认不能作为授权依据。

import { AlertTriangle, Ban, Play, XCircle } from "lucide-react";
import { Select, StatusBadge } from "../../ui";
import type {
  CapabilityRecipeRun,
  CapabilityRecipeRunPage,
  CapabilityRecipeRunPlan,
} from "../../../lib/bridge";
import {
  riskLabel,
  runStatusLabel,
  runStatusTone,
  stepLabel,
  stepStatusLabel,
  type Translator,
} from "./shared";
import { formatCapabilityTime } from "../formatTime";
import RecipeStepOutput from "./RecipeStepOutput";

export interface RunCheckerProps {
  t: Translator;
  scopeKind: "global" | "project";
  runProjectId: string;
  projects: readonly { id: string; name: string }[];
  plan: CapabilityRecipeRunPlan | null;
  prepareError: string | null;
  preparing: boolean;
  savedVersion: string | null;
  dirty: boolean;
  runDetail: CapabilityRecipeRun | null;
  runs: CapabilityRecipeRunPage | null;
  running: boolean;
  busy: boolean;
  onProjectChange: (id: string) => void;
  onRunClick: () => void;
  onCancelRun: () => void;
  onOpenRun: (id: string) => void;
}

export default function RunChecker({
  t,
  scopeKind,
  runProjectId,
  projects,
  plan,
  prepareError,
  preparing,
  savedVersion,
  dirty,
  runDetail,
  runs,
  running,
  busy,
  onProjectChange,
  onRunClick,
  onCancelRun,
  onOpenRun,
}: RunCheckerProps) {
  const blocked = plan?.blocked ?? false;
  const versionLabel = t("cap.recipe.savedVersion", { version: formatCapabilityTime(savedVersion) });
  const fullVersionLabel = t("cap.recipe.savedVersion", { version: savedVersion ?? "—" });

  return (
    <div className="cap-detail rcp-checker">
      <div className="cap-card">
        <div className="cap-card-title">{t("cap.recipe.runChecker")}</div>
        <p
          className="cap-muted rcp-saved-version"
          data-tip={savedVersion ? fullVersionLabel : undefined}
          tabIndex={savedVersion ? 0 : undefined}
          aria-label={savedVersion ? fullVersionLabel : undefined}
        >
          {versionLabel}
        </p>
        {scopeKind === "global" ? (
          <p className="cap-muted">{t("cap.recipe.globalScopeNote")}</p>
        ) : null}
        {scopeKind === "project" ? <p>{t("cap.recipe.fixedRunProject", {
          name: projects.find(project => project.id === runProjectId)?.name ?? runProjectId,
        })}</p> : <label className="rcp-run-project">
          {t("cap.recipe.selectProject")}
          <Select
            value={runProjectId}
            options={[
              { value: "", label: t("cap.recipe.globalResources") },
              ...projects.map((project) => ({ value: project.id, label: project.name })),
            ]}
            onChange={onProjectChange}
            ariaLabel={t("cap.recipe.selectProject")}
            block
            disabled={busy || running}
          />
        </label>}
        <button
          type="button"
          className="btn sm primary"
          disabled={busy || running || preparing || dirty || !savedVersion}
          onClick={onRunClick}
        >
          <Play size={12} aria-hidden="true" />{" "}
          {preparing || busy ? t("cap.recipe.running") : t("cap.recipe.run")}
        </button>
        {dirty || !savedVersion ? <p className="cap-muted">{t("cap.recipe.saveBeforeRun")}</p> : null}
      </div>

      {prepareError ? (
        <div className="cap-warning" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{prepareError}</span>
        </div>
      ) : null}

      {plan ? (
        <div className="cap-card">
          <div className="cap-card-title">{t("cap.recipe.prepareTitle")}</div>
          {blocked ? (
            <div className="cap-warning" role="alert">
              <Ban size={13} aria-hidden="true" />
              <span>{t("cap.recipe.blockedTitle")}</span>
              <ul>
                {plan.blockReasons.map((reason, index) => (
                  <li key={`${reason}-${index}`}>
                    {t("cap.recipe.blockReason", { index: index + 1, reason })}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="cap-sources">
            {plan.steps.map((step) => {
              return (
                <div key={step.index} className="cap-source">
                  <span className="cap-list-title">
                    {step.index + 1}. {step.label}
                    <StatusBadge tone={runStatusTone(step.riskLevel)} size="sm">
                      {riskLabel(t, step.riskLevel)}
                    </StatusBadge>
                    {step.requiresConfirmation ? (
                      <StatusBadge tone="warning" size="sm">
                        {t("cap.recipe.requiresConfirmation")}
                      </StatusBadge>
                    ) : null}
                  </span>
                  {step.warnings.length > 0 ? (
                    <div className="cap-muted">
                      {t("cap.recipe.warningsTitle")}：{step.warnings.join("；")}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {runDetail ? (
        <div className="cap-card">
          <div className="cap-card-title">
            <span>{t("cap.recipe.runDetail")}</span>
            <StatusBadge tone={runStatusTone(runDetail.status)} size="sm">
              {runStatusLabel(t, runDetail.status)}
            </StatusBadge>
            {runDetail.status === "running" ? (
              <button type="button" className="btn sm" disabled={busy} onClick={onCancelRun}>
                <XCircle size={12} aria-hidden="true" /> {t("cap.recipe.cancelRun")}
              </button>
            ) : null}
          </div>
          {runDetail.error ? <span className="cap-danger">{runDetail.error}</span> : null}
          <span className="cap-muted">{formatCapabilityTime(runDetail.startedAt)}</span>
          {runDetail.steps.map((step) => (
            <div key={step.index} className="cap-step">
              <div className="cap-step-head">
                <strong>
                  {step.index + 1}. {stepLabel(t, step.stepType)}
                </strong>
                <StatusBadge tone={runStatusTone(step.status)} size="sm">
                  {stepStatusLabel(t, step.status)}
                </StatusBadge>
                <span className="cap-muted">{t("cap.recipe.stepDuration", { ms: step.durationMs })}</span>
              </div>
              {step.status === "indeterminate" || step.status === "unknown" ? (
                <span className="cap-warning">{t("cap.recipe.stepUnknownResult")}</span>
              ) : null}
              {step.detail ? <span className="cap-danger">{t("cap.recipe.stepError", { error: step.detail })}</span> : null}
              <div className="cap-muted">{t("cap.recipe.stepOutput")}</div>
              <RecipeStepOutput t={t} step={step} />
            </div>
          ))}
        </div>
      ) : null}

      <div className="cap-card">
        <div className="cap-card-title">{t("cap.recipe.runs")}</div>
        {!runs || runs.items.length === 0 ? (
          <p className="cap-muted">{t("cap.recipe.runsEmpty")}</p>
        ) : (
          <div className="cap-sources">
            {runs.items.map((item) => (
              <button
                key={item.id}
                type="button"
                className="cap-hit"
                aria-pressed={runDetail?.id === item.id}
                disabled={running || busy}
                onClick={() => onOpenRun(item.id)}
              >
                <span className="cap-list-title">
                  {formatCapabilityTime(item.startedAt)} · {runStatusLabel(t, item.status)}
                </span>
                {item.error ? <span className="cap-danger">{item.error}</span> : null}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
