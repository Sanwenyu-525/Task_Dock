// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createOfficeRuntimeViewer } from "./officePreviewRuntime";

const callbacks = () => ({ onPositionChange: vi.fn(), onError: vi.fn(), onPartial: vi.fn() });

async function failLoad(family: "docx" | "xlsx" | "pptx", ext: string): Promise<{ code?: string; message: string; cause?: unknown }> {
  const host = document.createElement("div");
  return createOfficeRuntimeViewer(host, family, ext, callbacks(), 1024).then(
    () => { throw new Error("expected load failure"); },
    (error: { code?: string; message: string; cause?: unknown }) => error,
  );
}

describe("Office 预览运行时模块加载", () => {
  it.each([["docx", "doc"], ["xlsx", "xls"], ["pptx", "ppt"]] as const)(
    "%s/%s 解析器导入失败时归类为运行环境不可用并保留原因",
    async (family, ext) => {
      const failure = await failLoad(family, ext);
      expect(failure).toMatchObject({ code: "office-runtime-unavailable" });
      expect(failure.cause).toBeInstanceOf(Error);
    },
  );

  it("每次加载使用新的模块地址，重试不会被上一次失败结果挡住", async () => {
    const first = await failLoad("docx", "docx");
    const second = await failLoad("docx", "docx");
    expect(first.message).toContain("attempt=");
    expect(second.message).not.toBe(first.message);
  });
});