/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NovelAnnotationResponseHistory from "./NovelAnnotationResponseHistory";
import { creativeInvoke } from "../../../workbench/creative/ipc";
import { copyText } from "../../../lib/clipboard";
import { WorkbenchPageActiveContext } from "../../../lib/windowHost";

vi.mock("../../../workbench/creative/ipc", () => ({ creativeInvoke: vi.fn() }));
vi.mock("../../../lib/clipboard", () => ({ copyText: vi.fn() }));
vi.mock("../../../hooks/useLocale", async () => {
  const { zhCN } = await import("../../../locales/zh-CN");
  return { useLocale: () => ({ t: (key: keyof typeof zhCN) => zhCN[key] }) };
});
const invoke = vi.mocked(creativeInvoke);
const copy = vi.mocked(copyText);
const list = "novel_annotation_revision_history_list";
const detail = "novel_annotation_revision_history_detail";
const row = {id:"historic-response",requestId:"historic-request",handoffId:"historic-handoff",projectId:"removed-project",
  chapterId:"removed-chapter",annotationId:"old-annotation",annotationRevision:3,chapterRevision:7,
  chapterSha256:"a".repeat(64),packageId:"b".repeat(64),proposalSha256:"c".repeat(64),targetAgentId:"author-agent",
  receivedAt:"2026-12-28T00:00:00Z",epochChanged:true,status:"orphaned"};
const proposal = { packageId:row.packageId,before:"独立历史原文",after:"独立历史替换",reason:"历史理由"};
const wire={metadata:row,proposalJson:JSON.stringify(proposal),status:"historical_detached"};
let hidden=false;

function host(active=true) {
  return <WorkbenchPageActiveContext.Provider value={active}><NovelAnnotationResponseHistory /></WorkbenchPageActiveContext.Provider>;
}
const open=()=>fireEvent.click(screen.getByRole("button",{name:"查看本机历史"}));
const read=()=>fireEvent.click(screen.getByRole("button",{name:"查看建议"}));

describe("local detached response history is explicit and read-only",()=>{
  beforeEach(()=>{invoke.mockReset(); copy.mockReset(); copy.mockResolvedValue(true);hidden=false;
    vi.spyOn(document,"hidden","get").mockImplementation(()=>hidden);});
  afterEach(()=>{cleanup();vi.restoreAllMocks();});
  it("loads only metadata on open, reads exact proposal on explicit selection and rechecks before copy",async()=>{
    invoke.mockImplementation(async command=>command===list?{items:[row],nextCursor:null} as never:wire as never);
    render(host());
    expect(invoke).not.toHaveBeenCalled();
    open();
    expect(await screen.findByText("author-agent")).toBeTruthy();
    expect(screen.queryByText(proposal.before)).toBeNull();
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list]);
    read();
    expect(await screen.findByText(proposal.after)).toBeTruthy();
    expect(screen.getByText("接收 Agent: author-agent")).toBeTruthy();
    const selectedButton = document.querySelector('[data-selected="true"] button');
    expect(selectedButton?.getAttribute("aria-current")).toBe("true");
    expect(selectedButton?.getAttribute("aria-controls")).toBe(screen.getByRole("region",{name:"查看建议"}).id);
    expect(screen.getByText("旧恢复纪元 · 不可应用到当前正文")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(detail,{input:{responseId:row.id,requestId:row.requestId,handoffId:row.handoffId,
      expectedProjectId:row.projectId,expectedChapterId:row.chapterId,expectedAnnotationId:row.annotationId,
      expectedPackageId:row.packageId,expectedProposalSha256:row.proposalSha256}});
    expect(copy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"复制历史建议 JSON"}));
    expect(await screen.findByText("已复制历史 JSON，未应用任何修改。")).toBeTruthy();
    expect(copy).toHaveBeenCalledWith(wire.proposalJson);
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list,detail,detail]);
    expect(screen.queryByRole("button",{name:/删除|应用到正文/})).toBeNull();
  });
  it("clears raw content and ignores late result after route leave or document hidden",async()=>{
    let finish!:(value:unknown)=>void;
    invoke.mockImplementation(async command=>command===list?{items:[row],nextCursor:null} as never:
      new Promise(resolve=>{finish=resolve;}) as never);
    const {rerender}=render(host());open();await screen.findByText("author-agent");read();
    await waitFor(()=>expect(invoke.mock.calls.map(c=>c[0])).toEqual([list,detail]));
    rerender(host(false));
    await act(async()=>{finish(wire);});
    expect(screen.queryByText(proposal.after)).toBeNull();
    rerender(host(true));expect(screen.queryByText("author-agent")).toBeNull();
    invoke.mockImplementation(async command=>command===list?{items:[row],nextCursor:null} as never:wire as never);
    open();await screen.findByText("author-agent");read();
    expect(await screen.findByText(proposal.before)).toBeTruthy();
    hidden=true;await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
    expect(screen.queryByText(proposal.before)).toBeNull();expect(copy).not.toHaveBeenCalled();
    hidden=false;await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
    expect(screen.queryByText("author-agent")).toBeNull();
  });
  it("drops late metadata on explicit close without calling detail",async()=>{
    let finish!:(value:unknown)=>void;
    invoke.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}) as never);
    render(host());open();
    await waitFor(()=>expect(invoke.mock.calls.map(c=>c[0])).toEqual([list]));
    fireEvent.click(screen.getByRole("button",{name:"关闭历史"}));
    await act(async()=>{finish({items:[row],nextCursor:null});});
    expect(screen.queryByText("author-agent")).toBeNull();
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list]);
  });
  it("paginates metadata and does not repeat previous records or fetch proposal content",async()=>{
    const second={...row,id:"older-response",targetAgentId:"other-agent"};
    invoke.mockResolvedValueOnce({items:[row],nextCursor:{id:row.id,receivedAt:row.receivedAt}} as never);
    invoke.mockResolvedValueOnce({items:[row,second],nextCursor:null} as never);
    render(host());open();await screen.findByText("author-agent");
    fireEvent.click(screen.getByRole("button",{name:"加载更多"}));
    expect(await screen.findByText("other-agent")).toBeTruthy();
    expect(screen.getAllByText("author-agent")).toHaveLength(1);
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list,list]);
    expect(invoke.mock.calls[1][1]).toEqual({cursor:{id:row.id,receivedAt:row.receivedAt}});
  });
  it("separates unavailable history from empty and rejects a mismatched detail",async()=>{
    invoke.mockRejectedValueOnce(new Error("io"));
    invoke.mockResolvedValueOnce({items:[],nextCursor:null} as never);
    render(host());open();await screen.findByRole("alert");
    expect(screen.queryByText("暂无独立历史建议")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"重试"}));
    expect(await screen.findByText("暂无独立历史建议")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"关闭历史"}));
    invoke.mockImplementation(async command=>command===list?{items:[row],nextCursor:null} as never:
      {...wire,metadata:{...row,projectId:"unrelated-project"}} as never);
    open();await screen.findByText("author-agent");read();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(proposal.after)).toBeNull();
    expect(copy).not.toHaveBeenCalled();
  });
});
