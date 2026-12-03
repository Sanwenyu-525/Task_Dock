/**
 * @vitest-environment jsdom
 */
//! P0-B：工作空间内 VisualWorkbench 的入口契约。
//! 覆盖 08 §2.9（A→B 切换后迟到响应不覆盖）、§7.14（归档只读）与 scope A→B 唯一解析。

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
}));

vi.mock("../../lib/collab", () => bridge);
vi.mock("../collab/VisualViewer", () => ({
  default: ({ doc, readOnly }: { doc: VisualDocument; readOnly?: boolean }) => (
    <div data-testid="visual-viewer">
      {doc.title}:{readOnly ? "readonly" : "editable"}
    </div>
  ),
}));

import VisualWorkbenchPanel from "./VisualWorkbenchPanel";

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
    relation: "related",
    createdBy: "u",
    createdAt: "2026-12-02T00:00:00Z",
  };
}

function scope(planningProjectId: string, archived = false): VisualScope {
  return { workspaceProjectId: "A", planningProjectId, archived };
}

beforeEach(() => {
  for (const fn of Object.values(bridge)) fn.mockReset();
  bridge.collabVisualLinks.mockResolvedValue([]);
});

afterEach(cleanup);

describe("VisualWorkbenchPanel · 工作空间入口", () => {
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
    expect(screen.getByText("计划 B")).toBeTruthy();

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
        : Promise.resolve(scope("B2")),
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
    expect(await screen.findByText("空白流程图")).toBeTruthy();
  });

  it("业务关联：添加与删除都使用当前文档 ID，列表即时更新", async () => {
    bridge.collabVisualScope.mockResolvedValue(scope("B"));
    bridge.collabVisualWorkspaceList.mockResolvedValue({
      items: [doc("D1", "画布")],
      total: 1,
    });
    bridge.collabVisualWorkspaceGet.mockResolvedValue(doc("D1", "画布"));
    bridge.collabVisualLinkAdd.mockResolvedValue(link("L1", "D1"));
    bridge.collabVisualLinkRemove.mockResolvedValue(undefined);
    render(<VisualWorkbenchPanel workspaceProjectId="A" />);

    fireEvent.click(await screen.findByRole("button", { name: /^画布/ }));
    await screen.findByTestId("visual-viewer");
    fireEvent.change(screen.getByLabelText("目标对象 ID"), {
      target: { value: "ISSUE-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加关联" }));

    await waitFor(() =>
      expect(bridge.collabVisualLinkAdd).toHaveBeenCalledWith(
        "D1",
        "issue",
        "ISSUE-1",
        "related",
      ),
    );
    expect(await screen.findByText("ISSUE-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "移除关联 ISSUE-1" }));
    await waitFor(() =>
      expect(bridge.collabVisualLinkRemove).toHaveBeenCalledWith("L1"),
    );
    expect(screen.queryByText("ISSUE-1")).toBeNull();
  });
});
