/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { ObjectResearchControls, ObjectResearchHistory } from "./ObjectResearchControls";
import type { ObjectResearchKind, ObjectResearchRecord } from "./objectResearchIpc";

const api = vi.hoisted(() => ({ workspaceResourceList: vi.fn(), invoke: vi.fn() }));
vi.mock("../../../lib/bridge", async (original) => ({ ...await original<object>(), workspaceResourceList: api.workspaceResourceList }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));

const note = { id: "note", title: "航道调查", content: "渡口石阶只在退潮时露出。", revision: 2 };
const link = { id: "link", projectId: "book", kind: "note", target: note.id, label: note.title, targetExists: true };
const appliedText = "核对渡口出现的线索。";
const source = { linkId: link.id, noteId: note.id, noteRevision: note.revision, sourceExcerpts: [note.content], appliedText };
const identity = {
  worldview: { kindLabel: "世界观设定", title: "同名渡口", route: { moduleId: "worldview", entryId: "target" } },
  timeline_event: { kindLabel: "时间线事件", title: "潮位变化", route: { moduleId: "timeline", eventId: "target" } },
  scene: { kindLabel: "场景", title: "寻找石阶", route: { moduleId: "scenePlanning", sceneId: "target" } },
} as const;
const kinds = Object.keys(identity) as ObjectResearchKind[];

function record(targetKind: ObjectResearchKind): ObjectResearchRecord {
  return { ...source, id: "saved", targetKind, targetId: "target", targetTitle: identity[targetKind].title,
    targetAvailable: true, noteTitle: note.title, sourceAvailable: true, createdAt: "2026-12-07T04:40:00Z" };
}
async function form() {
  fireEvent.click(screen.getByRole("button", { name: "记录调研来源" }));
  const dialog = screen.getByRole("dialog", { name: "记录调研来源" });
  fireEvent.click(await within(dialog).findByRole("button", { name: note.title }));
  const original = await within(dialog).findByLabelText("笔记原文：" + note.title) as HTMLTextAreaElement;
  fireEvent.focus(original);
  original.setSelectionRange(0, original.value.length);
  fireEvent.select(original);
  fireEvent.click(within(dialog).getByRole("button", { name: "追加选中文字" }));
  fireEvent.change(within(dialog).getByLabelText("摘录或我的结论"), { target: { value: appliedText } });
  return dialog;
}

beforeEach(() => {
  vi.resetAllMocks();
  api.workspaceResourceList.mockResolvedValue({ links: [link], limit: 20, offset: 0, total: 1, hasMore: false });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(kinds)("%s 保存本书笔记的原文与结论，并在当前对象显示成功", async (targetKind) => {
  api.invoke.mockImplementation(async (command) => command === "notes_get" ? note : command === "novel_object_research_list" ? {items:[],hasMore:false} : record(targetKind));
  render(<ObjectResearchControls projectId="book" targetKind={targetKind} targetId="target"
    targetTitle={identity[targetKind].title} disabled={false} onNotice={vi.fn()} />);
  const dialog = await form();
  expect(within(dialog).getByText("关联到" + identity[targetKind].kindLabel + "「" + identity[targetKind].title + "」。")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  expect(await screen.findByText("已保存「航道调查」的调研记录。")).toBeTruthy();
  expect(api.invoke).toHaveBeenLastCalledWith("novel_object_research_save", { projectId: "book", targetKind, targetId: "target", source });
});

it.each(kinds)("整书历史中的 %s 使用稳定 ID 打开对象", async (targetKind) => {
  const navigateTo = vi.fn();
  api.invoke.mockResolvedValue({ items: [record(targetKind)], hasMore: false });
  render(<ObjectResearchHistory projectId="book" targetKind={null} navigateTo={navigateTo} />);
  fireEvent.click(screen.getByRole("button", { name: "本书设定、事件与场景调研" }));
  fireEvent.click(await screen.findByText(identity[targetKind].kindLabel + " · 航道调查"));
  expect(screen.getByDisplayValue(note.content)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "打开原对象" }));
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith(identity[targetKind].route);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([
  [false, "原对象当前不可用，历史已保留。"], [undefined, "原对象状态未核实，历史已保留。"],
] as const)("归档保留回读但禁写，对象状态 %s 和笔记失效后仍查看原文与作者说明", async (targetAvailable, status) => {
  api.invoke.mockResolvedValue({ hasMore: false, items: [{ ...record("scene"), targetAvailable, sourceAvailable: false }] });
  render(<ObjectResearchControls projectId="book" targetKind="scene" targetId="target"
    targetTitle="寻找石阶" disabled onNotice={vi.fn()} />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "记录调研来源" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "调研记录" }));
  fireEvent.click(await screen.findByText("场景 · 航道调查"));
  expect(screen.getByDisplayValue(appliedText)).toBeTruthy();
  expect(screen.getByDisplayValue(note.content)).toBeTruthy();
  expect(screen.getByText(status)).toBeTruthy();
  expect(screen.queryByText(/原对象已删除/)).toBeNull();
  expect(screen.queryByRole("button", { name: "查看当前笔记" })).toBeNull();
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_object_research_list", { projectId: "book", targetKind: "scene", targetId: "target", limit: 12, offset: 0 });
});

it("对象失效或笔记版本变化时显示错误并保留调研说明", async () => {
  api.invoke.mockImplementation(async (command) => {
    if (command === "notes_get") return note;
    throw { code: "CONFLICT", message: "来源笔记版本已变化" };
  });
  render(<ObjectResearchControls projectId="book" targetKind="scene" targetId="target"
    targetTitle="寻找石阶" disabled={false} onNotice={vi.fn()} />);
  const dialog = await form();
  fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  expect(await within(dialog).findByText(/来源笔记版本已变化/)).toBeTruthy();
  expect(within(dialog).getByDisplayValue(appliedText)).toBeTruthy();
});

const researchArgs = () => api.invoke.mock.calls.filter(call => call[0] === "novel_object_research_save");

it("明确支持幂等的宿主未知回执后，关闭查看历史再重开仍能原样重试同ID，动态失效不冒充当前可定位", async () => {
  vi.stubGlobal("crypto", webcrypto);
  let attempts = 0;
  api.invoke.mockImplementation(async command => {
    if (command === "notes_get") return note;
    if (command === "novel_object_research_list") return { items: [], hasMore: false, supportsRequestId: true };
    if (++attempts === 1) throw { code: "TIMEOUT", message: "原调用回执超时" };
    if (attempts === 2) throw { code: "CONFLICT", message: "数据库恢复中，请稍后核对" };
    return { ...record("scene"), targetAvailable: false, sourceAvailable: false };
  });
  const onNotice = vi.fn();
  render(<ObjectResearchControls projectId="book" targetKind="scene" targetId="target" targetTitle="寻找石阶" disabled={false} onNotice={onNotice} />);
  const dialog = await form();
  fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  await screen.findByText(/调研保存结果待确认：原调用回执超时/);
  expect(screen.getByLabelText("摘录或我的结论")).toHaveProperty("value", appliedText);
  expect(screen.getByLabelText("摘录或我的结论")).toHaveProperty("readOnly", true);
  expect(researchArgs()).toHaveLength(1);
  const request = researchArgs()[0][1];
  expect(request).toMatchObject({ projectId: "book", targetKind: "scene", targetId: "target", source, requestId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  fireEvent.click(screen.getByRole("button", { name: "关闭并保留待确认" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "调研保存待确认" }));
  expect(screen.getByLabelText("摘录或我的结论")).toHaveProperty("value", appliedText);
  expect(researchArgs()).toHaveLength(1);
  const retry = screen.getByRole("button", { name: "原样重试保存" });
  fireEvent.click(retry);fireEvent.click(retry);
  await screen.findByText(/数据库恢复中，请稍后核对/);
  expect(researchArgs()).toHaveLength(2);
  expect(researchArgs()[1][1]).toEqual(request);
  fireEvent.click(screen.getByRole("button", { name:"原样重试保存" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(researchArgs()).toHaveLength(3);
  expect(researchArgs()[2][1]).toEqual(request);
  expect(api.invoke.mock.calls.filter(call => call[0] === "notes_get")).toHaveLength(1);
  expect(api.invoke.mock.calls.filter(call => call[0] === "novel_object_research_list")).toHaveLength(3); // initial negotiation plus independent capability checks before both retries
  expect(onNotice).toHaveBeenCalledWith("ok", "调研记录已确认，可查看历史。");
});

it("旧宿主未证明幂等时未知回执只能保留核对，不发二次写请求", async () => {
  api.invoke.mockImplementation(async command => {
    if (command === "notes_get") return note;
    if (command === "novel_object_research_list") return { items: [], hasMore: false };
    throw new Error("响应丢失");
  });
  render(<ObjectResearchControls projectId="book" targetKind="scene" targetId="target" targetTitle="寻找石阶" disabled={false} onNotice={vi.fn()} />);
  const dialog = await form();
  fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  await screen.findByText(/调研保存结果待确认/);
  expect(screen.queryByRole("button", { name: "原样重试保存" })).toBeNull();
  expect(screen.getByLabelText("摘录或我的结论")).toHaveProperty("value", appliedText);
  expect(researchArgs()).toHaveLength(1);
  expect(researchArgs()[0][1]).not.toHaveProperty("requestId");
  fireEvent.click(screen.getByRole("button", { name: "关闭并保留待确认" }));
  fireEvent.click(screen.getByRole("button", { name: "调研保存待确认" }));
  expect(researchArgs()).toHaveLength(1);
  expect(screen.getByText(/当前无法安全重试原请求/)).toBeTruthy();
});

it.each([
  { targetId: "wrong-target" }, { noteId: "wrong-note" }, { noteRevision: 4 }, { linkId: "wrong-link" },
  { appliedText: "错写的记录" }, { sourceExcerpts: ["错写的选区"] }, { id: "" },
])("不匹配真实记录回执不报告成功：%j", async patch => {
  api.invoke.mockImplementation(async command => command === "notes_get" ? note
    : command === "novel_object_research_list" ? { items: [], hasMore: false }
      : { ...record("scene"), ...patch });
  render(<ObjectResearchControls projectId="book" targetKind="scene" targetId="target"
    targetTitle="寻找石阶" disabled={false} onNotice={vi.fn()} />);
  const dialog = await form();
  fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  await screen.findByText(/保存回执与本次提交不一致/);
  expect(screen.queryByText(/已保存「/)).toBeNull();
  expect(screen.getByLabelText("摘录或我的结论")).toHaveProperty("value", appliedText);
  expect(researchArgs()).toHaveLength(1);
});

it("查阅能力期间切换选中对象时，迟回包不能创建原对象记录或关闭新对象", async () => {
  let settle!: (page: { items: []; hasMore: boolean; supportsRequestId: boolean }) => void;
  api.invoke.mockImplementation(async command => command === "notes_get" ? note
    : new Promise(resolve => { settle = resolve; }));
  const p = { projectId:"book", targetKind:"scene" as const, targetId:"target", targetTitle:"寻找石阶", disabled:false, onNotice:vi.fn() };
  const view = render(<ObjectResearchControls {...p} />);
  const dialog = await form();
  fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  view.rerender(<ObjectResearchControls {...p} targetId="another" targetTitle="另一个场景" />);
  await act(async () => settle({ items: [], hasMore:false, supportsRequestId:true }));
  expect(researchArgs()).toHaveLength(0);
  expect(screen.queryByText(/已保存「/)).toBeNull();
  expect(screen.getByRole("button", { name:"记录调研来源" })).toBeTruthy();
});

it("已确认后作者明确新登记相同内容使用新的请求ID，不按文字相似擅自去重", async () => {
  vi.stubGlobal("crypto", webcrypto);
  let records = 0;
  api.invoke.mockImplementation(async command => command === "notes_get" ? note
    : command === "novel_object_research_list" ? { items: [], hasMore: false, supportsRequestId: true }
      : { ...record("scene"), id: "research-" + (++records) });
  render(<ObjectResearchControls projectId="book" targetKind="scene" targetId="target" targetTitle="寻找石阶" disabled={false} onNotice={vi.fn()} />);
  for (let count = 0; count < 2; count += 1) {
    const dialog = await form();
    fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
  const [first, next] = researchArgs();
  expect(researchArgs()).toHaveLength(2);
  expect(first[1]).toMatchObject({ source, requestId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  expect(next[1]).toMatchObject({ source, requestId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  expect(first[1].requestId).not.toBe(next[1].requestId);
});

it.each([false, undefined])("整书研究历史的原对象可用性 %s 不提供跳转但保留历史正文", async targetAvailable => {
  const navigateTo = vi.fn();
  api.invoke.mockResolvedValue({ items: [{ ...record("scene"), targetAvailable }], hasMore: false });
  render(<ObjectResearchHistory projectId="book" targetKind={null} navigateTo={navigateTo} />);
  fireEvent.click(screen.getByRole("button", { name:"本书设定、事件与场景调研" }));
  fireEvent.click(await screen.findByText("场景 · 航道调查"));
  expect(screen.queryByRole("button", { name:"打开原对象" })).toBeNull();
  expect(screen.getByDisplayValue(appliedText)).toBeTruthy();
  expect(navigateTo).not.toHaveBeenCalled();
});
