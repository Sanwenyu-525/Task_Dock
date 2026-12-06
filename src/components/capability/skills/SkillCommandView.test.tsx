/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSkillCommandGuide } from "./skillCommandGuide";
import SkillCommandView from "./SkillCommandView";

const api = vi.hoisted(() => ({ capabilitySkillFileContent: vi.fn() }));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn() }));
vi.mock("../../../lib/bridge", () => api);
vi.mock("../../../lib/clipboard", () => clipboard);

const catalog = buildSkillCommandGuide([
  "| Command | Category | Description | Reference |", "|---|---|---|---|",
  "| layout [target] | Enhance | Fix spacing, rhythm, and visual hierarchy | [layout](reference/layout.md) |",
  "| adapt [target] | Fix | Adapt for different devices and screen sizes | [web](reference/adapt.md) · native: [native](reference/adapt.native.md) |",
  "| critique [target] | Evaluate | UX design review with heuristic scoring | [critique](reference/critique.md) |",
  "| audit [target] | Evaluate | Technical quality checks (a11y, perf, responsive) | [audit](reference/audit.md) · native: [native](reference/audit.native.md) |",
].join("\n"))!;
const paths = new Set(catalog.commands.flatMap(cmd => cmd.references.map(ref => ref.path)));
const manual = (name: string) => [
  "## Generate Report", "### " + name, "评分说明", "## Recommended Actions",
  "Only recommend commands from: $sample layout, $sample adapt.",
].join("\n");
const bodies: Record<string, string> = {
  "reference/critique.md": manual("Design Health Score"),
  "reference/audit.md": manual("Audit Health Score"),
  "reference/audit.native.md": manual("Platform Conformance"),
  "reference/layout.md": "调整间距和层级，保留页面目标。",
  "reference/adapt.md": "Web adaptation.",
  "reference/adapt.native.md": "原生适配指南",
};
const response = (body: string) => ({ kind: "markdown", content: body, truncated: false });
const open = vi.fn();
function setup(available = paths) {
  render(<SkillCommandView catalog={catalog} installationId="one" skillName="sample"
    index={{ paths: available, failed: false }} onOpen={open} />);
}
function choose(label: string, option: RegExp) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(screen.getByRole("option", { name: option }));
}

beforeEach(() => {
  vi.resetAllMocks();
  api.capabilitySkillFileContent.mockImplementation(async (_id: string, path: string) => response(bodies[path]));
});
afterEach(cleanup);

describe("操作目录中的审查与整改", () => {
  it("首屏直接比较同类操作，只读选中的手册", async () => {
    setup();
    const reviews = screen.getByRole("group", { name: "审查已有页面" });
    expect(within(reviews).getByRole("button", { name: /critique.*评设计体验/ }).getAttribute("aria-pressed")).toBe("true");
    expect(within(reviews).getByRole("button", { name: /audit.*查技术质量/ })).toBeTruthy();
    expect(await screen.findByText("设计体验评分")).toBeTruthy();
    expect(api.capabilitySkillFileContent.mock.calls).toEqual([["one", "reference/critique.md"]]);
  });
  it("按发现选择修改操作，复制请求带上审查来源，返回时保留平台和焦点", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /audit.*查技术质量/ }));
    expect(await screen.findByText("技术质量评分")).toBeTruthy();
    choose("操作手册版本", /原生应用/);
    expect(await screen.findByText("平台规范")).toBeTruthy();
    const read = screen.getByRole("button", { name: "查看操作手册" });
    fireEvent.click(read);
    expect(open).toHaveBeenCalledWith("reference/audit.native.md", read);
    choose("按发现选择修改操作", /layout/);
    const title = await screen.findByRole("heading", { name: "layout [target]" });
    expect(document.activeElement).toBe(title);
    fireEvent.click(screen.getByText("在对话中使用"));
    clipboard.copyText.mockResolvedValue(true);
    fireEvent.click(screen.getByRole("button", { name: "复制请求模板" }));
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(clipboard.copyText).toHaveBeenCalledWith(expect.stringMatching(/sample 的 layout.*audit.*审查发现.*原生应用/));
    fireEvent.click(screen.getByRole("button", { name: "返回 audit" }));
    expect(await screen.findByText("平台规范")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "audit [target]" }));
  });
  it("晚返回的手册不会覆盖当前选择，读取失败可原地重试", async () => {
    let finish!: (v: ReturnType<typeof response>) => void;
    api.capabilitySkillFileContent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("failed"));
    setup();
    fireEvent.click(screen.getByRole("button", { name: /audit.*查技术质量/ }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("技术质量评分")).toBeTruthy();
    await act(async () => finish(response(manual("Design Health Score"))));
    expect(screen.queryByText("设计体验评分")).toBeNull();
  });
  it("目标操作也有同一平台变体时直接打开对应手册", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /audit.*查技术质量/ }));
    choose("操作手册版本", /原生应用/);
    await screen.findByText("平台规范");
    choose("按发现选择修改操作", /adapt/);
    expect(await screen.findByText("原生适配指南")).toBeTruthy();
    expect(api.capabilitySkillFileContent).not.toHaveBeenCalledWith("one", "reference/adapt.md");
  });
  it("索引中缺失的手册不会产生打开入口或读取请求", () => {
    setup(new Set());
    expect(screen.getByText("当前安装中没有可预览的操作手册。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看操作手册" })).toBeNull();
    expect(api.capabilitySkillFileContent).not.toHaveBeenCalled();
  });
});
