/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComicEpisodeProductionCheck } from "./types";

const api = vi.hoisted(() => ({ comicEpisodeProductionCheck: vi.fn() }));
vi.mock("./ipc", () => api);
import { EpisodeProductionCheck } from "./EpisodeProductionCheck";

const report: ComicEpisodeProductionCheck = {
  projectId: "p1", episodeId: "e1", shotCount: 201, totalDurationSec: 21.5, issueCount: 2,
  issues: [
    { code: "script_empty", message: "尚未填写剧本", shotId: null, shotNo: null },
    { code: "shot_blocked", message: "镜头处于阻塞状态", shotId: "h201", shotNo: "201" },
  ],
};
const props = {
  projectId: "p1", episodeId: "e1", savedUpdatedAt: "v1", hasUnsavedChanges: false,
  saving: false, canLocateShot: true, onScript: vi.fn(), onShots: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  api.comicEpisodeProductionCheck.mockResolvedValue(report);
});
afterEach(() => cleanup());

describe("EpisodeProductionCheck", () => {
  it("只按需检查已存剧集，展示后端全量摘要并定位真实问题目标", async () => {
    render(<EpisodeProductionCheck {...props} />);
    expect(api.comicEpisodeProductionCheck).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "检查已保存内容" }));
    await screen.findByText("检查完成。");
    expect(api.comicEpisodeProductionCheck).toHaveBeenCalledWith("p1", "e1");
    expect(screen.getAllByText("201").length).toBeGreaterThan(0);
    expect(screen.getByText("21.5 秒")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看剧本" }));
    expect(props.onScript).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "定位镜头 201：镜头处于阻塞状态" }));
    expect(props.onShots).toHaveBeenCalledWith("h201");
  });

  it("明确最多100项与全量计数，零问题仍提示人工审核", async () => {
    api.comicEpisodeProductionCheck.mockResolvedValueOnce({ ...report, issueCount: 103,
      issues: Array.from({ length: 100 }, (_, index) => ({ ...report.issues[1], shotId: `h${index}`, shotNo: String(index) })) });
    render(<EpisodeProductionCheck {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "检查已保存内容" }));
    await screen.findByText("仅显示前 100 项，问题列表上限为 100 项。");
    expect(screen.getAllByRole("listitem")).toHaveLength(100);
    api.comicEpisodeProductionCheck.mockResolvedValueOnce({ ...report, issueCount: 0, issues: [] });
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    await screen.findByText("当前规则未发现问题，仍需人工审核。");
    expect(screen.queryByText("审核通过")).toBeNull();
    expect(screen.queryByRole("list", { name: "制作问题" })).toBeNull();
  });

  it("失败可见并可重试，不接受其他项目或剧集的报告", async () => {
    api.comicEpisodeProductionCheck.mockRejectedValueOnce(new Error("数据库忙"));
    render(<EpisodeProductionCheck {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "检查已保存内容" }));
    await screen.findByRole("alert");
    expect(screen.getByText("数据库忙")).toBeTruthy();
    api.comicEpisodeProductionCheck.mockResolvedValueOnce({ ...report, episodeId: "e2" });
    fireEvent.click(screen.getByRole("button", { name: "重试检查" }));
    await screen.findByText("检查结果与当前剧集不一致，请重新检查");
    expect(screen.queryByText("21.5 秒")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试检查" }));
    await screen.findByText("检查完成。");
  });

  it("编辑时清除结果与定位动作，保存期间禁用检查", async () => {
    const view = render(<EpisodeProductionCheck {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "检查已保存内容" }));
    await screen.findByText("检查完成。");
    view.rerender(<EpisodeProductionCheck {...props} hasUnsavedChanges />);
    expect(screen.queryByText("21.5 秒")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看剧本" })).toBeNull();
    expect(screen.getByText("有未保存修改，保存后再检查。")).toBeTruthy();
    expect((screen.getByRole("button", { name: "检查已保存内容" }) as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<EpisodeProductionCheck {...props} saving />);
    expect((screen.getByRole("button", { name: "检查已保存内容" }) as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<EpisodeProductionCheck {...props} savedUpdatedAt="v2" />);
    expect(screen.getByText("尚未检查当前已保存内容。")).toBeTruthy();
  });

  it.each([
    { episodeId: "e2" }, { projectId: "p2" }, { hasUnsavedChanges: true }, { saving: true }, { savedUpdatedAt: "v2" },
  ])("上下文变化 %j 后忽略迟到响应", async (changes) => {
    let resolve!: (value: ComicEpisodeProductionCheck) => void;
    api.comicEpisodeProductionCheck.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const view = render(<EpisodeProductionCheck {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "检查已保存内容" }));
    view.rerender(<EpisodeProductionCheck {...props} {...changes} />);
    await act(async () => { resolve(report); });
    expect(screen.queryByText("21.5 秒")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看剧本" })).toBeNull();
  });

  it("重新检查期间不重复发送请求；无导航注入时使用诚实的模块入口文案", async () => {
    let resolve!: (value: ComicEpisodeProductionCheck) => void;
    api.comicEpisodeProductionCheck.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(<EpisodeProductionCheck {...props} canLocateShot={false} />);
    fireEvent.click(screen.getByRole("button", { name: "检查已保存内容" }));
    fireEvent.click(screen.getByRole("button", { name: "检查中…" }));
    expect(api.comicEpisodeProductionCheck).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(report); });
    await waitFor(() => expect(screen.getByRole("button", { name: "打开分镜模块" })).toBeTruthy());
  });
});
