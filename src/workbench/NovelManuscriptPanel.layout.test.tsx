/**
 * @vitest-environment jsdom
 */
//! 小说「正文」布局契约回归（2026-11-29，阶段 B 样板）。
//!
//! 覆盖 ui-governance/05 §3.1：
//! 1) 章名跟在「卷 / 第 N 章」位置之后，保留唯一正文标题；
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

vi.mock("../lib/bridge", () => {
  Object.assign(api, {
    novelDraftInboxList: vi.fn(async () => ({ items: [] })),
    novelMobileIntakeList: vi.fn(async () => ({ items: [], nextCursor: null })),
    novelMobileCompanionGet: vi.fn(async () => null),
    novelMobileCompanionPush: vi.fn(async () => ({
      generatedAt: 0,
      pushedAt: 0,
      counts: { characters: 0, locations: 0, worldview: 0, timeline: 0, reviewIssues: 0 },
      changes: [],
    })),
    novelMobileReviewResolve: vi.fn(async () => ({ issueId: "", status: "fixed", pushedAt: 0, changes: [] })),
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
  });
  return api;
});
vi.mock("./creative/novel/ipc", () => contextApi);
vi.mock("./manuscriptStructureDeletion", async () => (await import("./manuscriptStructureDeletion.testFixtures")).manuscriptStructureDeletionFixture(api));

vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import userEvent from "@testing-library/user-event";
import TooltipLayer from "../components/ui/TooltipLayer";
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
  contentSha256: "sha-initial",
  id: "c1",
  projectId: "p1",
  volumeId: "v1",
  title: "第一章",
  wordCount: 4,
  sortOrder: 0,
  createdAt: now,
  updatedAt: now,
};

function renderPanel(withTooltip = false) {
  return render(
    <>
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={() => {}}
      />
      {withTooltip && <TooltipLayer />}
    </>,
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
  it("正文关联完整编辑说明，Tab 可显示说明且 Escape 不移动焦点", async () => {
    const user = userEvent.setup();
    renderPanel(true);
    const editor = await screen.findByRole("textbox", { name: "第一章正文" });
    const help = screen.getByRole("img", { name: "正文编辑说明" });
    const description = document.getElementById(editor.getAttribute("aria-describedby") ?? "");
    expect(help.getAttribute("aria-describedby")).toBe(description?.id);
    expect(description?.textContent).toContain("自动写入本地数据库");
    expect(description?.textContent).toContain("不解析 Markdown；单章上限 8 MiB");

    editor.focus();
    for (let i = 0; i < 12 && document.activeElement !== help; i++) {
      await user.tab();
    }
    expect(document.activeElement).toBe(help);
    expect((await screen.findByRole("tooltip")).textContent).toBe(description?.textContent);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    expect(document.activeElement).toBe(help);
  });
  it("顶栏 crumbs 只放卷名与章序，章名 h2 位于正文列顶部且全页唯一", async () => {
    renderPanel();

    const heading = await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
    expect(heading.className).toContain("manuscript-editor-title");
    // 章名移出顶栏：层级为「位置与工具 → 章名 → 正文」，h2 位于正文列顶部。
    expect(heading.closest(".manuscript-doc-head")).toBeTruthy();
    expect(heading.closest("header")).toBeNull();

    const breadcrumb = screen.getByRole("navigation", { name: "章节位置" });
    expect(within(breadcrumb).getByText("第一卷")).toBeTruthy();
    expect(within(breadcrumb).queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 2, name: "第一章" })).toHaveLength(1);
  });

  it("章节路径不重复原有序号前缀，完整标题仍可访问", async () => {
    const prefixed = { ...chapter, title: "第一章 潮痕" };
    api.novelChapterList.mockResolvedValue({ chapters: [prefixed] });
    api.novelChapterGet.mockResolvedValue({ chapter: { ...prefixed, content: "初稿内容" } });
    renderPanel();

    const heading = await screen.findByRole("heading", { level: 2, name: prefixed.title }, { timeout: 5000 });
    expect(heading.textContent?.trim()).toBe("潮痕");
    // 可编辑章名：悬停提示为编辑入口，完整标题仍由 aria-label 承载。
    expect(heading.getAttribute("data-tip")).toBe("点击编辑章节名");
    expect(within(screen.getByRole("navigation", { name: "章节位置" })).getByText("第 1 章")).toBeTruthy();
  });

  it("保存状态只有一个紧凑指示，静默态不显示文案，不再同时渲染第二份文字", async () => {
    renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });

    // 保存状态由页头胶囊唯一承载：静默态不常驻文案（:empty 收起不占位），旧的 .manuscript-save 节点不再存在。
    expect(screen.queryByText("自动保存")).toBeNull();
    expect(screen.queryByText("已自动保存")).toBeNull();
    expect(document.querySelector(".manuscript-save")).toBeNull();
    const pill = document.querySelector(".novel-msx-pill");
    expect(pill).toBeTruthy();
    expect(pill?.childNodes.length).toBe(0);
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

  it("未选章节（全书为空）：唯一创建入口在编辑器，左侧不再重复新建卷/新建章节", async () => {
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    renderPanel();

    const empty = await screen.findByTestId("manuscript-welcome");
    expect(empty.className).toContain("is-fill");
    expect(within(empty).getByText("从第一句话开始")).toBeTruthy();
    expect(within(empty).getByRole("button", { name: /新建第一卷/ })).toBeTruthy();
    expect(within(empty).getByRole("button", { name: "直接写第一章" })).toBeTruthy();
    // 三步说明是业务引导，不是第二套空态皮肤。
    expect(within(empty).getByRole("list", { name: "写作流程" })).toBeTruthy();

    // 左侧只保留结构占位；同一功能按钮不得出现两次。
    expect(screen.getByTestId("manuscript-tree-empty")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新建卷" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新建章节" })).toBeNull();
    expect(screen.getAllByRole("button", { name: /新建第一卷/ })).toHaveLength(1);
  });

  it("空书点击「新建第一卷」：只发一次卷保存并进入新卷空态", async () => {
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    const created = { ...volume, id: "v-new", title: "第 1 卷" };
    api.novelVolumeSave.mockResolvedValue({ volume: created });
    renderPanel();

    const empty = await screen.findByTestId("manuscript-welcome");
    fireEvent.click(within(empty).getByRole("button", { name: /新建第一卷/ }));

    await waitFor(() =>
      expect(api.novelVolumeSave).toHaveBeenCalledWith({ projectId: "p1", title: "第 1 卷" }),
    );
    expect(await screen.findByText("「第 1 卷」还没有章节")).toBeTruthy();
    // 新卷出现后，左侧空卷头才有唯一的新建章节入口。
    expect(screen.getAllByRole("button", { name: "新建章节" })).toHaveLength(1);
  });

  it("有卷无章点击「新建章节」：调用章保存并选中新章", async () => {
    api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    const created = { ...chapter, id: "c-new", title: "新章节", wordCount: 0 };
    api.novelChapterSave.mockResolvedValue({ chapter: created });
    api.novelChapterGet.mockResolvedValue({ chapter: { ...created, content: "" } });
    renderPanel();

    await screen.findByTestId("manuscript-volume-empty");
    fireEvent.click(screen.getByRole("button", { name: "新建章节" }));

    await waitFor(() =>
      expect(api.novelChapterSave).toHaveBeenCalledWith({
        projectId: "p1",
        volumeId: "v1",
        title: "新章节",
        sortOrder: null,
      }),
    );
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledWith("c-new", "p1"));
    expect(await screen.findByRole("heading", { level: 2, name: "新章节" })).toBeTruthy();
  });

  it("有卷无章：左侧空卷头是唯一「新建章节」入口，右侧只解释下一步", async () => {
    api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    renderPanel();

    const empty = await screen.findByTestId("manuscript-volume-empty");
    expect(within(empty).getByText("「第一卷」还没有章节")).toBeTruthy();
    expect(within(empty).queryByRole("button", { name: /新建/ })).toBeNull();
    expect(within(empty).getByText(/左侧「第一卷」/)).toBeTruthy();

    // 空卷头只有一个新建章节按钮；没有第二个「新建第一章」。
    expect(screen.getAllByRole("button", { name: "新建章节" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /新建第一章/ })).toBeNull();
  });

  it("有章未选中（删除当前章后）：列出已有章节供选择，不再推「新建第一章」", async () => {
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
    api.novelChapterGet.mockImplementation(async (id: string) => ({
      chapter: id === "c2" ? { ...second, content: "第二章正文" } : { ...chapter, content: "初稿内容" },
    }));
    api.novelChapterDeleteImpact.mockResolvedValue({
      targetKind: "chapter",
      chapterCount: 1,
      wordCount: 4,
      cascade: {
        revisions: 0,
        revisionWordCount: 0,
        scenes: 0,
        sceneLinks: 0,
        presentations: 0,
        entityRefs: 0,
        entityRefsCharacter: 0,
        entityRefsWorldview: 0,
      },
      nulled: {
        reviewIssues: 0,
        reviewRounds: 0,
        arcNodes: 0,
        relationStages: 0,
        outlineNodes: 0,
        threadStatusHistory: 0,
        continuityFindingScopes: 0,
      },
      weakInvalid: {
        storyThreadLinks: 0,
        storyThreadLinkChapters: 0,
        storyThreadLinkScenes: 0,
        continuityFindingTargets: 0,
        continuityEvidence: 0,
        continuityRuns: 0,
      },
      preserved: { timelineEvents: 0, timelineEventLinks: 0 },
    } as never);
    renderPanel();

    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
    fireEvent.click(screen.getByRole("button", { name: "章节「第一章」更多操作" }));
    const menu = await screen.findByRole("menu", { name: "章节「第一章」更多操作" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "删除章节" }));
    const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
    const confirm = within(dialog).getByRole("button", { name: "删除" });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);

    const picker = await screen.findByTestId("manuscript-select-chapter");
    expect(within(picker).getByText("第二章")).toBeTruthy();
    expect(within(picker).getByText("第一卷")).toBeTruthy();
    expect(within(picker).queryByRole("button", { name: /新建第一章/ })).toBeNull();

    fireEvent.click(within(picker).getByRole("button", { name: /第二章/ }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2, name: "第二章" })).toBeTruthy(),
    );
  });

  it("加载中：卷章树与编辑器都给出明确 loading，而不是空白或创建入口", async () => {
    api.novelVolumeList.mockReturnValue(new Promise(() => undefined));
    api.novelChapterList.mockReturnValue(new Promise(() => undefined));
    renderPanel();

    expect(await screen.findByTestId("manuscript-tree-loading")).toBeTruthy();
    expect(await screen.findByTestId("manuscript-editor-loading")).toBeTruthy();
    expect(screen.queryByTestId("manuscript-welcome")).toBeNull();
    expect(screen.queryByRole("button", { name: /新建第一卷/ })).toBeNull();
  });

  it("加载失败：左右都给出错误与重试，不误显示「还没有内容」", async () => {
    api.novelVolumeList.mockRejectedValue(new Error("db offline"));
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    renderPanel();

    const treeError = await screen.findByTestId("manuscript-tree-error");
    expect(within(treeError).getByText("读取章节树失败")).toBeTruthy();
    const editorError = await screen.findByTestId("manuscript-editor-error");
    expect(within(editorError).getByText("章节结构读取失败")).toBeTruthy();
    expect(within(editorError).getByRole("button", { name: "重试" })).toBeTruthy();
    expect(screen.queryByTestId("manuscript-welcome")).toBeNull();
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
