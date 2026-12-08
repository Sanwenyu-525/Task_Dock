/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameAsset } from "./types";

const api = vi.hoisted(() => ({
  gameAssetList: vi.fn(), gameAssetSave: vi.fn(), gameAssetDelete: vi.fn(),
  gameAssetRelocate: vi.fn(), fsOpen: vi.fn(),
}));
const dialog = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./ipc", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => dialog);

import { GameAssetRegistry } from "./GameAssetRegistry";

const asset: GameAsset = {
  id: "a1", projectId: "p1", kind: "image", name: "主角贴图",
  path: "D:\\game\\hero.png", relativePath: "hero.png", location: "inside",
  sizeBytes: 1024, modifiedAt: "", itemId: "removed-item", itemExists: false,
  note: "保留备注", createdAt: "2026-12-01", updatedAt: "revision-1", pathExists: false,
  pathStatus: "missing",
};
const props = { projectId: "p1", readonly: false, items: [], onNotice: vi.fn() };
function view(projectId = "p1", readonly = false) {
  return <GameAssetRegistry key={projectId} {...props} projectId={projectId} readonly={readonly} />;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}
async function openRepair() {
  fireEvent.click(await screen.findByRole("button", { name: "重新定位 主角贴图" }));
  return screen.getByRole("textbox", { name: "新文件绝对路径" });
}

beforeEach(() => {
  vi.resetAllMocks();
  api.gameAssetList.mockResolvedValue({ assets: [asset] });
  api.gameAssetRelocate.mockResolvedValue({ asset: { ...asset, pathExists: true, pathStatus: "available" } });
  api.gameAssetSave.mockResolvedValue({ asset });
  api.gameAssetDelete.mockResolvedValue({ ok: true });
  api.fsOpen.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("游戏资源登记与重新定位", () => {
  it("首次读取中和失败时不把未知批次显示为空或0异常", async () => {
    const request = deferred<{ assets: GameAsset[] }>();
    api.gameAssetList.mockReturnValueOnce(request.promise);
    render(view());
    expect(screen.getByText("加载登记中…")).toBeTruthy();
    expect(screen.queryByText(/路径异常/)).toBeNull();
    expect(screen.queryByText(/暂无登记资源/)).toBeNull();
    await act(async () => request.resolve({ assets: [] }));
    expect(await screen.findByText(/暂无登记资源/)).toBeTruthy();
  });

  it("首次失败可重试，失败期间不显示空态或计数", async () => {
    api.gameAssetList.mockRejectedValueOnce(new Error("读取失败"));
    render(view());
    await screen.findByRole("alert");
    expect(screen.queryByText(/当前批次/)).toBeNull();
    expect(screen.queryByText(/暂无登记资源/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
    expect(await screen.findByText("主角贴图")).toBeTruthy();
  });

  it("旧 DTO 的可用外部绝对路径仅作位置标记，越界诊断禁止打开", async () => {
    const { pathStatus: _status, ...legacy } = asset;
    api.gameAssetList.mockResolvedValue({ assets: [
      { ...legacy, path: "D:\\shared\\hero.png", location: "outside", pathExists: true },
      { ...asset, id: "a2", name: "链接越界", pathStatus: "outside_project", pathExists: true },
      { ...asset, id: "a3", name: "无权限", pathStatus: "inaccessible", pathStatusMessage: "没有访问权限" },
      { ...asset, id: "a4", name: "无根目录", pathStatus: "unresolved" },
    ] });
    render(view());
    expect(await screen.findByText("项目目录外")).toBeTruthy();
    expect(screen.getByText(/可用 1 · 路径异常 3/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "打开原文件" })).toHaveLength(1);
    const outsideRow = screen.getByText("链接越界").closest("li")!;
    expect(within(outsideRow).queryByRole("button", { name: "打开原文件" })).toBeNull();
    expect(screen.getByText("引用越界")).toBeTruthy();
    expect(screen.getByText("无法读取")).toBeTruthy();
    expect(screen.getByText("路径未解析")).toBeTruthy();
  });

  it("类型和路径异常筛选能够组合，零匹配显示筛选空态", async () => {
    api.gameAssetList.mockResolvedValue({ assets: [asset, { ...asset, id: "a2", kind: "model", name: "模型", pathExists: true, pathStatus: "available" }] });
    render(view());
    await screen.findByText("主角贴图");
    fireEvent.click(screen.getByRole("combobox", { name: "按类型筛选资源" }));
    fireEvent.click(await screen.findByRole("option", { name: "模型" }));
    fireEvent.click(screen.getByRole("combobox", { name: "按路径状态筛选资源" }));
    fireEvent.click(await screen.findByRole("option", { name: "仅路径异常" }));
    expect(screen.getByText(/当前筛选没有匹配/)).toBeTruthy();
    expect(screen.queryByText("主角贴图")).toBeNull();
  });

  it("手工修复只发送身份、路径和版本，保留原登记及失效事项引用", async () => {
    render(view());
    const input = await openRepair();
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "D:\\game\\hero-new.png" } });
    fireEvent.submit(screen.getByRole("form", { name: "重新定位资源" }));
    await waitFor(() => expect(api.gameAssetRelocate).toHaveBeenCalledWith({
      projectId: "p1", assetId: "a1", path: "D:\\game\\hero-new.png", expectedUpdatedAt: "revision-1",
    }));
    expect(api.gameAssetSave).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    expect(screen.getByText("保留备注")).toBeTruthy();
    expect(screen.getByText("事项（已删除）")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "重新定位 主角贴图" })));
  });

  it("相对新路径不会提交；取消修复无写入并恢复焦点", async () => {
    render(view());
    const input = await openRepair();
    fireEvent.change(input, { target: { value: "hero-new.png" } });
    fireEvent.click(screen.getByRole("button", { name: "保存新路径" }));
    expect(await screen.findByText("请输入新文件的绝对路径")).toBeTruthy();
    expect(api.gameAssetRelocate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("form")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "重新定位 主角贴图" }));
  });

  it("原生选择取消保留输入，选新文件后可保存", async () => {
    dialog.open.mockResolvedValueOnce(null).mockResolvedValueOnce("D:\\new\\hero.png");
    render(view());
    const input = await openRepair() as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "选择重新定位文件" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "保存新路径" }).hasAttribute("disabled")).toBe(false));
    expect(input.value).toBe(asset.path);
    fireEvent.click(screen.getByRole("button", { name: "选择重新定位文件" }));
    await waitFor(() => expect(input.value).toBe("D:\\new\\hero.png"));
    fireEvent.click(screen.getByRole("button", { name: "保存新路径" }));
    await waitFor(() => expect(api.gameAssetRelocate).toHaveBeenCalledWith(expect.objectContaining({ path: "D:\\new\\hero.png" })));
  });

  it("冲突阻止重复提交，显式刷新最新版本后保留候选路径供核对", async () => {
    api.gameAssetRelocate.mockRejectedValueOnce({ code: "CONFLICT", message: "资源已修改" });
    api.gameAssetList.mockResolvedValueOnce({ assets: [asset] }).mockResolvedValue({ assets: [{ ...asset, updatedAt: "revision-2" }] });
    render(view());
    fireEvent.change(await openRepair(), { target: { value: "D:\\new\\hero.png" } });
    fireEvent.click(screen.getByRole("button", { name: "保存新路径" }));
    const refresh = await screen.findByRole("button", { name: "刷新当前登记" });
    expect(screen.getByRole("button", { name: "保存新路径" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(refresh);
    await waitFor(() => expect(screen.getByRole("button", { name: "保存新路径" }).hasAttribute("disabled")).toBe(false));
    expect((screen.getByRole("textbox", { name: "新文件绝对路径" }) as HTMLInputElement).value).toBe("D:\\new\\hero.png");
    fireEvent.click(screen.getByRole("button", { name: "保存新路径" }));
    await waitFor(() => expect(api.gameAssetRelocate).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: "revision-2" })));
  });

  it("刷新失败保留上次批次和诊断时间，不变成空列表", async () => {
    render(view());
    await screen.findByText("主角贴图");
    const checked = screen.getByText(/检查于/).textContent;
    api.gameAssetList.mockRejectedValueOnce(new Error("磁盘暂不可用"));
    fireEvent.click(screen.getByRole("button", { name: "刷新路径状态" }));
    await screen.findByRole("alert");
    expect(screen.getByText("主角贴图")).toBeTruthy();
    expect(screen.getByText(/检查于/).textContent).toBe(checked);
    expect(screen.queryByText(/暂无登记资源/)).toBeNull();
  });

  it("提交在途禁止重复写入", async () => {
    const request = deferred<{ asset: GameAsset }>();
    api.gameAssetRelocate.mockReturnValueOnce(request.promise);
    render(view());
    fireEvent.change(await openRepair(), { target: { value: "D:\\new\\hero.png" } });
    const form = screen.getByRole("form", { name: "重新定位资源" });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(api.gameAssetRelocate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "保存新路径" }).hasAttribute("disabled")).toBe(true);
    await act(async () => request.resolve({ asset }));
  });

  it("切项目后忽略旧读取结果", async () => {
    const old = deferred<{ assets: GameAsset[] }>();
    api.gameAssetList.mockReturnValueOnce(old.promise).mockResolvedValue({ assets: [{ ...asset, projectId: "p2", name: "新项目资源" }] });
    const rendered = render(view());
    rendered.rerender(view("p2"));
    await screen.findByText("新项目资源");
    await act(async () => old.resolve({ assets: [asset] }));
    expect(screen.queryByText("主角贴图")).toBeNull();
    expect(screen.getByText("新项目资源")).toBeTruthy();
  });

  it("切项目后旧写入完成不弹通知或刷新新项目", async () => {
    const old = deferred<{ asset: GameAsset }>();
    api.gameAssetRelocate.mockReturnValueOnce(old.promise);
    const rendered = render(view());
    fireEvent.change(await openRepair(), { target: { value: "D:\\new\\hero.png" } });
    fireEvent.click(screen.getByRole("button", { name: "保存新路径" }));
    api.gameAssetList.mockResolvedValue({ assets: [{ ...asset, projectId: "p2", name: "新项目资源" }] });
    rendered.rerender(view("p2"));
    await screen.findByText("新项目资源");
    await act(async () => old.resolve({ asset }));
    expect(props.onNotice).not.toHaveBeenCalled();
    expect(api.gameAssetList).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("文件选择在途切项目，不把旧文件回填进新项目表单", async () => {
    const old = deferred<string | null>();
    dialog.open.mockReturnValueOnce(old.promise);
    const rendered = render(view());
    await openRepair();
    fireEvent.click(screen.getByRole("button", { name: "选择重新定位文件" }));
    api.gameAssetList.mockResolvedValue({ assets: [{ ...asset, projectId: "p2", name: "新项目资源" }] });
    rendered.rerender(view("p2"));
    fireEvent.click(await screen.findByRole("button", { name: "重新定位 新项目资源" }));
    await act(async () => old.resolve("D:\\old-project\\late.png"));
    expect((screen.getByRole("textbox", { name: "新文件绝对路径" }) as HTMLInputElement).value).toBe(asset.path);
    expect(props.onNotice).not.toHaveBeenCalled();
    expect(api.gameAssetRelocate).not.toHaveBeenCalled();
  });

  it("归档只读仍可筛选刷新，所有写入口隐藏", async () => {
    render(view("p1", true));
    await screen.findByText("主角贴图");
    expect(screen.queryByRole("button", { name: /重新定位|登记资源|编辑资源|删除资源登记/ })).toBeNull();
    expect(screen.getByRole("button", { name: "刷新路径状态" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "按路径状态筛选资源" })).toBeTruthy();
  });

  it("删除登记先确认，取消不写入，失败在确认框内可见并可重试", async () => {
    api.gameAssetDelete.mockRejectedValueOnce(new Error("登记已变化"));
    render(view());
    fireEvent.click(await screen.findByRole("button", { name: "删除资源登记" }));
    expect(api.gameAssetDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(api.gameAssetDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "删除资源登记" }));
    fireEvent.click(screen.getByRole("button", { name: "删除登记" }));
    const confirm = screen.getByRole("dialog", { name: "删除资源登记？" });
    await within(confirm).findByText("登记已变化");
    expect(screen.getByText("主角贴图")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "删除登记" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.gameAssetDelete).toHaveBeenNthCalledWith(2, "a1");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "刷新路径状态" }));
  });

  it("资源列表每页最多 50 条，翻页与筛选不会残留旧页", async () => {
    api.gameAssetList.mockResolvedValue({ assets: Array.from({ length: 51 }, (_, n) => ({ ...asset, id: `a${n}`, name: `资源${n}`, kind: n === 50 ? "audio" : "image" })) });
    const rendered = render(view());
    await screen.findByText("资源0");
    expect(rendered.container.querySelectorAll("[data-asset-id]")).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "下一页资源" }));
    expect(screen.queryByText("资源0")).toBeNull();
    expect(screen.getByText("资源50")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "上一页资源" }));
    expect(rendered.container.querySelectorAll("[data-asset-id]")).toHaveLength(50);
  });
});
