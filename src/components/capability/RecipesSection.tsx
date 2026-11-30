//! 能力配方工作台（E2 · v118）：分组列表 + 顺序步骤编排 + 步骤配置 + 运行检查器。
//!
//! 受限可审计的步骤编排，不是通用工作流引擎：三种固定步骤、逐步授权、阻断即停、
//! 失败与「结果未知」区分展示；授权只认后端一次性令牌，不接受布尔确认绕过。

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Copy, Download, Plus, Trash2, Upload } from "lucide-react";
import {
  capabilityPickerOptions,
  capabilityRecipeDelete,
  capabilityRecipeDuplicate,
  capabilityRecipeExport,
  capabilityRecipeGet,
  capabilityRecipeImport,
  capabilityRecipeList,
  capabilityRecipePrepareRun,
  capabilityRecipeRun,
  capabilityRecipeRunGet,
  capabilityRecipeRuns,
  capabilityRecipeSave,
  capabilityRecipeCancel,
  workspaceProjectList,
  type CapabilityPickerOptions,
  type CapabilityRecipe,
  type CapabilityRecipeApproval,
  type CapabilityRecipeRun,
  type CapabilityRecipeRunPage,
  type CapabilityRecipeRunPlan,
  type CapabilityRecipeRunPlanStep,
  type CapabilityRecipeStep,
  type CapabilityRecipeSummary,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { ConfirmDialog, Dialog, EmptyState, Select, Switch } from "../ui";
import "./recipes/recipes.css";
import RecipeList from "./recipes/RecipeList";
import StepEditor from "./recipes/StepEditor";
import RunChecker from "./recipes/RunChecker";
import { MAX_STEPS, validateRecipe, type ValidationIssue } from "./recipes/shared";

interface Draft {
  id?: string;
  name: string;
  description: string;
  enabled: boolean;
  projectId: string;
  steps: CapabilityRecipeStep[];
}

const DEFAULT_LIMIT = 5;

/** 计划步骤可能附带一次性授权令牌（后端 prepare 下发；契约类型以主协调者为准）。 */
interface PlanStepWithToken {
  authorizationId?: string | null;
}

function emptyDraft(): Draft {
  return { name: "", description: "", enabled: true, projectId: "", steps: [] };
}

export default function RecipesSection() {
  const { t } = useLocale();
  const [recipes, setRecipes] = useState<CapabilityRecipeSummary[]>([]);
  const [options, setOptions] = useState<CapabilityPickerOptions | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [argsDrafts, setArgsDrafts] = useState<Record<number, string>>({});
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [busy, setBusy] = useState(false);

  const [plan, setPlan] = useState<CapabilityRecipeRunPlan | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [confirmQueue, setConfirmQueue] = useState<CapabilityRecipeRunPlanStep[]>([]);
  const [confirmIndex, setConfirmIndex] = useState(0);
  const [approvals, setApprovals] = useState<CapabilityRecipeApproval[]>([]);

  const [runDetail, setRunDetail] = useState<CapabilityRecipeRun | null>(null);
  const [runs, setRuns] = useState<CapabilityRecipeRunPage | null>(null);
  const [runProjectId, setRunProjectId] = useState("");

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [exportText, setExportText] = useState<string | null>(null);
  const [includeSecretArgs, setIncludeSecretArgs] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextRecipes, picked, projectResponse] = await Promise.all([
        capabilityRecipeList(),
        capabilityPickerOptions(null).catch(() => null),
        workspaceProjectList().catch(() => ({ projects: [] })),
      ]);
      setRecipes(nextRecipes);
      setOptions(picked);
      setProjects(projectResponse.projects.map((project) => ({ id: project.id, name: project.name })));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 运行中按步轮询单次运行；到达终态后停止。
  const running = runDetail?.status === "running";
  useEffect(() => {
    if (!runDetail || !running) return;
    const timer = setInterval(() => {
      void capabilityRecipeRunGet(runDetail.id)
        .then((next) => setRunDetail(next))
        .catch(() => undefined);
    }, 1000);
    return () => clearInterval(timer);
  }, [runDetail?.id, running]);

  const projectName = useCallback(
    (id: string) => projects.find((project) => project.id === id)?.name ?? null,
    [projects],
  );

  async function openRecipe(id: string) {
    setBusy(true);
    setError(null);
    try {
      const recipe: CapabilityRecipe = await capabilityRecipeGet(id);
      setDraft({
        id: recipe.id,
        name: recipe.name,
        description: recipe.description,
        enabled: recipe.enabled,
        projectId: recipe.projectId ?? "",
        steps: recipe.steps,
      });
      setArgsDrafts({});
      setIssues([]);
      setPlan(null);
      setPrepareError(null);
      setConfirmQueue([]);
      setConfirmIndex(0);
      setApprovals([]);
      setRunProjectId(recipe.projectId ?? "");
      setRuns(await capabilityRecipeRuns(id, 0, 20));
      setRunDetail(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function newRecipe() {
    setDraft(emptyDraft());
    setArgsDrafts({});
    setIssues([]);
    setPlan(null);
    setPrepareError(null);
    setConfirmQueue([]);
    setRuns(null);
    setRunDetail(null);
    setRunProjectId("");
  }

  function updateStep(index: number, next: CapabilityRecipeStep) {
    setDraft((current) =>
      current ? { ...current, steps: current.steps.map((step, i) => (i === index ? next : step)) } : current,
    );
  }

  function moveStep(index: number, delta: -1 | 1) {
    setDraft((current) => {
      if (!current) return current;
      const target = index + delta;
      if (target < 0 || target >= current.steps.length) return current;
      const steps = [...current.steps];
      [steps[index], steps[target]] = [steps[target], steps[index]];
      return { ...current, steps };
    });
  }

  function removeStep(index: number) {
    setDraft((current) =>
      current ? { ...current, steps: current.steps.filter((_, i) => i !== index) } : current,
    );
  }

  function addStep(type: CapabilityRecipeStep["type"]) {
    setDraft((current) => {
      if (!current || current.steps.length >= MAX_STEPS) return current;
      const firstTool = options?.mcpTools[0];
      const step: CapabilityRecipeStep =
        type === "knowledge_search"
          ? { type: "knowledge_search", kbIds: [], query: "", limit: DEFAULT_LIMIT }
          : type === "mcp_tool"
            ? {
                type: "mcp_tool",
                serverId: firstTool?.serverId ?? "",
                toolName: firstTool?.toolName ?? "",
                args: {},
                highRisk: firstTool?.riskLevel === "high",
              }
            : { type: "save_note", title: "" };
      return { ...current, steps: [...current.steps, step] };
    });
  }

  function resolveSteps(): CapabilityRecipeStep[] {
    if (!draft) return [];
    return draft.steps.map((step, index) => {
      if (step.type !== "mcp_tool") return step;
      const rawArgs = argsDrafts[index] ?? JSON.stringify(step.args ?? {}, null, 2);
      try {
        return { ...step, args: JSON.parse(rawArgs || "{}") };
      } catch {
        return step;
      }
    });
  }

  async function save() {
    if (!draft) return;
    const found = validateRecipe(t, draft.name, draft.steps, argsDrafts);
    setIssues(found);
    if (found.length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await capabilityRecipeSave({
        id: draft.id,
        name: draft.name.trim(),
        description: draft.description,
        projectId: draft.projectId || null,
        enabled: draft.enabled,
        steps: resolveSteps(),
      });
      setNotice(t("cap.recipe.saved"));
      await load();
      setDraft({
        id: saved.id,
        name: saved.name,
        description: saved.description,
        enabled: saved.enabled,
        projectId: saved.projectId ?? "",
        steps: saved.steps,
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function duplicate() {
    if (!draft?.id) return;
    setBusy(true);
    try {
      const copy = await capabilityRecipeDuplicate(draft.id);
      setNotice(t("cap.recipe.duplicated"));
      await load();
      await openRecipe(copy.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!draft?.id) return;
    setBusy(true);
    try {
      await capabilityRecipeDelete(draft.id);
      setDeleteOpen(false);
      setDraft(null);
      setRuns(null);
      setRunDetail(null);
      setNotice(t("cap.recipe.deleted"));
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function exportRecipe(includeSecrets: boolean) {
    if (!draft?.id) return;
    setBusy(true);
    try {
      setExportText(await capabilityRecipeExport(draft.id, includeSecrets));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function importRecipe() {
    setBusy(true);
    setError(null);
    try {
      const imported = await capabilityRecipeImport(importText);
      setImportOpen(false);
      setImportText("");
      setNotice(t("cap.recipe.imported"));
      await load();
      await openRecipe(imported.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function openRun(id: string) {
    try {
      setRunDetail(await capabilityRecipeRunGet(id));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  /** 运行入口：先 prepare 做真实检查；阻断则禁止运行，需要确认的步骤逐个走确认。 */
  async function startRun() {
    if (!draft?.id || running) return;
    setPreparing(true);
    setPrepareError(null);
    setError(null);
    try {
      const nextPlan = await capabilityRecipePrepareRun(draft.id, runProjectId || null);
      setPlan(nextPlan);
      if (nextPlan.blocked) return;
      const toConfirm = nextPlan.steps.filter((step) => step.requiresConfirmation);
      setApprovals([]);
      setConfirmQueue(toConfirm);
      setConfirmIndex(0);
      if (toConfirm.length === 0) {
        await executeRun([]);
      }
    } catch (e) {
      setPrepareError(t("cap.recipe.prepareError", { error: errorMessage(e) }));
    } finally {
      setPreparing(false);
    }
  }

  async function executeRun(approvals: CapabilityRecipeApproval[]) {
    if (!draft?.id) return;
    setBusy(true);
    try {
      const result = await capabilityRecipeRun(draft.id, runProjectId || null, approvals);
      setRunDetail(result);
      setRuns(await capabilityRecipeRuns(draft.id, 0, 20));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function approveCurrent() {
    const step = confirmQueue[confirmIndex];
    if (!step) return;
    const token = (step as PlanStepWithToken).authorizationId ?? "";
    const nextApprovals: CapabilityRecipeApproval[] = [
      ...approvals,
      { index: step.index, authorizationId: token },
    ];
    if (confirmIndex + 1 < confirmQueue.length) {
      setApprovals(nextApprovals);
      setConfirmIndex((i) => i + 1);
    } else {
      setConfirmQueue([]);
      setConfirmIndex(0);
      void executeRun(nextApprovals);
    }
  }

  function cancelConfirm() {
    setConfirmQueue([]);
    setConfirmIndex(0);
    setApprovals([]);
  }

  async function cancelRun() {
    if (!runDetail) return;
    setBusy(true);
    try {
      const result = await capabilityRecipeCancel(runDetail.id);
      setRunDetail(result);
      if (draft?.id) setRuns(await capabilityRecipeRuns(draft.id, 0, 20));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const currentConfirm = confirmQueue[confirmIndex] ?? null;
  const confirmStep = currentConfirm && draft ? draft.steps[currentConfirm.index] : undefined;

  const issuesByStep = new Map<number, string[]>();
  for (const issue of issues) {
    if (issue.stepIndex === null) continue;
    const list = issuesByStep.get(issue.stepIndex) ?? [];
    list.push(issue.message);
    issuesByStep.set(issue.stepIndex, list);
  }

  return (
    <div className="cap-section rcp-section">
      <div className="cap-toolbar">
        <strong className="cap-card-title">{t("cap.recipe.listTitle")}</strong>
        <span className="cap-toolbar-spacer" />
        <button type="button" className="btn sm" onClick={() => setImportOpen(true)}>
          <Upload size={13} aria-hidden="true" /> {t("cap.recipe.import")}
        </button>
        <button type="button" className="btn sm primary" onClick={newRecipe}>
          <Plus size={13} aria-hidden="true" /> {t("cap.recipe.new")}
        </button>
      </div>

      {notice ? <p className="cap-muted" role="status">{notice}</p> : null}
      {error ? (
        <div className="cap-warning" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="cap-split rcp-split">
        <div className="cap-col">
          <div className="cap-col-head">
            <span>{t("cap.recipe.recipes")}</span>
            <span className="cap-muted">{recipes.length}</span>
          </div>
          {loading ? (
            <p className="cap-muted">{t("cap.ctx.optionsLoading")}</p>
          ) : (
            <RecipeList
              t={t}
              recipes={recipes}
              selectedId={draft?.id ?? null}
              busy={busy}
              projectName={projectName}
              onSelect={(id) => void openRecipe(id)}
            />
          )}
        </div>

        {draft ? (
          <>
            <div className="cap-col rcp-main-col">
              <div className="cap-toolbar">
                <span className="cap-list-title cap-ellipsis">
                  {draft.id ? draft.name || t("cap.recipe.untitled") : t("cap.recipe.new")}
                </span>
                <Switch
                  checked={draft.enabled}
                  label={t("cap.enabled")}
                  onChange={(checked) => setDraft((current) => (current ? { ...current, enabled: checked } : current))}
                />
                <span className="cap-toolbar-spacer" />
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={busy}
                  onClick={() => void save()}
                >
                  {t("cap.save")}
                </button>
                {draft.id ? (
                  <>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => void duplicate()}>
                      <Copy size={12} aria-hidden="true" /> {t("cap.duplicate")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => void exportRecipe(false)}>
                      <Download size={12} aria-hidden="true" /> {t("cap.export")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => setDeleteOpen(true)}>
                      <Trash2 size={12} aria-hidden="true" /> {t("cap.delete")}
                    </button>
                  </>
                ) : null}
              </div>

              <div className="cap-card">
                <div className="cap-form">
                  <label>
                    {t("cap.name")}
                    <input
                      className="ws-input"
                      value={draft.name}
                      maxLength={80}
                      disabled={busy}
                      onChange={(event) => setDraft((current) => (current ? { ...current, name: event.target.value } : current))}
                    />
                  </label>
                  <label>
                    {t("cap.description")}
                    <textarea
                      className="ws-input"
                      rows={2}
                      maxLength={1000}
                      value={draft.description}
                      disabled={busy}
                      onChange={(event) => setDraft((current) => (current ? { ...current, description: event.target.value } : current))}
                    />
                  </label>
                  <label>
                    {t("cap.recipe.newOwnerProject")}
                    <Select
                      value={draft.projectId}
                      options={[
                        { value: "", label: t("cap.recipe.noProject") },
                        ...projects.map((project) => ({ value: project.id, label: project.name })),
                      ]}
                      onChange={(value) => setDraft((current) => (current ? { ...current, projectId: value } : current))}
                      ariaLabel={t("cap.recipe.newOwnerProject")}
                      block
                      disabled={busy}
                    />
                  </label>
                </div>
              </div>

              <div className="cap-card">
                <div className="cap-card-title">
                  <span>{t("cap.recipe.steps")}</span>
                  <span className="cap-muted">{draft.steps.length}/{MAX_STEPS}</span>
                </div>
                {draft.steps.map((step, index) => (
                  <StepEditor
                    key={index}
                    t={t}
                    step={step}
                    index={index}
                    total={draft.steps.length}
                    options={options}
                    argsText={argsDrafts[index]}
                    disabled={busy || running}
                    issues={issuesByStep.get(index) ?? []}
                    onStepChange={updateStep}
                    onArgsText={(i, text) => setArgsDrafts((current) => ({ ...current, [i]: text }))}
                    onRemove={removeStep}
                    onMove={moveStep}
                  />
                ))}
                {draft.steps.length >= MAX_STEPS ? (
                  <p className="cap-muted">{t("cap.recipe.stepCountMax")}</p>
                ) : (
                  <div className="cap-inline">
                    <button type="button" className="btn sm" disabled={busy} onClick={() => addStep("knowledge_search")}>
                      <Plus size={12} aria-hidden="true" /> {t("cap.recipe.step.knowledge")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => addStep("mcp_tool")}>
                      <Plus size={12} aria-hidden="true" /> {t("cap.recipe.step.mcp")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => addStep("save_note")}>
                      <Plus size={12} aria-hidden="true" /> {t("cap.recipe.step.note")}
                    </button>
                  </div>
                )}
                {issues.filter((issue) => issue.stepIndex === null).map((issue) => (
                  <p key={issue.message} className="cap-danger" role="alert">
                    {issue.message}
                  </p>
                ))}
              </div>
            </div>

            <div className="cap-col rcp-checker-col">
              <RunChecker
                t={t}
                scopeKind={draft.projectId ? "project" : "global"}
                runProjectId={runProjectId}
                projects={projects}
                plan={plan}
                prepareError={prepareError}
                preparing={preparing}
                runDetail={runDetail}
                runs={runs}
                running={running}
                busy={busy}
                onProjectChange={setRunProjectId}
                onRunClick={() => void startRun()}
                onCancelRun={() => void cancelRun()}
                onOpenRun={openRun}
              />
            </div>
          </>
        ) : (
          <div className="cap-col">
            <EmptyState title={t("cap.recipe.select")} hint={t("cap.recipe.selectHint")} />
          </div>
        )}
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title={t("cap.recipe.deleteTitle", { name: draft?.name ?? "" })}
        detail={t("cap.recipe.deleteDetail")}
        danger
        busy={busy}
        confirmLabel={t("cap.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void remove()}
        onCancel={() => setDeleteOpen(false)}
      />

      <ConfirmDialog
        open={currentConfirm !== null}
        title={t("cap.recipe.confirmStepTitle", { index: (currentConfirm?.index ?? 0) + 1 })}
        detail={
          confirmStep?.type === "mcp_tool" ? (
            <>
              <span>{t("cap.recipe.confirmStepTool", { server: confirmStep.serverId, tool: confirmStep.toolName })}</span>
              <br />
              <span>{t("cap.recipe.confirmStepArgs", { args: JSON.stringify(confirmStep.args ?? {}) })}</span>
              {currentConfirm?.warnings.length ? (
                <>
                  <br />
                  <span>{currentConfirm.warnings.join("；")}</span>
                </>
              ) : null}
            </>
          ) : (
            currentConfirm?.label ?? ""
          )
        }
        danger
        busy={busy}
        confirmLabel={t("cap.recipe.confirmStepApprove")}
        cancelLabel={t("common.cancel")}
        onConfirm={approveCurrent}
        onCancel={cancelConfirm}
      />

      <Dialog
        open={exportText !== null}
        onClose={() => setExportText(null)}
        title={t("cap.recipe.exportTitle")}
        size="md"
        footer={
          <button type="button" className="btn" onClick={() => setExportText(null)}>
            {t("common.close")}
          </button>
        }
      >
        <div className="cap-form">
          <Switch
            checked={includeSecretArgs}
            onChange={(checked) => {
              setIncludeSecretArgs(checked);
              void exportRecipe(checked);
            }}
            label={t("cap.recipe.includeSecrets")}
          />
          <p className="cap-muted">{t("cap.recipe.includeSecretsHint")}</p>
          <textarea className="ws-input cap-json" rows={14} readOnly value={exportText ?? ""} />
        </div>
      </Dialog>

      <Dialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={t("cap.recipe.importTitle")}
        size="md"
        footer={
          <>
            <button type="button" className="btn" onClick={() => setImportOpen(false)}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={busy || !importText.trim()}
              onClick={() => void importRecipe()}
            >
              {t("cap.import")}
            </button>
          </>
        }
      >
        <textarea
          className="ws-input cap-json"
          rows={14}
          value={importText}
          onChange={(event) => setImportText(event.target.value)}
          placeholder={t("cap.recipe.importPlaceholder")}
        />
      </Dialog>
    </div>
  );
}
