// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreativeModuleProps, CreativeNavigationRequest } from "../types";
import type { NovelWorldviewEntry } from "./types";
import { __resetWindowHostForTests, setWindowHostRole } from "../../../lib/windowHost";
import { deferred } from "./worldviewNavigationTestFixtures";

const api = vi.hoisted(() => ({
  novelWorldviewGet: vi.fn(), novelWorldviewList: vi.fn(), novelWorldviewSave: vi.fn(), novelWorldviewDelete: vi.fn(),
  novelCharacterList: vi.fn(), novelCharacterSave: vi.fn(), novelCharacterDelete: vi.fn(),
  novelEntityRefList: vi.fn(), novelEntityRefAdd: vi.fn(), novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(),
}));
vi.mock("./ipc", () => api);
import { WorldviewPanel } from "./WorldviewPanel";

const first: NovelWorldviewEntry = {
  id: "place-first", projectId: "p1", kind: "location", name: "同名湖岸", description: "第一条地点",
  tags: [], sortOrder: 0, revision: 1, createdAt: "2026-12-06", updatedAt: "2026-12-06",
};
const second = { ...first, id: "place-exact", description: "第 201 条地点证据", revision: 7 };
const back = { moduleId: "continuity", findingId: "finding-original" } as const;
const props = (overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps => ({
  projectId: "p1", projectName: "小说", kind: "novel", archived: false, rootPath: null, rootExists: false,
  devProjectId: null, switchModule: vi.fn(), onNotice: vi.fn(), navigateTo: vi.fn(), onNavigationConsumed: vi.fn(), ...overrides,
});
const request = (entryId = second.id, id = "open-exact"): CreativeNavigationRequest => ({
  id, createdAt: Date.now(), target: { moduleId: "worldview", entryId, returnTo: back },
});
const result = (entries: NovelWorldviewEntry[]) => ({
  entries, total: 201, filteredTotal: 201, limit: 200, offset: 0, truncated: true,
  kindCounts: { total: 201, location: 201, faction: 0, item: 0, event: 0, ability: 0, custom: 0 },
});
async function exactDetail() {
  await screen.findByText(second.description, { selector: ".novel-entity-desc" });
  expect(document.querySelector('[data-worldview-entry-id="place-exact"]')).toBeTruthy();
}

beforeEach(() => {
  setWindowHostRole("workbench");
  vi.clearAllMocks();
  api.novelWorldviewList.mockResolvedValue(result([first]));
  api.novelWorldviewGet.mockResolvedValue({ entry: second });
  api.novelWorldviewSave.mockResolvedValue({ entry: { ...second, description: "保存后的地点证据", revision: 8 } });
  api.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 1 });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
});
afterEach(() => { cleanup(); __resetWindowHostForTests(); });

describe("世界观连续性证据导航", () => {
  it("按 ID 打开分页外的同名地点，切到目标类型、聚焦详情并返回原发现", async () => {
    const p = props({ navigationRequest: request() });
    render(<WorldviewPanel {...p} />);
    await exactDetail();
    expect(api.novelWorldviewGet).toHaveBeenCalledExactlyOnceWith(second.id);
    expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("open-exact");
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "连续性世界观证据" }));
    expect(screen.getByRole("button", { name: "地点" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("textbox", { name: "名称" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
    expect(p.navigateTo).toHaveBeenCalledExactlyOnceWith(back);
  });

  it("沿用读取版本保存，草稿和保存中不能返回，保存后仍返回原发现", async () => {
    const p = props({ navigationRequest: request() });
    const saving = deferred<{ entry: NovelWorldviewEntry }>();
    api.novelWorldviewSave.mockReturnValueOnce(saving.promise);
    render(<WorldviewPanel {...p} />);
    await exactDetail();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "保存后的地点证据" } });
    expect((screen.getByRole("button", { name: "返回连续性发现" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
    expect(p.navigateTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存设定" }));
    expect(api.novelWorldviewSave).toHaveBeenCalledWith("p1", expect.objectContaining({ description: "保存后的地点证据" }), second.id, 7);
    expect((screen.getByRole("button", { name: "返回连续性发现" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { saving.resolve({ entry: { ...second, description: "保存后的地点证据", revision: 8 } }); });
    await screen.findByText("保存后的地点证据", { selector: ".novel-entity-desc" });
    const returnButton = screen.getByRole("button", { name: "返回连续性发现" }) as HTMLButtonElement;
    expect(returnButton.disabled).toBe(false);
    fireEvent.click(returnButton);
    expect(p.navigateTo).toHaveBeenCalledExactlyOnceWith(back);
  });

  it("已有草稿时消费并拒绝新证据定位，保留当前内容", async () => {
    const p = props();
    const view = render(<WorldviewPanel {...p} />);
    fireEvent.click(await screen.findByText(first.name));
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "尚未保存的草稿" } });
    view.rerender(<WorldviewPanel {...p} navigationRequest={request()} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledWith("open-exact"));
    expect(api.novelWorldviewGet).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "描述" }) as HTMLTextAreaElement).value).toBe("尚未保存的草稿");
    expect(document.querySelector('[data-worldview-entry-id="place-first"]')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
  });

  it("精确读取在途时开始编辑，晚回包不会覆盖新草稿", async () => {
    const read = deferred<{ entry: NovelWorldviewEntry }>();
    api.novelWorldviewGet.mockReturnValueOnce(read.promise);
    const p = props();
    const view = render(<WorldviewPanel {...p} />);
    fireEvent.click(await screen.findByText(first.name));
    view.rerender(<WorldviewPanel {...p} navigationRequest={request()} />);
    await waitFor(() => expect(api.novelWorldviewGet).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "读取期间开始的草稿" } });
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("open-exact"));
    await act(async () => { read.resolve({ entry: second }); });
    expect((screen.getByRole("textbox", { name: "描述" }) as HTMLTextAreaElement).value).toBe("读取期间开始的草稿");
    expect(document.querySelector('[data-worldview-entry-id="place-first"]')).toBeTruthy();
  });

  it("过期请求不发读取，只消费并提示重新打开", async () => {
    const expired = { ...request(), createdAt: Date.now() - 20_001 };
    const p = props({ navigationRequest: expired });
    render(<WorldviewPanel {...p} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("open-exact"));
    expect(api.novelWorldviewGet).not.toHaveBeenCalled();
    expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("定位请求已过期"));
  });

  it("固定类型入口不会打开其他类型的目标", async () => {
    api.novelWorldviewGet.mockResolvedValueOnce({ entry: { ...second, kind: "item" } });
    const p = props({ navigationRequest: request() });
    render(<WorldviewPanel {...p} kindContext="location" />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("open-exact"));
    expect(document.querySelector('[data-worldview-entry-id="place-exact"]')).toBeNull();
    expect(p.onNotice).toHaveBeenCalledWith("info", "当前项目已找不到这条关联记录。");
  });

  it.each([
    ["缺失", null],
    ["属于其他项目", { ...second, projectId: "p-other" }],
    ["返回其他 ID", { ...second, id: "wrong-id" }],
  ])("目标%s时保留已有选择，不凭同名记录补位", async (_name, entry) => {
    const p = props();
    const view = render(<WorldviewPanel {...p} />);
    fireEvent.click(await screen.findByText(first.name));
    await screen.findByText(first.description, { selector: ".novel-entity-desc" });
    api.novelWorldviewGet.mockResolvedValueOnce({ entry });
    view.rerender(<WorldviewPanel {...p} navigationRequest={request()} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledWith("open-exact"));
    expect(p.onNotice).toHaveBeenCalledWith("info", "当前项目已找不到这条关联记录。");
    expect(document.querySelector('[data-worldview-entry-id="place-first"]')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
  });

  it("读取失败保留当前详情，提示真实原因并只消费一次", async () => {
    const p = props();
    const view = render(<WorldviewPanel {...p} />);
    fireEvent.click(await screen.findByText(first.name));
    api.novelWorldviewGet.mockRejectedValueOnce(new Error("IPC 读取失败"));
    view.rerender(<WorldviewPanel {...p} navigationRequest={request()} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("open-exact"));
    expect(p.onNotice).toHaveBeenCalledWith("error", "无法打开关联世界观条目：IPC 读取失败");
    expect(document.querySelector('[data-worldview-entry-id="place-first"]')).toBeTruthy();
  });

  it("切项目后丢弃旧读取，不能打开旧项目证据或出现旧返回入口", async () => {
    const read = deferred<{ entry: NovelWorldviewEntry }>();
    api.novelWorldviewGet.mockReturnValueOnce(read.promise);
    const p = props({ navigationRequest: request() });
    const view = render(<WorldviewPanel {...p} />);
    await waitFor(() => expect(api.novelWorldviewGet).toHaveBeenCalled());
    api.novelWorldviewList.mockResolvedValue(result([{ ...first, projectId: "p2", name: "新项目地点" }]));
    view.rerender(<WorldviewPanel {...p} projectId="p2" navigationRequest={null} />);
    await screen.findByText("新项目地点");
    await act(async () => { read.resolve({ entry: second }); });
    expect(document.querySelector('[data-worldview-entry-id="place-exact"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
    expect(p.onNavigationConsumed).not.toHaveBeenCalled();
  });

  it("归档项目允许查看和返回，编辑与新增入口仍禁用", async () => {
    const p = props({ archived: true, navigationRequest: request() });
    render(<WorldviewPanel {...p} />);
    await exactDetail();
    expect((screen.getByRole("button", { name: "编辑" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "新建设定" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
    expect(p.navigateTo).toHaveBeenCalledExactlyOnceWith(back);
    expect(api.novelWorldviewSave).not.toHaveBeenCalled();
  });

  it("缺少读取版本时沿用原编辑器门禁，不能保存或返回绕过状态", async () => {
    api.novelWorldviewGet.mockResolvedValueOnce({ entry: { ...second, revision: undefined } });
    render(<WorldviewPanel {...props({ navigationRequest: request() })} />);
    await exactDetail();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByRole("alert").textContent).toContain("缺少读取时的版本");
    expect((screen.getByRole("button", { name: "保存设定" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "返回连续性发现" }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.novelWorldviewSave).not.toHaveBeenCalled();
  });
});
