//! 面板内的稳定类型：定义在此以避免主文件与 hook 之间的循环引用。

/** 「打开文件夹」的落点语义：当前新标签 / 替换当前目录 / 四方向新分栏。 */
export type OpenFolderMode = "newTab" | "replace" | "left" | "right" | "top" | "bottom";
