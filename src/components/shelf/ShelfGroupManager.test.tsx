/**
 * @vitest-environment jsdom
 */
//! ShelfGroupManager：新建、重命名、外观保存、上下移动与危险删除。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ShelfGroupManager from "./ShelfGroupManager";
import type { ShelfGroup } from "../../lib/bridge";

function group(overrides: Partial<ShelfGroup> = {}): ShelfGroup {
  return {
    id: "g-1",
    name: "工作",
    builtin: false,
    sort_order: 1,
    item_count: 2,
    icon_key: "briefcase",
    color_token: "blue",
    file_count: 2,
    folder_count: 0,
    ...overrides,
  };
}

const groups = [group(), group({ id: "shelf-default", name: "默认", builtin: true, sort_order: 2 })];

afterEach(cleanup);

describe("ShelfGroupManager", () => {
  it("新建分区调用 onCreate，重命名与外观保存调用 onRename", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => undefined);
    const onRename = vi.fn(async () => undefined);
    const onAppearance = vi.fn(async () => undefined);
    render(
      <ShelfGroupManager
        open
        groups={groups}
        onClose={vi.fn()}
        onCreate={onCreate}
        onRename={onRename}
        onDelete={vi.fn(async () => undefined)}
        onAppearance={onAppearance}
        onReorder={vi.fn(async () => undefined)}
        onDeliver={vi.fn()}
      />,
    );

    await user.type(screen.getByPlaceholderText("新分区名称（1~40 字符）"), "学习");
    await user.click(screen.getByRole("button", { name: /新建/ }));
    expect(onCreate).toHaveBeenCalledWith("学习");

    const nameInput = screen.getByLabelText("名称");
    await user.clear(nameInput);
    await user.type(nameInput, "工作区");
    await user.click(screen.getByRole("button", { name: "保存分区名称" }));
    expect(onRename).toHaveBeenCalledWith("g-1", "工作区");

    await user.click(screen.getByRole("button", { name: "选择图标 star" }));
    await user.click(screen.getByRole("button", { name: "选择颜色 green" }));
    await user.click(screen.getByRole("button", { name: "保存外观" }));
    expect(onAppearance).toHaveBeenCalledWith("g-1", "star", "green");
  });

  it("上移提交完整分区顺序；删除分区调用 onDelete", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn(async () => undefined);
    const onDelete = vi.fn(async () => undefined);
    render(
      <ShelfGroupManager
        open
        groups={groups}
        onClose={vi.fn()}
        onCreate={vi.fn(async () => undefined)}
        onRename={vi.fn(async () => undefined)}
        onDelete={onDelete}
        onAppearance={vi.fn(async () => undefined)}
        onReorder={onReorder}
        onDeliver={vi.fn()}
      />,
    );

    const upButtons = screen.getAllByRole("button", { name: "上移分区" });
    const enabledUp = upButtons.find((button) => !button.hasAttribute("disabled"));
    expect(enabledUp).toBeTruthy();
    await user.click(enabledUp as HTMLElement);
    expect(onReorder).toHaveBeenCalledWith(["shelf-default", "g-1"]);

    await user.click(screen.getByRole("button", { name: "删除分区" }));
    expect(onDelete).toHaveBeenCalledWith("g-1");
  });
});
