/**
 * @vitest-environment jsdom
 *
 * Storybook 连接面板：连接成功/失败、断开与隔离提示。
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const index = {
  baseUrl: "http://localhost:6006",
  storyCount: 2,
  stories: [
    {
      id: "components-button--primary",
      title: "Components/Button",
      name: "Primary",
      importPath: "./src/components/Button.stories.tsx",
    },
    {
      id: "pages-settings--default",
      title: "Pages/Settings",
      name: "Default",
      importPath: "./src/pages/Settings.stories.tsx",
    },
  ],
};

const probeStorybook = vi.fn();
const closeStorybookPreview = vi.fn();
const openStorybookStory = vi.fn();

vi.mock("../../lib/componentLibrary/storybook", () => ({
  loadStorybookConnection: vi.fn(() => null),
  saveStorybookConnection: vi.fn((_sourceId: string, value: typeof index) => ({
    ...value,
    connectedAt: "2026-11-30T00:00:00Z",
  })),
  clearStorybookConnection: vi.fn(),
  matchStoriesForComponent: vi.fn((_connection: unknown, name: string) =>
    name === "Button"
      ? [
          {
            ...index.stories[0],
            reason: "标题/名称匹配组件名",
          },
        ]
      : [],
  ),
  probeStorybook: (...args: unknown[]) => probeStorybook(...args),
  openStorybookStory: (...args: unknown[]) => openStorybookStory(...args),
  closeStorybookPreview: (...args: unknown[]) => closeStorybookPreview(...args),
}));

import StorybookPreviewPanel from "./StorybookPreviewPanel";

beforeEach(() => {
  probeStorybook.mockReset();
  closeStorybookPreview.mockReset();
  openStorybookStory.mockReset();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("StorybookPreviewPanel", () => {
  it("连接成功后展示 Story 关联，并可断开", async () => {
    probeStorybook.mockResolvedValueOnce(index);
    render(<StorybookPreviewPanel sourceId="s1" componentName="Button" modulePath="src/components/Button.tsx" />);

    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    await waitFor(() => expect(screen.getByText(/已连接 · 2 Story/)).toBeTruthy());
    expect(screen.getByText("Components/Button / Primary")).toBeTruthy();
    expect(screen.getByText("components-button--primary")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /断开预览/ }));
    await waitFor(() => {
      expect(screen.getByText("未连接")).toBeTruthy();
      expect(screen.getByText(/已断开预览/)).toBeTruthy();
    });
    expect(closeStorybookPreview).toHaveBeenCalled();
  });

  it("连接失败显示明确错误，不伪装成功", async () => {
    probeStorybook.mockRejectedValueOnce(new Error("无法连接 Storybook: connection refused"));
    render(<StorybookPreviewPanel sourceId="s1" componentName="Button" modulePath="src/components/Button.tsx" />);

    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("连接失败");
    expect(alert.textContent).toContain("connection refused");
    expect(screen.getByText("未连接")).toBeTruthy();
  });

  it("打开 Story 调用隔离窗口命令", async () => {
    probeStorybook.mockResolvedValueOnce(index);
    render(<StorybookPreviewPanel sourceId="s1" componentName="Button" modulePath="src/components/Button.tsx" />);
    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    await screen.findByText("Components/Button / Primary");
    const matches = document.querySelector(".cl-storybook-matches") as HTMLElement;
    fireEvent.click(within(matches).getByRole("button", { name: /打开/ }));
    await waitFor(() =>
      expect(openStorybookStory).toHaveBeenCalledWith({
        baseUrl: "http://localhost:6006",
        storyId: "components-button--primary",
        title: "Components/Button / Primary",
      }),
    );
  });
});
