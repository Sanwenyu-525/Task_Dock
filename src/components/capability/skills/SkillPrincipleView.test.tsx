/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSkillPrincipleGuide } from "./skillPrincipleGuide";
import SkillPrincipleView from "./SkillPrincipleView";

const api = vi.hoisted(() => ({ capabilitySkillFileContent: vi.fn() }));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn() }));
vi.mock("../../../lib/bridge", () => api);
vi.mock("../../../lib/clipboard", () => clipboard);

const root = buildSkillPrincipleGuide([
  "# Design book", "## Page or app screen", "- **A page** is read.", "- **An app screen** uses `references/app.md`.",
  "## House rules", "| Rule | Instead |", "| --- | --- |", "| 网页标题最多两行 | 先删词，再改变宽度。 |",
  "## Laws of the craft", "**Type**", "- 用少数几档字号区分内容。",
  "## Special cases", "**Review of an existing page.**",
  "1. **Record the before.** 保存现状。", "2. **A review stops here.** 对照 `references/review.md` 核实问题。",
  "3. **Apply changes.** 调整现有组件，复测原有功能。",
  "", "**品牌例外** 保留已有品牌元素。", "", "## More exceptions", "**图标例外** 沿用现有图标。",
].join("\r\n"))!;
const app = [
  "# App screens", "## 2.7 The check", "对照这个界面检查。", "1. 数据是否对齐？", "2. 零和缺失能分清吗？",
  "## 13. House rules for app screens", "| Allowed on app screens | Limit |", "| --- | --- |",
  "| 表格可以使用行线 | 仅用于区分同类数据。 |", "", "| Banned | Instead |", "| --- | --- |",
  "| 禁止虚构指标 | 从明细计算合计。 |",
].join("\r\n");
const paths = new Set(["references/app.md", "references/review.md"]);
const onOpen = vi.fn();
function setup(index = paths) {
  render(<SkillPrincipleView guide={root} installationId="local" skillName="Design book"
    index={{ paths: index, failed: false }} onOpen={onOpen} />);
}
const file = { kind: "markdown", content: app, truncated: false };
beforeEach(() => { vi.resetAllMocks(); api.capabilitySkillFileContent.mockResolvedValue(file); });
afterEach(cleanup);

describe("原则型 Skill 的已有页面任务", () => {
  it("首屏匹配对象和规则，审查到作者的停止点，选择修改才展开其余步骤", async () => {
    setup();
    expect(screen.getByRole("button", { name: "展示型网页" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "展示型网页" }).closest(".ui-horizontal-tabs")).toBeNull();
    expect(screen.getByRole("button", { name: "适用例外" }).closest(".ui-horizontal-tabs")).toBeNull();
    expect(screen.getByText("网页标题最多两行")).toBeTruthy();
    expect(screen.queryByText("Apply changes.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "references/review.md" }));
    expect(onOpen).toHaveBeenCalledWith("references/review.md", expect.any(HTMLButtonElement));
    fireEvent.click(screen.getByRole("combobox", { name: "此次任务" }));
    fireEvent.click(screen.getByRole("option", { name: "审查并修改" }));
    expect(screen.getByText("Apply changes.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /把这条原则带入请求.*网页标题最多两行/ }));
    const copy = screen.getByRole("button", { name: "复制页面任务" });
    expect(document.activeElement).toBe(copy);
    clipboard.copyText.mockResolvedValueOnce(true);
    fireEvent.click(copy);
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(clipboard.copyText).toHaveBeenCalledWith(expect.stringMatching(/展示型网页[\s\S]*审查并修改[\s\S]*网页标题最多两行[\s\S]*先删词/));
    expect(api.capabilitySkillFileContent).not.toHaveBeenCalled();
  });
  it("选应用时按需读取该手册，切换至限定条件并查看专用检查原文", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "应用界面" }));
    expect(await screen.findByText("禁止虚构指标")).toBeTruthy();
    expect(screen.queryByText("网页标题最多两行")).toBeNull();
    expect(screen.queryByRole("button", { name: "references/review.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "有条件允许" }));
    expect(screen.getByText("仅用于区分同类数据。")).toBeTruthy();
    const checks = screen.getByText(/审查这个界面时要问什么/);
    fireEvent.click(checks);
    const list = checks.closest("details")!;
    expect(within(list).getByText("零和缺失能分清吗？")).toBeTruthy();
    const source = within(list).getByRole("button", { name: "查看本节原文" });
    fireEvent.click(source);
    expect(onOpen).toHaveBeenCalledWith("references/app.md", source, "2.7 The check");
  });
  it("同源规则共享原文入口，不同章节的例外分别定位到各自出处", () => {
    setup();
    expect(screen.getAllByRole("button", { name: "查看规则原文" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "适用例外" }));
    const brand = screen.getByRole("button", { name: /查看规则原文.*品牌例外/ });
    fireEvent.click(brand);
    expect(onOpen).toHaveBeenCalledWith("SKILL.md", brand, "Special cases");
    const icon = screen.getByRole("button", { name: /查看规则原文.*图标例外/ });
    fireEvent.click(icon);
    expect(onOpen).toHaveBeenCalledWith("SKILL.md", icon, "More exceptions");
  });
  it("手册缺失不借用网页规则，读取错误可重试，迟到响应不能覆盖当前对象", async () => {
    setup(new Set());
    fireEvent.click(screen.getByRole("button", { name: "应用界面" }));
    expect(await screen.findByText("当前安装里找不到这个界面的专用手册。")).toBeTruthy();
    expect(api.capabilitySkillFileContent).not.toHaveBeenCalled();
    expect(screen.queryByText("网页标题最多两行")).toBeNull();
    cleanup();
    let finish!: (f: typeof file) => void;
    api.capabilitySkillFileContent.mockRejectedValueOnce(new Error("failed"))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    setup();
    fireEvent.click(screen.getByRole("button", { name: "应用界面" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    fireEvent.click(screen.getByRole("button", { name: "展示型网页" }));
    await act(async () => finish(file));
    expect(screen.queryByText("禁止虚构指标")).toBeNull();
    expect(screen.getByText("网页标题最多两行")).toBeTruthy();
  });
});
