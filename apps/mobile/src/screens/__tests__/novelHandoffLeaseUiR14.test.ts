/* @vitest-environment jsdom */
// R14 一次性接力目标来源租约的真实 Reader 页面验收：旧来源目标不可被新来源同 ID 章节消费。
// 复用 R13 真实 UI + SQLite 夹具；仅控制连接切换与真实 handoff store。
// SQL, connection reset, mirror data, book loading and ordinary position API all real;
// just RN's native view events and unrelated handoff reporting are adapted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { NovelReaderScreen } from "../NovelReaderScreen";
import { closeDatabase, openDatabase } from "../../db/database";
import { getNovelEditDrafts, saveNovelEditDraft } from "../../db/novels";
import { applyPullChanges } from "../../db/sync";
import { connectionSignal, saveConnection } from "../../db/syncConnection";
import type { Change } from "../../lib/sync/protocol";
import { clearPendingHandoffTargets, peekPendingHandoffTarget, setPendingHandoffTarget } from "../../lib/novelHandoffLaunch";

const fixture = vi.hoisted(() => ({
  showToast: vi.fn(),
  metaGate: null as Promise<void> | null,
  metaCaptured: false,
  writeGate: null as Promise<void> | null,
  oldWritesWaiting: 0,
  inflight: new Set<Promise<unknown>>(),
}));

// Only delay the actual caller, preserving the real SQL/state/source checks.
vi.mock("../../db/novels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../db/novels")>();
  return {
    ...actual,
    listNovelChapters: async (...args: Parameters<typeof actual.listNovelChapters>) => {
      const result = await actual.listNovelChapters(...args);
      if (fixture.metaGate) {
        fixture.metaCaptured = true;
        await fixture.metaGate;
      }
      return result;
    },
    deleteNovelEditDraft: (...args: Parameters<typeof actual.deleteNovelEditDraft>) => {
      const pending = actual.deleteNovelEditDraft(...args);
      const settled = pending.then(() => undefined, () => undefined);
      fixture.inflight.add(settled);
      void settled.then(() => fixture.inflight.delete(settled));
      return pending;
    },
    setNovelReadingPosition: (...args: Parameters<typeof actual.setNovelReadingPosition>) => {
      const pending = (async () => {
        if (fixture.writeGate && args[1] === "c1" && args[2] > 0) {
          fixture.oldWritesWaiting += 1;
          await fixture.writeGate;
        }
        return actual.setNovelReadingPosition(...args);
      })();
      fixture.inflight.add(pending);
      void pending.then(() => fixture.inflight.delete(pending), () => fixture.inflight.delete(pending));
      return pending;
    },
  };
});
vi.mock("../../db/novelProgress", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../db/novelProgress")>(),
  // R11 paragraph delivery is independently tested, not part of chapter-only persistence.
  reportNovelProgress: vi.fn(async () => ({ local: "saved", delivery: "local-only" } as const)),
}));

// These old-native Reader fixtures deliberately do not provide native page animation.
vi.mock("../../theme/MotionProvider", () => ({ useReduceMotion: () => false }));
vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") next.role = value;
      else if (key === "disabled") next.disabled = value;
      else if (key.startsWith("on") || key === "style" || key === "children") continue;
      else if (key === "accessibilityState") next["aria-selected"] = (value as { selected?: boolean }).selected;
    }
    return next;
  };
  const host = (tag: string) => (props: Record<string, unknown>) =>
    React.createElement(tag, clean(props), props.children as React.ReactNode);
  const Pressable = (props: Record<string, unknown>) =>
    React.createElement(
      "button",
      { ...clean(props), onClick: props.onPress as (() => void) | undefined },
      props.children as React.ReactNode,
    );
  const TextInput = (props: Record<string, unknown>) => {
    const onChangeText = props.onChangeText as ((value: string) => void) | undefined;
    return React.createElement("textarea", {
      ...clean(props),
      value: props.value as string,
      readOnly: props.editable === false,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => onChangeText?.(event.target.value),
    });
  };
  const ScrollView = React.forwardRef((props: Record<string, unknown>, ref) => {
    const view = React.useRef<HTMLDivElement>(null);
    React.useImperativeHandle(ref, () => ({
      scrollTo: ({ y }: { y: number }) => { if (view.current) view.current.scrollTop = y; },
      scrollToEnd: () => undefined,
    }));
    React.useEffect(() => {
      const element = view.current;
      if (!element) return;
      const reportLayout = () => {
        (props.onLayout as ((event: { nativeEvent: { layout: { height: number } } }) => void) | undefined)?.({
          nativeEvent: { layout: { height: element.clientHeight } },
        });
        (props.onContentSizeChange as ((width: number, height: number) => void) | undefined)?.(390, element.scrollHeight);
      };
      element.addEventListener("native-test-layout", reportLayout);
      return () => element.removeEventListener("native-test-layout", reportLayout);
    }, [props.onLayout, props.onContentSizeChange]);
    const scroll = props.onScroll as ((event: { nativeEvent: { contentOffset: { y: number }; contentSize: { height: number }; layoutMeasurement: { height: number } } }) => void) | undefined;
    return React.createElement("div", {
      ...clean(props), ref: view,
      onScroll: (event: React.UIEvent<HTMLDivElement>) => scroll?.({ nativeEvent: {
        contentOffset: { y: event.currentTarget.scrollTop },
        contentSize: { height: event.currentTarget.scrollHeight },
        layoutMeasurement: { height: event.currentTarget.clientHeight },
      } }),
    }, props.children as React.ReactNode);
  });
  return {
    View: host("div"),
    Text: host("span"),
    Pressable,
    TextInput,
    ScrollView,
    ActivityIndicator: () => null,
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1, absoluteFillObject: {} },
    useWindowDimensions: () => ({ width: 390, height: 780 }),
  };
});

vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement(
            "div",
            { role: "dialog", "aria-label": props.accessibilityLabel as string },
            props.children as React.ReactNode,
          )
        : null,
  };
});
vi.mock("../../components/PressableScale", async () => {
  const React = await import("react");
  return {
    PressableScale: (props: Record<string, unknown>) =>
      React.createElement(
        "button",
        { "aria-label": props.accessibilityLabel as string, onClick: props.onPress as () => void },
        props.children as React.ReactNode,
      ),
  };
});
vi.mock("../../components/BackButton", async () => {
  const React = await import("react");
  return {
    BackButton: (props: { onPress: () => void; label: string }) =>
      React.createElement("button", { "aria-label": props.label, onClick: props.onPress }),
  };
});
vi.mock("../../components/NovelReaderSettingsSheet", () => ({ NovelReaderSettingsSheet: () => null }));
vi.mock("../../components/NovelSettingSheet", () => ({ NovelSettingSheet: () => null }));
vi.mock("../../components/NovelReviewSheet", () => ({ NovelReviewSheet: () => null }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: fixture.showToast }) }));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }),
}));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0, top: 0 }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;


const roots: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement; navBack: ReturnType<typeof vi.fn> }> = [];
const NOW = 1_798_000_000_000;
async function seed(source: "a" | "b", paired = true) {
  if (paired) await saveConnection({ token: source.repeat(64), meta: {
    baseUrl: `https://192.0.2.${source === "a" ? 1 : 2}:47822`, host: `192.0.2.${source === "a" ? 1 : 2}`,
    port: 47822, serverName: `独立测试 ${source}`, deviceId: `test-device-${source}`,
    platform: "android", instanceId: `test-instance-${source}`, fingerprint: "01234567",
    tlsFingerprint: source.repeat(64), pairedAt: new Date(NOW).toISOString(),
  } });
  const changes: Change[] = [
    { entity: "novel_project", id: "p1", rev: 1, deleted: false, updated_at: NOW,
      fields: { name: `测试作品 ${source}`, status: "active", createdAt: NOW, updatedAt: NOW } },
    ...["c1", "c2"].map((id, index): Change => ({
      entity: "novel_chapter", id, rev: index + 2, deleted: false, updated_at: NOW,
      fields: { projectId: "p1", volumeId: null, title: index === 0 ? "起雾" : "靠岸", sortOrder: index,
        content: `${source} 端第${index + 1}章正文。\n\n本章第二段。`, wordCount: 20, createdAt: NOW, updatedAt: NOW },
    })),
  ];
  expect((await applyPullChanges(changes)).applied).toBe(3);
}
async function flush() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}
async function waitWrites() {
  await Promise.all([...fixture.inflight]);
  await flush();
}
async function mountReader(chapter: string | null = "c1") {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  const navBack = vi.fn(); const view = {root, host, navBack}; roots.push(view);
  await act(async () => {
    root.render(React.createElement(NovelReaderScreen, { projectId: "p1", initialChapterId: chapter ?? undefined,
      nav: { back: navBack, push: vi.fn() } as never }));
  });
  await flush(); await flush();
  return view;
}
async function closeReader(view: typeof roots[number]) {
  await act(async () => { view.root.unmount(); });
  roots.splice(roots.indexOf(view), 1); view.host.remove();
  await flush();
}

beforeEach(async () => { await closeDatabase(); await openDatabase(); });
afterEach(async () => {
  // Tests release both gates in finally before cleanup. Unmount flush is real, too.
  fixture.writeGate = null; fixture.metaGate = null;
  while (roots.length) await closeReader(roots[roots.length - 1]);
  await waitWrites();
  vi.useRealTimers(); fixture.metaCaptured = false; fixture.oldWritesWaiting = 0; fixture.showToast.mockClear();
  await closeDatabase();
});

describe("R14 接力目标来源租约（真实 Reader 页面）", () => {
  afterEach(() => clearPendingHandoffTargets());

  it("A 来源的旧目标在真实重配 B 后不被同 ID 章节阅读页消费，也不显示旧段提示", async () => {
    await seed("a");
    const oldSignal = connectionSignal();
    setPendingHandoffTarget({ projectId: "p1", chapterId: "c1", paragraphIndex: 1, mode: "read", source: "computer" }, oldSignal);
    await act(async () => { await seed("b"); });
    expect(oldSignal.aborted).toBe(true);
    const view = await mountReader("c1");
    await waitWrites();
    expect(view.host.textContent).toContain("b 端第1章正文");
    expect(view.host.querySelector('[aria-label="已定位到接力段落"]')).toBeNull();
    expect(view.host.textContent).not.toContain("已定位到电脑位置");
    expect(peekPendingHandoffTarget("p1", "c1")).toBeNull();
  });

  it("同源一次性阅读接力正常显示并消费；编辑目标不被阅读页抢走", async () => {
    await seed("a");
    const signal = connectionSignal();
    const editTarget = { projectId: "p1", chapterId: "c2", paragraphIndex: 1, mode: "edit" as const, source: "local" as const };
    setPendingHandoffTarget(editTarget, signal);
    const editView = await mountReader("c2");
    await waitWrites();
    expect(editView.host.textContent).toContain("a 端第2章正文");
    expect(editView.host.querySelector('[aria-label="已定位到接力段落"]')).toBeNull();
    expect(peekPendingHandoffTarget("p1", "c2", signal)).toEqual(editTarget);
    await closeReader(editView);

    setPendingHandoffTarget({ projectId: "p1", chapterId: "c1", paragraphIndex: 1, mode: "read", source: "computer" }, signal);
    const readView = await mountReader("c1");
    await waitWrites();
    expect(readView.host.querySelector('[aria-label="已定位到接力段落"]')).not.toBeNull();
    expect(readView.host.textContent).toContain("已定位到电脑位置");
    expect(peekPendingHandoffTarget("p1", "c1", signal)).toBeNull();
  });
});


describe("R18 本机草稿还原确认精确绑定（真实 Reader + SQLite）", () => {
  async function seedDrafts() {
    await seed("a");
    await saveNovelEditDraft("p1", "c1", { title: "甲章本机草稿", content: "A-draft-original",
      savedAt: NOW + 1, baseUpdatedAt: NOW });
    await saveNovelEditDraft("p1", "c2", { title: "乙章本机草稿", content: "B-draft-must-survive",
      savedAt: NOW + 2, baseUpdatedAt: NOW });
  }

  async function openRestore(view: typeof roots[number]) {
    const button = view.host.querySelector<HTMLButtonElement>('button[aria-label="还原原稿"]');
    expect(button).not.toBeNull();
    await act(async () => { button!.click(); });
    expect(view.host.querySelector('[aria-label="还原原稿确认"]')).not.toBeNull();
  }

  async function confirmRestore(view: typeof roots[number]) {
    const dialog = view.host.querySelector('[aria-label="还原原稿确认"]');
    expect(dialog).not.toBeNull();
    const button = dialog!.querySelector<HTMLButtonElement>('button[aria-label="还原原稿"]');
    expect(button).not.toBeNull();
    await act(async () => { button!.click(); });
    await waitWrites();
  }

  it("甲章确认弹窗仍打开时真实墓碑导致自动切乙章，旧确认绝不可删乙章草稿", async () => {
    await seedDrafts();
    const view = await mountReader("c1");
    expect(view.host.textContent).toContain("A-draft-original");
    await openRestore(view);
    await act(async () => {
      expect((await applyPullChanges([
        { entity: "novel_chapter", id: "c1", rev: 20, deleted: true, updated_at: NOW+20, fields: {} },
      ])).deleted).toBe(1);
      // App's actual sync-driven version prop invalidates the old directory
      // without remounting this Reader, just as a pull in the foreground does.
      view.root.render(React.createElement(NovelReaderScreen, { projectId: "p1", initialChapterId: "c1", version: 1,
        nav: { back: view.navBack, push: vi.fn() } as never }));
    });
    await flush(); await waitWrites();
    expect(view.host.textContent).toContain("B-draft-must-survive");
    await confirmRestore(view);
    const drafts = await getNovelEditDrafts();
    expect(drafts.p1?.c1?.content).toBe("A-draft-original");
    expect(drafts.p1?.c2?.content).toBe("B-draft-must-survive");
  });

  it("同一章确认后数据库已有更新草稿，旧确认不得删最新草稿（未触发读回）", async () => {
    await seedDrafts();
    const view = await mountReader("c1");
    await openRestore(view);
    await saveNovelEditDraft("p1", "c1", { title: "甲章最新标题", content: "A-new-edit-must-survive",
      savedAt: NOW+3, baseUpdatedAt: NOW });
    // No version rerender: user is still looking at the original confirmation.
    expect(view.host.textContent).toContain("A-draft-original");
    await confirmRestore(view);
    const drafts = await getNovelEditDrafts();
    expect(drafts.p1?.c1?.content).toBe("A-new-edit-must-survive");
    expect(drafts.p1?.c2?.content).toBe("B-draft-must-survive");
  });

  it("同一章同一确认版本正常还原原稿，仅该草稿被移除", async () => {
    await seedDrafts();
    const view = await mountReader("c1");
    await openRestore(view);
    await confirmRestore(view);
    const drafts = await getNovelEditDrafts();
    expect(drafts.p1?.c1).toBeUndefined();
    expect(drafts.p1?.c2?.content).toBe("B-draft-must-survive");
    expect(view.host.textContent).toContain("a 端第1章正文");
    expect(view.host.querySelector('[aria-label="还原原稿确认"]')).toBeNull();
  });
});
