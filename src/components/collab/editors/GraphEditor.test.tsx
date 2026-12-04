// @vitest-environment jsdom
//! 图表编辑器：添加/拖动/连线/撤销/保存载荷。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import GraphEditor from "./GraphEditor";
import { collabAiModify, collabVisualUpdate, type VisualDocument } from "../../../lib/collab";

vi.mock("../../../lib/collab", () => ({
  collabVisualUpdate: vi.fn(),
  collabAiModify: vi.fn(),
  collabVisualExport: vi.fn(),
}));

const DOC: VisualDocument = {
  id: "vd_test",
  projectId: "proj-1",
  workspaceProjectId: "wp-1",
  planId: null,
  title: "登录流程",
  description: "",
  kind: "flowchart",
  authoringMode: "manual",
  schemaVersion: 1,
  sourceFormat: "json",
  sourceContent: JSON.stringify({
    nodes: [
      { id: "n1", label: "开始", kind: "start", x: 100, y: 100, config: {} },
      { id: "n2", label: "结束", kind: "end", x: 100, y: 260, config: {} },
    ],
    edges: [{ id: "e1", from: "n1", to: "n2", label: "" }],
    layout: { direction: "TB", width: 720, height: 420 },
    stylePreset: { id: "taskdock-blueprint", version: "1.0.0" },
  }),
  renderer: "graph-svg",
  previewAsset: null,
  status: "draft",
  version: 1,
  revision: 1,
  createdBy: "local-user",
  updatedBy: "local-user",
  createdAt: "2026-11-20T00:00:00Z",
  updatedAt: "2026-11-20T00:00:00Z",
};

function mockSaved() {
  vi.mocked(collabVisualUpdate).mockImplementation(async (_id, revision, patch) => ({
    ...DOC,
    ...(patch as Partial<VisualDocument>),
    version: 2,
    revision: revision + 1,
  }));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("GraphEditor", () => {
  it("从组件面板添加节点并保存为结构化内容", async () => {
    mockSaved();
    render(<GraphEditor doc={DOC} onSaved={() => undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "添加判断节点" }));
    expect(screen.getAllByTestId("graph-node")).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(collabVisualUpdate).toHaveBeenCalledTimes(1));

    const patch = vi.mocked(collabVisualUpdate).mock.calls[0][2] as {
      sourceContent: string;
    };
    const saved = JSON.parse(patch.sourceContent);
    expect(saved).toMatchObject({
      stylePreset: { id: "taskdock-blueprint", version: "1.0.0" },
    });
    expect(saved.nodes).toHaveLength(3);
    expect(saved.nodes[2]).toMatchObject({ kind: "decision", label: "判断节点" });
    expect(saved.layout.direction).toBe("TB");
  });

  it("拖动节点后保存保留新坐标", async () => {
    mockSaved();
    render(<GraphEditor doc={DOC} onSaved={() => undefined} />);
    const nodes = screen.getAllByTestId("graph-node");

    fireEvent.pointerDown(nodes[0], { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(nodes[0], { clientX: 180, clientY: 160, pointerId: 1 });
    fireEvent.pointerUp(nodes[0], { pointerId: 1 });

    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(collabVisualUpdate).toHaveBeenCalledTimes(1));
    const patch = vi.mocked(collabVisualUpdate).mock.calls[0][2] as {
      sourceContent: string;
    };
    const saved = JSON.parse(patch.sourceContent);
    expect(saved.nodes[0]).toMatchObject({ x: 180, y: 160 });
  });

  it("选择节点后创建连接并保存边", async () => {
    mockSaved();
    render(<GraphEditor doc={DOC} onSaved={() => undefined} />);
    const nodes = screen.getAllByTestId("graph-node");

    fireEvent.pointerDown(nodes[1], { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(nodes[1], { pointerId: 1 });
    fireEvent.click(screen.getByRole("button", { name: "创建连接" }));
    // 反向连接（n2 → n1），避免与已有 n1 → n2 重复而被去重。
    fireEvent.pointerDown(nodes[0], { clientX: 10, clientY: 10, pointerId: 1 });

    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(collabVisualUpdate).toHaveBeenCalledTimes(1));
    const patch = vi.mocked(collabVisualUpdate).mock.calls[0][2] as {
      sourceContent: string;
    };
    const saved = JSON.parse(patch.sourceContent);
    expect(saved.edges).toHaveLength(2);
    expect(saved.edges[1]).toMatchObject({ from: "n2", to: "n1" });
  });

  it("撤销可以回退新增节点", () => {
    mockSaved();
    render(<GraphEditor doc={DOC} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "添加判断节点" }));
    expect(screen.getAllByTestId("graph-node")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(screen.getAllByTestId("graph-node")).toHaveLength(2);
  });

  it("平移使用屏幕像素并与已缩放的节点拖拽相互独立", () => {
    render(<GraphEditor doc={DOC} onSaved={() => undefined} />);
    const canvas = screen.getByTestId("graph-canvas");
    const world = canvas.querySelector<HTMLElement>(".shared-graph-world")!;
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 32, clientY: 21, pointerId: 1 });
    fireEvent.pointerCancel(canvas, { pointerId: 1 });
    expect(world.style.transform).toBe("translate(22px, 11px) scale(1.1)");
    expect((screen.getByRole("button", { name: /保存/ }) as HTMLButtonElement).disabled).toBe(true);

    const node = screen.getAllByTestId("graph-node")[0];
    fireEvent.pointerDown(node, { clientX: 100, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(node, { clientX: 122, clientY: 111, pointerId: 2 });
    fireEvent.lostPointerCapture(node, { pointerId: 2 });
    fireEvent.pointerMove(node, { clientX: 180, clientY: 170, pointerId: 2 });
    expect(node.style.left).toBe("120px");
    expect(node.style.top).toBe("110px");
    expect(world.style.transform).toBe("translate(22px, 11px) scale(1.1)");
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(node.style.left).toBe("100px");
    fireEvent.click(screen.getByRole("button", { name: "重做" }));
    expect(node.style.left).toBe("120px");
  });

  it("AI 提案仍基于已提交版本，用户明确确认后才写入原来的保存协议", async () => {
    mockSaved();
    const proposedContent = JSON.stringify({ ...JSON.parse(DOC.sourceContent), nodes: [] });
    vi.mocked(collabAiModify).mockResolvedValueOnce({
      documentId: DOC.id, baseRevision: DOC.revision, kind: "flowchart",
      proposedContent, summary: "删除所选节点",
      job: {
        id: "test-ai", projectId: DOC.projectId, planId: null, documentId: DOC.id,
        kind: "modify", provider: "local", model: "rule", prompt: "删除开始", paramsJson: "{}",
        status: "succeeded", resultJson: null, errorCode: null, errorMessage: null,
        costUnits: 0, createdBy: "user", createdAt: "", updatedAt: "",
      },
    });
    const saved = vi.fn();
    render(<GraphEditor doc={DOC} onSaved={saved} />);
    const node = screen.getAllByTestId("graph-node")[0];
    fireEvent.pointerDown(node, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(node, { pointerId: 1 });
    fireEvent.click(screen.getByRole("button", { name: "AI 修改选中节点" }));
    fireEvent.change(screen.getByPlaceholderText(/新增节点并连接到选中节点/), { target: { value: "删除开始" } });
    fireEvent.click(screen.getByRole("button", { name: "生成建议" }));
    await screen.findByText("删除所选节点");
    expect(collabAiModify).toHaveBeenCalledWith(DOC.id, "删除开始", ["n1"]);
    expect(collabVisualUpdate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认应用" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(collabVisualUpdate).toHaveBeenCalledExactlyOnceWith(DOC.id, DOC.revision, {
      sourceContent: proposedContent, authoringMode: "ai_assisted", aiJobId: "test-ai",
    }, "删除所选节点");
  });

  it("没有修改时保存按钮禁用，不产生空版本", () => {
    mockSaved();
    render(<GraphEditor doc={DOC} onSaved={() => undefined} />);
    const save = screen.getByRole("button", { name: /保存/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(collabVisualUpdate).not.toHaveBeenCalled();
  });
});
