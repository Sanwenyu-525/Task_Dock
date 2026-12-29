/**
 * @vitest-environment jsdom
 */
//! 小说「正文」模块（B1 第二轮）：串行保存、离开前落盘、归档只读。
//! 只 mock 桥接层，不 mock React/DOM；用 deferred Promise 模拟真实请求竞争。

import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

/** 本章资料检查器走自己的 IPC 包装层；这里给空数据，只验证正文保存机制不被干扰。 */
const novelContextApi = vi.hoisted(() => ({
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
vi.mock("./manuscriptStructureDeletion", async () => (await import("./manuscriptStructureDeletion.testFixtures")).manuscriptStructureDeletionFixture(api));

vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";
import { novelMobileCompanionGet, novelMobileReviewResolve, novelMobileCompanionPush } from "../lib/bridge";
import { manuscriptProjectFixture } from "./manuscriptProject.testFixtures";
import {
  installWorkbenchCloseGuard,
  type WorkbenchCloseGuardHandle,
} from "./workbenchCloseGuard";

const volume = {
  id: "v1",
  projectId: "p1",
  title: "第一卷",
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};

const chapter = {
  contentSha256: "sha-initial",
  id: "c1",
  projectId: "p1",
  volumeId: "v1",
  title: "第一章",
  wordCount: 4,
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function saveResult(id: string, content: string) {
  return {
    chapter: {
      ...chapter,
      id,
      content,
      wordCount: content.replace(/\s/g, "").length,
      // 后端保存成功后必定回传新哈希；用内容派生一个稳定值，供基线更新断言。
      contentSha256: `sha-${content}`,
    },
  };
}

/** 章节操作已收进“更多”菜单；测试统一从真实入口打开再点菜单项。 */
async function clickChapterMenuAction(title: string, action: string) {
  fireEvent.click(screen.getByRole("button", { name: `章节「${title}」更多操作` }));
  const menu = await screen.findByRole("menu", { name: `章节「${title}」更多操作` });
  fireEvent.click(within(menu).getByRole("menuitem", { name: action }));
}

async function clickVolumeMenuAction(title: string, action: string) {
  fireEvent.click(screen.getByRole("button", { name: `卷「${title}」更多操作` }));
  const menu = await screen.findByRole("menu", { name: `卷「${title}」更多操作` });
  fireEvent.click(within(menu).getByRole("menuitem", { name: action }));
}

async function expectArchivedChapterMenuReadOnly() {
  const trigger = screen.getByRole("button", { name: "章节「第一章」更多操作" });
  expect((trigger as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(trigger);
  const menu = await screen.findByRole("menu", { name: "章节「第一章」更多操作" });
  expect(within(menu).getAllByRole("menuitem").map(item => item.textContent)).toEqual(["合章记录"]);
  fireEvent.click(trigger);
}

type ImpactFixture = {
  targetKind: "chapter" | "volume";
  chapterCount: number;
  wordCount: number;
  cascade: {
    revisions: number;
    revisionWordCount: number;
    scenes: number;
    sceneLinks: number;
    presentations: number;
    entityRefs: number;
    entityRefsCharacter: number;
    entityRefsWorldview: number;
  };
  nulled: {
    reviewIssues: number;
    reviewRounds: number;
    arcNodes: number;
    relationStages: number;
    outlineNodes: number;
    threadStatusHistory: number;
    continuityFindingScopes: number;
  };
  weakInvalid: {
    storyThreadLinks: number;
    storyThreadLinkChapters: number;
    storyThreadLinkScenes: number;
    continuityFindingTargets: number;
    continuityEvidence: number;
    continuityRuns: number;
  };
  preserved: { timelineEvents: number; timelineEventLinks: number };
};

function makeImpact(overrides: Partial<ImpactFixture> = {}): ImpactFixture {
  return {
    targetKind: "chapter",
    chapterCount: 1,
    wordCount: 4,
    cascade: {
      revisions: 2,
      revisionWordCount: 120,
      scenes: 3,
      sceneLinks: 5,
      presentations: 4,
      entityRefs: 9,
      entityRefsCharacter: 6,
      entityRefsWorldview: 3,
    },
    nulled: {
      reviewIssues: 1,
      reviewRounds: 2,
      arcNodes: 3,
      relationStages: 4,
      outlineNodes: 5,
      threadStatusHistory: 6,
      continuityFindingScopes: 7,
    },
    weakInvalid: {
      storyThreadLinks: 2,
      storyThreadLinkChapters: 1,
      storyThreadLinkScenes: 1,
      continuityFindingTargets: 3,
      continuityEvidence: 4,
      continuityRuns: 5,
    },
    preserved: { timelineEvents: 2, timelineEventLinks: 3 },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem("taskdock.novel.manuscript.resume:p1");
  api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, content: "初稿内容" } });
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) =>
    saveResult(id, content),
  );
  api.novelChapterDelete.mockResolvedValue(undefined);
  api.novelVolumeDelete.mockResolvedValue(undefined);
  api.novelChapterDeleteImpact.mockResolvedValue(makeImpact());
  api.novelVolumeDeleteImpact.mockResolvedValue(
    makeImpact({ targetKind: "volume", chapterCount: 1, wordCount: 4 }),
  );
  novelContextApi.novelCharacterList.mockResolvedValue({ characters: [] });
  novelContextApi.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  novelContextApi.novelEntityRefList.mockResolvedValue({ refs: [] });
});

/** 每个用例安装的关闭协调器：必须 stop，否则销毁兜底计时器会跨用例触发。 */
const closeGuards: WorkbenchCloseGuardHandle[] = [];

afterEach(() => {
  while (closeGuards.length > 0) closeGuards.pop()?.stop();
  cleanup();
});

function renderPanel(options?: {
  archived?: boolean;
  projectId?: string;
  onNotice?: ReturnType<typeof vi.fn>;
  initialChapterId?: string | null;
  onInitialChapterApplied?: () => void;
}) {
  const onNotice = options?.onNotice ?? vi.fn();
  const flushRef: { current: (() => Promise<boolean>) | null } = { current: null };
  const view = render(
    <NovelManuscriptPanel
      projectId={options?.projectId ?? "p1"}
      archived={options?.archived ?? false}
      onNotice={onNotice}
      registerFlush={(flush) => {
        flushRef.current = flush;
      }}
      initialChapterId={options?.initialChapterId}
      onInitialChapterApplied={options?.onInitialChapterApplied}
    />,
  );
  return { onNotice, flushRef, view };
}

async function getPanel(flushRef: { current: (() => Promise<boolean>) | null }) {
  await screen.findAllByText("第一卷");
  const textarea = (await screen.findByLabelText("第一章正文")) as HTMLTextAreaElement;
  await waitFor(() => expect(flushRef.current).not.toBeNull());
  return textarea;
}

describe("NovelManuscriptPanel · 串行保存", () => {
  it("保存中继续输入：同一时刻只有一个请求，完成后自动补交最新正文", async () => {
    const calls: Array<{ id: string; content: string; deferred: Deferred<ReturnType<typeof saveResult>> }> =
      [];
    api.novelChapterSaveContent.mockImplementation(
      (id: string, content: string) => {
        const d = deferred<ReturnType<typeof saveResult>>();
        calls.push({ id, content, deferred: d });
        return d.promise;
      },
    );
    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);

    fireEvent.change(textarea, { target: { value: "版本A" } });
    expect(screen.getByText("待保存")).toBeTruthy();
    await act(async () => {
      void flushRef.current?.();
    });
    expect(calls.map((c) => c.content)).toEqual(["版本A"]);
    expect(screen.getByText("保存中…")).toBeTruthy();

    // A 在途时继续输入 B，并再次请求落盘；不得并发发出 B。
    fireEvent.change(textarea, { target: { value: "版本B" } });
    await act(async () => {
      void flushRef.current?.();
    });
    expect(calls.map((c) => c.content)).toEqual(["版本A"]);

    await act(async () => {
      calls[0].deferred.resolve(saveResult("c1", "版本A"));
      await Promise.resolve();
    });
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].content).toBe("版本B");

    await act(async () => {
      calls[1].deferred.resolve(saveResult("c1", "版本B"));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText("已自动保存")).toBeTruthy());
    expect(textarea.value).toBe("版本B");
    expect(screen.getByText(/本章 3 字/)).toBeTruthy();
  });

  it("连续输入只补交最后一版，不为每个中间版本发请求", async () => {
    const calls: Array<{ content: string; deferred: Deferred<ReturnType<typeof saveResult>> }> = [];
    api.novelChapterSaveContent.mockImplementation((_id: string, content: string) => {
      const d = deferred<ReturnType<typeof saveResult>>();
      calls.push({ content, deferred: d });
      return d.promise;
    });
    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);

    fireEvent.change(textarea, { target: { value: "第一版" } });
    await act(async () => {
      void flushRef.current?.();
    });
    expect(calls.map((c) => c.content)).toEqual(["第一版"]);

    fireEvent.change(textarea, { target: { value: "中间版" } });
    fireEvent.change(textarea, { target: { value: "最终版" } });
    await act(async () => {
      void flushRef.current?.();
    });
    expect(calls.map((c) => c.content)).toEqual(["第一版"]);

    await act(async () => {
      calls[0].deferred.resolve(saveResult("c1", "第一版"));
      await Promise.resolve();
    });
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].content).toBe("最终版");

    await act(async () => {
      calls[1].deferred.resolve(saveResult("c1", "最终版"));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText("已自动保存")).toBeTruthy());
    expect(textarea.value).toBe("最终版");
  });

  it("「已自动保存」只短暂展示，到时自动收起；再次保存会重新提示", async () => {
    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);
    // 静默态不常驻显示「自动保存」。
    expect(screen.queryByText("自动保存")).toBeNull();
    expect(document.querySelector(".novel-msx-pill")?.childNodes.length).toBe(0);

    vi.useFakeTimers();
    try {
      fireEvent.change(textarea, { target: { value: "第一版" } });
      await act(async () => { await flushRef.current?.(); });
      expect(screen.getByText("已自动保存")).toBeTruthy();

      await act(async () => { vi.advanceTimersByTime(2999); });
      expect(screen.getByText("已自动保存")).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(screen.queryByText("已自动保存")).toBeNull();
      expect(document.querySelector(".novel-msx-pill")?.childNodes.length).toBe(0);

      fireEvent.change(textarea, { target: { value: "第二版" } });
      await act(async () => { await flushRef.current?.(); });
      expect(screen.getByText("已自动保存")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])("保存中改回上一基线，离开须等待实际落盘（archived=%s）", async (archived) => {
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
    api.novelChapterGet.mockImplementation(async (id: string) => ({
      chapter: id === "c2" ? { ...second, content: "第二章正文" } : { ...chapter, content: "初稿内容" },
    }));
    const pending = deferred<ReturnType<typeof saveResult>>();
    const reverted = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValueOnce(pending.promise);
    if (!archived) api.novelChapterSaveContent.mockReturnValueOnce(reverted.promise);

    const { flushRef, onNotice, view } = renderPanel();
    const textarea = await getPanel(flushRef);
    const original = textarea.value;
    fireEvent.change(textarea, { target: { value: "在途版本" } });
    await act(async () => { void flushRef.current?.(); });
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
    fireEvent.change(textarea, { target: { value: original } });

    if (archived) {
      view.rerender(
        <NovelManuscriptPanel projectId="p1" archived onNotice={onNotice} registerFlush={(flush) => {
          flushRef.current = flush;
        }} />,
      );
      expect(textarea.readOnly).toBe(true);
    }
    const left = vi.fn();
    await act(async () => {
      void flushRef.current?.().then(left);
      fireEvent.click(screen.getByRole("button", { name: "第二章" }));
    });
    expect(left).not.toHaveBeenCalled();
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("c2");

    await act(async () => { pending.resolve(saveResult("c1", "在途版本")); });
    if (archived) {
      expect(left).toHaveBeenCalledWith(false);
      expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
      expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("c2");
      expect(screen.getByLabelText("第一章正文")).toHaveProperty("value", original);
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("项目已归档"));
    } else {
      expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(2);
      expect(api.novelChapterSaveContent).toHaveBeenLastCalledWith("c1", original, "sha-在途版本");
      expect(left).not.toHaveBeenCalled();
      expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("c2");
      await act(async () => { reverted.resolve(saveResult("c1", original)); });
      expect(left).toHaveBeenCalledWith(true);
      expect(await screen.findByLabelText("第二章正文")).toBeTruthy();
    }
  });

  it.each([false, true])("保存期间的最新选章意图决定是否跳转（stay=%s）", async (stay) => {
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
    api.novelChapterGet.mockImplementation(async (id: string) => ({
      chapter: id === "c2" ? { ...second, content: "第二章正文" } : { ...chapter, content: "初稿内容" },
    }));
    const pending = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValueOnce(pending.promise);
    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);

    fireEvent.change(textarea, { target: { value: "待保存的正文" } });
    fireEvent.click(screen.getByRole("button", { name: "第二章" }));
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("c2");
    if (stay) fireEvent.click(screen.getByRole("button", { name: "第一章" }));

    await act(async () => { pending.resolve(saveResult("c1", "待保存的正文")); });
    if (stay) {
      expect(screen.getByLabelText("第一章正文")).toHaveProperty("value", "待保存的正文");
      expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("c2");
    } else {
      expect(await screen.findByLabelText("第二章正文")).toBeTruthy();
      expect(api.novelChapterGet).toHaveBeenCalledWith("c2", "p1");
    }
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
  });

  it("保存失败后保留草稿，重试成功才允许切换章节", async () => {
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
    api.novelChapterGet.mockImplementation(async (id: string) => ({
      chapter: id === "c2" ? { ...second, content: "第二章正文" } : { ...chapter, content: "初稿内容" },
    }));
    api.novelChapterSaveContent
      .mockRejectedValueOnce(new Error("磁盘只读"))
      .mockImplementation(async (id: string, content: string) => saveResult(id, content));

    const { flushRef, onNotice } = renderPanel();
    const textarea = await getPanel(flushRef);
    fireEvent.change(textarea, { target: { value: "未保存草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "第二章" }));
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("正文保存失败")));
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("c2");
    expect(textarea.value).toBe("未保存草稿");
    expect(screen.getByText("保存失败，可重试")).toBeTruthy();
    expect(screen.queryByText("写入失败", { exact: true })).toBeNull();
    expect(screen.queryByText(/最近保存/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText("已自动保存")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "第二章" }));
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledWith("c2", "p1"));
  });

  it("新建章节前保存失败：不创建、不切换、草稿保留", async () => {
    api.novelChapterSaveContent.mockRejectedValue(new Error("写入失败"));
    const { flushRef, onNotice } = renderPanel();
    const textarea = await getPanel(flushRef);
    fireEvent.change(textarea, { target: { value: "新建前的草稿" } });
    fireEvent.click(screen.getAllByRole("button", { name: /新建章节/ })[0]);
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalled());
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("正文保存失败")));
    expect(api.novelChapterSave).not.toHaveBeenCalled();
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
    expect(textarea.value).toBe("新建前的草稿");
  });
});

describe("NovelManuscriptPanel · 正文冲突", () => {
  const conflictError = () =>
    new Error("content_conflict: 正文已被其他保存更新，请刷新后重试");

  it("正常保存携带读取基线，成功后用返回哈希更新基线", async () => {
    api.novelChapterGet.mockResolvedValue({
      chapter: { ...chapter, content: "初稿内容", contentSha256: "sha-v1" },
    });
    const calls: Array<[string, string, string | undefined]> = [];
    api.novelChapterSaveContent.mockImplementation(
      async (id: string, content: string, expected?: string) => {
        calls.push([id, content, expected]);
        return saveResult(id, content);
      },
    );

    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);

    fireEvent.change(textarea, { target: { value: "第一版" } });
    await act(async () => {
      await flushRef.current?.();
    });
    expect(calls).toEqual([["c1", "第一版", "sha-v1"]]);

    fireEvent.change(textarea, { target: { value: "第二版" } });
    await act(async () => {
      await flushRef.current?.();
    });
    // 第二次保存必须使用第一次保存返回的新哈希，而不是读取时的旧哈希。
    expect(calls[1]).toEqual(["c1", "第二版", "sha-第一版"]);
    await waitFor(() => expect(screen.getByText("已自动保存")).toBeTruthy());
  });

  it("旧后端保存回执无摘要时，不能借用下一次外部修改的摘要继续写正文", async () => {
    let remote = { ...chapter, content: "初稿内容", contentSha256: "sha-initial" };
    api.novelChapterGet.mockImplementation(async () => ({ chapter: { ...remote } }));
    api.novelChapterSaveContent.mockImplementation(async (id: string, content: string, expected: string) => {
      if (expected !== remote.contentSha256) throw conflictError();
      const own = saveResult(id, content);
      // 第一笔写入确实成功，但旧后端的回执没带摘要。重读前 CLI 已写新正文。
      remote = { ...remote, content: "外部已保存的新稿", contentSha256: "sha-external-new" };
      return { ...own, chapter: { ...own.chapter, contentSha256: null } };
    });
    const { flushRef } = renderPanel();
    const editor = await getPanel(flushRef);
    fireEvent.change(editor, { target: { value: "作者第一稿" } });
    await act(async () => { await flushRef.current?.(); });
    await screen.findByText("正文冲突，草稿已保留");
    fireEvent.change(editor, { target: { value: "作者继续输入" } });
    await act(async () => { expect(await flushRef.current?.()).toBe(false); });
    expect(api.novelChapterSaveContent.mock.calls).toEqual([["c1", "作者第一稿", "sha-initial"]]);
    expect(remote.content).toBe("外部已保存的新稿");
    expect(editor.value).toBe("作者继续输入");
  });

  it("冲突：显示提示且不写库；稍后处理后仍禁用自动保存", async () => {
    api.novelChapterGet.mockResolvedValue({
      chapter: { ...chapter, content: "初稿内容", contentSha256: "sha-v1" },
    });
    api.novelChapterSaveContent.mockRejectedValue(conflictError());

    const { flushRef, onNotice } = renderPanel();
    const textarea = await getPanel(flushRef);
    fireEvent.change(textarea, { target: { value: "本地草稿" } });
    await act(async () => {
      await flushRef.current?.();
    });

    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
    expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "本地草稿", "sha-v1");
    expect(
      screen.getByText(/本章正文已在其他窗口或 Agent 中被修改/),
    ).toBeTruthy();
    expect(screen.getByText("正文冲突")).toBeTruthy();
    expect(textarea.value).toBe("本地草稿");
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("其他窗口或 Agent"),
      ),
    );

    // 稍后处理：只收起提示，冲突态与本地草稿都保留。
    fireEvent.click(screen.getByRole("button", { name: "稍后处理" }));
    expect(screen.queryByText(/本章正文已在其他窗口或 Agent 中被修改/)).toBeNull();
    expect(screen.getByText("正文冲突")).toBeTruthy();

    // 继续输入超过防抖时间也不得自动保存（不重试、不刷屏）。
    fireEvent.change(textarea, { target: { value: "稍后继续输入" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    });
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);

    // 可从胶囊旁的处理入口重新展开提示。
    fireEvent.click(screen.getByRole("button", { name: "处理冲突" }));
    expect(
      screen.getByText(/本章正文已在其他窗口或 Agent 中被修改/),
    ).toBeTruthy();
  });

  it("保存我的版本必须审阅现稿；确认前再次外部改稿仍受CAS保护", async () => {
    let remote = { ...chapter, content: "初稿内容", contentSha256: "sha-v1" };
    api.novelChapterGet.mockImplementation(async () => ({ chapter: { ...remote } }));
    api.novelChapterSaveContent.mockImplementation(async (id: string, content: string, expected: string) => {
      if (expected !== remote.contentSha256) throw conflictError();
      const result = saveResult(id, content); remote = { ...remote, content, contentSha256: result.chapter.contentSha256 }; return result;
    });
    const { flushRef } = renderPanel(); const textarea = await getPanel(flushRef);
    fireEvent.change(textarea, { target: { value: "我的版本" } });
    remote = { ...remote, content: "外部第一次修改", contentSha256: "sha-remote-1" };
    await act(async () => { await flushRef.current?.(); });
    fireEvent.click(screen.getByRole("button", { name: "保存我的版本" }));
    const firstReview = await screen.findByRole("dialog", { name: "审阅正文冲突" });
    await within(firstReview).findByDisplayValue("外部第一次修改");
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
    remote = { ...remote, content: "外部第二次修改", contentSha256: "sha-remote-2" };
    fireEvent.click(within(firstReview).getByRole("button", { name: "保存已审阅的我的版本" }));
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(2));
    expect(api.novelChapterSaveContent).toHaveBeenLastCalledWith("c1", "我的版本", "sha-remote-1");
    expect(remote.content).toBe("外部第二次修改"); expect(textarea.value).toBe("我的版本");
    fireEvent.click(await screen.findByRole("button", { name: "保存我的版本" }));
    const nextReview = await screen.findByRole("dialog", { name: "审阅正文冲突" });
    await within(nextReview).findByDisplayValue("外部第二次修改");
    fireEvent.click(within(nextReview).getByRole("button", { name: "保存已审阅的我的版本" }));
    await waitFor(() => expect(remote.content).toBe("我的版本"));
    expect(api.novelChapterSaveContent).toHaveBeenLastCalledWith("c1", "我的版本", "sha-remote-2");
    fireEvent.change(textarea, { target: { value: "继续编辑" } });
    await act(async () => { await flushRef.current?.(); });
    expect(api.novelChapterSaveContent).toHaveBeenLastCalledWith("c1", "继续编辑", "sha-我的版本");
  });

  it("载入最新正文：确认后替换编辑器内容并采用远端哈希作为新基线", async () => {
    api.novelChapterGet
      .mockResolvedValueOnce({
        chapter: { ...chapter, content: "初稿内容", contentSha256: "sha-v1" },
      })
      .mockResolvedValueOnce({
        chapter: { ...chapter, content: "其他窗口的正文", contentSha256: "sha-remote" },
      });
    const calls: Array<unknown[]> = [];
    api.novelChapterSaveContent.mockImplementation(async (...args: unknown[]) => {
      calls.push(args);
      if (calls.length === 1) throw conflictError();
      return saveResult("c1", String(args[1]));
    });

    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);
    fireEvent.change(textarea, { target: { value: "本地未保存修改" } });
    await act(async () => {
      await flushRef.current?.();
    });
    expect(calls).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "载入最新正文" }));
    // 必须确认会丢弃本地未保存修改。
    const confirm = await screen.findByRole("button", { name: "丢弃并载入最新正文" });
    fireEvent.click(confirm);

    await waitFor(() => expect(textarea.value).toBe("其他窗口的正文"));
    expect(screen.queryByText(/本章正文已在其他窗口或 Agent 中被修改/)).toBeNull();
    expect(api.novelChapterGet).toHaveBeenCalledTimes(2);

    fireEvent.change(textarea, { target: { value: "载入后继续写" } });
    await act(async () => {
      await flushRef.current?.();
    });
    expect(calls[1]).toEqual(["c1", "载入后继续写", "sha-remote"]);
  });
});

describe("NovelManuscriptPanel · 删除安全", () => {
    it("影响加载中禁用保存草稿、丢弃草稿删除和直接删除", async () => {
      const d = deferred<ImpactFixture>();
      api.novelChapterDeleteImpact.mockReturnValue(d.promise);
      const { flushRef } = renderPanel();
      const textarea = await getPanel(flushRef);
      fireEvent.change(textarea, { target: { value: "未保存草稿" } });

      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      expect(within(dialog).getByText("正在查询删除影响…")).toBeTruthy();

      const saveThenDelete = within(dialog).getByRole("button", { name: "保存正文并更新影响" });
      const discard = within(dialog).getByRole("button", { name: "丢弃草稿并删除" });
      expect((saveThenDelete as HTMLButtonElement).disabled).toBe(true);
      expect((discard as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(saveThenDelete);
      fireEvent.click(discard);
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
      expect(api.novelChapterSaveContent).not.toHaveBeenCalled();

      await act(async () => {
        d.resolve(makeImpact());
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(
          (within(dialog).getByRole("button", { name: "保存正文并更新影响" }) as HTMLButtonElement)
            .disabled,
        ).toBe(false),
      );
    });

    it("影响查询失败：显示错误与重查入口，删除按钮禁用，确认不发请求", async () => {
      api.novelChapterDeleteImpact.mockRejectedValue(new Error("接口超时"));
      const { flushRef } = renderPanel();
      await getPanel(flushRef);

      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText(/删除影响查询失败/);
      expect(within(dialog).getByRole("button", { name: "重新查询影响" })).toBeTruthy();
      const remove = within(dialog).getByRole("button", { name: "删除" });
      expect((remove as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(remove);
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
    });

    it("失败后重新查询成功：展示分组数字，删除按钮恢复", async () => {
      api.novelChapterDeleteImpact
        .mockRejectedValueOnce(new Error("接口超时"))
        .mockResolvedValueOnce(
          makeImpact({
            cascade: { ...makeImpact().cascade, scenes: 7 },
          }),
        );
      const { flushRef } = renderPanel();
      await getPanel(flushRef);

      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText(/删除影响查询失败/);

      fireEvent.click(within(dialog).getByRole("button", { name: "重新查询影响" }));
      await within(dialog).findByText("永久删除");
      expect(within(dialog).getByText(/场景：7 个/)).toBeTruthy();
      expect(
        (within(dialog).getByRole("button", { name: "删除" }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });

    it("章节影响快照：逐项数字正确，0 值行也展示", async () => {
      api.novelChapterDeleteImpact.mockResolvedValue(
        makeImpact({
          wordCount: 4,
          cascade: {
            revisions: 2,
            revisionWordCount: 120,
            scenes: 3,
            sceneLinks: 5,
            presentations: 4,
            entityRefs: 9,
            entityRefsCharacter: 6,
            entityRefsWorldview: 3,
          },
          nulled: {
            reviewIssues: 0,
            reviewRounds: 0,
            arcNodes: 3,
            relationStages: 4,
            outlineNodes: 0,
            threadStatusHistory: 0,
            continuityFindingScopes: 0,
          },
          weakInvalid: {
            storyThreadLinks: 0,
            storyThreadLinkChapters: 0,
            storyThreadLinkScenes: 0,
            continuityFindingTargets: 3,
            continuityEvidence: 0,
            continuityRuns: 0,
          },
          preserved: { timelineEvents: 2, timelineEventLinks: 3 },
        }),
      );
      const { flushRef } = renderPanel();
      await getPanel(flushRef);

      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText("永久删除");

      expect(within(dialog).getByText(/本章正文：4 字/)).toBeTruthy();
      expect(within(dialog).getByText(/版本快照：2 个（120 字）/)).toBeTruthy();
      expect(within(dialog).getByText(/场景：3 个/)).toBeTruthy();
      expect(within(dialog).getByText(/场景关联：5 条/)).toBeTruthy();
      expect(within(dialog).getByText(/叙事呈现：4 条/)).toBeTruthy();
      expect(within(dialog).getByText(/人物引用：6 条/)).toBeTruthy();
      expect(within(dialog).getByText(/世界观引用：3 条/)).toBeTruthy();
      expect(within(dialog).getByText(/实体引用合计：9 条/)).toBeTruthy();
      expect(within(dialog).getByText(/审校问题：0 条/)).toBeTruthy();
      expect(within(dialog).getByText(/审校轮次：0 轮/)).toBeTruthy();
      expect(within(dialog).getByText(/弧光节点：3 个/)).toBeTruthy();
      expect(within(dialog).getByText(/关系阶段：4 个/)).toBeTruthy();
      expect(within(dialog).getByText(/大纲节点：0 个/)).toBeTruthy();
      expect(within(dialog).getByText(/主线状态历史：0 条/)).toBeTruthy();
      expect(within(dialog).getByText(/连续性 Finding 作用域：0 个/)).toBeTruthy();
      expect(within(dialog).getByText(/StoryThread 弱引用：0 条/)).toBeTruthy();
      expect(within(dialog).getByText(/连续性 Finding 目标：3 个/)).toBeTruthy();
      expect(within(dialog).getByText(/连续性证据：0 条/)).toBeTruthy();
      expect(within(dialog).getByText(/连续性运行记录：0 次/)).toBeTruthy();
      expect(within(dialog).getByText(/时间线事件：2 个（关联 3 条）/)).toBeTruthy();
      expect(api.novelChapterDeleteImpact).toHaveBeenCalledWith("p1", "c1");
    });

    it("卷影响快照：章节数、总字数与跨章聚合正确", async () => {
      const chapter2 = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
      api.novelChapterList.mockResolvedValue({ chapters: [chapter, chapter2] });
      api.novelVolumeDeleteImpact.mockResolvedValue(
        makeImpact({
          targetKind: "volume",
          chapterCount: 2,
          wordCount: 12,
          cascade: {
            revisions: 5,
            revisionWordCount: 300,
            scenes: 4,
            sceneLinks: 6,
            presentations: 2,
            entityRefs: 8,
            entityRefsCharacter: 5,
            entityRefsWorldview: 3,
          },
        }),
      );
      const { flushRef } = renderPanel();
      await getPanel(flushRef);

      await clickVolumeMenuAction("第一卷", "删除卷及章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除卷" });
      await within(dialog).findByText("永久删除");

      expect(within(dialog).getByText(/卷内章节：2 章/)).toBeTruthy();
      expect(within(dialog).getByText(/已保存正文总字数：12 字/)).toBeTruthy();
      expect(within(dialog).getByText(/版本快照：5 个（300 字）/)).toBeTruthy();
      expect(api.novelVolumeDeleteImpact).toHaveBeenCalledWith("p1", "v1");
    });

    it("未保存正文：保存失败不删除；明确丢弃后才删除", async () => {
      api.novelChapterSaveContent.mockRejectedValueOnce(new Error("磁盘只读"));
      const { flushRef } = renderPanel();
      const textarea = await getPanel(flushRef);
      fireEvent.change(textarea, { target: { value: "先存失败再丢弃" } });
      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText("永久删除");
      fireEvent.click(within(dialog).getByRole("button", { name: "保存正文并更新影响" }));
      await waitFor(() =>
        expect(within(dialog).getByText(/保存失败，已取消删除/)).toBeTruthy(),
      );
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
      expect(textarea.value).toBe("先存失败再丢弃");
      // 明确丢弃草稿并删除：不再发起新保存。
      fireEvent.click(within(dialog).getByRole("button", { name: "丢弃草稿并删除" }));
      await waitFor(() => expect(api.novelChapterDelete).toHaveBeenCalledWith("c1"));
    });

    it("删除失败：正文、选中态、章节树与对话框仍保留", async () => {
      api.novelChapterDelete.mockRejectedValueOnce(new Error("数据库忙"));
      const { flushRef } = renderPanel();
      const textarea = await getPanel(flushRef);

      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText("永久删除");
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

      await waitFor(() => expect(within(dialog).getByText(/删除失败：数据库忙/)).toBeTruthy());
      expect(screen.getByLabelText("第一章正文")).toBe(textarea);
      expect(textarea.value).toBe("初稿内容");
      expect(screen.getByRole("button", { name: "第一章" })).toBeTruthy();
      expect(screen.getByRole("dialog", { name: "确认删除章节" })).toBeTruthy();
    });

    it("双击删除按钮：只发一次删除请求，按钮进入删除中", async () => {
      const d = deferred<void>();
      api.novelChapterDelete.mockReturnValue(d.promise);
      const { flushRef } = renderPanel();
      await getPanel(flushRef);

      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText("永久删除");
      const remove = within(dialog).getByRole("button", { name: "删除" });
      fireEvent.click(remove);
      fireEvent.click(remove);

      await waitFor(() => expect(api.novelChapterDelete).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(within(dialog).getByText("删除中…")).toBeTruthy());
      await act(async () => {
        d.resolve(undefined);
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("归档项目：删除入口禁用，确认路径不发任何写请求", async () => {
      renderPanel({ archived: true });
      await screen.findByLabelText("第一章正文");

      await expectArchivedChapterMenuReadOnly();
      expect(
        (screen.getByRole("button", { name: "卷「第一卷」更多操作" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
      expect(api.novelVolumeDelete).not.toHaveBeenCalled();
      expect(api.novelChapterDeleteImpact).not.toHaveBeenCalled();
      expect(api.novelVolumeDeleteImpact).not.toHaveBeenCalled();
    });

    it("切换项目：旧项目晚到的影响响应不回写", async () => {
      const chapterImpact = deferred<ImpactFixture>();
      api.novelChapterDeleteImpact.mockReturnValue(chapterImpact.promise);
      const projectFixture = manuscriptProjectFixture(volume, chapter, "初稿内容");
      api.novelVolumeList.mockImplementation(projectFixture.volumeList);
      api.novelChapterList.mockImplementation(projectFixture.chapterList);
      api.novelChapterGet.mockImplementation(projectFixture.chapterGet);

      function ProjectHarness() {
        const [projectId, setProjectId] = useState("p1");
        const flushRef = useRef<(() => Promise<boolean>) | null>(null);
        return (
          <>
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  const flush = flushRef.current;
                  if (flush && !(await flush())) return;
                  setProjectId("p2");
                })();
              }}
            >
              切换项目
            </button>
            <span data-testid="project">{projectId}</span>
            <NovelManuscriptPanel
              projectId={projectId}
              archived={false}
              onNotice={vi.fn()}
              registerFlush={(flush) => {
                flushRef.current = flush;
              }}
            />
          </>
        );
      }

      render(<ProjectHarness />);
      await screen.findByLabelText("第一章正文");
      await clickChapterMenuAction("第一章", "删除章节");
      await screen.findByRole("dialog", { name: "确认删除章节" });

      // 正文干净：flush 直接通过后切换项目。
      fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
      await waitFor(() => expect(screen.getByTestId("project").textContent).toBe("p2"));
      await screen.findByLabelText("P2 第一章正文");

      // 旧项目影响响应晚到：代次作废，不得回写到 p2 界面。
      await act(async () => {
        chapterImpact.resolve(makeImpact());
        await Promise.resolve();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(/本章正文：4 字/)).toBeNull();
      expect(screen.getByLabelText("P2 第一章正文")).toBeTruthy();
    });

    it("删除非当前章节：不触发当前正文保存，直接删除目标", async () => {
      const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
      api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
      const { flushRef } = renderPanel();
      await getPanel(flushRef);

      await clickChapterMenuAction("第二章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText("永久删除");
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

      await waitFor(() => expect(api.novelChapterDelete).toHaveBeenCalledWith("c2"));
      await waitFor(() => expect(screen.queryByRole("button", { name: "第二章" })).toBeNull());
      expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
      expect(screen.getByLabelText("第一章正文")).toBeTruthy();
    });

    it("删除当前章节：保存草稿后刷新预览，重新确认才清空编辑区", async () => {
      const save = deferred<ReturnType<typeof saveResult>>();
      api.novelChapterSaveContent.mockReturnValue(save.promise);
      const { flushRef } = renderPanel();
      const textarea = await getPanel(flushRef);
      fireEvent.change(textarea, { target: { value: "删除前的最后草稿" } });
      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText("永久删除");
      expect(within(dialog).getByText(/未保存草稿：有/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "保存正文并更新影响" }));
      await waitFor(() =>
        expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "删除前的最后草稿", expect.any(String)),
      );
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
      await act(async () => {
        save.resolve(saveResult("c1", "删除前的最后草稿"));
        await Promise.resolve();
      });
      expect(await within(dialog).findByText(/核对更新后的删除影响/)).toBeTruthy();
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
      expect(api.novelChapterDeleteImpact).toHaveBeenCalledTimes(2);
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
      await waitFor(() => expect(api.novelChapterDelete).toHaveBeenCalledWith("c1"));
      await waitFor(() => expect(screen.queryByLabelText("第一章正文")).toBeNull());
    });

    it("删除当前章节时有在途保存：等待同一请求，不并发第二次写入", async () => {
      const d = deferred<ReturnType<typeof saveResult>>();
      api.novelChapterSaveContent.mockReturnValue(d.promise);
      const { flushRef } = renderPanel();
      const textarea = await getPanel(flushRef);
      fireEvent.change(textarea, { target: { value: "在途正文" } });
      await act(async () => {
        void flushRef.current?.();
        await Promise.resolve();
      });
      expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
      await clickChapterMenuAction("第一章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      await within(dialog).findByText("永久删除");
      fireEvent.click(within(dialog).getByRole("button", { name: "保存正文并更新影响" }));
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
      await act(async () => {
        d.resolve(saveResult("c1", "在途正文"));
        await Promise.resolve();
      });
      await within(dialog).findByText(/核对更新后的删除影响/);
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
      await waitFor(() => expect(api.novelChapterDelete).toHaveBeenCalledWith("c1"));
      expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
    });

    it("删除其他卷：不影响当前卷章节，也不触发当前正文保存", async () => {
      const volume2 = { ...volume, id: "v2", title: "第二卷", sortOrder: 1 };
      const c2 = { ...chapter, id: "c2", volumeId: "v2", title: "第二章", sortOrder: 1 };
      api.novelVolumeList.mockResolvedValue({ volumes: [volume, volume2] });
      api.novelChapterList.mockResolvedValue({ chapters: [chapter, c2] });
      const { flushRef } = renderPanel();
      await getPanel(flushRef);
      await clickVolumeMenuAction("第二卷", "删除卷及章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除卷" });
      await within(dialog).findByText("永久删除");
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

      await waitFor(() => expect(api.novelVolumeDelete).toHaveBeenCalledWith("v2"));
      expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "第一章" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "第二卷" })).toBeNull();
    });

    it("取消删除：不发请求，章节仍在", async () => {
      const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
      api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
      const { flushRef } = renderPanel();
      await getPanel(flushRef);

      await clickChapterMenuAction("第二章", "删除章节");
      const dialog = await screen.findByRole("dialog", { name: "确认删除章节" });
      fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(api.novelChapterDelete).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "第二章" })).toBeTruthy();
    });
  });

describe("NovelManuscriptPanel · 离开与卸载", () => {
  const moduleNotice = vi.fn();
  function ModuleHarness() {
    const [module, setModule] = useState<"manuscript" | "overview">("manuscript");
    const flushRef = useRef<(() => Promise<boolean>) | null>(null);
    return (
      <>
        <button
          type="button"
          onClick={() => {
            void (async () => {
              const flush = flushRef.current;
              if (flush && !(await flush())) return;
              setModule("overview");
            })();
          }}
        >
          切换模块
        </button>
        <span data-testid="module">{module}</span>
        {module === "manuscript" && (
          <NovelManuscriptPanel
            projectId="p1"
            archived={false}
            onNotice={moduleNotice}
            registerFlush={(flush) => {
              flushRef.current = flush;
            }}
          />
        )}
      </>
    );
  }

  it("切换模块保存成功：等待落盘后才允许导航", async () => {
    const d = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValue(d.promise);
    render(<ModuleHarness />);
    const textarea = (await screen.findByLabelText("第一章正文")) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "离开前正文" } });
    fireEvent.click(screen.getByRole("button", { name: "切换模块" }));
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "离开前正文", expect.any(String)));
    expect(screen.getByTestId("module").textContent).toBe("manuscript");
    await act(async () => {
      d.resolve(saveResult("c1", "离开前正文"));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("module").textContent).toBe("overview"));
  });

  it("切换模块保存失败：禁止导航并保留草稿", async () => {
    api.novelChapterSaveContent.mockRejectedValue(new Error("保存失败"));
    render(<ModuleHarness />);
    const textarea = (await screen.findByLabelText("第一章正文")) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "失败后保留" } });
    fireEvent.click(screen.getByRole("button", { name: "切换模块" }));
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "失败后保留", expect.any(String)));
    expect(screen.getByTestId("module").textContent).toBe("manuscript");
    expect(textarea.value).toBe("失败后保留");
  });

  it("切换项目：旧项目保存完成后才换项目，不串正文", async () => {
    const projectNotice = vi.fn();
    function ProjectHarness() {
      const [projectId, setProjectId] = useState("p1");
      const flushRef = useRef<(() => Promise<boolean>) | null>(null);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              void (async () => {
                const flush = flushRef.current;
                if (flush && !(await flush())) return;
                setProjectId("p2");
              })();
            }}
          >
            切换项目
          </button>
          <span data-testid="project">{projectId}</span>
          <NovelManuscriptPanel
            projectId={projectId}
            archived={false}
            onNotice={projectNotice}
            registerFlush={(flush) => {
              flushRef.current = flush;
            }}
          />
        </>
      );
    }

    const projectFixture = manuscriptProjectFixture(volume, chapter, "P1 正文");
    api.novelVolumeList.mockImplementation(projectFixture.volumeList);
    api.novelChapterList.mockImplementation(projectFixture.chapterList);
    api.novelChapterGet.mockImplementation(projectFixture.chapterGet);
    const d = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValue(d.promise);

    render(<ProjectHarness />);
    const textarea = (await screen.findByLabelText("第一章正文")) as HTMLTextAreaElement;
    expect(textarea.value).toBe("P1 正文");
    fireEvent.change(textarea, { target: { value: "P1 未保存" } });
    fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "P1 未保存", expect.any(String)));
    expect(screen.getByTestId("project").textContent).toBe("p1");

    await act(async () => {
      d.resolve(saveResult("c1", "P1 未保存"));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("project").textContent).toBe("p2"));
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledWith("p2c1", "p2"));
    const next = (await screen.findByLabelText("P2 第一章正文")) as HTMLTextAreaElement;
    expect(next.value).toBe("P2 正文");
  });

  it("卸载：无脏稿不写库；有脏稿 flush 且失败不静默", async () => {
    // 无脏稿：不得重复写库。
    const clean = renderPanel();
    await getPanel(clean.flushRef);
    clean.view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();

    // 有脏稿：卸载时仍发一次保存。
    cleanup();
    const dirty = renderPanel();
    const textarea = await getPanel(dirty.flushRef);
    fireEvent.change(textarea, { target: { value: "卸载前草稿" } });
    dirty.view.unmount();
    await waitFor(() =>
      expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "卸载前草稿", expect.any(String)),
    );

    // 失败：通过 onNotice 报告，不当作成功。
    cleanup();
    const failing = renderPanel({ onNotice: vi.fn() });
    const t2 = await getPanel(failing.flushRef);
    api.novelChapterSaveContent.mockRejectedValue(new Error("卸载写库失败"));
    fireEvent.change(t2, { target: { value: "卸载失败草稿" } });
    failing.view.unmount();
    await waitFor(() =>
      expect(failing.onNotice).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("正文保存失败"),
      ),
    );
  });
});

describe("NovelManuscriptPanel · 归档只读", () => {
  it("归档后所有编辑入口禁用，正文仍可读取", async () => {
    renderPanel({ archived: true });
    const textarea = (await screen.findByLabelText("第一章正文")) as HTMLTextAreaElement;
    expect(textarea.readOnly).toBe(true);
    expect(screen.getByText("项目已归档，只读")).toBeTruthy();
    expect((screen.getByPlaceholderText("新建卷标题") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "新建卷" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "第一卷" }) as HTMLButtonElement).disabled).toBe(true);
    await expectArchivedChapterMenuReadOnly();
    expect(
      (screen.getByRole("button", { name: "卷「第一卷」更多操作" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    screen.getAllByRole("button", { name: /新建章节/ }).forEach((button) => {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it("编辑中被归档：草稿不丢、明确显示未保存；恢复后可继续保存", async () => {
    const onNotice = vi.fn();
    const flushRef: { current: (() => Promise<boolean>) | null } = { current: null };
    const view = render(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={onNotice}
        registerFlush={(flush) => {
          flushRef.current = flush;
        }}
      />,
    );
    await screen.findAllByText("第一卷");
    const textarea = (await screen.findByLabelText("第一章正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(flushRef.current).not.toBeNull());
    fireEvent.change(textarea, { target: { value: "归档瞬间的草稿" } });

    view.rerender(
      <NovelManuscriptPanel projectId="p1" archived onNotice={onNotice} registerFlush={() => {}} />,
    );
    await waitFor(() =>
      expect((screen.getByLabelText("第一章正文") as HTMLTextAreaElement).readOnly).toBe(true),
    );
    expect((screen.getByLabelText("第一章正文") as HTMLTextAreaElement).value).toBe("归档瞬间的草稿");
    expect(screen.getByText("项目已归档，正文未保存")).toBeTruthy();

    view.rerender(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={onNotice}
        registerFlush={(flush) => {
          flushRef.current = flush;
        }}
      />,
    );
    await act(async () => {
      await flushRef.current?.();
    });
    await waitFor(() =>
      expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "归档瞬间的草稿", expect.any(String)),
    );
  });
});

describe("NovelManuscriptPanel · 关闭门禁", () => {
  /**
   * 真实组合：面板注册 flush → 关闭协调器持有它 → 模拟 CloseRequested。
   * 只替换窗口对象，不 mock 协调器，避免「单测里通过、真机仍卡死」。
   */
  async function renderWithCloseGuard(options?: { timeoutMs?: number }) {
    const onNotice = vi.fn();
    const onError = vi.fn();
    const flushRef: { current: (() => Promise<boolean>) | null } = { current: null };
    render(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={onNotice}
        registerFlush={(flush) => {
          flushRef.current = flush;
        }}
      />,
    );
    const textarea = (await screen.findByLabelText("第一章正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(flushRef.current).not.toBeNull());

    let handler: ((event: { preventDefault: () => void }) => void | Promise<void>) | null = null;
    const close = vi.fn(async () => {});
    const guard = await installWorkbenchCloseGuard({
      window: {
        onCloseRequested: async (next) => {
          handler = next;
          return () => {
            handler = null;
          };
        },
        close,
        label: () => "workspace",
      },
      getFlush: () => flushRef.current,
      onError,
      timeoutMs: options?.timeoutMs,
      // 单测不等真实窗口销毁：兜底时间拉长，结束时由 stop 清掉。
      destroyTimeoutMs: 60_000,
    });
    closeGuards.push(guard);

    return {
      textarea,
      onNotice,
      onError,
      guard,
      close,
      /** 直接驱动面板的落盘协议（模拟自动保存已经占住在途位）。 */
      flush: () => flushRef.current?.() ?? Promise.resolve(true),
      fireClose: () => {
        const event = { preventDefault: vi.fn() };
        void handler?.(event);
        return event;
      },
    };
  }

  it("正文无修改：直接通过关闭门禁，不产生写库请求", async () => {
    const h = await renderWithCloseGuard();

    const event = h.fireClose();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(h.close).toHaveBeenCalledTimes(1));
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("有脏稿：先保存最新正文，成功后才真正关闭", async () => {
    const d = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValue(d.promise);
    const h = await renderWithCloseGuard();
    fireEvent.change(h.textarea, { target: { value: "关闭前草稿" } });

    h.fireClose();
    await waitFor(() =>
      expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "关闭前草稿", expect.any(String)),
    );
    expect(h.close).not.toHaveBeenCalled();

    await act(async () => {
      d.resolve(saveResult("c1", "关闭前草稿"));
      await Promise.resolve();
    });
    await waitFor(() => expect(h.close).toHaveBeenCalledTimes(1));
  });

  it("已有保存在途：关闭复用同一请求，不并发第二次写入", async () => {
    const d = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValue(d.promise);
    const h = await renderWithCloseGuard();
    fireEvent.change(h.textarea, { target: { value: "在途草稿" } });

    // 先让一轮保存占住在途位，再发起关闭。
    await act(async () => {
      void h.flush();
      await Promise.resolve();
    });
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);

    h.fireClose();
    await act(async () => {
      await Promise.resolve();
    });
    // 关闭必须等待同一笔请求，不得再发第二次写入。
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);

    // 关闭期间只允许这一笔；它完成后才允许关闭。
    expect(h.close).not.toHaveBeenCalled();
    await act(async () => {
      d.resolve(saveResult("c1", "在途草稿"));
      await Promise.resolve();
    });
    await waitFor(() => expect(h.close).toHaveBeenCalledTimes(1));
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
  });

  it("保存失败：保持窗口并报告，不假装关闭", async () => {
    api.novelChapterSaveContent.mockRejectedValue(new Error("磁盘只读"));
    const h = await renderWithCloseGuard();
    fireEvent.change(h.textarea, { target: { value: "保存失败草稿" } });

    h.fireClose();
    await waitFor(() => expect(h.onError).toHaveBeenCalled());
    expect(String(h.onError.mock.calls[0][0])).toContain("正文尚未保存");
    expect(h.close).not.toHaveBeenCalled();
    expect(h.textarea.value).toBe("保存失败草稿");
    expect(h.guard.getState()).toMatchObject({ state: "failed", reason: "flush-false" });
  });

  it("IPC 长时间 Pending：关闭流程有明确反馈，不无限静默", async () => {
    const d = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValue(d.promise);
    const h = await renderWithCloseGuard({ timeoutMs: 25 });
    fireEvent.change(h.textarea, { target: { value: "超时草稿" } });

    h.fireClose();
    await waitFor(() => expect(h.onError).toHaveBeenCalled(), { timeout: 1000 });
    expect(String(h.onError.mock.calls[0][0])).toContain("仍在进行");
    expect(h.close).not.toHaveBeenCalled();
    expect(h.guard.getState()).toMatchObject({
      state: "failed",
      reason: "flush-timeout",
      flushPending: true,
    });
  });

  it("超时后保存完成：再次关闭可以成功", async () => {
    const d = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValue(d.promise);
    const h = await renderWithCloseGuard({ timeoutMs: 25 });
    fireEvent.change(h.textarea, { target: { value: "超时后完成" } });

    h.fireClose();
    await waitFor(() => expect(h.onError).toHaveBeenCalled(), { timeout: 1000 });

    await act(async () => {
      d.resolve(saveResult("c1", "超时后完成"));
      await Promise.resolve();
    });
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1));

    h.fireClose();
    await waitFor(() => expect(h.close).toHaveBeenCalledTimes(1));
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
  });

  it("保存期间新增输入：关闭前必须落盘最新版本", async () => {
    const calls: Array<{ content: string; deferred: Deferred<ReturnType<typeof saveResult>> }> = [];
    api.novelChapterSaveContent.mockImplementation((_id: string, content: string) => {
      const d = deferred<ReturnType<typeof saveResult>>();
      calls.push({ content, deferred: d });
      return d.promise;
    });
    const h = await renderWithCloseGuard();
    fireEvent.change(h.textarea, { target: { value: "版本A" } });

    h.fireClose();
    await waitFor(() => expect(calls.map((c) => c.content)).toEqual(["版本A"]));

    // 保存 A 期间继续输入 B：关闭事务必须等 B 也落盘后才放行。
    fireEvent.change(h.textarea, { target: { value: "版本B" } });
    await act(async () => {
      calls[0].deferred.resolve(saveResult("c1", "版本A"));
      await Promise.resolve();
    });
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].content).toBe("版本B");
    expect(h.close).not.toHaveBeenCalled();

    await act(async () => {
      calls[1].deferred.resolve(saveResult("c1", "版本B"));
      await Promise.resolve();
    });
    await waitFor(() => expect(h.close).toHaveBeenCalledTimes(1));
  });
});

describe("NovelManuscriptPanel · 概览最近章节精准跳转（第四轮）", () => {
  const ch2 = { ...chapter, id: "c2", title: "第二章", sortOrder: 1, wordCount: 6 };
  const ch3 = { ...chapter, id: "c3", title: "第三章", sortOrder: 2, wordCount: 0 };

  beforeEach(() => {
    // 三个章节按顺序排列；每章正文内容不同，便于确认真的打开了目标章节。
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, ch2, ch3] });
    api.novelChapterGet.mockImplementation(async (id: string) => ({
      chapter: { ...([chapter, ch2, ch3].find((row) => row.id === id) ?? chapter), content: `正文-${id}` },
    }));
  });

  it("最近编辑章节存在：直接打开该章，并通知父级已消费", async () => {
    const applied = vi.fn();
    renderPanel({ initialChapterId: "c2", onInitialChapterApplied: applied });

    expect(await screen.findByLabelText("第二章正文")).toBeTruthy();
    expect(api.novelChapterGet).toHaveBeenCalledWith("c2", "p1");
    expect((screen.getByLabelText("第二章正文") as HTMLTextAreaElement).value).toBe("正文-c2");
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
  });

  it("最近编辑章节已删除：回退到第一章，仍然算消费完成", async () => {
    const applied = vi.fn();
    renderPanel({ initialChapterId: "deleted-chapter", onInitialChapterApplied: applied });

    expect(await screen.findByLabelText("第一章正文")).toBeTruthy();
    expect(api.novelChapterGet).toHaveBeenCalledWith("c1", "p1");
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("deleted-chapter");
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
  });

  it("目标章节不属于当前项目：拒绝跨项目跳转，回退第一章", async () => {
    api.novelChapterList.mockResolvedValue({
      chapters: [chapter],
    });
    renderPanel({ initialChapterId: "c2", onInitialChapterApplied: vi.fn() });

    expect(await screen.findByLabelText("第一章正文")).toBeTruthy();
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("c2");
  });

  it("未指定章节时保持原有默认选择（第一章）", async () => {
    renderPanel();
    expect(await screen.findByLabelText("第一章正文")).toBeTruthy();
    expect(api.novelChapterGet).toHaveBeenCalledWith("c1", "p1");
  });

  it("未分卷章节也能精准打开（volumeId 为空）", async () => {
    const loose = { ...chapter, id: "c-loose", title: "楔子", volumeId: null, sortOrder: 0 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, loose] });
    api.novelChapterGet.mockImplementation(async (id: string) => ({
      chapter: { ...(id === "c-loose" ? loose : chapter), content: `正文-${id}` },
    }));
    renderPanel({ initialChapterId: "c-loose", onInitialChapterApplied: vi.fn() });

    expect(await screen.findByLabelText("楔子正文")).toBeTruthy();
    expect(api.novelChapterGet).toHaveBeenCalledWith("c-loose", "p1");
  });

  it("正文有未保存内容时，精准跳转仍遵守原有保存守卫", async () => {
    const saveRequest = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValueOnce(saveRequest.promise);
    renderPanel({ initialChapterId: "c2" });
    const textarea = (await screen.findByLabelText("第二章正文")) as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "还没保存的正文" } });
    // 自动保存被挂起时切换章节：仍走原有的「先保存再切」路径。
    fireEvent.click(screen.getByRole("button", { name: "第三章" }));
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalled());
    saveRequest.resolve(saveResult("c2", "还没保存的正文"));
    expect(await screen.findByLabelText("第三章正文")).toBeTruthy();
  });
});

describe("NovelManuscriptPanel · 空态引导（2026-11-20）", () => {
  it("没有卷与章节时只保留一个首次创建入口，并可直接在未分卷下写第一章", async () => {
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelChapterSave.mockResolvedValue({
      chapter: { ...chapter, id: "cnew", volumeId: null },
    });

    renderPanel();

    await screen.findByText("从第一句话开始");
    expect(screen.getByText(/这本书还没有卷与章节/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建第一卷/ })).toBeTruthy();
    // 左侧不再重复「新建卷」入口；空态主操作是唯一第一步。
    expect(screen.queryByRole("button", { name: "新建卷" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "直接写第一章" }));

    await waitFor(() =>
      expect(api.novelChapterSave).toHaveBeenCalledWith({
        projectId: "p1",
        volumeId: null,
        title: "新章节",
        sortOrder: null,
      }),
    );
  });
});

it("正文的手机审校入口关闭当前弹窗并导航到精确审校意见，不直接写复核状态", async () => {
  vi.mocked(novelMobileCompanionGet).mockResolvedValueOnce({
    projectId: "p1", projectName: "合成测试书", pushedAt: null, generatedAt: null, syncedDevices: 0,
    counts: { characters: 0, locations: 0, worldview: 0, timeline: 0, reviewIssues: 1 },
    changes: [], settings: { characters: [], locations: [], worldview: [], timeline: [], chapterCast: {} },
    reviewIssues: [{
      id: "issue-current", projectId: "p1", chapterId: "c1", chapterTitle: chapter.title,
      issueType: "continuity", type: "continuity", severity: "medium", title: "合成审校意见",
      description: "检查合成证据", evidence: "合成原文", suggestedAction: "人工核查",
      status: "accepted", paragraphIndex: null, updatedAt: 1, source: "human",
    }],
  });
  const onOpenReviewIssue = vi.fn();
  render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} onOpenReviewIssue={onOpenReviewIssue} />);
  await screen.findByLabelText("第一章正文");
  fireEvent.click(screen.getByRole("button", { name: "手机设定与审校" }));
  const dialog = await screen.findByRole("dialog", { name: "手机设定与审校" });
  fireEvent.click(within(dialog).getByRole("tab", { name: /手机审校/ }));
  fireEvent.click(await within(dialog).findByRole("button", { name: /合成审校意见/ }));
  expect(within(dialog).queryByRole("button", { name: /复核通过并关闭/ })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "前往审校问题" }));
  expect(onOpenReviewIssue).toHaveBeenCalledExactlyOnceWith("issue-current");
  expect(screen.queryByRole("dialog", { name: "手机设定与审校" })).toBeNull();
  expect(novelMobileReviewResolve).not.toHaveBeenCalled();
  expect(novelMobileCompanionPush).not.toHaveBeenCalled();
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});
