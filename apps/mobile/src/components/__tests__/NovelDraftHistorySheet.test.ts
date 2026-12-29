/* @vitest-environment jsdom */
// NovelDraftHistorySheet 交互契约：
// 空态 / 列表标签与当前置顶 / 手动留痕 / 对比切换 / 恢复取消与确认（备份 + onRestore）/
// 另存为笔记 / 保留设置保存与关闭说明。使用隔离 Node SQLite，让独立写连接和真实 kv 读回一致。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelDraftHistorySheet, type NovelDraftHistorySheetProps } from "../NovelDraftHistorySheet";
import * as historyDb from "../../db/novelDraftHistory";
import {
  NOVEL_DRAFT_HISTORY_KEY,
  NOVEL_DRAFT_HISTORY_SETTINGS_KEY,
} from "../../db/novelDraftHistory";
import { getSetting, setSetting } from "../../db/kv";
import { closeDatabase, openDatabase } from "../../db/database";
import { openVerifiedHistorySource, saveVerifiedHistoryDraft } from "../../db/__tests__/novelHistorySourceFixture";

const rnState = vi.hoisted(() => ({
  backHandlers: [] as Array<() => boolean>,
  requestClose: null as null | (() => void),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (
        [
          "children",
          "style",
          "contentContainerStyle",
          "hitSlop",
          "numberOfLines",
          "maxLength",
          "multiline",
          "placeholderTextColor",
          "underlineColorAndroid",
          "textAlignVertical",
          "keyboardShouldPersistTaps",
          "showsVerticalScrollIndicator",
          "accessibilityState",
          "pointerEvents",
        ].includes(key)
      ) {
        continue;
      }
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") next.role = value;
      else if (key.startsWith("on")) continue;
      else next[key] = value;
    }
    return next;
  };
  const host = (tag: string) => (props: Record<string, unknown>) =>
    React.createElement(tag, clean(props), props.children as React.ReactNode);
  const Pressable = (props: Record<string, unknown>) =>
    React.createElement(
      "button",
      {
        ...clean(props),
        onClick: props.onPress as (() => void) | undefined,
        disabled: props.disabled === true,
      },
      props.children as React.ReactNode,
    );
  return {
    View: host("div"),
    Text: host("span"),
    ScrollView: host("div"),
    Pressable,
    Modal: (props: Record<string, unknown>) => {
      rnState.requestClose =
        typeof props.onRequestClose === "function"
          ? (props.onRequestClose as () => void)
          : null;
      return props.visible
        ? React.createElement("div", { role: "dialog" }, props.children as React.ReactNode)
        : null;
    },
    BackHandler: {
      addEventListener: (_type: string, handler: () => boolean) => {
        rnState.backHandlers.push(handler);
        return {
          remove: () => {
            const index = rnState.backHandlers.indexOf(handler);
            if (index >= 0) rnState.backHandlers.splice(index, 1);
          },
        };
      },
    },
    ActivityIndicator: () => React.createElement("div", { role: "status" }, "加载中"),
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
    Dimensions: {
      get: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }),
      addEventListener: () => ({ remove: vi.fn() }),
    },
    Platform: { OS: "android" },
    StatusBar: { currentHeight: 24 },
  };
});

vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../theme/ThemeProvider", async () => {
  const { palette } = await import("../../theme/tokens");
  return { useTheme: () => ({ scheme: "light", tokens: palette("light") }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];

afterEach(() => {
  while (mounted.length) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.host.remove();
  }
});

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  rnState.backHandlers.length = 0;
  rnState.requestClose = null;
});

const T1 = new Date("2026-12-23T09:32:00+08:00").getTime();
const T2 = new Date("2026-12-23T09:18:00+08:00").getTime();
const T3 = new Date("2026-12-23T08:55:00+08:00").getTime();

function seedHistory(versions: unknown[]) {
  return setSetting(
    NOVEL_DRAFT_HISTORY_KEY,
    JSON.stringify({ "p-1": { "c-1": versions } }),
  );
}

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    visible: true,
    projectId: "p-1",
    chapterId: "c-1",
    currentTitle: "雾里的灯塔",
    currentContent: "当前草稿的新句子。",
    currentSavedAt: T1 + 4 * 60_000,
    onClose: vi.fn(),
    onRestore: vi.fn(),
    onSaveAsNote: vi.fn(),
    onToast: vi.fn(),
    ...overrides,
  };
}

function mount(props: NovelDraftHistorySheetProps) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(React.createElement(NovelDraftHistorySheet, props));
  });
  mounted.push({ root, host });
  return { host, root };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function clickByText(host: HTMLDivElement, text: string) {
  const buttons = Array.from(host.querySelectorAll("button"));
  const target = buttons.find((b) => (b.textContent ?? "").includes(text));
  if (!target) {
    throw new Error(`未找到包含「${text}」的按钮；现有：${buttons
      .map((b) => b.textContent)
      .join(" | ")}`);
  }
  act(() => {
    (target as HTMLButtonElement).click();
  });
  return target;
}

function clickByAria(host: HTMLDivElement, label: string) {
  const target = host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
  if (!target) throw new Error(`未找到 aria-label=${label} 的按钮`);
  act(() => target.click());
  return target;
}

async function historyKv(): Promise<unknown> {
  const raw = await getSetting(NOVEL_DRAFT_HISTORY_KEY);
  return raw ? JSON.parse(raw) : null;
}

describe("NovelDraftHistorySheet", () => {
  function protectedHistory() {
    return Array.from({ length: 10 }, (_, index) => ({
      id: `legacy-${index}`, projectId: "p-1", chapterId: "c-1", title: "雾里的灯塔",
      content: `既存不可丢历史正文 ${index}`, savedAt: T1 - index * 60_000,
      trigger: "manual", wordCount: 20, deltaWords: null,
    }));
  }

  it("R10 满额保护旧历史，手动留痕提示提高上限，调整并重试不删除旧版本", async () => {
    await seedHistory(protectedHistory());
    await setSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY, JSON.stringify({ autoIntervalMin: 3, maxVersions: 10 }));
    const initial = await historyKv();
    const props = baseProps();
    const { host } = mount(props);
    await flush();
    clickByText(host, "手动留痕");
    await flush();
    expect(await historyKv()).toEqual(initial);
    expect(host.textContent).toMatch(/旧历史.*保护.*提高保留上限/);
    clickByAria(host, "打开保留设置");
    clickByAria(host, "最多保留 20 个版本");
    clickByAria(host, "保存保留设置");
    await flush();
    clickByText(host, "手动留痕");
    await flush();
    const map = (await historyKv()) as { "p-1": { "c-1": Array<{ id: string; content: string }> } };
    expect(map["p-1"]["c-1"]).toHaveLength(11);
    for (const { id, title, content, savedAt, trigger } of protectedHistory()) {
      expect(map["p-1"]["c-1"]).toContainEqual(expect.objectContaining({ id, title, content, savedAt, trigger }));
    }
    expect(host.textContent).toContain("已手动留痕");
  });

  it("R10 满额时恢复前备份失败，保留当前草稿、全部原历史及恢复重试入口", async () => {
    await seedHistory(protectedHistory());
    await setSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY, JSON.stringify({ autoIntervalMin: 3, maxVersions: 10 }));
    const initial = await historyKv();
    const props = baseProps();
    const { host } = mount(props);
    await flush();
    clickByText(host, "既存不可丢历史正文 0");
    await flush();
    clickByText(host, "恢复此版本");
    await flush();
    clickByAria(host, "确认恢复");
    await flush();
    expect(props.onRestore).not.toHaveBeenCalled();
    expect(await historyKv()).toEqual(initial);
    expect(host.textContent).toContain("版本详情");
    expect(host.textContent).toContain("恢复前无法安全备份当前草稿，未恢复所选版本");
    expect(host.querySelector('button[aria-label="恢复此版本"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="恢复失败说明"]')?.textContent).toContain("未恢复所选版本");
  });

  it("R10 手动留痕和恢复前备份把当前已证镜像来源交给真实DB", async () => {
    const props = baseProps();
    const permit = await openVerifiedHistorySource(props.projectId, props.chapterId);
    const source = await saveVerifiedHistoryDraft(permit, props.projectId, props.chapterId,
      props.currentTitle, props.currentContent, props.currentSavedAt);
    const legacy = protectedHistory()[0];
    await seedHistory([legacy]);
    const { root, host } = mount({ ...props, source });
    await flush();
    clickByText(host, "手动留痕");
    await flush();
    type Raw = { id: string; content: string; trigger: string; retentionSource?: { destination: string; recordSha256: string } };
    const rows = async () => (await historyKv() as { "p-1": { "c-1": Raw[] } })["p-1"]["c-1"];
    const manual = (await rows()).find(row => row.trigger === "manual" && row.id !== legacy.id);
    expect(manual?.retentionSource?.destination).toBeTruthy();
    expect(manual?.retentionSource?.recordSha256).toMatch(/^[a-f0-9]{64}$/);
    const currentContent = "对原稿的尚未保存的新修改";
    act(() => root.render(React.createElement(NovelDraftHistorySheet, { ...props, source, currentContent })));
    await flush();
    clickByText(host, legacy.content);
    await flush();
    clickByText(host, "恢复此版本");
    await flush();
    clickByAria(host, "确认恢复");
    await flush();
    const backup = (await rows()).find(row => row.trigger === "before_restore");
    expect(backup?.content).toBe(currentContent);
    expect(backup?.retentionSource?.destination).toBe(manual?.retentionSource?.destination);
    expect(backup?.retentionSource?.recordSha256).toMatch(/^[a-f0-9]{64}$/);
    expect((await rows()).find(row => row.id === legacy.id)).toEqual(legacy);
    expect(props.onRestore).toHaveBeenCalledExactlyOnceWith(legacy.title, legacy.content, expect.objectContaining({
      projectId: "p-1", chapterId: "c-1", currentTitle: props.currentTitle, currentContent, source,
    }));
  });

  it("R10 恢复备份在途，Android返回不能退出面板后让旧恢复覆盖编辑器", async () => {
    const legacy = protectedHistory()[0];
    await seedHistory([legacy]);
    const props = baseProps();
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const original = historyDb.restoreNovelDraftHistoryVersion;
    const restore = vi.spyOn(historyDb, "restoreNovelDraftHistoryVersion").mockImplementationOnce(async input => {
      const result = await original(input); // 真实备份已落库，延迟实际返回
      await gate;
      return result;
    });
    const { host } = mount(props);
    try {
      await flush();
      clickByText(host, legacy.content);
      await flush();
      clickByText(host, "恢复此版本");
      await flush();
      clickByAria(host, "确认恢复");
      await flush();
      expect(restore).toHaveBeenCalledTimes(1);
      expect(props.onRestore).not.toHaveBeenCalled();
      act(() => rnState.requestClose?.());
      await flush();
      act(() => rnState.requestClose?.());
      await flush();
      expect(props.onClose).not.toHaveBeenCalled();
      expect(host.textContent).toContain("版本详情");
    } finally {
      finish();
      await flush();
      restore.mockRestore();
    }
    expect(props.onRestore).toHaveBeenCalledExactlyOnceWith(legacy.title, legacy.content, expect.objectContaining({
      projectId: "p-1", chapterId: "c-1", currentTitle: props.currentTitle, currentContent: props.currentContent,
    }));
  });

  it("R10 恢复前备份迟到时当前编辑已变化，旧备份保留但不调用覆盖", async () => {
    const legacy = protectedHistory()[0];
    await seedHistory([legacy]);
    const props = baseProps();
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const original = historyDb.restoreNovelDraftHistoryVersion;
    const restore = vi.spyOn(historyDb, "restoreNovelDraftHistoryVersion").mockImplementationOnce(async input => {
      const result = await original(input);
      await gate;
      return result;
    });
    const { host, root } = mount(props);
    try {
      await flush();
      clickByText(host, legacy.content);
      await flush();
      clickByText(host, "恢复此版本");
      await flush();
      clickByAria(host, "确认恢复");
      await flush();
      const map = await historyKv() as { "p-1": { "c-1": Array<{ trigger: string; content: string }> } };
      expect(map["p-1"]["c-1"]).toContainEqual(expect.objectContaining({ trigger: "before_restore", content: props.currentContent }));
      // Parent's live editor snapshot has advanced while old DB reply is held.
      act(() => root.render(React.createElement(NovelDraftHistorySheet, { ...props, currentContent: "新输入不能被旧恢复覆盖" })));
      await flush();
    } finally {
      finish();
      await flush();
      restore.mockRestore();
    }
    expect(props.onRestore).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="恢复失败说明"]')?.textContent).toContain("未恢复所选版本");
  });

  it("空历史：显示首次写稿空态与默认策略摘要", async () => {
    const { host } = mount(baseProps());
    await flush();

    expect(host.textContent).toContain("本机草稿历史");
    expect(host.textContent).toContain("首次写稿，暂无历史版本");
    expect(host.textContent).toContain("自动留痕：每 3 分钟");
    expect(host.textContent).toContain("最多 20 个版本");
    expect(host.textContent).toContain("仅保存在本机");
  });

  it("列表：当前稿置顶，触发标签 / 已发送标记 / 字数变化展示", async () => {
    await seedHistory([
      {
        id: "v-1",
        projectId: "p-1",
        chapterId: "c-1",
        title: "雾里的灯塔",
        content: "第一行旧内容",
        savedAt: T1,
        trigger: "auto",
        wordCount: 6,
        deltaWords: null,
        sentTag: false,
      },
      {
        id: "v-2",
        projectId: "p-1",
        chapterId: "c-1",
        title: "雾里的灯塔",
        content: "发送前的版本正文",
        savedAt: T3,
        trigger: "before_send",
        wordCount: 8,
        deltaWords: 0,
        sentTag: true,
      },
    ]);
    const { host } = mount(baseProps());
    await flush();

    const cards = Array.from(host.querySelectorAll("button[aria-label^='查看版本']"));
    expect(cards).toHaveLength(3); // 当前稿 + 2 条历史
    expect(cards[0].textContent).toContain("当前");
    expect(cards[0].textContent).toContain("当前草稿的新句子");
    expect(host.textContent).toContain("自动保存");
    expect(host.textContent).toContain("发送到电脑前");
    expect(host.textContent).toContain("已提交发送");
    expect(host.textContent).toContain("+");
  });

  it("手动留痕：写入 manual 版本并提示；重复内容不新增", async () => {
    const props = baseProps();
    const { host } = mount(props);
    await flush();

    clickByText(host, "手动留痕");
    await flush();

    const map = (await historyKv()) as { "p-1": { "c-1": Array<{ trigger: string; content: string }> } };
    const versions = map["p-1"]["c-1"];
    expect(versions[0].trigger).toBe("manual");
    expect(versions[0].content).toBe("当前草稿的新句子。");
    expect(host.textContent).toContain("已手动留痕");
    expect(props.onToast).toHaveBeenCalledWith("已手动留痕", "success");

    // 再点一次：内容与最近版本一致，提示无需重复留痕。
    clickByText(host, "手动留痕");
    await flush();
    const after = (await historyKv()) as { "p-1": { "c-1": unknown[] } };
    expect(after["p-1"]["c-1"]).toHaveLength(1);
    expect(host.textContent).toContain("无需重复留痕");
  });

  it("详情对比：切换与当前 / 与上一版，显示增删统计", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(T1 + 4 * 60_000);
    try {
      await seedHistory([
      {
        id: "v-old",
        projectId: "p-1",
        chapterId: "c-1",
        title: "雾里的灯塔",
        content: ["相同行", "旧句子", "结尾"].join("\n"),
        savedAt: T2,
        trigger: "manual",
        wordCount: 9,
        deltaWords: null,
      },
      {
        id: "v-older",
        projectId: "p-1",
        chapterId: "c-1",
        title: "雾里的灯塔",
        content: ["相同行", "结尾"].join("\n"),
        savedAt: T3,
        trigger: "auto",
        wordCount: 6,
        deltaWords: null,
      },
    ]);
    const { host } = mount(baseProps());
    await flush();

    clickByAria(host, "查看版本：今天 09:18");
    await flush();

    expect(host.textContent).toContain("版本详情");
    expect(host.textContent).toContain("新增行");
    expect(host.textContent).toContain("删除行");
    expect(host.textContent).toContain("改写行");
    // 默认与当前对比：当前稿含新句子，旧句被标删除。
    expect(host.textContent).toContain("旧句子");

    clickByText(host, "与上一版对比");
    await flush();
    expect(host.textContent).toContain("与上一版对比");
    } finally {
      clock.mockRestore();
    }
  });

  it("恢复确认取消：不调用 onRestore、不写备份", async () => {
    await seedHistory([
      {
        id: "v-restore",
        projectId: "p-1",
        chapterId: "c-1",
        title: "雾里的灯塔",
        content: "要恢复的旧正文",
        savedAt: T2,
        trigger: "manual",
        wordCount: 7,
        deltaWords: null,
      },
    ]);
    const props = baseProps();
    const { host } = mount(props);
    await flush();

    clickByText(host, "要恢复的旧正文");
    await flush();
    clickByText(host, "恢复此版本");
    await flush();

    expect(host.textContent).toContain("当前草稿会先自动备份");
    clickByAria(host, "取消恢复");
    await flush();

    expect(props.onRestore).not.toHaveBeenCalled();
    const map = (await historyKv()) as { "p-1": { "c-1": unknown[] } };
    expect(map["p-1"]["c-1"]).toHaveLength(1);
    // 仍停留在详情页
    expect(host.textContent).toContain("版本详情");
  });

  it("确认后同一历史ID换内容，服务拒绝且不会创建无效恢复备份", async () => {
    const selected = {
      id:"v-restore",projectId:"p-1",chapterId:"c-1",title:"雾里的灯塔",
      content:"预览时的正文",savedAt:T2,trigger:"manual",wordCount:7,deltaWords:null,
    };
    await seedHistory([selected]);
    const props=baseProps();
    const {host}=mount(props);
    await flush();
    clickByText(host, "预览时的正文");
    await flush();
    clickByAria(host, "恢复此版本");
    await flush();
    await seedHistory([{...selected,content:"确认前被更新的正文"}]);
    const before=await getSetting(NOVEL_DRAFT_HISTORY_KEY);
    clickByAria(host, "确认恢复");
    await flush();
    expect(props.onRestore).not.toHaveBeenCalled();
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
    expect(host.querySelector('[aria-label="恢复失败说明"]')?.textContent).toContain("所选历史版本已变化");
  });

  it("恢复确认：先写恢复前备份，再调用 onRestore 并回到列表", async () => {
    await seedHistory([
      {
        id: "v-restore",
        projectId: "p-1",
        chapterId: "c-1",
        title: "雾里的灯塔",
        content: "要恢复的旧正文",
        savedAt: T2,
        trigger: "manual",
        wordCount: 7,
        deltaWords: null,
      },
    ]);
    const props = baseProps();
    const { host } = mount(props);
    await flush();

    clickByText(host, "要恢复的旧正文");
    await flush();
    clickByText(host, "恢复此版本");
    await flush();
    clickByAria(host, "确认恢复");
    await flush();

    expect(props.onRestore).toHaveBeenCalledTimes(1);
    expect(props.onRestore).toHaveBeenCalledWith("雾里的灯塔", "要恢复的旧正文", expect.objectContaining({
      projectId: props.projectId, chapterId: props.chapterId, currentTitle: props.currentTitle, currentContent: props.currentContent,
    }));

    const map = (await historyKv()) as {
      "p-1": { "c-1": Array<{ id: string; trigger: string; content: string }> };
    };
    const versions = map["p-1"]["c-1"];
    expect(versions[0].trigger).toBe("before_restore");
    expect(versions[0].content).toBe("当前草稿的新句子。");
    expect(versions.some((v) => v.id === "v-restore")).toBe(true);

    // 回到列表
    expect(host.textContent).toContain("版本记录");
    expect(host.textContent).toContain("已恢复所选版本");
  });

  it("另存为笔记：用生成的标题/正文调用 onSaveAsNote，当前草稿不变", async () => {
    await seedHistory([
      {
        id: "v-note",
        projectId: "p-1",
        chapterId: "c-1",
        title: "雾里的灯塔",
        content: "适合存笔记的段落",
        savedAt: T2,
        trigger: "manual",
        wordCount: 8,
        deltaWords: null,
      },
    ]);
    const props = baseProps();
    const { host } = mount(props);
    await flush();

    clickByText(host, "适合存笔记的段落");
    await flush();
    clickByText(host, "另存为笔记");
    await flush();

    expect(props.onSaveAsNote).toHaveBeenCalledTimes(1);
    const [title, body] = (props.onSaveAsNote as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(title).toContain("雾里的灯塔");
    expect(title).toContain("09:18");
    expect(body).toContain("适合存笔记的段落");
    expect(body).toContain("触发方式：手动留痕");
    expect(host.textContent).toContain("已另存为笔记");
    // 当前草稿未被改写
    expect(props.onRestore).not.toHaveBeenCalled();
  });

  it("保留设置：改频率与上限并保存，摘要实时更新；关闭时说明关键快照保留", async () => {
    const { host } = mount(baseProps());
    await flush();

    clickByAria(host, "打开保留设置");
    await flush();
    expect(host.textContent).toContain("自动留痕频率");
    expect(host.textContent).toContain("最多保留版本");

    clickByAria(host, "每 5 分钟自动留痕");
    clickByAria(host, "最多保留 50 个版本");
    await flush();
    expect(host.textContent).toContain("每 5 分钟");
    expect(host.textContent).toContain("最多 50 个版本");

    clickByAria(host, "保存保留设置");
    await flush();

    expect(await getSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY)).toContain('"autoIntervalMin":5');
    expect(await getSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY)).toContain('"maxVersions":50');
    expect(host.textContent).toContain("自动留痕：每 5 分钟");
    expect(host.textContent).toContain("最多 50 个版本");

    // 再次打开并关闭自动留痕：说明仍保留手动 / 发送前 / 恢复前快照。
    clickByAria(host, "打开保留设置");
    await flush();
    clickByAria(host, "关闭自动留痕");
    await flush();
    expect(host.textContent).toContain("仍会保留手动留痕");
    expect(host.textContent).toContain("发送到电脑前快照");
    expect(host.textContent).toContain("恢复前备份");
  });

  it("关闭按钮调用 onClose", async () => {
    const props = baseProps();
    const { host } = mount(props);
    await flush();
    clickByAria(host, "关闭本机草稿历史");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("详情态系统返回先回列表，列表态返回才关闭整个历史面板", async () => {
    await seedHistory([
      {
        id: "v-back",
        projectId: "p-1",
        chapterId: "c-1",
        title: "雾里的灯塔",
        content: "要恢复的旧正文",
        savedAt: T2,
        trigger: "manual",
        wordCount: 7,
        deltaWords: null,
      },
    ]);
    const props = baseProps();
    const { host } = mount(props);
    await flush();

    clickByText(host, "要恢复的旧正文");
    await flush();
    expect(host.textContent).toContain("版本详情");
    // 详情态注册了硬件返回拦截。
    expect(rnState.backHandlers).toHaveLength(1);
    expect(rnState.requestClose).toBeTypeOf("function");

    // Android 弹层系统返回实际走 Modal onRequestClose：详情态只回列表。
    act(() => rnState.requestClose!());
    await flush();
    expect(host.textContent).toContain("版本记录");
    expect(props.onClose).not.toHaveBeenCalled();

    // 列表态再次返回才交给外层关闭。
    act(() => rnState.requestClose!());
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
