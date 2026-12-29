// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../lib/bridge";
import type { WorkspaceItemDeletePreview } from "../workspace/workspaceItemDeletion";
import { useWorkspaceItemDeletion } from "./useWorkspaceItemDeletion";

const { previewRequest } = vi.hoisted(() => ({ previewRequest: vi.fn() }));
vi.mock("../workspace/workspaceItemDeletion", () => ({ previewWorkspaceItemDeletion: previewRequest }));

const item = { id: "a", projectId: "project", title: "旧列表标题" } as WorkspaceItem;
const preview: WorkspaceItemDeletePreview = {
  projectId: "project", target: { id: "a", title: "当前标题", revision: 6 },
  impact: { descendantsDeleted: 2, gameLinksDeleted: 0, issueLinksDeleted: 0, visualLinksDeleted: 0, itemReviewsDeleted: 0 }, previewHash: "a".repeat(64),
};

beforeEach(() => {
  previewRequest.mockReset();
});

it("等完整预览返回后才能确认，提交失败必须重新预览", async () => {
  let resolve!: (value: WorkspaceItemDeletePreview) => void;
  previewRequest.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const remove = vi.fn(async () => "failed" as const);
  const { result } = renderHook(() => useWorkspaceItemDeletion("project", false, remove));
  act(() => { void result.current.preview(item); });
  await act(async () => result.current.confirm());
  expect(remove).not.toHaveBeenCalled();
  await act(async () => resolve(preview));
  expect(result.current.target).toEqual(preview);
  await act(async () => result.current.confirm());
  expect(remove).toHaveBeenCalledExactlyOnceWith(item, preview);
  expect(result.current.target).toBeNull();
  expect(result.current.error).toContain("重新预览");
  await act(async () => result.current.confirm());
  expect(remove).toHaveBeenCalledTimes(1);
});

it("跨项目往返时旧预览作废，新预览可取消", async () => {
  let resolve!: (value: WorkspaceItemDeletePreview) => void;
  previewRequest.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const remove = vi.fn(async () => "ok" as const);
  const { result, rerender } = renderHook(({ projectId }) => useWorkspaceItemDeletion(projectId, false, remove), {
    initialProps: { projectId: "project" },
  });
  act(() => { void result.current.preview(item); });
  rerender({ projectId: "other" });
  rerender({ projectId: "project" });
  await act(async () => resolve(preview));
  expect(result.current.target).toBeNull();

  previewRequest.mockResolvedValueOnce(preview);
  await act(async () => result.current.preview(item));
  await waitFor(() => expect(result.current.target).toEqual(preview));
  act(() => result.current.cancel());
  expect(result.current.target).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});
