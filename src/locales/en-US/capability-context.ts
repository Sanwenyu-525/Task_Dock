export const messages = {
  // Capability center context workspace v118 messages (per-domain file).

  // ── Profile list ──────────────────────────────────────────────
  "cap.ctx.scope.global": "Global",
  "cap.ctx.scope.project": "Project",
  "cap.ctx.scope.orphaned": "Orphaned",
  "cap.ctx.defaultBadge": "Default",
  "cap.ctx.setDefault": "Set as default",
  "cap.ctx.defaultDeleteHint":
    "This profile is the explicit default for its project. After deletion the project has no default profile; tasks without an explicit binding fall back to the safe fallback policy.",
  "cap.ctx.entrySummary": "{kb} KB · {skills} skills · {tools} tools · {tasks} tasks",
  "cap.ctx.setDefaultDone": "Profile set as project default",
  "cap.ctx.setDefaultError": "Set as default failed: {error}",
  "cap.ctx.nameRequired": "Profile name cannot be empty",
  "cap.ctx.orphanHint": "The original project was deleted. Confirm bound resources are still available before converting to global.",

  // ── Resource pickers ───────────────────────────────────────────
  "cap.ctx.resourceSection": "Resource configuration",
  "cap.ctx.pickKb": "Select knowledge bases",
  "cap.ctx.pickSkills": "Select skills",
  "cap.ctx.pickTools": "Select MCP tools",
  "cap.ctx.pickTasks": "Select tasks",
  "cap.ctx.pickerSearch": "Search candidates…",
  "cap.ctx.pickerEmpty": "No options available",
  "cap.ctx.pickerSelected": "{count} selected",
  "cap.ctx.scopeHint": "Scope: {scope}",
  "cap.ctx.riskHint": "Risk: {risk}",
  "cap.ctx.optionsLoading": "Loading candidates…",
  "cap.ctx.optionsError": "Failed to load candidates: {error}",

  // ── Assembly preview ─────────────────────────────────────────
  "cap.ctx.previewSection": "Assembly preview",
  "cap.ctx.previewRun": "Refresh preview",
  "cap.ctx.previewLoading": "Assembling…",
  "cap.ctx.previewError": "Assembly preview failed: {error}",
  "cap.ctx.previewEmpty": "No preview yet. Adjust resource bindings and click “Assemble preview”.",
  "cap.ctx.previewProfile": "Profile: {name}",
  "cap.ctx.previewProject": "Project: {project}",
  "cap.ctx.previewNoProject": "Project: none",
  "cap.ctx.queryLabel": "Search keywords",
  "cap.ctx.budgetTitle": "Character budget",
  "cap.ctx.budgetUsed": "{used} / {max} chars used",
  "cap.ctx.budgetTruncated": "Budget truncated: content over the limit was not assembled",
  "cap.ctx.sectionChars": "{chars} chars",
  "cap.ctx.excludedTitle": "Excluded resources",
  "cap.ctx.excludedEmpty": "No excluded resources",
  "cap.ctx.excludedReason": "Reason: {reason}",

  // ── Task-level binding ─────────────────────────────────────────
  "cap.ctx.taskBindingSection": "Task-level profile binding",
  "cap.ctx.bindingTask": "Task",
  "cap.ctx.bindingCurrent": "Current binding",
  "cap.ctx.bindingProfile": "Bind profile",
  "cap.ctx.bindingNone": "No profile bound",
  "cap.ctx.bindingUnbind": "Unbind",
  "cap.ctx.bindingSave": "Save binding",
  "cap.ctx.bindingCleared": "Task binding removed",
  "cap.ctx.bindingSaved": "Task binding saved",
  "cap.ctx.bindingHint":
    "A task's explicit profile takes priority over the project default. When unbound, the project default and safe fallback policy apply.",

  // ── States and boundary notes ─────────────────────────────────
  "cap.ctx.agentAccessNote":
    "The Agent's actual accessible resources follow the Agent identity authorization (agent_access). This page only previews assembly; it does not change Agent permissions or context-loading logic.",
  "cap.ctx.discardTitle": "Discard unsaved changes?",
  "cap.ctx.discardDetail": "This profile has unsaved changes. Switching profiles or leaving the page will lose the draft.",
  "cap.ctx.conflict": "Scope conflict: the project or some resources bound to this profile are no longer available. Check ownership and save again.",
  "cap.ctx.notFound": "This profile does not exist or has been deleted.",
  "cap.ctx.loadError": "Failed to load contexts: {error}",
  "cap.ctx.saveError": "Save failed: {error}",
  "cap.ctx.deleteError": "Delete failed: {error}",
} as const;
