/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GameAsset } from "./types";
import { useGameAssetRegistry } from "./useGameAssetRegistry";

const api = vi.hoisted(() => ({
  gameAssetList: vi.fn(),
  gameAssetRelocate: vi.fn(),
}));
vi.mock("./ipc", () => api);

afterEach(cleanup);

it("资源暂未出现在最新批次时保留重新定位草稿，并仅在获取到新版本后允许提交", async () => {
  const asset: GameAsset = {
    id: "asset", projectId: "project", kind: "image", name: "贴图",
    path: "D:\\game\\old.png", relativePath: "old.png", location: "inside",
    sizeBytes: 0, modifiedAt: "", itemId: null, itemExists: false,
    note: "", createdAt: "2026-12-01", updatedAt: "revision-1", pathExists: false,
    pathStatus: "missing",
  };
  const latest = { ...asset, updatedAt: "revision-2" };
  const replacementPath = "D:\\game\\new.png";
  api.gameAssetList.mockResolvedValueOnce({ assets: [asset] })
    .mockResolvedValueOnce({ assets: [] })
    .mockResolvedValue({ assets: [latest] });
  api.gameAssetRelocate.mockRejectedValueOnce({ code: "CONFLICT", message: "登记已变更" })
    .mockResolvedValueOnce({ asset: { ...latest, path: replacementPath } });

  const { result } = renderHook(() => useGameAssetRegistry({
    projectId: "project", readonly: false, onNotice: vi.fn(),
  }));
  await waitFor(() => expect(result.current.assets).toEqual([asset]));
  act(() => result.current.edit(asset, true));
  act(() => result.current.setDraft({ ...result.current.draft!, path: replacementPath }));
  await act(async () => result.current.save());
  expect(result.current.draft?.conflict).toBe(true);

  await act(async () => result.current.refreshConflict());
  expect(result.current.error).toContain("未保存的改动已保留");
  expect(result.current.draft).toMatchObject({ path: replacementPath, conflict: true, asset });
  await act(async () => result.current.save());
  expect(api.gameAssetRelocate).toHaveBeenCalledTimes(1);

  await act(async () => result.current.refreshConflict());
  expect(result.current.draft).toMatchObject({ path: replacementPath, conflict: false, asset: latest });
  await act(async () => result.current.save());
  expect(api.gameAssetRelocate).toHaveBeenLastCalledWith({
    projectId: "project", assetId: "asset", path: replacementPath, expectedUpdatedAt: "revision-2",
  });
});
