//! 测试共享：文件暂存架样式表的规则文本（含 `@import` 展开后的全部规则）。

import { readCssSource } from "./readCssSource";

export const shelfCss = readCssSource("src/components/shelf/shelf-ui.css");