/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../../../lib/bridge";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import GameProductionItemEditor, { type GameProductionItemEditorProps } from "./GameProductionItemEditor";

const item: WorkspaceItem = {
  id: "item-a", projectId: "project-a", parentId: "parent-a", title: "制作角色动作",
  stage: "制作", status: "doing", sortOrder: 7, revision: 4,
  metadataJson: JSON.stringify({ category: "animation", owner: "小王", progress: 30,
    assetId: "asset-a", custom: { keep: [1, 2] } }),
  createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-07T00:00:00Z",
};

function props(overrides: Partial<GameProductionItemEditorProps> = {}): GameProductionItemEditorProps {
  return {
    projectId: item.projectId, item: null, archived: false, stages: ["制作", "测试"],
    onSave: vi.fn(async () => "ok" as const), onClose: vi.fn(), ...overrides,
  };
}

function select(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(screen.getByRole("option", { name: option }));
}

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(cleanup);

describe("游戏制作事项统一表单", () => {
  it("新建保存全部业务字段，经统一 saveItem 写入且不携带旧 revision", async () => {
    const onSave = vi.fn<GameProductionItemEditorProps["onSave"]>(async () => "ok" as const);
    const onClose = vi.fn();
    render(<GameProductionItemEditor {...props({ onSave, onClose })} />);
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "  制作主角  " } });
    fireEvent.change(screen.getByLabelText("阶段"), { target: { value: "制作" } });
    select("分类", "角色");
    select("状态", "进行中");
    fireEvent.change(screen.getByLabelText("负责人"), { target: { value: " 小李 " } });
    fireEvent.change(screen.getByLabelText("进度（%）"), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSave).toHaveBeenCalledWith({ title: "制作主角", stage: "制作", status: "doing",
      parentId: null, sortOrder: undefined, metadataJson: JSON.stringify({ category: "character", owner: "小李", progress: 25 }) });
  });

  it("编辑携带打开时 revision、父子关系和排序，保留未知 metadata 键及关联", async () => {
    const onSave = vi.fn<GameProductionItemEditorProps["onSave"]>(async () => "ok" as const);
    render(<GameProductionItemEditor {...props({ item, currentItem: item, onSave })} />);
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "完成角色动作" } });
    select("分类", "角色");
    select("状态", "完成");
    fireEvent.change(screen.getByLabelText("负责人"), { target: { value: "小刘" } });
    fireEvent.change(screen.getByLabelText("进度（%）"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    const saved = onSave.mock.calls[0][0];
    expect(saved).toMatchObject({ id: item.id, expectedRevision: 4, parentId: "parent-a", sortOrder: 7,
      title: "完成角色动作", stage: "制作", status: "done" });
    expect(JSON.parse(saved.metadataJson!)).toEqual({ category: "character", owner: "小刘", progress: 100,
      assetId: "asset-a", custom: { keep: [1, 2] } });
  });

  it("空标题、越界和小数进度不提交，并将错误关联到输入", async () => {
    const onSave = vi.fn<GameProductionItemEditorProps["onSave"]>(async () => "ok" as const);
    render(<GameProductionItemEditor {...props({ onSave })} />);
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    const title = screen.getByLabelText("事项标题");
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(title);
    fireEvent.change(title, { target: { value: "事项" } });
    for (const value of ["101", "-1", "2.5"]) {
      fireEvent.change(screen.getByLabelText("进度（%）"), { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
      expect(screen.getByText("进度须为 0–100 的整数。")).toBeTruthy();
    }
    expect(onSave).not.toHaveBeenCalled();
  });

  it("失败、stale 与异常均保留草稿，保存中禁止重复提交和关闭", async () => {
    const request = pending<"failed">();
    const onSave = vi.fn().mockReturnValueOnce(request.promise).mockResolvedValueOnce("stale")
      .mockRejectedValueOnce(new Error("revision conflict"));
    const onClose = vi.fn();
    render(<GameProductionItemEditor {...props({ onSave, onClose })} />);
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "保留草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    fireEvent.submit(screen.getByLabelText("事项标题").closest("form")!);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onSave).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => request.resolve("failed"));
    expect(screen.getByRole("alert").textContent).toContain("保存失败");
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("项目已切换"));
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("revision conflict"));
    expect((screen.getByLabelText("事项标题") as HTMLInputElement).value).toBe("保留草稿");
  });

  it("草稿接入模块守卫，取消需明确放弃，继续编辑不会关闭", () => {
    const onClose = vi.fn();
    render(<GameProductionItemEditor {...props({ onClose })} />);
    expect(dirtyModuleGuard()).toBeNull();
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "草稿" } });
    expect(dirtyModuleGuard()?.label()).toBe("新建制作事项");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("dialog", { name: "放弃制作事项草稿？" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃草稿" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("游戏制作事项旧数据与并发保护", () => {
  it("未知分类和未知类型 metadata 在仅改标题时保持原样", async () => {
    const legacy = { ...item, metadataJson: JSON.stringify({ category: "legacy-custom", owner: ["旧负责人"], progress: "旧进度", link: "ref" }) };
    const onSave = vi.fn<GameProductionItemEditorProps["onSave"]>(async () => "ok" as const);
    render(<GameProductionItemEditor {...props({ item: legacy, currentItem: legacy, onSave })} />);
    expect(screen.getByRole("combobox", { name: "分类" }).textContent).toContain("自定义分类：legacy-custom");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "修订标题" } });
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0].metadataJson).toBe(legacy.metadataJson);
  });

  it("损坏 metadata 不重建或清空，允许基础字段编辑", async () => {
    const broken = { ...item, metadataJson: "{broken legacy" };
    const onSave = vi.fn<GameProductionItemEditorProps["onSave"]>(async () => "ok" as const);
    render(<GameProductionItemEditor {...props({ item: broken, currentItem: broken, onSave })} />);
    expect((screen.getByLabelText("负责人") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/旧事项元数据无法解析/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "基础修订" } });
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0].metadataJson).toBe(broken.metadataJson);
  });

  it.each(["revision", "deleted", "project"])("%s 变化不覆盖草稿、不带新 revision 偷渡保存", (scenario) => {
    const onSave = vi.fn<GameProductionItemEditorProps["onSave"]>(async () => "ok" as const);
    const initialProps = props({ item, currentItem: item, onSave });
    const { rerender } = render(<GameProductionItemEditor {...initialProps} />);
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "自己的草稿" } });
    rerender(<GameProductionItemEditor {...initialProps}
      currentItem={scenario === "deleted" ? undefined : { ...item, revision: 5 }}
      projectId={scenario === "project" ? "project-b" : item.projectId} />);
    expect(screen.getByRole("alert").textContent).toContain("请关闭后重新编辑最新版本");
    fireEvent.submit(screen.getByLabelText("事项标题").closest("form")!);
    expect(onSave).not.toHaveBeenCalled();
    expect((screen.getByLabelText("事项标题") as HTMLInputElement).value).toBe("自己的草稿");
  });

  it("打开期间归档立即只读，保留草稿且禁止保存", () => {
    const onSave = vi.fn<GameProductionItemEditorProps["onSave"]>(async () => "ok" as const);
    const initialProps = props({ item, currentItem: item, onSave });
    const { rerender } = render(<GameProductionItemEditor {...initialProps} />);
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "未提交" } });
    rerender(<GameProductionItemEditor {...initialProps} archived />);
    expect((screen.getByLabelText("事项标题") as HTMLInputElement).disabled).toBe(true);
    fireEvent.submit(screen.getByLabelText("事项标题").closest("form")!);
    expect(onSave).not.toHaveBeenCalled();
    expect((screen.getByLabelText("事项标题") as HTMLInputElement).value).toBe("未提交");
  });

  it("卸载后旧保存完成不会关闭新编辑器", async () => {
    const request = pending<"ok">();
    const onClose = vi.fn();
    const { unmount } = render(<GameProductionItemEditor {...props({ onSave: () => request.promise, onClose })} />);
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "旧项目事项" } });
    fireEvent.click(screen.getByRole("button", { name: "保存事项" }));
    unmount();
    await act(async () => request.resolve("ok"));
    expect(onClose).not.toHaveBeenCalled();
  });
});
