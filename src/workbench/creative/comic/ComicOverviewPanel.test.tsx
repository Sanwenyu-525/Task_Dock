/**
 * @vitest-environment jsdom
 */
//! 漫剧概览（UI-R2）专项测试：真实聚合展示、错误隔离、项目切换竞态、
//! 空数据与有界最近活动。只 mock 本目录 IPC 包装层，不 mock React/DOM。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  comicOverviewStats: vi.fn(),
  comicEpisodeList: vi.fn(),
  comicShotList: vi.fn(),
  comicCharacterList: vi.fn(),
  comicSceneList: vi.fn(),
  comicGenerationRecordList: vi.fn(),
  comicPromptTemplateList: vi.fn(),
  comicSkillSnapshotList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { ComicOverviewPanel } from "./ComicOverviewPanel";

const base = {
  projectId: "p1",
  projectName: "测试漫剧",
  kind: "ai_comic" as const,
  rootPath: null,
  rootExists: false,
  devProjectId: null,
  switchModule: vi.fn(),
};

const stats = {
  projectId: "p1",
  episodeCount: 2,
  completedEpisodeCount: 1,
  shotCount: 3,
  completedShotCount: 1,
  pendingShotCount: 1,
  doingShotCount: 1,
  blockedShotCount: 0,
  characterCount: 2,
  sceneCount: 1,
  mediaCount: 4,
  adoptedMediaCount: 1,
  updatedAt: "2026-11-24T10:00:00+00:00",
};

const episodes = [
  {
    id: "e1",
    projectId: "p1",
    episodeNo: 1,
    title: "第一集",
    status: "scripting",
    progress: 30,
    shotCount: 2,
    sortOrder: 0,
    synopsis: "",
    script: "",
    characterIds: [],
  },
  {
    id: "e2",
    projectId: "p1",
    episodeNo: 2,
    title: "第二集",
    status: "draft",
    progress: 0,
    shotCount: 1,
    sortOrder: 1,
    synopsis: "",
    script: "",
    characterIds: [],
  },
];

const shots = [
  { id: "h1", episodeId: "e1", status: "done" },
  { id: "h2", episodeId: "e1", status: "doing" },
  { id: "h3", episodeId: "e2", status: "todo" },
];

const characters = [
  { id: "c1", name: "林远", role: "小前锋" },
  { id: "c2", name: "队友", role: "后卫" },
];
const scenes = [{ id: "s1", name: "篮球场", description: "室内体育馆" }];

const runs = Array.from({ length: 7 }, (_, index) => ({
  id: `r${index}`,
  createdAt: `2026-11-${String(10 + index).padStart(2, "0")}T09:00:00+00:00`,
  episodeTitle: "第一集",
  shotNo: index + 1,
  promptTemplateName: "分镜提示词",
  promptVersionNo: 1,
  modelProvider: "外部工具",
  modelName: "model-a",
  outputMediaIds: [],
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mockAllResolved() {
  api.comicOverviewStats.mockResolvedValue(stats);
  api.comicEpisodeList.mockResolvedValue({ episodes });
  api.comicShotList.mockResolvedValue({ shots });
  api.comicCharacterList.mockResolvedValue({ characters });
  api.comicSceneList.mockResolvedValue({ scenes });
  api.comicGenerationRecordList.mockResolvedValue({ runs });
  api.comicPromptTemplateList.mockResolvedValue({ templates: [{ id: "t1" }] });
  api.comicSkillSnapshotList.mockResolvedValue({ snapshots: [{ id: "snap1" }] });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAllResolved();
});

afterEach(() => cleanup());

describe("ComicOverviewPanel", () => {
  it("展示真实聚合指标、剧集进度和有界最近活动", async () => {
    render(<ComicOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText("第 1 集 · 第一集");
    expect(screen.getByText("剧集").parentElement?.textContent).toContain("2");
    expect(screen.getByText("镜头总数").parentElement?.textContent).toContain("3");
    expect(screen.getByText("已完成镜头").parentElement?.textContent).toContain("1");
    expect(screen.getByText("素材版本").parentElement?.textContent).toContain("4");
    expect(screen.getByText("采用素材").parentElement?.textContent).toContain("1");
    expect(screen.getByText("1 个模板 · 1 个快照")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /镜头总数/ }));
    expect(base.switchModule).toHaveBeenCalledWith("shots");

    // 后端列表有界 + 前端只保留最近 5 条，第 6 条不得进入首屏摘要。
    expect(screen.queryByText("第一集 · 镜头 2")).toBeNull();
    expect(screen.getByText("5 条外部生成记录")).toBeTruthy();
  });

  it("单个区域读取失败时保留其他真实数据，不用 0 伪装", async () => {
    api.comicGenerationRecordList.mockRejectedValue(new Error("生成记录接口不可用"));
    render(<ComicOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText("第 1 集 · 第一集");
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("最近生成");
    });
    expect(screen.getByText("最近生成记录读取失败，当前区域数据不可用。")).toBeTruthy();
    expect(screen.queryByText("0 条外部生成记录")).toBeNull();
    expect(screen.getByText("镜头总数").parentElement?.textContent).toContain("3");

    api.comicGenerationRecordList.mockResolvedValue({ runs });
    fireEvent.click(screen.getAllByRole("button", { name: "重试" })[0]);
    await screen.findByText("5 条外部生成记录");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("项目切换后旧请求不得覆盖新项目", async () => {
    const oldStats = deferred<typeof stats>();
    api.comicOverviewStats.mockImplementation((projectId: string) =>
      projectId === "p1" ? oldStats.promise : Promise.resolve({ ...stats, projectId: "p2", shotCount: 99 }),
    );
    const view = render(
      <ComicOverviewPanel {...base} projectName="项目一" archived={false} onNotice={vi.fn()} />,
    );

    view.rerender(
      <ComicOverviewPanel
        {...base}
        projectId="p2"
        projectName="项目二"
        archived={false}
        onNotice={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("镜头总数").parentElement?.textContent).toContain("99");
    });

    oldStats.resolve(stats);
    await waitFor(() => {
      expect(screen.getByText("镜头总数").parentElement?.textContent).toContain("99");
    });
    expect(screen.getByText("项目二")).toBeTruthy();
  });

  it("空数据与读取失败区分：空项目展示空态，全失败才显示占位", async () => {
    api.comicEpisodeList.mockResolvedValue({ episodes: [] });
    api.comicShotList.mockResolvedValue({ shots: [] });
    api.comicCharacterList.mockResolvedValue({ characters: [] });
    api.comicSceneList.mockResolvedValue({ scenes: [] });
    api.comicGenerationRecordList.mockResolvedValue({ runs: [] });
    api.comicOverviewStats.mockResolvedValue({ ...stats, episodeCount: 0, shotCount: 0, characterCount: 0, sceneCount: 0, mediaCount: 0, adoptedMediaCount: 0 });
    render(<ComicOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("还没有剧集");
    expect(screen.getByText("还没有角色或场景档案")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    cleanup();
    api.comicOverviewStats.mockRejectedValue(new Error("统计接口不可用"));
    api.comicEpisodeList.mockRejectedValue(new Error("剧集接口不可用"));
    api.comicShotList.mockRejectedValue(new Error("分镜接口不可用"));
    render(<ComicOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("项目统计");
    });
    expect(screen.getByText("镜头总数").parentElement?.textContent).toContain("—");
    expect(screen.getByText("剧集读取失败，当前区域数据不可用。")).toBeTruthy();
  });
});
