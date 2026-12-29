/**
 * @vitest-environment jsdom
 */
//! 卷章目录本地搜索契约（2026-12-01 正文精修轮）。
//!
//! 搜索只属于导航层：过滤卷名/章节名，不新增 IPC、不读正文、不改变真实排序，
//! 也不得重置当前章节或触发保存。当前章节被过滤隐藏时，编辑器保持原章节并给出
//! 清除筛选入口。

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

const novelContextApi = vi.hoisted(() => ({
  creativeInvoke: vi.fn(),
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
vi.mock("./creative/novel/ipc", () => novelContextApi);
vi.mock("./creative/ipc", () => ({ creativeInvoke: novelContextApi.creativeInvoke }));

vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";
import type { NovelChapterSummary, NovelVolume } from "../lib/bridge";

const VOLUME_TITLES = [
  "第一卷 · 旧城来客",
  "第二卷 · 河对岸的灯",
  "第三卷 · 雪落之前",
];
const CHAPTER_TITLES = ["启程", "雨夜", "渡口", "来信", "空屋", "旧照片", "灯下", "回声", "远行", "归途"];
/** 搜索字数测试使用确定字数：第一卷 1000+2000+3000=6000，未分卷 7000。 */
const FIXTURE_WORD_COUNTS: Record<string, number> = {
  "c1-1": 1000,
  "c1-2": 2000,
  "c1-3": 3000,
  "c-u1": 7000,
};

function makeVolume(index: number): NovelVolume {
  return {
    id: `v${index + 1}`,
    projectId: "p1",
    title: VOLUME_TITLES[index],
    sortOrder: index,
    createdAt: "2026-12-01T09:00:00+00:00",
    updatedAt: "2026-12-01T09:00:00+00:00",
  };
}

function makeChapter(
  id: string,
  volumeId: string | null,
  index: number,
  title: string,
): NovelChapterSummary {
  return {
    id,
    projectId: "p1",
    volumeId,
    title,
    wordCount: FIXTURE_WORD_COUNTS[id] ?? 0,
    sortOrder: index,
    createdAt: "2026-12-01T09:00:00+00:00",
    updatedAt: "2026-12-01T09:00:00+00:00",
  };
}

const volumes = VOLUME_TITLES.map((_, index) => makeVolume(index));
const chapters: NovelChapterSummary[] = [
  ...volumes.flatMap((volume, vi) =>
    CHAPTER_TITLES.map((name, ci) =>
      makeChapter(
        `c${vi + 1}-${ci + 1}`,
        volume.id,
        ci,
        vi === 1 && ci === 4 ? "第 5 章 · 一封挂号信" : `第 ${ci + 1} 章 · ${name}`,
      ),
    ),
  ),
  makeChapter("c-u1", null, 0, "未分卷 · 番外：渡口的雪"),
];

const selectedChapterId = "c1-1";
const selectedTitle = "第 1 章 · 启程";

beforeEach(() => {
  vi.clearAllMocks();
  novelContextApi.creativeInvoke.mockReset();
  api.novelVolumeList.mockResolvedValue({ volumes });
  api.novelChapterList.mockResolvedValue({ chapters });
  api.novelChapterGet.mockImplementation(async (id: string) => {
    const base = chapters.find((row) => row.id === id) ?? chapters[0];
    return {
      chapter: { ...base, id, content: id === selectedChapterId ? "初稿内容" : "", contentSha256: `sha-${id}` },
    };
  });
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) => {
    const base = chapters.find((row) => row.id === id) ?? chapters[0];
    return {
      chapter: {
        ...base,
        id,
        content,
        wordCount: content.replace(/\s/g, "").length,
        contentSha256: `sha-${content}`,
      },
    };
  });
  novelContextApi.novelCharacterList.mockResolvedValue({ characters: [] });
  novelContextApi.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  novelContextApi.novelEntityRefList.mockResolvedValue({ refs: [] });
});

afterEach(() => {
  cleanup();
});

function renderPanel() {
  const flushRef: { current: (() => Promise<boolean>) | null } = { current: null };
  render(
    <NovelManuscriptPanel
      projectId="p1"
      archived={false}
      onNotice={vi.fn()}
      registerFlush={(flush) => {
        flushRef.current = flush;
      }}
      initialChapterId={selectedChapterId}
    />,
  );
  return flushRef;
}

async function ready() {
  await screen.findAllByText(VOLUME_TITLES[0]);
  const textarea = await screen.findByLabelText(`${selectedTitle}正文`) as HTMLTextAreaElement;
  // A clean, loaded manuscript is ready without a successful new write.
  await waitFor(() => expect(textarea.value).toBe("初稿内容"));
  expect(api.novelChapterGet).toHaveBeenCalledWith(selectedChapterId, "p1");
  expect(screen.queryByText("待保存")).toBeNull();
  return textarea;
}

async function search(query: string) {
  const input = await screen.findByRole("searchbox", { name: "搜索卷名或章节名" });
  fireEvent.change(input, { target: { value: query } });
  return input;
}

function treeChapterTitles() {
  return Array.from(document.querySelectorAll(".manuscript-chapter-title")).map(
    (node) => node.textContent?.trim() ?? "",
  );
}

function tree() {
  const el = document.querySelector(".manuscript-tree");
  if (!el) throw new Error("manuscript tree not found");
  return within(el as HTMLElement);
}

function editorTitle() {
  const heading = document.querySelector(".manuscript-editor-title");
  return heading?.getAttribute("aria-label") ?? heading?.textContent?.trim() ?? "";
}

function volumeSections() {
  return Array.from(document.querySelectorAll(".manuscript-volume")).map((node) =>
    node.getAttribute("aria-label"),
  );
}

function volumeWords(label: string) {
  const section = Array.from(document.querySelectorAll(".manuscript-volume")).find(
    (node) => node.getAttribute("aria-label") === label,
  );
  if (!section) return null;
  return section.querySelector(".manuscript-volume-head-sub .manuscript-count")?.textContent?.trim() ?? null;
}

describe("NovelManuscriptPanel · 卷章目录", () => {
  it("合章成功后刷新同 ID 的正文、移除来源，且不将旧稿自动写回", async () => {
    const [target, source] = chapters;
    const combined = "初稿内容\n\n来源原稿";
    novelContextApi.creativeInvoke.mockImplementation(async (command: string) => {
      if (command === "novel_chapter_merge_preview") {
        return { previewHash: "hash", target, source, resultWordCount: 8, separator: "\n\n" };
      }
      expect(command).toBe("novel_chapter_merge_apply");
      api.novelChapterList.mockResolvedValue({ chapters: chapters.filter(({ id }) => id !== source.id) });
      api.novelChapterGet.mockResolvedValue({ chapter: { ...target, content: combined, contentSha256: "merged" } });
      return { targetChapterId: target.id, sourceChapterId: source.id, mergeId: "merge" };
    });
    renderPanel();
    const editor = await ready() as HTMLTextAreaElement;
    const volume = screen.getByRole("region", { name: VOLUME_TITLES[0] });
    fireEvent.click(within(volume).getByRole("button", { name: `章节「${target.title}」更多操作` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "合并到本章…" }));
    const picker = await screen.findByRole("combobox", { name: "来源章" });
    fireEvent.change(picker, { target: { value: source.title } });
    fireEvent.click(screen.getByRole("option", { name: /雨夜.*第一卷/ }));
    const confirm = screen.getByRole("button", { name: "确认合章" }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(editor.value).toBe(combined);
      expect(within(volume).queryByRole("button", { name: source.title })).toBeNull();
    });
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("卷章操作在更多菜单中，行内只保留一致的入口", async () => {
    await renderPanel();
    await ready();

    expect(screen.queryByRole("button", { name: `重命名章节「${selectedTitle}」` })).toBeNull();
    expect(screen.queryByRole("button", { name: `上移章节「${selectedTitle}」` })).toBeNull();
    expect(screen.queryByRole("button", { name: `下移章节「${selectedTitle}」` })).toBeNull();
    expect(screen.queryByRole("button", { name: `删除章节「${selectedTitle}」` })).toBeNull();

    const chapterLabel = `章节「${selectedTitle}」更多操作`;
    const volume = screen.getByRole("region", { name: VOLUME_TITLES[0] });
    const chapterMenuButton = within(volume).getByRole("button", { name: chapterLabel });
    expect(chapterMenuButton.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(chapterMenuButton);
    const chapterMenu = await screen.findByRole("menu", { name: chapterLabel });
    expect(within(chapterMenu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "重命名",
      "上移一位",
      "下移一位",
      "移动章节…",
      "合并到本章…",
      "合章记录",
      "删除章节",
    ]);

    const volumeLabel = `卷「${VOLUME_TITLES[0]}」更多操作`;
    fireEvent.click(screen.getByRole("button", { name: volumeLabel }));
    const volumeMenu = await screen.findByRole("menu", { name: volumeLabel });
    expect(within(volumeMenu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "重命名卷",
      "上移一卷",
      "下移一卷",
      "调整卷顺序…",
      "删除卷及章节",
    ]);
  });

  it("章名命中只显示匹配章节，卷字数仍按完整卷统计 6000", async () => {
    await renderPanel();
    await ready();
    expect(volumeWords(VOLUME_TITLES[0])).toBe("6000 字");
    await search("雨夜");
    expect(document.querySelectorAll(".manuscript-chapter").length).toBe(3);
    expect(volumeWords(VOLUME_TITLES[0])).toBe("6000 字");
    expect(editorTitle()).toBe(selectedTitle);
  });

  it("卷名命中显示整卷，字数保持 6000", async () => {
    await renderPanel();
    await ready();
    await search("旧城");
    expect(volumeSections()).toEqual([VOLUME_TITLES[0]]);
    expect(document.querySelectorAll(".manuscript-chapter").length).toBe(10);
    expect(volumeWords(VOLUME_TITLES[0])).toBe("6000 字");
  });

  it("未分卷字数独立按完整未分卷章节统计 7000", async () => {
    await renderPanel();
    await ready();
    expect(volumeWords("未分卷")).toBe("7000 字");
    await search("番外");
    expect(volumeSections()).toEqual(["未分卷"]);
    expect(volumeWords("未分卷")).toBe("7000 字");
  });

  it("无结果后清除搜索，卷字数恢复 6000", async () => {
    await renderPanel();
    await ready();
    await search("不存在的卷名或章节");
    expect(await screen.findByTestId("manuscript-tree-no-results")).toBeTruthy();
    expect(volumeWords(VOLUME_TITLES[0])).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    await waitFor(() => expect(volumeWords(VOLUME_TITLES[0])).toBe("6000 字"));
  });

  it("搜索后切换项目：筛选清空、新项目字数独立且不触发保存", async () => {
    const p2Volume: NovelVolume = {
      id: "pv1",
      projectId: "p2",
      title: "第二项目卷",
      sortOrder: 0,
      createdAt: "2026-12-03T09:00:00+00:00",
      updatedAt: "2026-12-03T09:00:00+00:00",
    };
    const p2Chapters: NovelChapterSummary[] = [
      {
        id: "p2c1",
        projectId: "p2",
        volumeId: "pv1",
        title: "另一项目的章",
        wordCount: 400,
        sortOrder: 0,
        createdAt: "2026-12-03T09:00:00+00:00",
        updatedAt: "2026-12-03T09:00:00+00:00",
      },
      {
        id: "p2c2",
        projectId: "p2",
        volumeId: "pv1",
        title: "另一项目的第二章",
        wordCount: 600,
        sortOrder: 1,
        createdAt: "2026-12-03T09:00:00+00:00",
        updatedAt: "2026-12-03T09:00:00+00:00",
      },
    ];
    const flushRef: { current: (() => Promise<boolean>) | null } = { current: null };
    const view = render(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={(flush) => {
          flushRef.current = flush;
        }}
        initialChapterId={selectedChapterId}
      />,
    );
    await ready();
    await search("雨夜");
    expect(document.querySelectorAll(".manuscript-chapter").length).toBe(3);

    api.novelVolumeList.mockImplementation(async (projectId: string) => ({
      volumes: projectId === "p2" ? [p2Volume] : volumes,
    }));
    api.novelChapterList.mockImplementation(async (projectId: string) => ({
      chapters: projectId === "p2" ? p2Chapters : chapters,
    }));
    api.novelChapterGet.mockImplementation(async (id: string) => {
      const base = [...chapters, ...p2Chapters].find((row) => row.id === id) ?? p2Chapters[0];
      return {
        chapter: { ...base, content: id === "p2c1" ? "第二项目正文" : "" },
      };
    });

    view.rerender(
      <NovelManuscriptPanel
        projectId="p2"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={(flush) => {
          flushRef.current = flush;
        }}
        initialChapterId={selectedChapterId}
      />,
    );
    await waitFor(() => expect(volumeSections()).toEqual(["第二项目卷"]));
    expect(volumeWords("第二项目卷")).toBe("1000 字");
    expect((screen.getByRole("searchbox", { name: "搜索卷名或章节名" }) as HTMLInputElement).value).toBe("");
    // 切项目后正文读取是异步的：等新章真正载入再断言，避免把加载中的占位文案当成结果。
    await waitFor(() => expect(editorTitle()).toBe("另一项目的章"));
    expect(screen.getByLabelText("另一项目的章正文")).toBeTruthy();
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("卷名命中：只显示该卷及其全部章节", async () => {
    await renderPanel();
    await ready();
    await search("河对岸");
    const sections = volumeSections();
    expect(sections).toEqual(["第二卷 · 河对岸的灯"]);
    expect(document.querySelectorAll(".manuscript-chapter").length).toBe(10);
    expect(tree().queryByText(VOLUME_TITLES[0])).toBeNull();
  });

  it("搜索变化后目录滚动回到顶部，命中卷标题不被旧滚动位置藏住", async () => {
    await renderPanel();
    await ready();
    const scroller = document.querySelector(".manuscript-tree-scroll") as HTMLDivElement;
    scroller.scrollTop = 180;
    await search("河对岸");
    await waitFor(() => expect(scroller.scrollTop).toBe(0));
    expect(screen.getByText(VOLUME_TITLES[1])).toBeTruthy();
  });

  it("章节名命中：显示所属卷与匹配章节", async () => {
    await renderPanel();
    await ready();
    await search("挂号信");
    expect(volumeSections()).toEqual(["第二卷 · 河对岸的灯"]);
    expect(document.querySelectorAll(".manuscript-chapter").length).toBe(1);
    expect(screen.getByText("第 5 章 · 一封挂号信")).toBeTruthy();
    expect(tree().queryByText("第 1 章 · 启程")).toBeNull();
  });

  it("未分卷章节独立参与搜索", async () => {
    await renderPanel();
    await ready();
    await search("番外");
    expect(volumeSections()).toEqual(["未分卷"]);
    expect(screen.getByText("未分卷 · 番外：渡口的雪")).toBeTruthy();
  });

  it("无匹配：目录内部显示紧凑空态，清除后恢复完整目录", async () => {
    await renderPanel();
    await ready();
    await search("不存在的卷名或章节");
    expect(await screen.findByTestId("manuscript-tree-no-results")).toBeTruthy();
    expect(screen.queryByTestId("manuscript-welcome")).toBeNull();
    expect(screen.queryByText("卷与章节会显示在这里")).toBeNull();
    expect(document.querySelectorAll(".manuscript-chapter").length).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    await waitFor(() => expect(document.querySelectorAll(".manuscript-chapter").length).toBe(31));
    expect(volumeSections()).toEqual([...VOLUME_TITLES, "未分卷"]);
  });

  it("搜索框清除按钮恢复完整目录，且不改变当前章节", async () => {
    await renderPanel();
    await ready();
    await search("挂号信");
    fireEvent.click(screen.getByRole("button", { name: "清除目录搜索" }));
    await waitFor(() => expect(document.querySelectorAll(".manuscript-chapter").length).toBe(31));
    expect(editorTitle()).toBe(selectedTitle);
    expect(screen.getByLabelText(`${selectedTitle}正文`)).toBeTruthy();
  });

  it("当前章节被筛选隐藏：编辑器保持原章节并给出清除入口", async () => {
    await renderPanel();
    const textarea = await ready();
    await search("挂号信");
    expect(editorTitle()).toBe(selectedTitle);
    expect(screen.getByLabelText(`${selectedTitle}正文`)).toBe(textarea);
    expect(screen.getByText(/当前章节「第 1 章 · 启程」不在筛选结果中/)).toBeTruthy();
    expect(screen.getByText("第 5 章 · 一封挂号信")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    await waitFor(() => expect(document.querySelectorAll(".manuscript-chapter").length).toBe(31));
    expect(editorTitle()).toBe(selectedTitle);
    expect(screen.queryByText(/不在筛选结果中/)).toBeNull();
  });

  it("筛选不改变真实排序，也不触发保存", async () => {
    await renderPanel();
    await ready();
    const before = treeChapterTitles();
    expect(before).toEqual(chapters.map((row) => row.title));
    api.novelChapterSaveContent.mockClear();

    await search("第");
    const after = treeChapterTitles();
    expect(after).toEqual(
      chapters.filter((row) => row.title.includes("第")).map((row) => row.title),
    );
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("筛选结果中不出现创建入口；清除后恢复唯一的新建章节入口", async () => {
    await renderPanel();
    await ready();
    expect(screen.getAllByRole("button", { name: "新建章节" }).length).toBe(4);
    await search("挂号信");
    expect(screen.queryByRole("button", { name: "新建章节" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清除目录搜索" }));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "新建章节" }).length).toBe(4),
    );
  });

  it("搜索输入不重挂正文 textarea（长篇输入状态不被导航过滤打断）", async () => {
    await renderPanel();
    const textarea = await ready();
    fireEvent.change(textarea, { target: { value: "正在写的正文" } });
    expect(screen.getByText("待保存")).toBeTruthy();
    await search("渡口");
    const same = screen.getByLabelText(`${selectedTitle}正文`) as HTMLTextAreaElement;
    expect(same).toBe(textarea);
    expect(same.value).toBe("正在写的正文");
  });
});
