// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameRequirement, RequirementDetail, RequirementTarget } from "./api";

const api = vi.hoisted(() => ({ listRequirements: vi.fn(), getRequirement: vi.fn(), createRequirement: vi.fn(),
  updateRequirement: vi.fn(), linkRequirement: vi.fn(), unlinkRequirement: vi.fn(), listRequirementTargets: vi.fn() }));
vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), ...api }));
vi.mock("../GameContentDialog", () => ({ default: () => <div>内容设计工作台</div> }));
import GameRequirementsDialog from "./GameRequirementsDialog";
import GameRequirementsEntry from "./GameRequirementsEntry";

const row: GameRequirement = { id: "r1", projectId: "p1", title: "新玩家能完成首场战斗", problem: "玩家找不到攻击入口",
  goal: "不依赖说明也能进入战斗", acceptanceCriteria: ["一分钟内完成攻击", "结果有清晰反馈"], revision: 2,
  createdAt: "2026-12-06T08:00:00Z", updatedAt: "2026-12-06T08:00:00Z" };
const target: RequirementTarget = { id: "t1", kind: "test", title: "首场战斗实测", objectId: "o1", status: "failed", valid: true,
  invalidReason: null, details: [{ label: "实际结果", value: "攻击按钮在小窗口不可见" }, { label: "构建目标", value: "Windows 0.3 RC2" }] };
const detail: RequirementDetail = { requirement: row, readOnly: false, links: [] };
const props = { projectId: "p1", archived: false, onClose: vi.fn(), onSwitchModule: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  api.listRequirements.mockResolvedValue({ requirements: [row], total: 1, readOnly: false });
  api.getRequirement.mockResolvedValue(detail);
  api.createRequirement.mockResolvedValue(detail);
  api.updateRequirement.mockResolvedValue({ ...detail, requirement: { ...row, title: "调整后的目标", revision: 3 } });
  api.listRequirementTargets.mockResolvedValue({ targets: [target], total: 1 });
  api.linkRequirement.mockResolvedValue({ ...detail, links: [{ kind: "test", targetId: target.id, target, createdAt: row.createdAt }] });
  api.unlinkRequirement.mockResolvedValue(detail);
});
afterEach(cleanup);

describe("玩家需求分析", () => {
  it("重试后总数缩小时回到最后有效页，而不是困在没有上一页的空页", async () => {
    const last = { ...row, id: "last", title: "旧末页需求" };
    const surviving = { ...row, id: "remaining", title: "缩减后仍存在的需求" };
    api.listRequirements
      .mockResolvedValueOnce({ requirements: [row], total: 51, readOnly: false })
      .mockResolvedValueOnce({ requirements: [last], total: 51, readOnly: false })
      .mockRejectedValueOnce(new Error("暂时读取失败"))
      .mockResolvedValueOnce({ requirements: [], total: 49, readOnly: false })
      .mockResolvedValueOnce({ requirements: [surviving], total: 49, readOnly: false });
    api.getRequirement.mockImplementation(async (_projectId: string, id: string) => ({
      ...detail, requirement: [row, last, surviving].find((item) => item.id === id) ?? row,
    }));
    render(<GameRequirementsDialog {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
    await screen.findByRole("button", { name: "查看需求：旧末页需求" });
    fireEvent.click(screen.getByRole("button", { name: "刷新需求" }));
    await screen.findByText(/暂时读取失败/);
    fireEvent.click(screen.getByRole("button", { name: "刷新需求" }));
    expect(await screen.findByRole("button", { name: "查看需求：缩减后仍存在的需求" })).toBeTruthy();
    expect(api.listRequirements).toHaveBeenNthCalledWith(5, "p1", 0);
    expect(screen.queryByText(/暂时读取失败/)).toBeNull();
  });


  it("结果区不包住筛选和分页，快捷入口支持详情和选中行之间往返", async () => {
    const pageRows = Array.from({ length: 50 }, (_, index) => ({
      ...row, id: `requirement-${index}`, title: `需求条目 ${index}`,
    }));
    api.listRequirements.mockResolvedValue({ requirements: pageRows, total: 51, readOnly: false });
    api.getRequirement.mockImplementation((_projectId: string, id: string) =>
      Promise.resolve({ ...detail, requirement: pageRows.find((item) => item.id === id)! }));
    render(<GameRequirementsDialog {...props} />);
    const results = await screen.findByRole("group", { name: "本页需求结果" });
    expect(within(results).getAllByRole("button")).toHaveLength(50);
    expect(results.contains(screen.getByRole("textbox", { name: "筛选本页需求" }))).toBe(false);
    expect(results.contains(screen.getByRole("navigation", { name: "玩家需求分页" }))).toBe(false);
    fireEvent.click(within(results).getByRole("button", { name: "查看需求：需求条目 49" }));
    const heading = await screen.findByRole("heading", { name: "需求条目 49" });
    fireEvent.click(screen.getByText("跳到当前需求详情", { selector: "button" }));
    expect(document.activeElement).toBe(heading);
    const returnButton = screen.getByText("返回所选需求", { selector: "button" });
    fireEvent.click(returnButton);
    expect(document.activeElement).toBe(within(results).getByRole("button", { name: "查看需求：需求条目 49" }));

    const filter = screen.getByRole("textbox", { name: "筛选本页需求" });
    fireEvent.change(filter, { target: { value: "需求条目 0" } });
    expect(within(results).queryByRole("button", { name: "查看需求：需求条目 49" })).toBeNull();
    fireEvent.click(returnButton);
    expect(document.activeElement).toBe(filter);
    expect(filter).toHaveProperty("value", "需求条目 0");
    expect(api.getRequirement).toHaveBeenCalledTimes(2);
  });

  it("从首屏入口打开真实空态，并创建结构化需求", async () => {
    api.listRequirements
      .mockResolvedValueOnce({ requirements: [], total: 0, readOnly: false })
      .mockResolvedValueOnce({ requirements: [row], total: 1, readOnly: false });
    render(<GameRequirementsEntry {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "需求分析" }));
    fireEvent.click(await screen.findByRole("button", { name: "创建第一条玩家需求" }));
    fireEvent.change(screen.getByLabelText("需求标题"), { target: { value: "首场战斗" } });
    fireEvent.change(screen.getByLabelText("玩家问题"), { target: { value: "找不到攻击入口" } });
    fireEvent.change(screen.getByLabelText("目标体验"), { target: { value: "独立完成战斗" } });
    fireEvent.change(screen.getByLabelText(/验收标准/), { target: { value: "  一分钟内完成攻击  \n\n结果有清晰反馈" } });
    fireEvent.click(screen.getByRole("button", { name: "创建需求" }));
    await waitFor(() => expect(api.createRequirement).toHaveBeenCalledWith("p1", { title: "首场战斗", problem: "找不到攻击入口",
      goal: "独立完成战斗", acceptanceCriteria: ["一分钟内完成攻击", "结果有清晰反馈"] }));
    expect(await screen.findByRole("button", { name: `查看需求：${row.title}` })).toBeTruthy();
    expect(await screen.findByText("玩家需求已创建，可以继续关联设计与交付依据。")).toBeTruthy();
  });

  it("从第二页新建后加载服务端第一页并选中新需求", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      ...row, id: `first-${index}`, title: `首屏需求 ${index}`,
    }));
    const secondPage = { ...row, id: "second", title: "第二页已有需求" };
    const created = { ...row, id: "created", title: "新添需求" };
    api.listRequirements
      .mockResolvedValueOnce({ requirements: firstPage, total: 51, readOnly: false })
      .mockResolvedValueOnce({ requirements: [secondPage], total: 51, readOnly: false })
      .mockResolvedValueOnce({ requirements: [created, ...firstPage.slice(0, 49)], total: 52, readOnly: false });
    api.getRequirement.mockImplementation(async (_projectId: string, id: string) => ({
      ...detail, requirement: [created, secondPage, ...firstPage].find((item) => item.id === id) ?? row,
    }));
    api.createRequirement.mockResolvedValue({ ...detail, requirement: created });
    render(<GameRequirementsDialog {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
    expect(await screen.findByRole("button", { name: `查看需求：${secondPage.title}` })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("搜索标题、问题或目标"), { target: { value: secondPage.title } });
    fireEvent.click(screen.getByRole("button", { name: "新建玩家需求" }));
    fireEvent.change(screen.getByLabelText("需求标题"), { target: { value: created.title } });
    fireEvent.change(screen.getByLabelText("玩家问题"), { target: { value: created.problem } });
    fireEvent.change(screen.getByLabelText("目标体验"), { target: { value: created.goal } });
    fireEvent.change(screen.getByLabelText(/验收标准/), { target: { value: created.acceptanceCriteria.join("\n") } });
    fireEvent.click(screen.getByRole("button", { name: "创建需求" }));

    await waitFor(() => expect(api.listRequirements).toHaveBeenNthCalledWith(3, "p1", 0));
    const createdRow = await screen.findByRole("button", { name: `查看需求：${created.title}` });
    expect(createdRow.getAttribute("aria-pressed")).toBe("true");
    expect(within(screen.getByRole("navigation", { name: "玩家需求分页" })).getByText("1–50")).toBeTruthy();
    expect(screen.queryByRole("button", { name: `查看需求：${secondPage.title}` })).toBeNull();
  });

  it("新建成功后首页读取失败，重新读取不会重复创建", async () => {
    const created = { ...row, id: "created", title: "已写入的新需求" };
    api.listRequirements
      .mockResolvedValueOnce({ requirements: [], total: 0, readOnly: false })
      .mockRejectedValueOnce(new Error("暂时读取失败"))
      .mockResolvedValueOnce({ requirements: [created], total: 1, readOnly: false });
    api.createRequirement.mockResolvedValue({ ...detail, requirement: created });
    api.getRequirement.mockResolvedValue({ ...detail, requirement: created });
    render(<GameRequirementsDialog {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "创建第一条玩家需求" }));
    fireEvent.change(screen.getByLabelText("需求标题"), { target: { value: created.title } });
    fireEvent.change(screen.getByLabelText("玩家问题"), { target: { value: created.problem } });
    fireEvent.change(screen.getByLabelText("目标体验"), { target: { value: created.goal } });
    fireEvent.change(screen.getByLabelText(/验收标准/), { target: { value: created.acceptanceCriteria.join("\n") } });
    fireEvent.click(screen.getByRole("button", { name: "创建需求" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("暂时读取失败");
    expect(screen.queryByRole("button", { name: "创建需求" })).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "重新读取" }));
    expect((await screen.findByRole("button", { name: `查看需求：${created.title}` })).getAttribute("aria-pressed")).toBe("true");
    expect(api.createRequirement).toHaveBeenCalledTimes(1);
    expect(api.listRequirements).toHaveBeenNthCalledWith(3, "p1", 0);
  });

  it("显式选择测试记录后关联，保留失败状态并直接显示所属构建", async () => {
    render(<GameRequirementsDialog {...props} />);
    await screen.findByRole("button", { name: "编辑需求" });
    fireEvent.click(screen.getByRole("button", { name: "选择测试结果" }));
    const picker = await screen.findByRole("dialog", { name: "选择测试结果" });
    const radio = await within(picker).findByRole("radio", { name: /首场战斗实测/ });
    const confirm = within(picker).getByRole("button", { name: "关联所选记录" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(api.linkRequirement).not.toHaveBeenCalled();
    fireEvent.click(radio); fireEvent.click(confirm);
    await waitFor(() => expect(api.linkRequirement).toHaveBeenCalledWith("p1", "r1", "test", "t1"));
    expect(await screen.findByText("构建目标：Windows 0.3 RC2")).toBeTruthy();
    expect(screen.getByText("测试失败")).toBeTruthy();
    expect(screen.getByText(/关联测试存在失败结果/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "首场战斗实测" }));
    const content = screen.getByRole("dialog", { name: "关联内容" });
    expect(within(content).getByText("攻击按钮在小窗口不可见")).toBeTruthy();
    expect(within(content).getByText("Windows 0.3 RC2")).toBeTruthy();
  });

  it.each([49, 0])("关联来源末页重试后总数变为 %i，先校正页码再展示结果", async (total) => {
    const surviving = { ...target, id: "still-available", title: "首页仍存在的测试" };
    const corrected = { targets: total ? [surviving] : [], total };
    let finish!: (result: typeof corrected) => void;
    const pending = new Promise<typeof corrected>((resolve) => { finish = resolve; });
    api.listRequirementTargets
      .mockResolvedValueOnce({ targets: [target], total: 51 })
      .mockRejectedValueOnce(new Error("候选末页读取失败"))
      .mockResolvedValueOnce({ targets: [], total })
      .mockReturnValueOnce(pending);

    render(<GameRequirementsDialog {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "选择测试结果" }));
    const picker = within(await screen.findByRole("dialog", { name: "选择测试结果" }));
    fireEvent.click(await picker.findByRole("button", { name: "下一页" }));
    expect(await picker.findByText("候选末页读取失败")).toBeTruthy();
    fireEvent.click(picker.getByRole("button", { name: "重新读取" }));
    await waitFor(() => expect(api.listRequirementTargets.mock.calls.map((args) => args[2]))
      .toEqual([0, 50, 50, 0]));
    expect(picker.getByText("正在读取可关联记录…")).toBeTruthy();
    expect(picker.queryByText(/暂无可选/)).toBeNull();

    await act(async () => finish(corrected));
    if (total) {
      expect(await picker.findByRole("radio", { name: /首页仍存在的测试/ })).toBeTruthy();
      expect(picker.queryByText(/暂无可选/)).toBeNull();
    } else {
      expect(await picker.findByText(/暂无可选/)).toBeTruthy();
    }
    expect(picker.queryByRole("button", { name: "上一页" })).toBeNull();
    expect(picker.getByRole<HTMLButtonElement>("button", { name: "关联所选记录" }).disabled).toBe(true);
    expect(api.createRequirement).not.toHaveBeenCalled();
    expect(api.linkRequirement).not.toHaveBeenCalled();
    fireEvent.click(picker.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("heading", { name: row.title })).toBeTruthy();
  });

  it("发行关联行直接显示最终版本和发行渠道，点开可读产物详情", async () => {
    const receipt: RequirementTarget = { ...target, id: "receipt1", kind: "release_receipt", title: "渠道实发确认", status: "released",
      details: [{ label: "发行版本", value: "v0.3.0" }, { label: "发行渠道", value: "Steam" }, { label: "产物", value: "sha256:abcdef" }] };
    api.getRequirement.mockResolvedValue({ ...detail, links: [{ kind: receipt.kind, targetId: receipt.id, target: receipt }] });
    render(<GameRequirementsDialog {...props} />);
    expect(await screen.findByText("发行版本：v0.3.0")).toBeTruthy();
    expect(screen.getByText("发行渠道：Steam")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "渠道实发确认" }));
    expect(within(screen.getByRole("dialog", { name: "关联内容" })).getByText("sha256:abcdef")).toBeTruthy();
  });

  it("保存编辑使用当前需求 revision，失败时保留本地输入", async () => {
    api.updateRequirement.mockRejectedValueOnce(new Error("需求已由其他人修改，请重新读取"));
    render(<GameRequirementsDialog {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑需求" }));
    fireEvent.change(screen.getByLabelText("需求标题"), { target: { value: "调整后的目标" } });
    fireEvent.click(screen.getByRole("button", { name: "保存需求" }));
    expect(await screen.findByText("需求已由其他人修改，请重新读取")).toBeTruthy();
    expect((screen.getByLabelText("需求标题") as HTMLInputElement).value).toBe("调整后的目标");
    expect(api.updateRequirement).toHaveBeenCalledWith("p1", "r1", 2, expect.objectContaining({ title: "调整后的目标" }));
  });

  it("归档项目可打开需求与关联内容，所有写操作隐藏", async () => {
    api.getRequirement.mockResolvedValue({ ...detail, readOnly: true, links: [{ kind: "test", targetId: target.id, target }] });
    render(<GameRequirementsDialog {...props} archived />);
    expect(await screen.findByText("构建目标：Windows 0.3 RC2")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新建玩家需求" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑需求" })).toBeNull();
    expect(screen.queryByRole("button", { name: /选择测试结果|解除关联/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "首场战斗实测" }));
    expect(screen.getByRole("dialog", { name: "关联内容" })).toBeTruthy();
  });

  it("切换项目 A→B→A 后，忽略第一次 A 的迟到列表和详情", async () => {
    const interim = { ...row, projectId: "p2", title: "项目 B 的需求" };
    const latest = { ...row, title: "重新进入 A 后的需求" };
    const stale = { ...row, title: "第一次 A 的迟到需求" };
    type Page = { requirements: GameRequirement[]; total: number; readOnly: boolean };
    const page = (requirement: GameRequirement): Page => ({ requirements: [requirement], total: 1, readOnly: false });
    let finishList!: (value: Page) => void;
    let finishDetail!: (value: RequirementDetail) => void;
    const lateList = new Promise<Page>((resolve) => { finishList = resolve; });
    const lateDetail = new Promise<RequirementDetail>((resolve) => { finishDetail = resolve; });
    api.listRequirements
      .mockResolvedValueOnce(page(row)).mockReturnValueOnce(lateList)
      .mockResolvedValueOnce(page(interim)).mockResolvedValueOnce(page(latest));
    api.getRequirement
      .mockResolvedValueOnce(detail).mockReturnValueOnce(lateDetail)
      .mockResolvedValueOnce({ ...detail, requirement: interim })
      .mockResolvedValueOnce({ ...detail, requirement: latest });

    const view = render(<GameRequirementsDialog {...props} />);
    await screen.findByRole("heading", { name: row.title });
    fireEvent.click(screen.getByRole("button", { name: "刷新需求" }));
    await waitFor(() => expect(api.listRequirements).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.getRequirement).toHaveBeenCalledTimes(2));

    view.rerender(<GameRequirementsDialog {...props} projectId="p2" />);
    await screen.findByRole("heading", { name: interim.title });
    view.rerender(<GameRequirementsDialog {...props} />);
    await screen.findByRole("heading", { name: latest.title });
    await act(async () => {
      finishList(page(stale));
      finishDetail({ ...detail, requirement: stale });
    });

    expect(screen.getByRole("button", { name: `查看需求：${latest.title}` })).toBeTruthy();
    expect(screen.getByRole("heading", { name: latest.title })).toBeTruthy();
    expect(screen.queryByText(stale.title)).toBeNull();
    expect(api.listRequirements.mock.calls.map(([id]) => id)).toEqual(["p1", "p1", "p2", "p1"]);
    expect(api.getRequirement.mock.calls.map(([id, requirementId]) => [id, requirementId])).toEqual([
      ["p1", row.id], ["p1", row.id], ["p2", row.id], ["p1", row.id],
    ]);
  });

  it("同一项目在选择关联时归档，关闭选择器而不退出需求详情", async () => {
    const view = render(<GameRequirementsDialog {...props} />);
    const opener = await screen.findByRole("button", { name: "选择测试结果" });
    opener.focus();
    fireEvent.click(opener);
    const picker = await screen.findByRole("dialog", { name: "选择测试结果" });
    expect(await within(picker).findByText(target.title)).toBeTruthy();
    await waitFor(() => expect(picker.contains(document.activeElement)).toBe(true));

    view.rerender(<GameRequirementsDialog {...props} archived />);
    expect(screen.queryByRole("dialog", { name: "选择测试结果" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: row.title }));
    expect(screen.getByText(/项目已归档或停止运营/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "选择测试结果" })).toBeNull();
    expect(api.linkRequirement).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();

    view.rerender(<GameRequirementsDialog {...props} />);
    expect(screen.getByRole("button", { name: "选择测试结果" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "选择测试结果" })).toBeNull();
  });

  it("未有关联记录时能进入真实创建路径", async () => {
    api.listRequirementTargets.mockResolvedValue({ targets: [], total: 0 });
    render(<GameRequirementsDialog {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "选择制作事项" }));
    const picker = await screen.findByRole("dialog", { name: "选择制作事项" });
    fireEvent.click(await within(picker).findByRole("button", { name: "前往创建记录" }));
    expect(props.onSwitchModule).toHaveBeenCalledWith("items");
    expect(props.onClose).toHaveBeenCalled();
  });
});
