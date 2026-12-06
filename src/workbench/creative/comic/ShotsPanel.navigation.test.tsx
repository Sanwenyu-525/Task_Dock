/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  comicEpisodeList: vi.fn(), comicCharacterList: vi.fn(), comicSceneList: vi.fn(),
  comicShotList: vi.fn(), comicShotGet: vi.fn(), comicShotSave: vi.fn(),
  comicShotDelete: vi.fn(), comicShotReorder: vi.fn(), comicMediaList: vi.fn(),
  comicEpisodeCharacterOverrideList: vi.fn(),
}));
vi.mock("./ipc", () => api);
import { ShotsPanel } from "./ShotsPanel";

const base = {
  projectId: "p1", projectName: "测试漫剧", kind: "ai_comic" as const,
  rootPath: null, rootExists: false, devProjectId: null, switchModule: vi.fn(),
};
const episode = {
  id: "e1", projectId: "p1", episodeNo: 1, title: "第一集", synopsis: "", script: "",
  status: "draft" as const, progress: 0, characterIds: [], shotCount: 201, sortOrder: 0,
  createdAt: "v1", updatedAt: "v1",
};
const shotA = {
  id: "h1", projectId: "p1", episodeId: "e1", shotNo: 1, description: "A-镜头1描述",
  characterIds: [], sceneId: null, dialogue: "", shotSize: "", cameraMove: "", durationSec: 3,
  status: "todo" as const, assetRefs: [], note: "", sortOrder: 0, createdAt: "v1", updatedAt: "v1",
};
const shotB = { ...shotA, id: "h2", shotNo: 2, description: "A-镜头2描述" };

beforeEach(() => {
  vi.clearAllMocks();
  api.comicEpisodeList.mockResolvedValue({ episodes: [episode] });
  api.comicCharacterList.mockResolvedValue({ characters: [] });
  api.comicSceneList.mockResolvedValue({ scenes: [] });
  api.comicShotList.mockResolvedValue({ shots: [shotA, shotB] });
  api.comicShotGet.mockRejectedValue(new Error("镜头不存在"));
  api.comicShotSave.mockResolvedValue({ shot: shotA });
  api.comicShotDelete.mockResolvedValue({ ok: true });
  api.comicShotReorder.mockResolvedValue({ shots: [shotA, shotB] });
  api.comicMediaList.mockResolvedValue({ versions: [] });
  api.comicEpisodeCharacterOverrideList.mockResolvedValue({ overrides: [] });
});
afterEach(() => cleanup());

describe("ShotsPanel 列表外对象导航", () => {
  it("列表外镜头按ID读取并选中详情，不混入重排数组，保存后保留定位目标", async () => {
    const outside = { ...shotA, id: "h201", shotNo: 201, description: "列表外镜头描述" };
    api.comicShotGet.mockResolvedValue({ shot: outside });
    api.comicShotSave.mockResolvedValue({ shot: { ...outside, description: "列表外保存后描述" } });
    const onConsumed = vi.fn();
    render(<ShotsPanel {...base} archived={false} onNotice={vi.fn()}
      navigationRequest={{ id: "nav-outside", createdAt: 0,
        target: { moduleId: "shots", episodeId: "e1", shotId: "h201" } }}
      onNavigationConsumed={onConsumed} />);
    await screen.findByDisplayValue("列表外镜头描述");
    expect(api.comicShotGet).toHaveBeenCalledWith("h201");
    expect(screen.getByText(/该镜头不在当前加载的前 200 项中/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "下移" })[0]);
    await waitFor(() => expect(api.comicShotReorder).toHaveBeenCalledWith("p1", "e1", ["h2", "h1"]));
    expect(screen.getByDisplayValue("列表外镜头描述")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("镜头描述"), { target: { value: "列表外保存后描述" } });
    fireEvent.click(screen.getByRole("button", { name: "保存镜头" }));
    await waitFor(() => expect(api.comicShotSave).toHaveBeenCalled());
    await screen.findByRole("button", { name: "保存镜头" });
    await screen.findByDisplayValue("列表外保存后描述");
    expect(onConsumed).toHaveBeenCalledTimes(1);
  });

  it.each([{ projectId: "p2" }, { episodeId: "e2" }, { id: "wrong-id" }])(
    "拒绝列表外目标归属不匹配 %j，不改变选中详情", async (changes) => {
      api.comicShotGet.mockResolvedValue({ shot: { ...shotA, id: "h201", ...changes } });
      const onNotice = vi.fn();
      const onConsumed = vi.fn();
      render(<ShotsPanel {...base} archived={false} onNotice={onNotice}
        navigationRequest={{ id: "nav-wrong", createdAt: 0,
          target: { moduleId: "shots", episodeId: "e1", shotId: "h201" } }}
        onNavigationConsumed={onConsumed} />);
      await waitFor(() => expect(onConsumed).toHaveBeenCalledWith("nav-wrong"));
      expect(onNotice).toHaveBeenCalledWith("info", "目标镜头不属于当前项目或剧集，无法定位。");
      expect(screen.queryByDisplayValue("A-镜头1描述")).toBeNull();
    },
  );

  it("新导航选中列表内镜头后，列表外查询迟到不能覆盖新选中", async () => {
    let resolve!: (value: { shot: typeof shotA }) => void;
    api.comicShotGet.mockReturnValue(new Promise((done) => { resolve = done; }));
    const onConsumed = vi.fn();
    const onNotice = vi.fn();
    const view = render(<ShotsPanel {...base} archived={false} onNotice={onNotice}
      navigationRequest={{ id: "old", createdAt: 0,
        target: { moduleId: "shots", episodeId: "e1", shotId: "h201" } }}
      onNavigationConsumed={onConsumed} />);
    await waitFor(() => expect(api.comicShotGet).toHaveBeenCalledWith("h201"));
    view.rerender(<ShotsPanel {...base} archived={false} onNotice={onNotice}
      navigationRequest={{ id: "new", createdAt: 0,
        target: { moduleId: "shots", episodeId: "e1", shotId: "h2" } }}
      onNavigationConsumed={onConsumed} />);
    await screen.findByDisplayValue("A-镜头2描述");
    await act(async () => { resolve({ shot: { ...shotA, id: "h201", description: "不应显示的迟到目标" } }); });
    await waitFor(() => expect(onConsumed).toHaveBeenCalledWith("new"));
    expect(screen.getByDisplayValue("A-镜头2描述")).toBeTruthy();
    expect(onConsumed).not.toHaveBeenCalledWith("old");
  });

  it("用户主动选中其他镜头后，迟到的列表外查询不能抢回选中", async () => {
    let resolve!: (value: { shot: typeof shotA }) => void;
    api.comicShotGet.mockReturnValue(new Promise((done) => { resolve = done; }));
    const onConsumed = vi.fn();
    render(<ShotsPanel {...base} archived={false} onNotice={vi.fn()}
      navigationRequest={{ id: "nav-pending", createdAt: 0,
        target: { moduleId: "shots", episodeId: "e1", shotId: "h201" } }}
      onNavigationConsumed={onConsumed} />);
    await waitFor(() => expect(api.comicShotGet).toHaveBeenCalledWith("h201"));
    fireEvent.click(screen.getByText("A-镜头2描述"));
    await screen.findByDisplayValue("A-镜头2描述");
    await act(async () => { resolve({ shot: { ...shotA, id: "h201", description: "不应覆盖手动选择" } }); });
    expect(screen.getByDisplayValue("A-镜头2描述")).toBeTruthy();
    expect(screen.queryByDisplayValue("不应覆盖手动选择")).toBeNull();
    expect(onConsumed).toHaveBeenCalledTimes(1);
  });

  it("对象级导航：目标镜头不存在时提示并清除，不猜第一镜", async () => {
    const onNotice = vi.fn();
    const onConsumed = vi.fn();
    render(
      <ShotsPanel
        {...base}
        archived={false}
        onNotice={onNotice}
        navigationRequest={{
          id: "nav-gone",
          createdAt: 0,
          target: { moduleId: "shots", episodeId: "e1", shotId: "missing" },
        }}
        onNavigationConsumed={onConsumed}
      />,
    );

    await waitFor(() => expect(onConsumed).toHaveBeenCalledWith("nav-gone"));
    expect(onNotice).toHaveBeenCalledWith("error", "定位镜头失败：镜头不存在");
    expect(screen.queryByDisplayValue("A-镜头1描述")).toBeNull();
    expect(screen.queryByDisplayValue("A-镜头2描述")).toBeNull();
  });

});
