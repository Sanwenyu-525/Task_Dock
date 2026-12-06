/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  capabilityPickerOptions: vi.fn(), workspaceProjectList: vi.fn(), notesList: vi.fn(), workflowList: vi.fn(),
}));
vi.mock("../../../lib/bridge", () => api);
import { t } from "../../../i18n";
import LinkPickerField from "./LinkPickerField";

beforeEach(() => {
  vi.clearAllMocks();
  api.capabilityPickerOptions.mockResolvedValue({tasks: [{id:"t1", title:"项目任务", status:"active"}]});
  api.workspaceProjectList.mockResolvedValue({projects: [{id:"p1", name:"桌面项目"}, {id:"p2", name:"移动项目"}]});
  api.notesList.mockResolvedValue([]);
  api.workflowList.mockResolvedValue([]);
});
afterEach(cleanup);

describe("知识关联候选与当前视图一致", () => {
  it.each(["", "发布依据"])("保存关联时空标签使用目标名，自定义标签保持原意：%s", async (label) => {
    const onAdd = vi.fn().mockResolvedValue(true);
    render(<LinkPickerField t={t} onAdd={onAdd} />);
    const target = screen.getByRole("combobox", {name:"搜索并选择关联目标"});
    await waitFor(() => expect((target as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(target);
    fireEvent.click(within(screen.getByRole("listbox")).getByText("项目任务"));
    if (label) fireEvent.change(screen.getByLabelText("标签（可选）"), {target:{value:label}});
    fireEvent.click(screen.getByRole("button", {name:"添加关联"}));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("task", "t1", label || "项目任务"));
    expect(api.capabilityPickerOptions).toHaveBeenCalledTimes(1);
  });

  it("项目视图只列任务、项目，项目候选只有当前项目", async () => {
    render(<LinkPickerField t={t} projectId="p1" onAdd={vi.fn()} />);
    await waitFor(() => expect(api.capabilityPickerOptions).toHaveBeenCalledWith("p1"));
    fireEvent.click(screen.getByRole("combobox", {name:"关联目标"}));
    const kinds = screen.getByRole("listbox");
    expect(within(kinds).getAllByRole("option").map(item => item.textContent)).toEqual(["任务", "项目"]);
    fireEvent.click(within(kinds).getByText("项目"));
    await waitFor(() => expect(api.workspaceProjectList).toHaveBeenCalled());
    const target = screen.getByRole("combobox", {name:"搜索并选择关联目标"});
    await waitFor(() => expect((target as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(target);
    const options = screen.getByRole("listbox");
    expect(within(options).getByText("桌面项目")).toBeTruthy();
    expect(within(options).queryByText("移动项目")).toBeNull();
    expect(api.notesList).not.toHaveBeenCalled();
    expect(api.workflowList).not.toHaveBeenCalled();
  });

  it("全部视图管理项目私有库时，也不能选择其他项目", async () => {
    render(<LinkPickerField t={t} ownerProjectId="p2" onAdd={vi.fn()} />);
    fireEvent.click(screen.getByRole("combobox", {name:"关联目标"}));
    const kinds = screen.getByRole("listbox");
    expect(within(kinds).getByText("笔记")).toBeTruthy();
    fireEvent.click(within(kinds).getByText("项目"));
    const target = screen.getByRole("combobox", {name:"搜索并选择关联目标"});
    await waitFor(() => expect((target as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(target);
    expect(screen.getByRole("listbox").textContent).toContain("移动项目");
    expect(screen.getByRole("listbox").textContent).not.toContain("桌面项目");
  });
});
