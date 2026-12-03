/**
 * @vitest-environment jsdom
 */
//! 小说世界观模块（B2）前端测试：列表与类型筛选、空状态五态、归档只读、章节引用展示。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
vi.mock("./entityIpc", async (original) => ({ ...await original<typeof import("./entityIpc")>(), novelEntityDeleteImpact: vi.fn() }));
import { novelEntityDeleteImpact } from "./entityIpc";
import { entityDeletePreview } from "./entityDeleteFixtures";

import { WorldviewPanel } from "./WorldviewPanel";
import { activeModuleGuard, dirtyModuleGuard } from "../../../lib/moduleGuard";
import type { NovelCharacter, NovelWorldviewEntry } from "./types";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";

/** 可控 Promise：用于竞态用例里让旧请求在新请求之后才返回。 */
function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeCharacter(id: string, name: string, faction: string): NovelCharacter {
  return {
    id,
    projectId: "p1",
    name,
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction,
    revision: 1,    status: "unknown",
    notes: "",
    tags: [],
    sortOrder: 0,
    createdAt: "2026-11-16T09:00:00+00:00",
    updatedAt: "2026-11-16T09:00:00+00:00",
  };
}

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
  revision: 1,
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
  revision: 1,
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

/** 页面上的「创建类入口」：空态下只保留一个主创建入口。 */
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
  vi.mocked(novelEntityDeleteImpact).mockResolvedValue(entityDeletePreview("p1", "w1", "艾尔王国", "worldview"));
  api.novelWorldviewList.mockResolvedValue(worldviewResult([kingdom, sword]));
  api.novelEntityRefList.mockResolvedValue({ refs: [ref], refsRevision: 1 });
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
  it("外部提交刷新只读详情，进入编辑使用最新值并保护未保存草稿", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByText("艾尔王国"));
    await screen.findByText("北部强权", { selector: ".novel-entity-desc" });
    api.novelWorldviewList.mockResolvedValue(worldviewResult([{ ...kingdom, name: "CLI 王国", description: "新说明", revision: 2 }, sword]));
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "worldview-external", projectId: "p1",
      resourceKind: "novel.worldview", status: "committed" } as AgentOperation] }));
    await screen.findByText("新说明", { selector: ".novel-entity-desc" });
    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    expect((await screen.findByLabelText("名称") as HTMLInputElement).value).toBe("CLI 王国");
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "我的设定草稿" } });
    const requests = api.novelWorldviewList.mock.calls.length;
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "worldview-dirty", projectId: "p1",
      resourceKind: "novel.worldview", status: "committed" } as AgentOperation] }));
    expect(screen.getByDisplayValue("我的设定草稿")).toBeTruthy();
    expect(api.novelWorldviewList.mock.calls.length).toBe(requests);
  });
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

  it("集合为空时只有一处创建入口，右侧给完整创建引导", async () => {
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
      expect(api.novelWorldviewSave).toHaveBeenCalledWith("p1", expect.objectContaining({ name: "新设定" }), null, 0);
    });
    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("新设定"));
    });
  });

  it("顶部类型统计展示真实计数，点击即切换筛选", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    const stats = screen.getByRole("group", { name: "世界观类型统计" });
    expect(document.querySelector(".novel-wvo-stat-sub")).toBeNull();
    const totalButton = within(stats).getByRole("button", { name: "全部类型" });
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
    expect(screen.getByText("选择一项设定查看详情")).toBeTruthy();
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
    expect(screen.getByText(/设定详情暂时无法打开/)).toBeTruthy();
    expect(screen.queryByText("选择一条设定")).toBeNull();
    expect(screen.queryByText("还没有世界观设定")).toBeNull();

    screen.getByRole("button", { name: "重试" }).click();
    expect(await screen.findByText("艾尔王国")).toBeTruthy();
    expect(screen.getByText(/从左侧选择地点、势力、物品、规则能力或历史事件/)).toBeTruthy();
  });

  it("列表返回 null：左侧局部失败与重试，右侧不误判为空集合", async () => {
    api.novelWorldviewList.mockResolvedValue(null);
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    const listAlert = await waitFor(() =>
      screen
        .getAllByRole("alert")
        .find((node) => node.textContent?.includes("世界观列表返回为空")),
    );
    expect(listAlert).toBeTruthy();
    expect(screen.getByText(/设定详情暂时无法打开/)).toBeTruthy();
    expect(screen.queryByText("还没有世界观设定")).toBeNull();

    api.novelWorldviewList.mockResolvedValue(worldviewResult([kingdom]));
    within(listAlert!).getByRole("button", { name: "重试" }).click();
    expect(await screen.findByText("艾尔王国")).toBeTruthy();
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

  it("渲染统一页头标题，不重复项目上下文", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    expect(screen.getByTestId("worldview-header")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "世界观资料" })).toBeTruthy();
  });

  it("保存失败时页内可见错误提示，已填草稿保留不被清空", async () => {
    api.novelWorldviewSave.mockRejectedValueOnce(new Error("网络异常"));
    const onNotice = vi.fn();
    render(<WorldviewPanel {...base} archived={false} onNotice={onNotice} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();
    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    const nameInput = await screen.findByLabelText("名称");
    fireEvent.change(nameInput, { target: { value: "改名草稿" } });

    screen.getByRole("button", { name: "保存设定" }).click();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("网络异常");
    });
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("网络异常"));
    // 失败不清空草稿：已填名称仍在表单中。
    expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("改名草稿");
  });

  it("删除先打开危险确认框：取消不调删除接口，条目保留", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();
    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    await screen.findByLabelText("名称");

    screen.getByRole("button", { name: "删除设定" }).click();
    const dialog = await screen.findByRole("dialog", { name: "删除设定？" });
    expect(within(dialog).getByText(/艾尔王国/)).toBeTruthy();

    within(dialog).getByRole("button", { name: "取消" }).click();
    expect(api.novelWorldviewDelete).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByDisplayValue("艾尔王国")).toBeTruthy();
  });

  it("确认删除后调用删除接口并提示成功", async () => {
    const onNotice = vi.fn();
    render(<WorldviewPanel {...base} archived={false} onNotice={onNotice} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();
    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    await screen.findByLabelText("名称");

    screen.getByRole("button", { name: "删除设定" }).click();
    const dialog = await screen.findByRole("dialog", { name: "删除设定？" });
    within(dialog).getByRole("button", { name: "删除设定" }).click();

    await waitFor(() => {
      expect(api.novelWorldviewDelete).toHaveBeenCalledWith("w1", { expectedRevision: 1, previewHash: "preview-original" });
    });
    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已删除"));
    });
  });

  it("删除失败时错误可见、确认失效，条目未被删除", async () => {
    api.novelWorldviewDelete.mockRejectedValueOnce(new Error("删除失败"));
    const onNotice = vi.fn();
    render(<WorldviewPanel {...base} archived={false} onNotice={onNotice} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();
    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    await screen.findByLabelText("名称");

    screen.getByRole("button", { name: "删除设定" }).click();
    const dialog = await screen.findByRole("dialog", { name: "删除设定？" });
    within(dialog).getByRole("button", { name: "删除设定" }).click();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("删除失败");
    });
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("删除失败"));
    // 失败后保留条目，旧确认失效，必须重新预览再删除。
    expect(screen.queryByRole("dialog", { name: "删除设定？" })).toBeNull();
    expect(screen.getByDisplayValue("艾尔王国")).toBeTruthy();
  });

  it("归档项目：编辑入口置灰，不进入可删除表单", async () => {
    render(<WorldviewPanel {...base} archived onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    screen.getByText("艾尔王国").click();
    await screen.findByText("北部强权");
    expect((await screen.findByRole("button", { name: /编辑/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "删除设定" })).toBeNull();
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

    // 基础信息只回显真实字段；数据模型没有的字段不以占位伪装成已实现能力。
    expect(screen.getByText("正式名称")).toBeTruthy();
    expect(screen.getByText("类型")).toBeTruthy();
    expect(screen.getByText("标签")).toBeTruthy();
    expect(screen.queryByText(/别名|所属地区|空间关系/)).toBeNull();

    // 右栏：同类地点来自真实已加载条目窗口；关联章节为真实引用。
    expect(screen.getByText("同类地点")).toBeTruthy();
    expect(await screen.findByText(/已加载 1.*条/)).toBeTruthy();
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
      expect(api.novelWorldviewSave).toHaveBeenCalledWith("p1", expect.objectContaining({ kind: "location", name: "江城一中" }), "w3", 1);
    });

    // 保存后回到只读骨架，表单输入不再保留。
    await waitFor(() => expect(screen.queryByLabelText("名称")).toBeNull());
    expect(await screen.findByText("地点简介")).toBeTruthy();
  });

  it("归档地点：编辑入口置灰，新建地点按钮置灰", async () => {
    api.novelWorldviewList.mockResolvedValue(worldviewResult([school]));
    render(<WorldviewPanel {...base} archived onNotice={vi.fn()} locationContext />);

    await screen.findByText("江城一中");
    screen.getByText("江城一中").click();
    await screen.findByText("重点中学，故事主要舞台");

    // 归档态写入口统一置灰并解释原因；编辑按钮保留可访问名，便于读屏识别只读状态。
    expect((screen.getByRole("button", { name: "编辑" }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "新建地点" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getAllByText(/项目已归档/).length).toBeGreaterThan(0);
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

describe("WorldviewPanel · 未保存离开保护", () => {
  it("编辑表单脏时注册模块守卫；放弃后回到只读详情，卸载后注销", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} kindContext="faction" />);
    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();
    await screen.findAllByText("北部强权");

    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
    const nameInput = await screen.findByLabelText("名称");
    expect(dirtyModuleGuard()).toBeNull();

    fireEvent.change(nameInput, { target: { value: "艾尔王国改" } });
    const guard = dirtyModuleGuard();
    expect(guard).not.toBeNull();
    expect(guard?.label()).toBe("势力/组织条目编辑");

    act(() => guard?.discard());
    // 放弃修改：恢复已加载条目并退出编辑态，回到只读详情。
    expect(screen.queryByLabelText("名称")).toBeNull();
    expect((await screen.findAllByText("北部强权")).length).toBeGreaterThan(0);
    expect(dirtyModuleGuard()).toBeNull();

    cleanup();
    expect(activeModuleGuard()).toBeNull();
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
      expect(within(stats).getByRole("button", { name: "全部类型" }).textContent).toContain("42");
    });
    const factionButton = within(stats).getByRole("button", { name: /国家\/组织\/势力/ });
    expect(factionButton.textContent).toContain("12");
  });

  it("truncated 时出现「加载更多」，点击后追加下一页，offset 按已加载窗口推进", async () => {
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
      // 首屏只加载 1 条：下一页 offset = 0 + 1，不假设固定 +200。
      expect(api.novelWorldviewList).toHaveBeenLastCalledWith(
        "p1",
        null,
        null,
        expect.objectContaining({ limit: 200, offset: 1, includeKindCounts: false }),
      );
    });
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
  });

  it("列表读取失败时侧栏计数写「暂未提供」，不显示 0", async () => {
    api.novelWorldviewList.mockRejectedValueOnce(new Error("读取失败"));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByText(/共 0 条/)).toBeNull();
    expect(screen.getByText(/设定详情暂时无法打开/)).toBeTruthy();
  });
});

const abilityEntry: NovelWorldviewEntry = {
  ...kingdom,
  id: "w6",
  kind: "ability",
  name: "战术决策体系",
  description: "球场阅读与决策框架",
  tags: ["战术"],
};

function charResult(characters: NovelCharacter[], total: number, truncated = false) {
  return { characters, total, limit: 200, offset: 0, truncated };
}

/** 让所有 worldview 列表/统计请求走可控 Promise，按调用顺序入队。 */
function installDeferredList() {
  const pending: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  api.novelWorldviewList.mockImplementation(() => {
    const d = deferred<unknown>();
    pending.push(d);
    return d.promise;
  });
  return pending;
}

describe("WorldviewPanel · 势力成员按势力精确分页（P1-3）", () => {
  it("势力匹配 8 人：显示 8 人，人物请求按 faction=trim 精确过滤", async () => {
    const members = Array.from({ length: 8 }, (_, i) =>
      makeCharacter(`c${i}`, `队员${i}`, "艾尔王国"),
    );
    api.novelCharacterList.mockResolvedValue(charResult(members, 8, false));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();

    await waitFor(() => expect(screen.getByText(/核心成员：8 人/)).toBeTruthy());
    expect(api.novelCharacterList).toHaveBeenCalledWith("p1", null, {
      faction: "艾尔王国",
      limit: 200,
      offset: 0,
    });
  });

  it("势力 0 人（成功 + total 0）：显示 0 人，不写暂未提供", async () => {
    api.novelCharacterList.mockResolvedValue(charResult([], 0, false));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();

    await waitFor(() => expect(screen.getByText(/核心成员：0 人/)).toBeTruthy());
    expect(
      screen.queryByText("人物档案未加载/读取失败，成员暂未提供"),
    ).toBeNull();
  });

  it("205 人只加载 200：显示「已加载 200 / 共 205（还有未加载成员）」", async () => {
    const loaded = Array.from({ length: 200 }, (_, i) =>
      makeCharacter(`c${i}`, `队员${i}`, "艾尔王国"),
    );
    api.novelCharacterList.mockResolvedValue(charResult(loaded, 205, true));
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();

    await waitFor(() => {
      expect(
        screen.getAllByText(/已加载 200 \/ 共 205 人（还有未加载成员）/).length,
      ).toBeGreaterThan(0);
    });
  });

  it("非 faction 详情不发人物请求；人物关系请求本轮不再发出", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("灰烬之剑");
    screen.getByText("灰烬之剑").click();
    await screen.findByText("传世利器");

    await waitFor(() => expect(api.novelCharacterList).not.toHaveBeenCalled());
    expect(api.novelCharacterRelationList).not.toHaveBeenCalled();
  });

  it("切项目：旧项目势力成员响应晚到不回写", async () => {
    const oldMembers = [makeCharacter("c-old", "旧队成员", "艾尔王国")];
    const dOld = deferred<unknown>();
    api.novelCharacterList
      .mockReturnValueOnce(dOld.promise)
      .mockResolvedValue(charResult([], 0, false));
    const { rerender } = render(
      <WorldviewPanel {...base} projectId="p1" archived={false} onNotice={vi.fn()} />,
    );

    await screen.findByText("艾尔王国");
    screen.getByText("艾尔王国").click();
    // 先等 p1 的势力成员请求真正发出，再切项目，模拟在途响应晚到。
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));

    api.novelWorldviewList.mockResolvedValue(worldviewResult([{ ...kingdom, projectId: "p2", name: "新项目王国" }]));
    rerender(<WorldviewPanel {...base} projectId="p2" archived={false} onNotice={vi.fn()} />);
    (await screen.findByText("新项目王国")).click();
    dOld.resolve(charResult(oldMembers, 1, false));

    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("旧队成员")).toBeNull();
    await waitFor(() => expect(screen.getByText(/核心成员：0 人/)).toBeTruthy());
  });
});

describe("WorldviewPanel · 列表分页竞态（P1-4，deferred Promise）", () => {
  it("第二页在途时改搜索：旧分页响应丢弃，不追加进新筛选列表", async () => {
    const pending = installDeferredList();
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    pending[0].resolve(worldviewResult([kingdom], { truncated: true, filteredTotal: 2, total: 2 }));
    pending[1].resolve(worldviewResult([]));
    await screen.findByText("艾尔王国");

    fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(pending.length).toBe(3));

    fireEvent.change(screen.getByLabelText("搜索设定"), { target: { value: "新关键词" } });
    await waitFor(() => expect(pending.length).toBe(4));

    // 旧第二页晚到：不得追加进新筛选结果。
    pending[2].resolve(worldviewResult([sword], { truncated: false, filteredTotal: 2, total: 2 }));
    pending[3].resolve(worldviewResult([kingdom], { truncated: false, filteredTotal: 1, total: 1 }));

    await waitFor(() => expect(screen.queryByText("灰烬之剑")).toBeNull());
    expect(screen.getByText("艾尔王国")).toBeTruthy();
  });

  it("第二页在途时切类型：旧分页响应丢弃", async () => {
    const pending = installDeferredList();
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    pending[0].resolve(worldviewResult([kingdom, sword], { truncated: true, filteredTotal: 2, total: 2 }));
    pending[1].resolve(worldviewResult([]));
    await screen.findByText("艾尔王国");

    fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(pending.length).toBe(3));

    const stats = screen.getByRole("group", { name: "世界观类型统计" });
    fireEvent.click(within(stats).getByRole("button", { name: /国家\/组织\/势力/ }));
    await waitFor(() => expect(pending.length).toBe(4));

    pending[2].resolve(worldviewResult([sword], { truncated: false, filteredTotal: 2, total: 2 }));
    pending[3].resolve(worldviewResult([kingdom], { truncated: false, filteredTotal: 1, total: 1 }));

    await waitFor(() => expect(screen.queryByText("灰烬之剑")).toBeNull());
  });

  it("第二页在途时切项目：旧分页响应丢弃", async () => {
    const pending = installDeferredList();
    const { rerender } = render(
      <WorldviewPanel {...base} projectId="p1" archived={false} onNotice={vi.fn()} />,
    );

    pending[0].resolve(worldviewResult([kingdom], { truncated: true, filteredTotal: 2, total: 2 }));
    pending[1].resolve(worldviewResult([]));
    await screen.findByText("艾尔王国");

    fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(pending.length).toBe(3));

    rerender(
      <WorldviewPanel {...base} projectId="p2" archived={false} onNotice={vi.fn()} />,
    );
    await waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(4));

    pending[2].resolve(worldviewResult([sword], { truncated: false, filteredTotal: 2, total: 2 }));
    pending[3].resolve(worldviewResult([kingdom], { truncated: false, filteredTotal: 1, total: 1 }));
    pending[4]?.resolve(worldviewResult([]));

    await waitFor(() => expect(screen.queryByText("灰烬之剑")).toBeNull());
  });

  it("首屏刷新期间点「加载更多」被 guard 拦住，不发分页请求", async () => {
    const pending = installDeferredList();
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    pending[0].resolve(worldviewResult([kingdom], { truncated: true, filteredTotal: 2, total: 2 }));
    pending[1].resolve(worldviewResult([]));
    await screen.findByText("艾尔王国");

    fireEvent.change(screen.getByLabelText("搜索设定"), { target: { value: "新关键词" } });
    await waitFor(() => expect(pending.length).toBe(3));

    const moreButton = screen.getByRole("button", { name: "加载更多" });
    expect((moreButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(moreButton);
    expect(pending.length).toBe(3);
  });

  it("旧分页晚于新首屏返回：不追加", async () => {
    const pending = installDeferredList();
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    pending[0].resolve(worldviewResult([kingdom], { truncated: true, filteredTotal: 2, total: 2 }));
    pending[1].resolve(worldviewResult([]));
    await screen.findByText("艾尔王国");

    fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(pending.length).toBe(3));

    fireEvent.change(screen.getByLabelText("搜索设定"), { target: { value: "新关键词" } });
    await waitFor(() => expect(pending.length).toBe(4));

    // 新首屏先返回，旧分页后返回。
    pending[3].resolve(worldviewResult([kingdom], { truncated: false, filteredTotal: 1, total: 1 }));
    pending[2].resolve(worldviewResult([sword], { truncated: false, filteredTotal: 2, total: 2 }));

    await waitFor(() => expect(screen.queryByText("灰烬之剑")).toBeNull());
  });

  it("分页失败后重试成功，offset 按窗口推进；重试按钮不被旧 finally 锁死", async () => {
    const pending = installDeferredList();
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    pending[0].resolve(worldviewResult([kingdom], { truncated: true, filteredTotal: 2, total: 2 }));
    pending[1].resolve(worldviewResult([]));
    await screen.findByText("艾尔王国");

    fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
    pending[2].reject(new Error("分页失败"));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("分页失败");
    });
    expect(screen.getByText("艾尔王国")).toBeTruthy();

    const retry = await screen.findByRole("button", { name: "加载更多失败，重试" });
    // 旧 finally 未把 loadingMore 锁死：重试按钮可点。
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(retry);

    await waitFor(() => expect(pending.length).toBe(4));
    pending[3].resolve(worldviewResult([sword], { truncated: false, filteredTotal: 2, total: 2 }));

    await waitFor(() => expect(screen.getByText("灰烬之剑")).toBeTruthy());
    expect(api.novelWorldviewList).toHaveBeenLastCalledWith(
      "p1",
      null,
      null,
      expect.objectContaining({ limit: 200, offset: 1, includeKindCounts: false }),
    );
  });
});

describe("WorldviewPanel · 类别统计专用请求（P1-4）", () => {
  it("统计请求 limit=0 + includeKindCounts=true；列表请求 includeKindCounts=false", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    await waitFor(() => {
      const countCalls = api.novelWorldviewList.mock.calls.filter((c) => c[3]?.limit === 0);
      expect(countCalls).toHaveLength(1);
      expect(countCalls[0]).toEqual([
        "p1",
        null,
        null,
        { limit: 0, offset: 0, includeKindCounts: true },
      ]);
      const listCalls = api.novelWorldviewList.mock.calls.filter((c) => c[3]?.limit === 200);
      expect(listCalls[0][3]).toMatchObject({ limit: 200, offset: 0, includeKindCounts: false });
    });
  });

  it("统计失败：顶部写暂未提供 + 重试，不显示 0", async () => {
    api.novelWorldviewList.mockImplementation((_p, _k, _q, options) => {
      if (options?.includeKindCounts) return Promise.reject(new Error("统计失败"));
      return Promise.resolve(worldviewResult([kingdom]));
    });
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("艾尔王国");
    // 统计是局部数据：失败用 status 级提示（05 §6.1），不占用 alert
    await waitFor(() =>
      expect(screen.getByText(/类型统计读取失败/).textContent).toContain("统计失败"),
    );
    expect(screen.queryByText(/共 0 条/)).toBeNull();

    const stats = screen.getByRole("group", { name: "世界观类型统计" });
    expect(stats.textContent).not.toMatch(/\b0\b/);
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("后台刷新中：旧列表保留并显示轻提示，不闪空态（05 §6.1 #3）", async () => {
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("艾尔王国");

    // 搜索刷新挂起：旧列表保持可见，侧栏出现 status 级轻提示
    api.novelWorldviewList.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.change(screen.getByLabelText("搜索设定"), { target: { value: "王国" } });
    await waitFor(() => {
      expect(screen.getByText("正在更新设定列表…")).toBeTruthy();
    });
    expect(screen.getAllByText("艾尔王国").length).toBeGreaterThan(0);
    // 刷新中不是失败：不出现 alert
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });
});

describe("WorldviewPanel · 详情同类条目范围（P2-4）", () => {
  it("filteredTotal 205、已加载 200：显示「已加载 200 / 共 205（还有未加载同类条目）」", async () => {
    const siblings = Array.from({ length: 200 }, (_, i) => ({
      ...abilityEntry,
      id: `s${i}`,
      name: `同类招式${i}`,
    }));
    api.novelWorldviewList.mockImplementation((_p, kind, _q, options) => {
      if (options?.limit === 0) {
        return Promise.resolve(worldviewResult([], { filteredTotal: 0, total: 0 }));
      }
      if (kind === "ability") {
        return Promise.resolve(
          worldviewResult(siblings, { filteredTotal: 205, total: 205, truncated: true }),
        );
      }
      return Promise.resolve(worldviewResult([abilityEntry]));
    });
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("战术决策体系");
    screen.getByText("战术决策体系").click();

    await waitFor(() => {
      expect(
        screen.getByText(/已加载 200 \/ 共 205（还有未加载同类条目）/),
      ).toBeTruthy();
    });
  });

  it("entriesTotal 缺失：同类区块不显示 0，按未提供降级", async () => {
    api.novelWorldviewList.mockImplementation((_p, kind, _q, options) => {
      if (options?.limit === 0) return Promise.resolve(worldviewResult([]));
      if (kind === "ability") {
        return Promise.resolve({
          entries: [abilityEntry],
          total: 1,
          filteredTotal: undefined,
          limit: 200,
          offset: 0,
          truncated: false,
          kindCounts,
        });
      }
      return Promise.resolve(worldviewResult([abilityEntry]));
    });
    render(<WorldviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("战术决策体系");
    screen.getByText("战术决策体系").click();

    await waitFor(() => {
      expect(screen.getByText("仅同类罗列，未建立体系结构")).toBeTruthy();
    });
    expect(screen.queryByText(/共 0|0 条/)).toBeNull();
  });
});
