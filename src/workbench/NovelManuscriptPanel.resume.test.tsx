/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelVolumeList: vi.fn(), novelChapterList: vi.fn(), novelChapterGet: vi.fn(),
  novelVolumeSave: vi.fn(), novelChapterSave: vi.fn(), novelChapterSaveContent: vi.fn() }));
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
vi.mock("../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
vi.mock("./creative/novel/ChapterContextPanel", () => ({ ChapterContextPanel: () => null }));
vi.mock("./creative/novel/NovelSourcesDialog", () => ({ NovelSourcesDialog: () => null }));
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";
import { readManuscriptResume } from "./creative/novel/useManuscriptResume";
const first = { contentSha256: "sha-initial", id: "c1", projectId: "p1", volumeId: null, title: "第一章", wordCount: 6, sortOrder: 0, createdAt: "t", updatedAt: "t" };
const second = { ...first, id: "c2", title: "第二章", sortOrder: 1 };
const key = "taskdock.novel.manuscript.resume:p1";
const props = { projectId: "p1", archived: false, onNotice: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [first, second] });
  api.novelChapterGet.mockImplementation(async (id: string) => ({ chapter: { ...(id === "c2" ? second : first), content: "一二三四五六" } }));
});
afterEach(() => { cleanup(); localStorage.clear(); });

it("关闭重开恢复最后章节、选区和正文滚动，位置记忆不另存正文", async () => {
  const view = render(<NovelManuscriptPanel {...props} initialChapterId="c2" />);
  const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第二章正文");
  textarea.setSelectionRange(2, 4, "backward"); textarea.scrollTop = 184;
  fireEvent.select(textarea); fireEvent.scroll(textarea);
  view.unmount();
  expect(readManuscriptResume("p1")).toEqual({ chapterId: "c2", start: 2, end: 4, direction: "backward", scrollTop: 184 });
  expect(localStorage.getItem(key)).not.toContain("一二三");
  render(<NovelManuscriptPanel {...props} />);
  const restored = await screen.findByLabelText<HTMLTextAreaElement>("第二章正文");
  expect(document.activeElement).toBe(restored);
  expect(restored.value).toBe("一二三四五六");
  expect([restored.selectionStart, restored.selectionEnd, restored.selectionDirection, restored.scrollTop]).toEqual([2, 4, "backward", 184]);
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});

it("目录点选空白章后，即使未开始写作也能恢复该章，不保存空正文", async () => {
  api.novelChapterGet.mockImplementation(async (id: string) => ({
    chapter: id === second.id ? { ...second, content: "" } : { ...first, content: "第一章内容" },
  }));
  const view = render(<NovelManuscriptPanel {...props} />);
  await screen.findByLabelText("第一章正文");
  fireEvent.click(screen.getByRole("button", { name: second.title }));
  await screen.findByRole("button", { name: "开始写这一章" });
  view.unmount();
  expect(readManuscriptResume("p1")).toEqual({ chapterId: "c2", start: 0, end: 0, direction: "none", scrollTop: 0 });
  render(<NovelManuscriptPanel {...props} />);
  expect((await screen.findByLabelText<HTMLTextAreaElement>("第二章正文")).value).toBe("");
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});

it("章纲创建的空白章直接进入可键入正文，输入不会落到旧章", async () => {
  api.novelChapterGet.mockResolvedValue({ chapter: { ...second, content: "" } });
  render(<NovelManuscriptPanel {...props} initialChapterId="c2" />);
  const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第二章正文");
  expect(document.activeElement).toBe(textarea);
  expect(textarea.value).toBe("");
  fireEvent.change(textarea, { target: { value: "第二章第一句话" } });
  expect(textarea.value).toBe("第二章第一句话");
});

it("明确指定章节优先于续写位置；已删除章节与其他项目记录不误定位", async () => {
  localStorage.setItem(key, JSON.stringify({ chapterId: "c2", start: 0, end: 0, direction: "none", scrollTop: 0 }));
  const view = render(<NovelManuscriptPanel {...props} initialChapterId="c1" />);
  await screen.findByLabelText("第一章正文"); view.unmount();
  localStorage.setItem(key, JSON.stringify({ chapterId: "removed", start: 0, end: 0, direction: "none", scrollTop: 0 }));
  const fallback = render(<NovelManuscriptPanel {...props} />);
  await screen.findByLabelText("第一章正文"); fallback.unmount();
  localStorage.removeItem(key);
  localStorage.setItem("taskdock.novel.manuscript.resume:p2", JSON.stringify({ chapterId: "c2", start: 0, end: 0, direction: "none", scrollTop: 0 }));
  render(<NovelManuscriptPanel {...props} />);
  await screen.findByLabelText("第一章正文");
});

it("外部缩短正文后选区限制在当前正文内，损坏位置记录安全回退", async () => {
  localStorage.setItem(key, JSON.stringify({ chapterId: "c2", start: 99, end: 110, direction: "forward", scrollTop: 0 }));
  const view = render(<NovelManuscriptPanel {...props} />);
  const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第二章正文");
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([6, 6]);
  view.unmount(); localStorage.setItem(key, "{broken");
  render(<NovelManuscriptPanel {...props} />);
  await screen.findByLabelText("第一章正文");
});

it("伏笔关联在打开正文前消失时回到原线索，不读取其他章", async () => {
  const onReturn = vi.fn();
  render(<NovelManuscriptPanel {...props} initialChapterId="removed"
    issueReturn={{ chapterId: "removed", target: { moduleId: "threads", threadId: "t1" }, onReturn }} />);
  await waitFor(() => expect(onReturn).toHaveBeenCalledTimes(1));
  expect(api.novelChapterGet).not.toHaveBeenCalled();
  expect(props.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("找不到"));
});
