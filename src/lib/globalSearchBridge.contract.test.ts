import { expect, it, vi } from "vitest";
import search from "../../src-tauri/src/global_search/mod.rs?raw";
import models from "../../src-tauri/src/global_search/part_01.rs?raw";
import commands from "../../src-tauri/src/commands/global_search.rs?raw";
import { invokeCommand } from "./errors";
import { GLOBAL_SEARCH_CATEGORIES, GLOBAL_SEARCH_SCOPE_CATEGORIES, globalSearch } from "./globalSearchBridge";
import bridge from "./globalSearchBridge.ts?raw";

vi.mock("./errors", () => ({ invokeCommand: vi.fn() }));

it("全局及项目筛选保持 Rust 分类及其展示顺序", () => {
  for (const [name, categories] of [
    ["CATEGORIES", GLOBAL_SEARCH_CATEGORIES],
    ["SCOPE_CATEGORIES", GLOBAL_SEARCH_SCOPE_CATEGORIES],
  ] as const) {
    const body = search.match(new RegExp("pub const " + name + ": [^=]+= \\[([^\\]]+)\\]"))?.[1];
    expect(body?.match(/"[^"]+"/g)?.map(value => value.slice(1, -1))).toEqual(categories);
  }
});

it("搜索传参使用 Rust 命令的 camelCase 键，项目范围不能丢失", async () => {
  await globalSearch("回访", ["tasks"], 3, "project-a");
  expect(invokeCommand).toHaveBeenCalledWith("global_search", {
    query: "回访", categories: ["tasks"], limitPerCategory: 3, workspaceProjectId: "project-a",
  });
  const params = commands.match(/pub async fn global_search\(([\s\S]+?)\) ->/)![1];
  const keys = [...params.matchAll(/^\s*(\w+):\s*(?!\s*State<)/gm)]
    .map(([, name]) => name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()));
  const payload = vi.mocked(invokeCommand).mock.calls[0][1]!;
  expect(Object.keys(payload).sort()).toEqual(keys.sort());
});

it.each(["GlobalSearchResult", "GlobalSearchGroup", "GlobalSearchResponse"])(
  "%s 的响应字段和可空性与 Rust 一致", name => {
    const rust = models.match(new RegExp("pub struct " + name + " \\{([^}]+)\\}"))![1];
    const ts = bridge.match(new RegExp("interface " + name + " \\{([^}]+)\\}"))![1];
    const fields = (source: string, pattern: RegExp) =>
      Object.fromEntries([...source.matchAll(pattern)].map(([, key, type]) => [key, /Option<|\bnull\b/.test(type)]));
    expect(fields(ts, /^\s*(\w+): (.+);/gm)).toEqual(fields(rust, /^\s*pub (\w+): (.+),/gm));
  },
);
