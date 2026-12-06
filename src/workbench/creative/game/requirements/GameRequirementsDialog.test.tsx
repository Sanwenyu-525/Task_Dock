// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  it("从首屏入口打开真实空态，并创建结构化需求", async () => {
    api.listRequirements.mockResolvedValue({ requirements: [], total: 0, readOnly: false });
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
