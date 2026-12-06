/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillFileNode, SkillFileQuery } from "../../../lib/contracts/models/capability-workspace";
import type { SkillRow } from "./types";

const api = vi.hoisted(() => ({
  capabilitySkillDocument: vi.fn(), capabilitySkillFiles: vi.fn(), capabilitySkillFileContent: vi.fn(),
  capabilitySkillDelete: vi.fn(), capabilitySkillSaveDocument: vi.fn(), capabilitySkillSetEnabled: vi.fn(),
}));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn() }));
vi.mock("../../../lib/bridge", () => api);
vi.mock("../../../lib/clipboard", () => clipboard);

import SkillDetailPane from "./SkillDetailPane";

const row: SkillRow = {
  id: "s1", name: "周报整理", description: "整理工作记录", sourceKind: "discovered",
  sourcePath: "C:/fixtures/skills/report", scope: "global", projectId: null, workspaceId: null,
  agentId: null, enabled: true, riskLevel: "low", riskNotes: [], version: "1.0", formatOk: true,
  missing: false, nameConflict: false, updatedAt: "2026-12-06T00:00:00Z",
};

function node(relativePath: string, category: SkillFileNode["category"] = "other"): SkillFileNode {
  return { relativePath, name: relativePath.split("/").pop()!, isDir: false, sizeBytes: 80,
    modifiedAt: null, category, childCount: 0 };
}

function page(query: SkillFileQuery, nodes: SkillFileNode[], hasMore = false) {
  const offset = query.offset ?? 0;
  return { installationId: query.installationId, relativeDir: query.relativeDir ?? "", nodes,
    total: offset + nodes.length + Number(hasMore), offset, limit: query.limit ?? 50, hasMore };
}

function content(relativePath: string, text: string, kind = "markdown") {
  return { installationId: row.id, relativePath, kind, language: "", mime: "text/plain",
    sizeBytes: text.length, modifiedAt: null, content: text, truncated: false, reason: "" };
}

function renderDetail(body: string) {
  api.capabilitySkillDocument.mockResolvedValue({ installationId: row.id, name: row.name, body,
    rawContent: body, frontmatter: "", frontmatterFields: [], parseError: "" });
  render(<SkillDetailPane row={row} active onRowChanged={vi.fn()} />);
}

beforeEach(() => {
  vi.resetAllMocks();
  api.capabilitySkillFiles.mockImplementation(async (query: SkillFileQuery) => page(query,
    query.relativeDir === "prompts" ? [node("prompts/role.txt", "prompt")]
      : query.relativeDir === "templates" ? [node("templates/report.md")] : []));
  api.capabilitySkillFileContent.mockImplementation(async (_id: string, path: string) =>
    path === "prompts/role.txt" ? content(path, "你是一个助手", "text") : content(path, "# 周报样式"));
});
afterEach(cleanup);

describe("SkillDetailPane 使用指南与预览", () => {
  it("从已安装文档恢复旧多行简介，并把真实内容回填给当前列表项", async () => {
    const body = "# 设计指南\r\n\r\n正文";
    const frontmatter = "name: guide\r\ndescription: >-\r\n  检查已有页面，\r\n  核对设计约束。\r\nversion: 1";
    api.capabilitySkillDocument.mockResolvedValue({ installationId: row.id, body, frontmatter,
      frontmatterFields: [{ key: "description", value: ">-" }], rawContent: frontmatter + body, parseError: "" });
    const resolved = vi.fn();
    render(<SkillDetailPane row={{ ...row, description: ">-" }} active onRowChanged={vi.fn()} onResolvedDescription={resolved} />);
    expect(await screen.findByText("检查已有页面， 核对设计约束。")).toBeTruthy();
    await waitFor(() => expect(resolved).toHaveBeenCalledWith(row.id, "检查已有页面， 核对设计约束。"));
    expect(screen.queryByText(">-")).toBeNull();
  });
  it("首屏展示输入、步骤和产出，预览提示词后可复制并返回原步骤", async () => {
    renderDetail([
      "## 准备材料", "本周工作记录", "## 使用步骤",
      "1. 使用[起草提示词](prompts/role.txt)归类。", "2. 对照[周报模板](templates/report.md)核对。",
      "## 预期产出", "一份含风险和计划的周报",
    ].join("\n"));
    expect(await screen.findByText("本周工作记录")).toBeTruthy();
    expect(screen.getByText("一份含风险和计划的周报")).toBeTruthy();
    expect(api.capabilitySkillFileContent).not.toHaveBeenCalled();
    const step = await screen.findByRole("button", { name: /预览起草提示词/ });
    fireEvent.click(step);
    expect(await screen.findByText("你是一个助手")).toBeTruthy();
    expect(api.capabilitySkillFileContent).toHaveBeenCalledWith("s1", "prompts/role.txt");
    const back = screen.getByRole("button", { name: "返回使用指南" });
    expect(document.activeElement).toBe(back);
    clipboard.copyText.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "复制提示词" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "复制失败，请手动选择文本复制");
    fireEvent.click(screen.getByRole("button", { name: "复制提示词" }));
    expect(await screen.findByRole("button", { name: "已复制" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(clipboard.copyText.mock.calls).toEqual([["你是一个助手"], ["你是一个助手"]]);
    fireEvent.click(back);
    expect(document.activeElement).toBe(step);
    expect(screen.getByRole("button", { name: /预览周报模板/ })).toBeTruthy();
  });

  it("按安装目录分页核对引用，包外同名文件和预期产物保持普通文本", async () => {
    api.capabilitySkillFiles.mockImplementation(async (query: SkillFileQuery) => {
      if (query.relativeDir === "output") return page(query, []);
      return query.offset === 0 ? page(query, [node("templates/example.md")], true)
        : page(query, [node("templates/brief.md")]);
    });
    renderDetail("## 使用步骤\n1. 读取[正式模板](templates/brief.md)。\n2. 保存[草稿](output/brief.md)。");
    expect(await screen.findByRole("button", { name: /预览正式模板/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /预览草稿/ })).toBeNull();
    expect(screen.getByText("保存草稿。")).toBeTruthy();
    expect(api.capabilitySkillFiles).toHaveBeenCalledWith(expect.objectContaining({ relativeDir: "templates", offset: 1, limit: 100 }));
    expect(api.capabilitySkillFileContent).not.toHaveBeenCalled();
  });

  it("原文中的包内引用可直接预览，越界引用保持不可点击", async () => {
    api.capabilitySkillFileContent.mockImplementation(async (_id: string, path: string) =>
      content(path, path === "SKILL.md" ? "查看[模板](templates/report.md)和[越界文件](../other.md)。" : "# 周报样式"));
    renderDetail("# 周报整理");
    fireEvent.click(await screen.findByRole("button", { name: "查看说明原文" }));
    expect(await screen.findByText("越界文件")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "越界文件" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "模板" }));
    expect(await screen.findByRole("heading", { name: "周报样式" })).toBeTruthy();
    expect(api.capabilitySkillFileContent).toHaveBeenCalledWith("s1", "templates/report.md");
    expect(api.capabilitySkillFileContent).not.toHaveBeenCalledWith("s1", "../other.md");
  });

  it("编号步骤展开所用文件后，能预览该步作者提到的模板", async () => {
    renderDetail("## How to Use This Skill\n### Step 1: Draft\n先预览[周报模板](templates/report.md)确认栏目。");
    const summary = (await screen.findByText("Step 1: Draft")).closest("summary")!;
    const details = summary.closest("details")!;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    fireEvent.click(await within(details).findByRole("button", { name: /预览周报模板/ }));
    expect(await screen.findByRole("heading", { name: "周报样式" })).toBeTruthy();
    expect(api.capabilitySkillFileContent).toHaveBeenCalledWith("s1", "templates/report.md");
  });

  it("按场景定位步骤或原文清单，返回保留用户选中的起点", async () => {
    const body = [
      "## Quick Reference", "Check the contrast of your primary action.",
      "## How to Use This Skill",
      "| Scenario | Trigger Examples | Start From |", "|---|---|---|",
      "| New page | Build a dashboard | Step 1 |", "| Review UI | Audit the page | Quick Reference checklist above |",
      "### Step 1: Gather requirements", "Extract information from the request:", "- **Audience**: Who will use it?",
      "### Step 2: Generate a report (REQUIRED)", "Run the report command.",
      "1. Returns a report with recommendations",
    ].join("\n");
    api.capabilitySkillFileContent.mockResolvedValue(content("SKILL.md", body));
    renderDetail(body);
    const jump = await screen.findByRole("button", { name: "Step 1" });
    fireEvent.click(jump);
    const step = screen.getByText("Step 1: Gather requirements").closest("summary")!;
    expect(step.closest("details")?.open).toBe(true);
    expect(document.activeElement).toBe(step);
    const scenario = screen.getByRole("combobox", { name: "选择要做的任务" });
    fireEvent.click(scenario);
    fireEvent.click(screen.getByRole("option", { name: /Review UI/ }));
    const checklist = screen.getByRole("button", { name: "Quick Reference checklist above" });
    expect(screen.queryByRole("heading", { name: "预期产出" })).toBeNull();
    fireEvent.click(checklist);
    expect(await screen.findByRole("heading", { name: "Quick Reference" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "How to Use This Skill" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看完整说明" }));
    expect(screen.getByRole("heading", { name: "How to Use This Skill" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回使用指南" }));
    expect(document.activeElement).toBe(checklist);
    expect(scenario.textContent).toContain("Review UI");
  });

  it.each([false, true])("展开步骤才核对数据表，重名时保留作者说明（重名=%s）", async duplicate => {
    api.capabilitySkillFiles.mockImplementation(async (query: SkillFileQuery) => {
      const dir = query.relativeDir ?? "";
      const dirs = duplicate ? ["data", "archive"] : ["data"];
      return page(query, dir ? [node(dir + "/rules.csv")] : dirs.map(name => ({ ...node(name), isDir: true })));
    });
    renderDetail("## Workflow\n### Step 1: Match a style\nRead rules from `rules.csv` to choose a style.");
    const summary = (await screen.findByText("Step 1: Match a style")).closest("summary")!;
    expect(api.capabilitySkillFiles).not.toHaveBeenCalled();
    fireEvent.click(summary);
    // jsdom 没有浏览器的异步 toggle 通知。
    fireEvent(summary.closest("details")!, new Event("toggle"));
    expect(await screen.findByText("这一步读取的数据")).toBeTruthy();
    if (duplicate) {
      await vi.waitFor(() => expect(api.capabilitySkillFiles).toHaveBeenCalledWith(expect.objectContaining({ relativeDir: "archive" })));
      expect(screen.queryByRole("button", { name: /预览rules.csv/ })).toBeNull();
    } else {
      const table = await screen.findByRole("button", { name: /预览rules.csv.*data\/rules.csv/ });
      fireEvent.click(table);
      expect(await screen.findByText("data/rules.csv")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "返回使用指南" }));
      expect(document.activeElement).toBe(table);
    }
  });

  it("场景入口能展开并聚焦折叠在后面的第六步", async () => {
    const steps = Array.from({ length: 6 }, (_, i) => `### Step ${i + 1}: Stage ${i + 1}\nRead the note.`);
    renderDetail(["## Workflow", "| Scenario | Start From |", "|---|---|",
      "| Last check | Step 6 |", ...steps].join("\n"));
    const rest = (await screen.findByText("还有 1 项")).closest("details")!;
    expect(rest.open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Step 6" }));
    expect(rest.open).toBe(true);
    const last = within(rest).getByText("Step 6: Stage 6").closest("summary")!;
    expect(last.closest("details")?.open).toBe(true);
    expect(document.activeElement).toBe(last);
  });
});
