// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectSettingsLifecycle } from "./ProjectSettingsLifecycle";

afterEach(cleanup);

function setup(archived = false) {
  const callbacks = {
    onArchive: vi.fn(async () => true), onRestore: vi.fn(async () => true), onDelete: vi.fn(async () => true),
  };
  render(<ProjectSettingsLifecycle projectName="精确项目名" archived={archived} {...callbacks} />);
  return callbacks;
}

describe("项目设置生命周期确认", () => {
  it.each([false, true])("归档和恢复先确认，取消不写入（archived=%s）", async (archived) => {
    const actions = setup(archived);
    const launch = archived ? "恢复为进行中" : "归档项目";
    const title = archived ? "恢复项目？" : "归档项目？";
    const confirm = archived ? "确认恢复" : "确认归档";
    const action = archived ? actions.onRestore : actions.onArchive;

    fireEvent.click(screen.getByRole("button", { name: launch }));
    const dialog = within(screen.getByRole("dialog", { name: title }));
    expect(dialog.getByText("精确项目名")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "取消" }));
    expect(action).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: launch }));
    fireEvent.click(screen.getByRole("button", { name: confirm }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: title })).toBeNull());
    expect(action).toHaveBeenCalledTimes(1);
    expect(archived ? actions.onArchive : actions.onRestore).not.toHaveBeenCalled();
    expect(actions.onDelete).not.toHaveBeenCalled();
  });

  it("删除第二步才写入，取消无影响，写入失败后保留最终确认并可重试", async () => {
    const { onDelete } = setup();
    onDelete.mockRejectedValueOnce(new Error("未能删除项目")).mockResolvedValueOnce(true);

    function begin() {
      fireEvent.click(screen.getByRole("button", { name: "删除项目" }));
      const impact = within(screen.getByRole("dialog", { name: "查看删除影响" }));
      expect(impact.getByText("精确项目名")).toBeTruthy();
      expect(impact.getByText(/保留全局任务.*外部原始文件及仓库/)).toBeTruthy();
      expect(impact.queryByRole("button", { name: "永久删除" })).toBeNull();
      fireEvent.click(impact.getByRole("button", { name: "继续确认" }));
      return within(screen.getByRole("dialog", { name: "永久删除项目？" }));
    }
    let final = begin();
    expect(final.getByText("精确项目名")).toBeTruthy();
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(final.getByRole("button", { name: "取消" }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    final = begin();
    const cancel = final.getByRole("button", { name: "取消" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(final.getByRole("button", { name: "永久删除" }));
    expect(await final.findByRole("alert")).toHaveProperty("textContent", "未能删除项目");
    expect(onDelete).toHaveBeenCalledTimes(1);
    fireEvent.click(final.getByRole("button", { name: "永久删除" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onDelete).toHaveBeenCalledTimes(2);
  });
});

