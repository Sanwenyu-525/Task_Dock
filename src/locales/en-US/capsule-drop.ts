export const messages = {

  // ── Inbox file drop: failed result → diagnostics center ──
  "capsule.inboxDrop.viewDiagnostics": "View diagnostics",
  "capsule.inboxDrop.diagnosticsBlocked": "Couldn't open Diagnostics: the current page is still saving. Try again shortly.",

  // ── Inbox file drop: drop into Recent shelf (reference mode) ──
  "capsule.inboxDrop.shelfDropHint": "Droppable",
  // Screen-reader text for the active state (visual short label is aria-hidden).
  "capsule.inboxDrop.shelfDropHintSr": "Droppable — release to stage",
  // Cursor is actually over the zone: state the release action explicitly.
  "capsule.inboxDrop.shelfDropHintOver": "Release to add",
  // Keep the title-row label short (narrow panels); the full typed hint goes to sr-only.
  "capsule.inboxDrop.shelfDropHintShortOver": "Release",
  // Empty shelf during a drag: icon + one line + accepted kinds.
  "capsule.inboxDrop.shelfDropEmptyTitle": "Drop files to stage them",
  "capsule.inboxDrop.shelfDropEmptyOverTitle": "Release to stage in Recent shelf",
  "capsule.inboxDrop.shelfDropEmptyDetail":
    "Files, folders, images, links and text are supported; by default only references are saved and originals aren't copied.",
  // Structured drop status row: short title, expandable detail, monospace code.
  "capsule.inboxDrop.noticeReadFailed": "Couldn't read the files",
  "capsule.inboxDrop.noticeReadFailedDetail":
    "The source provided file information that doesn't meet the requirements.",
  "capsule.inboxDrop.noticeUnsupported": "This content can't be staged",
  "capsule.inboxDrop.noticeTooLarge": "Content exceeds the size limit",
  "capsule.inboxDrop.noticeTooMany": "Too many files in one drop",
  "capsule.inboxDrop.noticeExpired": "This drag has ended",
  "capsule.inboxDrop.noticeDropFailed": "Drop failed",
  "capsule.inboxDrop.noticeShelfFailed": "Couldn't stage",
  "capsule.inboxDrop.noticePartial": "Some items weren't staged",
  "capsule.inboxDrop.noticeDetails": "Details",
  "capsule.inboxDrop.noticeHideDetails": "Hide details",
  "capsule.inboxDrop.shelfAdded": "Staged {added} item(s)",
  "capsule.inboxDrop.shelfPartial": "Partly staged: {added} succeeded, {failed} failed ({reason})",
  "capsule.inboxDrop.shelfFailed": "{failed} item(s) couldn't be staged: {reason}",
  "capsule.inboxDrop.shelfNothingToAdd": "No files to add",
  "capsule.inboxDrop.shelfAddError": "Couldn't stage files: {error}",
  // Paste current clipboard: clearly distinct from picking from clipboard history
  "capsule.inboxDrop.pasteSuccess": "Staged {added} item(s)",
  "capsule.inboxDrop.pastePartial": "Some content wasn't staged",
  "capsule.inboxDrop.pastePartialDetail":
    "{added} succeeded, {failed} failed, {skipped} skipped.",
  "capsule.inboxDrop.pasteEmpty": "Clipboard is empty",
  "capsule.inboxDrop.pasteEmptyDetail": "Copy text, an image, files, or a link, then try again.",
  "capsule.inboxDrop.pasteBusy": "Clipboard is in use",
  "capsule.inboxDrop.pasteBusyDetail": "Another app is using the clipboard. Try again shortly.",
  "capsule.inboxDrop.pasteTooLarge": "Clipboard content is too large",
  "capsule.inboxDrop.pasteTooLargeDetail": "Drop it in instead, or save it as a file first.",
  "capsule.inboxDrop.pasteUnsupported": "This clipboard content can't be staged",
  "capsule.inboxDrop.pasteUnsupportedDetail": "The current format has no safely storable form.",
  "capsule.inboxDrop.pasteFailed": "Paste failed",
  "capsule.inboxDrop.pasteFailedDetail": "Couldn't read or save the current clipboard content.",
  "capsule.inboxDrop.pasteSkipped": "Skipped {count} duplicate or empty path(s)",
  "capsule.inboxDrop.pasteDuplicates":
    "Staged {added} item(s); {count} match an existing item",
  "capsule.inboxDrop.pasteUnknownItem": "Clipboard content",
  "capsule.inboxDrop.pasteBusyStatus": "Pasting the current clipboard…",
  "capsule.inboxDrop.pasteBlockedEditing": "Editable fields keep the system paste action",

  // ── Universal cross-app drop: per-type "what happens on release" hints (v49) ──
  "capsule.inboxDrop.hintFiles": "Release to add files",
  "capsule.inboxDrop.hintImage": "Release to stage the image",
  "capsule.inboxDrop.hintLink": "Release to save the link",
  "capsule.inboxDrop.hintText": "Release to stage the text",
  "capsule.inboxDrop.hintVirtual": "Release to read and stage the attachment",
  "capsule.inboxDrop.hintMixed": "Release to stage each item by type",
  "capsule.inboxDrop.hintUnsupported": "This content can't be staged",
  "capsule.inboxDrop.dirBlocked": "This content can't be delivered to a folder",
  "capsule.inboxDrop.dragReading": "Reading dropped content…",
  "capsule.inboxDrop.dragUnsupported": "Unrecognized dropped content — nothing was staged",

  // ── Capsule · Inbox drop result bar ──
  "capsule.inboxDrop.retryFailed": "Retry failed ({count})",
  "capsule.inboxDrop.retryFailedAria": "Re-drop {count} failed or skipped item(s)",

  // ── Capsule · Inbox file drop (main) ──
  "capsule.inboxDrop.status.ok": "Succeeded",
  "capsule.inboxDrop.status.skipped": "Skipped",
  "capsule.inboxDrop.status.failed": "Failed",
  "capsule.inboxDrop.status.partial": "Partly completed",
  "capsule.inboxDrop.targetUnavailable": "\"{name}\": the folder is unavailable; nothing was delivered",
  "capsule.inboxDrop.flashFailed": "\"{name}\": {count} item(s) failed — see the result below",
  "capsule.inboxDrop.flashPartial": "\"{name}\": {count} item(s) partly completed — see the result below",
  "capsule.inboxDrop.flashFailedPartial":
    "\"{name}\": {failed} item(s) failed and {partial} partly completed — see the result below",
  "capsule.inboxDrop.dropFailed": "Delivery failed: {error}",
  "capsule.inboxDrop.emptyNone": "No file drop targets yet",
  "capsule.inboxDrop.emptyLoading": "Loading drop targets",
  "capsule.inboxDrop.addTargetFolder": "Add target folder",
  "capsule.inboxDrop.listAria": "File drop targets",
  "capsule.inboxDrop.removed": "Removed \"{name}\"; folders and files were not changed",
  "capsule.inboxDrop.releaseTo": "Release to deliver to \"{name}\"",
  "capsule.inboxDrop.dragHint": "Drop files onto a target card",
  "capsule.inboxDrop.hiddenTargets":
    "{count} target(s) aren't marked \"Show in the tool panel\"; enable them in the full panel.",
  "capsule.inboxDrop.resultSummary": "{success} succeeded · {skipped} skipped · {failed} failed",
  "capsule.inboxDrop.resultSummaryPartial":
    "{success} succeeded · {skipped} skipped · {partial} partly completed · {failed} failed",
  "capsule.inboxDrop.resultSummaryNamed":
    "{name}: {success} succeeded · {skipped} skipped · {failed} failed",
  "capsule.inboxDrop.resultSummaryNamedPartial":
    "{name}: {success} succeeded · {skipped} skipped · {partial} partly completed · {failed} failed",
  "capsule.inboxDrop.residual": "Possible leftover: {path}",
  "capsule.inboxDrop.allWritten": "All items were written to the target folder completely.",
  "capsule.inboxDrop.targetGone":
    "The target entry was removed; this result is kept — verify failed items manually in \"{path}\".",
  "capsule.inboxDrop.openTargetFolder": "Open target folder",
  "capsule.inboxDrop.collapse": "Collapse",
  "capsule.inboxDrop.addTarget": "Add target",
  "capsule.inboxDrop.save": "Save",
  "capsule.inboxDrop.manage": "Manage",
  "capsule.inboxDrop.modeMove": "Move · Delete source files",
  "capsule.inboxDrop.modeCopy": "Copy · Keep source files",
  // While hovering a target: answer only "what happens on release".
  "capsule.inboxDrop.releaseCopy": "Release to copy",
  "capsule.inboxDrop.releaseMove": "Release to move",
  "capsule.inboxDrop.openTargetAria": "Open the \"{name}\" folder",
  "capsule.inboxDrop.busyMove": "Moving {count} item(s)",
  "capsule.inboxDrop.busyCopy": "Copying {count} item(s)",
  "capsule.inboxDrop.unavailable": "Folder unavailable",
  "capsule.inboxDrop.moveTip": "Delete source files after delivery",
  "capsule.inboxDrop.copyTip": "Keep source files",
  "capsule.inboxDrop.cardMenuAria": "Actions for \"{name}\"",
  "capsule.inboxDrop.cardMoreAria": "More actions for \"{name}\"",
  "capsule.inboxDrop.moreTip": "More",
  "capsule.inboxDrop.edit": "Edit",
  "capsule.inboxDrop.moveUp": "Move up",
  "capsule.inboxDrop.moveDown": "Move down",
  "capsule.inboxDrop.remove": "Remove entry (don't delete files)",
  "capsule.inboxDrop.removeAria": "Remove \"{name}\"",
  "capsule.inboxDrop.removeConfirm": "Remove this entry? Folders and files stay.",
  "capsule.inboxDrop.removeBtn": "Remove",
} satisfies Record<keyof typeof import("../zh-CN/capsule-drop").messages, string>;
