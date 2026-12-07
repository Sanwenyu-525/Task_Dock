/** @vitest-environment jsdom */
import { api, baseProps, playtestSession, openObjectView } from "./fixtures";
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
