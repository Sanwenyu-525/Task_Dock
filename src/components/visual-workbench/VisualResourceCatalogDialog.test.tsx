/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import VisualResourceCatalogDialog from "./VisualResourceCatalogDialog";

const api = vi.hoisted(() => ({
  collabVisualResourcesList: vi.fn(),
  collabVisualResourceGet: vi.fn(),
}));
vi.mock("../../lib/collabResources", () => api);
vi.mock("../collab/editors/GraphPreview", () => ({
  default: ({ sourceContent }: { sourceContent: string }) => <output data-testid="catalog-graph-source">{sourceContent}</output>,
}));

const template = {
  id: "bug-diagnosis", name: "故障诊断", description: "故障排查流程",
  kind: "template", version: "1.0.0", tags: ["bug"], compatibleKinds: ["flowchart"],
};

beforeEach(() => {
  vi.resetAllMocks();
  api.collabVisualResourcesList.mockResolvedValue([template]);
  api.collabVisualResourceGet.mockResolvedValue({
    ...template, contentSha256: "catalog-test-sha256", content: { kind: "flowchart" },
  });
});
afterEach(cleanup);

it("浏览真实目录返回的摘要并读取选中资源的固定版本", async () => {
  render(<VisualResourceCatalogDialog onClose={() => {}} />);
  await screen.findByRole("button", { name: /故障诊断/ });
  expect(api.collabVisualResourcesList).toHaveBeenCalledWith({ kind: "template", scope: "builtin" });
  fireEvent.change(screen.getByRole("textbox", { name: "搜索资源" }), { target: { value: "nope" } });
  expect(screen.getByText("没有匹配的资源。")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "搜索资源" }), { target: { value: "BUG" } });
  fireEvent.click(screen.getByRole("button", { name: /故障诊断/ }));
  expect(await screen.findByText("catalog-test-sha256")).toBeTruthy();
  expect((await screen.findByTestId("catalog-graph-source")).textContent).toBe(JSON.stringify({ kind: "flowchart" }));
  expect(api.collabVisualResourceGet).toHaveBeenCalledWith("bug-diagnosis", "1.0.0");
});

it("读取失败有明确提示，重试不修改画布", async () => {
  api.collabVisualResourcesList.mockRejectedValueOnce(new Error("offline"));
  render(<VisualResourceCatalogDialog onClose={() => {}} />);
  expect((await screen.findByRole("alert")).textContent).toContain("无法读取资源");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByRole("button", { name: /故障诊断/ })).toBeTruthy();
  expect(api.collabVisualResourceGet).not.toHaveBeenCalled();
});

it("真实样式预览固定资源版本，组件包目录未发布时明确告知", async () => {
  const style = { ...template, kind: "style_preset", id: "blueprint", name: "蓝图", status: "active", compatibleKinds: ["flowchart"] };
  api.collabVisualResourcesList.mockImplementation(({ kind }) => Promise.resolve(kind === "style_preset" ? [style] : []));
  api.collabVisualResourceGet.mockResolvedValue({ ...style, content: {} });
  render(<VisualResourceCatalogDialog onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "样式库" }));
  fireEvent.click(await screen.findByRole("button", { name: /蓝图/ }));
  const preview = await screen.findByRole("region", { name: "样式效果预览" });
  const graph = JSON.parse(within(preview).getByTestId("catalog-graph-source").textContent ?? "{}");
  expect(graph.stylePreset).toEqual({ id: "blueprint", version: "1.0.0" });
  expect(graph.nodes.length).toBeGreaterThan(1);
  fireEvent.click(screen.getByRole("button", { name: "组件包" }));
  expect(await screen.findByText("目前未提供组件包。")).toBeTruthy();
});

it("提示词配方展示并复制全部字段，包含输出契约与质量检查", async () => {
  const recipe = { ...template, id: "qa-recipe", name: "验收配方", kind: "prompt_recipe" };
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText: copy } }));
  try {
    api.collabVisualResourcesList.mockImplementation(({ kind }) => Promise.resolve(kind === "prompt_recipe" ? [recipe] : []));
    api.collabVisualResourceGet.mockResolvedValue({
      ...recipe, content: { goal: "说明目标", systemInstructions: "保持事实", userPromptTemplate: "描述 {{context}}",
        outputContract: { format: "json" }, qualityChecklist: ["校验版本"], forbiddenBehaviors: ["不得伪造"] },
    });
    render(<VisualResourceCatalogDialog onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "提示词配方" }));
    fireEvent.click(await screen.findByRole("button", { name: /验收配方/ }));
    expect(await screen.findByText("保持事实")).toBeTruthy();
    expect(screen.getByText("描述 {{context}}")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制完整配方" }));
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(copy).toHaveBeenCalledWith(expect.stringContaining('## 输出契约\n{\n  "format": "json"\n}'));
    expect(copy).toHaveBeenCalledWith(expect.stringContaining("不得伪造"));
  } finally {
    vi.unstubAllGlobals();
  }
});
