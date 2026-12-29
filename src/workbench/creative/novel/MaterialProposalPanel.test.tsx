/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MaterialProposalPanel } from "./MaterialProposalPanel";
import { creativeInvoke } from "../ipc";
import { copyText } from "../../../lib/clipboard";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import type { NovelManuscriptRevision } from "./manuscriptTypes";
import type { AnalysisPackage, MaterialProposalHistory, MaterialProposalImport, MaterialProposalReview,
  ReturnedProposal } from "./materialProposalIpc";

vi.mock("../ipc", () => ({ creativeInvoke: vi.fn() }));
vi.mock("../../../lib/clipboard", () => ({ copyText: vi.fn() }));
const invoke = vi.mocked(creativeInvoke);
const copy = vi.mocked(copyText);
const hash = "a".repeat(64);
const packageId = "b".repeat(64);
const candidateId = "c".repeat(64);
const payloadHash = "d".repeat(64);
const operationId = "00000000-0000-4000-8000-000000000001";
const at = "2026-12-28T00:00:00Z";
const proposal: ReturnedProposal = { kind: "person_state", target: { mode: "unbound" },
  title: "杜衡状态", explanation: "可能出现疲劳", quote: "杜衡", byteStart: 0, byteEnd: 6 };
function fixture(id: string) {
  const selected: NovelManuscriptRevision = { id: "revision", projectId: id, chapterId: "chapter", revisionNo: 2,
    source: "milestone", contentSha256: hash, note: "", createdAt: at, createdBy: "author", wordCount: 2, charCount: 2, matchesCurrent: true };
  const source = { projectId: id, chapterId: selected.chapterId, revisionId: selected.id, revisionNo: 2, contentSha256: hash };
  const pack: AnalysisPackage = { schemaVersion: 1, packageId, source, body: "杜衡", targets: [],
    catalogComplete: true, providerStatus: "ai_unavailable" };
  const raw = JSON.stringify({ schemaVersion: 1, packageId, source, proposals: [proposal] });
  const receipt: MaterialProposalImport = { seq: 1, id: operationId, source, packageId, payloadSha256: payloadHash,
    receivedAt: at, candidates: [{ id: candidateId, proposal, provenance: "external_import_unverified" }], stale: false };
  const review: MaterialProposalReview = { id: operationId, importId: receipt.id, projectId: id, chapterId: "chapter",
    candidateId, decision: "accepted_proposal", reason: "", createdAt: at };
  const props = { projectId: id, selected, currentContentSha256: hash, archived: false };
  const history = (reviews: MaterialProposalReview[] = []): MaterialProposalHistory => ({
    items: [{ imported: receipt, reviews }], nextBeforeSeq: null,
  });
  return { props, pack, raw, receipt, review, history };
}
const empty = { items: [], nextBeforeSeq: null };
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
function openImport(raw: string) {
  fireEvent.click(button("导入分析结果"));
  fireEvent.change(screen.getByLabelText("外部结果 JSON"), { target: { value: raw } });
  fireEvent.click(button("保存建议"));
}

describe("material semantic proposal workflow", () => {
  beforeEach(() => {
    invoke.mockReset(); copy.mockReset(); copy.mockResolvedValue(true);
    useAgentOperationsStore.setState({recent:[]});
    vi.stubGlobal("crypto", { randomUUID: vi.fn().mockReturnValue(operationId) });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); useAgentOperationsStore.setState({recent:[]}); });

  it("does not fetch or copy the milestone body until the explicit package action", async () => {
    const f = fixture("copy");
    invoke.mockImplementation(async command => command === "novel_material_proposal_package" ? f.pack : empty);
    render(<MaterialProposalPanel {...f.props} />);
    await screen.findByText("暂无资料分析建议。");
    expect(invoke.mock.calls).toEqual([["novel_material_proposal_history", { projectId: "copy", chapterId: "chapter", beforeSeq: null }]]);
    expect(copy).not.toHaveBeenCalled();
    fireEvent.click(button("复制分析包"));
    await screen.findByText("已复制分析包及返回格式。");
    expect(invoke).toHaveBeenLastCalledWith("novel_material_proposal_package", { projectId: "copy", chapterId: "chapter", revisionId: "revision" });
    expect(copy).toHaveBeenCalledOnce();
    const copied = copy.mock.calls[0][0];
    const [instructions, packageJson] = copied.split("\n\n分析包 JSON：\n");
    expect(packageJson).toBe(JSON.stringify(f.pack, null, 2));
    expect(JSON.parse(packageJson)).toEqual(f.pack);
    expect(instructions).toContain("UTF-8 字节偏移");
    expect(instructions).toContain("不得编造 ID");
    expect(instructions).toContain("不修改正式资料");
    expect(instructions).toContain("event/person_state/foreshadow");
    expect(instructions).toContain("packageId 与 source 完整照抄");
    expect(screen.getByText("AI 服务未接入")).toBeTruthy();
  });

  it("rejects foreign copy scope and ignores a late package after a revision switch", async () => {
    const f = fixture("copy-scope");
    let resolvePackage!: (value: AnalysisPackage) => void;
    invoke.mockImplementation(async command => command === "novel_material_proposal_package" ?
      new Promise(resolve => { resolvePackage = resolve; }) : empty);
    const view = render(<MaterialProposalPanel {...f.props} />);
    await screen.findByText("暂无资料分析建议。");
    fireEvent.click(button("复制分析包"));
    view.rerender(<MaterialProposalPanel {...fixture("other").props} />);
    await act(async () => resolvePackage(f.pack));
    expect(copy).not.toHaveBeenCalled();
    invoke.mockImplementation(async command => command === "novel_material_proposal_package" ? f.pack : empty);
    fireEvent.click(button("复制分析包"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(copy).not.toHaveBeenCalled();
  });

  it("imports the exact untrusted JSON, then reviews the exact stored proposal only once", async () => {
    const f = fixture("import");
    let imported = false; let reviewed = false;
    invoke.mockImplementation(async command => {
      if (command === "novel_material_proposal_import") { imported = true; return f.receipt; }
      if (command === "novel_material_proposal_review") { reviewed = true; return f.review; }
      return imported ? f.history(reviewed ? [f.review] : []) : empty;
    });
    render(<MaterialProposalPanel {...f.props} />);
    await screen.findByText("暂无资料分析建议。"); openImport(f.raw);
    expect(await screen.findByText("杜衡状态")).toBeTruthy();
    expect(screen.getByText("外部未验证")).toBeTruthy();
    expect(screen.getByText("已载入 1 条建议")).toBeTruthy();
    expect(screen.getByRole("list", { name: "资料建议历史" }).tabIndex).toBe(0);
    expect(invoke).toHaveBeenCalledWith("novel_material_proposal_import", { projectId: "import", chapterId: "chapter",
      revisionId: "revision", operationId, rawJson: f.raw });
    const accept = button("接受建议"); fireEvent.click(accept); fireEvent.click(accept);
    expect((await screen.findByText(/已接受建议/)).getAttribute("data-tone")).toBe("success");
    expect(invoke.mock.calls.filter(([command]) => command === "novel_material_proposal_review")).toEqual([
      ["novel_material_proposal_review", { projectId: "import", chapterId: "chapter", importId: operationId,
        candidateId, operationId, decision: "accepted_proposal", reason: "" }],
    ]);
    expect(screen.getByText("已记录审查，正式资料未修改。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "接受建议" })).toBeNull();
  });

  it("blocks oversized UTF-8 import and hides new writes for stale/nonmilestone/archived sources", async () => {
    const f = fixture("stale");
    invoke.mockResolvedValue(empty);
    const view = render(<MaterialProposalPanel {...f.props} />);
    await screen.findByText("暂无资料分析建议。"); openImport("字".repeat(22000));
    expect(await screen.findByText("结果超过 64 KiB，无法导入。")).toBeTruthy();
    expect(invoke.mock.calls.some(([c]) => c === "novel_material_proposal_import")).toBe(false);
    view.rerender(<MaterialProposalPanel {...f.props} currentContentSha256="different" />);
    expect(screen.queryByRole("button", { name: "复制分析包" })).toBeNull();
    view.rerender(<MaterialProposalPanel {...f.props} selected={{ ...f.props.selected, source: "manual" }} />);
    expect(screen.queryByRole("button", { name: "导入分析结果" })).toBeNull();
    view.rerender(<MaterialProposalPanel {...f.props} archived />);
    expect(screen.queryByRole("button", { name: "复制分析包" })).toBeNull();
  });

  it("same milestone manuscript/permission change keeps pasted JSON read-only and discards a late copy request", async () => {
    const f=fixture("preserve-json");let resolvePackage!: (pack:AnalysisPackage)=>void;
    invoke.mockImplementation(async command=>command==="novel_material_proposal_package"
      ? new Promise(resolve=>{resolvePackage=resolve;}) : empty);
    const view=render(<MaterialProposalPanel {...f.props}/>);
    await screen.findByText("暂无资料分析建议。");fireEvent.click(button("导入分析结果"));
    fireEvent.change(screen.getByLabelText("外部结果 JSON"),{target:{value:f.raw}});
    fireEvent.click(button("复制分析包"));
    view.rerender(<MaterialProposalPanel {...f.props} currentContentSha256="changed"/>);
    await act(async()=>resolvePackage(f.pack));
    const text=screen.getByLabelText("外部结果 JSON") as HTMLTextAreaElement;
    expect(text.value).toBe(f.raw);expect(text.readOnly).toBe(true);
    expect(button("保存建议").disabled).toBe(true);expect(copy).not.toHaveBeenCalled();
    fireEvent.click(button("保存建议"));
    expect(invoke.mock.calls.some(([c])=>c==="novel_material_proposal_import")).toBe(false);
    view.rerender(<MaterialProposalPanel {...f.props}/>);
    expect((screen.getByLabelText("外部结果 JSON") as HTMLTextAreaElement).value).toBe(f.raw);
  });
  it("revalidates proposal history after committed target change while retaining unfinished import", async () => {
    const f=fixture("material-refresh");
    let changed=false;
    invoke.mockImplementation(async()=>changed ? {items:[{imported:{...f.receipt,stale:true},reviews:[]}],nextBeforeSeq:null} : f.history());
    render(<MaterialProposalPanel {...f.props}/>);
    await screen.findByText("杜衡状态");expect(button("接受建议").disabled).toBe(false);
    fireEvent.click(button("导入分析结果"));fireEvent.change(screen.getByLabelText("外部结果 JSON"),{target:{value:f.raw}});
    changed=true;
    act(()=>useAgentOperationsStore.setState({recent:[{id:"target-change",projectId:f.props.projectId,resourceKind:"novel.character",status:"committed"} as AgentOperation]}));
    await screen.findByText("历史建议");expect(button("接受建议").disabled).toBe(true);
    expect((screen.getByLabelText("外部结果 JSON") as HTMLTextAreaElement).value).toBe(f.raw);
  });
  it("a definitive replay conflict does not prove the original unknown import was not committed", async () => {
    const f=fixture("unknown-restore");let present=false, attempts=0;
    invoke.mockImplementation(async command=>{
      if(command==="novel_material_proposal_import"){
        if(++attempts===1)throw new Error("lost");
        throw {code:"CONFLICT",message:"备份恢复尚未结束"};
      }
      return present?f.history():empty;
    });
    render(<MaterialProposalPanel {...f.props}/>);await screen.findByText("暂无资料分析建议。");openImport(f.raw);
    await screen.findByText("操作结果待核对，不能确定是否已记录。");fireEvent.click(button("重试原操作"));
    await screen.findByText("原操作结果仍待核对，请查看历史记录。");
    await waitFor(()=>expect(button("核对记录").disabled).toBe(false));expect(button("导入分析结果").disabled).toBe(true);
    present=true;fireEvent.click(button("核对记录"));await screen.findByText("已核对原操作记录。");
    const writes=invoke.mock.calls.filter(([c])=>c==="novel_material_proposal_import");
    expect(writes).toHaveLength(2);expect(writes[0]).toEqual(writes[1]);expect(screen.queryByText(/未找到记录不代表未提交/)).toBeNull();
  });
  it("lost import response holds exact operation across reopen; absence is not proof; matching history settles", async () => {
    const f = fixture("lost-import"); let present = false;
    invoke.mockImplementation(async command => {
      if (command === "novel_material_proposal_import") throw Error("lost");
      return present ? f.history() : empty;
    });
    const view = render(<MaterialProposalPanel {...f.props} />);
    await screen.findByText("暂无资料分析建议。"); openImport(f.raw);
    await screen.findByText("操作结果待核对，不能确定是否已记录。");
    view.unmount();
    render(<MaterialProposalPanel {...f.props} />);
    await screen.findByText("暂无资料分析建议。");
    expect(button("导入分析结果").disabled).toBe(true);
    fireEvent.click(button("核对记录"));
    await waitFor(() => expect(button("核对记录").disabled).toBe(false));
    expect(screen.getByText(/未找到记录不代表未提交/)).toBeTruthy();
    present = true; fireEvent.click(button("核对记录"));
    await screen.findByText("已核对原操作记录。");
    expect(screen.queryByText(/未找到记录不代表未提交/)).toBeNull();
    expect(invoke.mock.calls.filter(([c]) => c === "novel_material_proposal_import")).toHaveLength(1);
  });

  it("malformed review reply remains unknown and manual replay uses the exact original operation", async () => {
    const f = fixture("unknown-review"); let attempts = 0; let reviewed = false;
    invoke.mockImplementation(async command => {
      if (command === "novel_material_proposal_review") {
        attempts++; if (attempts === 1) return { ...f.review, candidateId: "wrong" };
        reviewed = true; return f.review;
      }
      return f.history(reviewed ? [f.review] : []);
    });
    render(<MaterialProposalPanel {...f.props} />);
    await screen.findByText("杜衡状态"); fireEvent.click(button("接受建议"));
    await screen.findByText("操作结果待核对，不能确定是否已记录。");
    expect(button("忽略建议").disabled).toBe(true);
    fireEvent.click(button("重试原操作"));
    await screen.findByText(/已接受建议/);
    const operations = invoke.mock.calls.filter(([c]) => c === "novel_material_proposal_review");
    expect(operations).toHaveLength(2);
    expect(operations[0]).toEqual(operations[1]);
  });

  it("history has exact project/chapter scope, descending cursor, and stale dismissal only", async () => {
    const f = fixture("history");
    const stale = { ...f.receipt, seq: 3, stale: true };
    invoke.mockImplementation(async (command, args) => {
      if (command === "novel_material_proposal_history" && args?.beforeSeq === 3) {
        return { items: [{ imported: { ...f.receipt, id: "older", seq: 2 }, reviews: [] }], nextBeforeSeq: null };
      }
      return { items: [{ imported: stale, reviews: [] }], nextBeforeSeq: 3 };
    });
    const view = render(<MaterialProposalPanel {...f.props} />);
    await screen.findByText("历史建议");
    expect(button("接受建议").disabled).toBe(true);
    expect(button("忽略建议").disabled).toBe(false);
    fireEvent.click(button("查看更多建议"));
    await waitFor(() => expect(screen.getAllByText("杜衡状态")).toHaveLength(2));
    expect(invoke).toHaveBeenCalledWith("novel_material_proposal_history", { projectId: "history", chapterId: "chapter", beforeSeq: 3 });
    view.rerender(<MaterialProposalPanel {...f.props} archived />);
    await screen.findByText("历史建议");
    expect(button("忽略建议").disabled).toBe(true);
    view.rerender(<MaterialProposalPanel {...fixture("foreign").props} />);
    await screen.findByText("建议记录读取失败。", { exact: false });
    expect(screen.queryByText("杜衡状态")).toBeNull();
  });
});
