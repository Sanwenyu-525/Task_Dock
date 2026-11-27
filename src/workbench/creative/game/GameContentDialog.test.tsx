/**
 * @vitest-environment jsdom
 */
//! 游戏内容对象 M0 对话框测试：目录、空态、归档只读、新建、详情与关系、错误重试。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  gameContentList: vi.fn(),
  gameContentGet: vi.fn(),
  gameContentSave: vi.fn(),
  gameContentSetLifecycle: vi.fn(),
  gameContentRelationList: vi.fn(),
  gameContentRelationCreate: vi.fn(),
  gameContentRelationDelete: vi.fn(),
  gameContentLinkList: vi.fn(),
  gameContentLinkCreate: vi.fn(),
  gameContentLinkDelete: vi.fn(),
  gameContentImplementationList: vi.fn(),
  gameContentImplementationCreate: vi.fn(),
  gameContentImplementationDelete: vi.fn(),
  gameContentImplementationOpen: vi.fn(),
  workspaceItemList: vi.fn(),
  gameAssetList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import GameContentDialog from "./GameContentDialog";
import type {
  GameContentDetail,
  GameContentFields,
  GameContentImplementationRef,
  GameContentLink,
  GameContentObject,
} from "./types";

function fields(overrides: Partial<GameContentFields> = {}): GameContentFields {
  return {
    goal: "",
    experience: "",
    rules: "",
    dependencies: "",
    purpose: "",
    triggers: "",
    preconditions: "",
    stateRules: "",
    parameters: "",
    failureCases: "",
    objective: "",
    flow: "",
    entryExit: "",
    gates: "",
    rewards: "",
    ...overrides,
  };
}

function object(overrides: Partial<GameContentObject> = {}): GameContentObject {
  return {
    id: "o1",
    projectId: "p1",
    objectType: "system",
    name: "战斗系统",
    slug: "combat",
    summary: "近战与节奏",
    parentObjectId: null,
    lifecycleStatus: "active",
    designStatus: "approved",
    implementationStatus: "in_progress",
    verificationStatus: "failed",
    sortOrder: 0,
    revision: 1,
    createdAt: "2026-11-26T09:00:00+08:00",
    updatedAt: "2026-11-26T09:00:00+08:00",
    fields: fields({ goal: "提供有节奏的近战体验" }),
    ...overrides,
  };
}

function detail(overrides: Partial<GameContentDetail> = {}): GameContentDetail {
  return {
    object: object(),
    relations: [],
    children: [],
    parameters: [],
    ...overrides,
  };
}

function item() {
  return {
    id: "i1",
    projectId: "p1",
    parentId: null,
    title: "程序：闪避判定",
    stage: "灰盒",
    status: "doing" as const,
    sortOrder: 0,
    metadataJson: "{}",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
  };
}

function asset() {
  return {
    id: "a1",
    projectId: "p1",
    kind: "image" as const,
    name: "闪避截图",
    path: "C:\\fixtures\\dodge.png",
    relativePath: "fixtures/dodge.png",
    location: "outside" as const,
    sizeBytes: 12,
    modifiedAt: "",
    itemId: null,
    note: "",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
    pathExists: true,
    itemExists: true,
  };
}

function itemLink(overrides: Partial<GameContentLink> = {}): GameContentLink {
  return {
    id: "l1",
    projectId: "p1",
    objectId: "o1",
    targetKind: "item",
    targetId: "i1",
    targetTitle: "程序：闪避判定",
    targetSubtitle: "灰盒",
    targetStatus: "doing",
    targetPath: "",
    role: "程序",
    note: "",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
    ...overrides,
  };
}

function implementationRef(
  overrides: Partial<GameContentImplementationRef> = {},
): GameContentImplementationRef {
  return {
    id: "r1",
    projectId: "p1",
    objectId: "o1",
    kind: "source",
    assetId: "a1",
    targetTitle: "闪避截图",
    assetKind: "image",
    targetPath: "C:\\fixtures\\dodge.png",
    targetStatus: "available",
    role: "闪避状态机",
    provider: "game_asset",
    source: "manual",
    designVersionId: null,
    observedAt: "2026-11-27T09:00:00+08:00",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
    ...overrides,
  };
}

const baseProps = {
  open: true,
  onClose: vi.fn(),
  projectId: "p1",
  archived: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.gameContentList.mockResolvedValue({ objects: [object()], total: 1 });
  api.gameContentGet.mockResolvedValue(detail());
  api.gameContentSave.mockResolvedValue(object({ id: "o2", name: "闪避机制", objectType: "mechanic" }));
  api.gameContentSetLifecycle.mockResolvedValue(
    object({ lifecycleStatus: "archived", revision: 2 }),
  );
  api.gameContentRelationCreate.mockResolvedValue({
    id: "e1",
    projectId: "p1",
    sourceObjectId: "o1",
    targetObjectId: "o2",
    relationType: "uses_mechanic",
    note: "",
    createdAt: "2026-11-26T09:00:00+08:00",
    updatedAt: "2026-11-26T09:00:00+08:00",
  });
  api.gameContentRelationDelete.mockResolvedValue(null);
  api.gameContentLinkList.mockResolvedValue({ links: [], total: 0 });
  api.gameContentLinkCreate.mockResolvedValue(itemLink());
  api.gameContentLinkDelete.mockResolvedValue(null);
  api.gameContentImplementationList.mockResolvedValue({ refs: [], total: 0 });
  api.gameContentImplementationCreate.mockResolvedValue(implementationRef());
  api.gameContentImplementationDelete.mockResolvedValue(null);
  api.gameContentImplementationOpen.mockResolvedValue({
    linkId: "r1",
    provider: "game_asset",
    launched: true,
    targetPath: "C:\\fixtures\\dodge.png",
    targetStatus: "available",
  });
  api.workspaceItemList.mockResolvedValue({ items: [item()] });
  api.gameAssetList.mockResolvedValue({ assets: [asset()] });
});

afterEach(() => {
  cleanup();
});

describe("GameContentDialog", () => {
  it("加载目录并展示对象、类型与总数", async () => {
    render(<GameContentDialog {...baseProps} />);

    await waitFor(() => expect(api.gameContentList).toHaveBeenCalledTimes(1));
    expect(api.gameContentList.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectType: null,
      keyword: null,
    });

    await waitFor(() => expect(screen.getByText("战斗系统")).toBeTruthy());
    expect(screen.getByText("系统")).toBeTruthy();
    expect(screen.getByTestId("game-content-total").textContent).toContain("共 1 个对象");
  });

  it("空目录展示空态与新建入口", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);

    await waitFor(() => expect(screen.getByText("还没有内容对象")).toBeTruthy());
    expect(screen.getByText("新建对象")).toBeTruthy();
  });

  it("项目归档时隐藏所有写入口", async () => {
    render(<GameContentDialog {...baseProps} archived />);

    await waitFor(() => expect(screen.getByText("战斗系统")).toBeTruthy());
    expect(screen.queryByText("新建对象")).toBeNull();
    expect(screen.getByText("（项目已归档，只读）")).toBeTruthy();
  });

  it("新建对象提交名称与结构化字段", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("新建对象"));
    fireEvent.change(screen.getByLabelText("对象名称"), {
      target: { value: "闪避机制" },
    });
    fireEvent.change(screen.getByLabelText("系统目标"), {
      target: { value: "提供位移规避" },
    });
    fireEvent.click(screen.getByText("创建对象"));

    await waitFor(() => expect(api.gameContentSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentSave.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectType: "system",
      name: "闪避机制",
      expectedRevision: null,
      fields: { goal: "提供位移规避" },
    });
  });

  it("详情展示三态与机制参数表", async () => {
    api.gameContentList.mockResolvedValue({
      objects: [object({ objectType: "mechanic", name: "闪避机制" })],
      total: 1,
    });
    api.gameContentGet.mockResolvedValue(
      detail({
        object: object({ objectType: "mechanic", name: "闪避机制" }),
        parameters: [
          {
            id: "param1",
            projectId: "p1",
            objectId: "o1",
            key: "cooldown",
            displayName: "闪避冷却",
            valueType: "seconds",
            unit: "s",
            defaultValue: "8",
            minValue: "2",
            maxValue: "20",
            formula: "",
            designReason: "给玩家留出反打窗口",
            verificationCriteria: "8 秒冷却下连续闪避不超过 1 次",
            sortOrder: 0,
            createdAt: "2026-11-27T09:00:00+08:00",
            updatedAt: "2026-11-27T09:00:00+08:00",
          },
        ],
      }),
    );
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("闪避机制"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    const statuses = screen.getByTestId("game-content-statuses").textContent;
    expect(statuses).toContain("设计：设计定稿");
    expect(statuses).toContain("实现：实现中");
    expect(statuses).toContain("验证：验证失败");
    const parameters = screen.getByTestId("game-content-parameters").textContent;
    expect(parameters).toContain("闪避冷却");
    expect(parameters).toContain("秒 · s");
    expect(parameters).toContain("8 s");
  });

  it("机制表单提交三态与单位化参数行", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("新建对象"));
    fireEvent.click(screen.getByLabelText("对象类型"));
    fireEvent.click(await screen.findByText("机制"));
    fireEvent.change(screen.getByLabelText("对象名称"), {
      target: { value: "闪避机制" },
    });
    fireEvent.click(screen.getByText("添加参数"));
    fireEvent.change(screen.getByLabelText("参数 key 第 1 行"), {
      target: { value: "cooldown" },
    });
    fireEvent.change(screen.getByLabelText("参数显示名 第 1 行"), {
      target: { value: "闪避冷却" },
    });
    fireEvent.click(screen.getByLabelText("参数类型 第 1 行"));
    fireEvent.click(await screen.findByText("秒"));
    fireEvent.change(screen.getByLabelText("参数单位 第 1 行"), {
      target: { value: "s" },
    });
    fireEvent.change(screen.getByLabelText("参数默认值 第 1 行"), {
      target: { value: "8" },
    });
    fireEvent.change(screen.getByLabelText("参数最小值 第 1 行"), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByLabelText("参数最大值 第 1 行"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByText("创建对象"));

    await waitFor(() => expect(api.gameContentSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentSave.mock.calls[0][0]).toMatchObject({
      objectType: "mechanic",
      name: "闪避机制",
      designStatus: "draft",
      implementationStatus: "not_started",
      verificationStatus: "not_tested",
      parameterRows: [
        {
          key: "cooldown",
          displayName: "闪避冷却",
          valueType: "seconds",
          unit: "s",
          defaultValue: "8",
          minValue: "2",
          maxValue: "20",
        },
      ],
    });
  });

  it("参数单位非法时前端阻止提交并保留输入", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("新建对象"));
    fireEvent.click(screen.getByLabelText("对象类型"));
    fireEvent.click(await screen.findByText("机制"));
    fireEvent.change(screen.getByLabelText("对象名称"), {
      target: { value: "冷却机制" },
    });
    fireEvent.click(screen.getByText("添加参数"));
    fireEvent.change(screen.getByLabelText("参数 key 第 1 行"), {
      target: { value: "cooldown" },
    });
    fireEvent.change(screen.getByLabelText("参数显示名 第 1 行"), {
      target: { value: "冷却" },
    });
    fireEvent.click(screen.getByLabelText("参数类型 第 1 行"));
    fireEvent.click(await screen.findByText("秒"));
    fireEvent.change(screen.getByLabelText("参数单位 第 1 行"), {
      target: { value: "ms" },
    });
    fireEvent.change(screen.getByLabelText("参数默认值 第 1 行"), {
      target: { value: "8" },
    });
    fireEvent.click(screen.getByText("创建对象"));

    const alert = await screen.findByTestId("game-content-action-error");
    expect(alert.textContent).toContain("秒类型参数单位必须为 s");
    expect(api.gameContentSave).not.toHaveBeenCalled();
    expect((screen.getByLabelText("参数单位 第 1 行") as HTMLInputElement).value).toBe("ms");
  });

  it("打开详情展示字段、关系与子对象", async () => {
    api.gameContentGet.mockResolvedValue(
      detail({
        relations: [
          {
            id: "e1",
            projectId: "p1",
            sourceObjectId: "o1",
            targetObjectId: "o2",
            relationType: "uses_mechanic",
            note: "",
            createdAt: "2026-11-26T09:00:00+08:00",
            updatedAt: "2026-11-26T09:00:00+08:00",
          },
        ],
        children: [object({ id: "o2", objectType: "mechanic", name: "闪避机制" })],
      }),
    );
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    expect(screen.getByText("提供有节奏的近战体验")).toBeTruthy();
    expect(screen.getByTestId("game-content-relation").textContent).toContain("使用机制");
    expect(screen.getByText("包含的机制")).toBeTruthy();
  });

  it("添加关系时提交源对象、目标与类型", async () => {
    api.gameContentList.mockResolvedValue({
      objects: [object(), object({ id: "o2", objectType: "mechanic", name: "闪避机制" })],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalled());

    fireEvent.click(screen.getByLabelText("关系目标对象"));
    fireEvent.click(await screen.findByText("闪避机制（机制）"));
    fireEvent.click(screen.getByText("添加关系"));

    await waitFor(() => expect(api.gameContentRelationCreate).toHaveBeenCalledTimes(1));
    expect(api.gameContentRelationCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      sourceObjectId: "o1",
      targetObjectId: "o2",
      relationType: "uses_mechanic",
    });
  });

  it("编辑对象时携带 expectedRevision 与修改后的字段", async () => {
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));
    fireEvent.click(screen.getByText("编辑"));

    fireEvent.change(screen.getByLabelText("系统目标"), {
      target: { value: "提供有节奏的近战体验（已验收）" },
    });
    fireEvent.click(screen.getByText("保存修改"));

    await waitFor(() => expect(api.gameContentSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentSave.mock.calls[0][0]).toMatchObject({
      id: "o1",
      expectedRevision: 1,
      objectType: "system",
      name: "战斗系统",
      fields: { goal: "提供有节奏的近战体验（已验收）" },
    });
    // 详情接口会带出全部字段（含空串），保存时只能提交本类型字段，否则后端按类型白名单拒绝。
    expect(Object.keys(api.gameContentSave.mock.calls[0][0].fields)).toEqual([
      "goal",
      "experience",
      "rules",
      "dependencies",
    ]);
  });

  it("保存失败时在表单内可见错误提示", async () => {
    api.gameContentSave.mockRejectedValueOnce(new Error("提交的字段与对象类型不匹配"));
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));
    fireEvent.click(screen.getByText("编辑"));

    fireEvent.change(screen.getByLabelText("系统目标"), {
      target: { value: "改过的目标" },
    });
    fireEvent.click(screen.getByText("保存修改"));

    const alert = await screen.findByTestId("game-content-action-error");
    expect(alert.textContent).toContain("提交的字段与对象类型不匹配");
    expect(screen.getByText("保存修改")).toBeTruthy();
  });

  it("详情展示关联事项与资源，并可解除关联", async () => {
    api.gameContentLinkList.mockResolvedValueOnce({
      links: [
        itemLink(),
        itemLink({
          id: "l2",
          targetKind: "asset",
          targetId: "a1",
          targetTitle: "闪避截图",
          targetSubtitle: "image",
          targetStatus: "available",
          targetPath: "C:\\fixtures\\dodge.png",
        }),
      ],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    const rows = await screen.findAllByTestId("game-content-link");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("程序：闪避判定");
    expect(rows[0].textContent).toContain("进行中");
    expect(rows[1].textContent).toContain("闪避截图");
    expect(rows[1].textContent).toContain("文件存在");

    fireEvent.click(screen.getAllByLabelText("解除关联")[0]);
    await waitFor(() => expect(api.gameContentLinkDelete).toHaveBeenCalledWith("l1"));
  });

  it("添加关联提交事项、资源类型与角色", async () => {
    render(<GameContentDialog {...baseProps} />);
    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    fireEvent.click(screen.getByLabelText("关联目标"));
    fireEvent.click(await screen.findByText("程序：闪避判定 · 灰盒"));
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "程序" },
    });
    fireEvent.click(screen.getByText("添加关联"));

    await waitFor(() => expect(api.gameContentLinkCreate).toHaveBeenCalledTimes(1));
    expect(api.gameContentLinkCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      targetKind: "item",
      targetId: "i1",
      role: "程序",
    });
  });

  it("关联保存失败时保留已选目标与角色输入", async () => {
    api.gameContentLinkCreate.mockRejectedValueOnce(new Error("项目已归档，关联只读"));
    render(<GameContentDialog {...baseProps} />);
    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    fireEvent.click(screen.getByLabelText("关联目标"));
    fireEvent.click(await screen.findByText("程序：闪避判定 · 灰盒"));
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "程序" },
    });
    fireEvent.click(screen.getByText("添加关联"));

    const alert = await screen.findByTestId("game-content-action-error");
    expect(alert.textContent).toContain("项目已归档");
    expect(
      (screen.getByLabelText("关联角色") as HTMLInputElement).value,
    ).toBe("程序");
    expect(screen.getByText("添加关联")).toBeTruthy();
  });

  it("详情展示工程实现引用，可用文件可打开且缺失文件禁用", async () => {
    api.gameContentImplementationList.mockResolvedValue({
      refs: [
        implementationRef(),
        implementationRef({
          id: "r2",
          assetId: "a2",
          targetTitle: "旧场景文件",
          targetStatus: "missing",
          role: "旧关卡场景",
        }),
      ],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    const rows = await screen.findAllByTestId("game-content-implementation-ref");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("程序源码");
    expect(rows[0].textContent).toContain("文件存在");
    expect(rows[0].textContent).toContain("闪避状态机");
    expect(rows[0].textContent).toContain("未绑定设计版本");
    expect(rows[1].textContent).toContain("文件缺失");

    const openButtons = screen.getAllByLabelText("打开工程实现文件");
    expect((openButtons[0] as HTMLButtonElement).disabled).toBe(false);
    expect((openButtons[1] as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(openButtons[0]);
    await waitFor(() =>
      expect(api.gameContentImplementationOpen).toHaveBeenCalledWith("r1"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("implementation-notice").textContent).toContain(
        "返回后仍停留在当前对象",
      ),
    );

    fireEvent.click(screen.getAllByLabelText("移除工程实现引用")[0]);
    await waitFor(() =>
      expect(api.gameContentImplementationDelete).toHaveBeenCalledWith("r1"),
    );
  });

  it("添加工程实现引用提交类型、资源与角色", async () => {
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    fireEvent.click(screen.getByLabelText("实现类型"));
    fireEvent.click(await screen.findByText("配置"));
    fireEvent.click(screen.getByLabelText("实现资源"));
    fireEvent.click(await screen.findByText("闪避截图（图片）"));
    fireEvent.change(screen.getByLabelText("实现角色"), {
      target: { value: "战斗配置" },
    });
    fireEvent.click(screen.getByText("添加实现引用"));

    await waitFor(() =>
      expect(api.gameContentImplementationCreate).toHaveBeenCalledTimes(1),
    );
    expect(api.gameContentImplementationCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      kind: "config",
      assetId: "a1",
      role: "战斗配置",
    });
  });

  it("项目归档时工程实现区只读", async () => {
    render(<GameContentDialog {...baseProps} archived />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    expect(screen.getByText("项目已归档，工程实现引用只读。")).toBeTruthy();
    expect(screen.queryByText("添加实现引用")).toBeNull();
  });

  it("目录加载失败展示错误并可重试", async () => {
    api.gameContentList
      .mockRejectedValueOnce(new Error("后端不可用"))
      .mockResolvedValueOnce({ objects: [object()], total: 1 });
    render(<GameContentDialog {...baseProps} />);

    await waitFor(() => expect(screen.getByText("后端不可用")).toBeTruthy());
    fireEvent.click(screen.getByText("重试"));

    await waitFor(() => expect(api.gameContentList).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText("战斗系统")).toBeTruthy());
  });
});
