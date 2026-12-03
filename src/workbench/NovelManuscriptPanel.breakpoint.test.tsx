/**
 * @vitest-environment jsdom
 */
//! 820px 资料抽屉断点契约（2026-12-03 第三轮整改）。
//!
//! 目标：React 的窄布局阈值与 CSS 完全一致，初次进入窄档默认收起；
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

import NovelManuscriptPanel from "./NovelManuscriptPanel";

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
  api.novelChapterGet.mockResolvedValue({ chapter: { ...chapters[0], content: "初稿" } });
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

  it("抽屉开合不卸载 textarea、不丢草稿、不重复读取本章资料", async () => {
    renderPanel();
    await ready();
    resizeTo(820);
    const textarea = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "抽屉开合期间的草稿" } });
    const callsBefore = contextApi.novelEntityRefList.mock.calls.length;

    fireEvent.click(inspectorToggle());
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "收起本章资料" }));
    await waitFor(() => expect(aside().hasAttribute("hidden")).toBe(true));

    const same = screen.getByLabelText("第一章正文") as HTMLTextAreaElement;
    expect(same).toBe(textarea);
    expect(same.value).toBe("抽屉开合期间的草稿");
    expect(contextApi.novelEntityRefList.mock.calls.length).toBe(callsBefore);
    expect(screen.getByText("待保存")).toBeTruthy();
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

  it("章节操作统一收进更多菜单，行内不再暴露多个图标按钮", async () => {
    renderPanel();
    await ready();

    expect(screen.queryByRole("button", { name: "重命名章节「第一章」" })).toBeNull();
    expect(screen.queryByRole("button", { name: "上移章节「第一章」" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下移章节「第一章」" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除章节「第一章」" })).toBeNull();

    const chapterMenuButton = screen.getByRole("button", { name: "章节「第一章」更多操作" });
    expect(chapterMenuButton.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(chapterMenuButton);
    const chapterMenu = await screen.findByRole("menu", { name: "章节「第一章」更多操作" });
    expect(within(chapterMenu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "重命名",
      "上移一位",
      "下移一位",
      "删除章节",
    ]);

    const volumeMenuButton = screen.getByRole("button", { name: "卷「第一卷」更多操作" });
    fireEvent.click(volumeMenuButton);
    const volumeMenu = await screen.findByRole("menu", { name: "卷「第一卷」更多操作" });
    expect(within(volumeMenu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "重命名卷",
      "上移一卷",
      "下移一卷",
      "删除卷及章节",
    ]);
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
