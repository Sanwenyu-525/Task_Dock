import { describe, expect, it } from "vitest";
import { pathCopyText } from "./pathCopyText";

describe("Windows path copy text", () => {
  it("copies file and directory names in selection order, one entry per CRLF line", () => {
    expect(pathCopyText("name", ["C:\\作家\\正文.txt", "C:\\作家\\研究 资料", "D:\\正文.txt"], "")).toEqual({
      text: "正文.txt\r\n研究 资料\r\n正文.txt",
    });
  });

  it("preserves drive and UNC share roots when they are the parent", () => {
    expect(pathCopyText("parent", ["C:\\正文.txt", "\\\\server\\共享\\资料", "\\\\server\\共享\\目录\\手稿"], "")).toEqual({
      text: "C:\\\r\n\\\\server\\共享\r\n\\\\server\\共享\\目录",
    });
  });

  it.each(["C:\\", "\\\\server\\share\\"])("treats %s as a root, not as a selectable name or parent", (root) => {
    expect(pathCopyText("name", [root], root)).toEqual({ reason: "no-name" });
    expect(pathCopyText("parent", [root], root)).toEqual({ reason: "no-parent" });
    expect(pathCopyText("relative", [root], root)).toEqual({ text: "." });
  });

  it("compares Windows components case-insensitively but preserves the selected spelling", () => {
    expect(pathCopyText("relative", ["D:\\工作区\\Project\\Assets\\主角.PNG", "d:/工作区/project/notes"], "d:\\工作区\\project\\")).toEqual({
      text: "Assets\\主角.PNG\r\nnotes",
    });
  });

  it("does not confuse component prefixes", () => {
    expect(pathCopyText("relative", ["C:\\AB\\file"], "C:\\A")).toEqual({ text: "..\\AB\\file" });
  });

  it("normalizes dot segments and can reach an ancestor or sibling on the same volume", () => {
    expect(pathCopyText("relative", ["C:\\B\\.\\File", "C:\\A\\Sub\\..", "C:\\"], "C:\\A\\.\\Nested\\..\\Sub")).toEqual({
      text: "..\\..\\B\\File\r\n..\r\n..\\..",
    });
    expect(pathCopyText("name", ["C:\\A\\sub\\..\\file"], "")).toEqual({ text: "file" });
  });

  it("works within one UNC share, including at its root", () => {
    expect(pathCopyText("relative", ["\\\\NAS\\Docs\\子目录", "\\\\nas\\docs\\"], "//nas/docs")).toEqual({
      text: "子目录\r\n.",
    });
    expect(pathCopyText("relative", ["\\\\NAS\\Docs\\A\\file"], "\\\\nas\\docs\\B")).toEqual({ text: "..\\A\\file" });
  });

  it.each(["D:\\file", "\\\\nas\\share\\file"])("rejects all relative output if any target is on another root (%s)", (other) => {
    expect(pathCopyText("relative", ["C:\\here\\ok", other], "C:\\here")).toEqual({ reason: "different-root" });
  });

  it("does not treat two UNC shares as one root", () => {
    expect(pathCopyText("relative", ["\\\\nas\\docs2\\file"], "\\\\nas\\docs")).toEqual({ reason: "different-root" });
  });

  it("keeps long Chinese paths and names intact", () => {
    const folder = "长期研发文档".repeat(12);
    const rel = Array(5).fill(folder).join("\\") + "\\正文最终稿.txt";
    expect(rel.length).toBeGreaterThan(260);
    expect(pathCopyText("relative", ["D:\\工作区\\" + rel], "D:\\工作区")).toEqual({ text: rel });
  });

  it.each(["", ".", "..\\file", "C:", "C:item", "\\item", "\\\\host", "\\\\?\\C:\\file", "\\\\.\\pipe\\test", "C:\\..\\file", "\\\\nas\\share\\..\\file", "C:\\file\r\nfake"])(
    "refuses an unsupported or malformed path (%j)",
    (bad) => {
      expect(pathCopyText("relative", [bad], "C:\\")).toEqual({ reason: "invalid-path" });
    },
  );

  it("does not copy partially when one item's parent or the current directory is unavailable", () => {
    expect(pathCopyText("relative", ["C:\\file"], "")).toEqual({ reason: "invalid-path" });
    expect(pathCopyText("parent", ["C:\\file", "D:\\"], "")).toEqual({ reason: "no-parent" });
    expect(pathCopyText("name", [], "C:\\")).toEqual({ reason: "empty" });
  });
});
