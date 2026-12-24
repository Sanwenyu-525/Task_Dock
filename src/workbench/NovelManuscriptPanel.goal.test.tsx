/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentOperation, NovelChapter } from "../lib/bridge";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { __resetWindowHostForTests, setWindowHostRole } from "../lib/windowHost";

const api = vi.hoisted(() => ({
  novelVolumeList: vi.fn(), novelVolumeSave: vi.fn(), novelChapterList: vi.fn(),
  novelChapterGet: vi.fn(), novelChapterSave: vi.fn(), novelChapterSaveContent: vi.fn(),
  saveGoal: vi.fn(),
}));
vi.mock("../lib/bridge", () => {
  Object.assign(api, {
    novelDraftInboxList: vi.fn(async () => ({ items: [] })),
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
vi.mock("./creative/novel/chapterGoalIpc", () => ({ novelChapterGoalSave: api.saveGoal }));
vi.mock("./creative/novel/ChapterContextPanel", () => ({ ChapterContextPanel: () => null }));
vi.mock("./creative/novel/ChapterResearchPanel", () => ({ ChapterResearchHistory: () => null, ChapterResearchPanel: () => null }));

vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";

const volume = { id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0, createdAt: "", updatedAt: "" };
const first: NovelChapter = {
  id: "c1", projectId: "p1", volumeId: "v1", title: "第一章", content: "初稿内容", wordCount: 4,
  targetWords: null, goalRevision: 0, sortOrder: 0, createdAt: "", updatedAt: "", contentSha256: "sha-first",
};
const second: NovelChapter = { ...first, id: "c2", title: "第二章", content: "另一章", wordCount: 3, sortOrder: 1 };
let chapters: NovelChapter[];
const onNotice = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function panel(archived = false) {
  return <NovelManuscriptPanel projectId="p1" archived={archived} onNotice={onNotice} initialChapterId="c1" />;
}
async function openGoal() {
  const button = await screen.findByRole("button", { name: /设置本章目标|修改本章目标/ }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  return screen.findByRole("dialog", { name: "本章字数目标" });
}
function setGoal(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "本章字数目标" }), { target: { value } });
}
function submit() { fireEvent.submit(screen.getByRole("form", { name: "本章字数目标设置" })); }
async function selectSecond() {
  fireEvent.click(screen.getByRole("button", { name: "下一章" }));
  return screen.findByLabelText("第二章正文");
}

beforeEach(() => {
  vi.clearAllMocks();
  setWindowHostRole("workbench");
  useAgentOperationsStore.setState({ recent: [] });
  localStorage.clear();
  chapters = [{ ...first }, { ...second }];
  api.novelVolumeList.mockResolvedValue({ volumes: [volume], truncated: false });
  api.novelChapterList.mockImplementation(async () => ({ chapters, truncated: false }));
  api.novelChapterGet.mockImplementation(async (id: string) => ({ chapter: { ...chapters.find(chapter => chapter.id === id)! } }));
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) => {
    const chapter = chapters.find(item => item.id === id)!;
    Object.assign(chapter, { content, wordCount: [...content].filter(char => !/\s/.test(char)).length, contentSha256: `sha-${content}` });
    return { chapter: { ...chapter } };
  });
  api.saveGoal.mockImplementation(async (_projectId: string, id: string, value: number, expectedRevision: number) => {
    const chapter = chapters.find(item => item.id === id)!;
    if (chapter.goalRevision !== expectedRevision) throw new Error("目标版本冲突");
    Object.assign(chapter, { targetWords: value || null, goalRevision: expectedRevision + 1 });
    return { chapter: { ...chapter } };
  });
});
afterEach(() => { cleanup(); __resetWindowHostForTests(); });

it("正文正常入口设置、修改、清除目标；草稿实时计数且正文节点与选区保持", async () => {
  render(panel());
  const textarea = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
  await openGoal();
  setGoal("10"); submit();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.saveGoal).toHaveBeenLastCalledWith("p1", "c1", 10, 0);
  expect(screen.getByText("还差", { exact: false }).textContent).toBe("还差 6 字");
  fireEvent.change(textarea, { target: { value: "一二三四五六七八九十 空\n" } });
  textarea.setSelectionRange(3, 5);
  expect(screen.getByText("已达标")).toBeTruthy();
  await openGoal(); setGoal("20"); submit();
  await waitFor(() => expect(api.saveGoal).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.saveGoal).toHaveBeenLastCalledWith("p1", "c1", 20, 1);
  expect(screen.getByLabelText("第一章正文")).toBe(textarea);
  expect(textarea.value).toBe("一二三四五六七八九十 空\n");
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([3, 5]);
  expect(screen.getByText("还差", { exact: false }).textContent).toBe("还差 9 字");
  await openGoal();
  fireEvent.click(screen.getByRole("button", { name: "清除本章目标" }));
  await screen.findByRole("button", { name: "设置本章目标" });
  expect(api.saveGoal).toHaveBeenLastCalledWith("p1", "c1", 0, 2);
  expect(screen.getByText("本章未设置目标")).toBeTruthy();
});

it("目标只属于当前章，切章返回和重新打开会读取已保存的目标", async () => {
  const view = render(panel());
  await openGoal(); setGoal("100"); submit();
  await screen.findByRole("button", { name: "修改本章目标" });
  await selectSecond();
  expect(screen.getByText("本章未设置目标")).toBeTruthy();
  expect(chapters[1].targetWords).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "上一章" }));
  await screen.findByRole("button", { name: "修改本章目标" });
  expect(screen.getByText("还差", { exact: false }).textContent).toBe("还差 96 字");
  view.unmount(); render(panel());
  await screen.findByRole("button", { name: "修改本章目标" });
  expect(screen.getByText("还差", { exact: false }).textContent).toBe("还差 96 字");
});

it("粘贴的换行符与补充平面字符按已保存正文的 Unicode 口径计数", async () => {
  render(panel());
  await openGoal(); setGoal("3"); submit();
  await screen.findByRole("button", { name: "修改本章目标" });
  const editor = screen.getByLabelText("第一章正文");
  fireEvent.change(editor, { target: { value: "字\u0085🌊" } });
  expect(screen.getByText(/还差/).textContent).toBe("还差 1 字");
  fireEvent.change(editor, { target: { value: "字\uFEFF🌊" } });
  expect(screen.getByText("已达标")).toBeTruthy();
});

it("校验在提交或失焦后显示，非法值不写入，修正后可提交", async () => {
  render(panel()); await openGoal();
  expect(screen.queryByRole("alert")).toBeNull();
  const input = screen.getByRole("textbox", { name: "本章字数目标" });
  for (const value of ["", "0", "-1", "1.5", "50000001", "1e3"]) {
    setGoal(value); submit();
    expect(screen.getByRole("alert").textContent).toContain("1 到 5000 万");
    expect(input.getAttribute("aria-invalid")).toBe("true");
  }
  expect(api.saveGoal).not.toHaveBeenCalled();
  setGoal("50");
  expect(screen.queryByRole("alert")).toBeNull();
  submit(); await screen.findByRole("button", { name: "修改本章目标" });
  expect(api.saveGoal).toHaveBeenCalledWith("p1", "c1", 50, 0);
});

it("目标保存冲突保留输入；重新读取仅刷新目标，不覆盖正文草稿", async () => {
  render(panel());
  const textarea = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: "本地尚未落盘的正文草稿" } });
  await openGoal(); setGoal("50");
  chapters[0] = { ...chapters[0], targetWords: 30, goalRevision: 1, content: "远端正文" };
  submit();
  await screen.findByRole("alert");
  expect((screen.getByRole("textbox", { name: "本章字数目标" }) as HTMLInputElement).value).toBe("50");
  fireEvent.click(screen.getByRole("button", { name: "重新读取目标" }));
  await screen.findByText("最新目标为 30 字，当前输入已保留。");
  expect(textarea.value).toBe("本地尚未落盘的正文草稿");
  expect((screen.getByRole("textbox", { name: "本章字数目标" }) as HTMLInputElement).value).toBe("50");
  submit();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.saveGoal).toHaveBeenLastCalledWith("p1", "c1", 50, 1);
});

it("同一目标保存串行，归档后晚到结果不能回写或重新打开编辑入口", async () => {
  const pending = deferred<{ chapter: NovelChapter }>();
  api.saveGoal.mockReturnValue(pending.promise);
  const view = render(panel());
  await openGoal(); setGoal("50"); submit(); submit();
  expect(api.saveGoal).toHaveBeenCalledTimes(1);
  expect((screen.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(panel(true));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => pending.resolve({ chapter: { ...first, targetWords: 50, goalRevision: 1 } }));
  const button = screen.getByRole("button", { name: "设置本章目标" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText("本章未设置目标")).toBeTruthy();
});

it("目标保存期间切章再回到原章，旧实例的响应不能覆盖新目标", async () => {
  const pending = deferred<{ chapter: NovelChapter }>();
  api.saveGoal.mockReturnValue(pending.promise);
  render(panel()); await openGoal(); setGoal("50"); submit();
  await selectSecond();
  chapters[0] = { ...chapters[0], targetWords: 80, goalRevision: 2 };
  fireEvent.click(screen.getByRole("button", { name: "上一章" }));
  await screen.findByRole("button", { name: "修改本章目标" });
  await act(async () => pending.resolve({ chapter: { ...first, targetWords: 50, goalRevision: 1 } }));
  expect(screen.getByText(/本章目标\s*字/).textContent).toBe("本章目标 80 字");
  expect(screen.getByText("还差", { exact: false }).textContent).toBe("还差 76 字");
  expect(screen.getByRole("progressbar", { name: "本章字数目标进度" }).getAttribute("aria-valuetext"))
    .toBe("已写 4 字，目标 80 字，还差 76 字");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("取消目标编辑不保存，归档已有目标仍可查看进度", async () => {
  chapters[0] = { ...chapters[0], targetWords: 3, goalRevision: 2 };
  const view = render(panel()); await openGoal(); setGoal("90");
  const dialog = screen.getByRole("dialog", { name: "本章字数目标" });
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(api.saveGoal).not.toHaveBeenCalled();
  view.rerender(panel(true));
  expect(screen.getByText("已达标")).toBeTruthy();
  expect((screen.getByRole("button", { name: "修改本章目标" }) as HTMLButtonElement).disabled).toBe(true);
});

function publishGoalOperation(id: string) {
  act(() => useAgentOperationsStore.setState({ recent: [{ id, projectId: "p1",
    resourceKind: "novel.chapter_goal", status: "committed" } as AgentOperation] }));
}

it("CLI目标操作自动刷新目标，保留输入中的目标和正文草稿并拒绝旧表单提交", async () => {
  render(panel());
  const textarea = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: "尚未保存的本地正文" } });
  await openGoal(); setGoal("50");
  chapters[0] = { ...chapters[0], targetWords: 30, goalRevision: 1, content: "CLI回读中的远端正文" };
  publishGoalOperation("goal-cli-editing");
  await screen.findByText("本章目标已在其他窗口修改，输入已保留，请重新读取目标后再保存。");
  expect(screen.getByText(/本章目标\s*字/).textContent).toContain("本章目标 30 字");
  expect((screen.getByRole("textbox", { name: "本章字数目标" }) as HTMLInputElement).value).toBe("50");
  expect(textarea.value).toBe("尚未保存的本地正文");
  submit();
  expect(api.saveGoal).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重新读取目标" }));
  await screen.findByText("最新目标为 30 字，当前输入已保留。");
  submit(); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.saveGoal).toHaveBeenLastCalledWith("p1", "c1", 50, 1);
});

it("CLI目标回读晚于本地目标保存完成时不把旧目标写回", async () => {
  const pending = deferred<{ chapter: NovelChapter }>();
  render(panel()); await screen.findByLabelText("第一章正文");
  api.novelChapterGet.mockReturnValueOnce(pending.promise);
  publishGoalOperation("goal-cli-slow");
  await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(2));
  await openGoal(); setGoal("60"); submit();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => pending.resolve({ chapter: { ...first, targetWords: 30, goalRevision: 0 } }));
  expect(screen.getByText(/本章目标\s*字/).textContent).toContain("本章目标 60 字");
});

it("首次正文读取在途发生CLI目标提交，挂载目标后只补读目标字段一次", async () => {
  const pending = deferred<{ chapter: NovelChapter }>();
  api.novelChapterGet.mockReturnValueOnce(pending.promise);
  render(panel());
  await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(1));
  chapters[0] = { ...chapters[0], targetWords: 30, goalRevision: 1, content: "目标回读不应覆盖的正文" };
  publishGoalOperation("goal-cli-before-first-read");
  await act(async () => pending.resolve({ chapter: { ...first } }));
  await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByText(/本章目标\s*字/).textContent).toContain("本章目标 30 字"));
  expect((screen.getByLabelText("第一章正文") as HTMLTextAreaElement).value).toBe(first.content);
  expect(api.saveGoal).not.toHaveBeenCalled();
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});
