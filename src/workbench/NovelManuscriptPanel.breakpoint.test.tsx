/**
 * @vitest-environment jsdom
 */
//! 有效内容宽度 820.5px 资料抽屉契约（2026-12-04 第四轮）。
//!
//! 目标：CSS 服从 React 的实测有效宽度，初次进入窄档默认收起；
//! ResizeObserver 重复回调不覆盖用户手动开关；抽屉开合不卸载资料面板 / textarea。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelVolumeList: vi.fn(),
  novelVolumeSave: vi.fn(),
  novelVolumeDelete: vi.fn(),
  novelVolumeDeleteImpact: vi.fn(),
  novelChapterList: vi.fn(),
  novelChapterGet: vi.fn(),
  novelChapterSave: vi.fn(),
  novelChapterSaveContent: vi.fn(),
  novelChapterDelete: vi.fn(),
  novelChapterDeleteImpact: vi.fn(),
}));

const contextApi = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("../lib/bridge", () => api);
vi.mock("./creative/novel/ipc", () => contextApi);
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";
import { installEscapeDispatcher, overlayStack, registerOverlay } from "../lib/overlayStack";

const now = "2026-12-03T09:00:00+00:00";
const volume = {
  id: "v1",
  projectId: "p1",
  title: "第一卷",
  sortOrder: 0,
  createdAt: now,
  updatedAt: now,
};
const chapters = [
  { id: "c1", projectId: "p1", volumeId: "v1", title: "第一章", wordCount: 10, sortOrder: 0, createdAt: now, updatedAt: now },
  { id: "c2", projectId: "p1", volumeId: "v1", title: "第二章", wordCount: 20, sortOrder: 1, createdAt: now, updatedAt: now },
];

const observers: Array<{ callback: ResizeObserverCallback }> = [];

class ResizeObserverMock {
  callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    observers.push(this);
  }
  observe() {}
  disconnect() {}
  unobserve() {}
}

function resizeTo(width: number) {
  const frame = document.querySelector(".manuscript-workbench-frame") as HTMLElement;
  Object.defineProperty(frame, "clientWidth", { configurable: true, value: width });
  const entry = { contentRect: { width } } as ResizeObserverEntry;
  act(() => {
    for (const observer of observers) observer.callback([entry], observer as unknown as ResizeObserver);
  });
}

function renderPanel(extra?: { immersiveMode?: boolean }) {
  return render(
    <NovelManuscriptPanel
      projectId="p1"
      archived={false}
      onNotice={vi.fn()}
      registerFlush={() => {}}
      initialChapterId="c1"
      immersiveMode={extra?.immersiveMode ?? false}
    />,
  );
}

async function ready() {
  await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
  await screen.findByLabelText("第一章正文");
  await waitFor(() => expect(screen.getByText("自动保存")).toBeTruthy());
}

const aside = () => document.querySelector("#manuscript-chapter-context") as HTMLElement;
const inspectorToggle = () => screen.getByRole("button", { name: "本章资料" });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  observers.length = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
  api.novelChapterList.mockResolvedValue({ chapters });
  api.novelChapterGet.mockResolvedValue({ chapter: { ...chapters[0], content: "初稿", contentSha256: "sha-initial" } });
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) => ({
    chapter: { ...chapters[0], id, content, wordCount: content.length, contentSha256: `sha-${content}` },
  }));
  api.novelVolumeDelete.mockResolvedValue(undefined);
  api.novelChapterDelete.mockResolvedValue(undefined);
  api.novelChapterDeleteImpact.mockResolvedValue({});
  api.novelVolumeDeleteImpact.mockResolvedValue({});
  contextApi.novelCharacterList.mockResolvedValue({ characters: [] });
  contextApi.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  contextApi.novelEntityRefList.mockResolvedValue({ refs: [] });
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe("NovelManuscriptPanel · 820px 资料抽屉", () => {
  it("初次进入窄档默认收起，aria-expanded 与 hidden 一致", async () => {
    renderPanel();
    await ready();
    // jsdom initial clientWidth=0，等价于窄档首次进入。
    expect(aside().hasAttribute("hidden")).toBe(true);
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("false");
    expect(inspectorToggle().getAttribute("aria-controls")).toBe("manuscript-chapter-context");
    expect(screen.queryByRole("button", { name: "收起本章资料" })).toBeNull();
  });

  it("821/820/720/561/560 五个边界与 React 状态一致", async () => {
    renderPanel();
    await ready();

    resizeTo(821);
    expect(aside().hasAttribute("hidden")).toBe(false);
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: "收起本章资料" })).toBeNull();

    for (const width of [820, 720, 561, 560]) {
      resizeTo(width);
      expect(aside().hasAttribute("hidden")).toBe(true);
      expect(inspectorToggle().getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByRole("button", { name: "收起本章资料" })).toBeNull();
    }

    resizeTo(821);
    expect(aside().hasAttribute("hidden")).toBe(false);
    expect(screen.queryByRole("button", { name: "收起本章资料" })).toBeNull();
  });

  it("用户打开后重复 ResizeObserver 回调不覆盖，关闭按钮生效", async () => {
    renderPanel();
    await ready();
    resizeTo(820);
    expect(aside().hasAttribute("hidden")).toBe(true);

    fireEvent.click(inspectorToggle());
    expect(aside().hasAttribute("hidden")).toBe(false);
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("true");

    resizeTo(819);
    expect(aside().hasAttribute("hidden")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "收起本章资料" }));
    expect(aside().hasAttribute("hidden")).toBe(true);
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("遮罩与抽屉同标记：关闭后保留但不显示、不接受点击；遮罩点击关闭并回焦", async () => {
    renderPanel();
    await ready();
    resizeTo(820);
    const toggle = inspectorToggle();
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    textarea.setSelectionRange(1, 2);
    textarea.scrollTop = 70;
    const scrim = () => document.querySelector<HTMLElement>(".manuscript-inspector-scrim")!;
    // 窄档挂载后即存在遮罩节点：关闭态用 hidden 承载 160ms 同步淡出，而不是被卸载。
    expect(scrim()).toBeTruthy();
    expect(scrim().hidden).toBe(true);
    expect(aside().hidden).toBe(true);

    fireEvent.click(toggle);
    const title = within(aside()).getByRole("heading", { name: "本章资料" });
    expect(document.activeElement).toBe(title);
    expect(aside().getAttribute("aria-modal")).toBeNull();
    expect(textarea.hasAttribute("inert")).toBe(true);
    expect(scrim().hidden).toBe(false);
    expect(aside().hidden).toBe(false);
    fireEvent.click(within(aside()).getByRole("tab", { name: /人物/ }));
    expect(aside().hasAttribute("hidden")).toBe(false);
    fireEvent.click(scrim());
    expect(document.activeElement).toBe(toggle);
    // 关闭与打开使用同一 hidden 标记；display:none 由 160ms 离散过渡收尾。
    expect(scrim().hidden).toBe(true);
    expect(aside().hidden).toBe(true);
    expect(textarea.hasAttribute("inert")).toBe(false);
    expect([textarea.selectionStart, textarea.selectionEnd, textarea.scrollTop]).toEqual([1, 2, 70]);
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
  });

  it("快速开合再打开：遮罩不残留、抽屉仍可用，正文与选区不丢", async () => {
    renderPanel();
    await ready();
    resizeTo(820);
    const toggle = inspectorToggle();
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    textarea.setSelectionRange(0, 2);
    textarea.scrollTop = 33;
    const scrim = () => document.querySelector<HTMLElement>(".manuscript-inspector-scrim")!;

    fireEvent.click(toggle);
    fireEvent.click(scrim());
    fireEvent.click(toggle);
    expect(scrim().hidden).toBe(false);
    expect(aside().hidden).toBe(false);
    expect(within(aside()).getByRole("tab", { name: /人物/ })).toBeTruthy();
    expect(document.activeElement).toBe(within(aside()).getByRole("heading", { name: "本章资料" }));

    fireEvent.click(within(aside()).getByRole("button", { name: "收起本章资料" }));
    expect(scrim().hidden).toBe(true);
    expect(aside().hidden).toBe(true);
    expect(textarea.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(toggle);
    expect([textarea.selectionStart, textarea.selectionEnd, textarea.scrollTop]).toEqual([0, 2, 33]);
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
  });

  it("窄窗资料覆盖正文时，未遮挡的卷章目录与页头页脚仍可聚焦", async () => {
    renderPanel();
    await ready();
    resizeTo(820);
    fireEvent.click(inspectorToggle());

    const body = screen.getByLabelText("第一章正文");
    const directorySearch = screen.getByRole("searchbox", { name: "搜索卷名或章节名" });
    const footerWidth = within(screen.getByRole("group", { name: "正文阅读宽度" }))
      .getByRole("button", { name: "舒适" });
    expect(body.closest("[inert]")).not.toBeNull();
    expect(aside().getAttribute("aria-modal")).toBeNull();
    for (const visibleControl of [directorySearch, inspectorToggle(), footerWidth]) {
      expect(visibleControl.closest("[inert]")).toBeNull();
      visibleControl.focus();
      expect(document.activeElement).toBe(visibleControl);
      expect(fireEvent.keyDown(visibleControl, { key: "Tab" })).toBe(true);
    }
  });

  it("Escape 按全局栈只关闭最上层；开合不累积重复监听", async () => {
    const dispose = installEscapeDispatcher();
    try {
      renderPanel();
      await ready();
      resizeTo(820);
      fireEvent.click(inspectorToggle());
      const other = vi.fn();
      const reset = registerOverlay({ kind: "dialog", onEscape: other });
      fireEvent.keyDown(window, { key: "Escape" });
      expect(other).toHaveBeenCalledOnce();
      expect(aside().hasAttribute("hidden")).toBe(false);
      reset();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(aside().hasAttribute("hidden")).toBe(true);
      expect(document.querySelector<HTMLElement>(".manuscript-inspector-scrim")!.hidden).toBe(true);
      expect(document.activeElement).toBe(inspectorToggle());

      for (let i = 0; i < 2; i++) {
        fireEvent.click(inspectorToggle());
        expect(overlayStack().filter(({ kind }) => kind === "drawer")).toHaveLength(1);
        fireEvent.keyDown(window, { key: "Escape" });
        expect(overlayStack().filter(({ kind }) => kind === "drawer")).toHaveLength(0);
      }
    } finally {
      dispose();
    }
  });

  it("宽屏手动打开后跨断点保留意图，窄屏手动关闭后恢复宽屏仍保持关闭", async () => {
    renderPanel();
    await ready();
    resizeTo(821.5);
    fireEvent.click(inspectorToggle());
    fireEvent.click(inspectorToggle());
    const textarea = screen.getByLabelText("第一章正文");
    resizeTo(819.5);
    expect(aside().hasAttribute("hidden")).toBe(false);
    expect(aside().getAttribute("data-drawer")).toBe("true");
    expect(screen.getByRole("button", { name: "收起本章资料" })).toBeTruthy();
    resizeTo(821.5);
    expect(aside().hasAttribute("hidden")).toBe(false);
    expect(screen.queryByRole("button", { name: "收起本章资料" })).toBeNull();
    resizeTo(819.5);
    fireEvent.click(screen.getByRole("button", { name: "收起本章资料" }));
    resizeTo(821.5);
    expect(aside().hasAttribute("hidden")).toBe(true);
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
  });

  it("自动保存已在途时开合及跨断点不重复提交，不改变选区或正文", async () => {
    renderPanel();
    await ready();
    resizeTo(820);
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    let finish!: (result: unknown) => void;
    api.novelChapterSaveContent.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.change(textarea, { target: { value: "正在保存的中文稿" } });
    textarea.setSelectionRange(1, 3);
    textarea.scrollTop = 33;
    fireEvent.blur(textarea);
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1));
    fireEvent.click(inspectorToggle());
    resizeTo(822);
    resizeTo(820);
    fireEvent.click(screen.getByRole("button", { name: "收起本章资料" }));
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
    expect([textarea.value, textarea.selectionStart, textarea.selectionEnd, textarea.scrollTop])
      .toEqual(["正在保存的中文稿", 1, 3, 33]);
    await act(async () => finish({ chapter: { ...chapters[0], content: textarea.value, wordCount: 8 } }));
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
  });

  it("抽屉开合不卸载 textarea、不丢草稿、不重复读取本章资料", async () => {
    renderPanel();
    await ready();
    resizeTo(820);
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "抽屉开合期间的草稿" } });
    expect(screen.getByText("待保存")).toBeTruthy();
    const callsBefore = contextApi.novelEntityRefList.mock.calls.length;

    fireEvent.click(inspectorToggle());
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "收起本章资料" }));
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(true));

    const same = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    expect(same).toBe(textarea);
    expect(same.value).toBe("抽屉开合期间的草稿");
    expect(contextApi.novelEntityRefList.mock.calls.length).toBe(callsBefore);
    await waitFor(() => {
      expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
      expect(api.novelChapterSaveContent.mock.calls[0].slice(0, 2)).toEqual(["c1", "抽屉开合期间的草稿"]);
    }, { timeout: 2000 });
  });
});

describe("NovelManuscriptPanel · 统一停靠工作台交互", () => {
  it("卷章目录可收起为展开轨，再次展开恢复目录", async () => {
    renderPanel();
    await ready();
    const root = document.querySelector(".novel-msx-root") as HTMLElement;

    fireEvent.click(screen.getByRole("button", { name: "收起卷章目录" }));
    expect(root.classList.contains("is-tree-collapsed")).toBe(true);
    expect(screen.getByRole("button", { name: "展开卷章目录" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "展开卷章目录" }));
    expect(root.classList.contains("is-tree-collapsed")).toBe(false);
    expect(screen.queryByRole("button", { name: "展开卷章目录" })).toBeNull();
    expect(screen.getByRole("button", { name: "收起卷章目录" })).toBeTruthy();
  });

  it("卷节点可折叠章节列表；不会改变当前选中章节", async () => {
    renderPanel();
    await ready();
    const collapse = screen.getByRole("button", { name: "折叠卷「第一卷」" });
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "第一章" })).toBeTruthy();

    fireEvent.click(collapse);
    expect(screen.getByRole("button", { name: "展开卷「第一卷」" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "第一章" })).toBeNull();
    // 当前章节仍由编辑器持有，不因目录折叠清空。
    expect(screen.getByRole("heading", { level: 2, name: "第一章" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "展开卷「第一卷」" }));
    expect(screen.getByRole("button", { name: "第一章" })).toBeTruthy();
  });

  it("宽档右侧资料栏可键盘调宽，并写入本地记忆", async () => {
    renderPanel();
    await ready();
    resizeTo(900);
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(false));

    const resizer = screen.getByRole("separator", { name: "调整本章资料宽度" });
    expect(resizer.getAttribute("aria-valuenow")).toBe("300");
    fireEvent.keyDown(resizer, { key: "ArrowLeft" });
    expect(screen.getByRole("separator", { name: "调整本章资料宽度" }).getAttribute("aria-valuenow")).toBe("308");
    expect(localStorage.getItem("taskdock.novel.manuscript.inspectorWidth")).toBe("308");

    fireEvent.keyDown(screen.getByRole("separator", { name: "调整本章资料宽度" }), {
      key: "Home",
    });
    expect(screen.getByRole("separator", { name: "调整本章资料宽度" }).getAttribute("aria-valuenow")).toBe("260");
  });

  it("左侧目录默认 280，键盘/旧记忆收敛到 260–320，刷新后保留调整值", async () => {
    const separator = () =>
      screen.getByRole("separator", { name: "调整卷章目录宽度" });

    localStorage.setItem("taskdock.workspace.split.novel-manuscript", "360");
    const first = renderPanel();
    await ready();
    // 旧记忆 360 必须在读取时收敛到新上限 320。
    expect(separator().getAttribute("aria-valuenow")).toBe("320");
    expect(separator().getAttribute("aria-valuemax")).toBe("320");

    fireEvent.keyDown(separator(), { key: "Home" });
    expect(separator().getAttribute("aria-valuenow")).toBe("260");
    expect(separator().getAttribute("aria-valuemin")).toBe("260");

    fireEvent.keyDown(separator(), { key: "ArrowRight" });
    expect(separator().getAttribute("aria-valuenow")).toBe("268");
    expect(localStorage.getItem("taskdock.workspace.split.novel-manuscript")).toBe("268");

    fireEvent.doubleClick(separator());
    expect(separator().getAttribute("aria-valuenow")).toBe("280");
    fireEvent.keyDown(separator(), { key: "ArrowRight" });
    expect(separator().getAttribute("aria-valuenow")).toBe("288");

    first.unmount();
    renderPanel();
    await ready();
    expect(
      screen.getByRole("separator", { name: "调整卷章目录宽度" }).getAttribute("aria-valuenow"),
    ).toBe("288");
  });

  it("821/900/1000/1200 资料栏上限为 frame−520−6，旧 380px 记忆也被夹住", async () => {
    localStorage.setItem("taskdock.novel.manuscript.inspectorWidth", "380");
    renderPanel();
    resizeTo(821);
    await ready();
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(false));

    const resizer = () => screen.getByRole("separator", { name: "调整本章资料宽度" });
    const assertBudget = (frame: number) => {
      const inspector = Number(resizer().getAttribute("aria-valuenow"));
      expect(inspector).toBe(Math.min(380, Math.max(260, frame - 520 - 6)));
      expect(inspector).toBeLessThanOrEqual(380);
      expect(frame - inspector - 6).toBeGreaterThanOrEqual(520);
    };
    assertBudget(821);

    for (const frame of [900, 1000, 1200]) {
      resizeTo(frame);
      await waitFor(() => expect(Number(resizer().getAttribute("aria-valuemax"))).toBe(
        Math.min(380, Math.max(260, frame - 520 - 6)),
      ));
      assertBudget(frame);
    }

    // ≤820 仍走覆盖式抽屉，不参与并排宽度预算。
    resizeTo(820);
    expect(aside().hasAttribute("hidden")).toBe(true);
    expect(screen.queryByRole("separator", { name: "调整本章资料宽度" })).toBeNull();
  });

  it("专注写作模式收起两侧，退出后恢复普通工作台且正文不重挂", async () => {
    const view = render(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={() => {}}
        initialChapterId="c1"
        immersiveMode
      />,
    );
    await ready();
    const root = document.querySelector(".novel-msx-root") as HTMLElement;
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    expect(root.classList.contains("is-focus-mode")).toBe(true);
    expect(screen.getByRole("button", { name: "展开卷章目录" })).toBeTruthy();
    expect(aside().hasAttribute("hidden")).toBe(true);

    view.rerender(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={() => {}}
        initialChapterId="c1"
        immersiveMode={false}
      />,
    );
    await waitFor(() => expect(root.classList.contains("is-focus-mode")).toBe(false));
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
    expect(screen.queryByRole("button", { name: "展开卷章目录" })).toBeNull();
  });

});

describe("NovelManuscriptPanel · 专注退出状态恢复", () => {
  it("窄屏首次以专注模式挂载，退出后目录展开、资料栏仍隐藏且正文不重挂", async () => {
    const view = renderPanel({ immersiveMode: true });
    resizeTo(820);
    await ready();
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    expect(screen.getByRole("button", { name: "展开卷章目录" })).toBeTruthy();
    expect(aside().hasAttribute("hidden")).toBe(true);
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("false");

    view.rerender(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={() => {}}
        initialChapterId="c1"
        immersiveMode={false}
      />,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "收起卷章目录" })).toBeTruthy());
    expect(aside().hasAttribute("hidden")).toBe(true);
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
  });

  it("宽屏首次以专注模式挂载，退出后目录与资料栏均展开且正文不重挂", async () => {
    const view = renderPanel({ immersiveMode: true });
    resizeTo(900);
    await ready();
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    expect(aside().hasAttribute("hidden")).toBe(true);
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("false");

    view.rerender(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={() => {}}
        initialChapterId="c1"
        immersiveMode={false}
      />,
    );
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(false));
    expect(screen.getByRole("button", { name: "收起卷章目录" })).toBeTruthy();
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
  });

  it("普通模式先展开资料、收起目录，再进出专注后恢复原面板状态", async () => {
    const view = renderPanel();
    resizeTo(900);
    await ready();
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(false));

    fireEvent.click(screen.getByRole("button", { name: "收起卷章目录" }));
    expect(screen.getByRole("button", { name: "展开卷章目录" })).toBeTruthy();
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("true");

    view.rerender(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={() => {}}
        initialChapterId="c1"
        immersiveMode
      />,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "展开卷章目录" })).toBeTruthy());
    expect(aside().hasAttribute("hidden")).toBe(true);
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("false");

    view.rerender(
      <NovelManuscriptPanel
        projectId="p1"
        archived={false}
        onNotice={vi.fn()}
        registerFlush={() => {}}
        initialChapterId="c1"
        immersiveMode={false}
      />,
    );
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(false));
    // 进入专注前目录已由用户收起，退出后必须恢复「收起」而不是默认展开。
    expect(screen.getByRole("button", { name: "展开卷章目录" })).toBeTruthy();
    expect(document.querySelector(".manuscript-tree-rail")).not.toBeNull();
    expect(inspectorToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("第一章正文")).toBe(textarea);
  });
});

it("专注折叠轨保持目录挂载和搜索，双向转移键盘焦点且正文不重挂", async () => {
  renderPanel({ immersiveMode: true });
  await ready();
  const editor = screen.getByLabelText("第一章正文");
  const expand = screen.getByRole("button", { name: "展开卷章目录" });
  const controls = expand.getAttribute("aria-controls")!;
  const directory = document.getElementById(controls)!;
  expect(directory.hasAttribute("inert")).toBe(true);
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(expand);
  const collapse = screen.getByRole("button", { name: "收起卷章目录" });
  expect(document.activeElement).toBe(collapse);
  expect(collapse.getAttribute("aria-controls")).toBe(controls);
  expect(collapse.getAttribute("aria-expanded")).toBe("true");
  expect(directory.hasAttribute("inert")).toBe(false);
  const search = screen.getByRole("searchbox", { name: "搜索卷名或章节名" }) as HTMLInputElement;
  fireEvent.change(search, { target: { value: "第一章" } });
  resizeTo(820);
  fireEvent.click(collapse);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "展开卷章目录" }));
  expect(directory.hasAttribute("inert")).toBe(true);
  expect(document.getElementById(controls)).toBe(directory);
  fireEvent.click(screen.getByRole("button", { name: "展开卷章目录" }));
  expect(screen.getByRole("searchbox", { name: "搜索卷名或章节名" })).toBe(search);
  expect(search.value).toBe("第一章");
  resizeTo(560);
  expect(screen.getByLabelText("第一章正文")).toBe(editor);
});
it("专注往返不重建带草稿的自动保存定时器", async () => {
  const props = {
    projectId: "p1",
    archived: false,
    onNotice: vi.fn(),
    registerFlush: () => {},
    initialChapterId: "c1",
  };
  const view = render(<NovelManuscriptPanel {...props} />);
  await ready();
  const editor = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
  vi.useFakeTimers();
  try {
    fireEvent.change(editor, { target: { value: "保留中的草稿" } });
    editor.setSelectionRange(1, 3);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    view.rerender(<NovelManuscriptPanel {...props} immersiveMode />);
    view.rerender(<NovelManuscriptPanel {...props} />);
    expect(screen.getByLabelText("第一章正文")).toBe(editor);
    expect([editor.value, editor.selectionStart, editor.selectionEnd]).toEqual(["保留中的草稿", 1, 3]);
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
    // 到达初始编辑后的 900ms，若专注切换重建过定时器，此处不会发出保存。
    await act(async () => { await vi.advanceTimersByTimeAsync(420); });
    expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
    expect(api.novelChapterSaveContent.mock.calls[0]?.[1]).toBe("保留中的草稿");
  } finally {
    vi.useRealTimers();
  }
});

it("折叠目录扣除48px；抽屉与窄宽夹紧不覆写380px记忆", async () => {
  const pref = "taskdock.novel.manuscript.inspectorWidth";
  localStorage.setItem(pref, "380");
  renderPanel();
  resizeTo(821);
  await ready();
  const resizer = () => screen.queryByRole("separator", { name: "调整本章资料宽度" });
  expect(resizer()?.getAttribute("aria-valuemax")).toBe("295");
  // Directory changes the budget, not manually chosen inspector intent.
  fireEvent.click(inspectorToggle());
  fireEvent.click(inspectorToggle());
  fireEvent.click(screen.getByRole("button", { name: "收起卷章目录" }));
  for (const w of [821, 850, 868, 868.5]) {
    // Test budgets through drawer state; opening is user intent, never a CSS race.
    resizeTo(w);
    if (aside().hidden) fireEvent.click(inspectorToggle());
    expect(aside().dataset.drawer).toBe("true");
    expect(resizer()).toBeNull();
  }
  for (const [w, cap] of [[868.75,294.75],[869,295],[900,326],[1000,380]]) {
    resizeTo(w);
    expect(aside().dataset.drawer).toBeUndefined();
    expect(Number(resizer()?.getAttribute("aria-valuemax"))).toBe(cap);
    expect(Number(resizer()?.getAttribute("aria-valuenow"))).toBe(cap);
    expect(w - 48 - Number(resizer()?.getAttribute("aria-valuenow")) - 6).toBeGreaterThanOrEqual(520);
  }
  expect(localStorage.getItem(pref)).toBe("380");
  resizeTo(869);
  fireEvent.keyDown(resizer()!, { key: "Home" });
  expect(resizer()?.getAttribute("aria-valuenow")).toBe("260");
  fireEvent.keyDown(resizer()!, { key: "End" });
  expect(resizer()?.getAttribute("aria-valuenow")).toBe("295");
  fireEvent.doubleClick(resizer()!);
  expect(resizer()?.getAttribute("aria-valuenow")).toBe("295");
  expect(localStorage.getItem(pref)).toBe("300");
  resizeTo(1000);
  expect(resizer()?.getAttribute("aria-valuenow")).toBe("300");
});

it.each([
  { folded: true, open: true },
  { folded: false, open: false },
])("恢复折叠 $folded / 资料 $open；三次模式往返与迟到 resize 不覆盖", async ({ folded, open }) => {
  const props = { projectId: "p1", archived: false, onNotice: vi.fn(), registerFlush: () => {}, initialChapterId: "c1" };
  const view = render(<NovelManuscriptPanel {...props} />);
  resizeTo(920);
  await ready();
  const editor = screen.getByLabelText("第一章正文");
  if (folded) fireEvent.click(screen.getByRole("button", { name: "收起卷章目录" }));
  if (aside().hidden === open) fireEvent.click(inspectorToggle());
  const expectRestore = () => {
    expect(Boolean(screen.queryByRole("button", { name: "展开卷章目录" }))).toBe(folded);
    expect(aside().hidden).toBe(!open);
    expect(screen.getByLabelText("第一章正文")).toBe(editor);
  };
  expectRestore();
  for (let i = 0; i < 3; i += 1) {
    view.rerender(<NovelManuscriptPanel {...props} immersiveMode />);
    resizeTo(770);
    expect(aside().hidden).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "展开卷章目录" }));
    fireEvent.click(inspectorToggle());
    expect(aside().hidden).toBe(false);
    view.rerender(<NovelManuscriptPanel {...props} />);
    expectRestore();
    resizeTo(900);
    resizeTo(900);
    expectRestore();
    resizeTo(760);
    expectRestore();
    resizeTo(920);
  }
});
