/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { KnowledgeDocumentDetail } from "../../../lib/bridge";

const api = vi.hoisted(() => ({
  capabilityPickerOptions: vi.fn(), workspaceProjectList: vi.fn(), notesList: vi.fn(), workflowList: vi.fn(),
}));
vi.mock("../../../lib/bridge", () => api);
vi.mock("./KnowledgeDocumentReader", () => ({default:() => null}));
vi.mock("./KnowledgeChunkList", () => ({default:() => null}));
import { t } from "../../../i18n";
import DocDetailColumn from "./DocDetailColumn";

const doc: KnowledgeDocumentDetail = {
  id:"doc1", kbId:"kb1", title:"发布依据", sourceKind:"text", sourceMode:"imported", sourcePath:null,
  mime:"text/plain", sizeBytes:10, contentHash:"hash", status:"indexed", error:"", chunkCount:1,
  indexedAt:null, createdAt:"", updatedAt:"", content:"正文", truncated:false,
  links:[
    {id:"l1", docId:"doc1", targetKind:"project", targetId:"p1", label:"发布参考", createdAt:""},
    {id:"l2", docId:"doc1", targetKind:"task", targetId:"t1", label:"", createdAt:""},
    {id:"l3", docId:"doc1", targetKind:"note", targetId:"old-note-a", label:"", createdAt:""},
    {id:"l4", docId:"doc1", targetKind:"note", targetId:"old-note-b", label:"历史备注", createdAt:""},
  ],
};
const props = {
  t, doc, loading:false, error:null, base:null, projectId:null,
  projects:[{id:"p1", name:"桌面客户端"}], docBusy:false, linksBusy:false, lastHitOffset:null,
  onClose:vi.fn(), onBackToList:vi.fn(), onRetry:vi.fn(), onReindex:vi.fn(), onDelete:vi.fn(),
  onRemoveLink:vi.fn(), onAddLink:vi.fn(),
};
beforeEach(() => {
  vi.clearAllMocks();
  api.capabilityPickerOptions.mockResolvedValue({tasks:[{id:"t1", title:"核对回滚条件", status:"active"}]});
  api.notesList.mockResolvedValue([]);
});
afterEach(cleanup);

it("二级内容面板复用公共页签，方向键切换后面板与选中项保持关联", () => {
  render(<DocDetailColumn {...props} />);
  const content = screen.getByRole("tab", { name: "内容预览" });
  const diagnostics = screen.getByRole("tab", { name: "索引诊断" });
  const tabs = screen.getByRole("tablist");
  expect(tabs.getAttribute("data-nav-kind")).toBe("tabs");
  expect(content.tabIndex).toBe(0);
  content.focus();
  fireEvent.keyDown(content, { key: "ArrowRight" });
  const panel = screen.getByRole("tabpanel", { name: "索引诊断" });
  expect(document.activeElement).toBe(diagnostics);
  expect(diagnostics.getAttribute("aria-selected")).toBe("true");
  expect(diagnostics.getAttribute("aria-controls")).toBe(panel.id);
  expect(content.tabIndex).toBe(-1);
  fireEvent.keyDown(diagnostics, { key: "Home" });
  expect(screen.getByRole("tabpanel", { name: "内容预览" }).id).toBe(content.getAttribute("aria-controls"));
});

it("自动诊断请求仅消费一次，沿用旧请求切换文档时回到内容页", async () => {
  const { rerender } = render(<DocDetailColumn {...props} diagnosticsRequest={1} />);
  await screen.findByRole("tabpanel", { name: "索引诊断" });
  fireEvent.click(screen.getByRole("tab", { name: "内容预览" }));
  rerender(<DocDetailColumn {...props} doc={{ ...doc, id: "doc2" }} diagnosticsRequest={1} />);
  expect(screen.getByRole("tabpanel", { name: "内容预览" })).toBeTruthy();
  rerender(<DocDetailColumn {...props} diagnosticsRequest={1} />);
  expect(screen.getByRole("tabpanel", { name: "内容预览" })).toBeTruthy();
  rerender(<DocDetailColumn {...props} diagnosticsRequest={2} />);
  await screen.findByRole("tabpanel", { name: "索引诊断" });
});

it("关联列表复用已有项目和批量任务名称，标签独立保留，旧记录有可区分标识", async () => {
  render(<DocDetailColumn {...props} />);
  fireEvent.click(screen.getByRole("tab", {name:"关联资源"}));
  expect(screen.getByText("项目 · 桌面客户端")).toBeTruthy();
  expect(screen.getByText("标签：发布参考")).toBeTruthy();
  await screen.findByText("任务 · 核对回滚条件");
  expect(screen.getByText("尚未取得目标名称 · 标识：old-note-a")).toBeTruthy();
  expect(screen.getByText("名称来自已保存标签，尚未匹配当前候选 · 标识：old-note-b")).toBeTruthy();
  expect(api.capabilityPickerOptions).toHaveBeenCalledTimes(1);
  expect(api.workspaceProjectList).not.toHaveBeenCalled();
  expect(api.notesList).not.toHaveBeenCalled();
  expect(api.workflowList).not.toHaveBeenCalled();
});

it("详情头部返回入口同行最左，右侧操作成组贴边排列", () => {
  render(<DocDetailColumn {...props} />);
  const head = document.querySelector(".kb-head");
  expect(head).not.toBeNull();
  const back = head!.querySelector(".kb-back");
  expect(back).not.toBeNull();
  expect(head!.firstElementChild).toBe(back);
  expect(screen.getByRole("button", { name: "返回文档列表" })).toBe(back);
  // 窄档切纯图标时文案隐藏，但 aria-label / data-tip 必须保留，可访问名与悬停提示不丢。
  expect(back!.getAttribute("aria-label")).toBe(t("cap.kb.backToList"));
  expect(back!.getAttribute("data-tip")).toBe(t("cap.kb.backToList"));
  expect(back!.querySelector(".kb-back-label")).not.toBeNull();
  const title = head!.querySelector(".cap-ellipsis");
  expect(title).not.toBeNull();
  expect(title!.textContent).toBe(doc.title);
  const actions = head!.querySelector(".cap-inline");
  expect(actions).not.toBeNull();
  // 右侧操作组内至少包含关闭按钮，且不随标题换行。
  expect(actions!.querySelectorAll(".icon-btn").length).toBeGreaterThan(0);
});

it("旧文档的迟到批量候选不能为新文档提供错误名称", async () => {
  let resolveOld!: (value: unknown) => void;
  api.capabilityPickerOptions.mockReturnValueOnce(new Promise((resolve) => {resolveOld = resolve;}));
  const { rerender } = render(<DocDetailColumn {...props} />);
  fireEvent.click(screen.getByRole("tab", {name:"关联资源"}));
  await waitFor(() => expect(api.capabilityPickerOptions).toHaveBeenCalledTimes(1));
  api.capabilityPickerOptions.mockResolvedValue({tasks:[]});
  const nextDoc = {...doc, id:"doc2", links:[{...doc.links[1], docId:"doc2"}]};
  rerender(<DocDetailColumn {...props} doc={nextDoc} />);
  fireEvent.click(screen.getByRole("tab", {name:"关联资源"}));
  await waitFor(() => expect(api.capabilityPickerOptions).toHaveBeenCalledTimes(2));
  await act(async () => resolveOld({tasks:[{id:"t1", title:"旧文档目标", status:"active"}]}));
  await waitFor(() => expect(screen.queryByText("任务 · 旧文档目标")).toBeNull());
  expect(screen.getByText("尚未取得目标名称 · 标识：t1")).toBeTruthy();
});
