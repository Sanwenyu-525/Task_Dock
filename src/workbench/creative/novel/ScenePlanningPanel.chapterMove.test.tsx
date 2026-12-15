/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScenePlanningPanel } from "./ScenePlanningPanel";
import { emptySceneDraft, type ScenePlanDraft } from "./timelineScene";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: ipc }));
const props = { projectId: "p", projectName: "书", kind: "novel" as const, rootPath: null, rootExists: false,
  devProjectId: null, archived: false, onNotice: vi.fn(), navigateTo: vi.fn(), switchModule: vi.fn() };
const volumes = ["第一卷", "第二卷"].map((title, i) => ({ id: `v${i}`, projectId: "p", title, sortOrder: i }));
const first = { id: "c1", projectId: "p", title: "第十二章 渡口", volumeId: "v0", sortOrder: 0, createdAt: "t", updatedAt: "t", wordCount: 37 };
const last = { ...first, id: "c2", volumeId: "v1", sortOrder: 1000 };
const source = { ...emptySceneDraft(first.id), id: "s", projectId: "p", title: "同名场景", createdAt: "t", updatedAt: "t" };
const sibling = { ...source, id: "other-scene", chapterId: last.id, sortOrder: 84 };
const link = { id: "link", projectId: "p", sceneId: source.id, entityType: "plotline", entityId: "plot", role: "转折", note: "保留", createdAt: "t" };
let chapters: typeof first[];
let scenes: typeof source[];
let revision: number | undefined;
let rejectNext: boolean;
let failRefresh: boolean;
let staleRefresh: boolean;
const detail = () => within(screen.getByRole("region", { name: "场景详情" }));
const open = () => detail().getByRole<HTMLButtonElement>("button", { name: "移动到其他章节" });
const dialog = () => within(screen.getByRole("dialog", { name: "移动场景" }));
const confirm = () => dialog().getByRole<HTMLButtonElement>("button", { name: "确认移动" });
const moves = () => ipc.mock.calls.filter(([name]) => name === "novel_scene_save");

beforeEach(() => {
  vi.clearAllMocks();
  chapters = [first, last];
  scenes = [source, sibling];
  revision = 4;
  rejectNext = false;
  failRefresh = false;
  staleRefresh = false;
  ipc.mockImplementation(async (name, args) => {
    switch (name) {
      case "novel_scene_planning_snapshot":
        if (failRefresh && revision !== 4) throw new Error("无法读取快照");
        if (staleRefresh && revision !== 4) return { scenes: [source, sibling], links: [link], sceneRevision: 4 };
        return { scenes, links: [link], sceneRevision: revision };
      case "novel_chapter_list":
        return { chapters: chapters.slice(args.offset, args.offset + args.limit), volumes, truncated: chapters.length > args.offset + args.limit,
          pageTokens: args.offset === 0 && chapters.length > args.limit ? ["page-2"] : [] };
      case "novel_volume_list": return { volumes };
      case "novel_character_list": return { characters: [] };
      case "novel_worldview_list": return { entries: [] };
      case "novel_story_planning_snapshot": return { nodes: [], plotlines: [{ id: "plot", title: "伏线" }] };
      case "novel_timeline_snapshot": return { events: [] };
      case "novel_object_research_list": return { rows: [], total: 0 };
      case "novel_scene_save": {
        if (rejectNext) { rejectNext = false; throw new Error("写入暂时失败"); }
        if (args.expectedRevision !== revision) throw { code: "CONFLICT", message: "场景版本冲突" };
        const { appendToChapter, ...draft } = args.draft as ScenePlanDraft & { appendToChapter: true };
        expect(appendToChapter).toBe(true);
        const saved = { ...source, ...draft, sortOrder: 85 };
        scenes = [saved, sibling];
        revision = args.expectedRevision + 1;
        return { ...saved, revision, links: [link] };
      }
      default: throw new Error(`未预期的命令 ${name}`);
    }
  });
});
afterEach(cleanup);

async function enter() {
  await waitFor(() => expect(open().disabled).toBe(false));
  fireEvent.click(open());
  expect(confirm().disabled).toBe(true);
}
function pick(optionLabel: string, search = "12") {
  const combo = dialog().getByRole("combobox", { name: "目标章节" });
  fireEvent.focus(combo);
  fireEvent.change(combo, { target: { value: search } });
  fireEvent.click(screen.getByRole("option", { name: optionLabel }));
}

it("按章号查到第二页同卷同名章，确认移到末尾后仍定位原场景，正文入口跟随新父章", async () => {
  const repeated = { ...last, id: "same-title", sortOrder: 999 };
  chapters = [first, ...Array.from({ length: 998 }, (_, i) => ({ ...first, id: `f${i}`, title: "沿途", sortOrder: i + 1 })), repeated, last];
  render(<ScenePlanningPanel {...props} />);
  const filter = await screen.findByRole<HTMLInputElement>("textbox", { name: "搜索章节或场景" });
  fireEvent.change(filter, { target: { value: "暂时隐藏场景" } });
  await enter();
  expect(dialog().getByText("场景「同名场景」目前在「第一卷 / 第十二章 渡口」。")).toBeTruthy();
  expect(dialog().getByText(/正文留在原章/)).toBeTruthy();
  expect(dialog().getByText(/范围失配时需重新绑定或检查/)).toBeTruthy();
  const destination = "第二卷 / 第十二章 渡口（目录第 1001 项）";
  pick(destination);
  expect(dialog().getByText(`移动后的位置：${destination} · 章内最后一个场景`)).toBeTruthy();
  expect(moves()).toHaveLength(0);
  fireEvent.click(confirm());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(moves()).toEqual([["novel_scene_save", {
    projectId: "p", id: source.id, expectedRevision: 4, draft: { ...emptySceneDraft(last.id), title: source.title, appendToChapter: true },
  }]]);
  await waitFor(() => expect(document.querySelector('[data-scene-tree-id="s"][aria-current="true"]')).toBeTruthy());
  expect(filter.value).toBe("");
  expect(screen.getByRole<HTMLInputElement>("combobox", { name: "场景所属章节" }).value).toBe(destination);
  expect(document.querySelector('[data-scene-id="s"]')).toBeTruthy();
  fireEvent.click(detail().getByRole("button", { name: "打开本章正文" }));
  expect(props.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: last.id, returnTo: { moduleId: "scenePlanning", sceneId: source.id } });
  expect(props.onNotice).toHaveBeenCalledWith("ok", expect.stringContaining(destination));
});

it("保留失败后的目标，版本冲突时重新读取并核对后再写入", async () => {
  render(<ScenePlanningPanel {...props} />);
  await enter();
  pick("第二卷 / 第十二章 渡口");
  rejectNext = true;
  fireEvent.click(confirm());
  await dialog().findByText("写入暂时失败");
  expect(dialog().getByRole<HTMLInputElement>("combobox", { name: "目标章节" }).value).toBe("第二卷 / 第十二章 渡口");
  revision = 5;
  fireEvent.click(confirm());
  await dialog().findByText("场景版本冲突");
  const recheck = await dialog().findByRole("button", { name: "已核对最新位置" });
  expect(confirm().disabled).toBe(true);
  fireEvent.click(recheck);
  fireEvent.click(confirm());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(moves().map(([, arg]) => arg.expectedRevision)).toEqual([4, 4, 5]);
});

it("移章已提交而回读失败时保留确认后的章节与场景，只重读也能恢复操作", async () => {
  failRefresh = true;
  render(<ScenePlanningPanel {...props} />);
  await enter();
  pick("第二卷 / 第十二章 渡口");
  fireEvent.click(confirm());
  await screen.findByText("场景数据刷新失败，正在显示上次读取的结果");
  expect(screen.getByRole<HTMLInputElement>("combobox", { name: "场景所属章节" }).value).toBe("第二卷 / 第十二章 渡口");
  expect(document.querySelector('[data-scene-tree-id="s"][aria-current="true"]')).toBeTruthy();
  expect(open().disabled).toBe(true);
  failRefresh = false;
  fireEvent.click(screen.getByRole("button", { name: "重新加载场景" }));
  await waitFor(() => expect(open().disabled).toBe(false));
  expect(moves()).toHaveLength(1);
});

it("移章回读到旧快照时，目录按回执替换归属；追上版本后往返两章不重复", async () => {
  staleRefresh = true;
  render(<ScenePlanningPanel {...props} />);
  await enter();
  pick("第二卷 / 第十二章 渡口");
  fireEvent.click(confirm());
  const visibleSceneIds = () => Array.from(document.querySelectorAll("[data-scene-tree-id]"),
    row => row.getAttribute("data-scene-tree-id"));
  const chapterRow = (id: string) => document.querySelector<HTMLButtonElement>(`[data-chapter-tree-id="${id}"]`)!;

  await screen.findByText(/场景或关联已变化/);
  expect(visibleSceneIds()).toEqual([sibling.id, source.id]);
  expect(document.querySelector('[data-scene-tree-id="s"][aria-current="true"]')).toBeTruthy();
  expect(screen.getByText("共 2 章 · 2 个场景")).toBeTruthy();
  expect(open().disabled).toBe(true);

  staleRefresh = false;
  fireEvent.click(screen.getByRole("button", { name: "重新读取场景" }));
  await waitFor(() => expect(open().disabled).toBe(false));
  fireEvent.click(chapterRow(first.id));
  await screen.findByTestId("scene-empty");
  expect(visibleSceneIds()).toEqual([]);
  fireEvent.click(chapterRow(last.id));
  expect(visibleSceneIds()).toEqual([sibling.id, source.id]);
  expect(moves()).toHaveLength(1);
});

it("取消、未保存、归档和缺少场景版本均不会发送移章写入", async () => {
  const view = render(<ScenePlanningPanel {...props} />);
  await enter();
  pick("第二卷 / 第十二章 渡口");
  fireEvent.click(dialog().getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  const title = detail().getByRole<HTMLInputElement>("textbox", { name: "场景标题" });
  fireEvent.change(title, { target: { value: "我的草稿" } });
  expect(open().disabled).toBe(true);
  expect(title.value).toBe("我的草稿");
  view.unmount();
  const archived = render(<ScenePlanningPanel {...props} archived />);
  await screen.findByRole("heading", { name: source.title });
  expect(open().disabled).toBe(true);
  archived.unmount();
  revision = undefined;
  render(<ScenePlanningPanel {...props} />);
  await screen.findByRole("heading", { name: source.title });
  expect(open().disabled).toBe(true);
  expect(moves()).toEqual([]);
});
