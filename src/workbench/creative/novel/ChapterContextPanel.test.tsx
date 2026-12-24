/**
 * @vitest-environment jsdom
 */
//! 本章资料面板（2026-11-23）：人物/地点增删改、切换隔离、归档只读、重复关联反馈，
//! 以及第三轮新增的**异步并发回归**（请求在途时切章节 / 切项目）。
//!
//! 并发用例统一用 deferred Promise 精确控制「后端什么时候返回」，
//! 只测正常顺序会漏掉真实的竞态，所以每个用例都把返回时刻安排在最坏位置。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
  novelEntityRefReorder: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { ChapterContextPanel } from "./ChapterContextPanel";
import { __resetChapterRefOpsForTests } from "./chapterRefOps";
import type {
  ChapterRefCounts,
  NovelCharacter,
  NovelEntityRef,
  NovelWorldviewEntry,
} from "./types";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

import { character, worldview, hero, ally, gate, backhill, sect, refHero, refAlly, refGate, refSect } from "./chapterContextFixtures";

interface PanelProps {
  projectId?: string;
  chapterId?: string | null;
  chapterLabel?: string;
  archived?: boolean;
  onNotice?: ReturnType<typeof vi.fn>;
  onCountsChange?: (counts: ChapterRefCounts) => void;
}

function panelElement(options: PanelProps = {}) {
  return (
    <ChapterContextPanel
      projectId={options.projectId ?? "p1"}
      chapterId={options.chapterId === undefined ? "c1" : options.chapterId}
      chapterLabel={options.chapterLabel ?? "第一卷 / 第一章"}
      archived={options.archived ?? false}
      onNotice={options.onNotice ?? vi.fn()}
      onCountsChange={options.onCountsChange}
    />
  );
}

function renderPanel(options: PanelProps = {}) {
  const onNotice = options.onNotice ?? vi.fn();
  // 未显式覆盖的属性在 rerender 后必须保留（否则计数回调会在切章后失效）。
  const base: PanelProps = { ...options, onNotice };
  const view = render(panelElement(base));
  return {
    onNotice,
    view,
    /** 切到另一个章节/项目：模拟真实父组件 rerender。 */
    rerender(next: PanelProps) {
      const merged = { ...base, ...next, onNotice: next.onNotice ?? onNotice };
      view.rerender(panelElement(merged));
    },
  };
}

/** 打开某个分组的添加面板（第三轮 UI：默认收起），可选先输入关键词触发服务端搜索。 */
async function openAddPanel(
  label: "添加人物" | "添加地点" | "添加其他设定",
  keyword?: string,
) {
  const button = await screen.findByRole("button", { name: label });
  fireEvent.click(button);
  if (keyword !== undefined) {
    const searchLabel =
      label === "添加人物"
        ? "搜索全局人物"
        : label === "添加地点"
          ? "搜索地点"
          : "搜索其他设定";
    fireEvent.change(await screen.findByLabelText(searchLabel), {
      target: { value: keyword },
    });
  }
  return button;
}

/** 模拟服务端 LIKE 过滤：姓名 / 别名 / 标签（人物），名称 / 描述 / 标签 + kind（设定）。 */
function filterCharacters(rows: NovelCharacter[], query?: string): NovelCharacter[] {
  const keyword = (query ?? "").trim().toLowerCase();
  if (!keyword) return rows;
  return rows.filter((row) =>
    `${row.name} ${row.aliases} ${row.tags.join(" ")}`.toLowerCase().includes(keyword),
  );
}

function filterWorldview(
  rows: NovelWorldviewEntry[],
  kind?: string,
  query?: string,
): NovelWorldviewEntry[] {
  const keyword = (query ?? "").trim().toLowerCase();
  return rows
    .filter((row) => (kind ? row.kind === kind : true))
    .filter((row) =>
      keyword
        ? `${row.name} ${row.description} ${row.tags.join(" ")}`.toLowerCase().includes(keyword)
        : true,
    );
}

function expandRow(name: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`展开「${name}」`) }));
}

beforeEach(() => {
  // reset 而不是 clear：`mockResolvedValueOnce` 的队列会跨用例残留，
  // 目录调用被服务端搜索替换后，未消费的一次性返回值会污染下一个用例。
  vi.resetAllMocks();
  __resetChapterRefOpsForTests();
  api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => ({
    characters: filterCharacters([hero, ally], query),
    total: filterCharacters([hero, ally], query).length,
  }));
  api.novelWorldviewList.mockImplementation(
    async (_projectId: string, kind?: string, query?: string) => {
      const entries = filterWorldview([gate, backhill, sect], kind, query);
      return { entries, total: entries.length };
    },
  );
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [refHero, refAlly, refGate, refSect] });
  api.novelEntityRefAdd.mockResolvedValue({ reference: refHero });
  api.novelEntityRefUpdate.mockImplementation(async (patch) => ({ reference: { ...refHero, note: patch.note ?? refHero.note, appearanceType: patch.appearanceType ?? refHero.appearanceType, revision: 2 } }));
  api.novelEntityRefDelete.mockResolvedValue({ ok: true });
  api.novelEntityRefReorder.mockResolvedValue({ refsRevision: 1, refs: [refAlly, refHero] });
});

afterEach(() => {
  cleanup();
  // 模块级锁必须显式清理：用例里 intentionally 未完成的 deferred 请求不会自己释放。
  __resetChapterRefOpsForTests();
});

describe("ChapterContextPanel · 读取与计数", () => {
  it("按章节读取引用，人物按出现类型区分，地点与势力分组", async () => {
    const counts = vi.fn();
    renderPanel({ onCountsChange: counts });

    expect(await screen.findByText("林雷")).toBeTruthy();
    expect(api.novelEntityRefList).toHaveBeenCalledWith("p1", null, null, "c1");
    expect(screen.getByText("艾米")).toBeTruthy();
    expect(screen.getByText("青云宗山门")).toBeTruthy();
    // 人物行显示出现类型：实际出场 / 仅提及。
    expect(screen.getByText("实际出场")).toBeTruthy();
    expect(screen.getByText("仅提及")).toBeTruthy();
    // 计数：2 人物（1 出场 1 仅提及）/ 1 地点 / 1 其他设定
    await waitFor(() =>
      expect(counts).toHaveBeenLastCalledWith({
        characters: 2,
        onStage: 1,
        mentioned: 1,
        locations: 1,
        otherWorldview: 1,
      }),
    );
    // 元信息按语义分两组：人物 / 出场 / 仅提及 一组，地点 / 其他 一组。
    expect(screen.getByText("人物 2 · 出场 1 · 仅提及 1")).toBeTruthy();
    expect(screen.getByText("地点 1")).toBeTruthy();
  });

  it("引用读取失败显示错误与重试，且不渲染空列表文案", async () => {
    api.novelEntityRefList
      .mockRejectedValueOnce(new Error("引用表忙"))
      .mockResolvedValue({ refsRevision: 1, refs: [refHero] });
    renderPanel();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("本章资料读取失败");
    });
    expect(screen.queryByText(/本章还没有人物/)).toBeNull();
    // 失败时不把 0 当作真实数字展示。
    expect(screen.getByText("本章资料读取失败")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("林雷")).toBeTruthy();
  });

  it("刷新失败保留最后一次有效列表，只提示错误", async () => {
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refHero] });
    renderPanel();
    await screen.findByText("林雷");

    api.novelEntityRefList.mockRejectedValueOnce(new Error("网络抖了一下"));
    await openAddPanel("添加人物", "艾");
    api.novelEntityRefAdd.mockResolvedValueOnce({ reference: refAlly });
    fireEvent.click(await screen.findByRole("button", { name: "添加「艾米」" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("刷新失败");
    });
    // 上次有效数据仍在（不是空列表）。
    expect(screen.getByText("林雷")).toBeTruthy();
    expect(screen.queryByText(/本章还没有人物/)).toBeNull();
  });

  it("没有选中章节时不发请求，只提示先选章节", async () => {
    renderPanel({ chapterId: null });
    expect(screen.getByText(/先在左侧选择一个章节/)).toBeTruthy();
    expect(api.novelEntityRefList).not.toHaveBeenCalled();
  });

  it("资料分类页签切换选中态，不改写引用数据与分组 DOM", async () => {
    renderPanel();
    await screen.findByText("林雷");
    const panel = screen.getByLabelText("本章资料");
    expect(panel.getAttribute("data-context-category")).toBe("all");
    const categories = screen.getByRole("tablist", { name: "本章资料分类" });
    expect(categories.getAttribute("data-tab-appearance")).toBe("segmented");
    expect(categories.classList.contains("ui-horizontal-tabs")).toBe(false);
    const tabpanel = screen.getByRole("tabpanel");
    expect(tabpanel.id).toBe("chapter-context-panel");
    expect(tabpanel.getAttribute("aria-labelledby")).toBe("chapter-context-tab-all");
    const allTab = screen.getByRole("tab", { name: /全部/ });
    const locationTab = screen.getByRole("tab", { name: /地点/ });
    expect(allTab.getAttribute("aria-controls")).toBe("chapter-context-panel");
    expect(allTab.getAttribute("tabindex")).toBe("0");
    expect(locationTab.getAttribute("tabindex")).toBe("-1");

    fireEvent.click(locationTab);
    expect(panel.getAttribute("data-context-category")).toBe("locations");
    expect(screen.getByRole("tab", { name: /地点/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: /全部/ }).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("tab", { name: /地点/ }).getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("tab", { name: /全部/ }).getAttribute("tabindex")).toBe("-1");
    expect(tabpanel.getAttribute("aria-labelledby")).toBe("chapter-context-tab-locations");
    // 只在 CSS 层切换可见性：人物分组的 DOM 仍在，切回全部不会重新拉取。
    expect(screen.getByLabelText("本章人物")).toBeTruthy();
    expect(api.novelEntityRefList.mock.calls.length).toBe(1);

    fireEvent.click(screen.getByRole("tab", { name: /全部/ }));
    expect(panel.getAttribute("data-context-category")).toBe("all");
    expect(screen.getByRole("tab", { name: /全部/ }).getAttribute("aria-selected")).toBe("true");
    expect(api.novelEntityRefList.mock.calls.length).toBe(1);
  });

  it("页签支持 roving tabIndex 与方向键/Home/End，切分类不丢备注草稿与已有引用", async () => {
    renderPanel();
    await screen.findByText("林雷");
    expandRow("林雷");
    const note = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    fireEvent.change(note, { target: { value: "切分类前写下的草稿" } });
    const callsBefore = api.novelEntityRefList.mock.calls.length;

    const allTab = screen.getByRole("tab", { name: /全部/ });
    allTab.focus();
    expect(document.activeElement).toBe(allTab);

    fireEvent.keyDown(allTab, { key: "ArrowRight" });
    const charactersTab = screen.getByRole("tab", { name: /人物/ });
    expect(charactersTab.getAttribute("aria-selected")).toBe("true");
    expect(charactersTab.getAttribute("tabindex")).toBe("0");
    expect(allTab.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(charactersTab);

    fireEvent.keyDown(charactersTab, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: /全部/ }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /全部/ }));

    fireEvent.keyDown(screen.getByRole("tab", { name: /全部/ }), { key: "End" });
    const otherTab = screen.getByRole("tab", { name: /其他/ });
    expect(otherTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(otherTab);

    fireEvent.keyDown(otherTab, { key: "Home" });
    const backToAll = screen.getByRole("tab", { name: /全部/ });
    expect(backToAll.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(backToAll);

    // 切页签只是可见性变化：面板不重挂、引用不丢、备注草稿保留、没有新增 IPC。
    expect(screen.getByText("林雷")).toBeTruthy();
    expect(screen.getByText("青云宗山门")).toBeTruthy();
    expect(
      (screen.getByLabelText("「林雷」本章备注") as HTMLInputElement).value,
    ).toBe("切分类前写下的草稿");
    expect(api.novelEntityRefList.mock.calls.length).toBe(callsBefore);
  });

  it("切换章节瞬间计数清零，不用旧章节数字冒充新章节", async () => {
    const counts = vi.fn();
    const nextChapter = deferred<{ refsRevision: 1, refs: NovelEntityRef[] }>();
    const { rerender } = renderPanel({ chapterId: "c1", onCountsChange: counts });
    await screen.findByText("林雷");
    await waitFor(() => expect(counts).toHaveBeenLastCalledWith(expect.objectContaining({ characters: 2 })));

    api.novelEntityRefList.mockReturnValueOnce(nextChapter.promise);
    rerender({ chapterId: "c2", chapterLabel: "第一卷 / 第二章" });

    await waitFor(() =>
      expect(counts).toHaveBeenLastCalledWith({
        characters: 0,
        onStage: 0,
        mentioned: 0,
        locations: 0,
        otherWorldview: 0,
      }),
    );
    // 旧章节的人名立即消失（新章节数据还没回来）。
    expect(screen.queryByLabelText("「林雷」本章备注")).toBeNull();

    nextChapter.resolve({ refsRevision: 1, refs: [refAlly] });
    await waitFor(() => expect(counts).toHaveBeenLastCalledWith(expect.objectContaining({ characters: 1 })));
  });
});

describe("ChapterContextPanel · 人物", () => {
  it("搜索后点候选即可添加人物，带出现类型与本章备注", async () => {
    const onNotice = vi.fn();
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [refHero] });
    renderPanel({ onNotice });
    await screen.findByText("林雷");

    // 默认不展开全局人物，必须先点「添加人物」。
    expect(screen.queryByRole("button", { name: "添加「艾米」" })).toBeNull();
    await openAddPanel("添加人物");
    // 已在本章的人物不再出现在候选里。
    expect(screen.queryByRole("button", { name: "添加「林雷」" })).toBeNull();
    fireEvent.change(screen.getByLabelText("搜索全局人物"), { target: { value: "艾" } });
    const candidate = await screen.findByRole("button", { name: "添加「艾米」" });
    fireEvent.change(screen.getByLabelText("新增人物的本章备注"), {
      target: { value: "只在对话里被提到" },
    });
    fireEvent.click(candidate);

    await waitFor(() => {
      expect(api.novelEntityRefAdd).toHaveBeenCalledWith({
        projectId: "p1",
        entityType: "character",
        entityId: "cb",
        chapterId: "c1",
        note: "只在对话里被提到",
        appearanceType: "on_stage", expectedRevision: 1,
      });
    });
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("艾米"));
    expect(api.novelEntityRefList.mock.calls.length).toBeGreaterThan(1);
  });

  it("姓名以外的别名与标签也能搜到候选", async () => {
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [refAlly] });
    renderPanel();
    await screen.findByText("艾米");
    await openAddPanel("添加人物");

    // 空关键词不请求、不铺列表：必须输入后才搜索（长篇小说不再全量加载目录）。
    expect(screen.getByText(/输入姓名 \/ 别名 \/ 标签/)).toBeTruthy();
    expect(api.novelCharacterList).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("搜索全局人物"), { target: { value: "雷子" } });
    expect(await screen.findByRole("button", { name: "添加「林雷」" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("搜索全局人物"), { target: { value: "主角" } });
    expect(await screen.findByRole("button", { name: "添加「林雷」" })).toBeTruthy();
    // 无结果状态明确。
    fireEvent.change(screen.getByLabelText("搜索全局人物"), { target: { value: "不存在的人" } });
    await waitFor(() => {
      expect(screen.getByText(/没有匹配的人物/)).toBeTruthy();
    });
  });

  it("修改出现类型与本章备注只更新引用，不改人物档案", async () => {
    renderPanel();
    await screen.findByText("林雷");

    // 备注与出现类型收在折叠详情里：关键操作仍然可达，但不占常驻空间。
    expect(screen.queryByLabelText("「林雷」本章备注")).toBeNull();
    expandRow("林雷");

    fireEvent.click(screen.getByRole("combobox", { name: "「林雷」出现类型" }));
    fireEvent.click(await screen.findByRole("option", { name: "仅提及" }));
    await waitFor(() => {
      expect(api.novelEntityRefUpdate).toHaveBeenCalledWith({
        id: "r1",
        projectId: "p1",
        note: null,
        appearanceType: "mentioned",
        sortOrder: null, expectedRevision: 1,
      });
    });

    const noteInput = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    expect(noteInput.value).toBe("初登场");
    fireEvent.change(noteInput, { target: { value: "改为回忆中的登场" } });
    fireEvent.blur(noteInput);
    await waitFor(() => {
      expect(api.novelEntityRefUpdate).toHaveBeenCalledWith({
        id: "r1",
        projectId: "p1",
        note: "改为回忆中的登场",
        appearanceType: null,
        sortOrder: null, expectedRevision: 2,
      });
    });
  });

  it("重复添加得到明确反馈", async () => {
    const onNotice = vi.fn();
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [refHero] });
    api.novelEntityRefAdd.mockRejectedValueOnce(new Error("该章节引用已存在"));
    renderPanel({ onNotice });
    await screen.findByText("林雷");

    await openAddPanel("添加人物", "艾");
    fireEvent.click(await screen.findByRole("button", { name: "添加「艾米」" }));
    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("已经在本章资料里"),
      );
    });
  });

  it("解绑只删引用：人物仍可从全局候选再次添加", async () => {
    const onNotice = vi.fn();
    api.novelEntityRefList
      .mockResolvedValueOnce({ refsRevision: 1, refs: [refHero] })
      .mockResolvedValue({ refsRevision: 1, refs: [] });
    renderPanel({ onNotice });
    await screen.findByText("林雷");

    fireEvent.click(screen.getByRole("button", { name: "解除「林雷」在本章的关联" }));

    await waitFor(() => expect(api.novelEntityRefDelete).toHaveBeenCalledWith("r1", 1));
    await openAddPanel("添加人物", "林");
    // 解绑后人物档案仍在（重新出现在候选里），说明没有删除实体。
    expect(await screen.findByRole("button", { name: "添加「林雷」" })).toBeTruthy();
  });
});

describe("ChapterContextPanel · 地点与其他设定", () => {
  it("地点候选只包含 location 类型，并可搜索", async () => {
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [refGate] });
    renderPanel();
    await screen.findByText("青云宗山门");

    await openAddPanel("添加地点", "后山");
    expect(await screen.findByRole("button", { name: "添加「后山禁地」" })).toBeTruthy();
    // 势力不会出现在地点候选里（服务端按 kind=location 过滤）。
    expect(screen.queryByRole("button", { name: "添加「青云宗」" })).toBeNull();
    expect(api.novelWorldviewList).toHaveBeenCalledWith("p1", "location", "后山", {
      limit: 50,
      includeKindCounts: false,
    });

    fireEvent.change(screen.getByLabelText("搜索地点"), { target: { value: "后山" } });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "添加「后山禁地」" })).toBeTruthy();
    });
  });

  it("添加地点写入 worldview 引用且不带人物出现类型", async () => {
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [refGate] });
    renderPanel();
    await screen.findByText("青云宗山门");

    await openAddPanel("添加地点", "后山");
    fireEvent.change(screen.getByLabelText("新增地点的本章备注"), {
      target: { value: "第一章场景" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "添加「后山禁地」" }));

    await waitFor(() => {
      expect(api.novelEntityRefAdd).toHaveBeenCalledWith({
        projectId: "p1",
        entityType: "worldview",
        entityId: "w2",
        chapterId: "c1",
        note: "第一章场景",
        appearanceType: null, expectedRevision: 1,
      });
    });
  });

  it("其他设定默认折叠，展开后按类型分组", async () => {
    renderPanel();
    await screen.findByText("林雷");

    const toggle = screen.getByRole("button", { name: /其他设定/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("青云宗")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByText("青云宗")).toBeTruthy();
    // 分组标题（下拉里也有同名选项文案，这里只校验分组小标题）。
    expect(document.querySelector(".chapter-context-subtitle")?.textContent).toBe(
      "国家/组织/势力",
    );
  });
});

describe("ChapterContextPanel · 切换与归档", () => {
  it("切换章节立即清空旧引用，旧章节响应不能写入新章节", async () => {
    const oldRefs = deferred<{ refsRevision: 1, refs: NovelEntityRef[] }>();
    api.novelEntityRefList.mockReturnValueOnce(oldRefs.promise);
    const { rerender } = renderPanel({ chapterId: "c1" });
    // 旧章节还在加载时切到第二章。
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    rerender({ chapterId: "c2", chapterLabel: "第一卷 / 第二章" });

    expect(await screen.findByText("艾米")).toBeTruthy();
    oldRefs.resolve({ refsRevision: 1, refs: [refHero] });
    await waitFor(() => {
      // 旧章节的「林雷」关联行不得出现在新章节（候选按钮不算）。
      expect(screen.queryByLabelText("「林雷」本章备注")).toBeNull();
    });
  });

  it("切换项目后旧项目资料不污染新项目", async () => {
    const p1Refs = deferred<{ refsRevision: 1, refs: NovelEntityRef[] }>();
    api.novelEntityRefList.mockReturnValueOnce(p1Refs.promise);
    const { rerender } = renderPanel({ projectId: "p1" });

    api.novelCharacterList.mockResolvedValueOnce({ characters: [ally] });
    api.novelWorldviewList.mockResolvedValueOnce({ entries: [], total: 0 });
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    rerender({ projectId: "p2", chapterId: "c1" });

    expect(await screen.findByText("艾米")).toBeTruthy();
    p1Refs.resolve({ refsRevision: 1, refs: [refHero] });
    await waitFor(() => {
      expect(screen.queryByText("林雷")).toBeNull();
    });
    expect(api.novelEntityRefList).toHaveBeenLastCalledWith("p2", null, null, "c1");
  });

  it("归档项目只读：无添加入口、备注只读、解绑禁用", async () => {
    renderPanel({ archived: true });
    await screen.findByText("林雷");

    expect(screen.queryByRole("button", { name: "添加人物" })).toBeNull();
    expect(screen.queryByRole("button", { name: "添加地点" })).toBeNull();
    expect(screen.getByText(/项目已归档，本章资料只读/)).toBeTruthy();
    expandRow("林雷");
    expect(
      (screen.getByLabelText("「林雷」本章备注") as HTMLInputElement).readOnly,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "解除「林雷」在本章的关联" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "上移「林雷」" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("ChapterContextPanel · 异步并发（第三轮回归）", () => {
  it("A. 添加请求在途时切章节：新章节数据不被旧刷新覆盖，草稿不丢、计数不污染", async () => {
    const addRequest = deferred<{ reference: NovelEntityRef }>();
    api.novelEntityRefAdd.mockReturnValueOnce(addRequest.promise);
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refHero] });
    const counts = vi.fn();
    const onNotice = vi.fn();
    const { rerender } = renderPanel({ chapterId: "c1", onCountsChange: counts, onNotice });
    await screen.findByText("林雷");

    await openAddPanel("添加人物", "艾");
    fireEvent.click(await screen.findByRole("button", { name: "添加「艾米」" }));
    await waitFor(() => expect(api.novelEntityRefAdd).toHaveBeenCalledTimes(1));

    // 添加还没返回就切到第二章。
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    rerender({ chapterId: "c2", chapterLabel: "第一卷 / 第二章" });
    expect(await screen.findByText("艾米")).toBeTruthy();

    // 第二章里写一条未保存的备注草稿。
    expandRow("艾米");
    const note = screen.getByLabelText("「艾米」本章备注") as HTMLInputElement;
    fireEvent.change(note, { target: { value: "第二章草稿" } });

    // 第一章的添加请求此刻才成功返回。
    addRequest.resolve({ reference: refHero });
    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("第一卷 / 第一章"));
    });

    // 不得额外刷新（否则会用旧章节结果覆盖新章节），也不得清掉新章节草稿。
    expect(api.novelEntityRefList).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText("「艾米」本章备注") as HTMLInputElement).value).toBe(
      "第二章草稿",
    );
    expect(screen.queryByText("林雷")).toBeNull();
    expect(counts).toHaveBeenLastCalledWith({
      characters: 1,
      onStage: 0,
      mentioned: 1,
      locations: 0,
      otherWorldview: 0,
    });
  });

  it("B. 删除请求在途时切章节：新章节不被旧刷新覆盖，旧 finally 不释放新章节 busy", async () => {
    const deleteRequest = deferred<{ ok: true }>();
    api.novelEntityRefDelete.mockReturnValueOnce(deleteRequest.promise);
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refHero] });
    const onNotice = vi.fn();
    const { rerender } = renderPanel({ chapterId: "c1", onNotice });
    await screen.findByText("林雷");

    fireEvent.click(screen.getByRole("button", { name: "解除「林雷」在本章的关联" }));
    await waitFor(() => expect(api.novelEntityRefDelete).toHaveBeenCalledWith("r1", 1));

    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    rerender({ chapterId: "c2", chapterLabel: "第一卷 / 第二章" });
    expect(await screen.findByText("艾米")).toBeTruthy();

    // 第二章开始自己的添加请求（在途）。
    const addRequest = deferred<{ reference: NovelEntityRef }>();
    api.novelEntityRefAdd.mockReturnValueOnce(addRequest.promise);
    await openAddPanel("添加人物", "林");
    fireEvent.click(await screen.findByRole("button", { name: "添加「林雷」" }));

    // 第一章的删除此刻返回：不得刷新第二章，也不得解除第二章的 busy。
    deleteRequest.resolve({ ok: true });
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith(
        "ok",
        expect.stringContaining("当前已切换到其他章节"),
      ),
    );
    expect(api.novelEntityRefList).toHaveBeenCalledTimes(2);
    expect(screen.getByText("艾米")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "添加人物" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // 第二章自己的请求完成后才恢复可用。
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    addRequest.resolve({ reference: refAlly });
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "添加人物" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(screen.getByText("艾米")).toBeTruthy();
  });

  it("C. 修改备注期间切换项目：旧项目结果不写入新项目", async () => {
    const updateRequest = deferred<{ reference: NovelEntityRef }>();
    api.novelEntityRefUpdate.mockReturnValueOnce(updateRequest.promise);
    const onNotice = vi.fn();
    const { rerender } = renderPanel({ projectId: "p1", onNotice });
    await screen.findByText("林雷");

    expandRow("林雷");
    const note = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    fireEvent.change(note, { target: { value: "旧项目的修改" } });
    fireEvent.blur(note);
    await waitFor(() => expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1));

    // 切到项目 B：人物档案与引用都换成 B 的。
    api.novelCharacterList.mockResolvedValueOnce({ characters: [ally] });
    api.novelWorldviewList.mockResolvedValueOnce({ entries: [], total: 0 });
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    rerender({ projectId: "p2", chapterId: "c1" });
    expect(await screen.findByText("艾米")).toBeTruthy();
    expandRow("艾米");

    const saved = { ...refHero, note: "旧项目的修改" };
    updateRequest.resolve({ reference: saved });
    await waitFor(() => {
      expect(screen.queryByText("林雷")).toBeNull();
    });
    // 旧项目的备注不得写进新项目任何一行（新项目这条引用本来就没有备注）。
    expect((screen.getByLabelText("「艾米」本章备注") as HTMLInputElement).value).toBe("");
  });

  it("D. 调整顺序期间切换章节：旧章节的排序结果不覆盖新章节", async () => {
    const reorderRequest = deferred<{ refsRevision: 1, refs: NovelEntityRef[] }>();
    api.novelEntityRefReorder.mockReturnValueOnce(reorderRequest.promise);
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refHero, refAlly] });
    const onNotice = vi.fn();
    const { rerender } = renderPanel({ chapterId: "c1", onNotice });
    await screen.findByText("林雷");

    fireEvent.click(screen.getByRole("button", { name: "下移「林雷」" }));
    await waitFor(() => {
      expect(api.novelEntityRefReorder).toHaveBeenCalledWith({
        projectId: "p1",
        chapterId: "c1",
        entityType: "character",
        entityKind: null,
        orderedRefIds: ["r2", "r1"], expectedRevision: 1,
      });
    });

    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    rerender({ chapterId: "c2", chapterLabel: "第一卷 / 第二章" });
    expect(await screen.findByText("艾米")).toBeTruthy();

    reorderRequest.resolve({ refsRevision: 1, refs: [refAlly, refHero] });
    await waitFor(() => expect(screen.queryByText("林雷")).toBeNull());
    expect(screen.getByText("艾米")).toBeTruthy();
  });

  it("E. chapterId 变成 null：在途的旧章节请求不能重新填充列表（含回到同章）", async () => {
    const pending = deferred<{ refsRevision: 1, refs: NovelEntityRef[] }>();
    api.novelEntityRefList.mockReturnValueOnce(pending.promise);
    const counts = vi.fn();
    const { rerender } = renderPanel({ chapterId: "c1", onCountsChange: counts });

    rerender({ chapterId: null, chapterLabel: "" });
    expect(screen.getByText(/先在左侧选择一个章节/)).toBeTruthy();
    // 未选中章节时不得发请求。
    expect(api.novelEntityRefList).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(counts).toHaveBeenLastCalledWith({
        characters: 0,
        onStage: 0,
        mentioned: 0,
        locations: 0,
        otherWorldview: 0,
      }),
    );

    // 再回到同一章：key 相同但属于新一代，旧请求仍然必须作废。
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    rerender({ chapterId: "c1", chapterLabel: "第一卷 / 第一章" });
    expect(await screen.findByText("艾米")).toBeTruthy();

    pending.resolve({ refsRevision: 1, refs: [refHero] });
    await waitFor(() => expect(screen.queryByText("林雷")).toBeNull());
    expect(screen.getByText("艾米")).toBeTruthy();
    expect(counts).toHaveBeenLastCalledWith({
      characters: 1,
      onStage: 0,
      mentioned: 1,
      locations: 0,
      otherWorldview: 0,
    });
  });

  it("F. 重排被后端拒绝：显示错误且本地顺序保持不变（事务已回滚）", async () => {
    const onNotice = vi.fn();
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refHero, refAlly] });
    api.novelEntityRefReorder.mockRejectedValueOnce(new Error("引用不属于本章人物"));
    renderPanel({ chapterId: "c1", onNotice });
    await screen.findByText("林雷");

    const downButtons = screen.getAllByRole("button", { name: "下移「林雷」" });
    fireEvent.click(downButtons[0]);

    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("顺序未改变"),
      );
    });
    // 不额外重读；本地顺序仍是林雷在上。
    expect(api.novelEntityRefList).toHaveBeenCalledTimes(1);
    const rows = Array.from(document.querySelectorAll(".chapter-context-name")).map(
      (node) => node.textContent,
    );
    expect(rows.slice(0, 2)).toEqual(["林雷", "艾米"]);
    expect(
      (screen.getByRole("button", { name: "上移「林雷」" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("重排一次提交整组顺序，不再用两次 update 模拟交换", async () => {
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refHero, refAlly] });
    renderPanel({ chapterId: "c1" });
    await screen.findByText("林雷");

    fireEvent.click(screen.getByRole("button", { name: "下移「林雷」" }));

    await waitFor(() => expect(api.novelEntityRefReorder).toHaveBeenCalledTimes(1));
    expect(api.novelEntityRefUpdate).not.toHaveBeenCalled();
    // 提交的是完整分组顺序（两条）。
    expect(api.novelEntityRefReorder.mock.calls[0][0].orderedRefIds).toEqual(["r2", "r1"]);
  });
});

describe("ChapterContextPanel · 第四轮操作锁（跨章节 / 跨卸载）", () => {
  it("A. A→B→A：回到第一章仍显示忙碌，重复修改不会发出第二个写请求", async () => {
    const firstUpdate = deferred<{ reference: NovelEntityRef }>();
    api.novelEntityRefUpdate.mockReturnValueOnce(firstUpdate.promise);
    const onNotice = vi.fn();
    const { rerender } = renderPanel({ chapterId: "c1", onNotice });
    await screen.findByText("林雷");

    expandRow("林雷");
    const note = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    fireEvent.change(note, { target: { value: "第一次修改" } });
    fireEvent.blur(note);
    await waitFor(() => expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1));

    // 第二章另起一个在途写入。
    const secondAdd = deferred<{ reference: NovelEntityRef }>();
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    api.novelEntityRefAdd.mockReturnValueOnce(secondAdd.promise);
    rerender({ chapterId: "c2", chapterLabel: "第一卷 / 第二章" });
    await screen.findByText("艾米");
    await openAddPanel("添加人物", "林");
    fireEvent.click(await screen.findByRole("button", { name: "添加「林雷」" }));
    await waitFor(() => expect(api.novelEntityRefAdd).toHaveBeenCalledTimes(1));

    // 回到第一章：原请求仍未完成，锁必须还在。
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refHero] });
    rerender({ chapterId: "c1", chapterLabel: "第一卷 / 第一章" });
    await screen.findByText("林雷");
    expect(screen.getByText(/正在写入本章资料/)).toBeTruthy();
    expandRow("林雷");
    const lockedNote = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    expect(lockedNote.disabled).toBe(true);
    // 再触发一次提交：锁未释放，不得发出第二个请求（这是旧值覆盖新值的根源）。
    fireEvent.blur(lockedNote);
    expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1);

    // 第一次完成 → 释放锁，才允许再次修改。
    firstUpdate.resolve({ reference: { ...refHero, note: "第一次修改" } });
    await waitFor(() => expect(screen.queryByText(/正在写入本章资料/)).toBeNull());
    await waitFor(() =>
      expect((screen.getByLabelText("「林雷」本章备注") as HTMLInputElement).disabled).toBe(false),
    );

    const fresh = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    fireEvent.change(fresh, { target: { value: "最新输入" } });
    fireEvent.blur(fresh);
    await waitFor(() => expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(2));
    expect(api.novelEntityRefUpdate.mock.calls[1][0].note).toBe("最新输入");

    secondAdd.resolve({ reference: refAlly });
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("第二章")),
    );
  });

  it("B. 切模块卸载后重新挂载：旧请求仍在途时锁依然有效，卸载后不再弹 Toast", async () => {
    const updateRequest = deferred<{ reference: NovelEntityRef }>();
    api.novelEntityRefUpdate.mockReturnValueOnce(updateRequest.promise);
    const beforeUnmountNotice = vi.fn();
    const view = renderPanel({ chapterId: "c1", onNotice: beforeUnmountNotice });
    await screen.findByText("林雷");

    expandRow("林雷");
    const note = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    fireEvent.change(note, { target: { value: "切模块前的修改" } });
    fireEvent.blur(note);
    await waitFor(() => expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1));

    // 模拟 ProjectWorkspacePanel 切到概览：正文模块整体卸载。
    view.view.unmount();
    expect(screen.queryByText(/正在写入本章资料/)).toBeNull();

    // 旧请求还没结束就重新打开正文：重新挂载的面板必须知道该章节仍有写操作。
    const afterRemountNotice = vi.fn();
    const remounted = renderPanel({ chapterId: "c1", onNotice: afterRemountNotice });
    await screen.findByText("林雷");
    expect(screen.getByText(/正在写入本章资料/)).toBeTruthy();
    expandRow("林雷");
    expect((screen.getByLabelText("「林雷」本章备注") as HTMLInputElement).disabled).toBe(true);
    // 不允许再提交。
    fireEvent.blur(screen.getByLabelText("「林雷」本章备注"));
    expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1);

    updateRequest.resolve({ reference: { ...refHero, note: "切模块前的修改" } });
    // 释放锁后，仍在挂载的面板主动重读一次（写操作由已卸载的旧组件发起）。
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1,
      refs: [{ ...refHero, note: "切模块前的修改" }, refAlly, refGate, refSect],
    });
    await waitFor(() => expect(screen.queryByText(/正在写入本章资料/)).toBeNull());
    await waitFor(() =>
      expect((screen.getByLabelText("「林雷」本章备注") as HTMLInputElement).value).toBe(
        "切模块前的修改",
      ),
    );
    // 卸载的旧组件不应向用户抛提示（写入结果只由仍在挂载的面板呈现）。
    expect(beforeUnmountNotice).not.toHaveBeenCalled();
    expect(afterRemountNotice).not.toHaveBeenCalled();
    remounted.view.unmount();
  });

  it("C. 不同章节并发：第一章写操作不锁死第二章", async () => {
    const c1Update = deferred<{ reference: NovelEntityRef }>();
    api.novelEntityRefUpdate.mockReturnValueOnce(c1Update.promise);
    const { rerender } = renderPanel({ chapterId: "c1" });
    await screen.findByText("林雷");

    expandRow("林雷");
    const note = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    fireEvent.change(note, { target: { value: "第一章在途" } });
    fireEvent.blur(note);
    await waitFor(() => expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1));

    // 第二章应当可以独立操作：添加人物立即发出请求。
    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 1, refs: [refAlly] });
    rerender({ chapterId: "c2", chapterLabel: "第一卷 / 第二章" });
    await screen.findByText("艾米");
    expect(screen.queryByText(/正在写入本章资料/)).toBeNull();
    await openAddPanel("添加人物", "林");
    fireEvent.click(await screen.findByRole("button", { name: "添加「林雷」" }));
    await waitFor(() => expect(api.novelEntityRefAdd).toHaveBeenCalledTimes(1));

    c1Update.resolve({ reference: { ...refHero, note: "第一章在途" } });
    await waitFor(() => expect(api.novelEntityRefAdd).toHaveBeenCalledTimes(1));
  });

  it("D. 请求逆序完成也不让旧数据覆盖最新输入", async () => {
    // 第一条写入在途时，界面禁止第二条；第一条结束后才能提交新值，
    // 因此“后返回的旧请求”不存在覆盖窗口。这里用 deferred 精确验证这个顺序。
    const first = deferred<{ reference: NovelEntityRef }>();
    const second = deferred<{ reference: NovelEntityRef }>();
    api.novelEntityRefUpdate
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderPanel({ chapterId: "c1" });
    await screen.findByText("林雷");

    expandRow("林雷");
    const note = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    fireEvent.change(note, { target: { value: "旧值" } });
    fireEvent.blur(note);
    await waitFor(() => expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1));
    expect(api.novelEntityRefUpdate.mock.calls[0][0].note).toBe("旧值");

    // 在途期间再次触发：被锁拒绝，不发第二个请求。
    fireEvent.blur(note);
    expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(1);

    // 第一条返回后立刻提交新值，第二条返回的是新值。
    first.resolve({ reference: { ...refHero, note: "旧值" } });
    await waitFor(() =>
      expect((screen.getByLabelText("「林雷」本章备注") as HTMLInputElement).disabled).toBe(false),
    );
    const again = screen.getByLabelText("「林雷」本章备注") as HTMLInputElement;
    fireEvent.change(again, { target: { value: "新值" } });
    fireEvent.blur(again);
    await waitFor(() => expect(api.novelEntityRefUpdate).toHaveBeenCalledTimes(2));
    expect(api.novelEntityRefUpdate.mock.calls[1][0].note).toBe("新值");

    second.resolve({ reference: { ...refHero, note: "新值" } });
    await waitFor(() =>
      expect((screen.getByLabelText("「林雷」本章备注") as HTMLInputElement).value).toBe("新值"),
    );
    // 最终数据库写入顺序是旧 → 新，没有旧值最后落地。
    expect(api.novelEntityRefUpdate.mock.calls.map((call) => call[0].note)).toEqual([
      "旧值",
      "新值",
    ]);
  });
});

describe("ChapterContextPanel · 服务端候选搜索（250+ 数据）", () => {
  const manyCharacters: NovelCharacter[] = Array.from({ length: 250 }, (_, index) =>
    character(`c-${index + 1}`, `人物${String(index + 1).padStart(3, "0")}`, "", [
      index % 2 === 0 ? "配角" : "主角",
    ]),
  );
  const manyWorldview: NovelWorldviewEntry[] = [
    ...Array.from({ length: 250 }, (_, index) =>
      worldview(`loc-${index + 1}`, "location", `地点${String(index + 1).padStart(3, "0")}`, ""),
    ),
    ...Array.from({ length: 5 }, (_, index) =>
      worldview(`fac-${index + 1}`, "faction", `势力${index + 1}`, ""),
    ),
  ];

  it("搜索最后创建的人物与地点必须命中，类型之间不串数据", async () => {
    api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => {
      const rows = filterCharacters(manyCharacters, query);
      return { characters: rows, total: rows.length, limit: 50, offset: 0, truncated: false };
    });
    api.novelWorldviewList.mockImplementation(
      async (_projectId: string, kind?: string, query?: string) => {
        const rows = filterWorldview(manyWorldview, kind, query);
        return { entries: rows, total: rows.length, filteredTotal: rows.length, limit: 50, offset: 0, truncated: false };
      },
    );
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [] });
    renderPanel({ chapterId: "c1" });
    await screen.findByText(/本章还没有人物/);

    // 第 250 个人物仍能被服务端搜到（不再受 200 条目录上限影响）。
    await openAddPanel("添加人物", "人物250");
    expect(
      await screen.findByRole("button", { name: "添加「人物250」" }),
    ).toBeTruthy();
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物250", { limit: 50 });

    // 250 个地点里的最后一个同样可搜到，且只查 location。
    await openAddPanel("添加地点", "地点250");
    expect(await screen.findByRole("button", { name: "添加「地点250」" })).toBeTruthy();
    expect(api.novelWorldviewList).toHaveBeenLastCalledWith("p1", "location", "地点250", {
      limit: 50,
      includeKindCounts: false,
    });

    // 其他设定分组默认折叠，先展开再按 faction 搜索同一关键词：不得串到地点数据。
    fireEvent.click(screen.getByRole("button", { name: /其他设定/ }));
    await openAddPanel("添加其他设定", "地点250");
    await waitFor(() => {
      expect(screen.getByText("没有匹配的「国家/组织/势力」条目（或都已在本章）。")).toBeTruthy();
    });
    expect(api.novelWorldviewList).toHaveBeenLastCalledWith("p1", "faction", "地点250", {
      limit: 50,
      includeKindCounts: false,
    });
  });

  it("候选最多展示 8 条，服务端达到单页上限时提示继续输入关键词", async () => {
    api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => {
      const rows = filterCharacters(manyCharacters, query);
      // 服务端单页只回 50 条，匹配总数仍是 250。
      const page = rows.slice(0, 50);
      return { characters: page, total: rows.length, limit: 50, offset: 0, truncated: rows.length > 50 };
    });
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [] });
    renderPanel({ chapterId: "c1" });
    await screen.findByText(/本章还没有人物/);

    await openAddPanel("添加人物", "人物");
    await screen.findByText(/仅显示匹配前 50 条，请继续输入关键词/);
    await screen.findByText(/已加载 50 \/ 共 250/);
    const candidateButtons = screen
      .getAllByRole("button", { name: /添加「人物/ })
      .filter((node) => node.className.includes("chapter-context-candidate"));
    expect(candidateButtons).toHaveLength(8);
  });

  it("搜索竞态：先返回的旧关键词响应不得覆盖最新关键词结果", async () => {
    const oldQuery = deferred<{ characters: NovelCharacter[]; total: number }>();
    const oldCharacter = character("c-old", "旧关键词人物");
    const newCharacter = character("c-new", "新关键词人物");
    api.novelCharacterList
      .mockReturnValueOnce(oldQuery.promise)
      .mockResolvedValue({ characters: [newCharacter], total: 1, limit: 50, offset: 0, truncated: false });
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 1, refs: [] });
    renderPanel({ chapterId: "c1" });
    await screen.findByText(/本章还没有人物/);

    await openAddPanel("添加人物", "旧关键词");
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("搜索全局人物"), { target: { value: "新关键词" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));

    // 旧请求此刻才返回：不能把旧候选写回界面。
    oldQuery.resolve({ characters: [oldCharacter], total: 1 });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "添加「旧关键词人物」" })).toBeNull();
    expect(await screen.findByRole("button", { name: "添加「新关键词人物」" })).toBeTruthy();
  });
});
