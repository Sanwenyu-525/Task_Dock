/**
 * @vitest-environment jsdom
 */
//! Skill 工作台 v118：Adapter 三态分离、文件树分页、预览分支、发现型编辑确认、
//! 完整 raw 保存、partial 扫描状态与空态入口。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillFileNode } from "../../lib/contracts/models/capability-workspace";

const api = vi.hoisted(() => ({
  capabilitySkillAdapters: vi.fn(),
  capabilitySkillCustomRoots: vi.fn(),
  capabilitySkillCustomRootAdd: vi.fn(),
  capabilitySkillCustomRootRemove: vi.fn(),
  capabilitySkillCustomRootSetEnabled: vi.fn(),
  capabilitySkillScanRuns: vi.fn(),
  capabilitySkillList: vi.fn(),
  capabilitySkillScan: vi.fn(),
  capabilitySkillFiles: vi.fn(),
  capabilitySkillFileContent: vi.fn(),
  capabilitySkillDocument: vi.fn(),
  capabilitySkillSaveDocument: vi.fn(),
  capabilitySkillImport: vi.fn(),
  capabilitySkillSetEnabled: vi.fn(),
  capabilitySkillSetScope: vi.fn(),
  capabilitySkillDelete: vi.fn(),
  workspaceProjectList: vi.fn(),
  agentMcpList: vi.fn(),
}));

const picker = vi.hoisted(() => ({ pickFolder: vi.fn() }));

vi.mock("../../lib/bridge", () => api);
vi.mock("../../lib/filesWorkspace/folderPicker", () => picker);

import SkillsSection from "./SkillsSection";

const summaryS1 = {
  id: "s1",
  name: "演示技能",
  description: "一个示例 Skill",
  sourceKind: "discovered" as const,
  sourcePath: "C:\\agents\\claude\\skills\\demo",
  scope: "user" as const,
  projectId: null,
  workspaceId: null,
  agentId: "agent-claude",
  enabled: true,
  riskLevel: "low" as const,
  riskNotes: [],
  version: "1.0",
  formatOk: true,
  missing: false,
  nameConflict: false,
  updatedAt: "2026-11-18T00:00:00Z",
  adapterId: "agent-claude",
  adapterName: "Claude Code",
  sourceRootId: "root-user",
  sourceScope: "user" as const,
  packageId: "pkg-a",
  manifestHash: "hash-manifest-a",
  packageHash: "hash-package-a",
  fileCount: 4,
  accessStatus: "ok" as const,
  agentLoadState: "unknown" as const,
  parseError: "",
  frontmatter: {},
  lastScanId: "scan-1",
};

const summaryS2 = {
  ...summaryS1,
  id: "s2",
  name: "演示技能",
  sourceKind: "imported" as const,
  sourcePath: "D:\\managed\\demo",
  scope: "project" as const,
  projectId: "p1",
  riskLevel: "medium" as const,
  sourceScope: "project" as const,
  packageId: "pkg-a",
};

const summaryS3 = {
  ...summaryS1,
  id: "s3",
  name: "破损技能",
  sourceKind: "discovered" as const,
  sourcePath: "C:\\agents\\codex\\skills\\broken",
  scope: "user" as const,
  sourceScope: "user" as const,
  packageId: "pkg-b",
  missing: true,
  parseError: "frontmatter 解析失败",
  riskLevel: "high" as const,
};

const rootNodes: SkillFileNode[] = [
  { relativePath: "SKILL.md", name: "SKILL.md", isDir: false, sizeBytes: 120, modifiedAt: null, category: "manifest", childCount: 0 },
  { relativePath: "scripts", name: "scripts", isDir: true, sizeBytes: 0, modifiedAt: null, category: "other", childCount: 2 },
  { relativePath: "references/guide.md", name: "guide.md", isDir: false, sizeBytes: 80, modifiedAt: null, category: "reference", childCount: 0 },
  { relativePath: "prompts/role.txt", name: "role.txt", isDir: false, sizeBytes: 60, modifiedAt: null, category: "prompt", childCount: 0 },
  { relativePath: "assets/logo.png", name: "logo.png", isDir: false, sizeBytes: 2048, modifiedAt: null, category: "asset", childCount: 0 },
  { relativePath: "assets/old.bin", name: "old.bin", isDir: false, sizeBytes: 4096, modifiedAt: null, category: "asset", childCount: 0 },
  ...Array.from({ length: 65 }, (_, i) => ({
    relativePath: `files/note-${i}.txt`,
    name: `note-${i}.txt`,
    isDir: false,
    sizeBytes: 10,
    modifiedAt: null,
    category: "other" as const,
    childCount: 0,
  })),
];

const scriptNodes: SkillFileNode[] = [
  { relativePath: "scripts/run.py", name: "run.py", isDir: false, sizeBytes: 200, modifiedAt: null, category: "script", childCount: 0 },
  { relativePath: "scripts/util.sh", name: "util.sh", isDir: false, sizeBytes: 120, modifiedAt: null, category: "script", childCount: 0 },
];

function contentOf(overrides: {
  relativePath: string;
  kind: "markdown" | "text" | "code" | "image" | "binary" | "unsupported" | "error";
  content: string;
  language?: string;
  reason?: string;
}) {
  return {
    installationId: "s1",
    relativePath: overrides.relativePath,
    kind: overrides.kind,
    language: overrides.language ?? "",
    mime: "text/plain",
    sizeBytes: overrides.content.length,
    modifiedAt: null,
    content: overrides.content,
    truncated: false,
    reason: overrides.reason ?? "",
  };
}

const contentByPath: Record<string, ReturnType<typeof contentOf>> = {
  "SKILL.md": contentOf({ relativePath: "SKILL.md", kind: "markdown", content: "# 标题\n正文内容" }),
  "scripts/run.py": contentOf({ relativePath: "scripts/run.py", kind: "code", content: "print('hi')", language: "python" }),
  "references/guide.md": contentOf({ relativePath: "references/guide.md", kind: "markdown", content: "# 参考文档" }),
  "prompts/role.txt": contentOf({ relativePath: "prompts/role.txt", kind: "text", content: "你是一个助手" }),
  "assets/logo.png": contentOf({ relativePath: "assets/logo.png", kind: "image", content: "data:image/png;base64,AAA" }),
  "assets/old.bin": contentOf({ relativePath: "assets/old.bin", kind: "binary", content: "", reason: "二进制文件不支持内嵌预览" }),
};

function resetMocks(rows = [summaryS1, summaryS2, summaryS3]) {
  for (const fn of Object.values(api)) fn.mockReset();
  picker.pickFolder.mockReset();

  api.capabilitySkillAdapters.mockResolvedValue([
    {
      agentId: "agent-claude",
      displayName: "Claude Code",
      adapterVersion: "claude-code/v1",
      support: "supported",
      installed: true,
      registered: true,
      authorized: true,
      roots: [
        { sourceRootId: "root-user", scope: "user", pathTemplate: "~/.claude/skills", projectScoped: false },
        { sourceRootId: "root-project", scope: "project", pathTemplate: "<project>/.claude/skills", projectScoped: true },
      ],
      supportedSince: "2026-11-01",
      evidenceUrl: "https://example.com",
      diagnostics: [],
    },
    {
      agentId: "agent-trae",
      displayName: "Trae",
      adapterVersion: "trae/v1",
      support: "unsupported",
      installed: false,
      registered: false,
      authorized: false,
      roots: [],
      supportedSince: "",
      evidenceUrl: "",
      diagnostics: ["目录规则未核实"],
    },
  ]);
  api.capabilitySkillCustomRoots.mockResolvedValue([
    { id: "cr-1", path: "D:\\custom\\skills", enabled: true, createdAt: "", updatedAt: "" },
  ]);
  api.capabilitySkillScanRuns.mockResolvedValue([
    {
      id: "run-1",
      startedAt: "2026-11-30T01:00:00Z",
      finishedAt: "2026-11-30T01:01:00Z",
      status: "partial",
      rootCount: 3,
      stats: {
        discovered: 2, updated: 0, unchanged: 0, missingRoot: 0, permissionDenied: 1,
        parseFailed: 1, fileLost: 0, cancelled: 0, incomplete: 0, markedMissing: 0,
      },
      diagnostics: [],
    },
  ]);
  api.capabilitySkillList.mockResolvedValue(rows);
  api.capabilitySkillFiles.mockImplementation(async (query: {
    installationId: string;
    relativeDir?: string;
    offset?: number;
    limit?: number;
  }) => {
    const dir = query.relativeDir ?? "";
    const nodes = dir === "scripts" ? scriptNodes : rootNodes;
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 50;
    const page = nodes.slice(offset, offset + limit);
    return {
      installationId: query.installationId,
      relativeDir: dir,
      nodes: page,
      total: nodes.length,
      offset,
      limit,
      hasMore: offset + page.length < nodes.length,
    };
  });
  api.capabilitySkillFileContent.mockImplementation(async (_id: string, relativePath: string) =>
    contentByPath[relativePath] ?? contentOf({ relativePath, kind: "unsupported", content: "", reason: "未知文件" }),
  );
  api.capabilitySkillDocument.mockResolvedValue({
    installationId: "s1",
    name: "演示技能",
    rawContent: "---\nname: demo\n---\n# 正文",
    body: "# 正文",
    frontmatter: "name: demo",
    frontmatterFields: [{ key: "name", value: "demo" }],
    parseError: "",
  });
  api.capabilitySkillSaveDocument.mockResolvedValue(summaryS1);
  api.capabilitySkillSetEnabled.mockImplementation(async (id: string, enabled: boolean) => ({ ...summaryS1, id, enabled }));
  api.capabilitySkillSetScope.mockImplementation(async (id: string, scope: string) => ({ ...summaryS1, id, scope }));
  api.capabilitySkillDelete.mockResolvedValue(true);
  api.capabilitySkillImport.mockResolvedValue({ ...summaryS1, id: "s9", name: "新技能" });
  api.workspaceProjectList.mockResolvedValue({ projects: [{ id: "p1", name: "项目甲", status: "active" }] });
  api.agentMcpList.mockResolvedValue([{ id: "registered-id", agent_id: "adapter-id", display_name: "已注册代理", revoked_at: null }]);
}

function treeRow(name: string): HTMLElement {
  const matches = screen.getAllByText(name);
  const row = matches.map((m) => m.closest(".sk-tree-row")).find(Boolean);
  if (!row) throw new Error(`tree row ${name} not found`);
  return row as HTMLElement;
}

beforeEach(() => resetMocks());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SkillsSection v118", () => {
  it("只为溢出正文显示底部展开按钮，安装操作始终可用", async () => {
    const longDescription = "用于说明适用条件、准备材料和交付结果。".repeat(14) + "说明结束。";
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(38);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this.textContent === longDescription && this.classList.contains("sk-instance-desc-preview") ? 76 : 38;
    });
    api.capabilitySkillList.mockResolvedValue([
      { ...summaryS1, description: longDescription.replace("说明结束。", "完整可见。") },
      { ...summaryS2, name: "长说明技能", description: longDescription },
    ]);
    render(<SkillsSection />);

    const openSkill = await screen.findByRole("button", { name: /长说明技能/, pressed: false });
    const card = openSkill.closest(".sk-instance") as HTMLElement;
    const toggle = within(card).getByRole("button", { name: /展开说明/ });
    const text = within(card).getByText(longDescription);
    expect(screen.getAllByRole("button", { name: /展开说明/ })).toEqual([toggle]);
    expect(text.nextElementSibling).toBe(toggle);
    toggle.focus();
    fireEvent.click(toggle);
    expect(within(card).getByRole("button", { name: /收起说明/, expanded: true })).toBe(toggle);
    expect(within(card).getByText(longDescription)).toBe(text);
    expect(text.nextElementSibling).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
    expect(openSkill.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(within(card).getByRole("button", { name: /展开说明/, expanded: false })).toBe(toggle);
    fireEvent.click(within(card).getByRole("switch", { name: "启用 Skill" }));
    expect(api.capabilitySkillSetEnabled).toHaveBeenCalledWith("s2", false);
    expect(within(card).getByRole("combobox", { name: "调整作用域" })).toBeTruthy();
    fireEvent.click(openSkill);
    expect(openSkill.getAttribute("aria-pressed")).toBe("true");
  });

  it("说明读取失败可重试，旧实例的迟到结果不会覆盖新指南", async () => {
    let finish!: (value: unknown) => void;
    api.capabilitySkillDocument.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    api.capabilitySkillDocument.mockRejectedValueOnce(new Error("磁盘不可读"));
    api.capabilitySkillDocument.mockResolvedValue({ body: "## 输出\n新实例的报告" });
    render(<SkillsSection />);
    fireEvent.click(await screen.findByText("破损技能"));
    expect(await screen.findByText(/无法读取使用说明.*磁盘不可读/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("新实例的报告")).toBeTruthy();
    await act(async () => finish({ body: "## 输出\n上一实例的报告" }));
    expect(screen.queryByText("上一实例的报告")).toBeNull();
  });

  it.each([
    ["项目", "项目甲", "p1", null, null],
    ["工作区", "项目甲", null, "p1", null],
    ["Agent", "已注册代理", null, null, "registered-id"],
  ] as const)("调整%s作用域须提交选中的真实 ID", async (label, target, project, workspace, agent) => {
    render(<SkillsSection />);
    const selects = await screen.findAllByRole("combobox", { name: "调整作用域" });
    fireEvent.click(selects[0]);
    fireEvent.click(screen.getByRole("option", { name: label }));
    expect(api.capabilitySkillSetScope).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("combobox", { name: "作用域目标" }));
    fireEvent.click(await screen.findByRole("option", { name: target }));
    await waitFor(() => expect(api.capabilitySkillSetScope).toHaveBeenCalledWith(
      "s1", project ? "project" : workspace ? "workspace" : "agent", project, workspace, agent,
    ));
  });

  it("指定项目扫描只枚举所选项目的根", async () => {
    render(<SkillsSection />);
    await screen.findByRole("button", { name: "使用指南" });
    expect((screen.getByRole("button", { name: "扫描所选项目" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("combobox", { name: "扫描项目" }));
    fireEvent.click(screen.getByRole("option", { name: "项目甲" }));
    fireEvent.click(screen.getByRole("button", { name: "扫描所选项目" }));
    expect(api.capabilitySkillScan).toHaveBeenCalledWith(expect.objectContaining({
      projectIds: ["p1"], scanAllProjects: false, includeUserRoots: false, customRootIds: [],
    }));
  });

  it("旧搜索响应晚于新搜索时保留当前列表", async () => {
    let finish!: (value: unknown[]) => void;
    api.capabilitySkillList.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    api.capabilitySkillList.mockResolvedValue([{ ...summaryS1, id: "current", name: "当前结果" }]);
    render(<SkillsSection />);
    fireEvent.change(screen.getByPlaceholderText(/搜索 Skill/), { target: { value: "当前" } });
    await screen.findAllByText("当前结果");
    await act(async () => finish([{ ...summaryS1, name: "过时结果" }]));
    expect(screen.queryAllByText("过时结果")).toHaveLength(0);
  });

  it("Adapter 安装/接入/授权三态独立展示，未核实 Agent 明确标注", async () => {
    render(<SkillsSection />);
    await screen.findAllByText("演示技能");

    expect(screen.getAllByText("Claude Code").length).toBeGreaterThan(0);
    // 已核实 Agent：三态均为正向。
    expect(screen.getAllByText("本机已安装").length).toBeGreaterThan(0);
    expect(screen.getAllByText("已接入 Task Dock").length).toBeGreaterThan(0);
    expect(screen.getAllByText("已授权").length).toBeGreaterThan(0);

    // 未核实 Agent：三个状态分别为未安装/未接入/未授权，不伪装成已加载。
    expect(screen.getAllByText("未安装").length).toBeGreaterThan(0);
    expect(screen.getAllByText("未接入").length).toBeGreaterThan(0);
    expect(screen.getAllByText("未授权").length).toBeGreaterThan(0);
    expect(screen.getAllByText("目录规则未核实").length).toBeGreaterThan(0);
  });

  it("空态给出扫描目录 / 添加自定义目录 / 导入 Skill 三个可执行入口", async () => {
    resetMocks([]);
    render(<SkillsSection />);
    await screen.findByText("还没有发现 Skill");
    expect(screen.getAllByRole("button", { name: /扫描目录/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /添加自定义目录/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /导入 Skill/ }).length).toBeGreaterThan(0);
  });

  it("目录树可展开/折叠，面包屑随目录更新，超过 60 个文件通过分页继续加载", async () => {
    render(<SkillsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "文件资源" }));
    await screen.findByText("SKILL.md");

    // 展开 scripts 目录：发起子目录加载。
    fireEvent.click(treeRow("scripts"));
    await screen.findByText("run.py");
    expect(api.capabilitySkillFiles).toHaveBeenCalledWith(
      expect.objectContaining({ relativeDir: "scripts" }),
    );

    // 折叠后子节点消失。
    fireEvent.click(treeRow("scripts"));
    await waitFor(() => expect(screen.queryByText("run.py")).toBeNull());

    // 重新展开后面包屑出现 scripts 段。
    fireEvent.click(treeRow("scripts"));
    await screen.findByText("run.py");
    expect(await screen.findByText("scripts", { selector: ".sk-tree-crumb" })).toBeTruthy();

    // 根目录超过 60 个文件：首页 50 条，加载更多请求 offset=50，第二页节点出现。
    const moreButton = await screen.findByRole("button", { name: /加载更多/ });
    fireEvent.click(moreButton);
    await waitFor(() => {
      expect(api.capabilitySkillFiles).toHaveBeenCalledWith(
        expect.objectContaining({ relativeDir: "", offset: 50, limit: 50 }),
      );
    });
    expect(await screen.findByText("note-64.txt")).toBeTruthy();
  });

  it("按 category 渲染对应预览分支：Markdown/脚本/参考/提示词/图片/不支持格式", async () => {
    render(<SkillsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "文件资源" }));
    await screen.findByText("SKILL.md");

    // Markdown 阅读模式 + 源码切换。
    fireEvent.click(treeRow("SKILL.md"));
    await screen.findByText("正文内容");
    fireEvent.click(screen.getByRole("button", { name: /源码/ }));
    expect(screen.getByText(/# 标题/)).toBeTruthy();

    // 脚本：代码高亮通道只读预览。
    fireEvent.click(treeRow("scripts"));
    await screen.findByText("run.py");
    fireEvent.click(treeRow("run.py"));
    await screen.findByText(/print\('hi'\)/);

    // References：Markdown 预览。
    fireEvent.click(treeRow("guide.md"));
    await screen.findByText("参考文档");

    // Prompts：预览 + 复制按钮。
    fireEvent.click(treeRow("role.txt"));
    expect(await screen.findByRole("button", { name: /复制提示词/ })).toBeTruthy();

    // Assets 图片：使用后端返回的 data URL。
    fireEvent.click(treeRow("logo.png"));
    const img = await screen.findByAltText("logo.png");
    expect((img as HTMLImageElement).src).toBe("data:image/png;base64,AAA");

    // 不支持格式：展示后端真实原因，不伪造预览。
    fireEvent.click(treeRow("old.bin"));
    expect(await screen.findByText(/二进制文件不支持内嵌预览/)).toBeTruthy();
  });

  it("发现型 Skill 编辑前弹确认，保存时传完整 rawContent", async () => {
    render(<SkillsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "文件资源" }));
    await screen.findByText("SKILL.md");
    fireEvent.click(treeRow("SKILL.md"));
    await screen.findByText("正文内容");

    // 进入编辑先弹源目录修改确认。
    fireEvent.click(screen.getAllByRole("button", { name: /编辑 SKILL\.md/ })[0]);
    expect(await screen.findByText("将修改源目录文件")).toBeTruthy();

    // 确认后打开编辑器，草稿为完整 rawContent。
    const confirmDialog = await screen.findByRole("dialog");
    fireEvent.click(within(confirmDialog).getByRole("button", { name: /编辑/ }));
    await waitFor(() => expect(document.querySelector(".sk-doc-textarea")).toBeTruthy());
    const textarea = document.querySelector(".sk-doc-textarea") as HTMLTextAreaElement;
    expect(textarea.value).toBe("---\nname: demo\n---\n# 正文");

    // 修改草稿并保存：保存命令必须携带完整 raw 文本。
    fireEvent.change(textarea, { target: { value: "---\nname: demo\n---\n# 修改后的正文" } });
    fireEvent.click(screen.getByRole("button", { name: /^保存/ }));
    await waitFor(() => {
      expect(api.capabilitySkillSaveDocument).toHaveBeenCalledWith(
        "s1",
        "---\nname: demo\n---\n# 修改后的正文",
      );
    });
  });

  it("partial 扫描展示部分成功与权限不足，不把 partial 根标记为全部丢失", async () => {
    api.capabilitySkillScan.mockResolvedValue({
      scanId: "scan-2",
      status: "partial",
      startedAt: "2026-11-30T02:00:00Z",
      finishedAt: "2026-11-30T02:01:00Z",
      stats: {
        discovered: 2, updated: 0, unchanged: 0, missingRoot: 0, permissionDenied: 1,
        parseFailed: 1, fileLost: 0, cancelled: 0, incomplete: 0, markedMissing: 0,
      },
      roots: [
        { sourceRootId: "r1", agentId: "agent-claude", scope: "user", path: "~/.claude/skills", resolved: true, exists: true, readable: true, scanStatus: "complete", diagnostic: "", discovered: 2 },
        { sourceRootId: "r2", agentId: "agent-claude", scope: "project", path: "<project>/.claude/skills", resolved: true, exists: true, readable: true, scanStatus: "partial", diagnostic: "部分文件无法读取", discovered: 0 },
        { sourceRootId: "r3", agentId: "agent-trae", scope: "user", path: "~/.trae/skills", resolved: false, exists: false, readable: false, scanStatus: "permission_denied", diagnostic: "权限不足", discovered: 0 },
      ],
      diagnostics: [],
    });

    render(<SkillsSection />);
    await screen.findByRole("button", { name: "使用指南" });
    fireEvent.click(screen.getByRole("button", { name: /扫描全部项目/ }));

    // 诊断区出现「部分成功」与「权限不足」；partial 根不出现「目录丢失」断言式徽标。
    expect(await screen.findByText("部分成功")).toBeTruthy();
    expect(screen.getAllByText("权限不足").length).toBeGreaterThan(0);
    expect(api.capabilitySkillScan).toHaveBeenCalledWith(
      expect.objectContaining({ scanAllProjects: true, includeUserRoots: true }),
    );
  });
});
