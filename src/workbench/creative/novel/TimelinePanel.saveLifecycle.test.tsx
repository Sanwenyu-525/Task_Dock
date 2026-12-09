/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TimelinePanel } from "./TimelinePanel";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import { emptyEventDraft, type NovelTimelineSnapshot } from "./timelineScene";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";

const api = vi.hoisted(() => ({
  novelTimelineSnapshot: vi.fn(), novelChapterList: vi.fn(), novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(), novelStoryPlanningSnapshot: vi.fn(), novelScenePlanningSnapshot: vi.fn(),
  novelTimelineEventSave: vi.fn(), novelTimelineEventLinksSet: vi.fn(), novelTimelineRelationSave: vi.fn(),
  novelEventPresentationSave: vi.fn(), novelTimelineDeleteImpact: vi.fn(), novelTimelineEventDelete: vi.fn(),
  novelTimelineRelationDelete: vi.fn(), novelEventPresentationDelete: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const event = { ...emptyEventDraft(), id: "event", projectId: "novel", title: "原事件", createdAt: "t", updatedAt: "t" };
const chapter: NovelChapterSummary = { id: "chapter", projectId: event.projectId, volumeId: null,
  title: "第一章", wordCount: 0, sortOrder: 0, createdAt: "t", updatedAt: "t" };
const directory = { chapters: [chapter], truncated: false };
const props: CreativeModuleProps = { projectId: event.projectId, projectName: "测试小说", kind: "novel", rootPath: null,
  rootExists: false, devProjectId: null, archived: false, switchModule: vi.fn(), onNotice: vi.fn() };
let current: NovelTimelineSnapshot;
let write: ReturnType<typeof deferred<void>>;
let read: ReturnType<typeof deferred<typeof directory>>;

beforeEach(() => {
  vi.resetAllMocks();
  write = deferred<void>();
  read = deferred<typeof directory>();
  current = { timelineRevision: 1, events: [event], relations: [], eventLinks: [], presentations: [] };
  api.novelTimelineSnapshot.mockImplementation(async () => current);
  api.novelChapterList.mockResolvedValueOnce(directory).mockImplementation(() => read.promise);
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0, truncated: false });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0, truncated: false });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes: [], plotlines: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [] });
  api.novelEventPresentationSave.mockImplementation(async (_project, draft, _id, expected) => {
    await write.promise;
    const saved = { ...draft, id: "presentation", projectId: event.projectId, revision: expected + 1, createdAt: "t", updatedAt: "t" };
    current = { ...current, timelineRevision: saved.revision, presentations: [saved] };
    return saved;
  });
  api.novelTimelineEventSave.mockImplementation(async (_project, draft, _id, expected) => {
    await write.promise;
    const saved = { ...event, ...draft, revision: expected + 1, links: [] };
    current = { ...current, timelineRevision: saved.revision, events: [saved] };
    return saved;
  });
});
afterEach(cleanup);

async function openPresentations() {
  render(<TimelinePanel {...props} />);
  await screen.findByDisplayValue(event.title);
  await waitFor(() => expect(api.novelChapterList).toHaveBeenCalledTimes(1));
  const detail = within(screen.getByRole("complementary", { name: "时间线事件详情" }));
  fireEvent.click(detail.getByRole("tab", { name: "叙事呈现" }));
  await waitFor(() => expect((screen.getByRole("button", { name: "添加呈现" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("备注"), { target: { value: "已经落库的呈现备注" } });
}

it("呈现提交前继续保护；保存内容已回显、目录读回仍在等待时不再误报未保存", async () => {
  await openPresentations();
  fireEvent.click(screen.getByRole("button", { name: "添加呈现" }));
  expect(api.novelEventPresentationSave).toHaveBeenCalledTimes(1);
  expect(activeModuleGuard()?.isDirty()).toBe(true);
  expect(props.onNotice).not.toHaveBeenCalledWith("ok", "叙事呈现已保存");

  await act(async () => write.resolve(undefined));
  await screen.findByText("已经落库的呈现备注");
  await waitFor(() => expect(activeModuleGuard()?.isDirty()).toBe(false));
  expect(props.onNotice).toHaveBeenCalledWith("ok", "叙事呈现已保存");
  expect(screen.queryByRole("button", { name: "放弃修改" })).toBeNull();
  expect((screen.getByRole("button", { name: "保存中…" }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.novelChapterList).toHaveBeenCalledTimes(2);

  await act(async () => read.resolve(directory));
  await waitFor(() => expect((screen.getByRole("button", { name: "添加呈现" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("备注"), { target: { value: "下一条未保存的呈现" } });
  expect(activeModuleGuard()?.isDirty()).toBe(true);
});

it("主事件保存采用相同边界，落库后等待读回仍防重复提交但允许干净退出", async () => {
  render(<TimelinePanel {...props} />);
  await screen.findByDisplayValue(event.title);
  fireEvent.change(screen.getByLabelText(/^事件名称/), { target: { value: "已经落库的事件" } });
  fireEvent.click(screen.getByRole("button", { name: "保存字段" }));
  expect(activeModuleGuard()?.isDirty()).toBe(true);

  await act(async () => write.resolve(undefined));
  await screen.findByRole("heading", { name: "已经落库的事件" });
  await waitFor(() => expect(activeModuleGuard()?.isDirty()).toBe(false));
  expect((screen.getByRole("button", { name: "保存中…" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "保存中…" }));
  expect(api.novelTimelineEventSave).toHaveBeenCalledTimes(1);

  await act(async () => read.resolve(directory));
  await waitFor(() => expect((screen.getByRole("button", { name: "保存字段" }) as HTMLButtonElement).disabled).toBe(false));
  expect(activeModuleGuard()?.isDirty()).toBe(false);
});

it("写入失败不接受基线，保留呈现草稿并继续保护退出", async () => {
  await openPresentations();
  fireEvent.click(screen.getByRole("button", { name: "添加呈现" }));
  await act(async () => write.reject(new Error("数据库暂不可写")));
  expect((await screen.findByRole("alert")).textContent).toContain("数据库暂不可写");
  expect(screen.getByDisplayValue("已经落库的呈现备注")).toBeTruthy();
  expect(activeModuleGuard()?.isDirty()).toBe(true);
  expect(props.onNotice).not.toHaveBeenCalledWith("ok", "叙事呈现已保存");
  expect(api.novelChapterList).toHaveBeenCalledTimes(1);
});
