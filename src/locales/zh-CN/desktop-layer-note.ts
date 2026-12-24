//! 桌面层 · 桌面便签模块文案。
//! 只由「桌面便签」模块维护；键名沿用 `desktopLayer.*` 前缀。
export const messages = {
  "desktopLayer.note.title": "桌面便签",
  "desktopLayer.note.subtitle": "随手记，自动保存",
  "desktopLayer.note.placeholder": "写点临时想法、待确认事项…",
  "desktopLayer.note.close": "收起便签",
  "desktopLayer.note.entryTitle": "桌面便签",
  "desktopLayer.note.entryPlaceholder": "写点什么…",
  "desktopLayer.note.words": "{count} 字",
  "desktopLayer.note.saving": "保存中…",
  "desktopLayer.note.saved": "已保存 {time}",
  "desktopLayer.note.error": "保存失败：{reason}",
} as const;
