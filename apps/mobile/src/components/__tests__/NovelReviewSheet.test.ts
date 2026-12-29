/* @vitest-environment jsdom */
// 审校面板（G）契约：本章过滤/排序、三态文案、更新横幅、详情定位与跳转编辑、
// 已解决意见不提供修改入口。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelReviewSheet } from "../NovelReviewSheet";
import type { CompanionData } from "../../lib/novelCompanion";

const native = vi.hoisted(() => ({
  press: new Map<string, () => void>(),
  layout: new Map<string, (event: unknown) => void>(),
  contentSize: new Map<string, (width: number, height: number) => void>(),
  scroll: new Map<string, (event: unknown) => void>(),
  drag: new Map<string, (event: unknown) => void>(),
}));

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
  const Pressable = (props: Record<string, unknown>) => {
    if (typeof props.accessibilityLabel === "string" && typeof props.onPress === "function")
      native.press.set(props.accessibilityLabel, props.onPress as () => void);
    return React.createElement("button", { ...clean(props), onClick: props.onPress as (() => void) | undefined }, props.children as React.ReactNode);
  };
  const ScrollView = React.forwardRef((props: Record<string, unknown>, ref) => {
    const element = React.useRef<HTMLDivElement>(null);
    React.useImperativeHandle(ref,()=>({ scrollTo:({y}:{y:number})=>{ if(element.current)element.current.scrollTop=y; } }));
    const label = props.accessibilityLabel as string;
    if (label) {
      if (typeof props.onLayout === "function") native.layout.set(label, props.onLayout as (e:unknown)=>void);
      if (typeof props.onContentSizeChange === "function") native.contentSize.set(label, props.onContentSizeChange as (w:number,h:number)=>void);
      if (typeof props.onScroll === "function") native.scroll.set(label, props.onScroll as (e:unknown)=>void);
      if (typeof props.onScrollBeginDrag === "function") native.drag.set(label, props.onScrollBeginDrag as (e:unknown)=>void);
    }
    const style = props.style as { flexShrink?: number; minHeight?: number } | undefined;
    return React.createElement("div", { ...clean(props), ref:element, "data-scroll-shrink":style?.flexShrink,"data-scroll-min-height":style?.minHeight },props.children as React.ReactNode);
  });
  return {
    View: host("div"),
    Text: host("span"),
    Pressable,
    ScrollView,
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
  native.press.clear(); native.layout.clear(); native.contentSize.clear(); native.scroll.clear(); native.drag.clear();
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
  visible?: boolean;
  sourceSignal?: AbortSignal;
  chapterId?: string | null;
  data?: CompanionData|null;
  readStatus?:"loading"|"ready"|"error";
  returnedStatusVerified?:boolean;
  onRetryRead?:()=>void;
  onClose?:()=>void;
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
    expect(host.textContent).toContain("已提交待接收/复核");
    expect(host.textContent).not.toContain("已回传待复核");
    expect(host.textContent).toContain("已解决");
    expect(host.textContent).toContain("待修改");
  });

  it("未核实回传状态不冒充待修改，刷新期间保留详情但禁用关联修改，并可直接关闭",async()=>{
    const onEditIssue=vi.fn(),onClose=vi.fn();
    const host=mount({initialIssueId:"i1",returned:["i1"],returnedStatusVerified:false,readStatus:"loading",onClose,onEditIssue});
    expect(host.textContent).toContain("修改建议");
    expect(host.textContent).toContain("提交状态待核实");
    expect(host.textContent).not.toContain("待修改");
    expect(btn(host,"在草稿中修改该意见")?.disabled).toBe(true);
    await click(btn(host,"在草稿中修改该意见"));expect(onEditIssue).not.toHaveBeenCalled();
    await click(btn(host,"关闭审校意见"));expect(onClose).toHaveBeenCalledOnce();
  });
  it("审校首次读取失败不显示成功空态，保留内联重试",async()=>{
    const onRetryRead=vi.fn();
    const host=mount({data:null,readStatus:"error",onRetryRead});
    expect(host.textContent).toContain("暂无法读取审校意见");
    expect(host.textContent).not.toContain("本章暂无审校意见");
    await click(btn(host,"重新读取审校意见"));expect(onRetryRead).toHaveBeenCalledOnce();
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

  it("没有可用证据与段号的意见不提供假定位入口；实际编辑入口仍工作", async () => {
    const data=makeData();data.reviewIssues[1]={...data.reviewIssues[1],evidence:"   ",paragraphIndex:null};
    const onLocateIssue=vi.fn(),onEditIssue=vi.fn();
    const host=mount({data,initialIssueId:"i2",onLocateIssue,onEditIssue});
    expect(btn(host,"在正文中定位该意见")).toBeNull();
    await click(btn(host,"在草稿中修改该意见"));
    expect(onEditIssue).toHaveBeenCalledWith(expect.objectContaining({id:"i2"}));
    expect(onLocateIssue).not.toHaveBeenCalled();
  });
  it("列表和详情滚动容器允许占用空间收缩，而不是把固定头和操作栏挤出抽屉", async () => {
    const host=mount({onLocateIssue:vi.fn(),onEditIssue:vi.fn()});
    expect(host.querySelector('[data-scroll-shrink="1"][data-scroll-min-height="0"]')).not.toBeNull();
    await click(btn(host,"连续性发现，严重，年龄不一致，状态待修改"));
    expect(host.querySelector('[data-scroll-shrink="1"][data-scroll-min-height="0"]')).not.toBeNull();
    expect(btn(host,"在正文中定位该意见")).not.toBeNull();expect(btn(host,"关闭审校意见")).not.toBeNull();
  });
  it("long list restores its measured native offset after detail, not the detail's own scroll", async () => {
    const data = makeData();
    const template=data.reviewIssues[1];
    data.reviewIssues=Array.from({length:40},(_,i)=>({...template,id:`test-${i}`,title:`测试问题 ${i}`,paragraphIndex:i}));
    const source=new AbortController();
    const host=mount({data,sourceSignal:source.signal});
    const label="审校意见列表";
    const scroll=()=>host.querySelector<HTMLDivElement>(`div[aria-label="${label}"]`)!;
    const layout=(contentHeight:number,viewport:number)=>act(()=>{
      native.layout.get(label)?.({nativeEvent:{layout:{height:viewport}}});
      native.contentSize.get(label)?.(390,contentHeight);
    });
    const first=scroll();expect(first).toBeTruthy();
    layout(2500,400);
    act(()=>{first.scrollTop=1260;native.scroll.get(label)?.({nativeEvent:{contentOffset:{y:1260}}});});
    const oldScroll=native.scroll.get(label)!;
    const issue=Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-label]")).find(el=>el.getAttribute("aria-label")?.includes("测试问题 29，"))!;
    await click(issue);
    const detail=host.querySelector<HTMLDivElement>('div[aria-label="审校意见详情正文"]')!;
    expect(detail).toBeTruthy();expect(first.isConnected).toBe(false);
    detail.scrollTop=800;
    await click(btn(host,"返回意见列表"));
    const returned=scroll();expect(returned).not.toBe(first);
    // Delayed old native events cannot corrupt the new visit's memory.
    act(()=>oldScroll({nativeEvent:{contentOffset:{y:30}}}));
    expect(returned.scrollTop).toBe(0);
    layout(2500,400);expect(returned.scrollTop).toBe(1260);
    // A slightly shorter real list clamps the restore to its maximum.
    act(()=>native.scroll.get(label)?.({nativeEvent:{contentOffset:{y:1260}}}));
    await click(Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-label]")).find(el=>el.getAttribute("aria-label")?.includes("测试问题 29，"))!);
    await click(btn(host,"返回意见列表"));layout(850,400);
    expect(scroll().scrollTop).toBe(450);
    // Actual user drag beats a pending restore that has not measured yet.
    act(()=>native.scroll.get(label)?.({nativeEvent:{contentOffset:{y:450}}}));
    await click(Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-label]")).find(el=>el.getAttribute("aria-label")?.includes("测试问题 29，"))!);
    await click(btn(host,"返回意见列表"));
    const activelyScrolled=scroll();
    act(()=>{
      activelyScrolled.scrollTop=180;
      native.drag.get(label)?.({nativeEvent:{contentOffset:{y:180}}});
    });
    layout(2500,400);expect(activelyScrolled.scrollTop).toBe(180);
  });
  it("same mounted issue's queued actions reject changed record and aborted source, and never move new source's list",async()=>{
    const source=new AbortController(), data=makeData(), locate=vi.fn(), edit=vi.fn();
    const host=mount({data,sourceSignal:source.signal,onLocateIssue:locate,onEditIssue:edit});
    const root=mounted.find(item=>item.host===host)!.root;
    const label="审校意见列表";
    const oldRow=native.press.get("连续性发现，严重，年龄不一致，状态待修改")!;
    const oldScroll=native.scroll.get(label)!;
    act(()=>oldScroll({nativeEvent:{contentOffset:{y:500}}}));
    await click(btn(host,"连续性发现，严重，年龄不一致，状态待修改"));
    const oldLocate=native.press.get("在正文中定位该意见")!,oldEdit=native.press.get("在草稿中修改该意见")!;
    const changed=makeData();changed.reviewIssues[0]={...changed.reviewIssues[0],evidence:"新证据",updatedAt:101};
    const render=(next:CompanionData,signal:AbortSignal)=>act(()=>root.render(React.createElement(NovelReviewSheet,{
      visible:true,chapterId:"c1",chapterTitle:"起雾",data:next,sourceSignal:signal,onClose:vi.fn(),onLocateIssue:locate,onEditIssue:edit,
    })));
    render(changed,source.signal);
    await act(async()=>{oldLocate();oldEdit();oldRow();});
    expect(locate).not.toHaveBeenCalled();expect(edit).not.toHaveBeenCalled();
    await click(btn(host,"在正文中定位该意见"));expect(locate).toHaveBeenCalledWith(changed.reviewIssues[0]);
    const currentLocate=native.press.get("在正文中定位该意见")!,currentEdit=native.press.get("在草稿中修改该意见")!;
    source.abort(); // intentionally do not rerender yet
    await act(async()=>{currentLocate();currentEdit();});
    expect(locate).toHaveBeenCalledOnce();expect(edit).not.toHaveBeenCalled();
    const fresh=new AbortController();render(makeData(),fresh.signal);
    const list=host.querySelector<HTMLDivElement>(`div[aria-label="${label}"]`)!;
    expect(list).toBeTruthy();
    act(()=>{
      oldScroll({nativeEvent:{contentOffset:{y:995}}});
      native.layout.get(label)?.({nativeEvent:{layout:{height:400}}});native.contentSize.get(label)?.(390,2000);
    });
    expect(list.scrollTop).toBe(0);
    await act(async()=>{oldRow();oldLocate();oldEdit();});
    expect(host.querySelector('div[aria-label="审校意见详情正文"]')).toBeNull();
    expect(locate).toHaveBeenCalledOnce();expect(edit).not.toHaveBeenCalled();
  });
  it("an unchanged initial detail ID may not open the newly paired source's coincidentally same ID", () => {
    const old=new AbortController(),fresh=new AbortController();
    const host=mount({initialIssueId:"i2",sourceSignal:old.signal});
    expect(host.querySelector('div[aria-label="审校意见详情正文"]')).not.toBeNull();
    const root=mounted.find(item=>item.host===host)!.root;
    old.abort();
    act(()=>root.render(React.createElement(NovelReviewSheet,{
      visible:true,sourceSignal:fresh.signal,chapterId:"c1",data:makeData(),initialIssueId:"i2",onClose:vi.fn(),
    })));
    expect(host.querySelector('div[aria-label="审校意见列表"]')).not.toBeNull();
    expect(host.querySelector('div[aria-label="审校意见详情正文"]')).toBeNull();
  });
  it("initialIssueId 直接打开详情", () => {
    const host = mount({ initialIssueId: "i2" });
    expect(host.textContent).toContain("错别字");
    expect(host.textContent).toContain("原文证据");
  });
});
