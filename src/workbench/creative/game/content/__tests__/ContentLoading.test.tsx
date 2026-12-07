/** @vitest-environment jsdom */
import { api, baseProps, detail, object, itemLink } from "./fixtures";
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

describe("内容对象工作流按需读取与隔离", () => {
  it("外部入口重新指向已打开的同一对象时保留详情与草稿，不清空后卡住加载", async () => {
    const { rerender } = render(<GameContentDialog {...baseProps} />);
    fireEvent.click(await screen.findByText("战斗系统"));
    fireEvent.click(await screen.findByRole("tab", { name: "工程与事项" }));
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "仍属于当前对象" },
    });
    rerender(<GameContentDialog {...baseProps} initialObjectId="o1" />);
    expect(screen.getByRole("heading", { name: "战斗系统" })).toBeTruthy();
    expect((screen.getByLabelText("关联角色") as HTMLInputElement).value).toBe(
      "仍属于当前对象",
    );
    expect(api.gameContentGet).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("正在加载对象详情…")).toBeNull();
  });
  it("目录和设计只读当前所需数据，首次进入制作后读取关联与影响，切回不重复读取", async () => {
    render(<GameContentDialog {...baseProps} />);
    fireEvent.click(await screen.findByText("战斗系统"));
    expect(
      await screen.findByRole("heading", { name: "战斗系统" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(api.gameContentDesignVersionList).toHaveBeenCalledTimes(1),
    );
    for (const read of [
      api.workspaceItemList,
      api.gameAssetList,
      api.gameContentLinkList,
      api.gameContentImplementationList,
      api.gameContentImpactAnalysis,
      api.gameContentPlaytestSessionList,
      api.gameContentTestCaseList,
      api.gameContentAcceptanceOverview,
    ]) {
      expect(read).not.toHaveBeenCalled();
    }

    fireEvent.click(screen.getByRole("tab", { name: "工程与事项" }));
    await waitFor(() =>
      expect(api.gameContentImpactAnalysis).toHaveBeenCalledTimes(1),
    );
    expect(api.workspaceItemList).toHaveBeenCalledTimes(1);
    expect(api.gameAssetList).toHaveBeenCalledTimes(1);
    expect(api.gameContentLinkList).toHaveBeenCalledTimes(1);
    expect(api.gameContentImplementationList).toHaveBeenCalledTimes(1);
    expect(api.gameContentPlaytestSessionList).not.toHaveBeenCalled();
    expect(api.gameContentTestCaseList).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "内容设计" }));
    fireEvent.click(screen.getByRole("tab", { name: "工程与事项" }));
    expect(api.gameContentImpactAnalysis).toHaveBeenCalledTimes(1);
    expect(api.gameContentGet).toHaveBeenCalledTimes(1);
  });

  it("旧关联读取在返回目录后完成，不进入后来打开的对象", async () => {
    const second = object({ id: "o2", name: "港口关卡", objectType: "level" });
    api.gameContentList.mockResolvedValue({
      objects: [object(), second],
      total: 2,
    });
    api.gameContentGet.mockImplementation((id: string) =>
      Promise.resolve(detail({ object: id === "o1" ? object() : second })),
    );
    let complete!: (value: { links: GameContentLink[]; total: number }) => void;
    const pending = new Promise<{ links: GameContentLink[]; total: number }>(
      (resolve) => {
        complete = resolve;
      },
    );
    api.gameContentLinkList.mockImplementation(
      ({ objectId }: { objectId: string }) =>
        objectId === "o1" ? pending : Promise.resolve({ links: [], total: 0 }),
    );
    render(
      <GameContentDialog
        {...baseProps}
        initialObjectId="o1"
        initialView="production"
      />,
    );
    await waitFor(() =>
      expect(api.gameContentLinkList).toHaveBeenCalledTimes(1),
    );
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "首个对象的草稿" },
    });
    fireEvent.click(screen.getByRole("button", { name: "返回目录" }));
    fireEvent.click(await screen.findByText("港口关卡"));
    expect(
      await screen.findByRole("heading", { name: "港口关卡" }),
    ).toBeTruthy();
    expect((screen.getByLabelText("关联角色") as HTMLInputElement).value).toBe(
      "",
    );
    await act(async () => {
      complete({
        links: [itemLink({ targetTitle: "迟到的旧关联" })],
        total: 1,
      });
    });
    expect(screen.queryByText("迟到的旧关联")).toBeNull();
    expect(screen.getByRole("heading", { name: "港口关卡" })).toBeTruthy();
  });

  it("同项目外部切换对象后，迟到的旧详情和错误不会覆盖新详情", async () => {
    let rejectOld!: (error: Error) => void;
    const old = new Promise<GameContentDetail>((_, reject) => {
      rejectOld = reject;
    });
    const second = object({ id: "o2", name: "新对象" });
    api.gameContentGet.mockImplementation((id: string) =>
      id === "o1" ? old : Promise.resolve(detail({ object: second })),
    );
    const { rerender } = render(
      <GameContentDialog {...baseProps} initialObjectId="o1" />,
    );
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));
    rerender(<GameContentDialog {...baseProps} initialObjectId="o2" />);
    expect(await screen.findByRole("heading", { name: "新对象" })).toBeTruthy();
    await act(async () => {
      rejectOld(new Error("旧对象读取失败"));
    });
    expect(screen.queryByText("旧对象读取失败")).toBeNull();
    expect(screen.getByRole("heading", { name: "新对象" })).toBeTruthy();
  });

  it("候选读取失败显示重试，避免把错误当作没有事项或资源", async () => {
    api.workspaceItemList.mockRejectedValueOnce(new Error("事项服务不可用"));
    render(
      <GameContentDialog
        {...baseProps}
        initialObjectId="o1"
        initialView="production"
      />,
    );
    expect(
      await screen.findByText("关联候选加载失败：事项服务不可用"),
    ).toBeTruthy();
    expect(
      screen.queryByText("暂无可关联的制作事项；事项在「制作事项」模块维护。"),
    ).toBeNull();
    expect(
      screen.queryByText("暂无可引用资源；先在「游戏资源」模块登记真实文件。"),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(api.workspaceItemList).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText("关联候选加载失败：事项服务不可用")).toBeNull(),
    );
    expect(
      (screen.getByLabelText("关联目标") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("归档对象的关系只读，所有工作流继续可查看", async () => {
    api.gameContentGet.mockResolvedValue(
      detail({
        object: object({ lifecycleStatus: "archived" }),
        relations: [
          {
            id: "r1",
            projectId: "p1",
            sourceObjectId: "o1",
            targetObjectId: "o2",
            relationType: "depends_on",
            note: "",
            createdAt: "",
            updatedAt: "",
          },
        ],
      }),
    );
    render(<GameContentDialog {...baseProps} initialObjectId="o1" />);
    expect(
      await screen.findByText("对象已归档：只读，恢复为草稿后才能编辑。"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "删除关系" })).toBeNull();
    expect(screen.queryByRole("button", { name: "添加关系" })).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(5);
  });
});
