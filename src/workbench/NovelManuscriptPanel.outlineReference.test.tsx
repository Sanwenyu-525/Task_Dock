/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ novelVolumeList: vi.fn(), novelChapterList: vi.fn(), novelChapterGet: vi.fn(), novelVolumeSave: vi.fn(), novelChapterSave: vi.fn(), novelChapterSaveContent: vi.fn() }));
const context = vi.hoisted(() => ({ novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelEntityRefList: vi.fn(), novelEntityRefAdd: vi.fn(), novelEntityRefUpdate: vi.fn(), novelEntityRefDelete: vi.fn(), novelEntityRefReorder: vi.fn(), novelStoryPlanningSnapshot: vi.fn() }));
vi.mock("../lib/bridge", () => api);
vi.mock("./creative/novel/ipc", () => context);
vi.mock("../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
vi.mock("./creative/novel/NovelSourcesDialog", () => ({ NovelSourcesDialog: () => null }));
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
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

it.each([1400, 760])("%ipx 下查看本章大纲后，回正文续写保持原选区、滚动和保存目标", async (width) => {
  const user = userEvent.setup();
  render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c2" />);
  const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第二章正文");
  resizeTo(width);
  textarea.focus(); textarea.setSelectionRange(2, 4, "backward"); textarea.scrollTop = 184;
  fireEvent.select(textarea); fireEvent.scroll(textarea);
  const inspector = document.querySelector("#manuscript-chapter-context") as HTMLElement;
  if (inspector.hidden) fireEvent.click(screen.getByRole("button", { name: "本章资料" }));
  expect(context.novelStoryPlanningSnapshot).not.toHaveBeenCalled();
  const toggle = screen.getByRole("button", { name: "本章大纲" });
  toggle.focus(); fireEvent.click(toggle);
  await screen.findByText("发现信件并决定赴约");
  expect(screen.getByLabelText("第二章正文")).toBe(textarea);
  fireEvent.click(screen.getByRole("button", { name: "回正文续写" }));
  expect(document.activeElement).toBe(textarea);
  expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection, textarea.scrollTop]).toEqual([2, 4, "backward", 184]);
  expect(inspector.hidden).toBe(width === 760);
  await user.keyboard("续");
  expect(textarea.value).toBe("一二续五六");
  fireEvent.blur(textarea);
  await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalled());
  expect(api.novelChapterSaveContent.mock.calls.at(-1)?.slice(0, 2)).toEqual(["c2", "一二续五六"]);
});
