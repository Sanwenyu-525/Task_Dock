/**
 * @vitest-environment jsdom
 */
//! 章节切换下拉：分组渲染、当前章高亮打勾、键盘导航、选中回调、外部点击关闭。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ManuscriptChapterSwitcher,
  type ChapterSwitcherGroup,
} from "./ManuscriptChapterSwitcher";
import type { NovelChapterSummary } from "./types";

function makeChapter(
  id: string,
  title: string,
  volumeId: string | null,
  wordCount: number,
  sortOrder: number,
): NovelChapterSummary {
  return {
    id,
    projectId: "p1",
    volumeId,
    title,
    wordCount,
    sortOrder,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    contentSha256: null,
  };
}

const groups: ChapterSwitcherGroup[] = [
  {
    volumeId: "v1",
    title: "第一卷",
    rows: [
      makeChapter("c1", "第一章", "v1", 1200, 1),
      makeChapter("c2", "第二章", "v1", 900, 2),
    ],
  },
  {
    volumeId: "v2",
    title: "第二卷",
    rows: [makeChapter("c3", "第三章", "v2", 1500, 1)],
  },
  {
    volumeId: null,
    title: "未分卷",
    rows: [makeChapter("c4", "番外", null, 300, 1)],
  },
];

function renderSwitcher(selectedId: string | null, onSelect = vi.fn()) {
  return render(
    <ManuscriptChapterSwitcher
      selectedId={selectedId}
      groups={groups}
      triggerLabel="第 1 章 · 第一章"
      onSelect={onSelect}
    />,
  );
}

afterEach(() => cleanup());

describe("ManuscriptChapterSwitcher", () => {
  it("触发器带正确的列表盒可访问属性，菜单初始收起", () => {
    renderSwitcher("c1");
    const trigger = screen.getByRole("button", { name: "切换章节" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBeTruthy();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("点击触发器展开分组菜单，当前章带选中态与打勾", () => {
    renderSwitcher("c1");
    fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.getByText("第一卷")).toBeTruthy();
    expect(screen.getByText("第二卷")).toBeTruthy();

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(4);
    const current = screen.getByRole("option", { name: /第一章/ });
    expect(current.getAttribute("aria-selected")).toBe("true");
    expect(current.querySelector(".msx-switcher-check svg")).toBeTruthy();
    const other = screen.getByRole("option", { name: /第二章/ });
    expect(other.getAttribute("aria-selected")).toBe("false");
  });

  it("点击选项调用 onSelect 并关闭菜单", () => {
    const onSelect = vi.fn();
    renderSwitcher("c1", onSelect);
    fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
    fireEvent.click(screen.getByRole("option", { name: /第三章/ }));
    expect(onSelect).toHaveBeenCalledWith("c3");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("键盘：方向键下移、Enter 选中当前章", () => {
    const onSelect = vi.fn();
    renderSwitcher("c1", onSelect);
    const trigger = screen.getByRole("button", { name: "切换章节" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeTruthy();

    // 当前章从 c1 起始，下移一格到 c2。
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("c2");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("Esc 关闭菜单并把焦点还给触发器", () => {
    renderSwitcher("c1");
    const trigger = screen.getByRole("button", { name: "切换章节" });
    fireEvent.click(trigger);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("点击外部区域关闭菜单", () => {
    renderSwitcher("c1");
    fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
