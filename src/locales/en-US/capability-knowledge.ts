// Capability center knowledge workspace messages (per-domain file).
// Only keys added by the D1 knowledge workbench; legacy keys remain in capture.ts.

export const messages = {
  "cap.kb.link.nameUnavailable": "Name unavailable",
  "cap.kb.link.annotation": "Label: {label}",
  "cap.kb.link.savedLabelHint": "Showing saved label; not matched to current options · ID: {id}",
  "cap.kb.link.unresolvedHint": "Target name has not been resolved · ID: {id}",
  "cap.kb.usage.title": "Use in AI tasks",
  "cap.kb.usage.hint": "Bind this knowledge base in Project context, or add a Knowledge search step in Capability recipes. To use a global base in a project, first link its documents to that project under Linked resources.",
  "cap.kb.import.documents": "Documents from this import",
  "cap.kb.import.documentsTruncated": "Showing {shown} of {total} documents here. Find the rest in the knowledge base document list.",
  "cap.kb.import.viewDocument": "View document",
  "cap.kb.import.openDocument": "View document: {title}",
  "cap.kb.link.projectScopeHint": "In the project view, link only this project or its tasks. Manage other link types in All or Global.",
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
  "cap.kb.filter.empty": "No documents match the filters",
  "cap.kb.filter.emptyHint":
    "No results for the current status/source filters. Clear them to see all documents.",
  "cap.kb.filter.clear": "Clear filters",
  "cap.kb.search.rank": "Rank {rank}",
  "cap.kb.search.scopeHint":
    "Full-text search only covers indexed documents; status filters do not apply to search.",
  "cap.kb.search.clear": "Exit search",
  "cap.kb.search.error": "Search failed, please retry",
  "cap.kb.search.moreError": "Failed to load more search results",
  "cap.kb.search.hitStatus": "Status {status}",
  "cap.kb.search.noResultHint":
    "No match for \"{query}\" in the current scope. Try another keyword or scope.",
  "cap.kb.docsLoadError": "Failed to load documents",
  "cap.kb.moreError": "Failed to load more documents",
  "cap.kb.match.titleExact": "Title exact match",
  "cap.kb.match.titlePrefix": "Title prefix match",
  "cap.kb.match.titleContains": "Title contains match",
  "cap.kb.match.body": "Body hit",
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
  "cap.kb.import.needPath": "Please enter or pick a file/folder path",
  "cap.kb.import.needNote": "Please select a note to import",
  "cap.kb.import.needCapture": "Please select a capture to import",
  "cap.kb.import.needText": "Please enter both a title and content",
  "cap.kb.import.itemsTruncated":
    "Only the first {shown} detail rows are shown; {total} items were processed and counts are complete.",

  // ── Related entity picker ──
  "cap.kb.link.kind.task": "Task",
  "cap.kb.link.kind.project": "Project",
  "cap.kb.link.kind.note": "Note",
  "cap.kb.link.kind.agent_session": "Agent session",
  "cap.kb.link.kind.workflow": "Workflow",
  "cap.kb.link.kind.file": "File",
  "cap.kb.link.pickerPlaceholder": "Search and select a target",
  "cap.kb.link.optionsLoading": "Loading selectable targets…",
  "cap.kb.link.optionsError": "Failed to load selectable targets",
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
  "cap.kb.detail.tab.content": "Content",
  "cap.kb.detail.tab.diagnostics": "Diagnostics",
  "cap.kb.detail.tab.links": "Links",
  "cap.kb.detail.chunks": "Index chunks",
  "cap.kb.detailLoadError": "Failed to load document detail",
  "cap.kb.link.emptyHint": "No linked resources yet. Add one with the search picker below.",

  // ── Document reader ──
  "cap.kb.reader.reading": "Reading",
  "cap.kb.reader.source": "Source",
  "cap.kb.reader.markdownTruncated": "Markdown exceeded the parse budget; only parsed content is rendered.",
  "cap.kb.reader.jsonTruncated": "JSON exceeded the parse budget; only the first {nodes} nodes are shown.",
  "cap.kb.reader.csvTruncated":
    "The table exceeded the parse budget; only part of the rows/columns are shown. See source for full content.",
  "cap.kb.reader.linesTruncated": "Content exceeds {lines} lines; only the first {lines} lines are rendered.",
  "cap.kb.reader.highlightOff": "Content is too long; syntax highlighting is off and plain text is shown.",
  "cap.kb.reader.htmlExtracted":
    "HTML was indexed as extracted text; this shows the extracted plain text, not the original HTML source.",
  "cap.kb.reader.jsonInvalid": "Failed to parse JSON: {message}",

  // ── Chunk diagnostics ──
  "cap.kb.chunks.empty": "No chunks to show (the document may not be indexed yet).",
  "cap.kb.chunks.ordinal": "Chunk {ordinal}",
  "cap.kb.chunks.offset": "Character offset {offset}",
  "cap.kb.chunks.hit": "Search hit",
  "cap.kb.chunks.loaded": "Loaded {loaded} / {total}",

  // ── Knowledge navigation ──
  "cap.kb.favorite.add": "Favorite knowledge base",
  "cap.kb.favorite.remove": "Unfavorite knowledge base",

  // ── Shared state and layout ──
  "cap.kb.backToNav": "Back to knowledge bases",
  "cap.kb.backToList": "Back to document list",
  "cap.kb.collapse": "Collapse sidebar",
  "cap.kb.expand": "Expand sidebar",
  "cap.kb.loading": "Loading…",
  "cap.kb.loadError": "Failed to load, please retry",
  "cap.kb.scope.projectNone": "No project context",

  // ── Round 2: empty states, toolbar groups, search draft, action feedback ──
  "cap.kb.listTitle": "Knowledge",
  "cap.kb.listsLoadError": "Failed to load knowledge bases",
  "cap.kb.refreshing": "Refreshing the current view…",
  "cap.kb.rebuilding": "Rebuilding…",
  "cap.kb.group.import": "Import sources",
  "cap.kb.group.query": "Search and filters",
  "cap.kb.group.manage": "Document management",
  "cap.kb.onboarding.title": "Create your first knowledge base",
  "cap.kb.onboarding.hint": "Create a knowledge base to add files, notes, or text and search their contents.",
  "cap.kb.scopeEmpty.project.title": "No knowledge bases in this project",
  "cap.kb.scopeEmpty.projectNamedTitle": "No knowledge bases in {name}",
  "cap.kb.scopeEmpty.project.hint": "Create a knowledge base for this project, then add files, notes, or text.",
  "cap.kb.scopeEmpty.global.title": "No global knowledge bases",
  "cap.kb.scopeEmpty.global.hint": "Choose Global when creating a knowledge base to make it available across projects.",
  "cap.kb.scopeEmpty.unowned.title": "No unassigned knowledge bases",
  "cap.kb.scopeEmpty.unowned.hint": "Knowledge bases that need to be reassigned appear here.",
  "cap.kb.scopeEmpty.showAll": "View all knowledge bases",
  "cap.kb.emptyKb.title": "\"{name}\" is empty",
  "cap.kb.emptyKb.count": "{count} docs",
  "cap.kb.emptyKb.hint":
    "Pick a source to start importing; after import you can search, read and inspect index diagnostics here.",
  "cap.kb.source.file": "Pick a single file",
  "cap.kb.source.folder": "Import a whole folder",
  "cap.kb.source.note": "Pick from notes",
  "cap.kb.source.capture": "Pick from captures",
  "cap.kb.source.text": "Paste text directly",
  "cap.kb.header.docTotal": "Docs {total}",
  "cap.kb.header.searchTotal": "Matches {total}",
  "cap.kb.header.searchLoading": "Searching…",
  "cap.kb.search.draft": "Draft not submitted: press Enter or click Search",
  "cap.kb.search.active": "Searching: \"{query}\"",
  "cap.kb.search.draftChanged":
    "Draft differs from the submitted query; current results still belong to \"{query}\"",
  "cap.kb.import.toast":
    "Import finished: {imported} imported, {failed} failed, {duplicates} duplicates, {skipped} skipped",
  "cap.kb.favorite.added": "Knowledge base favorited",
  "cap.kb.favorite.removed": "Knowledge base unfavorited",
  "cap.kb.link.added": "Link added",
  "cap.kb.link.removed": "Link removed",
  "cap.kb.link.adding": "Adding…",
};
