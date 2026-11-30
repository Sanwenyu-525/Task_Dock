// Capability center knowledge workspace messages (per-domain file).
// Only keys added by the D1 knowledge workbench; legacy keys remain in capture.ts.

export const messages = {
  // ── Left column: scope navigation and stats ──
  "cap.kb.nav.title": "Knowledge navigation",
  "cap.kb.nav.globalStats": "Global stats",
  "cap.kb.nav.viewStats": "Current view",
  "cap.kb.nav.group.global": "Global",
  "cap.kb.nav.group.project": "Project",
  "cap.kb.nav.group.workspace": "Workspace",
  "cap.kb.nav.group.unowned": "Unassigned",
  "cap.kb.nav.counts": "{docs} docs · {indexed} indexed · {failed} failed",

  // ── Middle column: filters and search results ──
  "cap.kb.filter.source": "Source type",
  "cap.kb.filter.source.all": "All sources",
  "cap.kb.search.rank": "Rank {rank}",
  "cap.kb.search.hitStatus": "Status {status}",
  "cap.kb.search.noResultHint":
    "No match for \"{query}\" in the current scope. Try another keyword or scope.",
  "cap.kb.docs.emptyAction": "Import material from the entries below",
  "cap.kb.more": "Load more",

  // ── Import report ──
  "cap.kb.import.reportTitle": "Last import result",
  "cap.kb.import.item.imported": "Imported",
  "cap.kb.import.item.skipped": "Skipped",
  "cap.kb.import.item.duplicate": "Duplicate",
  "cap.kb.import.item.failed": "Failed",
  "cap.kb.import.failedReason": "{path}: {reason}",
  "cap.kb.import.retry": "Retry",
  "cap.kb.import.notePlaceholder": "Search and select a note",
  "cap.kb.import.capturePlaceholder": "Search and select a capture",

  // ── Related entity picker ──
  "cap.kb.link.kind.task": "Task",
  "cap.kb.link.kind.project": "Project",
  "cap.kb.link.kind.note": "Note",
  "cap.kb.link.kind.agent_session": "Agent session",
  "cap.kb.link.kind.workflow": "Workflow",
  "cap.kb.link.kind.file": "File",
  "cap.kb.link.pickerPlaceholder": "Search and select a target",
  "cap.kb.link.optionsLoading": "Loading selectable targets…",
  "cap.kb.link.unsupported.session":
    "No Agent session picker is available yet. Pick from the Agent session page first; entering internal IDs is not supported in this version.",
  "cap.kb.link.unsupported.file":
    "No file picker is available yet. Confirm the source in the file workspace first; entering internal IDs is not supported in this version.",

  // ── Right column: metadata and index diagnostics ──
  "cap.kb.detail.mime": "Type",
  "cap.kb.detail.hash": "Content hash",
  "cap.kb.detail.updatedAt": "Updated at",
  "cap.kb.detail.diagnostics": "Index diagnostics",
  "cap.kb.detail.chunkLocate": "Search chunk offset {offset}",
  "cap.kb.detail.noChunkLocate": "No chunk located from search yet",

  // ── Shared state and layout ──
  "cap.kb.collapse": "Collapse sidebar",
  "cap.kb.expand": "Expand sidebar",
  "cap.kb.loading": "Loading…",
  "cap.kb.loadError": "Failed to load, please retry",
  "cap.kb.scope.projectNone": "No project context",
};
