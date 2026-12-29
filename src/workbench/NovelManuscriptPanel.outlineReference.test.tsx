/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ novelVolumeList: vi.fn(), novelChapterList: vi.fn(), novelChapterGet: vi.fn(), novelVolumeSave: vi.fn(), novelChapterSave: vi.fn(), novelChapterSaveContent: vi.fn() }));
const context = vi.hoisted(() => ({ novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelEntityRefList: vi.fn(), novelEntityRefAdd: vi.fn(), novelEntityRefUpdate: vi.fn(), novelEntityRefDelete: vi.fn(), novelEntityRefReorder: vi.fn(), novelStoryPlanningSnapshot: vi.fn() }));
const adoptions = vi.hoisted(() => ({ novelStoryBriefAdoptionsList: vi.fn() }));
const research = vi.hoisted(() => ({ novelChapterResearchList: vi.fn() }));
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
vi.mock("./creative/novel/ipc", () => context);
vi.mock("../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
vi.mock("./creative/novel/NovelSourcesDialog", () => ({ NovelSourcesDialog: () => null }));
vi.mock("./creative/novel/storyBriefIpc", async (original) => ({ ...await original<object>(), ...adoptions }));
vi.mock("./creative/novel/chapterResearchIpc", async (original) => ({ ...await original<object>(), ...research }));
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";

const chapter = { id: "c2", projectId: "p1", volumeId: null, title: "第二章", wordCount: 6, sortOrder: 1, createdAt: "t", updatedAt: "t", contentSha256: "before" };
const observers: ResizeObserverCallback[] = [];
class Observer {
  constructor(callback: ResizeObserverCallback) { observers.push(callback); }
  observe() {} disconnect() {} unobserve() {}
}
function resizeTo(width: number) {
  const frame = document.querySelector(".manuscript-workbench-frame") as HTMLElement;
  Object.defineProperty(frame, "clientWidth", { configurable: true, value: width });
  act(() => { for (const callback of observers) callback([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver); });
}
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear(); observers.length = 0;
  vi.stubGlobal("ResizeObserver", Observer);
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, content: "一二三四五六" } });
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) => ({ chapter: { ...chapter, id, content, wordCount: content.length, contentSha256: "after" } }));
  context.novelCharacterList.mockResolvedValue({ characters: [], total: 0 });
  context.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  context.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 0 });
  context.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [{ id: "n1", projectId: "p1", parentId: null, nodeKind: "chapter_ref", title: "赴约", summary: "发现信件并决定赴约", status: "planned", targetChapterId: "c2", sortOrder: 1, createdAt: "t", updatedAt: "t" }], plotlines: [], nodePlotlines: [] });
  adoptions.novelStoryBriefAdoptionsList.mockResolvedValue({ hasMore: false, items: [{
    id: "adoption", linkId: "link", noteId: "note", noteTitle: "旧港调研", field: "synopsis",
    sourceExcerpts: ["旧渡口只在潮退时露出来。"], appliedText: "退潮时从旧渡口离开。",
    noteRevision: 1, briefRevision: 2, createdAt: "2026-12-07T01:00:00", sourceAvailable: false,
  }] });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

const references = [1400, 760].flatMap((width) => ["本章大纲", "企划摘录来源"].map((label) => ({ width, label })));

it.each(references)("$width px 下查看$label 后，回正文续写保持原选区、滚动和保存目标", async ({ width, label }) => {
  const user = userEvent.setup();
  render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c2" />);
  const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第二章正文");
  resizeTo(width);
  textarea.focus(); textarea.setSelectionRange(2, 4, "backward"); textarea.scrollTop = 184;
  fireEvent.select(textarea); fireEvent.scroll(textarea);
  const inspector = document.querySelector("#manuscript-chapter-context") as HTMLElement;
  if (inspector.hidden) fireEvent.click(screen.getByRole("button", { name: "本章资料" }));
  expect(context.novelStoryPlanningSnapshot).not.toHaveBeenCalled();
  expect(adoptions.novelStoryBriefAdoptionsList).not.toHaveBeenCalled();
  const toggle = screen.getByRole("button", { name: label });
  toggle.focus(); fireEvent.click(toggle);
  if (label === "本章大纲") {
    await screen.findByText("发现信件并决定赴约");
    expect(adoptions.novelStoryBriefAdoptionsList).not.toHaveBeenCalled();
  } else {
    expect(await screen.findByRole("dialog", { name: label })).toBeTruthy();
    fireEvent.click(await screen.findByText("故事梗概 · 旧港调研"));
    expect(screen.getByDisplayValue("旧渡口只在潮退时露出来。")).toBeTruthy();
    expect(adoptions.novelStoryBriefAdoptionsList).toHaveBeenCalledExactlyOnceWith("p1", 12, 0);
    expect(context.novelStoryPlanningSnapshot).not.toHaveBeenCalled();
  }
  expect(screen.getByLabelText("第二章正文")).toBe(textarea);
  fireEvent.click(screen.getByRole("button", { name: "回正文续写" }));
  expect(screen.queryByRole("dialog", { name: "企划摘录来源" })).toBeNull();
  expect(document.activeElement).toBe(textarea);
  expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection, textarea.scrollTop]).toEqual([2, 4, "backward", 184]);
  expect(inspector.hidden).toBe(width === 760);
  await user.keyboard("续");
  expect(textarea.value).toBe("一二续五六");
  fireEvent.blur(textarea);
  await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalled());
  expect(api.novelChapterSaveContent.mock.calls.at(-1)?.slice(0, 2)).toEqual(["c2", "一二续五六"]);
});

it.each([1400, 760])("%s px 在本章调研历史定位到原选段，保留正文和原编辑器", async (width) => {
  research.novelChapterResearchList.mockResolvedValue({ hasMore: false, items: [{
    id: "research", linkId: "link", noteId: "note", noteTitle: "渡口调研", noteRevision: 2,
    chapterId: "c2", chapterTitle: "第二章", chapterAvailable: true, locationCurrent: true, contentSha256: "before",
    sourceExcerpts: ["旧渡口只在潮退时露出来。"], appliedText: "核对士兵在渡口出现的时机。",
    anchor: { start: 3, end: 5, text: "四五" }, createdAt: "2026-12-07T01:00:00", sourceAvailable: true,
  }] });
  render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c2" />);
  const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第二章正文");
  resizeTo(width);
  const inspector = document.querySelector("#manuscript-chapter-context") as HTMLElement;
  if (inspector.hidden) fireEvent.click(screen.getByRole("button", { name: "本章资料" }));
  expect(research.novelChapterResearchList).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "本章调研记录" }));
  fireEvent.click(await screen.findByText("正文选段 · 渡口调研"));
  expect(research.novelChapterResearchList).toHaveBeenCalledExactlyOnceWith("p1", "c2", 12, 0);
  fireEvent.click(screen.getByRole("button", { name: "定位正文选段" }));
  expect(screen.queryByRole("dialog", { name: "本章调研记录" })).toBeNull();
  expect(document.activeElement).toBe(textarea);
  expect([textarea.selectionStart, textarea.selectionEnd, textarea.value]).toEqual([3, 5, "一二三四五六"]);
  expect(inspector.hidden).toBe(width === 760);
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});
