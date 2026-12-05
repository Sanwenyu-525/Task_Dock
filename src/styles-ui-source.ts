//! 测试按生产入口的 @import 顺序读取原始规则，避免另外维护文件列表。
import { readFileSync } from "node:fs";
import { join } from "node:path";

const entry = readFileSync("src/styles-ui.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
export const stylesUiCss = Array.from(
  entry.matchAll(/^\s*@import\s+"(\.\/styles-ui\/[^"]+\.css)";/gm),
  ([, path]) => readFileSync(join("src", path), "utf8"),
).join("\n");
