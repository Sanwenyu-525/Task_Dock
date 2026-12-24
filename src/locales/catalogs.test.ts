import { describe, expect, it } from "vitest";
import { enUS } from "./en-US";
import { zhCN } from "./zh-CN";

// skill-*-terms.ts 是技能原文的对照词表（纯术语映射，不是文案目录），
// 只导出翻译辅助函数、不导出 messages，故不参与文案目录扫描。
const chineseModules = import.meta.glob<Record<string, string>>(
  [
    "./zh-CN/*.ts",
    "!./zh-CN/index.ts",
    "!./zh-CN/skill-command-terms.ts",
    "!./zh-CN/skill-principle-terms.ts",
  ],
  { eager: true, import: "messages" },
);
const englishModules = import.meta.glob<Record<string, string>>(
  ["./en-US/*.ts", "!./en-US/index.ts"],
  { eager: true, import: "messages" },
);

describe("分域文案目录", () => {
  for (const [locale, modules, catalog] of [
    ["zh-CN", chineseModules, zhCN],
    ["en-US", englishModules, enUS],
  ] as const) {
    it(`${locale} 的分域键不重复，且全部进入公共目录`, () => {
      const owners = new Map<string, string>();
      for (const [path, messages] of Object.entries(modules)) {
        for (const [key, value] of Object.entries(messages)) {
          expect(owners.get(key), `${key} 在 ${path} 重复声明`).toBeUndefined();
          owners.set(key, path);
          expect(catalog[key as keyof typeof catalog], key).toBe(value);
        }
      }
      expect([...owners.keys()].sort()).toEqual(Object.keys(catalog).sort());
    });
  }
});
