//! Desktop shell · taskbar auto-hide strings.
//! Owned by the taskbar auto-hide module; keys keep the `desktopShell.*` / `settings.desktopShell.*` prefix.
export const messages = {
  "settings.desktopShell.autoHide": "Auto-hide taskbar",
  "settings.desktopShell.autoHideDesc":
    "When enabled, the three islands hide off the bottom edge; move the cursor to the bottom hot zone or onto an island to bring them back. They hide after about 0.65s once the cursor leaves and no popover is open. Primary screen islands only; secondary taskbars are excluded.",
  "desktopShell.autoHide": "Auto-hide",
  "desktopShell.autoHideOn": "Auto-hide (on)",
  "desktopShell.autoHideToastOn": "Taskbar auto-hide enabled",
  "desktopShell.autoHideToastOff": "Taskbar auto-hide disabled",
} as const;
