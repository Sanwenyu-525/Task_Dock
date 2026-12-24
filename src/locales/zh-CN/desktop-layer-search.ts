//! 桌面层 · 桌面舱搜索与快捷指令模块文案。
//! 只由「全量搜索与快捷指令」模块维护；键名沿用 `desktopLayer.*` 前缀。

export const messages = {
  "desktopLayer.search.sectionCommands": "快捷指令",
  "desktopLayer.search.sectionFiles": "桌面文件",
  "desktopLayer.search.sectionShelf": "暂存托盘",
  "desktopLayer.search.metaFile": "文件",
  "desktopLayer.search.metaFolder": "文件夹",

  "desktopLayer.search.cmdFocusStart": "开始专注",
  "desktopLayer.search.cmdFocusEnd": "结束专注",
  "desktopLayer.search.cmdFocusDesc": "收拢桌面图标，进入专注会话",
  "desktopLayer.search.cmdFocusHint": "专注",

  "desktopLayer.search.cmdSceneCoding": "切到编码场景",
  "desktopLayer.search.cmdSceneWriting": "切到写作场景",
  "desktopLayer.search.cmdSceneDaily": "切到日常场景",
  "desktopLayer.search.cmdSceneDesc": "切换桌面层当前场景",
  "desktopLayer.search.cmdSceneHint": "场景",

  "desktopLayer.search.cmdTidy": "一键整理桌面",
  "desktopLayer.search.cmdTidyDesc": "把待整理散文件归到对应分区，可撤销",
  "desktopLayer.search.cmdTidyHint": "整理",

  "desktopLayer.search.cmdOpenTray": "打开暂存托盘",
  "desktopLayer.search.cmdOpenTrayDesc": "查看已暂存的文件",
  "desktopLayer.search.cmdOpenTrayHint": "暂存",

  "desktopLayer.search.cmdOpenWorkbenchShelf": "打开工作台暂存架",
  "desktopLayer.search.cmdOpenWorkbenchShelfDesc": "跳到完整暂存架",
  "desktopLayer.search.cmdOpenWorkbenchTasks": "打开工作台任务页",
  "desktopLayer.search.cmdOpenWorkbenchTasksDesc": "查看全部待办任务",
  "desktopLayer.search.cmdWorkbenchHint": "工作台",

  "desktopLayer.search.cmdOpenNote": "打开桌面便签",
  "desktopLayer.search.cmdOpenNoteDesc": "贴在壁纸上的速记",
  "desktopLayer.search.cmdOpenNoteHint": "便签",

  "desktopLayer.search.tidyEmpty": "待整理分区没有可归类的文件",
  "desktopLayer.search.tidyApplied": "已整理 {count} 项，只改归类未移动文件",
  "desktopLayer.search.tidyUndo": "撤销",
  "desktopLayer.search.tidyTitle": "一键整理",
  "desktopLayer.search.tidyDesc": "把待整理分区的 {count} 项按类型归类；只改归类，不移动磁盘文件",
  "desktopLayer.search.tidyCounts": "开发项目 {dev} · 文档资料 {docs} · 常用应用 {apps}",
  "desktopLayer.search.tidyCancel": "取消",
  "desktopLayer.search.tidyConfirm": "确认整理",
  "desktopLayer.search.tidyUndone": "已撤销整理",
  "desktopLayer.search.tidyFailed": "整理失败：{reason}",
} as const;
