//! 能力配方工作台：编辑身份、保存版本与后端运行观察分别由所属 Hook 管理。
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Copy, Download, Plus, Trash2, Upload } from "lucide-react";
import {
  capabilityPickerOptions, capabilityRecipeDelete, capabilityRecipeDuplicate,
  capabilityRecipeExport, capabilityRecipeGet, capabilityRecipeImport,
  capabilityRecipeList, capabilityRecipeSave, workspaceProjectList,
  type CapabilityPickerOptions, type CapabilityRecipeSummary,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { ConfirmDialog, Dialog, EmptyState, Select, Switch } from "../ui";
import "./recipes/recipes.css";
import RecipeList from "./recipes/RecipeList";
import StepEditor from "./recipes/StepEditor";
import RunChecker from "./recipes/RunChecker";
import { MAX_STEPS } from "./recipes/shared";
import { useRecipeDraft } from "./recipes/useRecipeDraft";
import { useRecipeRun } from "./recipes/useRecipeRun";
import { useCapabilityDraft, type CapabilityEditorProps } from "./useCapabilityDraft";

export default function RecipesSection({ active = true, onDirtyChange }: CapabilityEditorProps) {
  const { t } = useLocale();
  const [recipes, setRecipes] = useState<CapabilityRecipeSummary[]>([]);
  const [options, setOptions] = useState<CapabilityPickerOptions | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setBusy] = useState(false);
  const editor = useRecipeDraft(t, options);
  const { draft, savedRecipe, dirty, argsDrafts, issues, applyRecipe, patchDraft,
    updateStep, updateArgs, moveStep, removeStep, addStep, validatedSteps } = editor;
  const editorState = useCapabilityDraft(active, dirty, onDirtyChange);
  const run = useRecipeRun({ t, draft, savedRecipe, dirty, active, onError: setError });
  const { runProjectId, setRunProjectId, plan, prepareError, preparing, runs, runDetail,
    running, confirmQueue, confirmIndex, startRun, approveCurrent, cancelConfirm, openRun, cancelRun } = run;
  const busy = saving || run.busy;
  useEffect(() => {
    const latest = runs?.items[0];
    if (!latest) return;
    setRecipes(items => items.map(item => item.id === latest.recipeId
      ? { ...item, lastRunAt: latest.startedAt, lastRunStatus: latest.status } : item));
  }, [runs]);
  const selectionRequest = useRef(0);
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [exportText, setExportText] = useState<string | null>(null);
  const [includeSecretArgs, setIncludeSecretArgs] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  useEffect(() => () => { selectionRequest.current += 1; }, []);

  const load = useCallback(async () => {
    setLoading(true);
    if (!editorState.current.dirty) setError(null);
    try {
      const [nextRecipes, projectResponse] = await Promise.all([
        capabilityRecipeList(),
        workspaceProjectList().catch(() => ({ projects: [] })),
      ]);
      setRecipes(nextRecipes);
      setProjects(projectResponse.projects.map((project) => ({ id: project.id, name: project.name })));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [editorState]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    setOptions(null);
    void capabilityPickerOptions(draft?.projectId || runProjectId || null).then((next) => {
      if (alive) setOptions(next);
    }).catch((e) => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [active, draft?.projectId, runProjectId]);

  useEffect(() => {
    if (dirty) setNotice(null);
  }, [dirty]);

  const projectName = useCallback(
    (id: string) => projects.find((project) => project.id === id)?.name ?? null,
    [projects],
  );

  async function openRecipe(id: string) {
    const request = ++selectionRequest.current;
    setBusy(true); setError(null);
    try {
      const recipe = await capabilityRecipeGet(id);
      if (request === selectionRequest.current) applyRecipe(recipe);
    } catch (e) { if (request === selectionRequest.current) setError(errorMessage(e)); }
    finally { if (request === selectionRequest.current) setBusy(false); }
  }

  function requestSelect(id: string) {
    if (busy) return;
    if (dirty) { setDiscardTarget(id); return; }
    selectRecipe(id);
  }

  function selectRecipe(id: string) {
    setNotice(null);
    if (id === "new") { selectionRequest.current += 1; editor.newRecipe(); }
    else void openRecipe(id);
  }

  async function save() {
    if (!draft) return;
    const steps = validatedSteps();
    if (!steps) return;
    const request = selectionRequest.current;
    setBusy(true); setError(null);
    try {
      const saved = await capabilityRecipeSave({
        id: draft.id, name: draft.name.trim(), description: draft.description,
        projectId: draft.projectId || null, enabled: draft.enabled, steps,
      });
      if (request !== selectionRequest.current) return;
      applyRecipe(saved);
      setNotice(t("cap.recipe.saved"));
      if (editorState.current.active) await load();
    } catch (e) { if (request === selectionRequest.current) setError(errorMessage(e)); }
    finally { if (request === selectionRequest.current) setBusy(false); }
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
      applyRecipe(null);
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

  const currentConfirm = confirmQueue[confirmIndex] ?? null;
  const confirmStep = currentConfirm && draft ? draft.steps[currentConfirm.index] : undefined;

  return (
    <div className="cap-section rcp-section">
      <div className="cap-toolbar">
        <strong className="cap-card-title">{t("cap.recipe.listTitle")}</strong>
        <span className="cap-toolbar-spacer" />
        <button type="button" className="btn sm" disabled={busy || dirty} onClick={() => setImportOpen(true)}>
          <Upload size={13} aria-hidden="true" /> {t("cap.recipe.import")}
        </button>
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => requestSelect("new")}>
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
              onSelect={requestSelect}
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
                  onChange={(checked) => patchDraft({ enabled: checked })}
                  disabled={busy}
                />
                <span className="cap-toolbar-spacer" />
                {dirty ? <span className="cap-muted">{t("cap.ctx.unsaved")}</span> : null}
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
                    <button type="button" className="btn sm" disabled={busy || dirty} onClick={() => void duplicate()}>
                      <Copy size={12} aria-hidden="true" /> {t("cap.duplicate")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => void exportRecipe(false)}>
                      <Download size={12} aria-hidden="true" /> {t("cap.export")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy || running} onClick={() => setDeleteOpen(true)}>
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
                      onChange={(event) => patchDraft({ name: event.target.value })}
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
                      onChange={(event) => patchDraft({ description: event.target.value })}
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
                      onChange={(value) => patchDraft({ projectId: value })}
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
                    key={step.editorId}
                    t={t}
                    step={step}
                    index={index}
                    total={draft.steps.length}
                    options={options}
                    argsText={argsDrafts[step.editorId]}
                    disabled={busy || running}
                    issues={issues.filter((issue) => issue.stepId === step.editorId).map((issue) => issue.message)}
                    onStepChange={updateStep}
                    onArgsText={updateArgs}
                    onRemove={removeStep}
                    onMove={moveStep}
                  />
                ))}
                {draft.steps.length >= MAX_STEPS ? (
                  <p className="cap-muted">{t("cap.recipe.stepCountMax")}</p>
                ) : (
                  <div className="cap-inline">
                    <button type="button" className="btn sm" disabled={busy || running} onClick={() => addStep("knowledge_search")}>
                      <Plus size={12} aria-hidden="true" /> {t("cap.recipe.step.knowledge")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy || running} onClick={() => addStep("mcp_tool")}>
                      <Plus size={12} aria-hidden="true" /> {t("cap.recipe.step.mcp")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy || running} onClick={() => addStep("save_note")}>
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
                savedVersion={savedRecipe?.updatedAt ?? null}
                dirty={dirty}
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
        open={active && discardTarget !== null}
        title={t("cap.ctx.discardTitle")}
        detail={t("cap.recipe.discardDetail")}
        confirmLabel={t("cap.ctx.discardTitle")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => { const target = discardTarget; setDiscardTarget(null); if (target) selectRecipe(target); }}
        onCancel={() => setDiscardTarget(null)}
      />

      <ConfirmDialog
        open={active && deleteOpen}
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
        open={active && currentConfirm !== null}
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
        open={active && exportText !== null}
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
        open={active && importOpen}
        onClose={() => setImportOpen(false)}
        title={t("cap.recipe.importTitle")}
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn primary"
              disabled={busy || !importText.trim()}
              onClick={() => void importRecipe()}
            >
              {t("cap.import")}
            </button>
            <button type="button" className="btn" onClick={() => setImportOpen(false)}>
              {t("common.cancel")}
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
