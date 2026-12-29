/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComicWorkflowPanel } from "./ComicWorkflowPanel";
import type { CreativeModuleProps } from "../types";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { connectionProblem, episodeTemplate, exportWorkflow, importWorkflow, type ComicWorkflow } from "./comicWorkflow";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));

const props: CreativeModuleProps = { projectId: "comic-1", projectName: "最后一种打法", kind: "ai_comic",
  archived: false, rootPath: null, rootExists: false, devProjectId: null,
  onNotice: vi.fn(), switchModule: vi.fn() };

const existing: ComicWorkflow = { ...episodeTemplate(), id: "board-a", projectId: props.projectId,
  updatedAt: "2026-12-11T01:30:00Z", revision: 3 };

afterEach(cleanup);
beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation((command: string, args: { projectId: string; input?: object }) => {
    if (command === "comic_workflow_list") return Promise.resolve({ workflows: [] });
    if (command === "comic_media_list") return Promise.resolve({ versions: [] });
    if (command === "comic_workflow_save") return Promise.resolve({
      workflow: { ...args.input, id: "new-board", projectId: args.projectId, revision: 1, updatedAt: "now" },
    });
    return Promise.reject(new Error(command));
  });
});

describe("漫剧工作流画布", () => {
  it("新建工作流节点、连接并保存为项目资产", async () => {
    render(<ComicWorkflowPanel {...props} />);
    const create = await screen.findByRole("button", { name: "新建空白画布" });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    expect(dirtyModuleGuard()?.label()).toBe("漫剧工作流画布");
    fireEvent.change(screen.getByRole("textbox", { name: "画布名称" }), { target: { value: "开场分镜" } });
    const palette = within(screen.getByLabelText("添加工作流节点"));
    fireEvent.click(palette.getByRole("button", { name: "剧本" }));
    fireEvent.click(palette.getByRole("button", { name: "分镜" }));
    fireEvent.click(screen.getByRole("button", { name: "剧本：剧本" }));
    fireEvent.click(screen.getByRole("button", { name: "从此节点连线" }));
    fireEvent.click(screen.getByRole("button", { name: "分镜：分镜" }));
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await screen.findByText("已保存到画布资产。");
    expect(dirtyModuleGuard()).toBeNull();
    expect(invoke).toHaveBeenCalledWith("comic_workflow_save", expect.objectContaining({
      projectId: "comic-1", input: expect.objectContaining({ title: "开场分镜",
        nodes: [expect.objectContaining({ kind: "script" }), expect.objectContaining({ kind: "storyboard" })],
        edges: [expect.objectContaining({ from: expect.any(String), to: expect.any(String) })] }),
    }));
    expect(screen.getByRole("button", { name: /开场分镜.*v1/ }).getAttribute("aria-current")).toBe("page");
  });

  it("复制只新建草稿；归档后只读；保存失败保留草稿", async () => {
    invoke.mockResolvedValueOnce({ workflows: [existing] });
    const { rerender } = render(<ComicWorkflowPanel {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "复制为新画布" }));
    expect((screen.getByRole("textbox", { name: "画布名称" }) as HTMLInputElement).value).toBe(existing.title + " 副本");
    expect(invoke.mock.calls.some(([name]) => name === "comic_workflow_save")).toBe(false);
    invoke.mockRejectedValueOnce(new Error("版本过期"));
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    expect((await screen.findByRole("alert")).textContent).toContain("版本过期");
    expect((screen.getByRole("textbox", { name: "画布名称" }) as HTMLInputElement).value).toBe(existing.title + " 副本");
    rerender(<ComicWorkflowPanel {...props} archived />);
    expect((screen.getByRole("button", { name: "保存画布" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("textbox", { name: "画布名称" }) as HTMLInputElement).readOnly).toBe(true);
  });

  it("项目切换不使用旧项目的画布与迟到响应", async () => {
    let resolveOld!: (value: { workflows: ComicWorkflow[] }) => void;
    invoke.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    const { rerender } = render(<ComicWorkflowPanel {...props} />);
    rerender(<ComicWorkflowPanel {...props} projectId="comic-2" />);
    await screen.findByText("从一张画布开始");
    await act(async () => resolveOld({ workflows: [existing] }));
    await waitFor(() => expect(screen.queryByText(existing.title)).toBeNull());
    expect(invoke).toHaveBeenCalledWith("comic_workflow_list", { projectId: "comic-2" });
  });
});

describe("画布作为资产", () => {
  it("保留同项目素材引用；跨项目导入只复制图，不复制文件或外部素材引用", () => {
    const source = { ...existing, nodes: existing.nodes.map((node, index) => index ? node : { ...node, assetIds: ["media-1"] }) };
    const raw = exportWorkflow(source);
    expect(raw).not.toContain("board-a");
    expect(importWorkflow(raw, "comic-1").draft.nodes[0].assetIds).toEqual(["media-1"]);
    const imported = importWorkflow(raw, "comic-2");
    expect(imported.detached).toBe(true);
    expect(imported.draft.nodes[0].assetIds).toEqual([]);
    expect(imported.draft.edges).toEqual(source.edges);
  });

  it("拒绝重复连线、无效端点及形成循环的连线", () => {
    const [a, b] = existing.nodes;
    expect(connectionProblem(existing.nodes, existing.edges, a.id, b.id)).toContain("已存在");
    expect(connectionProblem(existing.nodes, existing.edges, b.id, a.id)).toContain("循环");
    expect(connectionProblem(existing.nodes, existing.edges, a.id, "lost")).toContain("找不到");
    expect(() => importWorkflow(exportWorkflow({ ...existing, edges: [
      ...existing.edges, { id: "loop", from: b.id, to: a.id },
    ] }), "comic-1")).toThrow("成环");
  });
});
