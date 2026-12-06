import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BUILTIN_CATALOG } from "./builtinCatalog.generated";
import { BUILTIN_MANIFEST } from "./builtinManifest.generated";
import { loadBuiltinDetail } from "./builtinDetails";

function moduleOf(path: string): string {
  return path.match(/^src\/(?:components\/|workbench\/creative\/)?([^/]+)/)?.[1] ?? path.split("/")[0];
}

describe("内置轻目录与按需详情", () => {
  it("完整数量、身份、顺序与首开搜索字段保持一致", () => {
    expect(BUILTIN_CATALOG.meta).toEqual(BUILTIN_MANIFEST.meta);
    for (const field of ["assets", "styleAssets", "hooks", "tokens"] as const) {
      expect(BUILTIN_CATALOG[field].map((asset) => asset.id)).toEqual(BUILTIN_MANIFEST[field].map((asset) => asset.id));
    }
    BUILTIN_CATALOG.assets.forEach((summary, index) => {
      const full = BUILTIN_MANIFEST.assets[index];
      for (const key of ["id", "name", "description", "modulePath", "moduleGroup", "category", "aliases", "exportNames",
        "previewCapability", "hostComponentId", "hostRoute", "hostPreviewKind"] as const) {
        expect(summary[key] ?? null, `${full.id}:${key}`).toEqual(full[key] ?? null);
      }
      const reach = full.visibility === "public" ? "global" : full.visibility === "private" ? "private"
        : full.usageLocations.some((usage) => moduleOf(usage.path) !== moduleOf(full.modulePath)) ? "shared" : "module";
      expect(summary.reach).toBe(reach);
      expect(summary.props).toEqual([]);
      expect(summary.usageLocations).toEqual([]);
      expect(summary.dependencyModules).toEqual([]);
      expect(summary.usageNotes).toBeUndefined();
    });
  });

  it("CSS 目录保留上下文、来源和真实示例，Token/Hook 延迟重型字段", () => {
    const mismatches = BUILTIN_CATALOG.styleAssets.flatMap((summary, index) => {
      const full = BUILTIN_MANIFEST.styleAssets[index];
      for (const key of ["selector", "selectors", "source", "context", "category", "lineStart", "lineEnd", "demo", "variants", "sizes", "states"] as const) {
        if (JSON.stringify(summary[key]) !== JSON.stringify(full[key])) return [`${full.id}:${key}`];
      }
      return summary.declarations === undefined ? [] : [`${full.id}:declarations`];
    });
    expect(mismatches).toEqual([]);
    expect(BUILTIN_CATALOG.tokens.every((token) => token.themeValues === undefined)).toBe(true);
    expect(BUILTIN_CATALOG.hooks.every((hook) => hook.signature === undefined && hook.usageNotes === undefined)).toBe(true);
  });

  it("四类详情回读完整原数据，未知 ID 返回 null", async () => {
    const component = BUILTIN_MANIFEST.assets.find((asset) => asset.props.length > 0 && asset.usageLocations.length > 0)!;
    const style = BUILTIN_MANIFEST.styleAssets.find((asset) => asset.context?.length && asset.declarations)!;
    const token = BUILTIN_MANIFEST.tokens.find((asset) => (asset.themeValues?.length ?? 0) > 1)!;
    const hook = BUILTIN_MANIFEST.hooks.find((asset) => asset.signature && asset.usageNotes)!;
    expect(await loadBuiltinDetail("react-component", component.id)).toEqual(component);
    expect(await loadBuiltinDetail("style", style.id)).toEqual(style);
    expect(await loadBuiltinDetail("design-token", token.id ?? "token:" + token.name)).toEqual(token);
    expect(await loadBuiltinDetail("hook", String(hook.id))).toEqual(hook);
    expect(await loadBuiltinDetail("style", "missing")).toBeNull();
  });

  it("目录与解码器没有完整清单或详情的静态依赖", () => {
    for (const file of ["builtinCatalog.generated.ts", "manifestCodec.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).not.toMatch(/from ["'][^"']*(?:builtinManifest|builtinDetails\.)/);
    }
    const loader = readFileSync(new URL("builtinDetailLoaders.generated.ts", import.meta.url), "utf8");
    expect(loader.match(/import\("\.\/builtinDetails\./g)).toHaveLength(64);
    expect(loader).not.toMatch(/^import .* from ["'].\/builtinDetails\./m);
  });
});
