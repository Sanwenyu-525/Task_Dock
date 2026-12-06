/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  capabilityDocumentCreateText: vi.fn(), capabilityDocumentImportCapture: vi.fn(),
  capabilityDocumentImportFile: vi.fn(), capabilityDocumentImportFolder: vi.fn(),
  capabilityDocumentImportNote: vi.fn(), notesList: vi.fn(), quickCaptureList: vi.fn(),
}));
vi.mock("../../../lib/bridge", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({open:vi.fn()}));
vi.mock("../../../lib/filesWorkspace/folderPicker", () => ({pickFolder:vi.fn()}));
import { t } from "../../../i18n";
import ImportDialog from "./ImportDialog";
afterEach(cleanup);

it("导入成功展示实际文档标题，查看入口使用文档 ID 而不是来源路径", async () => {
  api.capabilityDocumentCreateText.mockResolvedValue({imported:1, skipped:0, duplicates:0, failed:0,
    items:[], documents:[{id:"saved-doc", title:"发布回滚依据"}]});
  const onOpenDocument = vi.fn();
  render(<ImportDialog t={t} open kind="text" kbId="kb1" onClose={vi.fn()}
    onSubmitted={vi.fn()} onOpenDocument={onOpenDocument} canOpenDocument={() => true} />);
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("名称"), {target:{value:"发布回滚依据"}});
  fireEvent.change(within(dialog).getByLabelText("正文"), {target:{value:"回滚条件"}});
  fireEvent.click(within(dialog).getByRole("button", {name:"导入"}));
  fireEvent.click(await within(dialog).findByRole("button", {name:"查看文档：发布回滚依据"}));
  expect(onOpenDocument).toHaveBeenCalledWith("saved-doc");
  expect(within(dialog).queryByRole("button", {name:"取消"})).toBeNull();
});

it("批量导入限制结果入口数量，并说明实际总量", async () => {
  api.capabilityDocumentCreateText.mockResolvedValue({imported:21, skipped:0, duplicates:0, failed:0,
    items:[], documents:Array.from({length:21}, (_, index) => ({id:`doc-${index}`, title:`文档${index}`}))});
  render(<ImportDialog t={t} open kind="text" kbId="kb1" onClose={vi.fn()}
    onSubmitted={vi.fn()} onOpenDocument={vi.fn()} canOpenDocument={() => true} />);
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("名称"), {target:{value:"批量资料"}});
  fireEvent.change(within(dialog).getByLabelText("正文"), {target:{value:"内容"}});
  fireEvent.click(within(dialog).getByRole("button", {name:"导入"}));
  await within(dialog).findByText("此处展示前 20 / 21 篇文档，其余文档可在知识库列表查看。");
  expect(within(dialog).getAllByRole("button", {name:/^查看文档：/})).toHaveLength(20);
  expect(within(dialog).queryByText("文档20")).toBeNull();
});
