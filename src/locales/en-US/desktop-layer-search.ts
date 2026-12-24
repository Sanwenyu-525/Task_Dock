//! Desktop layer · cabin search and quick commands strings.
//! Owned by the search & quick commands module; keys keep the `desktopLayer.*` prefix.

export const messages = {
  "desktopLayer.search.sectionCommands": "Quick commands",
  "desktopLayer.search.sectionFiles": "Desktop files",
  "desktopLayer.search.sectionShelf": "Shelf tray",
  "desktopLayer.search.metaFile": "File",
  "desktopLayer.search.metaFolder": "Folder",

  "desktopLayer.search.cmdFocusStart": "Start focus",
  "desktopLayer.search.cmdFocusEnd": "End focus",
  "desktopLayer.search.cmdFocusDesc": "Tidy desktop icons and start a focus session",
  "desktopLayer.search.cmdFocusHint": "Focus",

  "desktopLayer.search.cmdSceneCoding": "Switch to coding scene",
  "desktopLayer.search.cmdSceneWriting": "Switch to writing scene",
  "desktopLayer.search.cmdSceneDaily": "Switch to daily scene",
  "desktopLayer.search.cmdSceneDesc": "Switch the current desktop layer scene",
  "desktopLayer.search.cmdSceneHint": "Scene",

  "desktopLayer.search.cmdTidy": "Tidy desktop",
  "desktopLayer.search.cmdTidyDesc": "Sort loose inbox files into zones, undoable",
  "desktopLayer.search.cmdTidyHint": "Tidy",

  "desktopLayer.search.cmdOpenTray": "Open shelf tray",
  "desktopLayer.search.cmdOpenTrayDesc": "View files staged in the tray",
  "desktopLayer.search.cmdOpenTrayHint": "Shelf",

  "desktopLayer.search.cmdOpenWorkbenchShelf": "Open workbench shelf",
  "desktopLayer.search.cmdOpenWorkbenchShelfDesc": "Jump to the full shelf panel",
  "desktopLayer.search.cmdOpenWorkbenchTasks": "Open workbench tasks",
  "desktopLayer.search.cmdOpenWorkbenchTasksDesc": "View all pending tasks",
  "desktopLayer.search.cmdWorkbenchHint": "Workbench",

  "desktopLayer.search.cmdOpenNote": "Open desktop note",
  "desktopLayer.search.cmdOpenNoteDesc": "Quick memo pinned to the wallpaper",
  "desktopLayer.search.cmdOpenNoteHint": "Note",

  "desktopLayer.search.tidyEmpty": "Nothing in the inbox zone to organize",
  "desktopLayer.search.tidyApplied": "Organized {count} item(s); only zones changed, files not moved",
  "desktopLayer.search.tidyUndo": "Undo",
  "desktopLayer.search.tidyTitle": "Tidy desktop",
  "desktopLayer.search.tidyDesc": "Sort {count} inbox item(s) by type; zones only, files stay put",
  "desktopLayer.search.tidyCounts": "Projects {dev} · Docs {docs} · Apps {apps}",
  "desktopLayer.search.tidyCancel": "Cancel",
  "desktopLayer.search.tidyConfirm": "Tidy",
  "desktopLayer.search.tidyUndone": "Tidy undone",
  "desktopLayer.search.tidyFailed": "Tidy failed: {reason}",
} as const;
