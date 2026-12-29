/**
 * @vitest-environment jsdom
 */
//! P0-B：工作空间内 VisualWorkbench 的入口契约。
//! 覆盖 08 §2.9（A→B 切换后迟到响应不覆盖）、§7.14（归档只读）与 scope A→B 唯一解析。

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VisualDocument, VisualLink, VisualScope } from "../../lib/collab";

const bridge = vi.hoisted(() => ({
  collabVisualScope: vi.fn(),
  collabVisualWorkspaceList: vi.fn(),
  collabVisualWorkspaceGet: vi.fn(),
  collabVisualWorkspaceCreate: vi.fn(),
  collabVisualLinks: vi.fn(),
  collabVisualLinkAdd: vi.fn(),
  collabVisualLinkRemove: vi.fn(),
  collabVisualAssetImport: vi.fn(),
  collabVisualWorkspaceImportImage: vi.fn(),
  collabVisualLinkTargets: vi.fn(),
}));

vi.mock("../../lib/collab", () => bridge);
const planLookup = vi.hoisted(() => vi.fn());
vi.mock("../../lib/bridge", () => ({ planningListProjects: planLookup }));
const catalog = vi.hoisted(() => ({
  collabVisualResourcesList: vi.fn(), collabVisualResourceGet: vi.fn(),
  collabVisualWorkspaceCreateFromTemplate: vi.fn(), collabVisualApplyStyle: vi.fn(),
}));
vi.mock("../../lib/collabResources", () => catalog);
const openPath = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openPath }));
vi.mock("../collab/editors/GraphPreview", () => ({ default: () => <div>真实图表预览入口</div> }));
const editorLeaveGuard = vi.hoisted(() => vi.fn());
vi.mock("../collab/VisualViewer", () => ({
  default: ({ doc, readOnly, registerEditGuard }: {
    doc: VisualDocument;
    readOnly?: boolean;
    registerEditGuard?: (guard: typeof editorLeaveGuard) => void;
  }) => {
    registerEditGuard?.(editorLeaveGuard);
    return <div data-testid="visual-viewer">
      {doc.title}:{readOnly ? "readonly" : "editable"}
    </div>;
  },
}));

vi.mock("../../workbench/creative/development/TaskExecutionButton", () => ({
  TaskExecutionButton: ({ workspaceProjectId, taskId, readOnly }: { workspaceProjectId: string; taskId: string; readOnly: boolean }) =>
    <button type="button">执行交接 {workspaceProjectId}/{taskId}/{String(readOnly)}</button>,
}));
vi.mock("./ScreenshotIssueFlow", () => ({
  default: ({ source, onClose }: { source: VisualDocument; onClose: () => void }) =>
    <><span>待关联截图：{source.id} · {source.revision}</span><button onClick={onClose}>关闭截图反馈</button></>,
}));
import VisualWorkbenchPanel from "./VisualWorkbenchPanel";
import { formatTime, linkStatusLabel } from "./visual-workbench-model";

function doc(id: string, title: string, projectId = "B"): VisualDocument {
  return {
    id,
    projectId,
    workspaceProjectId: "A",
    planId: null,
    title,
    description: "",
    kind: "flowchart",
    authoringMode: "manual",
    schemaVersion: 1,
    sourceFormat: "json",
    sourceContent: "{}",
    renderer: "graph",
    previewAsset: null,
    status: "draft",
    version: 1,
    revision: 3,
    createdBy: "u",
    updatedBy: "u",
    createdAt: "2026-12-02T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
  };
}

function link(id: string, documentId: string): VisualLink {
  return {
    id,
    workspaceProjectId: "A",
    documentId,
    targetKind: "issue",
    targetId: "ISSUE-1",
    target: { id: "ISSUE-1", kind: "issue", name: "定位错位 Bug", status: "open" },
    relation: "related",
    createdBy: "u",
    createdAt: "2026-12-02T00:00:00Z",
  };
}

function scope(planningProjectId: string, archived = false): VisualScope {
  return { workspaceProjectId: "A", planningProjectId, archived };
}

beforeEach(() => {
  for (const fn of [...Object.values(bridge), ...Object.values(catalog)]) fn.mockReset();
  bridge.collabVisualLinks.mockResolvedValue([]);
  bridge.collabVisualLinkTargets.mockResolvedValue([]);
  openPath.mockReset();
  editorLeaveGuard.mockReset().mockResolvedValue({ proceed: true });
  planLookup.mockReset().mockResolvedValue([{ id: "B", name: "产品实施计划", workspace_project_id: "A" }]);
});

afterEach(cleanup);

describe("VisualWorkbenchPanel · 工作空间入口", () => {
  it("同一时刻跨日时按本地显示，纯日期和未知状态保持原意", () => {
    const time = formatTime("2026-12-12T23:14:46Z");
    expect(time).toBe(formatTime("2026-12-13T07:14:46+08:00"));
    expect(time).toContain(":46");
    expect(formatTime("2026-12-12")).toBe("2026-12-12");
    expect(formatTime("")).toBe("—");
    expect(linkStatusLabel("planning_feature", "future_state")).toBe("future_state");
    expect(linkStatusLabel("workspace_item", "todo")).toBe("待办");
  });

  it("截图已关联任务才提供现有执行交接入口，错误范围不提供入口", async () => {
    const canvas = { ...doc("D1", "截图标注"), kind: "bug_annotation" as const };
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas], total: 1 });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(canvas);
    const taskLink: VisualLink = { ...link("L1", "D1"), targetKind: "task", targetId: "T1", relation: "evidence_for",
      target: { id: "T1", kind: "task", name: "修复问题", status: "pending" } };
    bridge.collabVisualLinks.mockResolvedValue([taskLink,
      { ...taskLink, id: "L2", workspaceProjectId: "other", targetId: "T2", target: { ...taskLink.target!, id: "T2" } },
      { ...taskLink, id: "L3", relation: "related", targetId: "T3", target: { ...taskLink.target!, id: "T3" } }]);
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    fireEvent.click(await screen.findByRole("button", { name: /截图标注/ }));
    expect(await screen.findByRole("button", { name: "执行交接 A/T1/false" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /执行交接 .*T[23]/ })).toBeNull();
  });

  it("截图 Bug 入口先完成编辑保护并读取精确已保存修订", async () => {
    const canvas = { ...doc("D1", "截图标注"), kind: "bug_annotation" as const };
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas], total: 1 });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(canvas);
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    fireEvent.click(await screen.findByRole("button", { name: /截图标注/ }));
    await screen.findByTestId("visual-viewer");
    const create = await screen.findByRole("button", { name: "新建 Bug 并关联截图" });
    editorLeaveGuard.mockResolvedValueOnce({ proceed: false });
    fireEvent.click(create);
    await waitFor(() => expect(editorLeaveGuard).toHaveBeenCalledWith("保存标注并创建 Bug"));
    expect(screen.queryByText(/待关联截图/)).toBeNull();
    editorLeaveGuard.mockResolvedValueOnce({ proceed: true, document: { ...canvas, revision: 4 } });
    bridge.collabVisualWorkspaceGet.mockResolvedValue({ ...canvas, revision: 4 });
    const retry = await screen.findByRole("button", { name: "新建 Bug 并关联截图" });
    fireEvent.click(retry);
    expect(await screen.findByText("待关联截图：D1 · 4")).toBeTruthy();
  });

  it("列表收起时直接打开已有画布，只有一个新建入口", async () => {
    const canvas = doc("D1", "已有画布");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas], total: 1 });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(canvas);
    render(<VisualWorkbenchPanel workspaceProjectId="A" immersiveMode />);
    fireEvent.click(await screen.findByRole("button", { name: "打开画布列表" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "搜索画布" }));
    expect(screen.getAllByRole("button", { name: "新建画布" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /已有画布/ }));
    expect((await screen.findByTestId("visual-viewer")).textContent).toContain("已有画布");
    expect(bridge.collabVisualWorkspaceCreate).not.toHaveBeenCalled();
  });

  it("用目录的固定版本创建并打开新画布，不向后端发送模板正文", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [], total: 0 });
    const summary = { id: "bug-diagnosis", name: "故障诊断", kind: "template", version: "1.0.0",
      description: "", tags: [], compatibleKinds: ["flowchart"], status: "active" };
    catalog.collabVisualResourcesList.mockResolvedValue([summary]);
    catalog.collabVisualResourceGet.mockResolvedValue({ ...summary, content: { nodes: [] } });
    catalog.collabVisualWorkspaceCreateFromTemplate.mockRejectedValueOnce(new Error("版本不可用"))
      .mockResolvedValueOnce({ document: doc("NEW", "新画布") });
    render(<VisualWorkbenchPanel workspaceProjectId="A" projectName="甲项目" />);
    await screen.findByText("产品实施计划");
    fireEvent.click(screen.getByRole("button", { name: "资源库" }));
    fireEvent.click(await screen.findByRole("button", { name: /故障诊断/ }));
    const action = await screen.findByRole("button", { name: "使用此版本创建画布" });
    fireEvent.change(screen.getByRole("textbox", { name: "新画布名称" }), { target: { value: " 新画布 " } });
    const content = screen.getByRole("button", { name: "查看资源内容（JSON）" });
    expect(content.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(content);
    expect(content.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(content.getAttribute("aria-controls")!)?.textContent).toContain('"nodes"');
    fireEvent.click(content);
    expect(content.getAttribute("aria-expanded")).toBe("false");
    expect((screen.getByRole("textbox", { name: "新画布名称" }) as HTMLInputElement).value).toBe(" 新画布 ");
    fireEvent.click(action);
    expect((await screen.findByRole("alert")).textContent).toContain("创建画布失败");
    fireEvent.click(action);
    expect((await screen.findByTestId("visual-viewer")).textContent).toBe("新画布:editable");
    expect(catalog.collabVisualWorkspaceCreateFromTemplate).toHaveBeenCalledWith("A", {
      templateId: "bug-diagnosis", version: "1.0.0", title: "新画布",
    });
    expect(bridge.collabVisualWorkspaceCreate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "可视化资源库" })).toBeNull();
  });

  it.each(["match", "hash-mismatch", "missing-version"])(
    "只读取画布记录里的模板版本，并拒绝替代内容 (%s)",
    async (mode) => {
      const origin = { id: "bug-diagnosis", version: "1.0.0", sha256: "a".repeat(64) };
      const canvas = doc("D1", "故障画布");
      bridge.collabVisualScope.mockResolvedValue(scope("B", true));
      bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas], total: 1 });
      bridge.collabVisualWorkspaceGet.mockResolvedValue({ ...canvas, templateOrigin: origin });
      if (mode === "missing-version") {
        catalog.collabVisualResourceGet.mockRejectedValue(new Error("RESOURCE_VERSION_NOT_FOUND"));
      } else {
        catalog.collabVisualResourceGet.mockResolvedValue({
          ...origin, kind: "template", name: "故障诊断模板", content: { nodes: [] },
          contentSha256: mode === "match" ? origin.sha256 : "b".repeat(64),
        });
      }
      render(<VisualWorkbenchPanel workspaceProjectId="A" />);
      fireEvent.click(await screen.findByRole("button", { name: /故障画布/ }));
      fireEvent.click(await screen.findByRole("button", { name: "查看创建模板" }));
      expect(await screen.findByRole("dialog", { name: "创建模板来源" })).toBeTruthy();
      expect(screen.getByText(origin.sha256)).toBeTruthy();
      if (mode === "match") {
        expect(await screen.findByText("故障诊断模板")).toBeTruthy();
        const toggle = screen.getByRole("button", { name: "查看模板内容（JSON）" });
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(toggle);
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        expect(screen.getByText(/"nodes"/)).toBeTruthy();
      } else {
        expect(await screen.findByRole("alert")).toBeTruthy();
        expect(screen.queryByText("故障诊断模板")).toBeNull();
        expect(screen.queryByText("查看模板内容（JSON）")).toBeNull();
      }
      expect(catalog.collabVisualResourceGet.mock.calls).toEqual([[origin.id, origin.version]]);
      expect(catalog.collabVisualResourcesList).not.toHaveBeenCalled();
    },
  );

  it("归档项目也可以打开只读资源库，但不创建画布", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B", true));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [], total: 0 });
    catalog.collabVisualResourcesList.mockResolvedValue([]);
    render(<VisualWorkbenchPanel workspaceProjectId="A" projectName="甲项目" />);
    await screen.findByText("归档只读");
    fireEvent.click(screen.getByRole("button", { name: "资源库" }));
    expect(await screen.findByRole("dialog", { name: "可视化资源库" })).toBeTruthy();
    expect(catalog.collabVisualResourcesList).toHaveBeenCalledWith({ kind: "template", scope: "builtin" });
    expect(bridge.collabVisualWorkspaceCreate).not.toHaveBeenCalled();
  });
  it("只传 workspaceProjectId：scope 解析 active plan，列表与详情都走工作区 API", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({
      items: [doc("D1", "登录流程图")],
      total: 1,
    });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(doc("D1", "登录流程图"));
    render(
      <VisualWorkbenchPanel workspaceProjectId="A" projectName="甲项目" />,
    );

    expect(await screen.findByText("登录流程图")).toBeTruthy();
    expect(bridge.collabVisualScope).toHaveBeenCalledWith("A");
    expect(bridge.collabVisualWorkspaceList).toHaveBeenCalledWith(
      "A",
      undefined,
      1,
      100,
    );
    expect(screen.getByText("产品实施计划")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /登录流程图/ }));
    expect((await screen.findByTestId("visual-viewer")).textContent).toBe(
      "登录流程图:editable",
    );
    expect(bridge.collabVisualWorkspaceGet).toHaveBeenCalledWith("A", "D1");
    expect(bridge.collabVisualLinks).toHaveBeenCalledWith("D1");
  });

  it("A→B 项目切换：A 的迟到 scope / list 响应不会覆盖 B", async () => {
    let resolveAScope!: (value: VisualScope) => void;
    bridge.collabVisualScope.mockImplementation((id: string) =>
      id === "A"
        ? new Promise<VisualScope>((resolve) => {
            resolveAScope = resolve;
          })
        : Promise.resolve({ ...scope("B2"), workspaceProjectId: "B" }),
    );
    bridge.collabVisualWorkspaceList.mockImplementation((id: string) =>
      id === "A"
        ? Promise.resolve({ items: [doc("DA", "A 项目画布")], total: 1 })
        : Promise.resolve({ items: [doc("DB", "B 项目画布")], total: 1 }),
    );

    const { rerender } = render(
      <VisualWorkbenchPanel workspaceProjectId="A" />,
    );
    rerender(<VisualWorkbenchPanel workspaceProjectId="B" />);

    expect(await screen.findByText("B 项目画布")).toBeTruthy();
    resolveAScope(scope("B1"));
    await waitFor(() =>
      expect(bridge.collabVisualWorkspaceList).toHaveBeenCalledWith(
        "B",
        undefined,
        1,
        100,
      ),
    );
    expect(screen.queryByText("A 项目画布")).toBeNull();
    expect(screen.queryByText("B 项目画布")).toBeTruthy();
    expect(bridge.collabVisualWorkspaceList).not.toHaveBeenCalledWith(
      "A",
      undefined,
      1,
      100,
    );
  });

  it("归档项目：只读提示、写操作禁用、查看器以 readOnly 打开且不渲染关联表单", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B", true));
    bridge.collabVisualWorkspaceList.mockResolvedValue({
      items: [doc("D1", "归档画布")],
      total: 1,
    });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(doc("D1", "归档画布"));
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);

    expect(await screen.findByText("归档只读")).toBeTruthy();
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
    const createButtons = screen.getAllByRole("button", { name: /新建画布/ });
    expect((createButtons[0] as HTMLButtonElement).disabled).toBe(true);
    const importButton = screen.getByRole("button", {
      name: /导入图片/,
    }) as HTMLButtonElement;
    expect(importButton.disabled).toBe(true);

    fireEvent.click(await screen.findByRole("button", { name: /归档画布/ }));
    expect((await screen.findByTestId("visual-viewer")).textContent).toBe(
      "归档画布:readonly",
    );
    expect(screen.queryByRole("button", { name: "添加关联" })).toBeNull();
  });

  it("协作中心一次性定位：文档不在首屏列表时按 ID 直接打开，且 token 只消费一次", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [], total: 0 });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(doc("D-FOCUS", "被引用的画布"));
    const { rerender } = render(
      <VisualWorkbenchPanel
        workspaceProjectId="A"
        focusDocumentRequest={{ token: 1, documentId: "D-FOCUS" }}
      />,
    );

    expect(await screen.findByTestId("visual-viewer")).toHaveProperty(
      "textContent",
      "被引用的画布:editable",
    );
    const sidebar = screen.getByRole("complementary", { name: "画布与资源" });
    const location = within(sidebar).getByRole("group", { name: "从外部定位的画布" });
    expect(within(location).getByRole("button", { name: /被引用的画布/ }).getAttribute("aria-current")).toBe("page");
    expect(within(sidebar).getByLabelText("0 个画布")).toBeTruthy();
    expect(bridge.collabVisualWorkspaceGet).toHaveBeenCalledWith("A", "D-FOCUS");
    expect(bridge.collabVisualWorkspaceGet).toHaveBeenCalledTimes(1);

    rerender(
      <VisualWorkbenchPanel
        workspaceProjectId="A"
        focusDocumentRequest={{ token: 1, documentId: "D-FOCUS" }}
      />,
    );
    await waitFor(() => expect(bridge.collabVisualWorkspaceGet).toHaveBeenCalledTimes(1));
  });

  it("设计画布返回原功能时保留跨计划来源，切换画布后忽略旧返回意图", async () => {
    const sourceFeature = { workspaceProjectId: "A", planningProjectId: "origin-plan", featureId: "origin-feature" };
    const canvas = doc("design-1", "共享设计", "document-plan");
    const other = doc("design-2", "另一个设计");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas, other], total: 2 });
    bridge.collabVisualWorkspaceGet.mockImplementation(async (_root, id) => id === canvas.id ? canvas : other);
    const openFeature = vi.fn().mockResolvedValue(false);
    const { rerender } = render(<VisualWorkbenchPanel workspaceProjectId="A" onOpenPlanningFeature={openFeature}
      focusDocumentRequest={{ token: 8, documentId: canvas.id, sourceFeature }} />);
    const back = await screen.findByRole("button", { name: "返回来源功能" });
    rerender(<VisualWorkbenchPanel workspaceProjectId="A" onOpenPlanningFeature={openFeature} />);
    fireEvent.click(back);
    await waitFor(() => expect(openFeature).toHaveBeenCalledWith(sourceFeature.featureId, sourceFeature.planningProjectId,
      canvas.id, expect.any(Function)));
    const isCurrent = openFeature.mock.calls[0][3] as () => boolean;
    expect(isCurrent()).toBe(true);
    expect(screen.getByTestId("visual-viewer").textContent).toContain(canvas.title);
    fireEvent.click(screen.getByRole("button", { name: /另一个设计/ }));
    await waitFor(() => expect(screen.getByTestId("visual-viewer").textContent).toContain(other.title));
    expect(screen.queryByRole("button", { name: "返回来源功能" })).toBeNull();
    expect(isCurrent()).toBe(false);
    expect(openFeature).toHaveBeenCalledTimes(1);
  });

  it("当前项目打开画布时不展示来自其他项目的功能返回入口", async () => {
    const canvas = doc("D-ROOT", "项目甲画布");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas], total: 1 });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(canvas);
    render(<VisualWorkbenchPanel workspaceProjectId="A" onOpenPlanningFeature={vi.fn()}
      focusDocumentRequest={{ token: 2, documentId: canvas.id,
        sourceFeature: { workspaceProjectId: "other", planningProjectId: "other-plan", featureId: "foreign" } }} />);
    await screen.findByTestId("visual-viewer");
    expect(screen.queryByRole("button", { name: "返回来源功能" })).toBeNull();
  });

  it("交互返回与外部定位共用同一个数值 token 时，仍消费两条独立请求", async () => {
    const returned = doc("D-RETURN", "返回的画布");
    const external = doc("D-EXTERNAL", "外部定位画布");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [returned], total: 1 });
    bridge.collabVisualWorkspaceGet.mockImplementation((_root, id) => Promise.resolve(id === returned.id ? returned : external));
    const onReturn = vi.fn();
    const onExternal = vi.fn();
    const { rerender } = render(<VisualWorkbenchPanel workspaceProjectId="A" onFocusConsumed={onReturn}
      focusDocumentRequest={{ origin: "linked-return", token: 1, documentId: returned.id }} />);
    await waitFor(() => expect(onReturn).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: /返回的画布/ }).getAttribute("aria-current")).toBe("page");

    rerender(<VisualWorkbenchPanel workspaceProjectId="A" onFocusConsumed={onExternal}
      focusDocumentRequest={{ token: 1, documentId: external.id }} />);
    expect((await screen.findByRole("button", { name: /外部定位画布/ })).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: /返回的画布/ }).getAttribute("aria-current")).toBeNull();
    await waitFor(() => expect(onExternal).toHaveBeenCalledOnce());
    expect(onExternal).toHaveBeenCalledWith(1);
  });

  it("跨页定位独立于分页，切到目标页去重，再回普通选择", async () => {
    const ordinary = doc("D-1", "本页画布");
    const target = doc("D-101", "第 101 张画布");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockImplementation((_root, _kind, page) =>
      Promise.resolve({ items: page === 1 ? [ordinary] : [target], total: 101 }));
    bridge.collabVisualWorkspaceGet.mockImplementation((_root, id) =>
      Promise.resolve(id === target.id ? target : ordinary));
    render(<VisualWorkbenchPanel workspaceProjectId="A" focusDocumentRequest={{ token: 3, documentId: target.id }} />);
    const sidebar = within(screen.getByRole("complementary", { name: "画布与资源" }));
    const targetRow = await sidebar.findByRole("button", { name: /第 101 张画布/ });
    expect(targetRow.getAttribute("aria-current")).toBe("page");
    expect(sidebar.getByRole("group", { name: "从外部定位的画布" })).toBeTruthy();
    expect(sidebar.getByLabelText("101 个画布")).toBeTruthy();
    fireEvent.click(sidebar.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(sidebar.queryByRole("group", { name: "从外部定位的画布" })).toBeNull());
    expect(sidebar.getAllByRole("button", { name: /第 101 张画布/ })).toHaveLength(1);
    expect(sidebar.getByRole("button", { name: /第 101 张画布/ }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(sidebar.getByRole("button", { name: "上一页" }));
    fireEvent.click(await sidebar.findByRole("button", { name: /本页画布/ }));
    await waitFor(() => expect(sidebar.getByRole("button", { name: /本页画布/ }).getAttribute("aria-current")).toBe("page"));
    expect(sidebar.queryByRole("group", { name: "从外部定位的画布" })).toBeNull();
  });

  it("外部定位不改搜索或计数，找不到后保留当前画布", async () => {
    const target = doc("D-OUT", "不匹配的目标");
    const filtered = doc("D-IN", "匹配中的结果");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [filtered], total: 1 });
    bridge.collabVisualWorkspaceGet.mockResolvedValueOnce(target).mockRejectedValueOnce(new Error("画布不存在"));
    const { rerender } = render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    const sidebar = within(screen.getByRole("complementary", { name: "画布与资源" }));
    fireEvent.change(sidebar.getByRole("textbox", { name: "搜索画布" }), { target: { value: "匹配中的结果" } });
    await waitFor(() => expect(bridge.collabVisualWorkspaceList).toHaveBeenLastCalledWith("A", undefined, 1, 100, "匹配中的结果"));
    rerender(<VisualWorkbenchPanel workspaceProjectId="A" focusDocumentRequest={{ token: 1, documentId: target.id }} />);
    const pinned = await sidebar.findByRole("button", { name: /不匹配的目标/ });
    expect(pinned.getAttribute("aria-current")).toBe("page");
    expect(sidebar.getByLabelText("1 个画布")).toBeTruthy();
    expect(sidebar.getByRole("textbox", { name: "搜索画布" })).toHaveProperty("value", "匹配中的结果");
    rerender(<VisualWorkbenchPanel workspaceProjectId="A" focusDocumentRequest={{ token: 2, documentId: "missing" }} />);
    expect((await screen.findByRole("alert")).textContent).toContain("画布不存在");
    expect(pinned.getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("visual-viewer").textContent).toContain(target.title);
  });

  it("只选中最新外部请求，切项目期间迟到旧画布不会出现在列表", async () => {
    const a = doc("first", "旧请求画布");
    const second = doc("second", "最新定位");
    const b = { ...doc("b", "B 当前画布"), workspaceProjectId: "B" };
    bridge.collabVisualScope.mockImplementation((workspaceProjectId) => Promise.resolve({ ...scope("plan"), workspaceProjectId }));
    bridge.collabVisualWorkspaceList.mockImplementation((root) => Promise.resolve({ items: root === "B" ? [b] : [], total: root === "B" ? 1 : 0 }));
    let releaseFirst!: (value: VisualDocument) => void;
    let releaseLate!: (value: VisualDocument) => void;
    bridge.collabVisualWorkspaceGet.mockImplementation((_root, id) => id === a.id
      ? new Promise((resolve) => { releaseFirst = resolve; })
      : id === "late" ? new Promise((resolve) => { releaseLate = resolve; }) : Promise.resolve(id === b.id ? b : second));
    const focus = (workspaceProjectId: string, token: number, documentId: string) => (
      <VisualWorkbenchPanel workspaceProjectId={workspaceProjectId} focusDocumentRequest={{ token, documentId }} />
    );
    const { rerender } = render(focus("A", 1, a.id));
    await waitFor(() => expect(bridge.collabVisualWorkspaceGet).toHaveBeenCalledWith("A", a.id));
    rerender(focus("A", 2, second.id));
    expect((await screen.findByRole("button", { name: /最新定位/ })).getAttribute("aria-current")).toBe("page");
    await act(async () => releaseFirst(a));
    expect(screen.queryByRole("button", { name: /旧请求画布/ })).toBeNull();

    rerender(focus("A", 3, "late"));
    await waitFor(() => expect(bridge.collabVisualWorkspaceGet).toHaveBeenCalledWith("A", "late"));
    rerender(focus("B", 4, b.id));
    await waitFor(() => expect(screen.getByRole("button", { name: /B 当前画布/ }).getAttribute("aria-current")).toBe("page"));
    await act(async () => releaseLate(doc("late", "迟到旧项目")));
    expect(screen.queryByRole("button", { name: /迟到旧项目|最新定位/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "从外部定位的画布" })).toBeNull();
    expect(screen.getByTestId("visual-viewer").textContent).toContain(b.title);
  });

  it("新建画布：使用 scope 解析出的 planningProjectId，而不是让 UI 再选项目", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [], total: 0 });
    const created = doc("D-NEW", "空白流程图");
    bridge.collabVisualWorkspaceCreate.mockResolvedValue(created);
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);

    await screen.findByText("从第一张画布开始");
    fireEvent.click(screen.getAllByRole("button", { name: /新建画布/ })[0]);
    fireEvent.change(screen.getByLabelText("标题"), {
      target: { value: "空白流程图" },
    });
    fireEvent.click(screen.getByRole("button", { name: "空白画布" }));

    await waitFor(() =>
      expect(bridge.collabVisualWorkspaceCreate).toHaveBeenCalledWith(
        "A",
        expect.objectContaining({
          title: "空白流程图",
          kind: "flowchart",
          sourceFormat: "json",
        }),
        "B",
      ),
    );
    expect((await screen.findByTestId("visual-viewer")).textContent).toBe("空白流程图:editable");
  });

  it("紧凑面板可切换，选中文档或按 Escape 后收起", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [doc("D1", "登录流程图")], total: 1 });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(doc("D1", "登录流程图"));
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    const listSwitch = screen.getByRole("button", { name: "画布列表" });
    const detailSwitch = screen.getByRole("button", { name: "对象属性" });
    fireEvent.click(listSwitch);
    expect(listSwitch.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(await screen.findByRole("button", { name: /登录流程图/ }));
    expect(listSwitch.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(detailSwitch);
    expect(detailSwitch.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(detailSwitch, { key: "Escape" });
    expect(detailSwitch.getAttribute("aria-expanded")).toBe("false");
  });

  it("业务关联：添加与删除都使用当前文档 ID，列表即时更新", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({
      items: [doc("D1", "画布")],
      total: 1,
    });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(doc("D1", "画布"));
    bridge.collabVisualLinkAdd.mockResolvedValue(link("L1", "D1"));
    bridge.collabVisualLinkTargets.mockResolvedValue([link("L1", "D1").target]);
    bridge.collabVisualLinkRemove.mockResolvedValue(undefined);
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);

    const sidebar = screen.getByRole("complementary", { name: "画布与资源" });
    fireEvent.click(await within(sidebar).findByRole("button", { name: /^画布/ }));
    await screen.findByTestId("visual-viewer");
    fireEvent.change(screen.getByLabelText("搜索关联对象"), { target: { value: "错位" } });
    fireEvent.click(await screen.findByRole("combobox", { name: "选择目标对象" }));
    fireEvent.click(await screen.findByRole("option", { name: /定位错位 Bug/ }));
    expect(bridge.collabVisualLinkTargets).toHaveBeenLastCalledWith("A", "issue", "错位");
    fireEvent.click(screen.getByRole("button", { name: "添加关联" }));

    await waitFor(() =>
      expect(bridge.collabVisualLinkAdd).toHaveBeenCalledWith(
        "D1",
        "issue",
        "ISSUE-1",
        "related",
      ),
    );
    fireEvent.click(await screen.findByRole("button", { name: "打开 定位错位 Bug 详情" }));
    const detail = await screen.findByRole("dialog", { name: "关联对象详情" });
    expect(within(detail).getByText("ISSUE-1")).toBeTruthy();
    expect(within(detail).getByText("待处理")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "移除关联 ISSUE-1" }));
    await waitFor(() =>
      expect(bridge.collabVisualLinkRemove).toHaveBeenCalledWith("L1"),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "移除关联 ISSUE-1" })).toBeNull());
  });
});

describe("Visual Workbench · 第二轮整改", () => {
  const makeList = (count: number) => Array.from({ length: count }, (_, i) => doc(`D-${i+1}`, `画布 ${i+1}`));

  it.each([100, 101, 500])("后端分页 %i 条：正确边界，搜索覆盖未载入文档", async (count) => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    const all = makeList(count);
    bridge.collabVisualWorkspaceList.mockImplementation((_workspace: string, kind: string | undefined, page: number, size: number, query?: string) => {
      const filtered = all.filter((item) => (!kind || kind === item.kind) && (!query || item.title === query));
      return Promise.resolve({ items: filtered.slice((page - 1) * size, page * size), total: filtered.length });
    });
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    const list = screen.getByRole("complementary", { name: "画布与资源" });
    await within(list).findByText("画布 1");
    expect(within(list).getByLabelText(`${count} 个画布`)).toBeTruthy();
    if (count === 100) {
      expect(within(list).queryByRole("button", { name: "下一页" })).toBeNull();
    } else {
      expect(within(list).queryByText("画布 101")).toBeNull();
      for (let start = 101; start <= count; start += 100) {
        fireEvent.click(within(list).getByRole("button", { name: "下一页" }));
        await within(list).findByText(`画布 ${start}`);
      }
      expect((within(list).getByRole("button", { name: "下一页" }) as HTMLButtonElement).disabled).toBe(true);
    }
    fireEvent.change(screen.getByRole("textbox", { name: "搜索画布" }), { target: { value: `画布 ${count}` } });
    await waitFor(() => expect(bridge.collabVisualWorkspaceList).toHaveBeenLastCalledWith("A", undefined, 1, 100, `画布 ${count}`));
    expect(await within(list).findByLabelText("1 个画布")).toBeTruthy();
    expect(within(list).getAllByRole("button", { name: /^画布 / })).toHaveLength(1);
  });

  it("项目切换重置第 2 页，A 的分页迟到响应不覆盖 B，类型筛选走后端", async () => {
    bridge.collabVisualScope.mockImplementation((id: string) => Promise.resolve({ ...scope("plan"), workspaceProjectId: id }));
    let resolveOld!: (page: { items: VisualDocument[]; total: number }) => void;
    bridge.collabVisualWorkspaceList.mockImplementation((project: string, kind: string | undefined, page: number) =>
      project === "A" ? (page === 1
        ? Promise.resolve({ items: makeList(100), total: 101 })
        : new Promise((resolve) => { resolveOld = resolve; }))
        : Promise.resolve({ items: kind ? [] : [doc("B-1", "B 的画布")], total: kind ? 0 : 1 }));
    const { rerender } = render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
    await waitFor(() => expect(bridge.collabVisualWorkspaceList).toHaveBeenCalledWith("A", undefined, 2, 100));
    rerender(<VisualWorkbenchPanel workspaceProjectId="B" />);
    expect(await screen.findByText("B 的画布")).toBeTruthy();
    await act(async () => { resolveOld({ items: [doc("A-101", "迟到画布")], total: 101 }); });
    expect(screen.queryByText("迟到画布")).toBeNull();
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
    fireEvent.click(screen.getByRole("combobox", { name: "按类型筛选" }));
    fireEvent.click(screen.getByRole("option", { name: "静态图片" }));
    await waitFor(() => expect(bridge.collabVisualWorkspaceList).toHaveBeenLastCalledWith("B", "static_image", 1, 100));
  });

  it.each([
    ["导入静态图片", "static_image"],
    ["新建 Bug 标注", "bug_annotation"],
  ] as const)("%s 使用一个原子的创建命令，失败不显示假文档，允许重试", async (label, kind) => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [], total: 0 });
    openPath.mockResolvedValue("D:/测试截图.png");
    bridge.collabVisualWorkspaceImportImage.mockRejectedValueOnce(new Error("创建事务失败"))
      .mockResolvedValueOnce({ ...doc("D-IMAGE", "测试截图.png"), kind });
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    await screen.findByText("产品实施计划");
    fireEvent.click(screen.getAllByRole("button", { name: "新建画布" })[0]);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect((await screen.findByRole("alert")).textContent).toContain("创建事务失败");
    expect(screen.queryByTestId("visual-viewer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect((await screen.findByTestId("visual-viewer")).textContent).toBe("测试截图.png:editable");
    expect(bridge.collabVisualWorkspaceImportImage).toHaveBeenLastCalledWith("A", { path: "D:/测试截图.png", title: "测试截图.png", kind }, "B");
    expect(bridge.collabVisualAssetImport).not.toHaveBeenCalled();
    expect(bridge.collabVisualWorkspaceCreate).not.toHaveBeenCalled();
  });

  it("应用固定样式版本使用当前修订，保留冲突提示并展示成功返回的版本", async () => {
    const canvas = doc("D1", "图表");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas], total: 1 });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(canvas);
    const style = { id: "blueprint", version: "1.0.0", name: "蓝图预设", kind: "style_preset",
      status: "active", description: "", tags: [], compatibleKinds: ["flowchart"], content: {} };
    catalog.collabVisualResourcesList.mockResolvedValueOnce([]).mockResolvedValueOnce([style]);
    catalog.collabVisualResourceGet.mockResolvedValue(style);
    catalog.collabVisualApplyStyle.mockRejectedValueOnce(new Error("修订冲突"))
      .mockResolvedValueOnce({ document: { ...canvas, revision: 4, version: 2 } });
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    fireEvent.click(await screen.findByText("图表"));
    await screen.findByTestId("visual-viewer");
    fireEvent.click(screen.getByRole("button", { name: "资源库" }));
    await screen.findByText("没有匹配的资源。");
    fireEvent.click(screen.getByRole("button", { name: "样式库" }));
    fireEvent.click(await screen.findByRole("button", { name: /蓝图预设/ }));
    fireEvent.click(await screen.findByRole("button", { name: "应用此版本样式" }));
    expect((await screen.findByRole("alert")).textContent).toContain("修订冲突");
    fireEvent.click(screen.getByRole("button", { name: "应用此版本样式" }));
    expect(await screen.findByText("v2 · 修订 4")).toBeTruthy();
    expect(catalog.collabVisualApplyStyle).toHaveBeenLastCalledWith("D1", { styleId: "blueprint", version: "1.0.0", expectedRevision: 3 });
  });
});

describe("Visual Workbench · 原始详情与画布焦点", () => {

  it("用可读计划名称和现有沉浸入口；专注时可召回两侧面板", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [], total: 0 });
    const toggle = vi.fn();
    const { rerender } = render(<VisualWorkbenchPanel workspaceProjectId="A" onToggleImmersive={toggle} />);
    expect(await screen.findByText("产品实施计划")).toBeTruthy();
    expect(screen.queryByText("计划 B")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "画布专注" }));
    expect(toggle).toHaveBeenCalledTimes(1);
    rerender(<VisualWorkbenchPanel workspaceProjectId="A" immersiveMode onToggleImmersive={toggle} />);
    expect(screen.getByRole("region", { name: "可视化工作台" }).getAttribute("data-canvas-focus")).toBe("true");
    expect(screen.getByRole("button", { name: "退出画布专注" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "对象属性与关联" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "对象属性" }));
    expect(screen.getByRole("complementary", { name: "对象属性与关联" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "画布列表" }));
    expect(screen.queryByRole("complementary", { name: "对象属性与关联" })).toBeNull();
    expect(screen.getByRole("button", { name: "画布列表" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("画布切换的读取期间冻结旧编辑器，读取失败则恢复原画布", async () => {
    const old = doc("D-OLD", "原画布");
    const next = doc("D-NEXT", "下一张画布");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [old, next], total: 2 });
    let fail!: (error: Error) => void;
    bridge.collabVisualWorkspaceGet.mockImplementation((_root: string, id: string) => {
      if (id === old.id) return Promise.resolve(old);
      return new Promise<VisualDocument>((_resolve, reject) => { fail = reject; });
    });
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    fireEvent.click(await screen.findByRole("button", { name: /原画布/ }));
    await screen.findByTestId("visual-viewer");
    await waitFor(() => expect(screen.getByRole("main").getAttribute("aria-busy")).toBe("false"));
    fireEvent.click(screen.getByRole("button", { name: /下一张画布/ }));
    await screen.findByText("正在打开画布…");
    const oldCanvas = screen.getByTestId("visual-viewer").closest("main");
    expect(oldCanvas?.hasAttribute("inert")).toBe(true);
    expect(oldCanvas?.getAttribute("aria-busy")).toBe("true");
    await act(async () => fail(new Error("暂时无法读取")));
    expect((await screen.findByRole("alert")).textContent).toContain("暂时无法读取");
    expect(screen.getByTestId("visual-viewer").textContent).toContain("原画布");
    expect(oldCanvas?.hasAttribute("inert")).toBe(false);
  });


  it("待确认的画布切换不会因随后被守卫拒绝的第二次点击失效", async () => {
    const old = doc("D-OLD", "当前画布");
    const intended = doc("D-INTENT", "确认后进入");
    const rejected = doc("D-REJECTED", "不应进入");
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [old, intended, rejected], total: 3 });
    bridge.collabVisualWorkspaceGet.mockImplementation((_root: string, id: string) =>
      Promise.resolve([old, intended, rejected].find((item) => item.id === id)));
    let approve!: (result: { proceed: boolean }) => void;
    editorLeaveGuard.mockImplementationOnce(() => new Promise((resolve) => { approve = resolve; }))
      .mockResolvedValueOnce({ proceed: false });

    render(<VisualWorkbenchPanel workspaceProjectId="A" />);
    fireEvent.click(await screen.findByRole("button", { name: /当前画布/ }));
    await waitFor(() => expect(screen.getByTestId("visual-viewer").textContent).toContain("当前画布"));
    fireEvent.click(screen.getByRole("button", { name: /确认后进入/ }));
    fireEvent.click(screen.getByRole("button", { name: /不应进入/ }));
    expect(editorLeaveGuard).toHaveBeenCalledTimes(2);
    await act(async () => approve({ proceed: true }));
    await waitFor(() => expect(screen.getByTestId("visual-viewer").textContent).toContain("确认后进入"));
    expect(bridge.collabVisualWorkspaceGet).not.toHaveBeenCalledWith("A", rejected.id);
  });

  it("先显示关联摘要，再用同一工作空间中的真实计划功能定位参数打开详情", async () => {
    const canvas = doc("D1", "关联画布");
    const openFeature = vi.fn().mockResolvedValue(true);
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas], total: 1 });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(canvas);
    bridge.collabVisualLinks.mockResolvedValue([{
      ...link("L1", canvas.id), targetKind: "planning_feature", targetId: "feature-9",
      target: { id: "feature-9", kind: "planning_feature", name: "跨计划功能", status: "planned", planningProjectId: "old-plan" },
    }]);
    render(<VisualWorkbenchPanel workspaceProjectId="A" onOpenPlanningFeature={openFeature} />);
    fireEvent.click(await screen.findByRole("button", { name: /关联画布/ }));
    expect(await screen.findByText("功能 · 待开始")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "打开 跨计划功能 详情" }));
    const summary = screen.getByRole("dialog", { name: "关联对象详情" });
    expect(within(summary).getByText("跨计划功能")).toBeTruthy();
    expect(within(summary).getByText("待开始")).toBeTruthy();
    fireEvent.click(within(summary).getByRole("button", { name: "前往原始详情" }));
    await waitFor(() => expect(openFeature).toHaveBeenCalledWith("feature-9", "old-plan", canvas.id, expect.any(Function)));
  });

});
