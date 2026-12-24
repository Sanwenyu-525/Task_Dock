/**
 * @vitest-environment jsdom
 */
//! 追加项②：首页目录 / 最近目录单一数据源 + 唯一写入口，胶囊首页 ⇄ 完整页双向即时同步。
//!
//! 覆盖：
//! 1. 首页「新增目录」是带文字按钮（可见文案「新增目录」，不再叫收藏/加入收藏）；
//! 2. 胶囊点「新增目录」→ 完整页（同一内核 useHomeDirs / store 镜像）同一帧看到该目录，
//!    胶囊首页 chip 同时出现，且已写入设置快照 —— 无需刷新/延迟；
//! 3. 完整页取消固定（togglePinnedDir）→ 胶囊首页对应 chip 即时消失；
//! 4. 完整页加入首页（togglePinnedDir）→ 胶囊首页 chip 行即时出现；
//! 5. 胶囊 chip 操作面板「从首页移除」→ 完整页即时看到被移除（同一帧同步）；
//! 6. 目录分区：新建分区、把 chip 移入分区（变 .cap-fs-item 卡片）、移出分区、
//!    折叠/展开、重命名、排序、删除，均写同一份 file_workspace_layouts 且与完整页同帧同步。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pickFolder = vi.hoisted(() => vi.fn());
const fsListDir = vi.fn();
const fsPlaces = vi.fn();
const fsKnownFoldersList = vi.fn();
const fsDirSignature = vi.fn();
const fsStat = vi.fn();
const fsJobs = vi.fn();
const fsJobReport = vi.fn();
const fsCopyJobStart = vi.fn();
const onRecycleJobProgress = vi.fn();
const dragPayloadDiscard = vi.fn();

vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => undefined),
}));
vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    fsListDir: (...a: unknown[]) => fsListDir(...a),
    fsPlaces: (...a: unknown[]) => fsPlaces(...a),
    fsKnownFoldersList: (...a: unknown[]) => fsKnownFoldersList(...a),
    fsDirSignature: (...a: unknown[]) => fsDirSignature(...a),
    fsStat: (...a: unknown[]) => fsStat(...a),
    fsJobs: (...a: unknown[]) => fsJobs(...a),
    fsJobReport: (...a: unknown[]) => fsJobReport(...a),
    fsCopyJobStart: (...a: unknown[]) => fsCopyJobStart(...a),
    onRecycleJobProgress: (...a: unknown[]) => onRecycleJobProgress(...a),
    dragPayloadDiscard: (...a: unknown[]) => dragPayloadDiscard(...a),
    // homeDirs 内核立即写盘：settings.update → bridge.updateSettings；回显合并后的快照。
    updateSettings: vi.fn(async (patch: Record<string, unknown>) => {
      const { useSettingsStore } = await import("../../store/useSettingsStore");
      const cur = (useSettingsStore.getState().settings ?? {}) as Record<string, unknown>;
      return { ...cur, ...patch };
    }),
  };
});

import FilesLite from "./FilesLite";
import {
  __resetDirCacheForTests,
  resetDirEventBridgeForTests,
} from "../../lib/filesWorkspace/dirCache";
import { useHomeDirs, togglePinnedDir } from "../../lib/filesWorkspace/homeDirs";
import { FILE_WORKSPACE_SETTING_KEY, type HomeDirSection } from "../../lib/filesWorkspace/persist";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { DIR_DRAG_MIME } from "../../lib/filesWorkspace/dirDrag";

function makeDataTransfer(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const types = Object.keys(initial);
  return {
    get types() {
      return [...types];
    },
    effectAllowed: "uninitialized",
    dropEffect: "none",
    setData(type: string, value: string) {
      if (!types.includes(type)) types.push(type);
      store.set(type, value);
    },
    getData(type: string) {
      return store.get(type) ?? "";
    },
    setDragImage() {},
  };
}

function sectionDrop(sectionId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-fs-section-drop="${sectionId}"]`);
  if (!el) throw new Error(`section drop wrapper not found: ${sectionId}`);
  return el;
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const PINNED_A = "D:\\Pinned\\Alpha";
const PINNED_B = "D:\\Pinned\\Beta";
const NEW_DIR = "D:\\Home\\AddedFolder";

function formatSections(sections: HomeDirSection[]): string {
  return sections
    .map((section) => `${section.name}(${section.dirs.join(",")})${section.collapsed ? "~" : ""}`)
    .join(";");
}

/** 完整页的轻量探针：读同一内核 useHomeDirs 与 store 镜像，验证两侧看到同一份数据。 */
function FullPageProbe() {
  const { pinned, sections, recent } = useHomeDirs();
  const mirror = useFilesWorkspaceStore((s) => s.pinnedDirs);
  const mirrorSections = useFilesWorkspaceStore((s) => s.dirSections);
  return (
    <div data-testid="full-probe">
      {`pinned=[${pinned.join(",")}] sections=[${formatSections(sections)}] recent=[${recent.join(",")}] mirror=[${mirror.join(",")}] mirrorSections=[${formatSections(mirrorSections ?? [])}]`}
    </div>
  );
}

function hydrateStore(
  pinned: string[],
  recent: string[] = [],
  sections: HomeDirSection[] = [],
): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [],
      activePaneId: "pane-1",
      pinnedDirs: pinned,
      dirSections: sections,
      recentDirs: recent,
    },
    "global",
  );
}

function probeText(): string {
  return screen.getByTestId("full-probe").textContent ?? "";
}

beforeEach(() => {
  cleanup();
  __resetDirCacheForTests();
  resetDirEventBridgeForTests();
  pickFolder.mockReset();
  fsListDir.mockReset();
  fsPlaces.mockReset();
  fsKnownFoldersList.mockReset();
  fsDirSignature.mockReset();
  fsStat.mockReset();
  fsJobs.mockReset();
  fsJobReport.mockReset();
  fsCopyJobStart.mockReset();
  onRecycleJobProgress.mockReset();
  dragPayloadDiscard.mockReset();

  fsPlaces.mockResolvedValue([]);
  fsKnownFoldersList.mockResolvedValue([]);
  fsJobs.mockResolvedValue([]);
  fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  useFilesWorkspaceStore.setState({ hydrated: false, pinnedDirs: [], recentDirs: [], dirSections: [] });
  useSettingsStore.setState({ settings: { [FILE_WORKSPACE_SETTING_KEY]: { version: 1, states: {}, templates: [], recentTemplates: [] } } as never });
  useUiStore.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
});

describe("首页「新增目录」带文字按钮", () => {
  it("按钮可见文案为「新增目录」，不是纯图标按钮", () => {
    hydrateStore([]);
    render(<FilesLite />);
    const btn = screen.getByRole("button", { name: "新增目录" });
    expect(btn.textContent?.trim()).toBe("新增目录");
    expect(btn.getAttribute("data-tip")).not.toContain("加入收藏");
  });
});

describe("首页目录 / 最近目录双向即时同步", () => {
  it("胶囊点「新增目录」→ 完整页同一帧可见、胶囊出现新 chip、设置快照已写入", async () => {
    hydrateStore([]);
    pickFolder.mockResolvedValue({ status: "ok", path: NEW_DIR });
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    expect(probeText()).not.toContain(NEW_DIR);

    fireEvent.click(screen.getByRole("button", { name: "新增目录" }));
    // 胶囊提示已添加，首页 chip 出现（不再使用「加入收藏」语义）。
    await screen.findByText("已添加目录");
    // 完整页（探针）无需任何刷新/等待即看到同一份数据。
    expect(probeText()).toContain(`pinned=[${NEW_DIR}]`);
    expect(probeText()).toContain(`mirror=[${NEW_DIR}]`);
    expect(screen.getByRole("button", { name: "进入「AddedFolder」" })).toBeTruthy();
    // 已写进设置快照。
    const persisted = (useSettingsStore.getState().settings as unknown as Record<string, unknown>)[
      FILE_WORKSPACE_SETTING_KEY
    ] as { states: Record<string, { pinnedDirs?: string[] }> };
    expect(persisted.states.global?.pinnedDirs).toContain(NEW_DIR);
  });

  it("完整页移除首页目录 → 胶囊首页对应 chip 即时消失（无刷新/延时）", async () => {
    hydrateStore([PINNED_A, PINNED_B]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    expect(screen.getByRole("button", { name: "进入「Alpha」" })).toBeTruthy();
    expect(probeText()).toContain(PINNED_A);

    await act(async () => {
      await togglePinnedDir(PINNED_A);
    });
    // 同一帧：胶囊 chip 已消失，完整页探针同步只剩 Beta。
    expect(screen.queryByRole("button", { name: "进入「Alpha」" })).toBeNull();
    expect(screen.getByRole("button", { name: "进入「Beta」" })).toBeTruthy();
    expect(probeText()).toBe(
      `pinned=[${PINNED_B}] sections=[] recent=[] mirror=[${PINNED_B}] mirrorSections=[]`,
    );
  });

  it("完整页加入首页目录 → 胶囊首页 chip 即时出现", async () => {
    hydrateStore([]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    expect(screen.queryByRole("button", { name: "进入「Gamma」" })).toBeNull();

    await act(async () => {
      await togglePinnedDir("D:\\Pinned\\Gamma");
    });
    expect(screen.getByRole("button", { name: "进入「Gamma」" })).toBeTruthy();
    expect(probeText()).toContain("D:\\Pinned\\Gamma");
  });

  it("胶囊 chip 操作面板「从首页移除」→ 完整页即时看到该目录已移除", async () => {
    hydrateStore([PINNED_A]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    expect(probeText()).toContain(PINNED_A);

    fireEvent.click(screen.getByRole("button", { name: "目录操作「Alpha」" }));
    const actions = screen.getByRole("group", { name: "目录「Alpha」的操作" });
    await act(async () => {
      fireEvent.click(within(actions).getByRole("button", { name: "从首页移除" }));
    });
    await screen.findByText("已从首页移除");
    expect(screen.queryByRole("button", { name: "进入「Alpha」" })).toBeNull();
    expect(probeText()).toBe("pinned=[] sections=[] recent=[] mirror=[] mirrorSections=[]");
  });
});

describe("目录分区：胶囊内交互 + 同源同步", () => {
  it("新建分区、把 chip 移入分区成卡片（行操作条保留）、移出分区回顶部 chip", async () => {
    hydrateStore([PINNED_A, PINNED_B]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    const quick = screen.getByRole("group", { name: "快速访问" });
    expect(within(quick).getByRole("button", { name: "进入「Alpha」" })).toBeTruthy();

    // 新建空分区。
    fireEvent.click(screen.getByRole("button", { name: "新建目录分区" }));
    fireEvent.change(screen.getByLabelText("分区名称"), { target: { value: "工作" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await screen.findByText("工作");
    await waitFor(() => {
      const state = useFilesWorkspaceStore.getState();
      expect(state.dirSections).toHaveLength(1);
      expect(state.dirSections[0]).toMatchObject({ name: "工作", dirs: [] });
    });
    const sectionId = useFilesWorkspaceStore.getState().dirSections[0].id;
    const persisted = (useSettingsStore.getState().settings as unknown as Record<string, unknown>)[
      FILE_WORKSPACE_SETTING_KEY
    ] as { states: Record<string, { dirSections?: HomeDirSection[] }> };
    expect(persisted.states.global?.dirSections?.[0]).toMatchObject({
      id: sectionId,
      name: "工作",
    });
    // 完整页探针（useHomeDirs 读同一内核）与 store 镜像同帧看到新分区。
    expect(probeText()).toContain("sections=[工作()]");
    expect(probeText()).toContain("mirrorSections=[工作()]");

    // 从 chip 操作面板移入「工作」：不再在顶部 chip 行，而是分区内的 .cap-fs-item 卡片。
    fireEvent.click(screen.getByRole("button", { name: "目录操作「Alpha」" }));
    const chipActions = screen.getByRole("group", { name: "目录「Alpha」的操作" });
    await act(async () => {
      fireEvent.click(within(chipActions).getByRole("button", { name: "移入「工作」" }));
    });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual([PINNED_A]),
    );
    expect(within(quick).queryByRole("button", { name: "进入「Alpha」" })).toBeNull();
    const alphaCardButton = screen.getByRole("button", { name: "进入「Alpha」" });
    expect(alphaCardButton.closest(".cap-fs-item")).toBeTruthy();
    // 完整页同帧看到同一份首页目录（分区归属不影响 pinned 真值），且分区归属同步可见。
    expect(probeText()).toContain(PINNED_A);
    expect(probeText()).toContain(`sections=[工作(${PINNED_A})]`);
    expect(probeText()).toContain(`mirrorSections=[工作(${PINNED_A})]`);

    // 分区卡片沿用现有行操作条：复制目录名 / 终端 / 属性 + 分区移动控制。
    fireEvent.click(screen.getByRole("button", { name: "「Alpha」的更多操作" }));
    const cardActions = screen.getByRole("group", { name: "「Alpha」的操作" });
    expect(within(cardActions).getByRole("button", { name: "复制目录名" })).toBeTruthy();
    expect(within(cardActions).getByRole("button", { name: "在终端中打开" })).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(cardActions).getByRole("button", { name: "移出分区" }));
    });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual([]),
    );
    expect(within(quick).getByRole("button", { name: "进入「Alpha」" })).toBeTruthy();
  });

  it("分区折叠/展开、重命名、上下排序、删除（删除后目录回未分区 chip）", async () => {
    const work: HomeDirSection = {
      id: "sec-work",
      name: "工作",
      collapsed: false,
      dirs: [PINNED_A],
    };
    const docs: HomeDirSection = {
      id: "sec-docs",
      name: "资料",
      collapsed: false,
      dirs: [PINNED_B],
    };
    const gamma = "D:\\Pinned\\Gamma";
    hydrateStore([PINNED_A, PINNED_B, gamma], [], [work, docs]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    const quick = screen.getByRole("group", { name: "快速访问" });
    // 分区内目录不在顶部 chips；未分区的 Gamma 在 chips。
    expect(within(quick).queryByRole("button", { name: "进入「Alpha」" })).toBeNull();
    expect(within(quick).getByRole("button", { name: "进入「Gamma」" })).toBeTruthy();

    // 折叠「工作」：卡片隐藏，折叠状态持久化。
    fireEvent.click(screen.getByRole("button", { name: "折叠分区「工作」" }));
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections[0].collapsed).toBe(true),
    );
    expect(screen.queryByRole("button", { name: "进入「Alpha」" })).toBeNull();
    // 展开恢复。
    fireEvent.click(screen.getByRole("button", { name: "展开分区「工作」" }));
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections[0].collapsed).toBe(false),
    );
    expect(screen.getByRole("button", { name: "进入「Alpha」" })).toBeTruthy();

    // 重命名「资料」→「文档」。
    fireEvent.click(screen.getByRole("button", { name: "分区「资料」的更多操作" }));
    fireEvent.click(
      within(screen.getByRole("group", { name: "分区「资料」的操作" })).getByRole("button", {
        name: "重命名分区",
      }),
    );
    const renameInput = screen.getByLabelText("重命名分区");
    fireEvent.change(renameInput, { target: { value: "文档" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await screen.findByText("文档");
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections.map((s) => s.name)).toEqual([
        "工作",
        "文档",
      ]),
    );

    // 排序：把「文档」上移 → 顺序变为 [文档, 工作]。
    fireEvent.click(screen.getByRole("button", { name: "分区「文档」的更多操作" }));
    fireEvent.click(
      within(screen.getByRole("group", { name: "分区「文档」的操作" })).getByRole("button", {
        name: "上移分区",
      }),
    );
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections.map((s) => s.name)).toEqual([
        "文档",
        "工作",
      ]),
    );

    // 删除「工作」：分区消失，Alpha 回到未分区 chip（pinned 不丢、不碰磁盘）。
    fireEvent.click(screen.getByRole("button", { name: "分区「工作」的更多操作" }));
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("group", { name: "分区「工作」的操作" })).getByRole("button", {
          name: "删除分区",
        }),
      );
    });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections.map((s) => s.name)).toEqual(["文档"]),
    );
    expect(within(quick).getByRole("button", { name: "进入「Alpha」" })).toBeTruthy();
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toContain(PINNED_A);
    expect(probeText()).toContain(PINNED_A);
  });
});

describe("首页分组标题：名称对齐卡片左缘 + 分区箭头放到名称右侧", () => {
  it("分区标题名称在前、折叠箭头在后；「最近」标题无箭头且紧邻最近卡片", () => {
    const work: HomeDirSection = {
      id: "sec-title",
      name: "工作",
      collapsed: false,
      dirs: [PINNED_A],
    };
    hydrateStore([PINNED_A], ["D:\\Recent\\Shot"], [work]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    const toggle = screen.getByRole("button", { name: "折叠分区「工作」" });
    const name = toggle.querySelector(".cap-fs-section-name");
    const chevron = toggle.querySelector(".cap-fs-section-chevron");
    expect(name).toBeTruthy();
    expect(chevron).toBeTruthy();
    expect(toggle.firstElementChild).toBe(name);
    expect(
      Array.from(toggle.children).map((el) =>
        el.matches(".cap-fs-section-name")
          ? "name"
          : el.matches(".cap-fs-section-chevron")
            ? "chevron"
            : el.tagName,
      ),
    ).toEqual(["name", "chevron"]);
    expect(toggle.closest(".cap-fs-section-drop")).toBeTruthy();
    expect(name?.textContent).toBe("工作");

    const recent = screen.getByText("最近");
    expect(recent.classList.contains("cap-file-section")).toBe(true);
    expect(recent.classList.contains("cap-fs-section-head")).toBe(false);
    expect(recent.querySelector("svg")).toBeNull();
    expect(recent.nextElementSibling?.classList.contains("cap-fs-item")).toBe(true);
    expect(recent.closest(".cap-fs-section-drop")).toBeNull();
  });
});

describe("目录拖入分区（内部 DnD，唯一写入口 moveDirToSection）", () => {
  const work: HomeDirSection = {
    id: "sec-work",
    name: "工作",
    collapsed: false,
    dirs: [],
  };

  it("未分区 chip 拖到分区 → 移入分区并落库，拖动中源 dimmed / 目标高亮", async () => {
    hydrateStore([PINNED_A, PINNED_B], [], [work]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    const quick = screen.getByRole("group", { name: "快速访问" });
    const chip = within(quick).getByRole("button", { name: "进入「Alpha」" });
    const unit = chip.closest(".cap-fs-chip-unit") as HTMLElement;
    expect(chip.getAttribute("draggable")).toBe("true");
    expect(unit.getAttribute("data-dir-path")).toBe(PINNED_A);

    const dt = makeDataTransfer();
    fireEvent.dragStart(chip, { dataTransfer: dt });
    expect(dt.types).toContain(DIR_DRAG_MIME);
    expect(dt.getData(DIR_DRAG_MIME)).toBe(PINNED_A);
    expect(dt.effectAllowed).toBe("move");
    expect(unit.classList.contains("is-dragging")).toBe(true);

    const target = sectionDrop(work.id);
    fireEvent.dragOver(target, { dataTransfer: dt });
    expect(target.classList.contains("is-drop-over")).toBe(true);
    expect(dt.dropEffect).toBe("move");

    fireEvent.drop(target, { dataTransfer: dt });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual([PINNED_A]),
    );
    fireEvent.dragEnd(chip, { dataTransfer: dt });
    expect(within(quick).queryByRole("button", { name: "进入「Alpha」" })).toBeNull();
    const card = screen.getByRole("button", { name: "进入「Alpha」" });
    expect(card.closest(".cap-fs-item")).toBeTruthy();
    expect(probeText()).toContain(`sections=[工作(${PINNED_A})]`);
    await screen.findByText("已移入分区「工作」");
  });

  it("分区卡片拖回 chips 行 → 移出分区，chips 行高亮后恢复", async () => {
    hydrateStore([PINNED_A, PINNED_B], [], [{ ...work, dirs: [PINNED_A] }]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    const quick = screen.getByRole("group", { name: "快速访问" });
    const cardButton = screen.getByRole("button", { name: "进入「Alpha」" });
    const card = cardButton.closest(".cap-fs-item") as HTMLElement;
    expect(card.getAttribute("draggable")).toBe("true");
    expect(card.getAttribute("data-dir-kind")).toBe("home");

    const dt = makeDataTransfer();
    fireEvent.dragStart(card, { dataTransfer: dt });
    expect(card.classList.contains("is-dragging")).toBe(true);

    fireEvent.dragOver(quick, { dataTransfer: dt });
    expect(quick.classList.contains("is-drop-over")).toBe(true);
    expect(dt.dropEffect).toBe("move");

    fireEvent.drop(quick, { dataTransfer: dt });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual([]),
    );
    fireEvent.dragEnd(card, { dataTransfer: dt });
    expect(within(quick).getByRole("button", { name: "进入「Alpha」" })).toBeTruthy();
    expect(quick.classList.contains("is-drop-over")).toBe(false);
    expect(probeText()).toContain(`sections=[工作()]`);
  });

  it("分区之间互拖 → 换分区（同一分区不触发写入）", async () => {
    const docs: HomeDirSection = {
      id: "sec-docs",
      name: "资料",
      collapsed: false,
      dirs: [PINNED_B],
    };
    hydrateStore([PINNED_A, PINNED_B], [], [{ ...work, dirs: [PINNED_A] }, docs]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    const card = screen.getByRole("button", { name: "进入「Alpha」" }).closest(
      ".cap-fs-item",
    ) as HTMLElement;
    const sameTarget = sectionDrop(work.id);
    const dtSame = makeDataTransfer();
    fireEvent.dragStart(card, { dataTransfer: dtSame });
    fireEvent.dragOver(sameTarget, { dataTransfer: dtSame });
    expect(sameTarget.classList.contains("is-drop-over")).toBe(false);
    fireEvent.drop(sameTarget, { dataTransfer: dtSame });
    expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual([PINNED_A]);
    fireEvent.dragEnd(card, { dataTransfer: dtSame });

    const docsTarget = sectionDrop(docs.id);
    const dt = makeDataTransfer();
    fireEvent.dragStart(card, { dataTransfer: dt });
    fireEvent.dragOver(docsTarget, { dataTransfer: dt });
    expect(docsTarget.classList.contains("is-drop-over")).toBe(true);
    fireEvent.drop(docsTarget, { dataTransfer: dt });
    await waitFor(() => {
      const sections = useFilesWorkspaceStore.getState().dirSections;
      expect(sections[0].dirs).toEqual([]);
      expect(sections[1].dirs).toEqual([PINNED_B, PINNED_A]);
    });
    fireEvent.dragEnd(card, { dataTransfer: dt });
  });

  it("折叠分区标题行可接 drop；空分区展开时同样可接", async () => {
    const collapsedWork: HomeDirSection = { ...work, collapsed: true };
    const emptyDocs: HomeDirSection = { id: "sec-empty", name: "空分区", collapsed: false, dirs: [] };
    hydrateStore([PINNED_A, PINNED_B], [], [collapsedWork, emptyDocs]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    const chipA = screen.getByRole("button", { name: "进入「Alpha」" });
    const dtA = makeDataTransfer();
    fireEvent.dragStart(chipA, { dataTransfer: dtA });
    const collapsedToggle = screen.getByRole("button", { name: "展开分区「工作」" });
    fireEvent.dragOver(collapsedToggle, { dataTransfer: dtA });
    expect(sectionDrop(collapsedWork.id).classList.contains("is-drop-over")).toBe(true);
    fireEvent.drop(collapsedToggle, { dataTransfer: dtA });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual([PINNED_A]),
    );
    // 折叠状态保持，不因 drop 强制展开。
    expect(useFilesWorkspaceStore.getState().dirSections[0].collapsed).toBe(true);
    fireEvent.dragEnd(chipA, { dataTransfer: dtA });

    const chipB = screen.getByRole("button", { name: "进入「Beta」" });
    const dtB = makeDataTransfer();
    fireEvent.dragStart(chipB, { dataTransfer: dtB });
    const emptyTarget = sectionDrop(emptyDocs.id);
    fireEvent.dragOver(emptyTarget, { dataTransfer: dtB });
    expect(emptyTarget.classList.contains("is-drop-over")).toBe(true);
    fireEvent.drop(emptyTarget, { dataTransfer: dtB });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().dirSections[1].dirs).toEqual([PINNED_B]),
    );
    fireEvent.dragEnd(chipB, { dataTransfer: dtB });
  });

  it("外部文件拖入（Files 类型）不触发内部 drop、不高亮、不改分区；最近卡片不设拖拽源", async () => {
    hydrateStore([PINNED_A, PINNED_B], ["D:\\Recent\\Shot"], [{ ...work, dirs: [PINNED_A] }]);
    render(
      <>
        <FilesLite />
        <FullPageProbe />
      </>,
    );
    const quick = screen.getByRole("group", { name: "快速访问" });
    const ungroupedChip = within(quick).getByRole("button", { name: "进入「Beta」" });
    expect(ungroupedChip.getAttribute("draggable")).toBe("true");

    const target = sectionDrop(work.id);
    const external = makeDataTransfer({ Files: "" });
    fireEvent.dragOver(target, { dataTransfer: external });
    expect(target.classList.contains("is-drop-over")).toBe(false);
    fireEvent.drop(target, { dataTransfer: external });
    expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual([PINNED_A]);

    fireEvent.dragOver(quick, { dataTransfer: external });
    expect(quick.classList.contains("is-drop-over")).toBe(false);

    const recentCard = document.querySelector<HTMLElement>(
      '.cap-fs-item[data-dir-kind="recent"]',
    );
    expect(recentCard).toBeTruthy();
    expect(recentCard?.getAttribute("draggable")).toBe("false");
  });
});

describe("快捷访问 chip 操作面板锚点定位", () => {
  it("展开后按锚点 chip 中心定位并 clamp 在 chips 行内容边界内（写 CSS 变量）", async () => {
    hydrateStore([PINNED_A, PINNED_B], [], [
      { id: "sec-work", name: "工作", collapsed: false, dirs: [] },
    ]);
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("cap-fs-quick-area")) return rect(100, 0, 320, 140);
        if (this.classList.contains("cap-fs-quick")) return rect(100, 0, 320, 32);
        const index = this.getAttribute("data-fs-chip-index");
        if (index === "0") return rect(360, 0, 32, 28);
        if (index === "1") return rect(398, 0, 32, 28);
        if (this.classList.contains("cap-fs-quick-actions")) return rect(0, 40, 180, 80);
        return rect(0, 0, 0, 0);
      });
    try {
      render(<FilesLite />);
      fireEvent.click(screen.getByRole("button", { name: "目录操作「Alpha」" }));
      const area = document.querySelector(".cap-fs-quick-area") as HTMLElement;
      const actions = screen.getByRole("group", { name: "目录「Alpha」的操作" }) as HTMLElement;
      expect(area.querySelector(".cap-fs-quick")?.classList.contains("has-actions")).toBe(true);
      // 锚点中心 x=376 → 相对容器 276；面板宽 180 → raw 186，clamp 到 maxLeft=320-180=140。
      expect(actions.style.getPropertyValue("--cap-fs-quick-actions-left")).toBe("140px");
    } finally {
      rectSpy.mockRestore();
    }
  });
});