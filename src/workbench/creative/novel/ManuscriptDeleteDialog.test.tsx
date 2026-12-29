/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ManuscriptDeleteDialog } from "./ManuscriptDeleteDialog";
import type { ManuscriptActionPreview } from "./manuscriptIpc";
import { revisionFixture } from "./revisionCliFixtures";

afterEach(cleanup);

function preview(canDelete = true): ManuscriptActionPreview {
  return { projectId: "p1", target: revisionFixture(), previewHash: "preview",
    chapter: { id: "ch1", revision: 1, historyRevision: 2, contentSha256: "hash" },
    impact: { canDelete, canRestore: true, reviewLocationsMayChange: 0, reviewReferencesCleared: 1,
      exportReferencesRetained: 2, pendingBetaFeedbackBlocked: canDelete ? 0 : 1 },
    betaReadBindings: [{ id: "feedback", title: "开篇转折太快", roundId: "round", exportId: "export",
      reader: "读者甲", chapterId: "ch1", chapterTitle: "交付时首章", issueId: canDelete ? "issue" : null,
      blocksDelete: !canDelete }],
  };
}

it("受保护快照列出真实反馈、读者与原章名，并只提供保留操作", () => {
  const onConfirm = vi.fn(), onCancel = vi.fn();
  render(<ManuscriptDeleteDialog preview={preview(false)} busy={false} onConfirm={onConfirm} onCancel={onCancel} />);
  expect(screen.getByRole("dialog", { name: "暂时不能删除这个快照" })).toBeTruthy();
  expect(screen.getByText(/仍被 1 条待转换的章级试读反馈引用/)).toBeTruthy();
  expect(screen.getByText("开篇转折太快 · 读者甲 · 交付时首章")).toBeTruthy();
  expect(screen.getByText(/先在「出版与交付」的试读反馈中/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "删除快照" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保留快照" }));
  expect(onCancel).toHaveBeenCalledOnce();expect(onConfirm).not.toHaveBeenCalled();
});

it("已转换反馈允许删除，同时说明交付清单和原反馈的保留范围", () => {
  const onConfirm = vi.fn();
  render(<ManuscriptDeleteDialog preview={preview()} busy={false} onConfirm={onConfirm} onCancel={vi.fn()} />);
  expect(screen.getByRole("dialog").querySelector(".ui-confirm-detail p")).toBeNull();
  expect(screen.getByText(/解除 1 条审校引用/)).toBeTruthy();
  expect(screen.getByText(/关联 2 批交付，交付清单保留原版本编号与摘要/)).toBeTruthy();
  expect(screen.getByText(/关联 1 条试读反馈，原反馈及已转换问题的来源会保留/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "删除快照" }));
  expect(onConfirm).toHaveBeenCalledOnce();
});

it("兼容未返回新关联字段的旧预览响应", () => {
  const old = preview();delete old.betaReadBindings;delete old.impact.exportReferencesRetained;
  render(<ManuscriptDeleteDialog preview={old} busy={false} onConfirm={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getByRole("button", { name: "删除快照" })).toBeTruthy();
  expect(screen.queryByText(/关联.*批交付/)).toBeNull();
});

it("最新快照受保护时说明保留基线，不能误报为试读反馈阻断", () => {
  const latest = preview(false);latest.betaReadBindings = [];latest.impact.pendingBetaFeedbackBlocked = 0;
  render(<ManuscriptDeleteDialog preview={latest} busy={false} onConfirm={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getByText(/是本章最新快照，需要保留作为正文对照基线/)).toBeTruthy();
  expect(screen.queryByText(/先在「出版与交付」/)).toBeNull();
});

it("采纳建议原稿保护不可绕过，损坏不冒充可恢复快照", () => {
  const protectedPreview = preview(false); protectedPreview.betaReadBindings = [];
  protectedPreview.impact.pendingBetaFeedbackBlocked = 0; protectedPreview.impact.annotationApplyProtected = true;
  protectedPreview.integrityValid = false;
  const onConfirm = vi.fn();
  render(<ManuscriptDeleteDialog preview={protectedPreview} busy={false} onConfirm={onConfirm} onCancel={vi.fn()} />);
  expect(screen.getByText(/已采纳批注修改建议的原稿保护快照/)).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("暂不可恢复");
  expect(screen.queryByText(/是本章最新快照/)).toBeNull();
  expect(screen.queryByRole("button", { name: "删除快照" })).toBeNull();
  expect(onConfirm).not.toHaveBeenCalled();
});

it("从受保护反馈直接定位原交付与反馈 ID，并先关闭删除弹窗", () => {
  const navigateTo = vi.fn(), onCancel = vi.fn();
  render(<ManuscriptDeleteDialog preview={preview(false)} busy={false} onConfirm={vi.fn()} onCancel={onCancel} navigateTo={navigateTo} />);
  fireEvent.click(screen.getByRole("button", { name: "开篇转折太快" }));
  expect(onCancel).toHaveBeenCalledOnce();
  expect(navigateTo).toHaveBeenCalledWith({ moduleId: "publish", exportId: "export", betaReadFeedbackId: "feedback" });
  expect(onCancel.mock.invocationCallOrder[0]).toBeLessThan(navigateTo.mock.invocationCallOrder[0]);
});

it.each([
  [false, /章节合并记录引用的快照/],
  [true, /所属章节已并入其他章节/],
] as const)("合章保护列明真实原因，不误报最新基线；退役章=%s", (retiredChapter, reason) => {
  const value = preview(false);
  value.impact.mergeHistoryProtected = true;
  value.impact.retiredChapter = retiredChapter;
  const onConfirm = vi.fn();
  render(<ManuscriptDeleteDialog preview={value} busy={false} onConfirm={onConfirm} onCancel={vi.fn()} />);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.queryByText(/是本章最新快照/)).toBeNull();
  expect(screen.getByText(/处理反馈不会解除合章历史保护/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "删除快照" })).toBeNull();
  expect(onConfirm).not.toHaveBeenCalled();
});
