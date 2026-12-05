/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useReviewActions } from "./useReviewActions";
import { emptyIssueDraft, emptyRoundDraft } from "./revisionsReview";
import { round, props, snapshotOf } from "./reviewCliFixtures";
const api = vi.hoisted(() => ({ novelReviewIssueDelete: vi.fn(), novelReviewIssueSave: vi.fn(), novelReviewRoundDelete: vi.fn(), novelReviewRoundSave: vi.fn() }));
vi.mock("./ipc", () => api);
afterEach(cleanup);
it("失效作用域的旧保存处理器不能改写新会话的校验状态", async () => {
  const current = { value: true };
  const setRoundErrors = vi.fn(), setIssueErrors = vi.fn();
  const data = { snapshot: snapshotOf([round], []), chapters: [], scenes: [], volumes: [], loading: false,
    loadError: null, auxError: null, epoch: 0, current: () => current.value, load: vi.fn().mockResolvedValue(undefined) };
  const { result } = renderHook(() => useReviewActions({ projectId: "p1", archived: false, onNotice: props().onNotice,
    data, roundDraft: emptyRoundDraft(), issueDraft: emptyIssueDraft(""), roundBase: null, issueBase: null,
    roundDeleteTarget: null, issueDeleteTarget: null, onDeletePreview: vi.fn(), setRoundErrors, setIssueErrors,
    onRoundSaved: vi.fn(), onIssueSaved: vi.fn(), onRoundDeleted: vi.fn(), onIssueDeleted: vi.fn() }));
  const old = result.current; current.value = false;
  await act(async () => { await old.saveRound(); await old.saveIssue(); });
  expect(setRoundErrors).not.toHaveBeenCalled(); expect(setIssueErrors).not.toHaveBeenCalled();
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled(); expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
});
