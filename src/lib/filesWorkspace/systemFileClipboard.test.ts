import { afterEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../errors", () => ({ invokeCommand: invoke }));
import { exportPathsToSystemClipboard, supportsExplorerFileExport } from "./systemFileClipboard";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("invokes the file clipboard command without cut or text parameters", async () => {
  const paths = ["D:\\书稿\\第一章.md", "D:\\书稿\\资料"];
  invoke.mockResolvedValueOnce({ status: "written", copied: 2, requested: 2 });
  await expect(exportPathsToSystemClipboard(paths)).resolves.toEqual({
    status: "written", copied: 2, requested: 2,
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("fs_copy_paths_to_system_clipboard", { paths });
});

it("only reports Explorer file export support on Windows hosts", () => {
  vi.stubGlobal("navigator", { platform: "Win32", userAgent: "" });
  expect(supportsExplorerFileExport()).toBe(true);

  vi.stubGlobal("navigator", { userAgentData: { platform: "Windows" }, platform: "", userAgent: "" });
  expect(supportsExplorerFileExport()).toBe(true);

  vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" });
  expect(supportsExplorerFileExport()).toBe(false);

  // Darwin 也包含 win 子串，必须按前缀判断，不能误判为 Windows。
  vi.stubGlobal("navigator", { platform: "Darwin", userAgent: "" });
  expect(supportsExplorerFileExport()).toBe(false);

  vi.stubGlobal("navigator", { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux)" });
  expect(supportsExplorerFileExport()).toBe(false);

  vi.stubGlobal("navigator", undefined);
  expect(supportsExplorerFileExport()).toBe(false);
});
