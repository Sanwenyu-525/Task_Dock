/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../../../lib/bridge";
import ItemsPanel from "./ItemsPanel";
import type { DevPageProps } from "./pageProps";

const parent: WorkspaceItem = {
  id: "a", projectId: "p", title: "审核筛选条件恢复", stage: "联调", parentId: null,
  status: "todo", metadataJson: "{}", sortOrder: 0, createdAt: "2026-12-01", updatedAt: "2026-12-01",
};
const child: WorkspaceItem = {
  ...parent, id: "b", title: "调整窄窗布局", stage: "界面 / 交互", status: "done", parentId: "a",
};
/** 无子事项的独立事项：删除时不应弹确认框。 */
const lonely: WorkspaceItem = {
  ...parent, id: "c", title: "补独立事项筛选", stage: "联调", parentId: null,
};

function props(overrides: Partial<DevPageProps> = {}) {
  return {
    project: { id: "p", name: "审核项目" }, projectId: "p", items: [parent, child, lonely],
    archived: false, loadStatus: "ready", addItem: vi.fn().mockResolvedValue("ok"), onNotice: vi.fn(),
    ...overrides,
  } as DevPageProps;
}

const search = (value: string) => fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value } });
const detailDelete = () =>
  within(screen.getByRole("dialog", { name: "事项详情弹窗" })).getByRole("button", { name: "删除事项" });

afterEach(cleanup);

describe("开发事项 · 级联删除确认", () => {
  it("级联删除先说明子事项数，取消不动数据", async () => {
    const removeItem = vi.fn().mockResolvedValue("ok");
    render(<ItemsPanel {...props({ removeItem })} />);
    expect(screen.queryByLabelText("事项详情")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `事项 ${parent.title}` }));
    search("审核");
    expect(within(screen.getByLabelText("事项详情")).getByRole("heading", { name: parent.title })).toBeTruthy();
    fireEvent.click(detailDelete());
    const dialog = await screen.findByRole("dialog", { name: /及其 1 个子事项/ });
    expect(dialog.getAttribute("aria-label") ?? dialog.textContent).toContain("及其 1 个子事项");
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog", { name: /及其 1 个子事项/ })).toBeNull();
    expect(screen.getByLabelText("事项详情")).toBeTruthy();
    expect(removeItem).not.toHaveBeenCalled();
  });

  it("确认后才真正删除并提示结果，删除后详情抽屉关闭不自动弹出下一条", async () => {
    const removeItem = vi.fn().mockResolvedValue("ok");
    const onNotice = vi.fn();
    render(<ItemsPanel {...props({ removeItem, onNotice })} />);
    fireEvent.click(screen.getByRole("button", { name: `事项 ${parent.title}` }));
    search("审核");
    fireEvent.click(detailDelete());
    fireEvent.click(within(await screen.findByRole("dialog", { name: /及其 1 个子事项/ })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(removeItem).toHaveBeenCalledTimes(1));
    expect((removeItem.mock.calls[0][0] as WorkspaceItem).id).toBe("a");
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已删除事项")),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByLabelText("事项详情")).toBeNull();
  });

  it("没有子事项时直接删除，不弹确认框", async () => {
    const removeItem = vi.fn().mockResolvedValue("ok");
    render(<ItemsPanel {...props({ removeItem })} />);
    search("独立");
    fireEvent.click(screen.getByRole("button", { name: /事项 补独立事项筛选/ }));
    fireEvent.click(detailDelete());
    await waitFor(() => expect(removeItem).toHaveBeenCalledTimes(1));
    expect((removeItem.mock.calls[0][0] as WorkspaceItem).id).toBe("c");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
