// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";
import { FIXTURE_TIME, lifecycleItem } from "./lifecycleFixtures.testHelpers";
import { AppError } from "../../../../lib/errors";
import type { LifecycleDetail } from "../../../../lib/developmentLifecycle";

const service = vi.hoisted(() => ({ write: vi.fn(), read: vi.fn(), context: vi.fn(), wire: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleTaskSource: service.context,
}));
vi.mock("../../../../lib/errors", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/errors")>(),
  invokeCommand: service.wire,
}));

const feature = () => ({
  item: { ...lifecycleItem("feature","f1","真实功能"), actions: [{id:"review",enabled:true}] },
  description: "原始描述", relations: [], relationsTruncated: false,
  fields: { kind: "feature", acceptanceCriteria: "测试说明", milestoneId: null, milestones: [] },
} satisfies LifecycleDetail);

function show(detail: LifecycleDetail, readOnly = false, onSource = vi.fn()) {
  const reload = vi.fn();
  render(<LifecycleObjectDetail detail={detail} onChanged={reload} readOnly={readOnly} onClose={vi.fn()} onSelect={vi.fn()} onSource={onSource} />);
  return reload;
}

beforeEach(() => {
  vi.resetAllMocks();
  service.wire.mockImplementation((command, payload) => {
    if (command === "development_lifecycle_write_item") return service.write(payload.target, payload.expectedRevision, payload.action);
    if (command === "development_lifecycle_object") return service.read(payload.request.ref);
    if (command === "development_lifecycle_feature_designs") {
      return Promise.resolve({ items: [], total: 0, page: 1, pageSize: 10, truncated: false });
    }
    throw new Error("Unexpected IPC: " + command);
  });
});
afterEach(cleanup);
describe("研发统一详情", () => {
  it("功能的 review 状态不能当作研发方案审阅，质量入口传递完整功能引用", () => {
    const detail = feature();
    const inspect = vi.fn();
    render(<LifecycleObjectDetail detail={detail} onChanged={vi.fn()} readOnly={false}
      onClose={vi.fn()} onSelect={vi.fn()} onInspectQuality={inspect} />);
    expect(screen.queryByRole("button", { name: "审阅方案" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看质量与验收" }));
    expect(inspect).toHaveBeenCalledWith(detail.item.ref);
  });
  it("已完成功能不能直接改写验收标准，保留输入供重开后保存", () => {
    const value = feature();
    value.item.nativeStatus.value = "completed";
    show(value);
    fireEvent.click(screen.getByRole("button", { name: "编辑功能" }));
    const dialog = within(screen.getByRole("dialog", { name: "编辑功能" }));
    expect(dialog.getByText(/最新验收必须全部通过/)).toBeTruthy();
    fireEvent.change(dialog.getByRole("textbox", { name: "验收标准" }), { target: { value: "新增条件" } });
    expect(dialog.getByRole("alert").textContent).toContain("未完成状态");
    expect((dialog.getByRole("button", { name: "确认" }) as HTMLButtonElement).disabled).toBe(true);
    expect(service.write).not.toHaveBeenCalled();
  });
  it("提交 Feature 的已变字段和 revision，冲突后保留输入并读取新 revision", async () => {
    const value = feature();
    const reload = show(value);
    service.write.mockRejectedValueOnce(new AppError("功能已变化", {code: "CONFLICT"})).mockResolvedValueOnce(undefined);
    service.read.mockResolvedValue({ ...value, description: "他人修改了描述", item: { ...value.item, nativeRevision: 4 } });
    fireEvent.click(screen.getByRole("button", {name:"编辑功能"}));
    const dialog = screen.getByRole("dialog",{name:"编辑功能"});
    fireEvent.change(within(dialog).getByRole("textbox",{name:"标题"}),{target:{value:"本地标题"}});
    fireEvent.click(within(dialog).getByRole("button",{name:"确认"}));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("功能已变化");
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button",{name:"读取最新版本并保留输入"}));
    await act(async () => {});
    expect((within(dialog).getByRole("textbox",{name:"标题"}) as HTMLInputElement).value).toBe("本地标题");
    expect((within(dialog).getByRole("textbox",{name:"描述"}) as HTMLTextAreaElement).value).toBe("他人修改了描述");
    fireEvent.click(within(dialog).getByRole("button",{name:"确认"}));
    await act(async () => {});
    expect(service.write).toHaveBeenLastCalledWith(value.item.ref,4,{kind:"feature",patch:expect.objectContaining({title:"本地标题",description:undefined})});
    expect(reload).toHaveBeenCalledOnce();
  });
  it.each([false, true])("功能可前往原规划，归档标记为 %s 时仍保留正确的编辑权限", (archived) => {
    const navigate = vi.fn();
    show(feature(), archived, navigate);
    expect(screen.getByText("测试说明")).toBeTruthy();
    expect(Boolean(screen.queryByRole("button", {name:"编辑功能"}))).toBe(!archived);
    fireEvent.click(screen.getByRole("button", {name:"前往功能规划"}));
    expect(navigate).toHaveBeenCalledOnce();
    expect(service.write).not.toHaveBeenCalled();
  });
  it("归档任务显示只读来源；读取失败可重试，不进入可写抽屉", async () => {
    const item = { ...lifecycleItem("task", "archived-task", "归档任务"), archived: true };
    const task = {
      id: item.ref.id, title: item.title, description: "历史记录", priority: 2, status: "pending" as const,
      category: "", tags: [], due_at: null, remind_at: null, advance_minutes: 0, recurrence: null,
      created_at: FIXTURE_TIME, updated_at: FIXTURE_TIME, completed_at: null, linked_agents: 1,
    };
    const detail: LifecycleDetail = { ...feature(), item, fields: { kind: "task", writableSource: true, task } };
    service.read.mockResolvedValue(detail);
    service.context.mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce({
      scope: item.ref, task, agents: [{ source_id: "source", source_name: "Codex", session_external_id: "session", title: "关联的执行记录" }],
    });
    const navigate = vi.fn();
    show(detail, true, navigate);
    expect(screen.queryByRole("button", { name: "完成任务" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑任务" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看任务来源与 Agent 记录（只读）" }));
    const dialog = within(screen.getByRole("dialog", { name: "任务来源（只读）" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("读取失败");
    fireEvent.click(dialog.getByRole("button", { name: "重试读取" }));
    expect(await dialog.findByText(/关联的执行记录/)).toBeTruthy();
    expect(service.read).not.toHaveBeenCalled();
    expect(service.context).toHaveBeenCalledWith(item.ref);
    expect(navigate).not.toHaveBeenCalled();
    expect(service.write).not.toHaveBeenCalled();
  });
  it("冲突刷新不能把同一 ID 的另一计划当作当前来源", async () => {
    const value = feature();
    show(value);
    service.write.mockRejectedValueOnce(new AppError("版本冲突", { code: "CONFLICT" }));
    service.read.mockResolvedValue({
      ...value, item: { ...value.item, ref: { ...value.item.ref, planningProjectId: "another-plan" } },
    });
    fireEvent.click(screen.getByRole("button", { name: "编辑功能" }));
    const dialog = within(screen.getByRole("dialog", { name: "编辑功能" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "标题" }), { target: { value: "保留草稿" } });
    fireEvent.click(dialog.getByRole("button", { name: "确认" }));
    await dialog.findByText("版本冲突");
    fireEvent.click(dialog.getByRole("button", { name: "读取最新版本并保留输入" }));
    await dialog.findByText("工作项范围已变化");
    expect((dialog.getByRole("textbox", { name: "标题" }) as HTMLInputElement).value).toBe("保留草稿");
    expect((dialog.getByRole("button", { name: "确认" }) as HTMLButtonElement).disabled).toBe(true);
    expect(service.write).toHaveBeenCalledOnce();
  });
  it("任务只提交完成目标态，不直接改变卡片，也不伪造 doing", async () => {
    const item={...lifecycleItem("task","t1","真实任务"), actions:[{id:"completed",enabled:true}]};
    const navigate = vi.fn();
    show({ ...feature(), item, fields:{kind:"task",writableSource:true,task:{
      id:"t1",title:"真实任务",description:"",priority:2,status:"pending",category:"",tags:[],due_at:null,
      remind_at:null,advance_minutes:0,recurrence:null,created_at:FIXTURE_TIME,updated_at:FIXTURE_TIME,
      completed_at:null,linked_agents:0,next_remind_at:null,
    }}}, false, navigate);
    fireEvent.click(screen.getByRole("button", { name: "打开任务来源与 Agent 记录" }));
    expect(navigate).toHaveBeenCalledOnce();
    service.write.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole("button",{name:"完成任务"}));
    expect(service.write).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog",{name:"完成任务"})).getByRole("button",{name:"确认"}));
    await act(async () => {});
    expect(service.write).toHaveBeenCalledWith(item.ref,FIXTURE_TIME,{kind:"taskStatus",status:"completed"});
  });
});


function taskDetail(repeating = false): LifecycleDetail {
  const item = { ...lifecycleItem("task", "task-id", "共享任务"), dueAt: FIXTURE_TIME,
    actions: [{ id: repeating ? "completeOccurrence" : "completed", enabled: true }] };
  return { ...feature(), item, description: "共享说明", fields: { kind: "task", writableSource: true, task: {
    id: item.ref.id, title: item.title, description: "共享说明", priority: 2, status: "pending", category: "", tags: [],
    due_at: item.dueAt, remind_at: FIXTURE_TIME, advance_minutes: 5, created_at: FIXTURE_TIME,
    recurrence: repeating ? { id: "r", freq: "daily", interval: 1, by_weekday: [], by_monthday: null, until: null, anchor: FIXTURE_TIME } : null,
    updated_at: FIXTURE_TIME, completed_at: null, linked_agents: 0,
  } } };
}

function editor(name = "编辑任务") {
  fireEvent.click(screen.getByRole("button", { name }));
  return within(screen.getByRole("dialog", { name }));
}

describe("全局 Task 的生命周期详情与 IPC 边界", () => {
  it.each([[undefined, "未读取"], [2, "2"]] as const)("只显示项目会话计数 %s，不回退到全局计数", (projectAgentCount, expected) => {
    const detail = taskDetail();
    if (detail.fields?.kind !== "task") throw new Error("task fixture required");
    detail.fields = { ...detail.fields, projectAgentCount, task: { ...detail.fields.task, linked_agents: 99 } };
    show(detail);
    expect(screen.getByText("本项目关联 Agent 会话").nextElementSibling?.textContent).toBe(expected);
  });

  it("完成当前期次只提交一次；确认结果前不发布变更，也不把卡片改为完成", async () => {
    const detail = taskDetail(true);
    const changed = show(detail);
    let finish!: () => void;
    service.write.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const dialog = editor("完成当前期次");
    expect(service.wire).not.toHaveBeenCalled();
    const confirm = dialog.getByRole("button", { name: "确认" });
    fireEvent.click(confirm); fireEvent.click(confirm);
    expect(service.wire).toHaveBeenCalledExactlyOnceWith("development_lifecycle_write_item", {
      target: detail.item.ref, expectedRevision: FIXTURE_TIME, action: { kind: "taskStatus", status: "completed" },
    });
    expect(changed).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", {name: "重新打开任务"})).toBeNull();
    await act(async () => { finish(); });
    expect(changed).toHaveBeenCalledOnce();
    expect(screen.getByRole("button",{name:"完成当前期次"})).toBeTruthy();
  });

  it("重复任务当前期次已变化时，即使仍是待办也不能沿用旧确认", async () => {
    const detail = taskDetail(true);
    const changed = show(detail);
    service.write.mockRejectedValueOnce(new AppError("版本冲突", {code:"CONFLICT"}));
    service.read.mockResolvedValue({ ...detail, item: { ...detail.item, nativeRevision: "later", dueAt: "2026-12-06T12:00:00Z" } });
    const dialog = editor("完成当前期次");
    fireEvent.click(dialog.getByRole("button",{name:"确认"}));
    fireEvent.click(await dialog.findByRole("button",{name:"读取最新版本并保留输入"}));
    await dialog.findByText(/任务状态或期次已更新/);
    expect((dialog.getByRole("button",{name:"确认"}) as HTMLButtonElement).disabled).toBe(true);
    expect(service.write).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([true, false])("重复规则切换后不沿用旧确认（原本重复：%s）", async (wasRecurring) => {
    const original = taskDetail(wasRecurring);
    const changed = show(original);
    const refreshed = taskDetail(!wasRecurring);
    service.write.mockRejectedValueOnce(new AppError("版本冲突", { code: "CONFLICT" }));
    service.read.mockResolvedValue({ ...refreshed, item: { ...refreshed.item, nativeRevision: "changed-rule" } });
    const dialog = editor(wasRecurring ? "完成当前期次" : "完成任务");
    fireEvent.click(dialog.getByRole("button", { name: "确认" }));
    fireEvent.click(await dialog.findByRole("button", { name: "读取最新版本并保留输入" }));
    await dialog.findByText(/任务状态或期次已更新/);
    const confirm = dialog.getByRole("button", { name: "确认" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(service.write).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
  });

  it("没有领域操作时，不提供状态确认入口", () => {
    const value = taskDetail(true);
    show({...value, item: {...value.item, actions: []}});
    expect(screen.queryByRole("button",{name:"完成当前期次"})).toBeNull();
  });

  it("真实写入命令只传已修改字段，截止时间按当前时区转换，不覆盖提醒和重复规则", async () => {
    const detail = taskDetail(true);
    const changed = show(detail);
    const dialog = editor();
    fireEvent.change(dialog.getByLabelText("标题"), {target:{value:"修改后的任务"}});
    fireEvent.change(dialog.getByLabelText("描述"), {target:{value:"修改后的描述"}});
    fireEvent.click(dialog.getByRole("combobox",{name:"优先级"}));
    fireEvent.click(screen.getByRole("option",{name:"P3"}));
    fireEvent.change(dialog.getByLabelText("截止时间"), {target:{value:"2026-12-10T10:15"}});
    fireEvent.click(dialog.getByRole("button",{name:"确认"}));
    await act(async () => {});
    expect(service.wire).toHaveBeenCalledExactlyOnceWith("development_lifecycle_write_item", {
      target:detail.item.ref, expectedRevision:FIXTURE_TIME,
      action:{kind:"task",patch:{title:"修改后的任务", description:"修改后的描述",priority:3,due_at:new Date(2026,11,10,10,15).toISOString()}},
    });
    expect(changed).toHaveBeenCalledOnce();
  });

  it("清除截止时间写入 null；失败时保留输入，不触发详情刷新", async () => {
    const detail = taskDetail();
    const changed = show(detail);
    service.write.mockRejectedValueOnce(new Error("未写入数据库"));
    const dialog = editor();
    fireEvent.change(dialog.getByLabelText("截止时间"), {target:{value:""}});
    fireEvent.click(dialog.getByRole("button",{name:"确认"}));
    await dialog.findByText("未写入数据库");
    expect(service.write).toHaveBeenCalledWith(detail.item.ref,FIXTURE_TIME,{kind:"task",patch:expect.objectContaining({due_at:null})});
    expect((dialog.getByLabelText("截止时间") as HTMLInputElement).value).toBe("");
    expect(changed).not.toHaveBeenCalled();
  });

  it("Task 冲突后保留本地改动与清空操作，仅合并未改字段，再用新 revision 提交", async () => {
    const detail = taskDetail();
    show(detail);
    service.write.mockRejectedValueOnce(new AppError("任务已变化",{code:"CONFLICT"}));
    service.read.mockResolvedValue({...detail, description:"权威描述",item:{...detail.item,title:"远端标题",nativeRevision:"new-rev"}});
    const dialog = editor();
    fireEvent.change(dialog.getByLabelText("标题"), {target:{value:"本地标题"}});
    fireEvent.change(dialog.getByLabelText("截止时间"), {target:{value:""}});
    fireEvent.click(dialog.getByRole("button",{name:"确认"}));
    fireEvent.click(await dialog.findByRole("button",{name:"读取最新版本并保留输入"}));
    await dialog.findByDisplayValue("权威描述");
    expect((dialog.getByLabelText("标题") as HTMLInputElement).value).toBe("本地标题");
    expect((dialog.getByLabelText("截止时间") as HTMLInputElement).value).toBe("");
    fireEvent.click(dialog.getByRole("button",{name:"确认"}));
    await act(async () => {});
    expect(service.write).toHaveBeenLastCalledWith(detail.item.ref,"new-rev",{kind:"task",patch:{title:"本地标题",due_at:null,description:undefined,priority:undefined}});
  });
});
describe("Task 的日期和详情身份", () => {
  it("美国东部春季跳时不存在的 02:30 不能悄悄保存为 03:30", () => {
    vi.stubEnv("TZ","America/New_York");
    try {
      expect(new Date(2026,2,8,2,30).getHours()).toBe(3);
      show(taskDetail());
      const dialog = editor();
      fireEvent.change(dialog.getByLabelText("截止时间"),{target:{value:"2026-03-08T02:30"}});
      expect(dialog.getByRole("alert").textContent).toContain("本地时区不存在");
      expect((dialog.getByRole("button",{name:"确认"}) as HTMLButtonElement).disabled).toBe(true);
      expect(service.write).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  it("同一全局 Task 换到另一个同名计划后不保留旧编辑器，旧写入回执不刷新新详情", async () => {
    const detail = taskDetail();
    const changed = vi.fn();
    const props = {onChanged:changed, readOnly:false, onClose:vi.fn(), onSelect:vi.fn()};
    const view = render(<LifecycleObjectDetail detail={detail} {...props}/>);
    let finish!: () => void;
    service.write.mockReturnValue(new Promise<void>(resolve => {finish = resolve;}));
    const dialog = editor();
    fireEvent.change(dialog.getByLabelText("标题"),{target:{value:"A计划的输入"}});
    fireEvent.click(dialog.getByRole("button",{name:"确认"}));
    const next = {...detail,item:{...detail.item,ref:{...detail.item.ref,planningProjectId:"plan-b"}}};
    view.rerender(<LifecycleObjectDetail detail={next} {...props}/>);
    expect(screen.queryByRole("dialog",{name:"编辑任务"})).toBeNull();
    const other = editor();
    expect((other.getByLabelText("标题") as HTMLInputElement).value).toBe(detail.item.title);
    await act(async () => { finish(); });
    expect(changed).not.toHaveBeenCalled();
    expect(service.write).toHaveBeenCalledTimes(1);
  });
  it("已关闭详情的归档 Agent 读取迟到，不能重新打开或替换其他项目详情", async () => {
    const detail = taskDetail();
    const props = {onChanged:vi.fn(), readOnly:true, onClose:vi.fn(), onSelect:vi.fn()};
    const view = render(<LifecycleObjectDetail detail={detail} {...props}/>);
    let finish!: (value: unknown) => void;
    service.context.mockReturnValue(new Promise(resolve => {finish = resolve;}));
    fireEvent.click(screen.getByRole("button",{name:"查看任务来源与 Agent 记录（只读）"}));
    const other = {...detail,item:{...detail.item, title:"新项目的任务", ref:{...detail.item.ref,workspaceProjectId:"b"}}};
    view.rerender(<LifecycleObjectDetail detail={other} {...props}/>);
    expect(service.context).toHaveBeenCalledExactlyOnceWith(detail.item.ref);
    await act(async () => {finish({scope: detail.item.ref,task: detail.fields?.kind === "task" ? detail.fields.task : null,agents:[]});});
    expect(screen.queryByRole("dialog",{name:"任务来源（只读）"})).toBeNull();
    expect(screen.getByRole("dialog",{name:"新项目的任务"})).toBeTruthy();
  });
});
