/** @vitest-environment jsdom */
import {
  api,
  baseProps,
  object,
  detail,
  itemLink,
  openObjectView,
} from "./fixtures";
import GameContentDialog from "../../GameContentDialog";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { GameContentDetail, GameContentLink } from "../../types";

describe("Game content navigation", () => {
  it("同一对象编辑后取消仍保留工程页与未提交草稿", async () => {
    render(<GameContentDialog {...baseProps} />);
    await openObjectView("工程与事项");
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "待确认的实现归属" },
    });
    const reads = api.gameContentLinkList.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("对象名称"), {
      target: { value: "放弃的对象名称" },
    });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(
      screen
        .getByRole("tab", { name: "工程与事项" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect((screen.getByLabelText("关联角色") as HTMLInputElement).value).toBe(
      "待确认的实现归属",
    );
    expect(api.gameContentLinkList).toHaveBeenCalledTimes(reads);
    expect(api.gameContentSave).not.toHaveBeenCalled();
  });
  it("对象工作台使用键盘切页签，返回时保留未提交的工程表单，不重新读取对象", async () => {
    render(<GameContentDialog {...baseProps} />);
    await openObjectView("工程与事项");
    const production = screen.getByRole("tab", { name: "工程与事项" });
    const playtest = screen.getByRole("tab", { name: "试玩反馈" });
    const before = api.gameContentGet.mock.calls.length;
    expect(production.getAttribute("aria-selected")).toBe("true");
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "未提交的工程说明" },
    });

    production.focus();
    fireEvent.keyDown(production, { key: "ArrowRight" });
    expect(document.activeElement).toBe(playtest);
    expect(playtest.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "试玩反馈" }).id).toBe(
      playtest.getAttribute("aria-controls"),
    );
    await waitFor(() =>
      expect(api.gameContentPlaytestSessionList).toHaveBeenCalledTimes(1),
    );
    fireEvent.keyDown(playtest, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(production);
    expect(production.getAttribute("aria-selected")).toBe("true");
    expect((screen.getByLabelText("关联角色") as HTMLInputElement).value).toBe(
      "未提交的工程说明",
    );
    expect(api.gameContentGet).toHaveBeenCalledTimes(before);
    expect(api.gameContentLinkCreate).not.toHaveBeenCalled();
  });

  it("切换对象时立即隔离旧详情和草稿，等待当前对象的读取", async () => {
    const child = object({
      id: "o2",
      name: "招式机制",
      objectType: "mechanic",
      parentObjectId: "o1",
    });
    let resolveChild!: (value: GameContentDetail) => void;
    const pending = new Promise<GameContentDetail>((resolve) => {
      resolveChild = resolve;
    });
    api.gameContentGet.mockImplementation((id: string) =>
      id === "o1" ? Promise.resolve(detail({ children: [child] })) : pending,
    );
    render(<GameContentDialog {...baseProps} />);
    await openObjectView("工程与事项");
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "仅首个对象的未提交说明" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "内容设计" }));
    fireEvent.click(await screen.findByRole("button", { name: "招式机制" }));

    expect(screen.queryByRole("heading", { name: "战斗系统" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "工程与事项" })).toBeNull();
    expect(screen.getByText("正在加载对象详情…")).toBeTruthy();
    await act(async () => {
      resolveChild(detail({ object: child }));
    });
    expect(
      await screen.findByRole("heading", { name: "招式机制" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "工程与事项" }));
    expect((screen.getByLabelText("关联角色") as HTMLInputElement).value).toBe(
      "",
    );
  });

  it("项目变化时卸载旧对象工作台，拒绝不属于新项目的详情结果", async () => {
    const { rerender } = render(
      <GameContentDialog {...baseProps} initialObjectId="o1" />,
    );
    expect(
      await screen.findByRole("heading", { name: "战斗系统" }),
    ).toBeTruthy();
    api.gameContentGet.mockResolvedValueOnce(detail());
    rerender(
      <GameContentDialog {...baseProps} projectId="p2" initialObjectId="o1" />,
    );
    expect(screen.queryByRole("heading", { name: "战斗系统" })).toBeNull();
    expect(
      await screen.findByText("对象详情与当前项目或对象不匹配"),
    ).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "内容设计" })).toBeNull();
  });

  it("父层写入完成前不允许换对象，避免其回调清掉下个对象草稿", async () => {
    const child = object({
      id: "o2",
      name: "招式机制",
      objectType: "mechanic",
      parentObjectId: "o1",
    });
    api.gameContentGet.mockImplementation((id: string) =>
      Promise.resolve(
        id === "o1" ? detail({ children: [child] }) : detail({ object: child }),
      ),
    );
    let finish!: (value: GameContentLink) => void;
    const writing = new Promise<GameContentLink>((resolve) => {
      finish = resolve;
    });
    api.gameContentLinkCreate.mockReturnValueOnce(writing);
    render(<GameContentDialog {...baseProps} />);
    await openObjectView("工程与事项");
    fireEvent.click(screen.getByLabelText("关联目标"));
    fireEvent.click(await screen.findByText("程序：闪避判定 · 灰盒"));
    fireEvent.click(screen.getByText("添加关联"));
    expect(api.gameContentLinkCreate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "内容设计" }));
    const nextObject = screen.getByRole("button", {
      name: "招式机制",
    }) as HTMLButtonElement;
    expect(nextObject.disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "返回目录" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(nextObject);
    expect(api.gameContentGet).not.toHaveBeenCalledWith("o2");

    await act(async () => {
      finish(itemLink());
    });
    expect(nextObject.disabled).toBe(false);
    fireEvent.click(nextObject);
    expect(
      await screen.findByRole("heading", { name: "招式机制" }),
    ).toBeTruthy();
  });
});
