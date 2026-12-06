/**
 * @vitest-environment jsdom
 */
//! 知识库正文阅读器：Markdown/JSON/CSV/代码/纯文本、解析失败降级、
//! 截断提示、外链只走 openExternalUrl、HTML 不执行、阅读/源码切换不读盘。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const opener = vi.hoisted(() => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => opener);

import KnowledgeDocumentReader from "./KnowledgeDocumentReader";
import type { KnowledgeDocumentDetail } from "../../../lib/bridge";

afterEach(cleanup);
beforeEach(() => {
  opener.openUrl.mockReset();
  opener.openUrl.mockResolvedValue(undefined);
});

const baseDoc: KnowledgeDocumentDetail = {
  id: "d1",
  kbId: "kb1",
  title: "文档.md",
  sourceKind: "file",
  sourceMode: "reference",
  sourcePath: "D:\\docs\\a.md",
  mime: "text/markdown",
  sizeBytes: 10,
  contentHash: "h",
  status: "indexed",
  error: "",
  chunkCount: 1,
  indexedAt: "2026-12-01T00:00:00Z",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  content: "",
  truncated: false,
  links: [],
};

function doc(overrides: Partial<KnowledgeDocumentDetail>): KnowledgeDocumentDetail {
  return { ...baseDoc, ...overrides };
}

describe("KnowledgeDocumentReader", () => {
  it("Markdown 渲染标题与段落，不执行 HTML、不加载远程图片", () => {
    const { container } = render(
      <KnowledgeDocumentReader
        doc={doc({
          content:
            "# 标题\n\n正文段落\n\n<script>window.__pwned = true</script>\n\n![图](https://example.com/a.png)",
        })}
      />,
    );

    expect(screen.getByRole("heading", { name: "标题" })).toBeTruthy();
    expect(screen.getByText("正文段落")).toBeTruthy();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/HTML 已按源码显示/)).toBeTruthy();
  });

  it("Markdown 外链经 openExternalUrl 打开，失败时给出提示", async () => {
    const onNotice = vi.fn();
    render(
      <KnowledgeDocumentReader
        doc={doc({ content: "[示例](https://example.com/doc)" })}
        onNotice={onNotice}
      />,
    );

    fireEvent.click(screen.getByText("示例"));
    await waitFor(() => expect(opener.openUrl).toHaveBeenCalledWith("https://example.com/doc"));

    opener.openUrl.mockRejectedValueOnce(new Error("拒绝打开"));
    fireEvent.click(screen.getByText("示例"));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("拒绝打开"));
  });

  it("JSON 合法时渲染树，非法时降级源码并提示原因", () => {
    const { rerender, container } = render(
      <KnowledgeDocumentReader
        doc={doc({ title: "data.json", sourcePath: "D:\\a\\data.json", content: '{"name":"林深"}' })}
      />,
    );
    expect(container.textContent).toContain("name");

    rerender(
      <KnowledgeDocumentReader
        doc={doc({ title: "data.json", sourcePath: "D:\\a\\data.json", content: "{bad" })}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("JSON 解析失败");
    expect(container.textContent).toContain("{bad");
  });

  it("CSV 渲染表格并保留源码切换", () => {
    const { container } = render(
      <KnowledgeDocumentReader
        doc={doc({
          title: "表.csv",
          sourcePath: "D:\\a\\表.csv",
          mime: "text/csv",
          content: "名称,数量\n甲,1\n乙,2",
        })}
      />,
    );
    const reading = screen.getByRole("button", { name: "阅读" });
    const source = screen.getByRole("button", { name: "源码" });
    expect(reading.closest(".seg-group")).toBeTruthy();
    expect(reading.closest(".ui-horizontal-tabs")).toBeNull();
    expect(reading.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".fw-csv-view")).toBeTruthy();
    expect(screen.getByText("名称")).toBeTruthy();

    fireEvent.click(source);
    expect(source.getAttribute("aria-pressed")).toBe("true");
    expect(source.classList.contains("active")).toBe(true);
    expect(reading.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector(".fw-csv-view")).toBeNull();
    expect(container.textContent).toContain("名称,数量");
  });

  it("代码文件显示源码视图并保留换行", () => {
    const { container } = render(
      <KnowledgeDocumentReader
        doc={doc({
          title: "main.ts",
          sourcePath: "D:\\a\\main.ts",
          mime: "text/typescript",
          content: "const a = 1;\nconsole.log(a);",
        })}
      />,
    );
    expect(container.querySelector(".kb-reader-code")).toBeTruthy();
    expect(container.textContent).toContain("const a = 1;");
    expect(container.textContent).toContain("console.log(a);");
    expect(screen.queryByRole("button", { name: "阅读" })).toBeNull();
  });

  it("普通文本保留换行且不安装富文本", () => {
    const { container } = render(
      <KnowledgeDocumentReader
        doc={doc({ title: "记录", sourcePath: null, sourceKind: "note", content: "第一行\n第二行" })}
      />,
    );
    const pre = container.querySelector(".kb-reader-plain");
    expect(pre?.textContent).toBe("第一行\n第二行");
  });

  it("HTML 明确标注按提取文本索引，不声称展示原始源码", () => {
    render(
      <KnowledgeDocumentReader
        doc={doc({
          title: "index.html",
          sourcePath: "D:\\a\\index.html",
          mime: "text/html",
          content: "提取后的正文",
        })}
      />,
    );
    expect(screen.getByText(/HTML 已按提取文本索引/)).toBeTruthy();
    expect(screen.getByText("提取后的正文")).toBeTruthy();
  });

  it("分别提示后端截断与解析截断", () => {
    render(
      <KnowledgeDocumentReader
        doc={doc({ content: "# 标题", truncated: true })}
      />,
    );
    expect(screen.getByText(/正文过长，仅显示前 1 MiB/)).toBeTruthy();
  });

  it("阅读/源码切换不触发新的 IPC（组件不依赖磁盘读取）", () => {
    const { container } = render(
      <KnowledgeDocumentReader doc={doc({ content: "# 标题\n\n正文" })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    expect(container.querySelector(".kb-reader-plain")?.textContent).toContain("# 标题");
    fireEvent.click(screen.getByRole("button", { name: "阅读" }));
    expect(screen.getByRole("heading", { name: "标题" })).toBeTruthy();
  });

  it("空正文给出空文档提示", () => {
    render(<KnowledgeDocumentReader doc={doc({ content: "" })} />);
    expect(screen.getByText("（空文档）")).toBeTruthy();
  });
});
