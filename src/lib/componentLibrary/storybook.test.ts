/**
 * @vitest-environment jsdom
 *
 * Storybook 接入契约：连接配置、组件关联、IPC 参数、断开清理。
 * 真正的 URL 安全校验与 index 读取在 Rust 单测中覆盖。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../errors", () => ({ invokeCommand: vi.fn() }));

import { invokeCommand } from "../errors";
import {
  clearStorybookConnection,
  closeStorybookPreview,
  loadStorybookConnection,
  matchStoriesForComponent,
  openStorybookStory,
  probeStorybook,
  saveStorybookConnection,
  type StorybookIndex,
} from "./storybook";

const mockedInvoke = vi.mocked(invokeCommand);

const index: StorybookIndex = {
  baseUrl: "http://localhost:6006",
  storyCount: 3,
  stories: [
    {
      id: "components-button--primary",
      title: "Components/Button",
      name: "Primary",
      importPath: "./src/components/Button.stories.tsx",
    },
    {
      id: "components-input--default",
      title: "Components/Input",
      name: "Default",
      importPath: "./src/components/Input.stories.tsx",
    },
    {
      id: "pages-settings--default",
      title: "Pages/Settings",
      name: "Default",
      importPath: "./src/pages/Settings.stories.tsx",
    },
  ],
};

beforeEach(() => {
  localStorage.clear();
  mockedInvoke.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Storybook 连接配置", () => {
  it("按 sourceId 保存、读取与清除连接", () => {
    const saved = saveStorybookConnection("source-a", index);
    expect(saved.connectedAt).toBeTruthy();
    expect(loadStorybookConnection("source-a")?.stories).toHaveLength(3);
    expect(loadStorybookConnection("source-b")).toBeNull();
    clearStorybookConnection("source-a");
    expect(loadStorybookConnection("source-a")).toBeNull();
  });

  it("损坏的本地配置安全回退为未连接", () => {
    localStorage.setItem("taskdock.componentLibrary.storybook.source-a", "{bad json");
    expect(loadStorybookConnection("source-a")).toBeNull();
  });
});

describe("Story 与组件关联", () => {
  it("按 title / name 匹配组件名", () => {
    const matches = matchStoriesForComponent(
      { ...index, connectedAt: "2026-11-30T00:00:00Z" },
      "Button",
      "src/components/Button.tsx",
    );
    expect(matches.map((item) => item.id)).toContain("components-button--primary");
    expect(matches[0].reason).toContain("组件名");
  });

  it("importPath 也能建立关联，且不匹配无关组件", () => {
    const matches = matchStoriesForComponent(
      { ...index, connectedAt: "2026-11-30T00:00:00Z" },
      "Settings",
      "src/pages/Settings.tsx",
    );
    expect(matches.map((item) => item.id)).toEqual(["pages-settings--default"]);
  });
});

describe("Storybook IPC 调用", () => {
  it("probe 传入用户地址，由后端做 loopback 校验", async () => {
    mockedInvoke.mockResolvedValueOnce(index);
    await probeStorybook("http://localhost:6006");
    expect(mockedInvoke).toHaveBeenCalledWith("component_library_storybook_probe", {
      baseUrl: "http://localhost:6006",
    });
  });

  it("open 传 storyId 与标题，close 调用独立窗口关闭命令", async () => {
    mockedInvoke.mockResolvedValue(undefined);
    await openStorybookStory({
      baseUrl: "http://localhost:6006",
      storyId: "components-button--primary",
      title: "Components/Button / Primary",
    });
    expect(mockedInvoke).toHaveBeenCalledWith("component_library_storybook_open", {
      baseUrl: "http://localhost:6006",
      storyId: "components-button--primary",
      title: "Components/Button / Primary",
    });
    await closeStorybookPreview();
    expect(mockedInvoke).toHaveBeenLastCalledWith("component_library_storybook_close");
  });
});
