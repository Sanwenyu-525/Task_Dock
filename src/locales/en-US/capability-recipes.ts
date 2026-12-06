export const messages = {
  // Capability center recipes workspace v118 messages (per-domain file).

  // ── List groups ────────────────────────────────────────────────
  "cap.recipe.group.global": "Global templates",
  "cap.recipe.group.project": "Project recipes",
  "cap.recipe.ownerProject": "Project: {name}",
  "cap.recipe.noProject": "Global template",
  "cap.recipe.lastRun": "Last run: {status} · {time}",
  "cap.recipe.lastRunNone": "Never run",
  "cap.recipe.newOwnerProject": "Owning project (empty: global template)",

  // ── Step orchestration ────────────────────────────────────────
  "cap.recipe.stepSettings": "Step configuration",
  "cap.recipe.moveUp": "Move up",
  "cap.recipe.moveDown": "Move down",
  "cap.recipe.insertStep": "Insert step",
  "cap.recipe.removeStep": "Remove step",
  "cap.recipe.stepCountMax": "Maximum 20 steps reached",
  "cap.recipe.argsEditor": "Args JSON editor",

  // ── Pre-save validation ───────────────────────────────────────
  "cap.recipe.validation.nameRequired": "Recipe name cannot be empty",
  "cap.recipe.validation.kbRequired": "A knowledge search step must select at least one knowledge base",
  "cap.recipe.validation.queryRequired": "A knowledge search step needs a query",
  "cap.recipe.validation.limitRange": "Limit must be between 1 and 20",
  "cap.recipe.validation.toolRequired": "An MCP step must select a server and tool",
  "cap.recipe.validation.argsInvalid": "Args JSON is invalid: {error}",
  "cap.recipe.validation.noteTitleRequired": "A save-note step needs a title",

  // ── Run checker ───────────────────────────────────────────────
  "cap.recipe.runChecker": "Run checker",
  "cap.recipe.savedVersion": "Saved version: {version}",
  "cap.recipe.saveBeforeRun": "Save your recipe changes before preparing and running the saved version.",
  "cap.recipe.versionChanged": "The recipe changed in another window. Select it again to load the latest version before running.",
  "cap.recipe.discardDetail": "This recipe has unsaved changes. Switching will discard the draft.",
  "cap.recipe.kbScopeHint": "With no knowledge base selected, search the documents visible in the current run scope.",
  "cap.recipe.prepareTitle": "Run check result",
  "cap.recipe.selectProject": "Run project",
  "cap.recipe.globalScopeNote":
    "When a global template reads project-private resources, a project must be selected before running; without one the backend blocks cross-project reads.",
  "cap.recipe.blockedTitle": "Blocked: cannot run",
  "cap.recipe.blockReason": "{index}. {reason}",
  "cap.recipe.warningsTitle": "Warnings",
  "cap.recipe.requiresConfirmation": "Confirmation required",
  "cap.recipe.riskLevel": "Risk: {level}",
  "cap.recipe.prepareError": "Run check failed: {error}",
  "cap.recipe.confirmStepTitle": "Confirm step {index}",
  "cap.recipe.confirmStepTool": "Tool: {server} / {tool}",
  "cap.recipe.confirmStepArgs": "Args: {args}",
  "cap.recipe.confirmStepApprove": "Confirm and continue",
  "cap.recipe.cancelRun": "Cancel run",
  "cap.recipe.runCanceled": "Run cancelled; later steps were not started",

  // ── Step / run status ─────────────────────────────────────────
  "cap.recipe.stepStatus.pending": "Pending",
  "cap.recipe.stepStatus.running": "Running",
  "cap.recipe.stepStatus.succeeded": "Succeeded",
  "cap.recipe.stepStatus.failed": "Failed",
  "cap.recipe.stepStatus.indeterminate": "Unknown result",
  "cap.recipe.stepStatus.skipped": "Skipped",
  "cap.recipe.stepStatus.cancelled": "Cancelled",
  "cap.recipe.stepDuration": "{ms} ms",
  "cap.recipe.stepError": "Error: {error}",
  "cap.recipe.stepUnknownResult": "External side effects may have occurred; result is unknown. Do not retry automatically.",
  "cap.recipe.stepOutput": "Step output",
  "cap.recipe.runsEmpty": "No runs yet.",
  "cap.recipe.runStatus.blocked": "Blocked",
  "cap.recipe.runStatus.cancelled": "Cancelled",
  "cap.recipe.runStatus.indeterminate": "Unknown result",
} as const;
