/** @vitest-environment jsdom */
import { api, baseProps, detail, object } from "./fixtures";
import GameContentDialog from "../../GameContentDialog";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("内容对象归档与恢复", () => {
  it("编辑期间项目转为归档后卸载写表单，只保留只读对象", async () => {
    const { rerender } = render(
      <GameContentDialog {...baseProps} initialObjectId="o1" />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    expect(screen.getByLabelText("对象名称")).toBeTruthy();
    rerender(
      <GameContentDialog {...baseProps} initialObjectId="o1" archived />,
    );
    expect(screen.queryByLabelText("对象名称")).toBeNull();
    expect(screen.queryByRole("button", { name: "保存修改" })).toBeNull();
    expect(screen.getByRole("heading", { name: "战斗系统" })).toBeTruthy();
  });
  it("归档经统一确认框，取消不写，确认携带当前 revision", async () => {
    render(<GameContentDialog {...baseProps} initialObjectId="o1" />);
    fireEvent.click(await screen.findByRole("button", { name: "归档" }));
    let confirmation = screen.getByRole("dialog", { name: "确认归档" });
    expect(confirmation.textContent).toContain("不会删除关联关系与文件");
    fireEvent.click(within(confirmation).getByRole("button", { name: "取消" }));
    expect(api.gameContentSetLifecycle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "归档" }));
    confirmation = screen.getByRole("dialog", { name: "确认归档" });
    fireEvent.click(
      within(confirmation).getByRole("button", { name: "确认归档" }),
    );
    await waitFor(() =>
      expect(api.gameContentSetLifecycle).toHaveBeenCalledWith({
        id: "o1",
        archived: true,
        expectedRevision: 1,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "确认归档" })).toBeNull(),
    );
  });

  it("归档失败保留确认框并在框内显示原因，可直接重试", async () => {
    api.gameContentSetLifecycle.mockRejectedValueOnce(
      new Error("对象版本已变化"),
    );
    render(<GameContentDialog {...baseProps} initialObjectId="o1" />);
    fireEvent.click(await screen.findByRole("button", { name: "归档" }));
    const confirmation = screen.getByRole("dialog", { name: "确认归档" });
    fireEvent.click(
      within(confirmation).getByRole("button", { name: "确认归档" }),
    );
    expect(await within(confirmation).findByRole("alert")).toHaveProperty(
      "textContent",
      "对象版本已变化",
    );
    expect(
      (
        within(confirmation).getByRole("button", {
          name: "确认归档",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("恢复归档对象继续使用既有生命周期接口和 revision", async () => {
    api.gameContentGet.mockResolvedValue(
      detail({ object: object({ lifecycleStatus: "archived", revision: 8 }) }),
    );
    render(<GameContentDialog {...baseProps} initialObjectId="o1" />);
    fireEvent.click(await screen.findByRole("button", { name: "恢复为草稿" }));
    await waitFor(() =>
      expect(api.gameContentSetLifecycle).toHaveBeenCalledWith({
        id: "o1",
        archived: false,
        expectedRevision: 8,
      }),
    );
  });
});
