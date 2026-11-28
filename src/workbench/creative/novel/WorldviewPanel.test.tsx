/**
 * @vitest-environment jsdom
 */
//! 小说世界观模块（B2）前端测试：列表与类型筛选、空状态五态、归档只读、章节引用展示。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelCharacterRelationList: vi.fn(),
  novelCharacterRelationSave: vi.fn(),
  novelCharacterRelationDelete: vi.fn(),
  novelCharacterSave: vi.fn(),
  novelCharacterDelete: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelWorldviewSave: vi.fn(),
  novelWorldviewDelete: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { WorldviewPanel } from "./WorldviewPanel";
import type { NovelWorldviewEntry } from "./types";

const base = {
  projectId: "p1",
  projectName: "小说 A",
  kind: "novel" as const,
  rootPath: null,
  rootExists: false,
  devProjectId: null,
  switchModule: vi.fn(),
};

const kingdom = {
  id: "w1",
  projectId: "p1",
  kind: "faction" as const,
  name: "艾尔王国",
  description: "北部强权",
  tags: ["人类"],
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};
const sword = {
  ...kingdom,
  id: "w2",
  kind: "item" as const,
  name: "灰烬之剑",
  description: "传世利器",
  tags: ["武器"],
};
const chapter = {
  id: "ch1",
  projectId: "p1",
  volumeId: null,
  title: "第一章",
  wordCount: 0,
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};
const ref = {
  id: "ref1",
  projectId: "p1",
  entityType: "worldview" as const,
  entityId: "w1",
  entityName: "艾尔王国",
  entityKind: "faction",
  chapterId: "ch1",
  chapterTitle: "第一章",
  volumeTitle: "",
  appearanceType: "" as const,
  sortOrder: 0,
  note: "",
  createdAt: "2026-11-16T09:00:00+00:00",
};
const custom = {
  ...kingdom,
  id: "w4",
  kind: "custom" as const,
  name: "训练手册",
  description: "通用设定条目",
  tags: ["资料"],
};
const school = {
  id: "w3",
  projectId: "p1",
  kind: "location" as const,
  name: "江城一中",
  description: "重点中学，故事主要舞台",
  tags: ["校园", "体育"],
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};
const locRef = {
  ...ref,
  id: "ref2",
  entityId: "w3",
  entityName: "江城一中",
  entityKind: "location",
};

/** 页面上的「创建类入口」：空态下必须只剩 toolbar 那一个。 */
function createEntries() {
  return screen.queryAllByRole("button", {
    name: /新建设定|创建第一条设定|新建设定条目/,
  });
}

/** 服务端六类聚合计数（与分页无关）；列表只回少量条目时计数仍显示全量。 */
const kindCounts = {
  total: 2,
  location: 0,
  faction: 1,
  item: 1,
  ability: 0,
  event: 0,
  custom: 0,
};

function worldviewResult(
  entries: NovelWorldviewEntry[],
  overrides: Partial<{
    total: number;
    filteredTotal: number;
    truncated: boolean;
    kindCounts: typeof kindCounts;
  }> = {},
) {
  return {
    entries,
    total: overrides.total ?? entries.length,
    filteredTotal: overrides.filteredTotal ?? entries.length,
    limit: 200,
    offset: 0,
    truncated: overrides.truncated ?? false,
    kindCounts: overrides.kindCounts ?? kindCounts,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelWorldviewList.mockResolvedValue(worldviewResult([kingdom, sword]));
  api.novelEntityRefList.mockResolvedValue({ refs: [ref] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelWorldviewSave.mockResolvedValue({ entry: kingdom });
  api.novelWorldviewDelete.mockResolvedValue({ ok: true });
  // kind 入口语境会读人物档案与人物关系；默认空快照，避免用例里出现未定义返回值。
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0, limit: 200, offset: 0, truncated: false });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
});

afterEach(() => cleanup());

describe("WorldviewPanel", () => {
  it("统一页选中势力条目先出只读详情，点编辑才进入表单", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    expect(screen.getByText("灰烬之剑")).toBeTruthy();

    screen.getByText("艾尔王国").click();
    // 只读详情：描述可见、编辑入口存在，不直接进入表单。
    expect(await screen.findByText("北部强权")).toBeTruthy();
    expect(screen.queryByLabelText("名称")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    const nameInput = await screen.findByLabelText("名称");
    expect((nameInput as HTMLInputElement).value).toBe("艾尔王国");
    expect(await screen.findByDisplayValue("北部强权")).toBeTruthy();
  });

  it("集合为空时只有 toolbar 一个创建入口，右侧不放大卡片", async () => {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([]));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    expect(await screen.findByText("还没有世界观设定")).toBeTruthy();
    expect(createEntries()).toHaveLength(1);
    expect(screen.getByRole("button", { name: "新建设定" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "清空筛选" })).toBeNull();
  });

  it("空列表点击新建设定即可填写并保存首条设定", async () => {
    const newEntry = { ...kingdom, id: "wnew", name: "新设定" };
    api.novelWorldviewList
      .mockResolvedValueOnce(worldviewResult([]))
      .mockResolvedValue(worldviewResult([newEntry]));
    api.novelWorldviewSave.mockResolvedValue({ entry: newEntry });
    const onNotice = vi.fn();
    render(<WorldviewPanel {...base} archived={false} onNotice={onNotice} />);

    await waitFor(() => {
      expect(screen.getByText("还没有世界观设定")).toBeTruthy();
    });
    screen.getByRole("button", { name: "新建设定" }).click();

    const nameInput = await screen.findByLabelText("名称");
    fireEvent.change(nameInput, { target: { value: "新设定" } });
    screen.getByRole("button", { name: "保存设定" }).click();

    await waitFor(() => {
      expect(api.novelWorldviewSave).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ name: "新设定" }),
        null,
      );
    });
    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("新设定"));
    });
  });

  it("顶部类型统计展示真实计数，点击即切换筛选", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    const stats = screen.getByRole("group", { name: "世界观类型统计" });
    const totalButton = within(stats).getByRole("button", { name: /世界观条目总数/ });
    await waitFor(() => expect(totalButton.textContent).toContain("2"));
    const factionButton = within(stats).getByRole("button", { name: /国家\/组织\/势力/ });
    expect(factionButton.textContent).toContain("1");
    expect(factionButton.getAttribute("aria-pressed")).toBe("false");

    api.novelWorldviewList.mockClear();
    fireEvent.click(factionButton);
    await waitFor(() => {
      expect(api.novelWorldviewList).toHaveBeenCalledWith(
        "p1",
        "faction",
        null,
        expect.objectContaining({ limit: 200, offset: 0 }),
      );
    });
    expect(factionButton.getAttribute("aria-pressed")).toBe("true");
  });

  it("类型筛选是紧凑单选下拉：选中类型后按类型请求后端，且不常驻横向滚动条", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    // 旧实现是「全部 / 地点 / 势力 …」按钮组，窄侧栏必然长出横向滚动条。
    expect(screen.queryByRole("group", { name: "按类型筛选" })).toBeNull();
    expect(document.querySelector(".novel-kind-filters")).toBeNull();

    const trigger = screen.getByRole("combobox", { name: "按类型筛选" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger.textContent).toContain("全部类型");

    api.novelWorldviewList.mockClear();
    fireEvent.click(trigger);
    const option = screen.getByRole("option", { name: "物品道具" });
    fireEvent.click(option);

    await waitFor(() => {
      expect(api.novelWorldviewList).toHaveBeenCalledWith(
        "p1",
        "item",
        null,
        expect.objectContaining({ limit: 200, offset: 0 }),
      );
    });
    // 选中的类型回显在触发按钮上，而不是靠 aria-pressed 的按钮组。
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "按类型筛选" }).textContent,
      ).toContain("物品道具"),
    );
  });

  it("有数据但未选择时右侧展示选择提示且不带创建按钮", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    expect(screen.getByText("选择一条设定")).toBeTruthy();
    expect(createEntries()).toHaveLength(1);
  });

  it("筛选无结果时展示清空筛选，点击后同时清空搜索与类型", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    api.novelWorldviewList.mockResolvedValue(worldviewResult([]));
    fireEvent.change(screen.getByLabelText("搜索设定"), { target: { value: "不存在" } });
    await waitFor(() => {
      expect(api.novelWorldviewList).toHaveBeenCalledWith(
        "p1",
        null,
        "不存在",
        expect.objectContaining({ limit: 200, offset: 0 }),
      );
    });

    fireEvent.click(screen.getByRole("combobox", { name: "按类型筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "物品道具" }));
    await waitFor(() => {
      expect(api.novelWorldviewList).toHaveBeenCalledWith(
        "p1",
        "item",
        "不存在",
        expect.objectContaining({ limit: 200, offset: 0 }),
      );
    });

    expect(await screen.findByText("没有匹配的设定")).toBeTruthy();
    // 筛选无结果不能退化成首次创建引导。
    expect(screen.queryByText("还没有世界观设定")).toBeNull();

    api.novelWorldviewList.mockClear();
    screen.getByRole("button", { name: "清空筛选" }).click();

    await waitFor(() => {
      expect(api.novelWorldviewList).toHaveBeenCalledWith(
        "p1",
        null,
        null,
        expect.objectContaining({ limit: 200, offset: 0 }),
      );
    });
    expect((screen.getByLabelText("搜索设定") as HTMLInputElement).value).toBe("");
    // 类型筛选回到「全部类型」，不会残留上一次的类型条件。
    expect(screen.getByRole("combobox", { name: "按类型筛选" }).textContent).toContain(
      "全部类型",
    );
  });

  it("加载失败时左侧可重试，右侧不误判为未选择", async () => {
    api.novelWorldviewList
      .mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValue(worldviewResult([kingdom]));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("读取失败");
    });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByText("设定列表读取失败，请在左侧重试。")).toBeTruthy();
    expect(screen.queryByText("选择一条设定")).toBeNull();

    screen.getByRole("button", { name: "重试" }).click();
    expect(await screen.findByText("艾尔王国")).toBeTruthy();
    expect(screen.getByText("选择一条设定")).toBeTruthy();
  });

  it("归档项目：新建/保存/删除入口置灰并展示只读原因", async () => {
    render(<WorldviewPanel {...base} archived onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    expect(
      (screen.getByRole("button", { name: "新建设定" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
  });

  it("归档且集合为空时不存在可点击的创建入口", async () => {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([]));
    render(<WorldviewPanel {...base} archived onNotice={vi.fn()} />);

    expect(await screen.findByText("还没有世界观设定")).toBeTruthy();
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
    const entries = createEntries();
    expect(entries).toHaveLength(1);
    expect(entries.filter((entry) => !(entry as HTMLButtonElement).disabled)).toHaveLength(0);
  });
});

describe("WorldviewPanel · 地点语境（locationContext）", () => {
  it("固定只请求地点类型，侧栏为地点管理，不渲染类型统计卡与类型下拉", async () => {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([school]));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} locationContext />);

    await screen.findByText("江城一中");
    await waitFor(() => {
      expect(api.novelWorldviewList).toHaveBeenCalledWith(
        "p1",
        "location",
        null,
        expect.objectContaining({ limit: 200, offset: 0 }),
      );
    });
    expect(screen.getByText("地点管理")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建地点" })).toBeTruthy();
    // 地点语境不展示跨类型统计卡与类型筛选下拉。
    expect(screen.queryByRole("group", { name: "世界观类型统计" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "按类型筛选" })).toBeNull();
  });

  it("选中后展示只读骨架：真实字段回显，缺字段标注暂未提供，关联章节来自真实引用", async () => {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([school]));
    api.novelEntityRefList.mockResolvedValue({ refs: [locRef] });
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} locationContext />);

    await screen.findByText("江城一中");
    screen.getByText("江城一中").click();

    // 简介与标签来自现有字段（行摘要与骨架段落至少一处回显）。
    expect((await screen.findAllByText("重点中学，故事主要舞台")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("校园")).toBeTruthy();
    expect(screen.getByText("体育")).toBeTruthy();

    // 基础信息：正式名称 / 类型回显；别名、地区、重要性、首次出现无字段，占位说明。
    expect(screen.getByText("正式名称")).toBeTruthy();
    expect(screen.getByText("类型")).toBeTruthy();
    expect(screen.getAllByText("暂未提供").length).toBeGreaterThan(0);

    // 右栏：关联信息 / 空间关系占位；关联章节为真实引用。
    expect(screen.getByText("关联信息")).toBeTruthy();
    expect(screen.getByText("空间关系")).toBeTruthy();
    expect(screen.getByText("暂未提供空间关系数据")).toBeTruthy();
    expect(await screen.findByText("未分卷 / 第一章")).toBeTruthy();

    // 不渲染假图集、假封面、假空间关系节点，也不直接进入编辑表单。
    expect(screen.queryByText("地点图集")).toBeNull();
    expect(screen.queryByText("空间关系简图")).toBeNull();
    expect(screen.queryByLabelText("名称")).toBeNull();
  });

  it("骨架点「编辑」进入表单，类型下拉禁用，保存后回到只读骨架", async () => {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([school]));
    api.novelWorldviewSave.mockResolvedValue({ entry: school });
    const onNotice = vi.fn();
    render(<WorldviewPanel {...base} archived={false} onNotice={onNotice} locationContext />);

    await screen.findByText("江城一中");
    screen.getByText("江城一中").click();
    await screen.findByText("重点中学，故事主要舞台");

    screen.getByRole("button", { name: "编辑" }).click();
    const nameInput = await screen.findByLabelText("名称");
    expect((nameInput as HTMLInputElement).value).toBe("江城一中");
    // 地点语境下类型锁定为地点，不可改成其它世界观类型。
    const kindSelect = screen.getByRole("combobox", { name: "设定类型" });
    expect((kindSelect as HTMLSelectElement).disabled).toBe(true);

    screen.getByRole("button", { name: "保存地点" }).click();
    await waitFor(() => {
      expect(api.novelWorldviewSave).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ kind: "location", name: "江城一中" }),
        "w3",
      );
    });

    // 保存后回到只读骨架，表单输入不再保留。
    await waitFor(() => expect(screen.queryByLabelText("名称")).toBeNull());
    expect(await screen.findByText("地点简介")).toBeTruthy();
  });

  it("归档地点：不渲染编辑入口，新建地点按钮置灰", async () => {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([school]));
    render(<WorldviewPanel {...base} archived onNotice={vi.fn()} locationContext />);

    await screen.findByText("江城一中");
    screen.getByText("江城一中").click();
    await screen.findByText("重点中学，故事主要舞台");

    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(
      (screen.getByRole("button", { name: "新建地点" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
  });
});

describe("WorldviewPanel · kind 入口语境（2026-11-27 新增详情分派）", () => {
  /**
   * kind 入口语境的共同行为：不渲染跨类型统计卡与类型下拉、新建按钮按语境命名、
   * 选中条目后先出只读详情（不含名称输入框），点「编辑」才进表单且类型锁定。
   * 四个 kind 用同一套断言，确保 WorldviewPanel 的分派不是死链接。
   */
  async function assertKindContext(
    kindContext: "faction" | "item" | "ability" | "event",
    entry: NovelWorldviewEntry,
    newLabel: string,
  ) {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([entry]));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} kindContext={kindContext} />);

    await screen.findByText(entry.name);
    expect(screen.getByRole("button", { name: newLabel })).toBeTruthy();
    // 语境锁定时不展示跨类型统计卡与类型筛选下拉。
    expect(screen.queryByRole("group", { name: "世界观类型统计" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "按类型筛选" })).toBeNull();

    screen.getByText(entry.name).click();
    // 只读详情：描述可见、编辑入口存在、没有直接进入表单。
    // 编辑按钮的可访问名由各视图自带前缀（如「编辑规则/能力条目」），统一按 /编辑/ 匹配。
    expect(await screen.findByText(entry.description)).toBeTruthy();
    const editButton = await screen.findByRole("button", { name: /编辑/ });
    expect(screen.queryByLabelText("名称")).toBeNull();

    fireEvent.click(editButton);
    expect(await screen.findByLabelText("名称")).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "设定类型" }) as HTMLSelectElement).disabled).toBe(
      true,
    );
  }

  it("势力/组织语境分派并锁定类型", async () => {
    await assertKindContext("faction", kingdom, "新建势力/组织");
  });

  it("物品/道具语境分派并锁定类型", async () => {
    await assertKindContext("item", sword, "新建物品");
  });

  it("规则/能力语境分派并锁定类型", async () => {
    await assertKindContext("ability", { ...kingdom, id: "w4", kind: "ability" as const, name: "灰烬法则", description: "力量来源" }, "新建规则/能力");
  });

  it("历史事件语境分派并锁定类型", async () => {
    await assertKindContext("event", { ...kingdom, id: "w5", kind: "event" as const, name: "灰烬之战", description: "旧帝国覆灭" }, "新建历史事件");
  });
});

describe("WorldviewPanel · 统一页分派与分页（2026-11-28 修复）", () => {
  it("统一页选中 faction 条目出现势力详情视图，不出现编辑表单输入框", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();

    // 势力详情口径文案在位（成员按所属组织精确匹配），且没有直接进表单。
    expect(await screen.findByText("按人物档案「所属组织」精确匹配")).toBeTruthy();
    expect(screen.queryByLabelText("名称")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    expect(await screen.findByLabelText("名称")).toBeTruthy();
  });

  it("统一页选中 custom 条目出现通用只读块并有编辑入口，点编辑后才出表单", async () => {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([custom]));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("训练手册");
    screen.getByText("训练手册").click();

    expect(await screen.findByText("设定简介")).toBeTruthy();
    expect(screen.getAllByText("通用设定条目").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByLabelText("名称")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(await screen.findByLabelText("名称")).toBeTruthy();
  });

  it("kindCounts 驱动类别计数：列表只有少量条目时计数仍显示服务端全量", async () => {
    const counts = {
      total: 42,
      location: 10,
      faction: 12,
      item: 8,
      ability: 5,
      event: 4,
      custom: 3,
    };
    api.novelWorldviewList.mockResolvedValue(
      worldviewResult([kingdom], { kindCounts: counts, filteredTotal: 42, total: 42 }),
    );
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    const stats = screen.getByRole("group", { name: "世界观类型统计" });
    await waitFor(() => {
      expect(
        within(stats).getByRole("button", { name: /世界观条目总数/ }).textContent,
      ).toContain("42");
    });
    const factionButton = within(stats).getByRole("button", { name: /国家\/组织\/势力/ });
    expect(factionButton.textContent).toContain("12");
  });

  it("truncated 时出现「加载更多」，点击后追加下一页且 offset 递增", async () => {
    api.novelWorldviewList
      .mockResolvedValueOnce(
        worldviewResult([kingdom], { truncated: true, filteredTotal: 2, total: 2 }),
      )
      .mockResolvedValue(
        worldviewResult([sword], { truncated: false, filteredTotal: 2, total: 2 }),
      );
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    const moreButton = await screen.findByRole("button", { name: "加载更多" });
    fireEvent.click(moreButton);

    await waitFor(() => expect(screen.getByText("灰烬之剑")).toBeTruthy());
    await waitFor(() => {
      expect(api.novelWorldviewList).toHaveBeenLastCalledWith(
        "p1",
        null,
        null,
        expect.objectContaining({ limit: 200, offset: 200 }),
      );
    });
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
  });

  it("列表读取失败时侧栏计数写「暂未提供」，不显示 0", async () => {
    api.novelWorldviewList.mockRejectedValueOnce(new Error("读取失败"));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByText(/共 0 条/)).toBeNull();
    expect(screen.getByText("设定列表读取失败，请在左侧重试。")).toBeTruthy();
  });
});
