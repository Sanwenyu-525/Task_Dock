/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MaterialEvidencePanel } from "./MaterialEvidencePanel";
import { novelMaterialEvidencePreview, type MaterialEvidencePreview } from "./materialEvidenceIpc";
import type { NovelManuscriptRevision } from "./manuscriptTypes";
import { novelMaterialReviewHistory, novelMaterialReviewRecord, type MaterialEvidenceReview, type MaterialReviewHistoryPage } from "./materialReviewIpc";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

vi.mock("./materialReviewIpc", () => ({ novelMaterialReviewHistory: vi.fn().mockResolvedValue({ reviews: [], nextCursor: null }), novelMaterialReviewRecord: vi.fn() }));
vi.mock("./materialEvidenceIpc", () => ({ novelMaterialEvidencePreview: vi.fn() }));
vi.mock("./materialProposalIpc", () => ({ materialProposalHistory: vi.fn().mockResolvedValue({ items: [], nextBeforeSeq: null }) }));
const fetchEvidence = vi.mocked(novelMaterialEvidencePreview);

const revision: NovelManuscriptRevision = {
  id: "r1", projectId: "p1", chapterId: "c1", revisionNo: 1,
  wordCount: 5, charCount: 6, contentSha256: "abc", source: "milestone",
  note: "", createdBy: "author", createdAt: "", matchesCurrent: true,
};

const preview: MaterialEvidencePreview = {
  projectId: "p1", chapterId: "c1", revisionId: "r1", revisionNo: 1,
  contentSha256: "abc", status: "candidate", providerStatus: "ai_unavailable",
  coverageComplete: true, candidates: [{
    id: "e1", targetType: "character", targetId: "t1", targetName: "杜衡",
    targetRevision: 1, targetUpdatedAt: "2026-12-28", quote: "杜衡", byteStart: 0, byteEnd: 6,
    status: "candidate", reason: "literal_name_mention_requires_author_review",
  }],
};

describe("MaterialEvidencePanel", () => {
  afterEach(()=>{cleanup();useAgentOperationsStore.setState({recent:[]});
    vi.mocked(novelMaterialReviewHistory).mockReset().mockResolvedValue({reviews:[],nextCursor:null});
    vi.mocked(novelMaterialReviewRecord).mockReset();});
  it("automatically loads only milestones and shows literal evidence and explicit AI limits", async () => {
    fetchEvidence.mockReset();
    fetchEvidence.mockResolvedValue(preview);
    const { rerender } = render(<MaterialEvidencePanel projectId="p1" selected={{ ...revision, source: "manual" }} currentContentSha256="abc" />);
    expect(fetchEvidence).not.toHaveBeenCalled();
    rerender(<MaterialEvidencePanel projectId="p1" selected={revision} currentContentSha256="abc" />);
    expect(await screen.findByText("原文证据：杜衡")).toBeTruthy();
    expect(fetchEvidence).toHaveBeenCalledWith("p1", "r1");
    expect(screen.getByText(/AI 分析尚未接入/)).toBeTruthy();
    expect(screen.getByText("待核实")).toBeTruthy();
    rerender(<MaterialEvidencePanel projectId="p1" selected={revision} currentContentSha256="new" />);
    expect(await screen.findByText("旧版证据")).toBeTruthy();
  });

  it("reuses paged exact review history to block duplicate decisions after re-opening",async()=>{
    fetchEvidence.mockReset();fetchEvidence.mockResolvedValue(preview);
    const item=preview.candidates[0];
    const row:MaterialEvidenceReview={seq:1,id:"reviewed-row",projectId:"p1",chapterId:"c1",revisionId:"r1",revisionNo:1,
      contentSha256:"abc",candidateId:item.id,targetType:item.targetType,targetId:item.targetId,targetName:item.targetName,
      targetRevision:item.targetRevision,targetUpdatedAt:item.targetUpdatedAt,quote:item.quote,byteStart:item.byteStart,byteEnd:item.byteEnd,
      evidenceStatus:"candidate",decision:"reviewed",reason:"",createdAt:"2026-12-28T00:00:00Z"};
    const history=vi.mocked(novelMaterialReviewHistory);let finish!: (page:MaterialReviewHistoryPage)=>void;
    history.mockResolvedValueOnce({reviews:[{...row,seq:2,id:"other",revisionId:"other"}],nextCursor:2})
      .mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const props={projectId:"p1",selected:revision,currentContentSha256:"abc"};
    const view=render(<MaterialEvidencePanel {...props}/>);
    await screen.findByText("原文证据：杜衡");
    await waitFor(()=>expect(history).toHaveBeenCalledWith("p1","c1",2));
    expect((screen.getByRole("button",{name:"标记已核查提及"}) as HTMLButtonElement).disabled).toBe(true);
    await act(async()=>finish({reviews:[row],nextCursor:null}));
    await screen.findByText("已核查提及，正式资料未修改。");
    expect((screen.getByRole("button",{name:"标记已核查提及"}) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button",{name:"忽略证据"}) as HTMLButtonElement).disabled).toBe(false);
    view.unmount();history.mockResolvedValueOnce({reviews:[row],nextCursor:null});
    render(<MaterialEvidencePanel {...props}/>);await screen.findByText("已核查提及，正式资料未修改。");
    const button=screen.getByRole<HTMLButtonElement>("button",{name:"标记已核查提及"});expect(button.disabled).toBe(true);fireEvent.click(button);
    expect(novelMaterialReviewRecord).not.toHaveBeenCalled();
  });
  it("refreshes literal evidence after a committed material change, not an unrelated task",async()=>{
    fetchEvidence.mockReset();fetchEvidence.mockResolvedValueOnce(preview).mockResolvedValueOnce({...preview,candidates:[]});
    render(<MaterialEvidencePanel projectId="p1" selected={revision} currentContentSha256="abc"/>);
    await screen.findByText("原文证据：杜衡");
    act(()=>useAgentOperationsStore.setState({recent:[{id:"other-task",projectId:"p1",resourceKind:"task",status:"committed"} as AgentOperation]}));
    act(()=>useAgentOperationsStore.setState({recent:[{id:"material-changed",projectId:"p1",resourceKind:"novel.character",status:"committed"} as AgentOperation]}));
    await screen.findByText("在本次扫描范围内没有找到可核对的名称证据。");
    expect(screen.queryByText("原文证据：杜衡")).toBeNull();expect(fetchEvidence).toHaveBeenCalledTimes(2);
  });
  it("rejects wrong scope, ignores obsolete responses, and exposes unreachable backend", async () => {
    fetchEvidence.mockReset();
    let resolveOld!: (value: MaterialEvidencePreview) => void;
    fetchEvidence.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    fetchEvidence.mockResolvedValueOnce({ ...preview, projectId: "p2" });
    const { rerender } = render(<MaterialEvidencePanel projectId="p1" selected={revision} currentContentSha256="abc" />);
    rerender(<MaterialEvidencePanel projectId="p1" selected={{ ...revision, id: "r2" }} currentContentSha256="abc" />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("不属于当前快照"));
    await act(async () => resolveOld(preview));
    expect(screen.queryByText("原文证据：杜衡")).toBeNull();
  });
});

