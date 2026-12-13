/**
 * @vitest-environment jsdom
 */
//! 游戏「资源」模块测试（G1）：识别结果展示、事项统一入口、资源失效提示、归档只读、非游戏降级。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  gameProjectDetect: vi.fn(),
  gameProjectFactsGet: vi.fn(),
  gameProjectFactsSave: vi.fn(),
  gameAssetList: vi.fn(),
  gameAssetSave: vi.fn(),
  gameAssetDelete: vi.fn(),
  workspaceItemList: vi.fn(),
  workspaceItemSave: vi.fn(),
  workspaceItemDelete: vi.fn(),
  fsOpen: vi.fn(),
}));

const dialog = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("./ipc", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => dialog);

import GameAssetsPanel from "./GameAssetsPanel";

const baseProps = {
  projectId: "p1",
  projectName: "测试游戏",
  kind: "game" as const,
  archived: false,
  rootPath: "D:\\proj",
  rootExists: true,
  devProjectId: null,
  onNotice: vi.fn(),
  switchModule: vi.fn(),
};

const item = {
  id: "it1",
  projectId: "p1",
  parentId: null,
  title: "关卡设计",
  stage: "草稿",
  status: "doing" as const,
  sortOrder: 0,
  metadataJson: '{"category":"level"}',
  createdAt: "2026-11-16T09:00:00+08:00",
  updatedAt: "2026-11-16T09:00:00+08:00",
};

const existingAsset = {
  id: "a1",
  projectId: "p1",
  kind: "image",
  name: "玩家贴图",
  path: "D:\\proj\\player.png",
  relativePath: "player.png",
  location: "inside",
  sizeBytes: 1234,
  modifiedAt: "2026-11-16T09:00:00+08:00",
  itemId: "it1",
  note: "",
  createdAt: "2026-11-16T09:00:00+08:00",
  updatedAt: "2026-11-16T09:00:00+08:00",
  pathExists: true,
  itemExists: true,
};

const lostAsset = {
  id: "a2",
  projectId: "p1",
  kind: "model",
  name: "待导入模型",
  path: "D:\\proj\\pending.glb",
  relativePath: "pending.glb",
  location: "inside",
  sizeBytes: 0,
  modifiedAt: "",
  itemId: null,
  note: "",
  createdAt: "2026-11-16T09:00:00+08:00",
  updatedAt: "2026-11-16T09:00:00+08:00",
  pathExists: false,
  itemExists: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.gameProjectDetect.mockResolvedValue({
    detection: {
      engine: "godot",
      engineVersion: "4.3",
      evidence: ["project.godot"],
      conflicts: [],
      rootExists: true,
      rootPath: "D:\\proj",
    },
    facts: null,
  });
  api.workspaceItemList.mockResolvedValue({ items: [item] });
  api.gameAssetList.mockResolvedValue({ assets: [existingAsset, lostAsset] });
  api.workspaceItemSave.mockResolvedValue({ item });
  api.gameAssetSave.mockResolvedValue({ asset: existingAsset });
});

afterEach(() => cleanup());

describe("GameAssetsPanel", () => {
  it("展示识别结果、资源关联与资源失效提示", async () => {
    const { container } = render(<GameAssetsPanel {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByTestId("game-engine-badge").textContent).toContain("Godot");
    });
    await waitFor(() => expect(container.textContent).toContain("关卡设计"));
    expect(container.textContent).toContain("玩家贴图");
    // 失效资源必须可见降级提示。
    expect(screen.getByTestId("asset-lost").textContent).toContain("文件丢失");
    // 存在的资源提供打开原文件入口。
    expect(screen.getByLabelText("打开原文件")).toBeTruthy();
  });

  it("通过原生文件选择回填路径与名称", async () => {
    dialog.open.mockResolvedValue("D:\\proj\\new-player.png");
    render(<GameAssetsPanel {...baseProps} />);

    await screen.findByText("登记资源");
    fireEvent.click(screen.getByText("登记资源"));
    fireEvent.click(screen.getByRole("button", { name: "选择资源文件" }));

    await waitFor(() =>
      expect(dialog.open).toHaveBeenCalledWith(
        expect.objectContaining({ multiple: false, directory: false }),
      ),
    );
    const pathInput = screen.getByPlaceholderText(
      "绝对路径（不复制原文件）",
    ) as HTMLInputElement;
    expect(pathInput.value).toBe("D:\\proj\\new-player.png");
    const nameInput = screen.getByPlaceholderText("资源名称") as HTMLInputElement;
    expect(nameInput.value).toBe("new-player.png");
  });

  it("归档项目隐藏所有写入口", async () => {
    const { container } = render(<GameAssetsPanel {...baseProps} archived />);
    await waitFor(() => expect(container.textContent).toContain("关卡设计"));
    expect(screen.queryByText("新增事项")).toBeNull();
    expect(screen.queryByText("登记资源")).toBeNull();
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
  });

  it("非 game 类型防御性降级", () => {
    render(<GameAssetsPanel {...baseProps} kind="novel" />);
    expect(screen.getByText("游戏资源模块仅对游戏项目开放。")).toBeTruthy();
  });

  it("多引擎标记冲突时展示冲突警告，不静默取首个", async () => {
    api.gameProjectDetect.mockResolvedValue({
      detection: {
        engine: "unity",
        engineVersion: "2021.3.0f1",
        evidence: ["ProjectSettings/ProjectVersion.txt"],
        conflicts: ["unreal: Duel.uproject", "godot: project.godot"],
        rootExists: true,
        rootPath: "D:\\proj",
      },
      facts: null,
    });
    render(<GameAssetsPanel {...baseProps} />);

    await waitFor(() => expect(screen.getByTestId("game-detect-conflicts")).toBeTruthy());
    expect(screen.getByTestId("game-detect-conflicts").textContent).toContain("多引擎标记冲突");
  });

  it("已保存手动指定的事实不被自动扫描覆盖", async () => {
    api.gameProjectDetect.mockResolvedValue({
      detection: {
        engine: "unity",
        engineVersion: "2021.3.0f1",
        evidence: ["ProjectSettings/ProjectVersion.txt"],
        conflicts: [],
        rootExists: true,
        rootPath: "D:\\proj",
      },
      facts: {
        id: "f1",
        projectId: "p1",
        engine: "godot",
        detectionMethod: "manual",
        engineVersion: "4.3",
        evidence: "用户手动指定",
        createdAt: "2026-11-16T09:00:00+08:00",
        updatedAt: "2026-11-16T09:00:00+08:00",
      },
    });
    render(<GameAssetsPanel {...baseProps} />);
    await waitFor(() =>
      expect(screen.getByTestId("game-engine-badge").textContent).toContain("Godot"),
    );

    fireEvent.click(screen.getByText("重新识别"));
    await waitFor(() => expect(api.gameProjectFactsSave).not.toHaveBeenCalled());
  });

  it("扫描后保存返回并发写入的手动事实时提示保留并刷新展示", async () => {
    const detection = {
      engine: "godot",
      engineVersion: "4.3",
      evidence: ["project.godot"],
      conflicts: [],
      rootExists: true,
      rootPath: "D:\\proj",
    };
    const manualFacts = {
      id: "f1",
      projectId: "p1",
      engine: "unity",
      detectionMethod: "manual",
      engineVersion: "2021.3.0f1",
      evidence: "用户手动指定",
      createdAt: "2026-11-16T09:00:00+08:00",
      updatedAt: "2026-11-16T09:00:00+08:00",
    };
    api.gameProjectDetect
      .mockResolvedValue({ detection, facts: manualFacts })
      .mockResolvedValueOnce({ detection, facts: null })
      .mockResolvedValueOnce({ detection, facts: null });
    api.gameProjectFactsSave.mockResolvedValue({ facts: manualFacts });
    render(<GameAssetsPanel {...baseProps} />);
    await waitFor(() =>
      expect(screen.getByTestId("game-engine-badge").textContent).toContain("Godot"),
    );

    fireEvent.click(screen.getByText("重新识别"));

    await waitFor(() =>
      expect(baseProps.onNotice).toHaveBeenCalledWith(
        "info",
        "已保留手动指定的引擎；本次扫描结果仅作参考，可在下方重新保存手动指定",
      ),
    );
    expect(api.gameProjectFactsSave).toHaveBeenCalledWith({
      projectId: "p1",
      engine: "godot",
      detectionMethod: "auto",
      evidence: "project.godot",
      engineVersion: "4.3",
    });
    expect(baseProps.onNotice).not.toHaveBeenCalledWith("ok", expect.any(String));
    await waitFor(() =>
      expect(screen.getByTestId("game-engine-badge").textContent).toContain("Unity"),
    );
    expect(screen.getByTestId("game-facts-method").textContent).toBe("手动指定 · 2021.3.0f1");
    expect(screen.getByText(/本次扫描建议：Godot/)).toBeTruthy();
    expect(api.gameProjectDetect).toHaveBeenCalledTimes(3);
  });

  it("自动保存返回自动事实时继续提示识别成功并刷新", async () => {
    api.gameProjectFactsSave.mockResolvedValue({ facts: { detectionMethod: "auto" } });
    render(<GameAssetsPanel {...baseProps} />);
    await waitFor(() =>
      expect(screen.getByTestId("game-engine-badge").textContent).toContain("Godot"),
    );

    fireEvent.click(screen.getByText("重新识别"));

    await waitFor(() =>
      expect(baseProps.onNotice).toHaveBeenCalledWith("ok", "已按真实文件特征识别引擎并保存"),
    );
    expect(api.gameProjectFactsSave).toHaveBeenCalledWith(
      expect.objectContaining({ detectionMethod: "auto" }),
    );
    await waitFor(() => expect(api.gameProjectDetect).toHaveBeenCalledTimes(3));
  });

  it("事项管理只有跳转入口，资源页不再重复新增编辑删除", async () => {
    render(<GameAssetsPanel {...baseProps} />);
    await screen.findByText("玩家贴图");
    fireEvent.click(screen.getByRole("button", { name: "前往制作事项" }));
    expect(baseProps.switchModule).toHaveBeenCalledWith("items");
    expect(screen.queryByRole("button", { name: /新增事项|编辑事项|删除事项/ })).toBeNull();
    expect(api.workspaceItemSave).not.toHaveBeenCalled();
    expect(api.workspaceItemDelete).not.toHaveBeenCalled();
  });

  it("引擎检测失败仍能读取资源关联事项，不误报事项已删除", async () => {
    api.gameProjectDetect.mockRejectedValue(new Error("引擎检测失败"));
    render(<GameAssetsPanel {...baseProps} />);
    await screen.findByText("关卡设计");
    expect(screen.queryByText("事项（已删除）")).toBeNull();
    expect(screen.getByText("玩家贴图")).toBeTruthy();
  });

  it("关联事项读取失败不是删除，重试保留原关联和正在编辑的备注", async () => {
    let rejectRead!: (reason: Error) => void;
    api.workspaceItemList.mockReturnValueOnce(new Promise((_, reject) => { rejectRead = reject; }));
    render(<GameAssetsPanel {...baseProps} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "编辑资源" }))[0]);
    const form = within(screen.getByRole("form", { name: "资源登记表单" }));
    const picker = form.getByRole<HTMLButtonElement>("combobox", { name: "关联制作事项" });
    expect(picker.textContent).toContain("正在读取已关联事项");
    expect(picker.disabled).toBe(true);
    fireEvent.change(form.getByRole("textbox", { name: "备注" }), { target: { value: "未保存的备注" } });

    rejectRead(new Error("事项暂时不可读取"));
    await screen.findByText("制作事项读取失败");
    expect(picker.textContent).toContain("已保留原关联（未核实）");
    expect(screen.queryByText("事项（已删除）")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试读取事项" }));
    await waitFor(() => expect(picker.textContent).toContain("关卡设计"));
    expect(picker.disabled).toBe(false);
    expect(form.getByRole<HTMLInputElement>("textbox", { name: "备注" }).value).toBe("未保存的备注");
    fireEvent.click(form.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.gameAssetSave).toHaveBeenCalledWith(expect.objectContaining({ itemId: "it1", note: "未保存的备注" })));
    expect(api.workspaceItemList).toHaveBeenCalledTimes(2);
    expect(api.gameProjectDetect).toHaveBeenCalledTimes(1);
  });

  it("完整读取确认项目内找不到现有关联后才显示事项已删除", async () => {
    api.workspaceItemList.mockResolvedValueOnce({ items: [] });
    render(<GameAssetsPanel {...baseProps} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "编辑资源" }))[0]);
    const picker = within(screen.getByRole("form", { name: "资源登记表单" }))
      .getByRole<HTMLButtonElement>("combobox", { name: "关联制作事项" });
    await waitFor(() => expect(picker.textContent).toContain("事项（已删除）"));
    expect(picker.disabled).toBe(false);
  });

  it("引擎检测未完成也立即显示已读到的资源关联事项", async () => {
    let finish!: (result: unknown) => void;
    api.gameProjectDetect.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    try {
      render(<GameAssetsPanel {...baseProps} />);
      await screen.findByText("关卡设计");
      expect(screen.queryByTestId("game-engine-badge")).toBeNull();
    } finally {
      finish({ detection: null, facts: null });
    }
    await screen.findByTestId("game-engine-badge");
  });

  it("制作事项未读完也显示引擎并可完成手动保存", async () => {
    let finish!: (result: unknown) => void;
    api.workspaceItemList.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    api.gameProjectFactsSave.mockResolvedValue({ facts: { detectionMethod: "manual" } });
    try {
      render(<GameAssetsPanel {...baseProps} />);
      expect((await screen.findByTestId("game-engine-badge")).textContent).toContain("Godot");
      const saveButton = screen.getByRole<HTMLButtonElement>("button", { name: "保存手动指定" });
      fireEvent.click(saveButton);
      await waitFor(() => {
        expect(api.gameProjectDetect).toHaveBeenCalledTimes(2);
        expect(saveButton.disabled).toBe(false);
      });
      expect(api.workspaceItemList).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("关卡设计")).toBeNull();
    } finally {
      finish({ items: [item] });
    }
    await screen.findByText("关卡设计");
  });

  it("手动指定已保存时先显示保存结果，后续扫描失败不会恢复旧引擎", async () => {
    render(<GameAssetsPanel {...baseProps} />);
    expect((await screen.findByTestId("game-engine-badge")).textContent).toContain("Godot");

    let rejectRefresh!: (error: Error) => void;
    api.gameProjectDetect.mockImplementationOnce(() => new Promise((_, reject) => { rejectRefresh = reject; }));
    api.gameProjectFactsSave.mockResolvedValue({
      facts: {
        id: "f1",
        projectId: "p1",
        engine: "unity",
        detectionMethod: "manual",
        engineVersion: "6000.0.1f1",
        evidence: "用户手动指定",
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      },
    });

    fireEvent.click(screen.getByRole("combobox", { name: "手动指定引擎" }));
    fireEvent.click(await screen.findByRole("option", { name: "Unity" }));
    fireEvent.change(screen.getByPlaceholderText("引擎版本（可选）"), { target: { value: "6000.0.1f1" } });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "保存手动指定" });
    fireEvent.click(save);

    await waitFor(() => expect(api.gameProjectDetect).toHaveBeenCalledTimes(2));
    expect(api.gameProjectFactsSave).toHaveBeenCalledWith({
      projectId: "p1",
      engine: "unity",
      detectionMethod: "manual",
      evidence: "用户手动指定",
      engineVersion: "6000.0.1f1",
    });
    expect(screen.getByTestId("game-engine-badge").textContent).toBe("Unity");
    expect(screen.getByTestId("game-facts-method").textContent).toBe("手动指定 · 6000.0.1f1");
    expect(save.disabled).toBe(true);
    expect(baseProps.onNotice).toHaveBeenCalledWith("ok", "已保存手动指定的引擎类型");

    rejectRefresh(new Error("引擎重扫失败"));
    expect(await screen.findByText("引擎重扫失败")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
    expect(screen.getByTestId("game-engine-badge").textContent).toBe("Unity");
    expect(screen.getByTestId("game-facts-method").textContent).toBe("手动指定 · 6000.0.1f1");
    expect(save.disabled).toBe(false);
    expect(api.workspaceItemList).toHaveBeenCalledTimes(1);
  });

  it("旧项目引擎保存完成不通知或刷新新项目", async () => {
    let finish!: (result: unknown) => void;
    api.gameProjectFactsSave.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const view = render(<GameAssetsPanel {...baseProps} />);
    await screen.findByTestId("game-engine-badge");
    fireEvent.click(screen.getByRole("button", { name: "保存手动指定" }));
    view.rerender(<GameAssetsPanel {...baseProps} projectId="p2" />);
    await screen.findByTestId("game-engine-badge");
    finish({ facts: { detectionMethod: "manual" } });
    await waitFor(() => expect(api.gameProjectDetect).toHaveBeenCalledTimes(2));
    expect(baseProps.onNotice).not.toHaveBeenCalled();
  });
});
