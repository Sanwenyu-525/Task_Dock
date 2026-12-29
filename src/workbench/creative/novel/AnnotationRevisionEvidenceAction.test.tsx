/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnotationRevisionEvidenceAction, type AnnotationRevisionEvidence } from "./AnnotationRevisionEvidenceAction";
import { novelAnnotationKindVersion, type AnnotationRow } from "./annotationIpc";
import { creativeInvoke } from "../ipc";
import { copyText } from "../../../lib/clipboard";

import {resetJournalFixture} from "./annotationPendingHistory.testFixtures";
vi.mock("./novelPendingOperations",async()=>(await import("./annotationPendingHistory.testFixtures")).annotationTestJournal);
beforeEach(resetJournalFixture);
vi.mock("./annotationIpc", ()=>({ novelAnnotationKindVersion: vi.fn() }));
const capability = vi.mocked(novelAnnotationKindVersion);
vi.mock("../ipc", () => ({ creativeInvoke: vi.fn() }));
vi.mock("../../../lib/clipboard", () => ({ copyText: vi.fn() }));
const invokeMock = vi.mocked(creativeInvoke);
const copyMock = vi.mocked(copyText);
const row: AnnotationRow = {
  entity: "novel_annotation", id: "a", rev: 3, deleted: false, updated_at: 1,
  fields: {
    projectId: "p", chapterId: "c", paragraphIndex: 0, excerpt: "杜衡", note: "修改动作", kind: "annotation",
    anchorHash: "a".repeat(64), chapterHash: "b".repeat(64), timestamp: 1,
  },
};
const evidence: AnnotationRevisionEvidence = {
  packageId: "package", projectId: "p", chapterId: "c", annotationId: "a", annotationRevision: 3,
  chapterRevision: 2, chapterSha256: "b".repeat(64), paragraphIndex: 0, quote: "杜衡", note: "修改动作",
  byteStart: 0, byteEnd: 6, providerStatus: "external_agent_manual",
};

// Legacy means absent kind, not an explicit annotation inferred from nonempty text.
function nonExplicit(kind: "legacy" | "unknown" | "excerpt", source: AnnotationRow = row): AnnotationRow {
  const fields = { ...source.fields };
  if (kind === "legacy") { delete fields.kind; return { ...source, fields }; }
  return { ...source, fields: { ...fields, kind: kind === "unknown" ? "future_kind" : "excerpt" } } as unknown as AnnotationRow;
}

describe("annotation revision evidence copy", () => {
  beforeEach(() => {
    capability.mockReset();capability.mockResolvedValue(2);invokeMock.mockReset();
    copyMock.mockReset();
    copyMock.mockResolvedValue(true);
    vi.stubGlobal("crypto", { subtle: { digest: vi.fn().mockResolvedValue(new Uint8Array(32).buffer) } });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("copies only after verifying exact scoped evidence, never sends or writes", async () => {
    invokeMock.mockResolvedValue(evidence);
    render(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    fireEvent.click(screen.getByRole("button", { name: "复制 AI 修改建议包" }));
    await screen.findByText(/已复制，可交给你授权的 AI/);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith("novel_annotation_revision_evidence", {
      projectId: "p", chapterId: "c", annotationId: "a", expectedAnnotationRevision: 3,
      editorChapterSha256: "0".repeat(64),
    });
    expect(copyMock).toHaveBeenCalledOnce();
    expect(copyMock.mock.calls[0][0]).toContain("不直接写入正文");
    expect(copyMock.mock.calls[0][0]).toContain('"packageId": "package"');
    expect(copyMock.mock.calls[0][0]).toContain('taskdock novel chapter annotations --project-id "p" --chapter-id "c" --json');
    expect(copyMock.mock.calls[0][0]).toContain('annotationId、annotationRevision 和 packageId 完全匹配、quality 为 verified_current');
    expect(copyMock.mock.calls[0][0]).toContain('分页未读取完整时不得推断记录不存在');
    expect(copyMock.mock.calls[0][0]).toContain('「导入外部修改建议」');
    expect(JSON.parse(copyMock.mock.calls[0][0].split("\n\n").at(-1)!)).toEqual(evidence);
  });

  it("blocks unproved annotations and discards obsolete responses", async () => {
    const noProof = { ...row, fields: { ...row.fields, chapterHash: null } };
    const { rerender } = render(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={noProof} draft="杜衡" />);
    expect((screen.getByRole("button", { name: "复制 AI 修改建议包" }) as HTMLButtonElement).disabled).toBe(true);
    expect(invokeMock).not.toHaveBeenCalled();
    let answer!: (value: AnnotationRevisionEvidence) => void;
    invokeMock.mockImplementationOnce(() => new Promise((resolve) => { answer = (value) => resolve(value as never); }));
    rerender(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    fireEvent.click(screen.getByRole("button", { name: "复制 AI 修改建议包" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledOnce());
    rerender(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={row} draft="正文已更改" />);
    await act(async () => answer(evidence));
    expect(copyMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/已复制/)).toBeNull();
  });

  it.each([false,true])("收起批注后晚回的 AI 包不能再写剪贴板（重展开：%s）", async reopen => {
    vi.spyOn(document,"hasFocus").mockReturnValue(false);
    let resolve!: (data: AnnotationRevisionEvidence) => void;
    invokeMock.mockImplementationOnce(() => new Promise(done => {resolve = data => done(data as never);}));
    const view = (visible:boolean) => <AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" visible={visible}/>;
    const {rerender} = render(view(true));
    fireEvent.click(screen.getByRole("button",{name:"复制 AI 修改建议包"}));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("novel_annotation_revision_evidence", expect.anything()));
    rerender(view(false));
    if (reopen) rerender(view(true));
    await act(async () => resolve(evidence));
    expect(copyMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/已复制，可交给/)).toBeNull();
    if (reopen) {
      invokeMock.mockResolvedValueOnce(evidence);
      fireEvent.click(screen.getByRole("button",{name:"复制 AI 修改建议包"}));
      await screen.findByText(/已复制，可交给/);
      expect(copyMock).toHaveBeenCalledOnce();
    }
  });

  it("wrong scope or a failed clipboard operation does not claim success", async () => {
    invokeMock.mockResolvedValueOnce({ ...evidence, annotationRevision: 99 });
    invokeMock.mockResolvedValueOnce(evidence);
    render(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    fireEvent.click(screen.getByRole("button", { name: "复制 AI 修改建议包" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(copyMock).not.toHaveBeenCalled();
    copyMock.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "复制 AI 修改建议包" }));
    expect(await screen.findByText(/剪贴板写入失败/)).toBeTruthy();
    expect(screen.queryByText(/已复制/)).toBeNull();
  });
  it.each(["legacy", "unknown", "excerpt"] as const)("blocks all new modification actions for %s even with nonempty thoughts and fingerprints", kind => {
    render(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={nonExplicit(kind)} draft="杜衡" />);
    for (const name of ["复制 AI 修改建议包", "建立 Agent 修改交接", "导入外部修改建议"]) {
      const action = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(action.disabled).toBe(true);
      fireEvent.click(action);
    }
    expect(invokeMock).not.toHaveBeenCalled();
    expect(copyMock).not.toHaveBeenCalled();
    expect(screen.getByText(kind === "excerpt" ? "摘录仅作创作参考，不生成修改建议包。" : "记录类型未确认，不能生成新的 AI 修改建议包。")).toBeTruthy();
  });
  it("a kind change invalidates an in-flight package even when row revision and manuscript remain the same", async () => {
    let finish!: (value: AnnotationRevisionEvidence) => void;
    invokeMock.mockImplementationOnce(() => new Promise(resolve => { finish = value => resolve(value as never); }));
    const view = render(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    fireEvent.click(screen.getByRole("button", { name: "复制 AI 修改建议包" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledOnce());
    view.rerender(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={nonExplicit("excerpt")} draft="杜衡" />);
    view.rerender(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    await act(async () => finish(evidence));
    expect(copyMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/已复制，可交给/)).toBeNull();
  });

  it.each([false,undefined])("does not enable typed fresh actions without positive parent capability (%s)", supported=>{
    render(<AnnotationRevisionEvidenceAction kindCapability={supported} projectId="p" chapterId="c" row={row} draft="杜衡"/>);
    for(const name of ["复制 AI 修改建议包","建立 Agent 修改交接","导入外部修改建议"]) {
      expect((screen.getByRole("button",{name}) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByRole("button",{name}));
    }
    expect(capability).not.toHaveBeenCalled();expect(invokeMock).not.toHaveBeenCalled();expect(copyMock).not.toHaveBeenCalled();
  });
  it.each([null,1])("rechecks real kind capability before copying even with a previously supported typed record (%s)",async version=>{
    capability.mockResolvedValueOnce(version);
    render(<AnnotationRevisionEvidenceAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡"/>);
    fireEvent.click(screen.getByRole("button",{name:"复制 AI 修改建议包"}));
    await screen.findByText(/运行版本未核实批注修改能力，请刷新后重试/);
    expect(capability).toHaveBeenCalledOnce();expect(invokeMock).not.toHaveBeenCalled();expect(copyMock).not.toHaveBeenCalled();
  });

});
