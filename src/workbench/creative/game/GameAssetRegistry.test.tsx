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

  it("上次为空时，刷新失败只显示读取错误，重试成功才恢复空态", async () => {
    api.gameAssetList.mockResolvedValueOnce({ assets: [] })
      .mockRejectedValueOnce(new Error("磁盘暂不可用"))
      .mockResolvedValueOnce({ assets: [] });
    render(view());
    await screen.findByText(/暂无登记资源/);
    fireEvent.click(screen.getByRole("button", { name: "刷新路径状态" }));
    expect((await screen.findByRole("alert")).textContent).toContain("资源登记读取失败：磁盘暂不可用");
    expect(screen.queryByText(/暂无登记资源|当前批次|显示 0 \/ 0/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
    expect(await screen.findByText(/暂无登记资源/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("登记写入失败不冒充读取失败，也不隐藏已确认的空列表", async () => {
    api.gameAssetList.mockResolvedValueOnce({ assets: [] });
    api.gameAssetSave.mockRejectedValueOnce(new Error("保存失败"));
    render(view());
    await screen.findByText(/暂无登记资源/);
    fireEvent.click(screen.getByRole("button", { name: "登记资源" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资源名称" }), { target: { value: "主角贴图" } });
    fireEvent.change(screen.getByRole("textbox", { name: "资源路径" }), { target: { value: asset.path } });
    fireEvent.submit(screen.getByRole("form", { name: "资源登记表单" }));
    expect((await screen.findByRole("alert")).textContent).toContain("保存失败");
    expect(screen.getByText(/暂无登记资源/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试读取" })).toBeNull();
    expect(api.gameAssetList).toHaveBeenCalledTimes(1);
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

  it("登记资源聚焦名称，输入路径时不抢焦点，取消返回入口", async () => {
    render(view());
    await screen.findByText("主角贴图");
    const add = screen.getByRole("button", { name: "登记资源" });
    fireEvent.click(add);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "资源名称" }));

    const path = screen.getByRole("textbox", { name: "资源路径" });
    path.focus();
    fireEvent.change(path, { target: { value: asset.path } });
    expect(document.activeElement).toBe(path);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(document.activeElement).toBe(add);
  });

  it("编辑同一登记时重新聚焦名称，从重新定位切回也正确", async () => {
    render(view());
    const relocatePath = await openRepair();
    expect(document.activeElement).toBe(relocatePath);
    const edit = screen.getByRole("button", { name: "编辑资源" });
    fireEvent.click(edit);
    const name = screen.getByRole("textbox", { name: "资源名称" });
    expect(document.activeElement).toBe(name);
    const note = screen.getByRole("textbox", { name: "备注" });
    note.focus();
    fireEvent.click(edit);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "资源名称" }));

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(document.activeElement).toBe(edit);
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

  it("普通编辑携带版本，冲突刷新后保留旧草稿但不允许覆盖最新路径", async () => {
    const newPath = "D:\\game\\hero-new.png";
    const latest = { ...asset, path: newPath, updatedAt: "revision-2" };
    api.gameAssetSave.mockRejectedValueOnce({ code: "CONFLICT", message: "资源已被修改" });
    api.gameAssetList.mockResolvedValueOnce({ assets: [asset] }).mockResolvedValue({ assets: [latest] });
    render(view());

    await screen.findByText(asset.name);
    fireEvent.click(screen.getByRole("button", { name: "编辑资源" }));
    const draft = screen.getByRole<HTMLInputElement>("textbox", { name: "资源名称" });
    fireEvent.change(draft, { target: { value: "新名称草稿" } });
    const form = screen.getByRole("form", { name: "资源登记表单" });
    fireEvent.submit(form);
    await waitFor(() => expect(api.gameAssetSave).toHaveBeenCalledWith(expect.objectContaining({
      id: asset.id, expectedUpdatedAt: "revision-1", path: null, name: "新名称草稿",
    })));
    fireEvent.click(await screen.findByRole("button", { name: "刷新当前登记" }));
    expect(await screen.findByText(/已刷新当前登记/)).toBeTruthy();
    expect(draft.value).toBe("新名称草稿");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "资源路径" }).value).toBe(asset.path);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存" }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(api.gameAssetSave).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资源" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "资源路径" }).value).toBe(newPath);
    fireEvent.submit(screen.getByRole("form", { name: "资源登记表单" }));
    await waitFor(() => expect(api.gameAssetSave).toHaveBeenLastCalledWith(expect.objectContaining({
      id: asset.id, expectedUpdatedAt: "revision-2", path: null,
    })));
  });

  it("同一资源仅因工程根目录变更时，改名不写回旧展示路径", async () => {
    const moved = { ...asset, path: "D:\\new-root\\hero.png" };
    let listed = asset;
    api.gameAssetList.mockImplementation(async () => ({ assets: [listed] }));
    api.gameAssetSave.mockImplementation(async (input: { name: string }) => {
      listed = { ...moved, name: input.name, updatedAt: "revision-2" };
      return { asset: listed };
    });

    render(view());
    fireEvent.click(await screen.findByRole("button", { name: "编辑资源" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "资源路径" }).value).toBe(asset.path);

    // 只有展示绝对路径随项目根目录变化；资源 id 和编辑版本未变。
    listed = moved;
    fireEvent.change(screen.getByRole("textbox", { name: "资源名称" }), { target: { value: "更新的主角贴图" } });
    fireEvent.submit(screen.getByRole("form", { name: "资源登记表单" }));

    expect(await screen.findByText("更新的主角贴图", { exact: true })).toBeTruthy();
    expect(api.gameAssetSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: asset.id, expectedUpdatedAt: moved.updatedAt, path: null, name: "更新的主角贴图",
    }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资源" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "资源路径" }).value).toBe(moved.path);
  });

  it("普通编辑只有显式修改资源路径时才发送新路径", async () => {
    render(view());
    fireEvent.click(await screen.findByRole("button", { name: "编辑资源" }));
    const changed = "D:\\game\\hero-replacement.png";
    fireEvent.change(screen.getByRole("textbox", { name: "资源路径" }), { target: { value: changed } });
    fireEvent.submit(screen.getByRole("form", { name: "资源登记表单" }));
    await waitFor(() => expect(api.gameAssetSave).toHaveBeenCalledWith(expect.objectContaining({
      id: asset.id, expectedUpdatedAt: asset.updatedAt, path: changed,
    })));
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
    expect(screen.getByText(/上次成功读取 1 条/)).toBeTruthy();
    expect(screen.getByText(/检查于/).textContent).toBe(checked);
    expect(screen.queryByText(/暂无登记资源/)).toBeNull();
  });

  it("普通编辑保存成功后即使刷新失败，也显示同一资源的服务端回包", async () => {
    const saved = { ...asset, name: "服务端确认的名称", updatedAt: "revision-2" };
    api.gameAssetSave.mockResolvedValueOnce({ asset: saved });
    api.gameAssetList.mockResolvedValueOnce({ assets: [asset] })
      .mockRejectedValueOnce(new Error("刷新列表失败"))
      .mockResolvedValueOnce({ assets: [saved] });

    render(view());
    fireEvent.click(await screen.findByRole("button", { name: "编辑资源" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资源名称" }), { target: { value: "本地输入的名称" } });
    fireEvent.submit(screen.getByRole("form", { name: "资源登记表单" }));

    expect(await screen.findByText(/资源登记读取失败：刷新列表失败/)).toBeTruthy();
    expect(screen.getByText(saved.name, { exact: true })).toBeTruthy();
    expect(screen.queryByText(asset.name, { exact: true })).toBeNull();
    expect(screen.getByText(/上次成功读取/)).toBeTruthy();
    expect(props.onNotice).toHaveBeenCalledExactlyOnceWith("ok", "资源已登记");
    expect(api.gameAssetSave).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
    await waitFor(() => expect(screen.getByText(/当前批次/)).toBeTruthy());
    expect(screen.queryByText(/资源登记读取失败/)).toBeNull();
    expect(screen.getByText(saved.name, { exact: true })).toBeTruthy();
    expect(api.gameAssetList.mock.calls).toEqual([["p1"], ["p1"], ["p1"]]);
    expect(api.gameAssetSave).toHaveBeenCalledTimes(1);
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

  it("普通保存待返回期间连续提交只写入一次", async () => {
    const request = deferred<{ asset: GameAsset }>();
    api.gameAssetSave.mockReturnValueOnce(request.promise);
    render(view());
    fireEvent.click(await screen.findByRole("button", { name: "编辑资源" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资源名称" }), { target: { value: "更新的主角贴图" } });

    const form = screen.getByRole("form", { name: "资源登记表单" });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(api.gameAssetSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: asset.id, name: "更新的主角贴图", expectedUpdatedAt: asset.updatedAt, path: null,
    }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存" }).disabled).toBe(true);
    expect(api.gameAssetRelocate).not.toHaveBeenCalled();
    expect(props.onNotice).not.toHaveBeenCalled();

    const saved = { ...asset, name: "更新的主角贴图", updatedAt: "revision-2" };
    api.gameAssetList.mockResolvedValue({ assets: [saved] });
    await act(async () => request.resolve({ asset: saved }));
    expect(await screen.findByText(saved.name, { exact: true })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "资源登记表单" })).toBeNull();
    expect(api.gameAssetSave).toHaveBeenCalledTimes(1);
    expect(props.onNotice).toHaveBeenCalledExactlyOnceWith("ok", "资源已登记");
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
