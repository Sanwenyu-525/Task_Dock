/** @vitest-environment jsdom */
import { api, baseProps, designVersion, object, playtestSession, openObjectView } from "./fixtures";
import GameContentDialog from "../../GameContentDialog";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("Game content playtest", () => {
  it("展示试玩会话与观察，并可分诊观察", async () => {
    api.gameContentPlaytestSessionList.mockResolvedValue({
      sessions: [playtestSession()],
      total: 1,
    });
    render(<GameContentDialog {...baseProps} />);

    await openObjectView("试玩反馈");

    const section = await screen.findByTestId("game-playtest-section");
    expect(section.textContent).toContain("构建 · Windows");
    expect(section.textContent).toContain("战斗系统（v1 · 设计定稿）");
    expect(await screen.findByTestId("playtest-observation")).toBeTruthy();
    expect(section.textContent).toContain("闪避后摇太长");

    fireEvent.click(screen.getByLabelText("分诊观察"));
    await waitFor(() =>
      expect(api.gameContentPlaytestObservationStatus).toHaveBeenCalledTimes(1),
    );
    expect(
      api.gameContentPlaytestObservationStatus.mock.calls[0][0],
    ).toMatchObject({
      projectId: "p1",
      observationId: "obs1",
      expectedRevision: 1,
      status: "triaged",
    });
  });

  it("在试玩会话中追加观察并绑定当前对象", async () => {
    api.gameContentPlaytestSessionList.mockResolvedValue({
      sessions: [playtestSession({ observations: [] })],
      total: 1,
    });
    render(<GameContentDialog {...baseProps} />);

    await openObjectView("试玩反馈");

    fireEvent.click(await screen.findByTestId("playtest-add-observation"));
    fireEvent.change(screen.getByLabelText("观察描述"), {
      target: { value: "连续闪避后角色会滑步" },
    });
    fireEvent.click(screen.getByText("追加观察"));

    await waitFor(() =>
      expect(api.gameContentPlaytestObservationCreate).toHaveBeenCalledTimes(1),
    );
    expect(
      api.gameContentPlaytestObservationCreate.mock.calls[0][0],
    ).toMatchObject({
      projectId: "p1",
      sessionId: "s1",
      objectId: "o1",
      description: "连续闪避后角色会滑步",
      category: "feel",
      confidence: "medium",
    });
  });

  it("额外对象设计版本失败可独立重试，并保留试玩会话草稿", async () => {
    const second = object({ id: "o2", name: "移动系统" });
    const approved = designVersion(2, { objectId: second.id, status: "approved" });
    let attempts = 0;
    api.gameContentList.mockResolvedValue({ objects: [object(), second], total: 2 });
    api.gameContentDesignVersionList.mockImplementation(async ({ objectId }) => {
      if (objectId !== second.id) return { versions: [], total: 0 };
      attempts += 1;
      if (attempts === 1) throw new Error("暂时无法读取版本");
      return { versions: [approved], total: 1 };
    });
    render(<GameContentDialog {...baseProps} />);
    await openObjectView("试玩反馈");
    fireEvent.click(await screen.findByTestId("playtest-new-session"));
    const externalVersion = screen.getByLabelText<HTMLInputElement>("试玩外部版本");
    fireEvent.change(externalVersion, { target: { value: "RC-02" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "关联对象 移动系统" }));

    const retry = await screen.findByRole("button", { name: "重试读取 移动系统 设计版本" });
    const targetCalls = api.gameContentList.mock.calls.length;
    const buildCalls = api.gameBuildList.mock.calls.length;
    fireEvent.click(retry);

    await waitFor(() => expect(attempts).toBe(2));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "移动系统 设计版本" }).textContent).toContain("v2"));
    expect(screen.queryByText(/暂时无法读取版本/)).toBeNull();
    expect(externalVersion.value).toBe("RC-02");
    expect(api.gameContentList).toHaveBeenCalledTimes(targetCalls);
    expect(api.gameBuildList).toHaveBeenCalledTimes(buildCalls);

    fireEvent.click(screen.getByRole("button", { name: "保存会话" }));
    await waitFor(() => expect(api.gameContentPlaytestSessionCreate).toHaveBeenCalledWith(expect.objectContaining({
      externalVersion: "RC-02",
      objectLinks: expect.arrayContaining([{ objectId: second.id, designVersionId: approved.id }]),
    })));
  });

  it("项目归档时试玩反馈只读", async () => {
    api.gameContentPlaytestSessionList.mockResolvedValue({
      sessions: [playtestSession()],
      total: 1,
    });
    render(<GameContentDialog {...baseProps} archived />);

    await openObjectView("试玩反馈");

    expect(
      await screen.findByText("项目或对象已归档，试玩反馈只读。"),
    ).toBeTruthy();
    expect(screen.queryByTestId("playtest-new-session")).toBeNull();
    expect(screen.queryByTestId("playtest-add-observation")).toBeNull();
    expect(screen.queryByLabelText("分诊观察")).toBeNull();
  });
});
