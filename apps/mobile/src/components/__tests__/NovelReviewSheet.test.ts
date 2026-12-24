/* @vitest-environment jsdom */
// 审校面板（G）契约：本章过滤/排序、三态文案、更新横幅、详情定位与跳转编辑、
// 已解决意见不提供修改入口。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelReviewSheet } from "../NovelReviewSheet";
import type { CompanionData } from "../../lib/novelCompanion";

vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "children" || key === "style" || key === "contentContainerStyle" || key === "hitSlop") continue;
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") next.role = value;
      else if (key === "accessibilityState") next["aria-selected"] = (value as { selected?: boolean }).selected;
      else if (key.startsWith("on")) continue;
      else next[key] = value;
    }
    return next;
  };
  const host = (tag: string) => (props: Record<string, unknown>) =>
    React.createElement(tag, clean(props), props.children as React.ReactNode);
  const Pressable = (props: Record<string, unknown>) =>
    React.createElement("button", { ...clean(props), onClick: props.onPress as (() => void) | undefined }, props.children as React.ReactNode);
  return {
    View: host("div"),
    Text: host("span"),
    Pressable,
    ScrollView: host("div"),
    StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 },
  };
});

vi.mock("../BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible ? React.createElement("div", { role: "dialog", "aria-label": props.accessibilityLabel as string }, props.children as React.ReactNode) : null,
  };
});
vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];
afterEach(() => {
  while (mounted.length) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.host.remove();
  }
});

function makeData(): CompanionData {
  return {
    version: 1, projectId: "p1", generatedAt: 1, changes: [],
    chapters: [{ id: "c1", title: "起雾", sortOrder: 1 }],
    entries: [], chapterCast: {},
    reviewIssues: [
      {
        id: "i1", projectId: "p1", chapterId: "c1", chapterTitle: "起雾",
        issueType: "continuity", type: "continuity", severity: "high",
        title: "年龄不一致", description: "前后年龄冲突。", evidence: "老周今年七十岁",
        suggestedAction: "统一为六十岁。", status: "open", paragraphIndex: 0, updatedAt: 100, source: "desktop",
      },
      {
        id: "i2", projectId: "p1", chapterId: "c1", chapterTitle: "起雾",
        issueType: "typo", type: "issue", severity: "low",
        title: "错别字", description: "", evidence: "船泊", suggestedAction: "",
        status: "open", paragraphIndex: null, updatedAt: 200, source: "desktop",
      },
      {
        id: "i3", projectId: "p1", chapterId: "c1", chapterTitle: "起雾",
        issueType: "logic", type: "issue", severity: "medium",
        title: "已解决", description: "", evidence: "", suggestedAction: "",
        status: "fixed", paragraphIndex: 1, updatedAt: 300, source: "desktop",
      },
      {
        id: "i9", projectId: "p1", chapterId: "c2", chapterTitle: "靠岸",
        issueType: "issue", type: "issue", severity: "low", title: "另一章", description: "",
        evidence: "", suggestedAction: "", status: "open", paragraphIndex: null, updatedAt: 400, source: "desktop",
      },
    ],
  };
}

interface Props {
  chapterId?: string | null;
  returned?: string[];
  seen?: Record<string, { status?: string; updatedAt?: number }> | null;
  initialIssueId?: string | null;
  onAckSeen?: () => void;
  onLocateIssue?: (i: { id: string }) => void;
  onEditIssue?: (i: { id: string }) => void;
}

function mount(props: Props = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      React.createElement(NovelReviewSheet, {
        visible: true,
        onClose: () => undefined,
        chapterId: "c1",
        chapterTitle: "起雾",
        data: makeData(),
        returnedIssueIds: new Set(props.returned ?? []),
        seen: props.seen ?? null,
        ...props,
      } as never),
    );
  });
  mounted.push({ root, host });
  return host;
}

function btn(host: HTMLElement, label: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}
async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("NovelReviewSheet", () => {
  it("只列本章意见，严重在前，状态三态文案正确", () => {
    const host = mount({ returned: ["i2"] });
    expect(host.textContent).toContain("年龄不一致");
    expect(host.textContent).toContain("错别字");
    expect(host.textContent).toContain("已解决");
    expect(host.textContent).not.toContain("另一章");
    // i1 严重在前；i2 已回传；i3 已解决
    const titles = Array.from(host.querySelectorAll("span")).map((n) => n.textContent ?? "");
    expect(titles.indexOf("年龄不一致")).toBeLessThan(titles.indexOf("错别字"));
    expect(host.textContent).toContain("已回传待复核");
    expect(host.textContent).toContain("已解决");
    expect(host.textContent).toContain("待修改");
  });

  it("空章节显示空态", () => {
    const host = mount({ chapterId: "c9" });
    expect(host.textContent).toContain("本章暂无审校意见");
  });

  it("详情：证据/建议/来源，定位与跳转编辑；已解决无修改按钮", async () => {
    const onLocate = vi.fn();
    const onEdit = vi.fn();
    const host = mount({ onLocateIssue: onLocate, onEditIssue: onEdit });
    await click(btn(host, "审校问题，中等，已解决，状态已解决"));
    expect(host.textContent).toContain("该意见已在电脑端解决");
    expect(btn(host, "在草稿中修改")).toBeNull();
    await click(btn(host, "在正文中定位该意见"));
    expect(onLocate).toHaveBeenCalledWith(expect.objectContaining({ id: "i3" }));

    // 返回列表打开未解决意见
    await click(btn(host, "返回意见列表"));
    await click(btn(host, "连续性发现，严重，年龄不一致，状态待修改"));
    expect(host.textContent).toContain("原文证据");
    expect(host.textContent).toContain("老周今年七十岁");
    expect(host.textContent).toContain("修改建议");
    expect(host.textContent).toContain("来自电脑端审校");
    await click(btn(host, "在草稿中修改该意见"));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "i1" }));
  });

  it("seen 有变更时显示更新横幅，确认后回调", async () => {
    const onAck = vi.fn();
    // seen 只包含旧状态：i1 状态变化，i2 新出现
    const seen = {
      i1: { status: "open", updatedAt: 1 },
      i3: { status: "fixed", updatedAt: 300 },
      i9: { status: "open", updatedAt: 400 },
    };
    const host = mount({ seen, onAckSeen: onAck });
    expect(host.textContent).toContain("电脑端审校有 2 条更新");
    await click(btn(host, "电脑端审校有 2 条更新，点击更新已读状态"));
    expect(onAck).toHaveBeenCalledOnce();
  });

  it("initialIssueId 直接打开详情", () => {
    const host = mount({ initialIssueId: "i2" });
    expect(host.textContent).toContain("错别字");
    expect(host.textContent).toContain("原文证据");
  });
});
