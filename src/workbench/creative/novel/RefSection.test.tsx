/**
 * @vitest-environment jsdom
 */
//! 章节引用区块（2026-11-23）：并发隔离、错误重试、项目/人物切换、增删与归档只读。
//!
//! 只 mock 本目录的 IPC 包装层；用 deferred Promise 精确控制「谁先返回」，
//! 不依赖随机延时（时序断言才是这轮的核心）。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { RefSection } from "./RefSection";
import type { NovelChapterSummary, NovelEntityRef } from "./types";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const volumeA = {
  id: "v1",
  projectId: "p1",
  title: "第一卷",
  sortOrder: 0,
  createdAt: "2026-11-23T09:00:00+00:00",
  updatedAt: "2026-11-23T09:00:00+00:00",
};
const volumeB = { ...volumeA, id: "v2", title: "第二卷", sortOrder: 1 };

function chapter(id: string, volumeId: string | null, title: string, sortOrder = 0): NovelChapterSummary {
  return {
    id,
    projectId: "p1",
    volumeId,
    title,
    wordCount: 0,
    sortOrder,
    createdAt: `2026-11-23T09:00:0${sortOrder}+00:00`,
    updatedAt: "2026-11-23T09:00:00+00:00",
  };
}

const chapters = [
  chapter("c1", "v1", "第一章", 0),
  chapter("c2", "v2", "第一章", 0),
  chapter("c3", null, "第三章", 1),
];

const refOnStage: NovelEntityRef = {
  id: "r1",
  projectId: "p1",
  entityType: "character",
  entityId: "ca",
  entityName: "林雷",
  entityKind: "",
  chapterId: "c1",
  chapterTitle: "第一章",
  volumeTitle: "第一卷",
  appearanceType: "on_stage",
  sortOrder: 0,
  note: "初登场",
  createdAt: "2026-11-23T09:00:00+00:00",
};

const refMentioned: NovelEntityRef = {
  ...refOnStage,
  id: "r2",
  chapterId: "c2",
  chapterTitle: "第一章",
  volumeTitle: "第二卷",
  appearanceType: "mentioned",
  note: "被人提起",
};

function renderSection(options?: {
  projectId?: string;
  entityId?: string | null;
  archived?: boolean;
  entityType?: "character" | "worldview";
  onNotice?: ReturnType<typeof vi.fn>;
  onOpenChapter?: (chapterId: string) => void;
}) {
  const onNotice = options?.onNotice ?? vi.fn();
  const view = render(
    <RefSection
      projectId={options?.projectId ?? "p1"}
      entityType={options?.entityType ?? "character"}
      entityId={options?.entityId === undefined ? "ca" : options.entityId}
      disabled={options?.archived ?? false}
      onNotice={onNotice}
      onOpenChapter={options?.onOpenChapter}
      title="出场章节"
    />,
  );
  return { onNotice, view };
}

/** 打开「选择关联章节」下拉并点选某个选项。 */
async function pickChapter(label: string) {
  fireEvent.click(await screen.findByRole("combobox", { name: "选择关联章节" }));
  const option = await screen.findByRole("option", { name: label });
  fireEvent.click(option);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelChapterList.mockResolvedValue({ chapters });
  api.novelVolumeList.mockResolvedValue({ volumes: [volumeA, volumeB] });
  api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [refOnStage] });
  api.novelEntityRefAdd.mockResolvedValue({ reference: refMentioned });
  api.novelEntityRefUpdate.mockResolvedValue({ reference: refOnStage });
  api.novelEntityRefDelete.mockResolvedValue({ ok: true });
});

afterEach(() => cleanup());

describe("RefSection · 打开正文", () => {
  it("同名章节按真实引用 ID 打开，不按标题反查", async () => {
    const onOpenChapter = vi.fn();
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [refOnStage, refMentioned] });
    renderSection({ onOpenChapter });

    fireEvent.click(await screen.findByRole("button", { name: "打开「第一卷 / 第一章」正文" }));
    fireEvent.click(screen.getByRole("button", { name: "打开「第二卷 / 第一章」正文" }));

    expect(onOpenChapter.mock.calls).toEqual([["c1"], ["c2"]]);
    expect(api.novelEntityRefDelete).not.toHaveBeenCalled();
  });

  it("章节标题使用原生按钮，Enter 与空格均可打开", async () => {
    const user = userEvent.setup();
    const onOpenChapter = vi.fn();
    renderSection({ onOpenChapter });
    const button = await screen.findByRole("button", { name: "打开「第一卷 / 第一章」正文" });

    button.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");

    expect(onOpenChapter.mock.calls).toEqual([["c1"], ["c1"]]);
  });

  it("归档仍可打开正文，解绑保持只读", async () => {
    const onOpenChapter = vi.fn();
    renderSection({ archived: true, onOpenChapter });
    const button = await screen.findByRole("button", { name: "打开「第一卷 / 第一章」正文" });

    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    expect(onOpenChapter).toHaveBeenCalledWith("c1");
    expect((screen.getByRole("button", { name: /解除与/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    { projectId: "other-project" },
    { entityId: "other-character" },
    { entityType: "worldview" as const },
    { chapterId: "" },
    { chapterExists: false },
  ])("不为范围不匹配或已失效的引用提供跳转：%j", async (change) => {
    const onOpenChapter = vi.fn();
    api.novelEntityRefList.mockResolvedValue({ refsRevision: 3, refs: [{ ...refOnStage, ...change }] });
    renderSection({ onOpenChapter });

    fireEvent.click(await screen.findByText("第一卷 / 第一章"));

    expect(screen.queryByRole("button", { name: /打开「/ })).toBeNull();
    expect(onOpenChapter).not.toHaveBeenCalled();
  });

  it("切换人物后未完成重读时，旧人物引用不能打开正文", async () => {
    const onOpenChapter = vi.fn();
    const { view } = renderSection({ onOpenChapter });
    await screen.findByRole("button", { name: "打开「第一卷 / 第一章」正文" });
    const nextRefs = deferred<{ refsRevision: number; refs: NovelEntityRef[] }>();
    api.novelEntityRefList.mockReturnValueOnce(nextRefs.promise);

    view.rerender(<RefSection projectId="p1" entityType="character" entityId="cb" disabled={false}
      onNotice={vi.fn()} onOpenChapter={onOpenChapter} />);

    expect(screen.queryByRole("button", { name: /打开「/ })).toBeNull();
    fireEvent.click(screen.getByText("第一卷 / 第一章"));
    expect(onOpenChapter).not.toHaveBeenCalled();

    nextRefs.resolve({ refsRevision: 4, refs: [{ ...refMentioned, entityId: "cb" }] });
    fireEvent.click(await screen.findByRole("button", { name: "打开「第二卷 / 第一章」正文" }));
    expect(onOpenChapter).toHaveBeenCalledWith("c2");
  });

  it("未传回调时保持原有文本展示", async () => {
    renderSection();

    expect(await screen.findByText("第一卷 / 第一章")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /打开「/ })).toBeNull();
  });
});

describe("RefSection · 并发与错误", () => {
  it("章节与引用两个请求同时启动时都能生效，不互相作废", async () => {
    renderSection();

    expect(await screen.findByText("第一卷 / 第一章")).toBeTruthy();
    await waitFor(() => {
      expect(api.novelChapterList).toHaveBeenCalledWith("p1");
      expect(api.novelEntityRefList).toHaveBeenCalledWith("p1", "character", "ca");
    });
    // 章节列表已就绪：下拉不再是「章节加载中…」的禁用态。
    expect(
      (screen.getByRole("combobox", { name: "选择关联章节" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.getByText("1 章")).toBeTruthy();
  });

  it("引用先返回、章节后返回：引用不被丢弃", async () => {
    const chapterCall = deferred<{ chapters: NovelChapterSummary[] }>();
    api.novelChapterList.mockReturnValueOnce(chapterCall.promise);
    renderSection();

    expect(await screen.findByText("第一卷 / 第一章")).toBeTruthy();

    chapterCall.resolve({ chapters });
    await waitFor(() => {
      expect(
        (screen.getByRole("combobox", { name: "选择关联章节" }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });
    // 章节后到也没让引用列表消失。
    expect(screen.getByText("第一卷 / 第一章")).toBeTruthy();
  });

  it("章节先返回、引用后返回：章节不被丢弃", async () => {
    const refCall = deferred<{ refsRevision: 3, refs: NovelEntityRef[] }>();
    api.novelEntityRefList.mockReturnValueOnce(refCall.promise);
    renderSection();

    await waitFor(() => {
      expect(
        (screen.getByRole("combobox", { name: "选择关联章节" }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });
    refCall.resolve({ refsRevision: 3, refs: [refOnStage] });
    expect(await screen.findByText("第一卷 / 第一章")).toBeTruthy();
  });

  it("章节读取失败显示独立错误与重试，不渲染成空列表", async () => {
    api.novelChapterList
      .mockRejectedValueOnce(new Error("章节库忙"))
      .mockResolvedValue({ chapters });

    renderSection();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("章节列表读取失败");
    });
    expect(screen.queryByText(/这本书还没有章节/)).toBeNull();
    // 下拉保持禁用，避免在未知候选中误选。
    expect(
      (screen.getByRole("combobox", { name: "选择关联章节" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(
        (screen.getByRole("combobox", { name: "选择关联章节" }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("引用读取失败也独立重试，且不影响章节候选", async () => {
    api.novelEntityRefList
      .mockRejectedValueOnce(new Error("引用表忙"))
      .mockResolvedValue({ refsRevision: 3, refs: [refOnStage] });

    renderSection();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("出场记录读取失败");
    });
    expect(
      (screen.getByRole("combobox", { name: "选择关联章节" }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("第一卷 / 第一章")).toBeTruthy();
  });
});

describe("RefSection · 切换隔离", () => {
  it("切换人物只重载引用，不重新拉取章节列表", async () => {
    const { view } = renderSection({ entityId: "ca" });
    await screen.findByText("第一卷 / 第一章");
    expect(api.novelChapterList).toHaveBeenCalledTimes(1);

    view.rerender(
      <RefSection
        projectId="p1"
        entityType="character"
        entityId="cb"
        disabled={false}
        onNotice={vi.fn()}
        title="出场章节"
      />,
    );

    await waitFor(() => {
      expect(api.novelEntityRefList).toHaveBeenLastCalledWith("p1", "character", "cb");
    });
    // 章节列表没有被人物切换作废/重发。
    expect(api.novelChapterList).toHaveBeenCalledTimes(1);
    expect(
      (screen.getByRole("combobox", { name: "选择关联章节" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("切换项目后旧项目响应不能污染新项目", async () => {
    const oldRefs = deferred<{ refsRevision: 3, refs: NovelEntityRef[] }>();
    api.novelEntityRefList.mockReturnValueOnce(oldRefs.promise);
    const { view } = renderSection({ projectId: "p1" });

    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 3, refs: [refMentioned] });
    view.rerender(
      <RefSection
        projectId="p2"
        entityType="character"
        entityId="ca"
        disabled={false}
        onNotice={vi.fn()}
        title="出场章节"
      />,
    );

    expect(await screen.findByText("第二卷 / 第一章")).toBeTruthy();

    // 旧项目结果最后返回：必须被项目/代次双重校验丢弃。
    oldRefs.resolve({ refsRevision: 3, refs: [refOnStage] });
    await waitFor(() => {
      expect(screen.queryByText("第一卷 / 第一章")).toBeNull();
    });
    expect(screen.getByText("第二卷 / 第一章")).toBeTruthy();
  });

  it("人物切换后旧人物响应不能写入新人物", async () => {
    const caRefs = deferred<{ refsRevision: 3, refs: NovelEntityRef[] }>();
    api.novelEntityRefList.mockReturnValueOnce(caRefs.promise);
    const { view } = renderSection({ entityId: "ca" });

    api.novelEntityRefList.mockResolvedValueOnce({ refsRevision: 3, refs: [refMentioned] });
    view.rerender(
      <RefSection
        projectId="p1"
        entityType="character"
        entityId="cb"
        disabled={false}
        onNotice={vi.fn()}
        title="出场章节"
      />,
    );

    expect(await screen.findByText("第二卷 / 第一章")).toBeTruthy();
    caRefs.resolve({ refsRevision: 3, refs: [refOnStage] });
    await waitFor(() => {
      expect(screen.queryByText("第一卷 / 第一章")).toBeNull();
    });
  });
});

describe("RefSection · 增删与展示", () => {
  it("同名章节按「卷名 / 章名」区分，未分卷显示「未分卷」", async () => {
    renderSection();
    fireEvent.click(await screen.findByRole("combobox", { name: "选择关联章节" }));

    expect(await screen.findByRole("option", { name: "第一卷 / 第一章" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "第二卷 / 第一章" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "未分卷 / 第三章" })).toBeTruthy();
  });

  it("新增关联成功后只刷新引用列表，并清空表单", async () => {
    const onNotice = vi.fn();
    renderSection({ onNotice });
    await screen.findByText("第一卷 / 第一章");
    const listCallsBefore = api.novelEntityRefList.mock.calls.length;

    await pickChapter("第二卷 / 第一章");
    fireEvent.change(screen.getByLabelText("引用备注"), { target: { value: "被提到" } });
    fireEvent.click(screen.getByRole("button", { name: "关联章节" }));

    await waitFor(() => {
      expect(api.novelEntityRefAdd).toHaveBeenCalledWith({
        projectId: "p1",
        entityType: "character",
        entityId: "ca",
        chapterId: "c2",
        expectedRevision: 3,
        note: "被提到",
        appearanceType: "on_stage",
      });
    });
    await waitFor(() => {
      expect(api.novelEntityRefList.mock.calls.length).toBeGreaterThan(listCallsBefore);
    });
    expect(api.novelChapterList).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("出场"));
    expect((screen.getByLabelText("引用备注") as HTMLInputElement).value).toBe("");
  });

  it("重复关联得到明确反馈，不新增第二行", async () => {
    const onNotice = vi.fn();
    api.novelEntityRefAdd.mockRejectedValueOnce(new Error("该章节引用已存在"));
    renderSection({ onNotice });
    await screen.findByText("第一卷 / 第一章");

    await pickChapter("第一卷 / 第一章");
    fireEvent.click(screen.getByRole("button", { name: "关联章节" }));

    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("已经关联过当前条目"),
      );
    });
    // 行数没有变化（下拉触发按钮也会显示选中的章节名，这里只数解绑入口）。
    expect(
      screen.getAllByRole("button", { name: /解除与「第一卷 \/ 第一章」的关联/ }),
    ).toHaveLength(1);
  });

  it("解绑只删除引用行，不触发人物/设定/章节删除", async () => {
    const onNotice = vi.fn();
    renderSection({ onNotice });
    await screen.findByText("第一卷 / 第一章");

    fireEvent.click(screen.getByRole("button", { name: /解除与「第一卷 \/ 第一章」的关联/ }));

    await waitFor(() => expect(api.novelEntityRefDelete).toHaveBeenCalledWith("r1", 3));
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("均保留"));
    // 引用列表被重新读取；章节列表不受影响。
    expect(api.novelEntityRefList.mock.calls.length).toBeGreaterThan(1);
    expect(api.novelChapterList).toHaveBeenCalledTimes(1);
  });

  it("归档项目：不渲染新增表单，解绑按钮禁用", async () => {
    renderSection({ archived: true });
    await screen.findByText("第一卷 / 第一章");

    expect(screen.queryByRole("combobox", { name: "选择关联章节" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关联章节" })).toBeNull();
    expect(
      (screen.getByRole("button", { name: /解除与/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("未保存实体（entityId 为空）只给提示，不发引用请求", async () => {
    renderSection({ entityId: null });

    expect(await screen.findByText(/先保存当前条目后/)).toBeTruthy();
    expect(api.novelEntityRefList).not.toHaveBeenCalled();
    // 章节候选仍然加载，便于保存后立即关联。
    expect(api.novelChapterList).toHaveBeenCalledWith("p1");
  });
});
