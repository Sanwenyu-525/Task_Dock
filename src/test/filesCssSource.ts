//! 测试共享：文件工作区聚合入口的文件列表规则（含 `@import` 展开后的全部规则）。

import { readCssSource } from "./readCssSource";

export const filesCssSource = readCssSource("src/components/files/files.css");
