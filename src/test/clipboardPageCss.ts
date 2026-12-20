//! 测试共享：剪贴板页面态聚合入口的规则文本（含 `@import` 展开后的全部规则）。

import { readCssSource } from "./readCssSource";

export const clipboardPageCss = readCssSource("src/components/clipboard/clipboard-page.css");