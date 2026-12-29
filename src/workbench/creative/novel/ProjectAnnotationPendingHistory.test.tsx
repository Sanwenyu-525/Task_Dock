/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { ProjectAnnotationPendingHistory } from "./ProjectAnnotationPendingHistory";
import {
  listProjectAnnotationHistory, type ProjectAnnotationCursor, type ProjectAnnotationHistoryItem,
  type ProjectAnnotationHistoryPage,
} from "./projectAnnotationHistoryIpc";

const g = "a".repeat(64);
const old = "b".repeat(64);
const createdAt = "2026-12-29T10:00:00+08:00";
const row = (n: number, projectId = "book-a", generation = g): ProjectAnnotationHistoryItem => ({
  projectId, generation, createdAt, action: "annotation_apply",
  requestId: `10000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
  annotationId: `20000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
  chapterId: "deleted-chapter", currentGeneration: generation === g, packageId: "c".repeat(64),
  annotationRevision: 2, chapterRevision: 3, state: "pending",
});
const cursorOf = (entry: ProjectAnnotationHistoryItem): ProjectAnnotationCursor => ({
  projectId: entry.projectId, generation: g, createdAt: entry.createdAt, action: entry.action, requestId: entry.requestId,
});
function page(items: ProjectAnnotationHistoryItem[], projectId = "book-a", nextCursor: ProjectAnnotationCursor | null = null): ProjectAnnotationHistoryPage {
  return { protocol: 1, generation: g, projectId, items, nextCursor };
}
function open() {
  const details = screen.getByText("本书 AI 待核对历史").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}
beforeEach(() => invoke.mockReset());
afterEach(cleanup);

describe("project annotation history metadata contract", () => {
  it("accepts only the fixed read-only command, scoped cursor and pending metadata", async () => {
    const items = Array.from({ length: 20 }, (_, i) => row(23 - i));
    const next = cursorOf(items[items.length - 1]);
    invoke.mockResolvedValueOnce(page(items, "book-a", next));
    const first = await listProjectAnnotationHistory("book-a", null);
    expect(first.items.length).toBe(20);
    expect(first.nextCursor).toEqual(next);
    const oldEntry = row(3, "book-a", old);
    invoke.mockResolvedValueOnce(page([oldEntry]));
    const second = await listProjectAnnotationHistory("book-a", next);
    expect(second.items[0].currentGeneration).toBe(false);
    expect(invoke.mock.calls).toEqual([
      ["novel_pending_annotation_history", { projectId: "book-a", cursor: null }],
      ["novel_pending_annotation_history", { projectId: "book-a", cursor: next }],
    ]);
  });

  it("rejects foreign projects, payload leakage, unknown state, invalid generation and overlapping pages", async () => {
    const normal = row(3);
    for (const item of [
      { ...normal, projectId: "book-b" },
      { ...normal, input: { proposal: "SHOULD-NOT-BE-EXPOSED" } },
      { ...normal, digest: "a".repeat(64) },
      { ...normal, action: "chapter_research" },
      { ...normal, state: "confirmed" },
      { ...normal, currentGeneration: false },
    ]) {
      invoke.mockResolvedValueOnce({ ...page([]), items: [item] });
      await expect(listProjectAnnotationHistory("book-a", null)).rejects.toThrow();
    }
    invoke.mockResolvedValueOnce(page([normal, normal]));
    await expect(listProjectAnnotationHistory("book-a", null)).rejects.toThrow();
    invoke.mockResolvedValueOnce(page([normal]));
    await expect(listProjectAnnotationHistory("book-a", cursorOf(normal))).rejects.toThrow();
    invoke.mockResolvedValueOnce({ ...page([]), generation: old });
    await expect(listProjectAnnotationHistory("book-a", cursorOf(normal))).rejects.toThrow();
    invoke.mockClear();
    await expect(listProjectAnnotationHistory("book-a", { ...cursorOf(normal), projectId: "book-b" })).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("rejects a false cursor that does not match the final actual row", async () => {
    const items = Array.from({ length: 20 }, (_, i) => row(32 - i));
    invoke.mockResolvedValueOnce(page(items, "book-a", cursorOf(items[0])));
    await expect(listProjectAnnotationHistory("book-a", null)).rejects.toThrow();
  });
});

describe("project annotation history disclosure", () => {
  it("loads only when expanded and preserves a retired annotation's origin without any write action", async () => {
    const entry = row(1, "book-a", old);
    invoke.mockResolvedValue(page([entry]));
    render(<ProjectAnnotationPendingHistory projectId="book-a"/>);
    expect(invoke).not.toHaveBeenCalled();
    open();
    const section = await screen.findByRole("region", { name: "本书只读待核对记录" });
    const item = await within(section).findByRole("button", { name: /建议采纳.*恢复前记录/ });
    fireEvent.click(item);
    expect(within(section).getByText(entry.requestId)).toBeTruthy();
    expect(within(section).getByText(entry.chapterId)).toBeTruthy();
    expect(within(section).getByText(entry.annotationId)).toBeTruthy();
    expect(within(section).getByText(entry.packageId)).toBeTruthy();
    expect(within(section).queryByRole("button", { name: /核对原回执|重发|恢复批注|不再提醒|采纳建议/ })).toBeNull();
    expect(invoke.mock.calls).toEqual([["novel_pending_annotation_history", { projectId: "book-a", cursor: null }]]);
  });

  it("uses actual keyset paging and refreshes after an invalid cursor rather than showing a false empty page", async () => {
    const items = Array.from({ length: 20 }, (_, i) => row(24 - i));
    const next = cursorOf(items[19]);
    invoke.mockResolvedValueOnce(page(items, "book-a", next))
      .mockRejectedValueOnce(new Error("generation changed"))
      .mockResolvedValueOnce(page([]));
    render(<ProjectAnnotationPendingHistory projectId="book-a"/>);
    open();
    expect(await screen.findByText("第 1 页 · 20 条")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "更早一页" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("本页没有待核对记录。")).toBeNull();
    expect(invoke.mock.calls[1]).toEqual(["novel_pending_annotation_history", { projectId: "book-a", cursor: next }]);
    fireEvent.click(screen.getByRole("button", { name: "刷新首页" }));
    expect(await screen.findByText("本页没有待核对记录。")).toBeTruthy();
    expect(invoke.mock.calls[2]).toEqual(["novel_pending_annotation_history", { projectId: "book-a", cursor: null }]);
  });

  it("does not show delayed records from a previously selected book", async () => {
    let finish!: (page: ProjectAnnotationHistoryPage) => void;
    invoke.mockImplementationOnce(() => new Promise<ProjectAnnotationHistoryPage>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(page([], "book-b"));
    const view = render(<ProjectAnnotationPendingHistory projectId="book-a"/>);
    open();
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    view.rerender(<ProjectAnnotationPendingHistory projectId="book-b"/>);
    expect(screen.queryByRole("region", { name: "本书只读待核对记录" })).toBeNull();
    open();
    await screen.findByText("本页没有待核对记录。");
    await act(async () => { finish(page([row(1)])); });
    expect(screen.queryByText(row(1).requestId)).toBeNull();
    expect(invoke.mock.calls[1]).toEqual(["novel_pending_annotation_history", { projectId: "book-b", cursor: null }]);
  });
});
