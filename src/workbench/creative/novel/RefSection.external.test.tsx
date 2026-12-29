// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import type { NovelEntityRef } from "./types";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(), novelEntityRefDelete: vi.fn(),
}));
const visibility = vi.hoisted(() => ({ visible: true }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => visibility.visible }));
import { RefSection } from "./RefSection";

const time = "2026-11-30T00:00:00Z";
const volume = { id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0, createdAt: time, updatedAt: time };
const chapter = { id: "c1", projectId: "p1", volumeId: "v1", title: "第一章", wordCount: 2, sortOrder: 0, createdAt: time, updatedAt: time };
const reference: NovelEntityRef = { id: "r1", projectId: "p1", entityType: "character", entityId: "e1",
  entityName: "实体", entityKind: "", chapterId: "c1", chapterTitle: "第一章", volumeTitle: "第一卷",
  appearanceType: "on_stage", sortOrder: 0, note: "旧引用备注", createdAt: time };
let operationId = 0;
function publish(kind = "novel.chapter", projectId = "p1", status: AgentOperation["status"] = "committed") {
  act(() => useAgentOperationsStore.setState({ recent: [{ id: `external-${++operationId}`,
    projectId, resourceKind: kind, status } as AgentOperation] }));
}
function props(entityType: "character" | "worldview" = "character") {
  return { projectId: "p1", entityType, entityId: "e1", disabled: false, onNotice: vi.fn(), onRefsChange: vi.fn() };
}
beforeEach(() => {
  vi.clearAllMocks(); visibility.visible = true; operationId = 0;
  useAgentOperationsStore.setState({ recent: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [reference] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("缺失引用版本时保留读取结果并禁止关联和解绑", async () => {
  api.novelEntityRefList.mockResolvedValue({ refs: [reference] });
  render(<RefSection {...props()} />);
  await screen.findByText("旧引用备注");
  expect(screen.getByText(/引用版本缺失/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /解除与/ }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /解除与/ }));
  expect(api.novelEntityRefDelete).not.toHaveBeenCalled();
});

it("CLI引用提交刷新版本，解绑传递最新读取基线", async () => {
  render(<RefSection {...props()} />);
  await screen.findByText("旧引用备注");
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 4, refs: [{ ...reference, note: "CLI新备注" }] });
  publish("novel.entity_refs");
  await screen.findByText("CLI新备注");
  fireEvent.click(screen.getByRole("button", { name: /解除与/ }));
  await waitFor(() => expect(api.novelEntityRefDelete).toHaveBeenCalledWith("r1", 4));
});

it.each(["character", "worldview"] as const)("外部删卷后刷新 %s 引用、父级指标和章节候选", async (entityType) => {
  const input = props(entityType);
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [{ ...reference, entityType }] });
  render(<RefSection {...input} />);
  await screen.findByText("旧引用备注");
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [] });
  publish("novel.volume");
  await waitFor(() => expect(api.novelEntityRefList).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("旧引用备注")).toBeNull();
  expect(input.onRefsChange).toHaveBeenLastCalledWith([]);
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>("combobox", { name: "选择关联章节" }).placeholder).toBe("还没有章节"));
});

it("旧宿主返回截断且无分页凭证时不误清有效选择，完整读取后恢复可提交", async () => {
  const input = props();
  render(<RefSection {...input} />);
  await screen.findByText("旧引用备注");
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "选择关联章节" });
  await waitFor(() => expect(picker.disabled).toBe(false));fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: "第一卷 / 第一章" }));
  fireEvent.change(screen.getByLabelText("引用备注"), { target: { value: "保留此稿" } });
  api.novelChapterList.mockResolvedValue({ chapters: [{ ...chapter, id: "c2", title: "另一章" }], truncated: true });
  publish();
  await screen.findByText(/章节列表读取失败：当前桌面版本无法核对后续章节/);
  expect(screen.getByRole<HTMLInputElement>("combobox", { name: "选择关联章节" }).disabled).toBe(true);
  expect(input.onNotice).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "关联章节" }).hasAttribute("disabled")).toBe(true);
  api.novelChapterList.mockResolvedValue({ chapters: [chapter], truncated: false });
  publish();
  await waitFor(() => expect(api.novelChapterList).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>("combobox", { name: "选择关联章节" }).value).toBe("第一卷 / 第一章"));
  expect(screen.getByRole("button", { name: "关联章节" }).hasAttribute("disabled")).toBe(false);
  expect(screen.getByDisplayValue("保留此稿")).toBeTruthy();
});

it("所选章节删除后取消失效选择，保留备注和出现类型，拒绝发送失效引用", async () => {
  const input = props();
  render(<RefSection {...input} />);
  await screen.findByText("旧引用备注");
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "选择关联章节" });
  await waitFor(() => expect(picker.disabled).toBe(false));fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: "第一卷 / 第一章" }));
  fireEvent.change(screen.getByLabelText("引用备注"), { target: { value: "尚未保存的备注" } });
  fireEvent.click(screen.getByRole("combobox", { name: "人物出现类型" }));
  fireEvent.click(await screen.findByRole("option", { name: /提及/ }));
  const appearance = screen.getByRole("combobox", { name: "人物出现类型" }).textContent;
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [] });
  publish();
  await waitFor(() => expect(input.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("章节已不可用")));
  expect(screen.getByDisplayValue("尚未保存的备注")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "人物出现类型" }).textContent).toBe(appearance);
  const add = screen.getByRole("button", { name: "关联章节" });
  expect(add.hasAttribute("disabled")).toBe(true);
  fireEvent.click(add);
  expect(api.novelEntityRefAdd).not.toHaveBeenCalled();
});

it("卷章改名后同时更新引用标签和候选，保留仍有效的选择和备注", async () => {
  render(<RefSection {...props()} />);
  await screen.findByText("旧引用备注");
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "选择关联章节" });
  await waitFor(() => expect(picker.disabled).toBe(false));fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: "第一卷 / 第一章" }));
  fireEvent.change(screen.getByLabelText("引用备注"), { target: { value: "编辑中" } });
  api.novelVolumeList.mockResolvedValue({ volumes: [{ ...volume, title: "新卷名" }] });
  api.novelChapterList.mockResolvedValue({ chapters: [{ ...chapter, title: "新章名" }] });
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [{ ...reference, volumeTitle: "新卷名", chapterTitle: "新章名" }] });
  publish();
  await waitFor(() => expect(api.novelEntityRefList).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("第一卷 / 第一章")).toBeNull();
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>("combobox", { name: "选择关联章节" }).value).toBe("新卷名 / 新章名"));
  expect(screen.getByDisplayValue("编辑中")).toBeTruthy();
  expect(screen.getByRole("button", { name: "关联章节" }).hasAttribute("disabled")).toBe(false);
});

it("其他项目和失败操作不触发读取", async () => {
  render(<RefSection {...props()} />);
  await screen.findByText("旧引用备注");
  vi.useFakeTimers();
  publish("novel.chapter", "p2");
  publish("novel.volume", "p1", "failed");
  act(() => vi.advanceTimersByTime(300));
  expect(api.novelEntityRefList).toHaveBeenCalledTimes(1);
  expect(api.novelChapterList).toHaveBeenCalledTimes(1);
});

it("页面隐藏时暂停读取，恢复后补齐卷章提交", async () => {
  const input = props();
  const view = render(<RefSection {...input} />);
  await screen.findByText("旧引用备注");
  visibility.visible = false;
  view.rerender(<RefSection {...input} />);
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [] });
  publish();
  expect(api.novelEntityRefList).toHaveBeenCalledTimes(1);
  visibility.visible = true;
  view.rerender(<RefSection {...input} />);
  await waitFor(() => expect(api.novelEntityRefList).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("旧引用备注")).toBeNull();
});

it("外部刷新在途时关闭实体，旧失败响应不能污染空详情", async () => {
  const input = props();
  const view = render(<RefSection {...input} />);
  await screen.findByText("旧引用备注");
  let reject!: (error: Error) => void;
  api.novelEntityRefList.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
  publish();
  await waitFor(() => expect(api.novelEntityRefList).toHaveBeenCalledTimes(2));
  view.rerender(<RefSection {...input} entityId={null} />);
  await act(async () => { reject(new Error("旧实体读取失败")); });
  expect(screen.queryByText(/出场记录读取失败/)).toBeNull();
  expect(input.onRefsChange).toHaveBeenLastCalledWith([]);
});
