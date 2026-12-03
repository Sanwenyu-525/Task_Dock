import { charA, charB, relation } from "./characterRelationFixtures";
/**
 * @vitest-environment jsdom
 */
//! 小说人物模块（B2）前端测试：列表渲染、空状态五态、归档只读、保存失败可见。
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM。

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

import { CharactersPanel } from "./CharactersPanel";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { activeModuleGuard, dirtyModuleGuard } from "../../../lib/moduleGuard";
import type { NovelCharacter, NovelCharacterRelation } from "./types";

/** 可控 Promise：精确控制 resolve/reject 时机，不依赖随机延时。 */
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type CharacterListResult = {
  characters: NovelCharacter[];
  total?: number;
  limit?: number;
  offset?: number;
  truncated?: boolean;
};
type RelationListResult = { relations: NovelCharacterRelation[] };

/** 构造指定条数的人物；id/名称带前缀，便于分页追加后定位行。 */
function makeChars(count: number, prefix: string): NovelCharacter[] {
  return Array.from({ length: count }, (_, index) => ({
    ...charA,
    id: `${prefix}${index}`,
    name: `${prefix}${index}`,
  }));
}

/** 首屏/搜索请求的固定分页入参：offset 归零，单页 200。 */
const FIRST_PAGE_OPTIONS = { limit: 200, offset: 0 };

const base = {
  projectId: "p1",
  projectName: "小说 A",
  kind: "novel" as const,
  rootPath: null,
  rootExists: false,
  devProjectId: null,
  switchModule: vi.fn(),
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
  entityType: "character" as const,
  entityId: "ca",
  entityName: "林雷",
  entityKind: "",
  chapterId: "ch1",
  chapterTitle: "第一章",
  volumeTitle: "第一卷",
  appearanceType: "on_stage" as const,
  sortOrder: 0,
  note: "",
  createdAt: "2026-11-16T09:00:00+00:00",
};

/** 页面上的「创建类入口」：空态下只保留一个主创建入口。 */
function createEntries() {
  return screen.queryAllByRole("button", {
    name: /新建人物|创建第一个人物|新建人物档案/,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(novelEntityDeleteImpact).mockResolvedValue(entityDeletePreview("p1", "ca", "林雷", "character"));
  api.novelCharacterList.mockResolvedValue({ characters: [charA, charB] });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
  api.novelEntityRefList.mockResolvedValue({ refs: [ref], refsRevision: 1 });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelCharacterSave.mockResolvedValue({ character: charA });
  api.novelCharacterDelete.mockResolvedValue({ ok: true });
  api.novelCharacterRelationSave.mockResolvedValue({ relation });
  api.novelCharacterRelationDelete.mockResolvedValue({ ok: true });
});

afterEach(() => cleanup());

describe("CharactersPanel", () => {
  it("外部关系更新保留新增描述，解除携带列表的新版本", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByText("林雷"));
    await screen.findByText("好友 · 挚友");
    fireEvent.change(screen.getByRole("textbox", { name: "关系描述" }), { target: { value: "未提交关系描述" } });
    api.novelCharacterRelationList.mockResolvedValue({ relations: [{ ...relation, revision: 2, description: "外部关系" }] });
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "external-relation", projectId: "p1",
      resourceKind: "novel.character_relation", status: "committed" } as AgentOperation] }));
    await screen.findByText("好友 · 外部关系");
    expect(screen.getByDisplayValue("未提交关系描述")).toBeTruthy();
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
    fireEvent.click(screen.getByRole("button", { name: "解除关系" }));
    await waitFor(() => expect(api.novelCharacterRelationDelete).toHaveBeenCalledWith("r1", 2));
    await screen.findByText("还没有关系记录");
    expect(screen.getByText("可把当前人物与其他人物关联，关系会双向可查。")).toBeTruthy();
    expect(screen.getByDisplayValue("未提交关系描述")).toBeTruthy();
  });

  it("外部提交刷新列表和干净详情，不覆盖未保存人物草稿", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByText("林雷"));
    await screen.findByDisplayValue("林雷");
    api.novelCharacterList.mockResolvedValue({ characters: [{ ...charA, name: "CLI 新名字", revision: 2 }, charB] });
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "external-clean", projectId: "p1",
      resourceKind: "novel.character", status: "committed" } as AgentOperation] }));
    await screen.findByDisplayValue("CLI 新名字");
    fireEvent.change(screen.getByDisplayValue("CLI 新名字"), { target: { value: "我的未保存草稿" } });
    const requests = api.novelCharacterList.mock.calls.length;
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "external-dirty", projectId: "p1",
      resourceKind: "novel.character", status: "committed" } as AgentOperation] }));
    expect(screen.getByDisplayValue("我的未保存草稿")).toBeTruthy();
    expect(api.novelCharacterList.mock.calls.length).toBe(requests);
  });
  it("渲染人物列表、选中人物后展示档案、关系与章节引用", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("林雷");
    expect(screen.getByTestId("characters-header")).toBeTruthy();
    expect(screen.getByText("艾米")).toBeTruthy();

    screen.getByText("林雷").click();

    await waitFor(() => {
      expect(screen.getByDisplayValue("林雷")).toBeTruthy();
    });
    expect(await screen.findByText(/挚友/)).toBeTruthy();
    // 出场章节显示「卷名 / 章名」，不再只显示章标题。
    // 同一章节标签同时出现在「首次出场」只读行与出场记录列表中，用 AllBy 断言至少一次。
    expect((await screen.findAllByText("第一卷 / 第一章")).length).toBeGreaterThan(0);
    // 出现类型既有行内标签，也有新增区的下拉回显，这里只要求至少出现一次。
    expect(screen.getAllByText("实际出场").length).toBeGreaterThan(0);
  });

  it("首次加载挂起时展示加载态，不出现空列表或 0 人", async () => {
    const pending = new Promise<CharacterListResult>(() => {});
    api.novelCharacterList.mockImplementationOnce(() => pending);
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText("正在加载人物…");
    expect(screen.getByText("读取中…")).toBeTruthy();
    expect(screen.queryByText("还没有人物")).toBeNull();
    expect(screen.queryByText(/0 人/)).toBeNull();
  });

  it("集合为空时只有一处创建入口，右侧给完整创建引导", async () => {
    api.novelCharacterList.mockResolvedValue({ characters: [] });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    expect(await screen.findByText("还没有人物")).toBeTruthy();
    expect(createEntries()).toHaveLength(1);
    expect(screen.getByRole("button", { name: "新建人物" })).toBeTruthy();
    // 空集合不是「筛选无结果」，不应出现清空搜索。
    expect(screen.queryByRole("button", { name: "清空搜索" })).toBeNull();
  });

  it("空列表点击新建人物即可填写并保存首条人物", async () => {
    const newChar = { ...charA, id: "cnew", name: "新人物" };
    api.novelCharacterList
      .mockResolvedValueOnce({ characters: [] })
      .mockResolvedValue({ characters: [newChar] });
    api.novelCharacterSave.mockResolvedValue({ character: newChar });
    const onNotice = vi.fn();
    render(<CharactersPanel {...base} archived={false} onNotice={onNotice} />);

    await waitFor(() => {
      expect(screen.getByText("还没有人物")).toBeTruthy();
    });
    screen.getByRole("button", { name: "新建人物" }).click();

    const nameInput = await screen.findByLabelText("姓名");
    fireEvent.change(nameInput, { target: { value: "新人物" } });
    screen.getByRole("button", { name: "保存人物" }).click();

    await waitFor(() => {
      expect(api.novelCharacterSave).toHaveBeenCalledWith("p1", expect.objectContaining({ name: "新人物" }), null, 0);
    });
    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("新人物"));
    });
    // 保存后应选中刚创建的人物并打开其表单。
    await waitFor(() => {
      expect(screen.getByDisplayValue("新人物")).toBeTruthy();
    });
  });

  it("有数据但未选择时右侧展示详情区占位且不带创建按钮", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("林雷");
    // 右侧只说明详情区用途（人物档案），不复制左侧集合状态，也不提供创建入口。
    expect(screen.getByText("选择一个人物")).toBeTruthy();
    expect(createEntries()).toHaveLength(1);
  });

  it("搜索无结果时展示清空搜索，点击后清空并重新加载全量", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    api.novelCharacterList.mockResolvedValue({ characters: [] });
    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "无此人物" } });

    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledWith("p1", "无此人物", FIRST_PAGE_OPTIONS);
    });
    expect(await screen.findByText("没有匹配的人物")).toBeTruthy();
    // 筛选无结果不能退化成首次创建引导。
    expect(screen.queryByText("还没有人物")).toBeNull();

    api.novelCharacterList.mockClear();
    screen.getByRole("button", { name: "清空搜索" }).click();

    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledWith("p1", null, FIRST_PAGE_OPTIONS);
    });
    expect((screen.getByLabelText("搜索人物") as HTMLInputElement).value).toBe("");
  });

  it("加载失败时左侧可重试，右侧不误判为未选择", async () => {
    api.novelCharacterList
      .mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValue({ characters: [charA] });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("读取失败");
    });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByText(/档案暂时无法打开/)).toBeTruthy();
    expect(screen.queryByText(/还没有人物|选择一个人物/)).toBeNull();

    screen.getByRole("button", { name: "重试" }).click();
    expect(await screen.findByText("林雷")).toBeTruthy();
    expect(screen.getByText("从左侧选择人物，查看资料、关系与出场章节。")).toBeTruthy();
  });

  it("列表返回 null：左侧局部失败与重试，右侧不误判为空集合", async () => {
    api.novelCharacterList
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ characters: [charA] });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("人物列表返回为空");
    });
    expect(screen.getByText(/档案暂时无法打开/)).toBeTruthy();
    expect(screen.queryByText(/还没有人物/)).toBeNull();

    screen.getByRole("button", { name: "重试" }).click();
    expect(await screen.findByText("林雷")).toBeTruthy();
  });

  it("归档项目：新建/保存/删除入口全部置灰并展示只读原因", async () => {
    render(<CharactersPanel {...base} archived onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    expect(
      (screen.getByRole("button", { name: "新建人物" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText(/项目已归档/)).toBeTruthy();

    fireEvent.click(screen.getByText("林雷"));
    await screen.findByDisplayValue("林雷");
    expect(
      (screen.getByRole("button", { name: "保存人物" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "删除人物" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("归档且集合为空时不存在可点击的创建入口", async () => {
    api.novelCharacterList.mockResolvedValue({ characters: [] });
    render(<CharactersPanel {...base} archived onNotice={vi.fn()} />);

    expect(await screen.findByText("还没有人物")).toBeTruthy();
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
    const entries = createEntries();
    expect(entries).toHaveLength(1);
    expect(entries.filter((entry) => !(entry as HTMLButtonElement).disabled)).toHaveLength(0);
  });

  it("保存失败时可见错误提示，不静默吞错", async () => {
    api.novelCharacterSave.mockRejectedValue(new Error("网络异常"));
    const onNotice = vi.fn();
    render(<CharactersPanel {...base} archived={false} onNotice={onNotice} />);
    await screen.findByText("林雷");
    screen.getByText("林雷").click();
    await screen.findByDisplayValue("林雷");

    screen.getByRole("button", { name: "保存人物" }).click();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("网络异常");
    });
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("网络异常"));
  });

  // ── 3.1 并发隔离 ──────────────────────────────────────────────────────

  it("搜索请求未返回时点击人物，搜索仍能完成", async () => {
    const onNotice = vi.fn();
    render(<CharactersPanel {...base} archived={false} onNotice={onNotice} />);
    await screen.findByText("林雷");
    expect(screen.getByText("艾米")).toBeTruthy();

    // 搜索请求挂起；此时点击人物发出的关系请求使用独立代次，不应作废它。
    const searchList = deferred<CharacterListResult>();
    api.novelCharacterList.mockImplementationOnce(() => searchList.promise);
    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "林" } });
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledTimes(2);
    });

    screen.getByText("林雷").click();
    expect(await screen.findByText(/挚友/)).toBeTruthy();

    // 搜索结果后到仍被采用，关系也不被搜索请求取消。
    searchList.resolve({ characters: [charA] });
    await waitFor(() => {
      expect(screen.queryByText("艾米")).toBeNull();
    });
    expect(screen.getByText(/挚友/)).toBeTruthy();
    expect(screen.getByDisplayValue("林雷")).toBeTruthy();
  });

  it("两个列表请求逆序返回，只采用最新", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    const d1 = deferred<CharacterListResult>();
    const d2 = deferred<CharacterListResult>();
    api.novelCharacterList
      .mockImplementationOnce(() => d1.promise)
      .mockImplementationOnce(() => d2.promise);

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "A" } });
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledTimes(2);
    });
    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "B" } });
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledTimes(3);
    });

    // 后发的先返回、先发的后返回。
    d2.resolve({ characters: [charB] });
    await waitFor(() => {
      expect(screen.queryByText("林雷")).toBeNull();
    });
    d1.resolve({ characters: [charA] });
    await waitFor(() => {
      expect(screen.queryByText("林雷")).toBeNull();
      expect(screen.getByText("艾米")).toBeTruthy();
    });
  });

  it("两个关系请求逆序返回，只采用当前人物关系", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    const dA = deferred<RelationListResult>();
    const dB = deferred<RelationListResult>();
    api.novelCharacterRelationList
      .mockImplementationOnce(() => dA.promise)
      .mockImplementationOnce(() => dB.promise);

    screen.getByText("林雷").click();
    await waitFor(() => {
      expect(api.novelCharacterRelationList).toHaveBeenCalledWith("p1", "ca");
    });
    screen.getByText("艾米").click();
    await waitFor(() => {
      expect(api.novelCharacterRelationList).toHaveBeenCalledWith("p1", "cb");
    });

    // 后发的先返回，先发的后返回。
    dB.resolve({ relations: [{ ...relation, description: "最新关系" }] });
    expect(await screen.findByText(/最新关系/)).toBeTruthy();
    dA.resolve({ relations: [{ ...relation, description: "旧关系" }] });

    await waitFor(() => {
      expect(screen.queryByText(/旧关系/)).toBeNull();
    });
    expect(screen.getByText(/最新关系/)).toBeTruthy();
  });

  it("关系请求失败不影响人物列表", async () => {
    const onNotice = vi.fn();
    api.novelCharacterRelationList.mockRejectedValueOnce(new Error("关系异常"));
    render(<CharactersPanel {...base} archived={false} onNotice={onNotice} />);
    await screen.findByText("林雷");

    screen.getByText("林雷").click();

    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("关系读取失败"));
    });
    // 列表未被关系失败取消（编辑器标题也含「林雷」，用列表行按钮定位）。
    expect(screen.getByRole("button", { name: /林雷/ })).toBeTruthy();
    expect(screen.getByText("艾米")).toBeTruthy();
    expect(screen.queryByText("人物列表读取失败，请在左侧重试。")).toBeNull();
  });

  it("人物列表请求失败不影响关系请求", async () => {
    const onNotice = vi.fn();
    render(<CharactersPanel {...base} archived={false} onNotice={onNotice} />);
    await screen.findByText("林雷");

    const rel = deferred<RelationListResult>();
    api.novelCharacterRelationList.mockImplementationOnce(() => rel.promise);
    screen.getByText("林雷").click();
    await waitFor(() => {
      expect(api.novelCharacterRelationList).toHaveBeenCalledWith("p1", "ca");
    });

    // 搜索让列表失败；关系请求已在途，不应被列表失败取消。
    // 已有数据时的列表失败 = status 级轻提示（05 §6.1），旧列表保留、不是 alert。
    api.novelCharacterList.mockRejectedValueOnce(new Error("列表异常"));
    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "林" } });
    await waitFor(() => {
      expect(screen.getByText("人物列表更新失败，正在显示上次读取的列表")).toBeTruthy();
    });
    expect(screen.getByText("列表异常")).toBeTruthy();

    rel.resolve({ relations: [relation] });
    expect(await screen.findByText(/挚友/)).toBeTruthy();
    expect(screen.getByText("人物列表更新失败，正在显示上次读取的列表")).toBeTruthy();
    // 局部故障不占用 alert（alert 留给无旧数据的首载失败与操作失败）
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("切换项目后旧请求返回不能污染新项目", async () => {
    const onNotice = vi.fn();
    const p1 = deferred<CharacterListResult>();
    api.novelCharacterList.mockImplementationOnce(() => p1.promise);
    const { rerender } = render(
      <CharactersPanel {...base} projectId="p1" archived={false} onNotice={onNotice} />,
    );
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledWith("p1", null, FIRST_PAGE_OPTIONS);
    });

    api.novelCharacterList.mockResolvedValueOnce({ characters: [charB] });
    rerender(<CharactersPanel {...base} projectId="p2" archived={false} onNotice={onNotice} />);
    expect(await screen.findByText("艾米")).toBeTruthy();

    // 旧项目响应最后返回，必须因项目切换作废而被丢弃。
    p1.resolve({ characters: [charA] });
    await waitFor(() => {
      expect(screen.queryByText("林雷")).toBeNull();
    });
    expect(screen.getByText("艾米")).toBeTruthy();
  });

  // ── 3.2 搜索条件保持 ──────────────────────────────────────────────────

  it("搜索失败后重试保留关键词", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    api.novelCharacterList
      .mockRejectedValueOnce(new Error("搜索失败"))
      .mockResolvedValue({ characters: [charA] });
    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "林" } });
    // 已有数据时搜索失败 = status 级轻提示 + 重试（05 §6.1 #5/#6）
    await waitFor(() => {
      expect(screen.getByText("人物列表更新失败，正在显示上次读取的列表")).toBeTruthy();
    });
    expect(screen.getByText("搜索失败")).toBeTruthy();

    screen.getByRole("button", { name: "重试" }).click();
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "林", FIRST_PAGE_OPTIONS);
    });
    expect(await screen.findByText("林雷")).toBeTruthy();
  });

  it("后台刷新中：旧列表保留并显示轻提示，不闪空态（05 §6.1 #3）", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    // 搜索刷新挂起：旧列表保持可见，工具栏下方出现 status 级轻提示
    api.novelCharacterList.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "林" } });
    await waitFor(() => {
      expect(screen.getByText("正在更新人物列表…")).toBeTruthy();
    });
    expect(screen.getAllByText("林雷").length).toBeGreaterThan(0);
    // 刷新中不是失败：不出现 alert
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("搜索状态下编辑人物，刷新后仍保留筛选", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "林" } });
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledWith("p1", "林", FIRST_PAGE_OPTIONS);
    });

    screen.getByText("林雷").click();
    await screen.findByDisplayValue("林雷");

    const updated = { ...charA, name: "林雷改" };
    api.novelCharacterSave.mockResolvedValue({ character: updated });
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "林雷改" } });
    screen.getByRole("button", { name: "保存人物" }).click();

    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "林", FIRST_PAGE_OPTIONS);
    });
    expect(screen.getByDisplayValue("林雷改")).toBeTruthy();
  });

  it("搜索状态下删除人物，刷新后仍保留筛选", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "林" } });
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledWith("p1", "林", FIRST_PAGE_OPTIONS);
    });

    screen.getByText("林雷").click();
    await screen.findByDisplayValue("林雷");

    // 危险删除先走 ConfirmDialog：列出人物名称与影响范围，确认后才调删除接口。
    screen.getByRole("button", { name: "删除人物" }).click();
    const dialog = await screen.findByRole("dialog", { name: "删除人物？" });
    expect(within(dialog).getByText(/林雷/)).toBeTruthy();
    within(dialog).getByRole("button", { name: "删除人物" }).click();

    await waitFor(() => {
      expect(api.novelCharacterDelete).toHaveBeenCalledWith("ca", { expectedRevision: 1, previewHash: "preview-original" });
    });
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "林", FIRST_PAGE_OPTIONS);
    });
  });

  it("删除确认框取消后不调用删除接口，人物保留", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");
    screen.getByText("林雷").click();
    await screen.findByDisplayValue("林雷");

    screen.getByRole("button", { name: "删除人物" }).click();
    const dialog = await screen.findByRole("dialog", { name: "删除人物？" });
    within(dialog).getByRole("button", { name: "取消" }).click();

    expect(api.novelCharacterDelete).not.toHaveBeenCalled();
    // 取消后详情仍保留当前人物。
    expect(await screen.findByDisplayValue("林雷")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("删除失败时错误可见、人物保留，不静默吞错", async () => {
    api.novelCharacterDelete.mockRejectedValueOnce(new Error("删除失败"));
    const onNotice = vi.fn();
    render(<CharactersPanel {...base} archived={false} onNotice={onNotice} />);
    await screen.findByText("林雷");
    screen.getByText("林雷").click();
    await screen.findByDisplayValue("林雷");

    screen.getByRole("button", { name: "删除人物" }).click();
    const dialog = await screen.findByRole("dialog", { name: "删除人物？" });
    within(dialog).getByRole("button", { name: "删除人物" }).click();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("删除失败");
    });
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("删除失败"));
    // 目标人物未被删除，详情仍在。
    expect(screen.getByDisplayValue("林雷")).toBeTruthy();
  });

  // ── 分页、全量总数与失败降级 ────────────────────────────────────────────

  it("total 为全量条数：首屏 200 条时侧栏显示 205 人并出现加载更多", async () => {
    api.novelCharacterList.mockResolvedValue({
      characters: makeChars(200, "c"),
      total: 205,
      limit: 200,
      offset: 0,
      truncated: true,
    });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("c0");
    expect(screen.getByText("205 人")).toBeTruthy();
    expect(screen.getByRole("button", { name: "加载更多" })).toBeTruthy();
  });

  it("点击加载更多以已加载条数为 offset 追加，末页后按钮消失", async () => {
    api.novelCharacterList
      .mockResolvedValueOnce({
        characters: makeChars(200, "c"),
        total: 205,
        limit: 200,
        offset: 0,
        truncated: true,
      })
      .mockResolvedValue({
        characters: makeChars(5, "d"),
        total: 205,
        limit: 200,
        offset: 200,
        truncated: false,
      });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("c0");
    screen.getByRole("button", { name: "加载更多" }).click();

    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", null, {
        limit: 200,
        offset: 200,
      });
    });
    expect(await screen.findByText("d0")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
    expect(screen.getByText("205 人")).toBeTruthy();
  });

  it("搜索关键词时 offset 归零并携带 query，列表重置", async () => {
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");

    api.novelCharacterList.mockResolvedValue({
      characters: [charA],
      total: 1,
      limit: 200,
      offset: 0,
      truncated: false,
    });
    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "林" } });

    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "林", FIRST_PAGE_OPTIONS);
    });
    expect(await screen.findByText("林雷")).toBeTruthy();
    expect(screen.queryByText("艾米")).toBeNull();
  });

  it("列表读取失败时不显示 0 人，展示失败文案与重试", async () => {
    api.novelCharacterList.mockRejectedValueOnce(new Error("读取失败"));
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("读取失败");
    });
    expect(screen.queryByText(/0 人/)).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("编辑表单脏时注册模块守卫；放弃后恢复已加载值，卸载后注销", async () => {
    const { unmount } = render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findByText("林雷");
    screen.getByText("林雷").click();
    await screen.findByDisplayValue("林雷");

    // 未修改时守卫存在但不脏，模块切换可直接放行。
    expect(dirtyModuleGuard()).toBeNull();

    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "林雷改" } });
    const guard = dirtyModuleGuard();
    expect(guard).not.toBeNull();
    expect(guard?.label()).toBe("人物档案编辑");

    // 用户明确放弃：恢复加载值，守卫重新变为可放行。
    act(() => guard?.discard());
    expect(screen.getByDisplayValue("林雷")).toBeTruthy();
    expect(dirtyModuleGuard()).toBeNull();

    // 卸载（模块切走）后注销，不残留全局守卫。
    unmount();
    expect(activeModuleGuard()).toBeNull();
  });

  it("加载更多失败时保留已加载列表并出现分页重试，重试成功后追加", async () => {
    api.novelCharacterList
      .mockResolvedValueOnce({
        characters: makeChars(2, "c"),
        total: 4,
        limit: 200,
        offset: 0,
        truncated: true,
      })
      .mockRejectedValueOnce(new Error("分页失败"))
      .mockResolvedValue({
        characters: makeChars(2, "d"),
        total: 4,
        limit: 200,
        offset: 2,
        truncated: false,
      });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("c0");
    screen.getByRole("button", { name: "加载更多" }).click();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "加载更多失败，重试" })).toBeTruthy();
    });
    // 原列表未被清空，total 口径不变。
    expect(screen.getByText("c0")).toBeTruthy();
    expect(screen.getByText("c1")).toBeTruthy();
    expect(screen.getByText("4 人")).toBeTruthy();

    screen.getByRole("button", { name: "加载更多失败，重试" }).click();
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", null, {
        limit: 200,
        offset: 2,
      });
    });
    expect(await screen.findByText("d0")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /加载更多/ })).toBeNull();
  });
});
