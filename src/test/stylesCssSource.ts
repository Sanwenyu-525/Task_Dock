//! 测试共享：全局基础样式入口 styles.css（含 @import 展开后的全部规则）。

import { readCssSource } from "./readCssSource";

export const appStylesCss = readCssSource("src/styles.css");
