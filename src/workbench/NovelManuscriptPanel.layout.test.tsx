/**
 * @vitest-environment jsdom
 */
//! 小说「正文」布局契约回归（2026-11-29，阶段 B 样板）。
//!
//! 覆盖 ui-governance/05 §3.1：
//! 1) 页头只表达「卷 / 第 N 章」位置，章名只在正文主标题出现一次（不重复展示）；
//! 2) 保存状态只有一个紧凑指示（不再同时输出胶囊 + 文字两份）；
//! 3) 阅读宽度档位（舒适 / 宽屏）可切换且落到根容器 data 属性，宽度上限由 CSS 约束。
//!
//! 保存/切换章节等成熟机制仍由 `NovelManuscriptPanel.test.tsx` 覆盖，本文件不重复断言。
//! 只 mock 桥接层，不 mock React/DOM。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelVolumeList: vi.fn(),
  novelVolumeSave: vi.fn(),
  novelVolumeDelete: vi.fn(),
  novelVolumeDeleteImpact: vi.fn(),
  novelChapterList: vi.fn(),
  novelChapterGet: vi.fn(),
  novelChapterSave: vi.fn(),
  novelChapterSaveContent: vi.fn(),
  novelChapterDelete: vi.fn(),
  novelChapterDeleteImpact: vi.fn(),
}));

const contextApi = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("../lib/bridge", () => api);
vi.mock("./creative/novel/ipc", () => contextApi);

import NovelManuscriptPanel from "./NovelManuscriptPanel";

const now = "2026-11-29T09:00:00+00:00";

const volume = {
  id: "v1",
  projectId: "p1",
  title: "第一卷",
  sortOrder: 0,
  createdAt: now,
  updatedAt: now,
};

const chapter = {
  id: "c1",
  projectId: "p1",
  volumeId: "v1",
  title: "第一章",
  wordCount: 4,
  sortOrder: 0,
  createdAt: now,
  updatedAt: now,
};

function renderPanel() {
  return render(
    <NovelManuscriptPanel
      projectId="p1"
      archived={false}
      onNotice={vi.fn()}
      registerFlush={() => {}}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, content: "初稿内容" } });
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) => ({
    chapter: { ...chapter, id, content, wordCount: content.replace(/\s/g, "").length },
  }));
  api.novelVolumeDelete.mockResolvedValue(undefined);
  api.novelChapterDelete.mockResolvedValue(undefined);
  api.novelChapterDeleteImpact.mockResolvedValue({});
  api.novelVolumeDeleteImpact.mockResolvedValue({});
  contextApi.novelCharacterList.mockResolvedValue({ characters: [] });
  contextApi.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  contextApi.novelEntityRefList.mockResolvedValue({ refs: [] });
});

afterEach(() => cleanup());

describe("NovelManuscriptPanel · 布局契约", () => {
  it("页头只表达「卷 / 第 N 章」位置，章名只在正文主标题出现一次", async () => {
    renderPanel();

    const heading = await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
    expect(heading.className).toContain("manuscript-editor-title");

    const breadcrumb = screen.getByRole("navigation", { name: "章节位置" });
    // 位置信息是「卷 + 章序号」，不是章名：避免页头与正文标题重复同一文案。
    expect(within(breadcrumb).getByText("第一卷")).toBeTruthy();
    expect(within(breadcrumb).getByText("第 1 章")).toBeTruthy();
    expect(within(breadcrumb).queryByText("第一章")).toBeNull();
  });

  it("保存状态只有一个紧凑指示，不再同时渲染第二份文字", async () => {
    renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });

    // 保存状态由页头胶囊唯一承载：同屏只出现一次，旧的 .manuscript-save 节点不再存在。
    expect(screen.getAllByText("自动保存").length).toBe(1);
    expect(document.querySelector(".manuscript-save")).toBeNull();
    expect(document.querySelector(".novel-msx-pill")).toBeTruthy();
  });

  it("阅读宽度档位可切换并落到根容器，宽度上限不随窗口无限扩张", async () => {
    const { container } = renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });

    const root = container.querySelector(".novel-msx-root") as HTMLElement | null;
    expect(root?.getAttribute("data-reading-width")).toBe("comfort");

    const widthGroup = screen.getByRole("group", { name: "正文阅读宽度" });
    const wide = within(widthGroup).getByRole("button", { name: "宽屏" });
    const comfort = within(widthGroup).getByRole("button", { name: "舒适" });
    expect(comfort.getAttribute("aria-pressed")).toBe("true");
    expect(wide.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(wide);
    expect(root?.getAttribute("data-reading-width")).toBe("wide");
    expect(wide.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(comfort);
    expect(root?.getAttribute("data-reading-width")).toBe("comfort");
  });

  it("未选章节：EmptyState size=fill 撑满编辑器，主操作新建第一卷、次操作新建第一章", async () => {
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    renderPanel();

    const empty = await screen.findByTestId("manuscript-no-selection");
    expect(empty.className).toContain("is-fill");
    expect(within(empty).getByText("还没有选中的章节")).toBeTruthy();
    expect(within(empty).getByRole("button", { name: /新建第一卷/ })).toBeTruthy();
    expect(within(empty).getByRole("button", { name: /新建第一章/ })).toBeTruthy();
  });

  it("空白章节：显示「开始写这一章」，点击后才渲染并聚焦正文", async () => {
    api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, content: "" } });
    renderPanel();

    const prompt = await screen.findByTestId("manuscript-blank-chapter");
    expect(prompt.className).toContain("is-fill");
    expect(screen.queryByLabelText("第一章正文")).toBeNull();

    fireEvent.click(within(prompt).getByRole("button", { name: "开始写这一章" }));

    const textarea = await screen.findByLabelText("第一章正文");
    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect((textarea as HTMLTextAreaElement).value).toBe("");
  });

  it("上下章切换按全书顺序导航，首章禁用上一章", async () => {
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
    api.novelChapterGet.mockImplementation(async (id: string) => ({
      chapter: id === "c2" ? { ...second, content: "第二章正文" } : { ...chapter, content: "初稿内容" },
    }));
    renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });

    const nav = screen.getByRole("group", { name: "章节切换" });
    expect((within(nav).getByRole("button", { name: "上一章" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(nav).getByRole("button", { name: "下一章" }));

    const nextNav = await screen.findByRole("group", { name: "章节切换" });
    await waitFor(() =>
      expect((within(nextNav).getByRole("button", { name: "下一章" }) as HTMLButtonElement).disabled).toBe(true),
    );
    const heading = await screen.findByRole("heading", { level: 2, name: "第二章" }, { timeout: 5000 });
    expect(heading.className).toContain("manuscript-editor-title");
  });
});
