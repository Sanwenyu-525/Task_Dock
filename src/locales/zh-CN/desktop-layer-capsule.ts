//! 桌面层 · 胶囊扩展（分区胶囊 / 状态面板 / 待办联动）模块文案。
//! 只由「桌面层胶囊扩展与待办联动」模块维护；键名沿用 `desktopLayer.*` 前缀。
//! 分区名、今日待办、系统状态、专注入口等复用 `desktop-layer.ts` 既有键，不在此重复。

export const messages = {
  /** 左侧暂存胶囊（紧凑短名）。 */
  "desktopLayer.rail.shelf": "暂存",
  /** 状态胶囊上的今日待办进度。 */
  "desktopLayer.status.todo": "待办 {done}/{total}",
  /** 状态面板里的桌面便签入口（便签编辑在桌面舱内）。 */
  "desktopLayer.panel.note": "桌面便签",
} as const;
