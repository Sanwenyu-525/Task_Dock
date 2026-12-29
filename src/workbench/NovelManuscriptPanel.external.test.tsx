// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetWindowHostForTests, setWindowHostRole } from "../lib/windowHost";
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
  copyText: vi.fn(),
}));
vi.mock("../lib/clipboard", () => ({ copyText: api.copyText }));

const novelContextApi = vi.hoisted(() => ({
  novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelEntityRefList: vi.fn(),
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
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import type { AgentOperation } from "../lib/bridge";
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

beforeEach(() => {
  window.localStorage.removeItem("taskdock.novel.manuscript.resume:p1");
  setWindowHostRole("workbench");
  vi.clearAllMocks();
  api.copyText.mockResolvedValue(true);
  api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, content: "初稿内容" } });
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) => saveResult(id, content));
  novelContextApi.novelCharacterList.mockResolvedValue({ characters: [] });
  novelContextApi.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  novelContextApi.novelEntityRefList.mockResolvedValue({ refs: [] });
});
afterEach(() => { cleanup(); __resetWindowHostForTests(); });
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

describe("正文外部提交刷新", () => {
  it("a selection retained by an old directory cannot open a retired raw chapter", async () => {
    const retired = { ...chapter, id: "retired", title: "已合入章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, retired] });
    const { flushRef } = renderPanel({ initialChapterId: chapter.id });
    await getPanel(flushRef);
    api.novelChapterGet.mockImplementation(async (id: string, project?: string) => {
      if (id !== retired.id) throw new Error("unexpected chapter");
      if (project === chapter.projectId) throw new Error("当前作品目录中没有该章节，请刷新目录。");
      return { chapter: { ...retired, content: "retained history only" } };
    });
    fireEvent.click(screen.getByText(retired.title, { exact: true }));
    await screen.findByRole("button", { name: "重新读取正文" });
    expect(api.novelChapterGet.mock.calls.filter(([id]) => id === retired.id))
      .toEqual([[retired.id, chapter.projectId]]);
    expect(screen.queryByDisplayValue("retained history only")).toBeNull();
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it.each(["retry", "leave"] as const)("切 B 读失败：不把空屏当脏稿或显示重试保存，能够 %s", async (action) => {
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
    const {flushRef} = renderPanel({ initialChapterId: "c1" });
    await getPanel(flushRef);
    api.novelChapterGet.mockRejectedValueOnce(new Error("合成读取失败"));
    fireEvent.click(screen.getByText("第二章", { exact: true }));
    const retry = await screen.findByRole("button", { name: "重新读取正文" });
    expect(screen.getByText("正文读取失败", { exact: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试保存" })).toBeNull();
    expect(screen.queryByPlaceholderText("在这里写正文…")).toBeNull();
    await act(async () => { expect(await flushRef.current!()).toBe(true); });
    if (action === "retry") {
      api.novelChapterGet.mockResolvedValueOnce({ chapter: { ...second, content: "B 重试成功" } });
      fireEvent.click(retry);
      const editor = await screen.findByLabelText("第二章正文") as HTMLTextAreaElement;
      expect(editor.value).toBe("B 重试成功");
    } else {
      fireEvent.click(screen.getByText("第一章", { exact: true }));
      const editor = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
      expect(editor.value).toBe("初稿内容");
    }
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("A → B → A 在 A 保存未完成时撤销 B 的迟到切换，不清空 A 的编辑器", async () => {
    const other = { ...chapter, projectId: "p2", id: "b1", title: "B 的章节" };
    api.novelChapterList.mockImplementation(async project => ({ chapters: project === "p2" ? [other] : [chapter] }));
    api.novelChapterGet.mockImplementation(async id => ({ chapter: id === "b1" ? { ...other, content: "B 的正文" } : { ...chapter, content: "A 的初稿" } }));
    const saving = deferred<ReturnType<typeof saveResult>>();
    api.novelChapterSaveContent.mockReturnValueOnce(saving.promise);
    const onNotice = vi.fn();
    const panel = (projectId: string) => <NovelManuscriptPanel projectId={projectId} archived={false} onNotice={onNotice} />;
    const view = render(panel("p1"));
    const input = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "A 的新稿" } });
    view.rerender(panel("p2"));
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "A 的新稿", "sha-initial"));
    view.rerender(panel("p1"));
    await act(async () => { saving.resolve(saveResult("c1", "A 的新稿")); });
    expect((screen.getByLabelText("第一章正文") as HTMLTextAreaElement).value).toBe("A 的新稿");
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("b1");
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
  });

  it("外部卷章提交刷新树和干净正文，不额外保存", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const { flushRef } = renderPanel();
    await getPanel(flushRef);
    api.novelVolumeList.mockResolvedValue({ volumes: [{ ...volume, title: "CLI 卷名" }] });
    api.novelChapterList.mockResolvedValue({ chapters: [{ ...chapter, title: "CLI 章名" }] });
    api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, title: "CLI 章名", content: "CLI 最新正文", contentSha256: "sha-cli" } });
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "manuscript-clean", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await screen.findAllByText("CLI 卷名");
    await waitFor(() => expect((screen.getByLabelText("CLI 章名正文") as HTMLTextAreaElement).value).toBe("CLI 最新正文"));
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("首次正文读取在途时发生 CLI 提交，目录先刷新，首读结束后自动补读正文", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const original = deferred<{ chapter: typeof chapter & { content: string } }>();
    api.novelChapterGet.mockReturnValueOnce(original.promise)
      .mockResolvedValue({ chapter: { ...chapter, content: "CLI 新增正文", contentSha256: "sha-cli" } });
    renderPanel();
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(1));
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "cli-during-initial-body", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await waitFor(() => expect(api.novelChapterList).toHaveBeenCalledTimes(2));
    expect(api.novelChapterGet).toHaveBeenCalledTimes(1);
    await act(async () => { original.resolve({ chapter: { ...chapter, content: "首读旧正文" } }); });
    await waitFor(() => expect((screen.getByLabelText("第一章正文") as HTMLTextAreaElement).value).toBe("CLI 新增正文"));
    expect(api.novelChapterGet).toHaveBeenCalledTimes(2);
    expect(api.novelChapterList).toHaveBeenCalledTimes(2);
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("首读期间待刷新 A，切换 B 后不把 A 的待办或迟到响应带到 B", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1, contentSha256: "sha-second" };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
    const original = deferred<{ chapter: typeof chapter & { content: string } }>();
    api.novelChapterGet.mockImplementation(async id => id === chapter.id ? original.promise :
      { chapter: { ...second, content: "第二章正式稿" } });
    const { flushRef } = renderPanel({ initialChapterId: chapter.id });
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(1));
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "cli-before-chapter-switch", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await waitFor(() => expect(api.novelChapterList).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText("第二章", { exact: true }));
    const next = await screen.findByLabelText("第二章正文") as HTMLTextAreaElement;
    expect(next.value).toBe("第二章正式稿");
    await act(async () => { original.resolve({ chapter: { ...chapter, content: "A 的迟到正文" } }); });
    expect(screen.getByLabelText("第二章正文")).toBe(next);
    expect(next.value).toBe("第二章正式稿");
    expect(api.novelChapterGet.mock.calls).toEqual([["c1", "p1"], ["c2", "p1"]]);
    await act(async () => { expect(await flushRef.current!()).toBe(true); });
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("外部回读早于本地 CAS 提交，晚到旧正文不能覆盖已确认的新稿或哈希", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);
    const stale = deferred<{ chapter: typeof chapter & { content: string } }>();
    api.novelChapterGet.mockReturnValueOnce(stale.promise);
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "cli-get-before-own-save", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(2));
    fireEvent.change(textarea, { target: { value: "作者已保存的新稿" } });
    await act(async () => { expect(await flushRef.current!()).toBe(true); });
    expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "作者已保存的新稿", "sha-initial");
    await act(async () => { stale.resolve({ chapter: { ...chapter, content: "初稿内容" } }); });
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
    expect(textarea.value).toBe("作者已保存的新稿");
    fireEvent.change(textarea, { target: { value: "再继续输入" } });
    await act(async () => { expect(await flushRef.current!()).toBe(true); });
    expect(api.novelChapterSaveContent.mock.calls).toEqual([
      ["c1", "作者已保存的新稿", "sha-initial"],
      ["c1", "再继续输入", "sha-作者已保存的新稿"],
    ]);
  });

  it("外部回读因临时输入跳过后，撤回编辑恢复干净时仍补读 CLI 最新稿", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);
    const original = deferred<{ chapter: typeof chapter & { content: string } }>();
    const latest = { chapter: { ...chapter, content: "CLI 已提交的新正文", contentSha256: "sha-cli" } };
    api.novelChapterGet.mockReturnValueOnce(original.promise).mockResolvedValue(latest);
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "cli-get-interrupted-by-edit", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(2));
    fireEvent.change(textarea, { target: { value: "临时输入" } });
    await act(async () => { original.resolve(latest); });
    expect(textarea.value).toBe("临时输入");
    fireEvent.change(textarea, { target: { value: "初稿内容" } });
    await waitFor(() => expect(textarea.value).toBe("CLI 已提交的新正文"));
    expect(api.novelChapterGet).toHaveBeenCalledTimes(3);
    expect(api.novelChapterList).toHaveBeenCalledTimes(2);
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("后台正文刷新失败，保持目录和已加载正文；显式重试只读取本章且不能重复触发", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const { flushRef } = renderPanel();
    const editor = await getPanel(flushRef);
    api.novelChapterGet.mockRejectedValueOnce(new Error("合成后台正文读取错误"));
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "cli-refresh-body-failed", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await screen.findByText("正文更新失败，当前正文仍保留。");
    expect(screen.queryByTestId("manuscript-tree-error")).toBeNull();
    expect(screen.getAllByText("第一卷").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("第一章正文")).toBe(editor);
    expect(editor.value).toBe("初稿内容");
    expect(api.novelChapterGet).toHaveBeenCalledTimes(2);
    expect(api.novelChapterList).toHaveBeenCalledTimes(2);
    const retry = deferred<{ chapter: typeof chapter & { content: string } }>();
    api.novelChapterGet.mockReturnValueOnce(retry.promise);
    const button = screen.getByRole("button", { name: "重试正文更新" }) as HTMLButtonElement;
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    expect(screen.getByText("正在更新正文…")).toBeTruthy();
    fireEvent.click(button);
    expect(api.novelChapterGet).toHaveBeenCalledTimes(3);
    await act(async () => { retry.resolve({ chapter: { ...chapter, content: "CLI 最新稿", contentSha256: "sha-cli" } }); });
    expect(editor.value).toBe("CLI 最新稿");
    expect(screen.queryByRole("button", { name: "重试正文更新" })).toBeNull();
    expect(api.novelChapterList).toHaveBeenCalledTimes(2);
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("外部回读在途时开始输入，晚到正文不能覆盖本地草稿", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);
    const remote = deferred<{ chapter: typeof chapter & { content: string } }>();
    api.novelChapterGet.mockReturnValue(remote.promise);
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "manuscript-race", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(2));
    fireEvent.change(textarea, { target: { value: "尚未保存的正文" } });
    await act(async () => { remote.resolve({ chapter: { ...chapter, content: "远端正文" } }); });
    expect(textarea.value).toBe("尚未保存的正文");
  });

  it("当前章没有未保存修改时，真实目录退役仍正常切到活动章", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1, contentSha256: "sha-second" };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second], volumes: [volume] });
    const { flushRef } = renderPanel({ initialChapterId: "c1" });
    await getPanel(flushRef);
    api.novelChapterList.mockResolvedValue({ chapters: [second], volumes: [volume] });
    api.novelChapterGet.mockImplementation(async id => ({ chapter: id === "c2" ? { ...second, content: "第二章正式稿" } : { ...chapter, content: "初稿内容" } }));
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "clean-directory-retirement", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    const next = await screen.findByLabelText("第二章正文") as HTMLTextAreaElement;
    expect(next.value).toBe("第二章正式稿");
    expect(next.readOnly).toBe(false);
    expect(screen.queryByText("原章节已不在当前目录，编辑稿已保留。请另存后离开。")).toBeNull();
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("外部目录退役源章时保留晚输入稿，拒绝自动写入或切章，复制另存后才可离开", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1, contentSha256: "sha-second" };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second], volumes: [volume] });
    const { flushRef, onNotice } = renderPanel({ initialChapterId: "c1" });
    const textarea = await getPanel(flushRef);
    const directory = deferred<{ chapters: typeof chapter[]; volumes: typeof volume[] }>();
    const remoteBody = deferred<{ chapter: typeof chapter & { content: string } }>();
    api.novelChapterList.mockReturnValueOnce(directory.promise);
    api.novelChapterGet.mockReturnValueOnce(remoteBody.promise);
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "directory-retirement-race", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await waitFor(() => expect(api.novelChapterList).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(2));
    const ownDraft = "尚未保存\n原稿里保留的最后一句";
    fireEvent.change(textarea, { target: { value: ownDraft } });
    await act(async () => { directory.resolve({ chapters: [second], volumes: [volume] }); });
    await screen.findByText("原章节已不在当前目录，编辑稿已保留。请另存后离开。");
    await act(async () => { remoteBody.resolve({ chapter: { ...chapter, content: "陈旧回读正文" } }); });
    expect((screen.getByLabelText("第一章正文") as HTMLTextAreaElement).value).toBe(ownDraft);
    expect((screen.getByLabelText("第一章正文") as HTMLTextAreaElement).readOnly).toBe(true);
    expect(screen.queryByLabelText("第二章正文")).toBeNull();
    await act(async () => { expect(await flushRef.current!()).toBe(false); });
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
    const leave = screen.getByRole("button", { name: "已另存，离开本章" }) as HTMLButtonElement;
    expect(leave.disabled).toBe(true);
    api.copyText.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "复制当前正文" }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("error", "复制失败，当前正文仍保留。"));
    expect(leave.disabled).toBe(true);
    expect(textarea.value).toBe(ownDraft);
    fireEvent.click(screen.getByRole("button", { name: "复制当前正文" }));
    await waitFor(() => expect(leave.disabled).toBe(false));
    expect(api.copyText).toHaveBeenLastCalledWith(ownDraft);
    expect(textarea.value).toBe(ownDraft);
    api.novelChapterGet.mockResolvedValue({ chapter: { ...second, content: "第二章正式稿" } });
    fireEvent.click(leave);
    const next = await screen.findByLabelText("第二章正文") as HTMLTextAreaElement;
    expect(next.value).toBe("第二章正式稿");
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });
});

it("切章等待当前稿保存时目标章已移除，不能再打开旧目标", async () => {
  useAgentOperationsStore.setState({ recent: [] });
  const target = { ...chapter, id: "c2", sortOrder: 1, title: "即将合并的目标章" };
  api.novelChapterList.mockResolvedValue({ chapters: [chapter, target] });
  const { flushRef, onNotice } = renderPanel();
  const editor = await getPanel(flushRef);
  const writing = deferred<ReturnType<typeof saveResult>>();
  api.novelChapterSaveContent.mockReturnValueOnce(writing.promise);
  fireEvent.change(editor, { target: { value: "作者刚修改的正文" } });
  fireEvent.click(screen.getByText(target.title, { exact: true }));
  await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1));
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  act(() => useAgentOperationsStore.setState({ recent: [{ id: "merged-while-saving", projectId: "p1",
    resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
  await waitFor(() => expect(screen.queryByText(target.title, { exact: true })).toBeNull());
  const committed = saveResult(chapter.id, "作者刚修改的正文");
  // A successfully committed CAS is also visible through the backend's next GET.
  api.novelChapterGet.mockResolvedValue(committed);
  await act(async () => { writing.resolve(committed); });
  await waitFor(() => expect(onNotice).toHaveBeenCalledWith("info", "目标章节已不在当前目录，仍停留在原章。"));
  expect(screen.getByLabelText("第一章正文")).toBe(editor);
  expect(editor.value).toBe("作者刚修改的正文");
  expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain(target.id);
  expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
});

it("保存完成早于CLI目录通知的防抖，切章仍先核对完整活动目录", async () => {
  useAgentOperationsStore.setState({ recent: [] });
  const target = { ...chapter, id: "c2", sortOrder: 1, title: "已退役的目标章" };
  api.novelChapterList.mockResolvedValue({ chapters: [chapter, target] });
  const { flushRef, onNotice } = renderPanel();
  const editor = await getPanel(flushRef);
  const writing = deferred<ReturnType<typeof saveResult>>();
  api.novelChapterSaveContent.mockReturnValueOnce(writing.promise);
  fireEvent.change(editor, { target: { value: "作者已保存稿" } });
  fireEvent.click(screen.getByText(target.title, { exact: true }));
  await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1));
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  const committed = saveResult(chapter.id, "作者已保存稿");
  api.novelChapterGet.mockResolvedValue(committed);
  await act(async () => {
    useAgentOperationsStore.setState({ recent: [{ id: "merge-before-notify", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] });
    writing.resolve(committed);
  });
  await waitFor(() => expect(onNotice).toHaveBeenCalledWith("info", "目标章节已不在当前目录，仍停留在原章。"));
  expect(screen.getByLabelText("第一章正文")).toBe(editor);
  expect(editor.value).toBe("作者已保存稿");
  expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain(target.id);
  expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
});

it.each(["failed", "truncated"] as const)("等待落盘后的 %s 目录不能判定目标不存在，也不能进入未经核对的章", async failure => {
  useAgentOperationsStore.setState({ recent: [] });
  const target = { ...chapter, id: "c2", sortOrder: 1, title: "待核对目标章" };
  api.novelChapterList.mockResolvedValue({ chapters: [chapter, target] });
  const { flushRef, onNotice } = renderPanel();
  const editor = await getPanel(flushRef);
  if (failure === "failed") api.novelChapterList.mockRejectedValueOnce(new Error("合成目录错误"));
  else api.novelChapterList.mockResolvedValueOnce({ chapters: [], truncated: true });
  fireEvent.change(editor, { target: { value: "当前作者稿" } });
  fireEvent.click(screen.getByText(target.title, { exact: true }));
  await waitFor(() => expect(onNotice).toHaveBeenCalledWith("error", "无法核对目标章节，已保留当前正文，请重新读取目录后再试。"));
  expect(onNotice).not.toHaveBeenCalledWith("info", "目标章节已不在当前目录，仍停留在原章。");
  expect(screen.getByLabelText("第一章正文")).toBe(editor);
  expect(editor.value).toBe("当前作者稿");
  expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain(target.id);
  expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
  expect(api.novelChapterList).toHaveBeenCalledTimes(2);
});

it("保存后的目录核对在途时继续输入，不能用目标章替换这份新草稿", async () => {
  useAgentOperationsStore.setState({ recent: [] });
  const target = { ...chapter, id: "c2", sortOrder: 1, title: "下一章" };
  api.novelChapterList.mockResolvedValue({ chapters: [chapter, target] });
  const { flushRef, onNotice } = renderPanel();
  const editor = await getPanel(flushRef);
  const directory = deferred<{ chapters: typeof chapter[] }>();
  api.novelChapterList.mockReturnValueOnce(directory.promise);
  fireEvent.change(editor, { target: { value: "首份作者稿" } });
  fireEvent.click(screen.getByText(target.title, { exact: true }));
  await waitFor(() => expect(api.novelChapterList).toHaveBeenCalledTimes(2));
  expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
  fireEvent.change(editor, { target: { value: "核对期间的新草稿" } });
  await act(async () => { directory.resolve({ chapters: [chapter, target] }); });
  expect(onNotice).toHaveBeenCalledWith("info", "核对目录时正文仍有编辑，已保留当前草稿，请再次切章。");
  expect(screen.getByLabelText("第一章正文")).toBe(editor);
  expect(editor.value).toBe("核对期间的新草稿");
  expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain(target.id);
  await act(async () => { expect(await flushRef.current!()).toBe(true); });
  expect(api.novelChapterSaveContent).toHaveBeenLastCalledWith("c1", "核对期间的新草稿", "sha-首份作者稿");
});

it("正常干净正文切到已核对目录中的章节不额外读取目录或保存", async () => {
  useAgentOperationsStore.setState({ recent: [] });
  const target = { ...chapter, id: "c2", sortOrder: 1, title: "下一章" };
  api.novelChapterList.mockResolvedValue({ chapters: [chapter, target] });
  api.novelChapterGet.mockImplementation(async id => ({ chapter: id === target.id
    ? { ...target, content: "下一章正式正文" }
    : { ...chapter, content: "初稿内容" } }));
  const { flushRef } = renderPanel({ initialChapterId: chapter.id });
  await getPanel(flushRef);
  fireEvent.click(screen.getByText(target.title, { exact: true }));
  const next = await screen.findByLabelText("下一章正文") as HTMLTextAreaElement;
  expect(next.value).toBe("下一章正式正文");
  expect(api.novelChapterList).toHaveBeenCalledTimes(1);
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});
