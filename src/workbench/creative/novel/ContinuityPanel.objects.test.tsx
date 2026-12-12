/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { props, finding, snapshot } from "./continuityCliFixtures";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
const api = vi.hoisted(() => ({ novelChapterList: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(), novelStoryThreadSnapshot: vi.fn(), novelWorldviewGet: vi.fn(), novelContinuitySnapshot: vi.fn(), novelContinuityRun: vi.fn(), novelContinuityFindingUpdate: vi.fn(), novelContinuityFindingDelete: vi.fn(), novelContinuityFindingDeletePreview: vi.fn() }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import { ContinuityPanel } from "./ContinuityPanel";

const threadData = () => ({ threads: [{ id: "t1", projectId: "p1", title: "当前线索名称" }],
  links: [{ id: "link1", projectId: "p1", threadId: "t1", invalid: true }], statusHistory: [], warnings: [] });
const timelineData = () => ({ events: [{ id: "ev1", projectId: "p1", title: "当前事件" }],
  relations: [{ id: "rel1", projectId: "p1", fromEventId: "ev1", toEventId: "ev1" }],
  presentations: [{ id: "pres1", projectId: "p1", eventId: "ev1" }], eventLinks: [] });
beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "ch1", projectId: "p1", title: "第一章" }] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "sc1", projectId: "p1", chapterId: "ch1", title: "当前场景" }], links: [] });
  api.novelTimelineSnapshot.mockResolvedValue(timelineData());
  api.novelStoryThreadSnapshot.mockResolvedValue(threadData());
  api.novelWorldviewGet.mockResolvedValue({ entry: { id: "place-1", projectId: "p1", name: "当前地点名称" } });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()], 7));
  api.novelContinuityFindingUpdate.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

it.each([
  ["thread", "t1", "打开线索", { moduleId: "threads", threadId: "t1" }],
  ["thread_link", "link1", "打开线索关联", { moduleId: "threads", threadLinkId: "link1" }],
  ["timeline_event", "ev1", "打开时间线事件", { moduleId: "timeline", eventId: "ev1" }],
  ["timeline_relation", "rel1", "打开时间关系", { moduleId: "timeline", relationId: "rel1" }],
  ["presentation", "pres1", "打开事件呈现", { moduleId: "timeline", presentationId: "pres1" }],
  ["scene", "sc1", "打开场景", { moduleId: "scenePlanning", sceneId: "sc1" }],
  ["worldview", "place-1", "打开世界观条目", { moduleId: "worldview", entryId: "place-1" }],
] as const)("从 %s 发现目标和独立证据打开精确原对象并返回同一问题", async (refType, refId, label, target) => {
  const original = finding({ targetType: refType, targetId: refId, targetLabel: "检查时的名称",
    evidence: [{ ...finding().evidence[0], refType, refId, label: "检查时的证据名称", excerpt: "旧证据原文仍需对照。" }] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([original], 7));
  const p = props({ navigateTo: vi.fn() });
  render(<ContinuityPanel {...p} />);
  const primary = await screen.findByRole("region", { name: "发现目标" });
  const primaryButton = await within(primary).findByRole("button", { name: label });
  expect(primaryButton.dataset.refType).toBe(refType); expect(primaryButton.dataset.refId).toBe(refId);
  fireEvent.click(primaryButton);
  const evidence = screen.getByRole("article", { name: "证据 检查时的证据名称" });
  fireEvent.click(within(evidence).getByRole("button", { name: label }));
  expect(p.navigateTo).toHaveBeenNthCalledWith(1, { ...target, returnTo: { moduleId: "continuity", findingId: original.id } });
  expect(p.navigateTo).toHaveBeenNthCalledWith(2, { ...target, returnTo: { moduleId: "continuity", findingId: original.id } });
  expect(within(evidence).getByText("旧证据原文仍需对照。")).toBeTruthy();
  await waitFor(() => expect(api.novelTimelineSnapshot).toHaveBeenCalledTimes(1));
  expect(api.novelStoryThreadSnapshot).toHaveBeenCalledTimes(1);
  if (refType === "scene") expect(within(evidence).getByRole("button", { name: "打开正文：第一章" })).toBeTruthy();
  if (refType === "worldview") expect(api.novelWorldviewGet).toHaveBeenCalledExactlyOnceWith(refId);
  else expect(api.novelWorldviewGet).not.toHaveBeenCalled();
});

it("倒置区间按起止角色展示登记原值，整份详情只有一个入口返回对应事件", async () => {
  const item = { ...finding().evidence[0], refType: "timeline_event", refId: "ev1", label: "当时的事件名称" };
  const start = "2026-06-12T00:30:00+08:00";
  const end = "2026-06-11T14:30:00Z";
  const original = finding({ ruleId: "timeline.interval_end_before_start", ruleVersion: 2, targetType: item.refType, targetId: item.refId,
    evidence: [{ ...item, id: "end", role: "interval_end", excerpt: end }, { ...item, id: "start", role: "interval_start", excerpt: start }] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([original]));
  const p = props({ navigateTo: vi.fn() });
  render(<ContinuityPanel {...p} />);
  const card = within(await screen.findByRole("article", { name: `证据 ${item.label}` }));
  expect(card.getAllByRole("group").map(row => row.getAttribute("aria-label"))).toEqual(["开始时间", "结束时间"]);
  expect(within(card.getByRole("group", { name: "开始时间" })).getByText(start)).toBeTruthy();
  expect(within(card.getByRole("group", { name: "结束时间" })).getByText(end)).toBeTruthy();
  const button = await card.findByRole("button", { name: "打开时间线事件" });
  expect(screen.getAllByRole("button", { name: "打开时间线事件" })).toEqual([button]);
  fireEvent.click(button);
  expect(p.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "timeline", eventId: item.refId, returnTo: { moduleId: "continuity", findingId: original.id } });
});

it("残缺区间保留已有起点和无角色摘录，事件被删除时仍能核对", async () => {
  const item = { ...finding().evidence[0], refType: "timeline_event", refId: "deleted-event", label: "已删除事件" };
  const original = finding({ ruleId: "timeline.interval_end_before_start", ruleVersion: 2, targetType: item.refType, targetId: item.refId,
    evidence: [{ ...item, id: "start", role: "interval_start", excerpt: "2026-09" }, { ...item, id: "unknown", role: "", excerpt: "旧摘录 原样 → 保留" }] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([original]));
  render(<ContinuityPanel {...props({ navigateTo: vi.fn() })} />);
  const card = within(await screen.findByRole("article", { name: `证据 ${item.label}` }));
  expect(within(card.getByRole("group", { name: "开始时间" })).getByText("2026-09")).toBeTruthy();
  expect(within(card.getByRole("group", { name: "原始摘录" })).getByText("旧摘录 原样 → 保留")).toBeTruthy();
  expect(card.queryByRole("group", { name: "结束时间" })).toBeNull();
  await card.findByText("原对象已不存在或不属于当前项目。");
  expect(screen.queryByRole("button", { name: "打开时间线事件" })).toBeNull();
});

it("只开放仍在本项目的地点，外部删除后保留旧证据并撤下入口", async () => {
  const item = finding().evidence[0];
  const original = finding({ evidence: [
    { ...item, refType: "worldview", refId: "place-1", label: "本项目地点", excerpt: "保留本项目的历史地点" },
    { ...item, id: "foreign-evidence", refType: "worldview", refId: "place-2", label: "旧外部引用" },
  ] });
  api.novelContinuitySnapshot.mockImplementation(async () => snapshot([original], 7));
  api.novelWorldviewGet.mockImplementation((id: string) => Promise.resolve({
    entry: { id, projectId: id === "place-1" ? "p1" : "p2", name: "同名地点" },
  }));
  render(<ContinuityPanel {...props({ navigateTo: vi.fn() })} />);
  const local = await screen.findByRole("article", { name: "证据 本项目地点" });
  const foreign = screen.getByRole("article", { name: "证据 旧外部引用" });
  await within(local).findByRole("button", { name: "打开世界观条目" });
  await within(foreign).findByText("原对象已不存在或不属于当前项目。");
  expect(within(foreign).queryByRole("button", { name: "打开世界观条目" })).toBeNull();

  api.novelWorldviewGet.mockRejectedValue({ code: "NOT_FOUND", message: "资源不存在" });
  act(() => useAgentOperationsStore.setState({ recent: [{ id: "place-deleted", resourceKind: "novel.worldview", projectId: "p1", status: "committed" } as never] }));
  await within(local).findByText("原对象已不存在或不属于当前项目。");
  expect(within(local).getByText("保留本项目的历史地点")).toBeTruthy();
  expect(within(local).queryByRole("button", { name: "打开世界观条目" })).toBeNull();
});

it("失效或外项目引用保留历史证据，不按相同标题替代对象", async () => {
  api.novelStoryThreadSnapshot.mockResolvedValue({ ...threadData(), threads: [{ id: "missing", projectId: "other", title: "检查时的名称" }] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ targetId: "missing", targetLabel: "检查时的名称",
    evidence: [{ ...finding().evidence[0], refId: "not-found", label: "检查时的名称", excerpt: "保留的历史证据" }] })], 7));
  render(<ContinuityPanel {...props({ navigateTo: vi.fn() })} />);
  const primary = await screen.findByRole("region", { name: "发现目标" });
  await within(primary).findByText("原对象已不存在或不属于当前项目。");
  expect(screen.queryByRole("button", { name: "打开线索" })).toBeNull();
  expect(screen.getByText("保留的历史证据")).toBeTruthy();
});

it("时间线读取失败只停用该组入口，线索仍可操作且证据不消失", async () => {
  api.novelTimelineSnapshot.mockRejectedValue(new Error("时间线暂时离线"));
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ evidence: [
    finding().evidence[0], { ...finding().evidence[0], id: "event-evidence", refType: "timeline_event", refId: "ev1", label: "事件证据", excerpt: "检查时事件摘录" },
  ] })], 7));
  render(<ContinuityPanel {...props({ navigateTo: vi.fn() })} />);
  await within(await screen.findByRole("region", { name: "发现目标" })).findByRole("button", { name: "打开线索" });
  const evidence = screen.getByRole("article", { name: "证据 事件证据" });
  await within(evidence).findByText(/原对象读取失败：时间线暂时离线/);
  expect(within(evidence).queryByRole("button", { name: "打开时间线事件" })).toBeNull();
  expect(within(evidence).getByText("检查时事件摘录")).toBeTruthy();
});

it("目标被外部删除后刷新引用，保留问题和原因而禁用过时入口", async () => {
  const p = props({ navigateTo: vi.fn() });
  render(<ContinuityPanel {...p} />);
  const primary = await screen.findByRole("region", { name: "发现目标" });
  await within(primary).findByRole("button", { name: "打开线索" });
  fireEvent.change(screen.getByLabelText(/处理原因/), { target: { value: "正在核对的原因" } });
  api.novelStoryThreadSnapshot.mockResolvedValue({ threads: [], links: [], statusHistory: [], warnings: [] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()], 7));
  act(() => useAgentOperationsStore.setState({ recent: [{ id: "thread-deleted", resourceKind: "novel.story_thread", projectId: "p1", status: "committed" } as never] }));
  await waitFor(() => expect(api.novelStoryThreadSnapshot).toHaveBeenCalledTimes(2));
  await within(primary).findByText("原对象已不存在或不属于当前项目。");
  expect(within(primary).queryByRole("button", { name: "打开线索" })).toBeNull();
  expect((screen.getByLabelText(/处理原因/) as HTMLTextAreaElement).value).toBe("正在核对的原因");
  expect(screen.getByRole("heading", { name: finding().title })).toBeTruthy();
});

it("写入进行中禁用原对象入口，不绕过已有写会话", async () => {
  let finish!: (value: { ok: true }) => void;
  api.novelContinuityFindingUpdate.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const p = props({ navigateTo: vi.fn() });
  render(<ContinuityPanel {...p} />);
  const primary = await screen.findByRole("region", { name: "发现目标" });
  const button = await within(primary).findByRole<HTMLButtonElement>("button", { name: "打开线索" });
  fireEvent.change(screen.getByLabelText(/处理原因/), { target: { value: "确认问题" } });
  fireEvent.click(screen.getByRole("button", { name: "接受" }));
  expect(button.disabled).toBe(true); fireEvent.click(button);
  expect(p.navigateTo).not.toHaveBeenCalled();
  await act(async () => finish({ ok: true }));
});

it("旧项目快照晚到不会替换新项目的对象路由", async () => {
  let finishOld!: (value: ReturnType<typeof threadData>) => void;
  api.novelStoryThreadSnapshot.mockImplementation((projectId: string) => projectId === "p1"
    ? new Promise(resolve => { finishOld = resolve; })
    : Promise.resolve({ ...threadData(), threads: [{ id: "t2", projectId: "p2", title: "新项目线索" }] }));
  api.novelContinuitySnapshot.mockImplementation((projectId: string) => Promise.resolve(snapshot([finding({
    id: `finding-${projectId}`, projectId, targetId: projectId === "p1" ? "t1" : "t2", evidence: [],
  })], 7)));
  const p = props({ navigateTo: vi.fn() });
  const view = render(<ContinuityPanel {...p} />);
  await waitFor(() => expect(api.novelStoryThreadSnapshot).toHaveBeenCalledWith("p1"));
  view.rerender(<ContinuityPanel {...p} projectId="p2" />);
  const primary = await screen.findByRole("region", { name: "发现目标" });
  await within(primary).findByRole("button", { name: "打开线索" });
  await act(async () => finishOld(threadData()));
  fireEvent.click(within(screen.getByRole("region", { name: "发现目标" })).getByRole("button", { name: "打开线索" }));
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "threads", threadId: "t2", returnTo: { moduleId: "continuity", findingId: "finding-p2" } });
});

it.each([["before", "早于"], ["after", "晚于"]])("硬约束 %s 按角色区分同名事件，三个入口各自返回同一问题", async (direction, label) => {
  const event = { ...finding().evidence[0], refType: "timeline_event", label: "归城" };
  const from = { ...event, id: "from", refId: "ev1", role: "from_event", excerpt: "2026-06-12T00:30:00+08:00" };
  const to = { ...event, id: "to", refId: "ev2", role: "to_event", excerpt: "2026-06-11T16:30:00Z" };
  const relation = { ...event, id: "rel", refType: "timeline_relation", refId: "rel1", label: "硬约束关系", role: "relation", excerpt: direction };
  const original = finding({ ruleId: "timeline.hard_order_violation", ruleVersion: 2, targetType: to.refType, targetId: to.refId,
    targetLabel: to.label, evidence: [to, relation, from] });
  api.novelTimelineSnapshot.mockResolvedValue({ ...timelineData(),
    events: [from, to].map(item => ({ id: item.refId, projectId: "p1", title: "现在的名称" })),
    relations: [{ id: relation.refId, projectId: "p1", fromEventId: from.refId, toEventId: to.refId }] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([original]));
  const p = props({ navigateTo: vi.fn() });
  render(<ContinuityPanel {...p} />);
  const card = within(await screen.findByRole("article", { name: "硬性顺序证据" }));
  expect(card.getByText(`起点事件必须${label}终点事件`)).toBeTruthy();
  const returnTo = { moduleId: "continuity", findingId: original.id };
  fireEvent.click(await card.findByRole("button", { name: "打开时间关系" }));
  expect(p.navigateTo).toHaveBeenLastCalledWith({ moduleId: "timeline", relationId: relation.refId, returnTo });
  for (const [role, item] of [["起点事件", from], ["终点事件", to]] as const) {
    const group = within(card.getByRole("group", { name: role }));
    expect(group.getByText(`${role} · 归城`)).toBeTruthy();
    expect(group.getByText("开始时间")).toBeTruthy();
    expect(group.getByText(item.excerpt)).toBeTruthy();
    fireEvent.click(group.getByRole("button", { name: "打开时间线事件" }));
    expect(p.navigateTo).toHaveBeenLastCalledWith({ moduleId: "timeline", eventId: item.refId, returnTo });
  }
  expect(screen.getAllByRole("button", { name: "打开时间线事件" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "打开时间关系" })).toHaveLength(1);
});
