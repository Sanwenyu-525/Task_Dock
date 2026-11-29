/**
 * @vitest-environment jsdom
 *
 * 检查器/弹窗共用文件头：文件名为第一优先级，类型与扩展名合并，路径独占一行。
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FsEntry } from "../../../lib/bridge";
import FileInfoHeader from "./FileInfoHeader";

afterEach(cleanup);

const longName = "一份名字非常非常长且包含中英文-mixed-content-without-breakpoints-用于验证检查器头部截断的文件.md";

const entry: FsEntry = {
  name: longName,
  kind: "file",
  ext: "md",
  size: 4096,
  modifiedMs: 1_700_000_000_000,
  hidden: false,
  category: "text",
};

describe("FileInfoHeader", () => {
  it("检查器变体三层信息：完整文件名 + 合并类型/扩展名 + 独立路径", () => {
    const { container } = render(
      <FileInfoHeader entry={entry} path={`D:\\docs\\${longName}`} variant="panel" />,
    );
    const head = container.querySelector<HTMLElement>(".fw-file-head")!;
    const name = head.querySelector<HTMLElement>(".fw-file-head-name")!;
    expect(name.textContent).toBe(longName);
    expect(name.getAttribute("title")).toBe(longName);

    const kind = head.querySelector<HTMLElement>(".fw-file-head-kind")!;
    expect(kind.textContent?.replace(/\s+/g, "")).toBe("Markdown·.md");

    const facts = head.querySelector<HTMLElement>(".fw-file-head-facts")!;
    expect(facts.textContent).toContain("4.0 KB");
    const path = head.querySelector<HTMLElement>(".fw-file-head-path")!;
    expect(path.textContent).toBe(`D:\\docs\\${longName}`);
    expect(path.getAttribute("title")).toBe(`D:\\docs\\${longName}`);
    // 路径在 panel 中是独立第三层，不再和类型/大小/时间挤在同一串 facts 里。
    expect(facts.contains(path)).toBe(false);
  });

  it("弹窗变体保留目录但不再渲染检查器专用路径行", () => {
    const { container } = render(
      <FileInfoHeader entry={entry} path={`D:\\docs\\${longName}`} dir={"D:\\docs"} variant="dialog" />,
    );
    expect(container.querySelector(".fw-file-head-path")).toBeNull();
    expect(screen.getByTitle("D:\\docs")).toBeTruthy();
  });

  it("PDF 这类类型与扩展名相同的文件不重复显示 .pdf", () => {
    const pdfEntry: FsEntry = { ...entry, name: "manual.pdf", ext: "pdf" };
    const { container } = render(<FileInfoHeader entry={pdfEntry} path="D:\\docs\\manual.pdf" variant="panel" />);
    expect(container.querySelector(".fw-file-head-kind")?.textContent).toBe("PDF");
  });
});
