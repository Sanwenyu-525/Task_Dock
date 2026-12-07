/** @vitest-environment jsdom */
import {
  api,
  baseProps,
  designVersion,
  build,
  openObjectView,
} from "./fixtures";
import GameContentDialog from "../../GameContentDialog";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("Game content versions", () => {
  it("展示设计版本并提交快照说明与作者", async () => {
    api.gameContentDesignVersionList.mockResolvedValue({
      versions: [designVersion(2), designVersion(1)],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    await waitFor(() =>
      expect(screen.getAllByTestId("game-content-design-version")).toHaveLength(
        2,
      ),
    );
    const rows = screen.getAllByTestId("game-content-design-version");
    expect(rows[0].textContent).toContain("v2");
    expect(rows[0].textContent).toContain("草案");
    expect(rows[1].textContent).toContain("已批准");

    fireEvent.change(screen.getByLabelText("版本说明"), {
      target: { value: "第二轮降低冷却" },
    });
    fireEvent.change(screen.getByLabelText("版本作者"), {
      target: { value: "数值策划" },
    });
    fireEvent.click(screen.getByText("保存设计快照"));

    await waitFor(() =>
      expect(api.gameContentDesignVersionCreate).toHaveBeenCalledTimes(1),
    );
    expect(api.gameContentDesignVersionCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      summary: "第二轮降低冷却",
      author: "数值策划",
    });
    await waitFor(() =>
      expect(screen.getByTestId("design-version-notice").textContent).toContain(
        "已保存 v2",
      ),
    );
  });

  it("批准草案并从旧版恢复生成新草案", async () => {
    api.gameContentDesignVersionList.mockResolvedValue({
      versions: [designVersion(2), designVersion(1)],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    fireEvent.click(await screen.findByLabelText("批准设计版本 v2"));
    await waitFor(() =>
      expect(api.gameContentDesignVersionApprove).toHaveBeenCalledWith("v2"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("design-version-notice").textContent).toContain(
        "不可原地改写",
      ),
    );

    fireEvent.click(screen.getByLabelText("恢复设计版本 v1"));
    await waitFor(() =>
      expect(api.gameContentDesignVersionRestore).toHaveBeenCalledWith({
        id: "v1",
        expectedRevision: 1,
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("design-version-notice").textContent).toContain(
        "旧版本未被覆盖",
      ),
    );
  });

  it("对比两个设计版本并展示摘要与字段差异", async () => {
    api.gameContentDesignVersionList.mockResolvedValue({
      versions: [designVersion(2), designVersion(1)],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    fireEvent.click(await screen.findByText("对比"));
    await waitFor(() =>
      expect(api.gameContentDesignVersionCompare).toHaveBeenCalledWith(
        "v1",
        "v2",
      ),
    );
    const diff = await screen.findByTestId("design-version-diff");
    expect(diff.textContent).toContain("摘要");
    expect(diff.textContent).toContain("6 秒冷却");
    expect(diff.textContent).toContain("系统目标");
  });

  it("创建试玩会话绑定构建与当前设计版本", async () => {
    api.gameContentDesignVersionList.mockResolvedValue({
      versions: [designVersion(1)],
      total: 1,
    });
    api.gameBuildList.mockResolvedValue({ builds: [build()] });
    render(<GameContentDialog {...baseProps} />);

    await openObjectView("试玩反馈");

    fireEvent.click(await screen.findByTestId("playtest-new-session"));
    const form = await screen.findByTestId("playtest-session-form");
    expect(form.textContent).toContain("关联对象（当前对象必选）");
    expect(screen.getByLabelText("关联对象 战斗系统")).toBeTruthy();

    await waitFor(() =>
      expect(screen.getByLabelText("战斗系统 设计版本").textContent).toContain(
        "v1",
      ),
    );
    fireEvent.change(screen.getByLabelText("试玩外部版本"), {
      target: { value: "itch-0.4" },
    });
    fireEvent.click(screen.getByText("保存会话"));

    await waitFor(() =>
      expect(api.gameContentPlaytestSessionCreate).toHaveBeenCalledTimes(1),
    );
    const input = api.gameContentPlaytestSessionCreate.mock.calls[0][0];
    expect(input).toMatchObject({
      projectId: "p1",
      externalVersion: "itch-0.4",
      source: "manual",
    });
    expect(input.objectLinks).toEqual([
      { objectId: "o1", designVersionId: "v1" },
    ]);
    expect(await screen.findByTestId("playtest-notice")).toBeTruthy();
  });
});
