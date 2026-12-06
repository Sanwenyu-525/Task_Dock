/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  comicEpisodeList: vi.fn(), comicEpisodeProductionCheck: vi.fn(),
  comicEpisodeSave: vi.fn(), comicEpisodeDelete: vi.fn(), comicEpisodeReorder: vi.fn(),
  comicCharacterList: vi.fn(), comicShotList: vi.fn(),
  comicEpisodeCharacterOverrideList: vi.fn(), comicEpisodeCharacterOverrideSave: vi.fn(),
  comicEpisodeCharacterOverrideDelete: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
import { EpisodesPanel } from "./EpisodesPanel";

const base = {
  projectId: "p1", projectName: "测试漫剧", kind: "ai_comic" as const,
  rootPath: null, rootExists: false, devProjectId: null, switchModule: vi.fn(),
};
const episode = {
  id: "e1", projectId: "p1", episodeNo: 1, title: "第一集", synopsis: "", script: "",
  status: "draft" as const, progress: 0, characterIds: [], shotCount: 0, sortOrder: 0,
  createdAt: "v1", updatedAt: "v1",
};

beforeEach(() => {
  vi.clearAllMocks();
  api.comicEpisodeList.mockResolvedValue({ episodes: [episode] });
  api.comicCharacterList.mockResolvedValue({ characters: [] });
  api.comicShotList.mockResolvedValue({ shots: [] });
  api.comicEpisodeCharacterOverrideList.mockResolvedValue({ overrides: [] });
  api.comicEpisodeProductionCheck.mockResolvedValue({ projectId: "p1", episodeId: "e1",
    shotCount: 201, totalDurationSec: 12, issueCount: 2, issues: [
      { code: "script_empty", message: "尚未填写剧本", shotId: null, shotNo: null },
      { code: "shot_blocked", message: "镜头处于阻塞状态", shotId: "h201", shotNo: "201" },
    ] });
});
afterEach(() => cleanup());

describe("EpisodesPanel 制作检查入口", () => {
  it("正常检查器按需制作检查，归档可查，剧本就地定位、镜头携带对象ID导航", async () => {
    const navigateTo = vi.fn();
    const scroll = vi.fn();
    const view = render(<EpisodesPanel {...base} archived={false} onNotice={vi.fn()} navigateTo={navigateTo} />);
    await screen.findByText(/第一集/);
    fireEvent.click(screen.getByText(/第一集/));
    const script = await screen.findByLabelText("剧本内容");
    script.scrollIntoView = scroll;
    expect(api.comicEpisodeProductionCheck).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "检查已保存内容" }));
    await screen.findByText("检查完成。");
    fireEvent.click(screen.getByRole("button", { name: "查看剧本" }));
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement).toBe(script);
    fireEvent.click(screen.getByRole("button", { name: "定位镜头 201：镜头处于阻塞状态" }));
    expect(navigateTo).toHaveBeenCalledWith({ moduleId: "shots", episodeId: "e1", shotId: "h201" });
    fireEvent.change(screen.getByLabelText("剧集标题"), { target: { value: "草稿变更" } });
    expect(screen.queryByRole("button", { name: "查看剧本" })).toBeNull();
    expect(screen.getByText("有未保存修改，保存后再检查。")).toBeTruthy();
    view.unmount();
    render(<EpisodesPanel {...base} archived onNotice={vi.fn()} />);
    await screen.findByText(/第一集/);
    fireEvent.click(screen.getByText(/第一集/));
    fireEvent.click(screen.getByRole("button", { name: "检查已保存内容" }));
    await screen.findByText("检查完成。");
  });

});
