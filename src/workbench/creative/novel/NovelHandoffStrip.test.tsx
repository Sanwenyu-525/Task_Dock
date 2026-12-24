/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NovelHandoffState } from "../../../lib/bridge";
import { NovelHandoffStrip } from "./NovelHandoffStrip";

const NOW = new Date(2026, 11, 24, 14, 25).getTime();

function state(overrides: Partial<NovelHandoffState> = {}): NovelHandoffState {
  return {
    projectId: "p1",
    computer: null,
    phone: {
      chapterId: "c2",
      chapterTitle: "退潮后的航线",
      paragraphIndex: 2,
      mode: "read",
      percent: 68,
      updatedAt: NOW,
    },
    chapterExists: true,
    chapters: [{ id: "c2", title: "退潮后的航线" }],
    syncedAt: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 24, 15, 0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("NovelHandoffStrip", () => {
  it("renders phone reading progress and locates only the chapter", () => {
    const onLocate = vi.fn();
    render(<NovelHandoffStrip state={state()} onLocate={onLocate} />);

    const title = screen.getByText(/手机上次读到/);
    expect(title.textContent).toContain("第 1 章 退潮后的航线 · 68% · 今天 14:25");
    expect(screen.getByText("阅读")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "定位到该章" }));
    expect(onLocate).toHaveBeenCalledWith("c2", 2);
  });

  it("renders edit progress with paragraph and source tag", () => {
    render(
      <NovelHandoffStrip
        state={state({
          phone: {
            chapterId: "c2",
            chapterTitle: "退潮后的航线",
            paragraphIndex: 2,
            mode: "edit",
            percent: 0,
            updatedAt: NOW,
          },
        })}
      />,
    );

    const title = screen.getByText(/手机上次改到/);
    expect(title.textContent).toContain("第 1 章 退潮后的航线 · 第 3 段");
    expect(screen.getByText("编辑")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "定位到该章" })).toBeTruthy();
  });

  it("shows cache and last sync time offline", () => {
    render(<NovelHandoffStrip state={state()} offline />);

    expect(screen.getByText(/当前离线，显示缓存位置/).textContent).toContain(
      "当前离线，显示缓存位置；上次同步 14:25。",
    );
  });

  it("does not offer location when the referenced chapter was deleted", () => {
    render(
      <NovelHandoffStrip
        state={state({ chapters: [], chapterExists: false })}
        onLocate={vi.fn()}
      />,
    );

    expect(screen.getByText("手机上次所在章节已不存在")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "定位到该章" })).toBeNull();
  });

  it("does not render a handoff banner before first sync", () => {
    render(<NovelHandoffStrip state={state({ phone: null })} />);

    expect(screen.queryByTestId("novel-handoff-empty")).toBeNull();
    expect(screen.queryByText("手机还没有同步过阅读位置")).toBeNull();
    expect(screen.queryByRole("button", { name: "定位到该章" })).toBeNull();
  });
});
