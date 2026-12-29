/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MaterialReviewAction } from "./MaterialReviewAction";
import { MaterialReviewHistory } from "./MaterialReviewHistory";
import type { MaterialEvidenceCandidate, MaterialEvidencePreview } from "./materialEvidenceIpc";
import { novelMaterialReviewHistory, novelMaterialReviewRecord, type MaterialEvidenceReview, type MaterialReviewInput } from "./materialReviewIpc";

vi.mock("./materialReviewIpc", () => ({ novelMaterialReviewHistory: vi.fn(), novelMaterialReviewRecord: vi.fn() }));
const historyMock = vi.mocked(novelMaterialReviewHistory);
const writeMock = vi.mocked(novelMaterialReviewRecord);

const item: MaterialEvidenceCandidate = {
  id: "candidate-1", targetType: "character", targetId: "t", targetName: "杜衡",
  targetRevision: 2, targetUpdatedAt: "2026-12-28", quote: "杜衡", byteStart: 6, byteEnd: 12,
  status: "candidate", reason: "literal_name_mention_requires_author_review",
};
const preview: MaterialEvidencePreview = {
  projectId: "p", chapterId: "c", revisionId: "r", revisionNo: 1, contentSha256: "abc",
  status: "candidate", providerStatus: "ai_unavailable", coverageComplete: true, candidates: [item],
};
function receipt(input: MaterialReviewInput, seq = 1, quote = item.quote): MaterialEvidenceReview {
  return {
    seq, id: input.operationId, projectId: input.projectId, chapterId: input.chapterId,
    revisionId: input.revisionId, revisionNo: 1, contentSha256: input.expectedContentSha256,
    candidateId: input.candidateId, targetType: item.targetType, targetId: item.targetId, targetName: item.targetName,
    targetRevision: input.expectedTargetRevision, targetUpdatedAt: item.targetUpdatedAt,
    quote, byteStart: item.byteStart, byteEnd: item.byteEnd, evidenceStatus: "candidate",
    decision: input.decision, reason: input.reason, createdAt: "2026-12-28T00:00:00Z",
  };
}
const receiptInput: MaterialReviewInput = {
  operationId: "historical", projectId: "p", chapterId: "c", revisionId: "deleted",
  expectedContentSha256: "abc", candidateId: item.id, expectedTargetRevision: 2,
  decision: "reviewed", reason: "",
};

describe("material human review receipt UI", () => {
  beforeEach(() => {
    historyMock.mockReset(); writeMock.mockReset();
    vi.stubGlobal("crypto", { randomUUID: vi.fn().mockReturnValue("00000000-0000-4000-8000-000000000001") });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("an unknown response retries the exact frozen operation, never the opposite decision", async () => {
    writeMock.mockRejectedValueOnce(new Error("response lost"));
    writeMock.mockImplementationOnce(async input => receipt(input));
    const onRecorded = vi.fn();
    render(<MaterialReviewAction preview={preview} item={item} stale={false} archived={false} onRecorded={onRecorded} />);
    fireEvent.click(screen.getByRole("button", { name: "标记已核查提及" }));
    const retry = await screen.findByRole("button", { name: "重试核查记录" });
    expect((screen.getByRole("button", { name: "忽略证据" }) as HTMLButtonElement).disabled).toBe(true);
    expect(onRecorded).not.toHaveBeenCalled();
    fireEvent.click(retry);
    expect(await screen.findByText("已核查提及，正式资料未修改。")).toBeTruthy();
    expect(writeMock).toHaveBeenCalledTimes(2);
    expect(writeMock.mock.calls[1][0]).toEqual(writeMock.mock.calls[0][0]);
    expect(writeMock.mock.calls[0][0]).toMatchObject({
      projectId:"p", chapterId:"c", revisionId:"r", expectedContentSha256:"abc",
      candidateId:item.id, expectedTargetRevision:2, decision:"reviewed",
    });
    expect(onRecorded).toHaveBeenCalledOnce();
  });

  it("a lost review is settled by its exact persisted history, not another decision with matching text",async()=>{
    const candidate={...item,id:"history-readback"};
    const props={preview,item:candidate,stale:false,archived:false,onRecorded:vi.fn()};
    writeMock.mockRejectedValue(new Error("lost"));
    const view=render(<MaterialReviewAction {...props}/>);
    fireEvent.click(screen.getByRole("button",{name:"标记已核查提及"}));
    await screen.findByRole("button",{name:"重试核查记录"});
    const saved=receipt(writeMock.mock.calls[0][0]);
    view.rerender(<MaterialReviewAction {...props} historyRows={[{...saved,id:"not-the-operation"}]}/>);
    expect(screen.getByRole("button",{name:"重试核查记录"})).toBeTruthy();
    view.rerender(<MaterialReviewAction {...props} historyRows={[saved]}/>);
    await screen.findByText("已核查提及，正式资料未修改。");
    expect(screen.queryByRole("button",{name:"重试核查记录"})).toBeNull();
    expect(writeMock).toHaveBeenCalledTimes(1);
  });
  it("archive/ambiguous/stale cannot be marked reviewed", () => {
    const ambiguous = { ...item, id: "candidate-2", status: "unknown" as const };
    const { rerender } = render(<MaterialReviewAction preview={preview} item={ambiguous} stale={false} archived={false} onRecorded={vi.fn()} />);
    expect((screen.getByRole("button", { name: "标记已核查提及" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "忽略证据" }) as HTMLButtonElement).disabled).toBe(false);
    rerender(<MaterialReviewAction preview={preview} item={item} stale archived={false} onRecorded={vi.fn()} />);
    expect((screen.getByRole("button", { name: "标记已核查提及" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<MaterialReviewAction preview={preview} item={item} stale={false} archived onRecorded={vi.fn()} />);
    expect((screen.getByRole("button", { name: "忽略证据" }) as HTMLButtonElement).disabled).toBe(true);
    expect(writeMock).not.toHaveBeenCalled();
  });

  it("page history keeps weak deleted-revision evidence and never merges another project", async () => {
    historyMock.mockResolvedValueOnce({ reviews:[receipt(receiptInput, 9)], nextCursor:9 });
    historyMock.mockResolvedValueOnce({ reviews:[receipt({...receiptInput, operationId:"older"}, 8, "早期原文")], nextCursor:null });
    const { rerender } = render(<MaterialReviewHistory projectId="p" chapterId="c" refresh={0} />);
    expect(await screen.findByText("历史原文：杜衡")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name:"查看更多历史" }));
    expect(await screen.findByText("历史原文：早期原文")).toBeTruthy();
    expect(historyMock).toHaveBeenLastCalledWith("p","c",9);

    let resolveOld!: (value: Awaited<ReturnType<typeof novelMaterialReviewHistory>>) => void;
    historyMock.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    historyMock.mockResolvedValueOnce({reviews:[],nextCursor:null});
    rerender(<MaterialReviewHistory projectId="p" chapterId="c" refresh={1} />);
    await waitFor(() => expect(historyMock).toHaveBeenLastCalledWith("p","c",null));
    rerender(<MaterialReviewHistory projectId="different" chapterId="c" refresh={1} />);
    expect(await screen.findByText("暂无证据审查记录。")).toBeTruthy();
    await act(async () => resolveOld({ reviews:[receipt(receiptInput,9)], nextCursor:null }));
    expect(screen.queryByText("历史原文：杜衡")).toBeNull();
  });
});

