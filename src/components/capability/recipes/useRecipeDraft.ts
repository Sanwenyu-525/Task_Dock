//! 配方编辑身份与保存状态；本地 editorId 不进入后端持久化契约。
import { useState } from "react";
import type { CapabilityPickerOptions, CapabilityRecipe, CapabilityRecipeStep } from "../../../lib/bridge";
import { MAX_STEPS, validateRecipe, type Translator, type ValidationIssue } from "./shared";

type EditorStep = CapabilityRecipeStep & { editorId: string };
export interface RecipeDraft {
  id?: string;
  name: string;
  description: string;
  enabled: boolean;
  projectId: string;
  steps: EditorStep[];
}
type DraftIssue = ValidationIssue & { stepId: string | null };

export function useRecipeDraft(t: Translator, options: CapabilityPickerOptions | null) {
  const [draft, setDraft] = useState<RecipeDraft | null>(null);
  const [savedRecipe, setSavedRecipe] = useState<CapabilityRecipe | null>(null);
  const [dirty, setDirty] = useState(false);
  const [argsDrafts, setArgsDrafts] = useState<Record<string, string>>({});
  const [issues, setIssues] = useState<DraftIssue[]>([]);

  function applyRecipe(recipe: CapabilityRecipe | null) {
    setDraft(recipe ? {
      id: recipe.id, name: recipe.name, description: recipe.description,
      enabled: recipe.enabled, projectId: recipe.projectId ?? "",
      steps: recipe.steps.map((step) => ({ ...step, editorId: crypto.randomUUID() })),
    } : null);
    setSavedRecipe(recipe);
    setArgsDrafts({});
    setIssues([]);
    setDirty(false);
  }

  function newRecipe() {
    applyRecipe(null);
    setDraft({ name: "", description: "", enabled: true, projectId: "", steps: [] });
    setDirty(true);
  }

  function patchDraft(patch: Partial<RecipeDraft>) {
    setDraft((current) => current ? { ...current, ...patch } : current);
    setDirty(true);
  }

  function updateStep(index: number, next: CapabilityRecipeStep) {
    if (!draft) return;
    patchDraft({ steps: draft.steps.map((step, i) => i === index ? { ...next, editorId: step.editorId } : step) });
    setIssues((current) => current.filter((issue) => issue.stepId !== draft.steps[index].editorId));
  }

  function updateArgs(index: number, text: string) {
    if (!draft) return;
    const id = draft.steps[index].editorId;
    setArgsDrafts((current) => ({ ...current, [id]: text }));
    setIssues((current) => current.filter((issue) => issue.stepId !== id));
    setDirty(true);
  }

  function moveStep(index: number, delta: -1 | 1) {
    if (!draft) return;
    const target = index + delta;
    if (target < 0 || target >= draft.steps.length) return;
    const steps = [...draft.steps];
    [steps[index], steps[target]] = [steps[target], steps[index]];
    patchDraft({ steps });
  }

  function removeStep(index: number) {
    if (!draft) return;
    const id = draft.steps[index].editorId;
    patchDraft({ steps: draft.steps.filter((step) => step.editorId !== id) });
    setArgsDrafts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
    setIssues((current) => current.filter((issue) => issue.stepId !== id));
  }

  function addStep(type: CapabilityRecipeStep["type"]) {
    if (!draft || draft.steps.length >= MAX_STEPS) return;
    const firstTool = options?.mcpTools[0];
    const step: CapabilityRecipeStep = type === "knowledge_search"
      ? { type, kbIds: [], query: "", limit: 5 }
      : type === "mcp_tool"
        ? { type, serverId: firstTool?.serverId ?? "", toolName: firstTool?.toolName ?? "", args: {}, highRisk: firstTool?.riskLevel === "high" }
        : { type, title: "" };
    patchDraft({ steps: [...draft.steps, { ...step, editorId: crypto.randomUUID() }] });
  }

  function validatedSteps(): CapabilityRecipeStep[] | null {
    if (!draft) return null;
    const indexedArgs = Object.fromEntries(draft.steps.map((step, index) => [index, argsDrafts[step.editorId]]));
    const found = validateRecipe(t, draft.name, draft.steps, indexedArgs);
    setIssues(found.map((issue) => ({ ...issue, stepId: issue.stepIndex === null ? null : draft.steps[issue.stepIndex].editorId })));
    if (found.length) return null;
    return draft.steps.map(({ editorId, ...step }) => step.type === "mcp_tool"
      ? { ...step, args: JSON.parse((argsDrafts[editorId] ?? JSON.stringify(step.args ?? {})) || "{}") }
      : step);
  }

  return { draft, savedRecipe, dirty, argsDrafts, issues, applyRecipe, newRecipe,
    patchDraft, updateStep, updateArgs, moveStep, removeStep, addStep, validatedSteps };
}
