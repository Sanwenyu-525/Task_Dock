/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";

import { resolveExternalTarget, resolveLocalTarget } from "./deliveryLinks";

describe("resolveLocalTarget", () => {
  it("绝对路径原样使用（规范化分隔符）", () => {
    expect(resolveLocalTarget("D:/Novel/A/out.md", "D:\\Novel\\A")).toEqual({
      ok: true,
      path: "D:\\Novel\\A\\out.md",
    });
  });

  it("相对路径按项目根解析", () => {
    expect(resolveLocalTarget("outlines/vol1.md", "D:\\Novel\\A")).toEqual({
      ok: true,
      path: "D:\\Novel\\A\\outlines\\vol1.md",
    });
  });

  it("项目根缺失时明确报错，不去猜当前目录", () => {
    const result = resolveLocalTarget("outlines/vol1.md", "");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("根目录");
  });

  it("空路径不打开", () => {
    const result = resolveLocalTarget("   ", "D:\\Novel\\A");
    expect(result.ok).toBe(false);
  });
});

describe("resolveExternalTarget", () => {
  it("只放行 http/https", () => {
    expect(resolveExternalTarget("https://example.com/a")).toEqual({
      ok: true,
      href: "https://example.com/a",
    });
    for (const raw of ["javascript:alert(1)", "file:///C:/secret.txt", "mailto:a@b.com", "relative/path"]) {
      const result = resolveExternalTarget(raw);
      expect(result.ok, raw).toBe(false);
    }
  });
});
