/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ManuscriptAnnotations, captureAnnotation, inspectAnnotationSelection, retainAnnotationCapture, annotationLocation, verifiedAnnotationMarks } from "./ManuscriptAnnotations";
import { createHash, webcrypto } from "node:crypto";
import { novelAnnotationKindVersion, novelAnnotationList, novelAnnotationWrite, type AnnotationRow } from "./annotationIpc";
import { copyText } from "../../../lib/clipboard";
import { creativeInvoke } from "../ipc";
import type { AnnotationApplyHandler, AnnotationApplyReceiptHandler } from "./annotationRevisionApplyIpc";

vi.mock("../ipc", () => ({ creativeInvoke: vi.fn() }));
vi.mock("../../../lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("./annotationIpc", () => ({
  novelAnnotationKindVersion: vi.fn(), novelAnnotationList: vi.fn(), novelAnnotationWrite: vi.fn(),
}));
vi.mock("../../../components/ui", () => ({
  Dialog: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <div role="dialog">{children}{footer}</div>,
  EmptyState: ({ title }: { title: string }) => <p>{title}</p>,
}));
const list = vi.mocked(novelAnnotationList), write = vi.mocked(novelAnnotationWrite), kindVersion = vi.mocked(novelAnnotationKindVersion);
const props = { projectId: "p", chapterId: "c", chapterTitle: "测试章节", draft: "first\n\nsecond", capture: null, readOnly: false, onClose: vi.fn() };
const row: AnnotationRow = { entity: "novel_annotation", id: "row", rev: 5, deleted: false, updated_at: 1,
  fields: { projectId: "p", chapterId: "c", paragraphIndex: 1, excerpt: "second", note: "phone note", anchorHash: null, chapterHash: null, timestamp: 123, kind: "annotation" } };
beforeEach(() => { kindVersion.mockResolvedValue(2); vi.mocked(copyText).mockResolvedValue(true); });
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("本章批注双端入口", () => {
  it("选段与手机段落索引相同；空行不计数，禁止跨段", () => {
    const input = document.createElement("textarea");
    input.value = "first\n\nsecond";
    input.setSelectionRange(7,13);
    expect(captureAnnotation(input)).toEqual({ manuscript: input.value, paragraphIndex: 1, excerpt: "second" });
    input.setSelectionRange(0,13);
    expect(captureAnnotation(input)).toBeNull();
  });
  it("exact paragraph offset, CRLF, repeated quote and stale hash safety", () => {
    const hash = "a".repeat(64);
    const scoped = { ...row, fields: { ...row.fields, chapterHash: hash } };
    expect(annotationLocation("first\r\n\r\n  second!", hash, scoped)).toEqual({ start: 9, end: 15, text: "second" });
    expect(annotationLocation("first\n\nsecond second", hash, scoped)).toBeNull();
    expect(annotationLocation("first\n\nsecond", "other", scoped)).toBeNull();
    expect(annotationLocation("first\n\nsecond", null, scoped)).toBeNull();
  });
  it("raw lone CR ambiguity veto matches the backend; exact normalized LF proof locates desktop paragraph", () => {
    const raw="开场\r甲 乙\n甲　\t乙", normalized=raw.replace(/\r\n?/g,"\n");
    const rawHash=createHash("sha256").update(raw).digest("hex"), normalizedHash=createHash("sha256").update(normalized).digest("hex");
    const fields={...row.fields,paragraphIndex:1,excerpt:"甲 乙",chapterHash:rawHash};
    expect(annotationLocation(raw,rawHash,{...row,fields},normalizedHash)).toBeNull();
    expect(annotationLocation(raw,rawHash,{...row,fields:{...fields,chapterHash:normalizedHash}},normalizedHash)).toEqual({start:3,end:6,text:"甲 乙"});
    expect(annotationLocation(raw,rawHash,{...row,fields:{...fields,chapterHash:"stale"}},normalizedHash)).toBeNull();
    const distinct="开场\r甲 乙\n另一段";
    const distinctHash=createHash("sha256").update(distinct).digest("hex");
    expect(annotationLocation(distinct,distinctHash,{...row,fields:{...fields,chapterHash:distinctHash}})).toEqual({start:3,end:6,text:"甲 乙"});
    const common="开场\r\n甲 乙\r尾声",commonHash=createHash("sha256").update(common).digest("hex");
    expect(annotationLocation(common,commonHash,{...row,fields:{...fields,chapterHash:commonHash}})).toEqual({start:3,end:6,text:"甲 乙"});
    const whitespace="\ufeff\n\u0085\n目标",hash=createHash("sha256").update(whitespace).digest("hex");
    expect(annotationLocation(whitespace,hash,{...row,fields:{...fields,excerpt:"目标",chapterHash:hash}})).toEqual({start:4,end:6,text:"目标"});
  });
  it("right inspector maps selected text and only locates exact uniquely anchored rows, without opening a dialog", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const hash = createHash("sha256").update(props.draft).digest("hex");
    const anchored = { ...row, fields: { ...row.fields, chapterHash: hash } };
    const stale = { ...row, id: "stale", fields: { ...row.fields, note: "stale note", chapterHash: "b".repeat(64) } };
    list.mockResolvedValue([anchored, stale]);
    const locate = vi.fn();
    const selected = { manuscript: props.draft, paragraphIndex: 1, excerpt: "second" };
    const view = render(<ManuscriptAnnotations {...props} capture={selected} onLocate={locate} />);
    expect(await screen.findByRole("region", { name: "本章批注" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("当前选段对应 1 条批注")).toBeTruthy();
    const locateButton = (await screen.findAllByRole<HTMLButtonElement>("button", { name: "定位原文" })).find(button => !button.disabled)!;
    expect(locateButton).toBeTruthy();
    expect(locateButton.closest("li")?.getAttribute("data-annotation-match")).toBe("true");
    fireEvent.click(locateButton);
    expect(locate).toHaveBeenCalledWith({ start: 7, end: 13, text: "second" }, props.draft);
    const staleRow = screen.getByText("stale note").closest("li")!;
    expect(staleRow.getAttribute("data-annotation-match")).toBe("false");
    expect(within(staleRow).getByText("原文未定位 · 待核对").closest('[role="status"]')?.querySelector('svg')?.getAttribute("aria-hidden")).toBe("true");
    expect((within(staleRow).getByRole("button", { name: "定位原文" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(staleRow).getByRole("button", { name: "编辑" }).classList.contains("ghost")).toBe(false);
    expect(within(staleRow).getByRole("button", { name: "删除" }).classList.contains("danger-ghost")).toBe(true);
    view.rerender(<ManuscriptAnnotations {...props} draft="first\n\nsecond revised" capture={selected} onLocate={locate} />);
    await waitFor(() => expect(screen.getAllByRole<HTMLButtonElement>("button", { name: "定位原文" }).every(button => button.disabled)).toBe(true));
    expect(screen.queryByText("当前选段对应 1 条批注")).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
  it("AI 修改仅展开所选行，保留已填写的建议而不创建模态层", async () => {
    const proof = { anchorHash: "a".repeat(64), chapterHash: "b".repeat(64) };
    list.mockResolvedValue([{ ...row, fields: { ...row.fields, ...proof } },
      { ...row, id: "second", fields: { ...row.fields, ...proof, note: "second note" } }]);
    render(<ManuscriptAnnotations {...props} />);
    const firstRow = (await screen.findByText("phone note")).closest("li")!;
    const secondRow = screen.getByText("second note").closest("li")!;
    const first = within(firstRow).getByRole("button", { name: "AI 修改" });
    const second = within(secondRow).getByRole("button", { name: "AI 修改" });
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "复制 AI 修改建议包" })).toBeNull();
    fireEvent.click(first);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(within(firstRow).getByRole("button", { name: "复制 AI 修改建议包" })).toBeTruthy();
    fireEvent.click(within(firstRow).getByRole("button", { name: "导入外部修改建议" }));
    fireEvent.change(within(firstRow).getByRole("textbox", { name: "外部修改建议 JSON" }), { target: { value: "未提交建议" } });
    fireEvent.click(second);
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("textbox", { name: "外部修改建议 JSON" })).toBeNull();
    expect(within(secondRow).getByRole("button", { name: "复制 AI 修改建议包" })).toBeTruthy();
    fireEvent.click(first);
    expect((within(firstRow).getByRole("textbox", { name: "外部修改建议 JSON" }) as HTMLTextAreaElement).value).toBe("未提交建议");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
  it("only an explicit provided author handler receives the scoped checked suggestion; hiding inspector invalidates adoption", async () => {
    vi.stubGlobal("crypto", webcrypto);
    vi.spyOn(document,"hidden","get").mockReturnValue(false);
    vi.spyOn(document,"hasFocus").mockReturnValue(false); // no background response polling in this manual fixture
    const annotationId="00000000-0000-4000-8000-000000000031";
    const hash=createHash("sha256").update(props.draft).digest("hex");
    const anchored={...row,id:annotationId,fields:{...row.fields,chapterHash:hash,anchorHash:createHash("sha256").update(row.fields.excerpt).digest("hex")}};
    list.mockResolvedValue([anchored]);
    const packageId="a".repeat(64), previewDigest="d".repeat(64);
    const body={packageId,before:"second",after:"second amended",reason:"更清楚的表述"};
    const proposal={...body,projectId:"p",chapterId:"c",annotationId,annotationRevision:5,chapterRevision:2,chapterSha256:hash,byteStart:7,byteEnd:13,status:"external_proposal_needs_author_review"};
    const invoke=vi.mocked(creativeInvoke);
    const generation="e".repeat(64);
    invoke.mockImplementation(async (command, args) => {
      if(command==="novel_annotation_revision_apply_preview")return {proposal,previewDigest} as never;
      if(command==="novel_pending_list")return {protocol:1,scope:(args as {scope:unknown}).scope,generation,items:[],olderCount:0,supportsRetain:true} as never;
      if(command==="novel_pending_prepare"){
        const a=args as {generation:string;action:string;requestId:string;input:unknown};
        return {action:a.action,requestId:a.requestId,input:a.input,digest:"f".repeat(64),generation:a.generation,currentGeneration:true,retained:false} as never;
      }
      return proposal as never;
    });
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"待确认回执"});
    const onCheckApplyReceipt=vi.fn<AnnotationApplyReceiptHandler>().mockResolvedValue({status:"unknown",message:"尚未观察到回执"});
    const view=render(<ManuscriptAnnotations {...props}/>);
    await screen.findByText("phone note");
    fireEvent.click(screen.getByRole("button",{name:"AI 修改"}));
    fireEvent.click(screen.getByRole("button",{name:"导入外部修改建议"}));
    fireEvent.change(screen.getByRole("textbox",{name:"外部修改建议 JSON"}),{target:{value:JSON.stringify(body)}});
    fireEvent.click(screen.getByRole("button",{name:"核对并预览建议"}));await screen.findByText("second amended");
    expect(screen.queryByRole("button",{name:"采纳并保存原稿快照"})).toBeNull();
    view.rerender(<ManuscriptAnnotations {...props} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}/>);
    expect((screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement).value).toBe(JSON.stringify(body));
    fireEvent.click(screen.getByRole("button",{name:"核对并预览建议"}));
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("待确认回执");
    expect(onApply.mock.calls[0][0]).toMatchObject({request:{packageId,previewDigest,preview:{projectId:"p",chapterId:"c",annotationId,expectedAnnotationRevision:5,source:{kind:"manual_import",proposalJson:JSON.stringify(body)}}},capturedDraft:props.draft});
    view.rerender(<ManuscriptAnnotations {...props} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt} visible={false}/>);
    expect(screen.queryByRole("button",{name:"采纳并保存原稿快照"})).toBeNull();
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    expect(screen.queryByRole("button",{name:"核对回执"})).toBeNull();
    view.rerender(<ManuscriptAnnotations {...props} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}/>);
    fireEvent.click(screen.getByRole("button",{name:"核对回执"}));await screen.findByText("尚未观察到回执");
    expect(onCheckApplyReceipt.mock.calls[0][0]).toMatchObject({annotationId,packageId,previewDigest,source:"manual_import"});
    expect(onApply).toHaveBeenCalledTimes(1);expect(write).not.toHaveBeenCalled();expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("只读当前项目和章节批注，归档不可修改", async () => {
    list.mockResolvedValue([row, { ...row, id: "other", fields: { ...row.fields, projectId: "other", note: "other note" } }]);
    render(<ManuscriptAnnotations {...props} readOnly />);
    expect(await screen.findByText("phone note")).toBeTruthy();
    expect(list).toHaveBeenCalledWith("p", "c");
    expect(screen.queryByText("other note")).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });
  it("未知保存结果保留原请求；重试不改变操作 ID 或内容", async () => {
    list.mockResolvedValue([row]);
    write.mockRejectedValueOnce(new Error("lost response"));
    write.mockImplementationOnce(async request => ({ ack: [request.operationId], conflicts: [] }));
    render(<ManuscriptAnnotations {...props} />);
    await screen.findByText("phone note");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByRole("textbox", { name: "批注内容" }), { target: { value: "local edit" } });
    fireEvent.click(screen.getByRole("button", { name: "保存批注" }));
    const retry = await screen.findByRole("button", { name: "重试原请求" });
    await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
    const frozen = write.mock.calls[0][0];
    expect(frozen.baseRevision).toBe(5);
    expect(frozen.fields.kind).toBe("annotation");
    fireEvent.click(retry);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1][0]).toEqual(frozen);
    await waitFor(() => expect(screen.queryByRole("button", { name: "重试原请求" })).toBeNull());
  });
  it("版本冲突保留输入并阻止覆盖另一端", async () => {
    list.mockResolvedValue([row]);
    write.mockImplementationOnce(async request => ({ ack: [], conflicts: [{ op_id: request.operationId, reason: "stale_revision" }] }));
    render(<ManuscriptAnnotations {...props} />);
    await screen.findByText("phone note");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByRole("textbox", { name: "批注内容" }), { target: { value: "mine" } });
    fireEvent.click(screen.getByRole("button", { name: "保存批注" }));
    await screen.findByText(/批注已被另一端修改/);
    expect((screen.getByRole("textbox", { name: "批注内容" }) as HTMLTextAreaElement).value).toBe("mine");
    expect((screen.getByRole("button", { name: "保存批注" }) as HTMLButtonElement).disabled).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("新建批注在原始 CRLF 正文上保存原文指纹并执行真实写入口", async () => {
    list.mockResolvedValue([]);
    write.mockImplementationOnce(async request => ({ ack: [request.operationId], conflicts: [] }));
    const digest = vi.fn(async (_algorithm: string, _bytes: Uint8Array) => {
      // Capture the actual input bytes; return a known digest-shaped fixture.
      return new Uint8Array(32).buffer;
    });
    let generation = 0;
    vi.stubGlobal("crypto", {
      subtle: { digest },
      randomUUID: () => "11111111-1111-4111-8111-" + String(++generation).padStart(12, "0"),
    });
    render(<ManuscriptAnnotations {...props} draft={"first\r\n\r\nsecond"}
      capture={{ manuscript: "first\n\nsecond", paragraphIndex: 1, excerpt: "second" }} />);
    await screen.findByText("本章暂无批注或摘录");
    fireEvent.click(screen.getByRole("button", { name: "新增批注" }));
    const input = await screen.findByRole("textbox", { name: "批注内容" });
    expect(input.getAttribute("aria-required")).toBe("true");
    const save = screen.getByRole("button", { name: "保存批注" });
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toContain("请输入批注内容");
    expect(write).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: " \t\n " } });
    fireEvent.click(save);
    expect(write).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "new note" } });
    fireEvent.click(save);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(digest.mock.calls.map(([, bytes]) => new TextDecoder().decode(bytes))).toContain("first\r\n\r\nsecond");
    expect(write.mock.calls[0][0]).toMatchObject({
      projectId: "p", chapterId: "c", baseRevision: 0, deleted: false,
      fields: { projectId: "p", chapterId: "c", paragraphIndex: 1, excerpt: "second", note: "new note", kind: "annotation",
        anchorHash: "0".repeat(64), chapterHash: "0".repeat(64) },
    });
  });

  it("删除只提交所选批注的真实版本和原作用域", async () => {
    list.mockResolvedValue([row]);
    write.mockImplementationOnce(async request => ({ ack: [request.operationId], conflicts: [] }));
    render(<ManuscriptAnnotations {...props} />);
    await screen.findByText("phone note");
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0][0]).toMatchObject({ projectId: "p", chapterId: "c", id: row.id,
      baseRevision: row.rev, deleted: true, fields: { projectId: "p", chapterId: "c", excerpt: "second", kind: "annotation" } });
  });

  it("切换章节时旧请求迟到不能显示在新章", async () => {
    let resolveOld!: (rows: AnnotationRow[]) => void;
    list.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    list.mockResolvedValueOnce([]);
    const { rerender } = render(<ManuscriptAnnotations key="c" {...props} />);
    await waitFor(() => expect(list).toHaveBeenCalledWith("p", "c"));
    rerender(<ManuscriptAnnotations key="other" {...props} chapterId="other" />);
    await screen.findByText("本章暂无批注或摘录");
    await act(async () => resolveOld([row]));
    expect(screen.queryByText("phone note")).toBeNull();
    expect(list).toHaveBeenCalledWith("p", "other");
  });

});

describe("已采纳批注回执发现（只读）",()=>{
  const id="00000000-0000-4000-8000-000000000031";
  const adoptedRow={...row,id,fields:{...row.fields,note:"原始批注保留"}};
  const onApply=vi.fn<AnnotationApplyHandler>();
  function reply(draft:string,status:"applied_current"|"historical"|"snapshot_unverified"="applied_current",currentAnnotationRevision=5){
    return {projectId:props.projectId,chapterId:props.chapterId,editorChapterSha256:createHash("sha256").update(draft).digest("hex"),truncated:false,
      entries:[{annotationId:id,annotationRevision:5,currentAnnotationRevision,appliedAt:"2026-12-28",status,snapshotAvailable:status!=="snapshot_unverified"}]};
  }
  it("从新挂载发现已采纳版本，原批注不可定位仍保留且不自动关闭",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    list.mockResolvedValue([adoptedRow]);
    vi.mocked(creativeInvoke).mockImplementation(async(cmd)=>{
      if(cmd==="novel_annotation_revision_adoption_list")return reply(props.draft) as never;
      throw new Error("unexpected command");
    });
    const first=render(<ManuscriptAnnotations {...props} onApply={onApply}/>);
    expect(await screen.findByText("已采纳修改")).toBeTruthy();
    expect(screen.getByText("原始批注保留")).toBeTruthy();
    expect(screen.getByText("原文未定位 · 待核对")).toBeTruthy();
    first.unmount();
    render(<ManuscriptAnnotations {...props} onApply={onApply}/>);
    expect(await screen.findByText("已采纳修改")).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });
  it("改稿/批注版本变化、快照未核验、读取失败均不沿用此前采纳状态",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    list.mockResolvedValue([adoptedRow]);
    const invoke=vi.mocked(creativeInvoke);
    invoke.mockResolvedValue(reply(props.draft) as never);
    const view=render(<ManuscriptAnnotations {...props} onApply={onApply}/>);
    expect(await screen.findByText("已采纳修改")).toBeTruthy();
    const revised="different manuscript";
    invoke.mockResolvedValue(reply(revised,"historical",6) as never);
    list.mockResolvedValue([{...adoptedRow,rev:6}]);
    view.rerender(<ManuscriptAnnotations {...props} draft={revised} visible={false} onApply={onApply}/>);
    view.rerender(<ManuscriptAnnotations {...props} draft={revised} visible onApply={onApply}/>);
    expect(await screen.findByText("历史采纳 · 当前版本待核对")).toBeTruthy();
    expect(screen.queryByText("已采纳修改")).toBeNull();
    const missing="snapshot missing";
    invoke.mockResolvedValue({...reply(missing,"snapshot_unverified",6),entries:[
      {...reply(missing,"snapshot_unverified",6).entries[0],annotationRevision:6}
    ]} as never);
    view.rerender(<ManuscriptAnnotations {...props} draft={missing} onApply={onApply}/>);
    expect(await screen.findByText("采纳已记录 · 原稿快照待核对")).toBeTruthy();
    invoke.mockRejectedValue(new Error("read failed"));
    view.rerender(<ManuscriptAnnotations {...props} draft="another revision" onApply={onApply}/>);
    expect(await screen.findByText("采纳记录暂无法核对")).toBeTruthy();
    expect(screen.queryByText("已采纳修改")).toBeNull();
    expect(screen.queryByText("采纳已记录 · 原稿快照待核对")).toBeNull();
    expect(screen.getByText("原始批注保留")).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });
});

describe("真实已保存标记的作用域和原文指纹", () => {
  const bodyHash=createHash("sha256").update(props.draft).digest("hex");
  const quoteHash=createHash("sha256").update(row.fields.excerpt).digest("hex");
  const verified={...row,fields:{...row.fields,chapterHash:bodyHash,anchorHash:quoteHash}};
  it("只映射真实同章唯一证据，拒绝旧版本、错作用域、无效引用与删除",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    const excerpt={...verified,id:"excerpt",fields:{...verified.fields,note:"想法仍是摘录",kind:"excerpt"}};
    const {kind: _oldKind,...legacyFields}=verified.fields;
    const legacy={...verified,id:"legacy",fields:legacyFields};
    const unknown={...verified,id:"unknown",fields:{...verified.fields,kind:"future-kind"}};
    const stale={...verified,id:"stale",fields:{...verified.fields,chapterHash:"b".repeat(64)}};
    const invalid={...verified,id:"bad",fields:{...verified.fields,anchorHash:"a".repeat(64)}};
    const foreign={...verified,id:"foreign",fields:{...verified.fields,projectId:"other"}};
    const deleted={...verified,id:"deleted",deleted:true};
    expect(await verifiedAnnotationMarks("p","c",props.draft,bodyHash,[verified,excerpt,legacy,unknown,stale,invalid,foreign,deleted])).toEqual([
      {start:7,end:13,kind:"annotation"},{start:7,end:13,kind:"excerpt"},{start:7,end:13,kind:"legacy"},
    ]);
    expect(await verifiedAnnotationMarks("p","c",props.draft+" changed",bodyHash,[verified])).toEqual([]);
    const repeated="first\n\nsecond second",repeatedHash=createHash("sha256").update(repeated).digest("hex");
    expect(await verifiedAnnotationMarks("p","c",repeated,repeatedHash,[{...verified,fields:{...verified.fields,chapterHash:repeatedHash}}])).toEqual([]);
  });
  it("保存标记不误标原始 lone CR 的跨客户端同文本歧义；LF 证明可核验",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    const raw="开场\r甲 乙\n甲　\t乙", rawHash=createHash("sha256").update(raw).digest("hex"), normalizedHash=createHash("sha256").update(raw.replace(/\r\n?/g,"\n")).digest("hex");
    const fields={...verified.fields,paragraphIndex:1,excerpt:"甲 乙",anchorHash:createHash("sha256").update("甲 乙").digest("hex"),chapterHash:rawHash};
    const ambiguous={...verified,id:"ambiguous",fields};
    expect(await verifiedAnnotationMarks("p","c",raw,rawHash,[ambiguous])).toEqual([]);
    expect(await verifiedAnnotationMarks("p","c",raw,rawHash,[{...ambiguous,fields:{...fields,chapterHash:normalizedHash}}])).toEqual([{start:3,end:6,kind:"annotation"}]);
    expect(await verifiedAnnotationMarks("p","c",raw,normalizedHash,[ambiguous])).toEqual([]);
    list.mockResolvedValue([ambiguous]);const locate=vi.fn();render(<ManuscriptAnnotations {...props} draft={raw} onLocate={locate}/>);
    await screen.findByText("phone note");await waitFor(()=>expect((screen.getByRole("button",{name:"定位原文"}) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText("原文未定位 · 待核对")).toBeTruthy();expect(locate).not.toHaveBeenCalled();expect(write).not.toHaveBeenCalled();
  });
  it("未打开检查器也能从同一次真实列表读取发布已保存标记；正文变化立即清除且无写入",async()=>{
    vi.stubGlobal("crypto",webcrypto);list.mockResolvedValue([verified]);const onSavedMarks=vi.fn();
    const view=render(<ManuscriptAnnotations {...props} visible={false} onSavedMarks={onSavedMarks}/>);
    await waitFor(()=>expect(onSavedMarks).toHaveBeenLastCalledWith(props.draft,[{start:7,end:13,kind:"annotation"}]));
    expect(list).toHaveBeenCalledTimes(1);
    view.rerender(<ManuscriptAnnotations {...props} draft={props.draft+" changed"} visible={false} onSavedMarks={onSavedMarks}/>);
    await waitFor(()=>expect(onSavedMarks).toHaveBeenLastCalledWith(props.draft+" changed",[]));expect(write).not.toHaveBeenCalled();
  });
});

describe("明确保存类型的同一同步协议", () => {
  const capture = { manuscript: props.draft, paragraphIndex: 1, excerpt: "second", intent: "excerpt" as const };
  const anchored = { ...row, fields: { ...row.fields, note: "", kind: "excerpt",
    anchorHash: createHash("sha256").update(row.fields.excerpt).digest("hex"),
    chapterHash: createHash("sha256").update(props.draft).digest("hex") } };
  it("手机同步的明确摘录不重复创建；增加想法后仍保原ID、摘录标签与颜色类型", async () => {
    vi.stubGlobal("crypto", webcrypto);
    list.mockResolvedValue([anchored]);
    render(<ManuscriptAnnotations {...props} capture={capture} onLocate={vi.fn()} />);
    expect(await screen.findByText("当前选段对应 1 条摘录")).toBeTruthy();
    expect(screen.getByText("第 2 段 · 摘录")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "摘录想法（可选）" })).toBeNull();
    expect(screen.queryByRole("button", { name: "AI 修改" })).toBeNull();
    expect((screen.getByRole("button", { name: "新增摘录" }) as HTMLButtonElement).disabled).toBe(true);
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByRole("textbox", { name: "摘录想法（可选）" })).toHaveProperty("value", "");
    fireEvent.change(screen.getByRole("textbox", { name: "摘录想法（可选）" }), {target:{value:"我的想法"}});
    write.mockImplementationOnce(async request => {
      list.mockResolvedValue([{ ...anchored, rev: anchored.rev+1, fields:request.fields }]);
      return { ack: [request.operationId], conflicts: [] };
    });
    fireEvent.click(screen.getByRole("button", { name: "保存摘录" }));
    await screen.findByText("我的想法");
    const label=screen.getByText("第 2 段 · 摘录");
    expect(label.getAttribute("data-kind")).toBe("excerpt");
    expect(write.mock.calls[0][0]).toMatchObject({id:row.id,baseRevision:row.rev,fields:{kind:"excerpt",note:"我的想法"}});
    expect(screen.queryByRole("button", { name: "AI 修改" })).toBeNull();
  });
  it("已有明确批注不能保存空白意见或静默改成摘录；编辑内容仍按原kind和CAS", async () => {
    vi.stubGlobal("crypto", webcrypto);
    list.mockResolvedValue([row]);
    write.mockImplementationOnce(async request => {
      list.mockResolvedValue([{ ...row, rev: row.rev + 1, fields: request.fields }]);
      return { ack: [request.operationId], conflicts: [] };
    });
    render(<ManuscriptAnnotations {...props} />);
    await screen.findByText("phone note");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const note = screen.getByRole("textbox", { name: "批注内容" });
    expect(note.getAttribute("aria-required")).toBe("true");
    fireEvent.change(note, {target:{value:""}});
    fireEvent.click(screen.getByRole("button", {name:"保存批注"}));
    expect((await screen.findByRole("alert")).textContent).toContain("请输入批注内容");
    expect(write).not.toHaveBeenCalled();
    fireEvent.change(note, {target:{value:"新的明确修改意见"}});
    fireEvent.click(screen.getByRole("button", {name:"保存批注"}));
    await screen.findByText("新的明确修改意见");
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatchObject({id:row.id,baseRevision:row.rev,fields:{kind:"annotation",note:"新的明确修改意见"}});
    expect(screen.getByText("第 2 段 · 批注").getAttribute("data-kind")).toBe("annotation");
  });
  it("新建 desktop lone CR 摘录绑定实际 LF textarea 指纹，而非产生歧义的原始指纹",async()=>{
    vi.stubGlobal("crypto",webcrypto);list.mockResolvedValue([]);
    const raw="开场\r甲 乙\n甲　\t乙", normalized=raw.replace(/\r\n?/g,"\n");
    const expected=createHash("sha256").update(normalized).digest("hex");
    write.mockImplementationOnce(async request=>({ack:[request.operationId],conflicts:[]}));
    render(<ManuscriptAnnotations {...props} draft={raw} capture={{manuscript:normalized,paragraphIndex:1,excerpt:"甲 乙",intent:"excerpt"}}/>);
    const save=await screen.findByRole("button",{name:"保存摘录"});expect(write).not.toHaveBeenCalled();fireEvent.click(save);
    await waitFor(()=>expect(write).toHaveBeenCalledTimes(1));expect(write.mock.calls[0][0].fields.chapterHash).toBe(expected);
    expect(write.mock.calls[0][0].fields.anchorHash).toBe(createHash("sha256").update("甲 乙").digest("hex"));
  });
  it("显式选区批注进入同一检查器表单，但没有自动写入", async () => {
    vi.stubGlobal("crypto", webcrypto);
    list.mockResolvedValue([]);
    render(<ManuscriptAnnotations {...props} capture={{...capture,intent:"annotation"}} />);
    const note=await screen.findByRole("textbox",{name:"批注内容"});
    expect(note).toHaveProperty("value","");
    expect(note.getAttribute("aria-required")).toBe("true");
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"保存批注"}));
    expect((await screen.findByRole("alert")).textContent).toContain("请输入批注内容");
    expect(write).not.toHaveBeenCalled();
  });
  it("摘录原请求失联后重试同一 UUID、哈希和空想法，确认前不假装成功", async () => {
    vi.stubGlobal("crypto", webcrypto);
    list.mockResolvedValue([]);
    write.mockRejectedValueOnce(new Error("回应丢失"));
    write.mockImplementationOnce(async request => {
      list.mockResolvedValue([{ ...anchored, id: request.id, rev: 1, fields: request.fields }]);
      return { ack: [request.operationId], conflicts: [] };
    });
    render(<ManuscriptAnnotations {...props} capture={capture} />);
    const save=await screen.findByRole("button",{name:"保存摘录"});
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(save);
    const retry=await screen.findByRole("button",{name:"重试原请求"});
    await waitFor(()=>expect((retry as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText("第 2 段 · 摘录")).toBeNull();
    const original=write.mock.calls[0][0];
    expect(original.fields.note).toBe("");
    expect(original.fields.kind).toBe("excerpt");
    fireEvent.click(retry);
    await screen.findByText("第 2 段 · 摘录");
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0]).toEqual(original);
  });
  it("批注编辑过程中正文发生变化，即使摘句还在也不提交原选区",async()=>{
    vi.stubGlobal("crypto",webcrypto); list.mockResolvedValue([]);
    const selected={...capture,intent:"annotation" as const};
    const view=render(<ManuscriptAnnotations {...props} capture={selected}/>);
    const note=await screen.findByRole("textbox",{name:"批注内容"});
    fireEvent.change(note,{target:{value:"保留我的意见"}});
    view.rerender(<ManuscriptAnnotations {...props} draft={"new paragraph\n"+props.draft} capture={selected}/>);
    fireEvent.click(screen.getByRole("button",{name:"保存批注"}));
    expect((await screen.findByRole("alert")).textContent).toContain("正文已改变");
    expect(note).toHaveProperty("value","保留我的意见");expect(write).not.toHaveBeenCalled();
  });
  it("原文变化时保留摘录输入并拒绝旧指纹写入", async () => {
    vi.stubGlobal("crypto", webcrypto);
    list.mockResolvedValue([]);
    const v=render(<ManuscriptAnnotations {...props} capture={capture} />);
    const note=await screen.findByRole("textbox",{name:"摘录想法（可选）"});
    fireEvent.change(note,{target:{value:"保留输入"}});
    v.rerender(<ManuscriptAnnotations {...props} draft={props.draft+" changed"} capture={capture} />);
    fireEvent.click(screen.getByRole("button",{name:"保存摘录"}));
    expect((await screen.findByRole("alert")).textContent).toContain("正文已改变");
    expect(screen.getByRole("textbox",{name:"摘录想法（可选）"})).toHaveProperty("value","保留输入");
    expect(write).not.toHaveBeenCalled();
  });
  it("归档仅查看同步摘录，不打开新表单或修改", async () => {
    vi.stubGlobal("crypto", webcrypto);
    list.mockResolvedValue([anchored]);
    render(<ManuscriptAnnotations {...props} capture={capture} readOnly />);
    await screen.findByText("第 2 段 · 摘录");
    expect(screen.queryByRole("textbox",{name:"摘录想法（可选）"})).toBeNull();
    expect(screen.queryByRole("button",{name:"新增摘录"})).toBeNull();
    expect(screen.queryByRole("button",{name:"编辑"})).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
});

it("历史缺type保留推断标记且不能新AI；确认类型无预选，明确选择后同ID同CAS转正", async () => {
  vi.stubGlobal("crypto",webcrypto);
  const {kind: _kind,...fields}=row.fields;
  const historical={...row,fields};
  list.mockResolvedValue([historical]);
  write.mockImplementationOnce(async request => {
    list.mockResolvedValue([{...historical,rev:historical.rev+1,fields:request.fields}]);
    return {ack:[request.operationId],conflicts:[]};
  });
  render(<ManuscriptAnnotations {...props}/>);
  const label=await screen.findByText("第 2 段 · 批注");
  expect(label.getAttribute("data-kind")).toBe("legacy");
  expect(screen.getByText("历史推断 · 类型待确认")).toBeTruthy();
  expect(screen.queryByRole("button",{name:"AI 修改"})).toBeNull();
  expect(screen.getByRole("button",{name:"历史修改回执"}).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button",{name:"复制 AI 修改建议包"})).toBeNull();
  expect(creativeInvoke).not.toHaveBeenCalled();
  expect(screen.queryByRole("button",{name:"编辑"})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"确认类型"}));
  const group=screen.getByRole("radiogroup",{name:"确认记录类型"});
  const annotation=within(group).getByRole("radio",{name:"批注"});
  const excerpt=within(group).getByRole("radio",{name:"摘录"});
  expect(annotation.getAttribute("aria-checked")).toBe("false");
  expect(excerpt.getAttribute("aria-checked")).toBe("false");
  expect(annotation.getAttribute("tabindex")).toBe("0");
  expect(screen.getByRole<HTMLButtonElement>("button",{name:"确认类型并保存"}).disabled).toBe(true);
  fireEvent.click(excerpt);
  expect(screen.getByRole("textbox",{name:"摘录想法（可选）"})).toHaveProperty("value","phone note");
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"保存摘录"}));
  const newLabel=await screen.findByText("第 2 段 · 摘录");
  expect(newLabel.getAttribute("data-kind")).toBe("excerpt");
  expect(screen.getByText("phone note")).toBeTruthy();
  expect(write.mock.calls[0][0]).toMatchObject({id:historical.id,baseRevision:historical.rev,fields:{kind:"excerpt",note:"phone note"}});
  expect(screen.queryByText("历史推断 · 类型待确认")).toBeNull();
  expect(screen.queryByRole("button",{name:"AI 修改"})).toBeNull();
  expect(screen.getByRole("button",{name:"历史修改回执"}).getAttribute("aria-expanded")).toBe("false");
});

it("未来未知kind保留原文和备注但只读，实际复制不发送任何写请求", async () => {
  const unknown={...row,fields:{...row.fields,kind:"future-kind"}};
  list.mockResolvedValue([unknown]);
  render(<ManuscriptAnnotations {...props}/>);
  const label=await screen.findByText("第 2 段 · 类型未知");
  expect(label.getAttribute("data-kind")).toBe("unknown");
  expect(screen.getByText("phone note")).toBeTruthy();
  expect(screen.queryByRole("button",{name:"确认类型"})).toBeNull();
  expect(screen.queryByRole("button",{name:"编辑"})).toBeNull();
  expect(screen.queryByRole("button",{name:"删除"})).toBeNull();
  expect(screen.queryByRole("button",{name:"AI 修改"})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"复制原文"}));
  await screen.findByText("已复制原文");
  expect(copyText).toHaveBeenCalledWith("second");
  expect(write).not.toHaveBeenCalled();
});

it.each([null,1,3,"2"] as const)("旧或未知kind能力(%s)保留明确摘录输入，禁止默降级为8键；核实2后才能提交", async capability => {
  vi.stubGlobal("crypto",webcrypto);
  kindVersion.mockResolvedValueOnce(capability as unknown as number | null);
  list.mockResolvedValue([]);
  write.mockImplementationOnce(async request => {
    list.mockResolvedValue([{...row,id:request.id,rev:1,fields:request.fields}]);
    return {ack:[request.operationId],conflicts:[]};
  });
  render(<ManuscriptAnnotations {...props} capture={{manuscript:props.draft,paragraphIndex:1,excerpt:"second",intent:"excerpt"}}/>);
  const note=await screen.findByRole("textbox",{name:"摘录想法（可选）"});
  await screen.findByText(/运行版本未核实批注类型支持/);
  fireEvent.change(note,{target:{value:"保留的想法"}});
  const save=screen.getByRole<HTMLButtonElement>("button",{name:"保存摘录"});
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  expect(write).not.toHaveBeenCalled();
  expect(note).toHaveProperty("value","保留的想法");
  fireEvent.click(screen.getByRole("button",{name:"刷新批注"}));
  await waitFor(()=>expect(save.disabled).toBe(false));
  fireEvent.click(save);
  await screen.findByText("第 2 段 · 摘录");
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][0].fields).toMatchObject({kind:"excerpt",note:"保留的想法"});
});

it("写前实际能力从2失效：不发送、不制造未确认写回执，原输入和kind仍保留", async () => {
  vi.stubGlobal("crypto",webcrypto);
  kindVersion.mockResolvedValueOnce(2).mockRejectedValueOnce(new Error("runtime changed"));
  list.mockResolvedValue([]);
  render(<ManuscriptAnnotations {...props} capture={{manuscript:props.draft,paragraphIndex:1,excerpt:"second",intent:"excerpt"}}/>);
  const note=await screen.findByRole("textbox",{name:"摘录想法（可选）"});
  fireEvent.change(note,{target:{value:"核验前的本机输入"}});
  const save=screen.getByRole<HTMLButtonElement>("button",{name:"保存摘录"});
  await waitFor(()=>expect(save.disabled).toBe(false));
  fireEvent.click(save);
  await screen.findByText(/本次操作未发送/);
  expect(kindVersion).toHaveBeenCalledTimes(2);
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByRole("button",{name:"重试原请求"})).toBeNull();
  expect(note).toHaveProperty("value","核验前的本机输入");
  expect(save.disabled).toBe(true);
});

it.each(["annotation", "excerpt"] as const)("新建%s实际能力查询在途，作者继续改正文后不发送旧选区、不建pending", async intent => {
  vi.stubGlobal("crypto",webcrypto);
  let resolveVersion!: (version: number) => void;
  kindVersion.mockResolvedValueOnce(2).mockImplementationOnce(() => new Promise(resolve => { resolveVersion = resolve; }));
  list.mockResolvedValue([]);
  const capture={manuscript:props.draft,paragraphIndex:1,excerpt:"second",intent};
  const view=render(<ManuscriptAnnotations {...props} capture={capture}/>);
  const name=intent==="excerpt"?"摘录想法（可选）":"批注内容";
  const label=intent==="excerpt"?"保存摘录":"保存批注";
  const note=await screen.findByRole("textbox",{name});
  fireEvent.change(note,{target:{value:"等待期间保留的输入"}});
  const save=screen.getByRole<HTMLButtonElement>("button",{name:label});
  await waitFor(()=>expect(save.disabled).toBe(false));
  fireEvent.click(save);
  await waitFor(()=>expect(kindVersion).toHaveBeenCalledTimes(2));
  view.rerender(<ManuscriptAnnotations {...props} capture={capture} draft={"新增一段\n"+props.draft}/>);
  await act(async()=>{resolveVersion(2);});
  expect(await screen.findByText(/正文或选段已改变，本次操作未发送/)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByRole("button",{name:"重试原请求"})).toBeNull();
  expect(screen.getByRole("textbox",{name})).toHaveProperty("value","等待期间保留的输入");
});

it("正文未变但能力查询期间原选段A→B→A，旧创建意图不能被相同文本重新激活", async () => {
  vi.stubGlobal("crypto",webcrypto);
  let resolveVersion!: (version: number) => void;
  kindVersion.mockResolvedValueOnce(2).mockImplementationOnce(() => new Promise(resolve => { resolveVersion = resolve; }));
  list.mockResolvedValue([]);
  const original={manuscript:props.draft,paragraphIndex:1,excerpt:"second",intent:"excerpt" as const};
  const other={...original,paragraphIndex:0,excerpt:"first"};
  const view=render(<ManuscriptAnnotations {...props} capture={original}/>);
  const note=await screen.findByRole("textbox",{name:"摘录想法（可选）"});
  fireEvent.change(note,{target:{value:"原摘录想法"}});
  fireEvent.click(screen.getByRole("button",{name:"保存摘录"}));
  await waitFor(()=>expect(kindVersion).toHaveBeenCalledTimes(2));
  view.rerender(<ManuscriptAnnotations {...props} capture={other}/>);
  view.rerender(<ManuscriptAnnotations {...props} capture={original}/>);
  await act(async()=>{resolveVersion(2);});
  expect(await screen.findByText(/正文或选段已改变，本次操作未发送/)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByRole("button",{name:"重试原请求"})).toBeNull();
  expect(screen.getByRole("textbox",{name:"摘录想法（可选）"})).toHaveProperty("value","原摘录想法");
});

it("新建typed原请求已真正发送且未知，随后正文和选段改变仍只精确重试冻结请求", async () => {
  vi.stubGlobal("crypto",webcrypto);
  list.mockResolvedValue([]);
  write.mockRejectedValueOnce(new Error("首次写回包丢失"));
  write.mockImplementationOnce(async request=>({ack:[request.operationId],conflicts:[]}));
  const capture={manuscript:props.draft,paragraphIndex:1,excerpt:"second",intent:"excerpt" as const};
  const view=render(<ManuscriptAnnotations {...props} capture={capture}/>);
  const note=await screen.findByRole("textbox",{name:"摘录想法（可选）"});
  fireEvent.change(note,{target:{value:"冻结摘录意见"}});
  fireEvent.click(screen.getByRole("button",{name:"保存摘录"}));
  const retry=await screen.findByRole<HTMLButtonElement>("button",{name:"重试原请求"});
  await waitFor(()=>expect(retry.disabled).toBe(false));
  const original=write.mock.calls[0][0];
  expect(original.baseRevision).toBe(0);
  const changed=props.draft+" changed";
  view.rerender(<ManuscriptAnnotations {...props} draft={changed} capture={{...capture,manuscript:changed,excerpt:"changed"}}/>);
  fireEvent.click(retry);
  await waitFor(()=>expect(write).toHaveBeenCalledTimes(2));
  expect(write.mock.calls[1][0]).toEqual(original);
  expect(original.fields.kind).toBe("excerpt");
  expect(original.fields.excerpt).toBe("second");
  expect(original.fields.chapterHash).toBe(createHash("sha256").update(props.draft).digest("hex"));
  await waitFor(()=>expect(screen.queryByRole("button",{name:"重试原请求"})).toBeNull());
});

it("已发typed原请求失联后重试前能力失效：原待确认请求保留，恢复能力仍只重放相同ID和字段", async () => {
  vi.stubGlobal("crypto",webcrypto);
  kindVersion.mockResolvedValueOnce(2).mockResolvedValueOnce(2).mockRejectedValueOnce(new Error("runtime changed"));
  list.mockResolvedValue([row]);
  write.mockRejectedValueOnce(new Error("save response lost"));
  write.mockImplementationOnce(async request => ({ack:[request.operationId],conflicts:[]}));
  render(<ManuscriptAnnotations {...props}/>);
  await screen.findByText("phone note");
  fireEvent.click(screen.getByRole("button",{name:"编辑"}));
  fireEvent.change(screen.getByRole("textbox",{name:"批注内容"}),{target:{value:"作者保留的意见"}});
  fireEvent.click(screen.getByRole("button",{name:"保存批注"}));
  const retry=await screen.findByRole<HTMLButtonElement>("button",{name:"重试原请求"});
  await waitFor(()=>expect(retry.disabled).toBe(false));
  const frozen=write.mock.calls[0][0];
  fireEvent.click(retry);
  await screen.findByText(/本次重试未发送，原请求仍待确认/);
  expect(write).toHaveBeenCalledTimes(1);
  expect(retry.disabled).toBe(true);
  expect(screen.getByRole("textbox",{name:"批注内容"})).toHaveProperty("value","作者保留的意见");
  fireEvent.click(screen.getByRole("button",{name:"刷新批注"}));
  await waitFor(()=>expect(retry.disabled).toBe(false));
  fireEvent.click(retry);
  await waitFor(()=>expect(write).toHaveBeenCalledTimes(2));
  expect(write.mock.calls[1][0]).toEqual(frozen);
  expect(frozen.fields.kind).toBe("annotation");
  await waitFor(()=>expect(screen.queryByRole("button",{name:"重试原请求"})).toBeNull());
});

it("旧宿主能力命令不存在：保留历史记录，typed编辑/删除不得发送；不会伪造支持", async () => {
  kindVersion.mockRejectedValueOnce(new Error("command not found"));
  list.mockResolvedValue([row]);
  render(<ManuscriptAnnotations {...props}/>);
  await screen.findByText(/运行版本未核实批注类型支持/);
  expect(screen.getByText("phone note")).toBeTruthy();
  expect(screen.queryByRole("button",{name:"AI 修改"})).toBeNull();
  expect(screen.getByRole("button",{name:"历史修改回执"}).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole<HTMLButtonElement>("button",{name:"删除"}).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button",{name:"编辑"}));
  const note=screen.getByRole("textbox",{name:"批注内容"});
  fireEvent.change(note,{target:{value:"保留批注"}});
  expect(screen.getByRole<HTMLButtonElement>("button",{name:"保存批注"}).disabled).toBe(true);
  expect(note).toHaveProperty("value","保留批注");
  expect(write).not.toHaveBeenCalled();
});

it("明确删除旧历史记录不要求转正，也不把推断kind写进旧8键墓碑", async () => {
  const {kind: _kind,...fields}=row.fields;
  kindVersion.mockResolvedValueOnce(null);
  list.mockResolvedValue([{...row,fields}]);
  write.mockImplementationOnce(async request => ({ack:[request.operationId],conflicts:[]}));
  render(<ManuscriptAnnotations {...props}/>);
  await screen.findByText("历史推断 · 类型待确认");
  fireEvent.click(screen.getByRole("button",{name:"删除"}));
  expect(screen.getByRole("group",{name:"删除历史记录确认"})).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"确认删除"}));
  await waitFor(()=>expect(write).toHaveBeenCalledTimes(1));
  expect(write.mock.calls[0][0]).toMatchObject({id:row.id,baseRevision:row.rev,deleted:true});
  expect(Object.prototype.hasOwnProperty.call(write.mock.calls[0][0].fields,"kind")).toBe(false);
});

it("同一原文已存在明确批注时仍可显式新增摘录；不同类型不能误当重复", async () => {
  vi.stubGlobal("crypto",webcrypto);
  const hash=createHash("sha256").update(props.draft).digest("hex");
  const anchored={...row,fields:{...row.fields,chapterHash:hash,anchorHash:createHash("sha256").update("second").digest("hex")}};
  list.mockResolvedValue([anchored]);
  write.mockImplementationOnce(async request=>{
    list.mockResolvedValue([anchored,{...row,id:request.id,rev:1,fields:request.fields}]);
    return {ack:[request.operationId],conflicts:[]};
  });
  render(<ManuscriptAnnotations {...props} capture={{manuscript:props.draft,paragraphIndex:1,excerpt:"second",intent:"excerpt"}}/>);
  const note=await screen.findByRole("textbox",{name:"摘录想法（可选）"});
  fireEvent.change(note,{target:{value:"只摘录"}});
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"保存摘录"}));
  await screen.findByText("第 2 段 · 摘录");
  expect(screen.getByText("第 2 段 · 批注")).toBeTruthy();
  expect(write.mock.calls[0][0]).toMatchObject({baseRevision:0,fields:{kind:"excerpt",note:"只摘录"}});
  expect(write.mock.calls[0][0].id).not.toBe(row.id);
});

it("同段重复引文不能形成无法回查的旧协议锚点；唯一上下文与跨段同词仍按真实段号记录", () => {
  const input = document.createElement("textarea");
  input.value = "重复原文，重复原文！\n\n重复原文";
  input.setSelectionRange(0, 4);
  expect(inspectAnnotationSelection(input)).toMatchObject({ capture: null, reason: expect.stringContaining("重复出现") });
  input.setSelectionRange(5, 9);
  expect(captureAnnotation(input)).toBeNull();
  input.setSelectionRange(5, 10);
  expect(captureAnnotation(input)).toEqual({ manuscript: input.value, paragraphIndex: 0, excerpt: "重复原文！" });
  input.setSelectionRange(input.value.lastIndexOf("重复原文"), input.value.length);
  expect(captureAnnotation(input)).toEqual({ manuscript: input.value, paragraphIndex: 1, excerpt: "重复原文" });
});

it("程序化选区截断UTF-16代理对应有准确反馈，完整表情仍可定位", () => {
  const input = document.createElement("textarea");
  input.value = "前😀后";
  input.setSelectionRange(1, 2);
  expect(inspectAnnotationSelection(input)).toMatchObject({ capture: null, reason: expect.stringContaining("截断了字符") });
  input.setSelectionRange(1, 3);
  expect(captureAnnotation(input)).toEqual({ manuscript: input.value, paragraphIndex: 0, excerpt: "😀" });
});

it("重复的同一原生select报告不清除明确摘录意图或使异步哈希的capture对象换代", () => {
  const input = document.createElement("textarea");
  input.value = "第一句，第二句。";
  input.setSelectionRange(0, 3);
  const initial = captureAnnotation(input)!;
  const clicked = { ...initial, intent: "excerpt" as const };
  expect(retainAnnotationCapture(clicked, captureAnnotation(input))).toBe(clicked);
  input.setSelectionRange(4, 7);
  const changed = captureAnnotation(input);
  expect(retainAnnotationCapture(clicked, changed)).toBe(changed);
  expect(changed?.intent).toBeUndefined();
  input.setSelectionRange(7, 7);
  expect(retainAnnotationCapture(clicked, captureAnnotation(input))).toBeNull();
});
