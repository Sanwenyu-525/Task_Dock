//! 配方列表（左栏）：全局模板与项目配方分组展示；展示步骤数、启用状态与最近运行。

import { Play } from "lucide-react";
import { EmptyState, StatusBadge } from "../../ui";
import type { CapabilityRecipeSummary } from "../../../lib/bridge";
import { runStatusLabel, runStatusTone, type Translator } from "./shared";
import { formatCapabilityTime } from "../formatTime";

export interface RecipeListProps {
  t: Translator;
  recipes: readonly CapabilityRecipeSummary[];
  selectedId: string | null;
  busy: boolean;
  projectName: (id: string) => string | null;
  onSelect: (id: string) => void;
}

export default function RecipeList({
  t,
  recipes,
  selectedId,
  busy,
  projectName,
  onSelect,
}: RecipeListProps) {
  const globalRecipes = recipes.filter((recipe) => !recipe.projectId);
  const projectRecipes = recipes.filter((recipe) => Boolean(recipe.projectId));

  function renderItem(recipe: CapabilityRecipeSummary) {
    const owner = recipe.projectId ? projectName(recipe.projectId) : null;
    return (
      <button
        key={recipe.id}
        type="button"
        className={`cap-list-item${recipe.id === selectedId ? " active" : ""}`}
        aria-pressed={recipe.id === selectedId}
        disabled={busy}
        onClick={() => onSelect(recipe.id)}
      >
        <span className="cap-list-title">
          <span className="cap-ellipsis">{recipe.name}</span>
          {!recipe.enabled ? (
            <StatusBadge tone="neutral" size="sm">
              {t("cap.disabled")}
            </StatusBadge>
          ) : null}
        </span>
        {recipe.description && <span className="rcp-list-description">{recipe.description}</span>}
        <span className="cap-list-meta">
          {t("cap.recipe.stepCount", { count: recipe.stepCount })}
          {owner ? ` · ${t("cap.recipe.ownerProject", { name: owner })}` : ""}
        </span>
        <span className="cap-list-meta">
          {recipe.lastRunStatus ? (
            <StatusBadge tone={runStatusTone(recipe.lastRunStatus)} size="sm">
              {runStatusLabel(t, recipe.lastRunStatus)}
            </StatusBadge>
          ) : (
            t("cap.recipe.lastRunNone")
          )}
          {recipe.lastRunAt ? ` · ${formatCapabilityTime(recipe.lastRunAt)}` : ""}
        </span>
      </button>
    );
  }

  if (recipes.length === 0) {
    return (
      <EmptyState
        title={t("cap.recipe.empty")}
        hint={t("cap.recipe.emptyHint")}
        icon={<Play size={18} />}
      />
    );
  }

  return (
    <div className="cap-list rcp-list">
      {globalRecipes.length > 0 ? (
        <>
          <div className="rcp-group-title">{t("cap.recipe.group.global")}</div>
          {globalRecipes.map(renderItem)}
        </>
      ) : null}
      {projectRecipes.length > 0 ? (
        <>
          <div className="rcp-group-title">{t("cap.recipe.group.project")}</div>
          {projectRecipes.map(renderItem)}
        </>
      ) : null}
    </div>
  );
}
