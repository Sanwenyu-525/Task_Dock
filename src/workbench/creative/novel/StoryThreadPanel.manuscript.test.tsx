// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreativeModuleProps } from "../types";
import type { NovelStoryThread, NovelStoryThreadLink } from "./arcsThreads";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import type { ThreadChapterLocation } from "./threadLocationsIpc";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelCharacterList: vi.fn(), novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(), novelStoryThreadDelete: vi.fn(), novelStoryThreadDeleteImpact: vi.fn(),
  novelStoryThreadLinksSet: vi.fn(), novelStoryThreadSave: vi.fn(), novelStoryThreadSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(),
}));
const readLocations = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => api);
vi.mock("./threadLocationsIpc", () => ({ readThreadLocations: readLocations }));
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import { StoryThreadPanel } from "./StoryThreadPanel";

const thread: NovelStoryThread = {
  id: "thread-1", projectId: "p1", title: "铜钥匙", threadKind: "foreshadow", description: "已保存说明",
  status: "planted", importance: 3, expectedPayoff: "已保存的回收计划", actualPayoff: "", revision: 1, createdAt: "", updatedAt: "",
};
const otherThread = { ...thread, id: "thread-2", title: "另一伏笔" };
const chapters: NovelChapterSummary[] = ["c1", "c2", "c3"].map((id, sortOrder) => ({
  id, projectId: "p1", volumeId: null, title: id === "c3" ? "收束章" : "同名章",
  wordCount: 10, sortOrder, createdAt: "", updatedAt: "",
}));
const scene: NovelScenePlan = {
  id: "scene-1", projectId: "p1", chapterId: "c2", title: "密室", summary: "", sortOrder: 0,
  sceneGoal: "", conflict: "", outcome: "", povCharacterId: null, locationId: null, storyTimeRef: "",
  targetWordCount: 0, emotionalStart: "", emotionalEnd: "", status: "planned", createdAt: "", updatedAt: "",
};
const links: NovelStoryThreadLink[] = [
  { id: "setup", role: "setup", targetType: "chapter", targetId: "c1", targetName: "同名章" },
  { id: "expected", role: "expected_payoff", targetType: "scene", targetId: scene.id, targetName: scene.title },
  { id: "actual", role: "actual_payoff", targetType: "chapter", targetId: "c3", targetName: "收束章" },
  { id: "related", role: "related", targetType: "chapter", targetId: "c2", targetName: "同名章" },
  { id: "evidence", role: "evidence", targetType: "scene", targetId: scene.id, targetName: scene.title },
].map((row) => ({ ...row, projectId: "p1", threadId: thread.id, invalid: false, note: "", createdAt: "" })) as NovelStoryThreadLink[];

function snapshot(rows = links) { return { threads: [thread, otherThread], links: rows, statusHistory: [], warnings: [] }; }
function locations(linkId: string, chapterId?: string): { locations: ThreadChapterLocation[] } {
  const link = links.find((row) => row.id === linkId)!;
  return { locations: [{
    threadId: thread.id, threadTitle: thread.title, threadKind: thread.threadKind, status: thread.status,
    linkId, role: link.role, targetType: link.targetType as "chapter" | "scene", targetId: link.targetId,
    targetName: link.targetName, chapterId: chapterId ?? (link.targetType === "scene" ? scene.chapterId : link.targetId),
  }] };
}
function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1", projectName: "小说", kind: "novel", archived: false, rootPath: null,
    rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(), navigateTo: vi.fn(),
    onNavigationConsumed: vi.fn(), ...overrides,
  };
}
async function openButton(label: string) {
  const button = await screen.findByRole("button", { name: label });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
}
const setupLabel = "打开正文：埋设位置 · 同名章";
const sceneLabel = "打开正文：预期回收 · 密室";

beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] });
  api.novelStoryThreadSnapshot.mockResolvedValue(snapshot());
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0 });
  api.novelChapterList.mockResolvedValue({ chapters });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [scene], links: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes: [], plotlines: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [], relations: [], presentations: [], eventLinks: [] });
  readLocations.mockImplementation(async (_projectId: string, scope: { linkId: string }) => locations(scope.linkId));
});
afterEach(cleanup);

describe("伏笔已保存关联与正文双向定位", () => {
  it("按关联角色和稳定 ID 打开章节，场景打开已保存父章，并携带返回当前伏笔的目标", async () => {
    const p = props();
    render(<StoryThreadPanel {...p} />);
    const cases = [
      [setupLabel, "setup", "c1"], [sceneLabel, "expected", "c2"],
      ["打开正文：实际回收 · 收束章", "actual", "c3"],
      ["打开正文：相关对象 · 同名章", "related", "c2"], ["打开正文：证据 · 密室", "evidence", "c2"],
    ];
    for (const [label, linkId, chapterId] of cases) {
      fireEvent.click(await openButton(label));
      await waitFor(() => expect(p.navigateTo).toHaveBeenLastCalledWith({ moduleId: "manuscript", chapterId, returnTo: { moduleId: "threads", threadId: thread.id } }));
      expect(readLocations).toHaveBeenLastCalledWith("p1", { linkId });
    }
    expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
    expect(api.novelStoryThreadLinksSet).not.toHaveBeenCalled();
  });

  it("关联和说明草稿不冒充已保存位置，交给既有离开守卫保护", async () => {
    const p = props();
    render(<StoryThreadPanel {...p} />);
    await openButton(setupLabel);
    fireEvent.change(screen.getByLabelText("预期回收说明"), { target: { value: "尚未保存的计划" } });
    const setupGroup = Array.from(document.querySelectorAll("details.novel-thread-link-group")).find((row) => row.querySelector("summary")?.textContent?.startsWith("设置位置"))!;
    const setupChecks = within(setupGroup as HTMLElement).getAllByRole("checkbox", { name: "同名章" });
    fireEvent.click(setupChecks[0]);
    fireEvent.click(setupChecks[1]);
    const payoff = screen.getByRole("region", { name: "回收状态" });
    expect(within(payoff).getByText("已保存的回收计划")).toBeTruthy();
    expect(within(payoff).queryByText("尚未保存的计划")).toBeNull();
    expect(activeModuleGuard()?.isDirty()).toBe(true);
    fireEvent.click(await openButton(setupLabel));
    await waitFor(() => expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: "c1", returnTo: { moduleId: "threads", threadId: thread.id } }));
    expect((screen.getByLabelText("预期回收说明") as HTMLTextAreaElement).value).toBe("尚未保存的计划");
    expect(api.novelStoryThreadLinksSet).not.toHaveBeenCalled();
  });

  it("场景移章后先刷新供核对，再次点击才打开新的父章", async () => {
    const p = props();
    render(<StoryThreadPanel {...p} />);
    const button = await openButton(sceneLabel);
    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ ...scene, chapterId: "c3" }], links: [] });
    readLocations.mockResolvedValue(locations("expected", "c3"));
    fireEvent.click(button);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已变化或失效")));
    expect(p.navigateTo).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByText("所属章节：收束章").length).toBe(2));
    fireEvent.click(await openButton(sceneLabel));
    await waitFor(() => expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: "c3", returnTo: { moduleId: "threads", threadId: thread.id } }));
  });

  it.each(["missing", "role", "target", "thread"])("点击前拒绝失效或变更的关联：%s", async (change) => {
    const p = props();
    render(<StoryThreadPanel {...p} />);
    const button = await openButton(setupLabel);
    const result = locations("setup");
    if (change === "missing") result.locations = [];
    if (change === "role") result.locations[0].role = "actual_payoff";
    if (change === "target") result.locations[0].targetId = "c2";
    if (change === "thread") result.locations[0].threadId = otherThread.id;
    readLocations.mockResolvedValue(result);
    fireEvent.click(button);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已变化或失效")));
    expect(p.navigateTo).not.toHaveBeenCalled();
  });

  it("归档项目仍可只读打开正文，失效关联无导航入口", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue(snapshot(links.map((link) => link.id === "expected" ? { ...link, invalid: true } : link)));
    const p = props({ archived: true });
    render(<StoryThreadPanel {...p} />);
    fireEvent.click(await openButton(setupLabel));
    await waitFor(() => expect(p.navigateTo).toHaveBeenCalledTimes(1));
    const invalid = screen.getByRole("button", { name: sceneLabel });
    expect(invalid.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("目标已失效，无法打开正文。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存条目" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "保存关联" }).hasAttribute("disabled")).toBe(true);
    expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
    expect(api.novelStoryThreadLinksSet).not.toHaveBeenCalled();
  });

  it("场景读取失败只阻止场景正文定位，不使用旧父章或阻断有效章节关联", async () => {
    api.novelScenePlanningSnapshot.mockRejectedValue(new Error("场景暂不可用"));
    const p = props();
    render(<StoryThreadPanel {...p} />);
    await openButton(setupLabel);
    expect(screen.getByRole("button", { name: sceneLabel }).hasAttribute("disabled")).toBe(true);
    expect(screen.getAllByText("场景读取失败，请重新读取后打开正文。").length).toBe(2);
    fireEvent.click(await openButton(setupLabel));
    await waitFor(() => expect(p.navigateTo).toHaveBeenCalledTimes(1));
  });

  it("核对请求晚到时不把正文导航带到另一个已选伏笔", async () => {
    let resolve!: (value: { locations: ThreadChapterLocation[] }) => void;
    readLocations.mockReturnValue(new Promise((done) => { resolve = done; }));
    const p = props();
    render(<StoryThreadPanel {...p} />);
    fireEvent.click(await openButton(setupLabel));
    await waitFor(() => expect(readLocations).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText(otherThread.title, { selector: ".novel-row-name" }));
    await screen.findByRole("heading", { name: otherThread.title });
    await act(async () => resolve(locations("setup")));
    expect(p.navigateTo).not.toHaveBeenCalled();
  });

  it("正文反查定位原关联后可回原章，普通选择其他伏笔不沿用来源", async () => {
    const p = props({ navigationRequest: {
      id: "from-manuscript", createdAt: Date.now(),
      target: { moduleId: "threads", threadLinkId: "expected", fromChapterId: "c1" },
    } });
    render(<StoryThreadPanel {...p} />);
    const region = await screen.findByRole("region", { name: "定位的线索关联" });
    expect(region.getAttribute("data-thread-link-id")).toBe("expected");
    expect(within(region).getByText(/已定位正文引用/)).toBeTruthy();
    await screen.findByText(/此关联当前不在原章/);
    fireEvent.click(await openButton("回原章续写"));
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: "c1", returnTo: { moduleId: "threads", threadId: thread.id } });
    fireEvent.click(screen.getByText(otherThread.title, { selector: ".novel-row-name" }));
    await screen.findByRole("heading", { name: otherThread.title });
    expect(screen.queryByRole("button", { name: "回原章续写" })).toBeNull();
  });

  it("原章已删除时保留关联详情并明确说明无法返回", async () => {
    const p = props({ navigationRequest: {
      id: "deleted-origin", createdAt: Date.now(),
      target: { moduleId: "threads", threadLinkId: "expected", fromChapterId: "deleted-chapter" },
    } });
    render(<StoryThreadPanel {...p} />);
    await screen.findByText("原章节已不存在，无法回原章续写；线索记录仍保留。");
    expect(screen.getByRole("button", { name: "回原章续写" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("region", { name: "定位的线索关联" })).toBeTruthy();
    expect(p.navigateTo).not.toHaveBeenCalled();
  });

  it("旧读取响应未返回正文位置时说明失败，不猜测章节或产生写入", async () => {
    readLocations.mockResolvedValue(snapshot());
    const p = props();
    render(<StoryThreadPanel {...p} />);
    fireEvent.click(await openButton(setupLabel));
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("error", expect.stringContaining("正文位置读取结果不完整")));
    expect(p.navigateTo).not.toHaveBeenCalled();
    expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
    expect(api.novelStoryThreadLinksSet).not.toHaveBeenCalled();
  });
});
