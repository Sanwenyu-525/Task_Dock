/** @vitest-environment jsdom */
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelVolumeList: vi.fn(), novelChapterList: vi.fn(), novelChapterGet: vi.fn(),
  novelVolumeSave: vi.fn(), novelChapterSave: vi.fn(), novelChapterSaveContent: vi.fn() }));
const storage = vi.hoisted(() => ({ listManuscriptRecoveries: vi.fn(), getManuscriptRecovery: vi.fn(),
  writeManuscriptRecovery: vi.fn(), clearManuscriptRecovery: vi.fn() }));
vi.mock("../lib/bridge", () => {
  Object.assign(api, {
    novelDraftInboxList: vi.fn(async () => ({ items: [] })),
    novelMobileCompanionGet: vi.fn(async () => null),
    novelMobileCompanionPush: vi.fn(async () => ({
      generatedAt: 0,
      pushedAt: 0,
      counts: { characters: 0, locations: 0, worldview: 0, timeline: 0, reviewIssues: 0 },
      changes: [],
    })),
    novelMobileReviewResolve: vi.fn(async () => ({ issueId: "", status: "fixed", pushedAt: 0, changes: [] })),
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
  });
  return api;
});
vi.mock("./creative/novel/manuscriptRecoveryIpc", () => storage);
vi.mock("../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
vi.mock("./creative/novel/ChapterContextPanel", () => ({ ChapterContextPanel: () => null }));
vi.mock("./creative/novel/NovelSourcesDialog", () => ({ NovelSourcesDialog: () => null }));
import NovelManuscriptPanel from "./NovelManuscriptPanel";
import type { ManuscriptRecoveryRecord, ManuscriptRecoveryWrite } from "./creative/novel/manuscriptRecoveryIpc";

const first = { id: "c1", projectId: "p1", volumeId: null, title: "第一章", wordCount: 4, sortOrder: 0, createdAt: "t", updatedAt: "2026-12-09T10:00:00Z" };
const second = { ...first, id: "c2", title: "第二章", sortOrder: 1 };
const candidate: ManuscriptRecoveryRecord = { id: "old-editor", projectId: "p1", chapterId: "c1", sequence: 7,
  baseSha256: "sha-before", contentSha256: "sha-recovered", content: "尚未保存的恢复正文", updatedAt: "2026-12-09T09:59:00Z",
  selectionStart: 2, selectionEnd: 5, scrollTop: 42, ownerActive: false };
let records: Map<string, ManuscriptRecoveryRecord>;
let formal: typeof first & { content: string; contentSha256: string };
const props = { projectId: "p1", archived: false, onNotice: vi.fn() };
let flush: (() => Promise<boolean>) | null;
function panel(archived = false) { return <NovelManuscriptPanel {...props} archived={archived} registerFlush={value => { flush = value; }} />; }
async function editor() { return screen.findByLabelText<HTMLTextAreaElement>("第一章正文"); }
async function preview() {
  fireEvent.click(await screen.findByRole("button", { name: "查看恢复稿" }));
  fireEvent.click(screen.getByRole("button", { name: "预览恢复稿" }));
  const dialog = await screen.findByRole("dialog", { name: "恢复正文" });
  await within(dialog).findByLabelText(/当前正式稿/);
  return dialog;
}
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear(); flush = null;
  records = new Map([[candidate.id, { ...candidate }]]);
  formal = { ...first, content: "当前正式正文", contentSha256: "sha-formal" };
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [first, second] });
  api.novelChapterGet.mockImplementation(async id => ({ chapter: id === first.id ? { ...formal } : { ...second, content: "第二章正文", contentSha256: "sha-second" } }));
  api.novelChapterSaveContent.mockImplementation(async (id, content, expected) => {
    if (id === formal.id) {
      if (expected !== formal.contentSha256) throw new Error("content_conflict: 正文已变化");
      formal = { ...formal, content, contentSha256: `sha-${content}` };
    }
    return { chapter: { ...formal, id, contentSha256: `sha-${content}` } };
  });
  storage.listManuscriptRecoveries.mockImplementation(async input => ({ items: [...records.values()]
    .filter(row => row.projectId === input.projectId && row.chapterId === input.chapterId)
    .map(({ content: _content, ...meta }) => meta) }));
  storage.getManuscriptRecovery.mockImplementation(async input => {
    const row = records.get(input.id); if (!row || row.sequence !== input.expectedSequence) throw new Error("recovery_conflict");
    return { ...row };
  });
  storage.writeManuscriptRecovery.mockImplementation(async (input: ManuscriptRecoveryWrite) => {
    const row = { ...input, contentSha256: `checkpoint-${input.sequence}`, updatedAt: "2026-12-09T10:01:00Z", ownerActive: true };
    records.set(row.id, row); const { content: _content, ...meta } = row; return meta;
  });
  storage.clearManuscriptRecovery.mockImplementation(async input => {
    const row = records.get(input.id); if (row && row.sequence !== input.expectedSequence) throw new Error("recovery_conflict");
    records.delete(input.id);
  });
});
afterEach(() => { cleanup(); localStorage.clear(); });

it("重开只读候选元数据，不自动读取全文、改正式稿或清掉旧草稿", async () => {
  render(panel()); expect((await editor()).value).toBe("当前正式正文");
  await screen.findByText(/本章有 1 份恢复副本/);
  expect(storage.getManuscriptRecovery).not.toHaveBeenCalled();
  expect(storage.writeManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  expect(localStorage.getItem("taskdock.novel.manuscript.resume:p1")).not.toContain(candidate.content);
  const dialog = await preview();
  expect((within(dialog).getByLabelText(/恢复稿 ·/) as HTMLTextAreaElement).value).toBe(candidate.content);
  fireEvent.click(within(dialog).getByRole("button", { name: "稍后处理" }));
  expect(records.has(candidate.id)).toBe(true); expect((await editor()).value).toBe("当前正式正文");
});

it("明确采用前展示双方正文，确认后只用已审阅现稿SHA保存并恢复选区", async () => {
  render(panel()); const input = await editor(); const dialog = await preview();
  expect((within(dialog).getByLabelText(/当前正式稿/) as HTMLTextAreaElement).value).toBe("当前正式正文");
  expect(within(dialog).getByText(/正式稿在这份草稿之后有变化/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "采用已审阅的恢复稿" }));
  await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", candidate.content, "sha-formal"));
  expect(input.value).toBe(candidate.content);
  await waitFor(() => expect([input.selectionStart, input.selectionEnd, input.scrollTop]).toEqual([2, 5, 42]));
  await waitFor(() => expect(records.has(candidate.id)).toBe(false));
  expect(api.novelChapterSaveContent.mock.calls.every(call => typeof call[2] === "string")).toBe(true);
});

it("恢复审阅后CLI再次改稿则保留草稿；重新审阅并确认后仍使用CAS", async () => {
  render(panel()); const input = await editor(); const dialog = await preview();
  formal = { ...formal, content: "CLI第二次改稿", contentSha256: "sha-cli-2" };
  fireEvent.click(within(dialog).getByRole("button", { name: "采用已审阅的恢复稿" }));
  await screen.findByText("正文冲突，草稿已保留"); expect(input.value).toBe(candidate.content);
  expect(formal.content).toBe("CLI第二次改稿"); expect(records.has(candidate.id)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "保存我的版本" }));
  const reviewed = await screen.findByRole("dialog", { name: "审阅正文冲突" });
  await waitFor(() => expect((within(reviewed).getByLabelText(/当前正式稿/) as HTMLTextAreaElement).value).toBe("CLI第二次改稿"));
  expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1);
  fireEvent.click(within(reviewed).getByRole("button", { name: "保存已审阅的我的版本" }));
  await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenLastCalledWith("c1", candidate.content, "sha-cli-2"));
  await waitFor(() => expect(formal.content).toBe(candidate.content));
});

it("当前未保存草稿或预览期间的新输入不能被恢复稿静默替换", async () => {
  render(panel()); const input = await editor(); const dialog = await preview();
  fireEvent.change(input, { target: { value: "保留当前输入" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "采用已审阅的恢复稿" }));
  await within(dialog).findByText(/编辑器还有未保存修改或内容已变化/);
  expect(input.value).toBe("保留当前输入"); expect(records.has(candidate.id)).toBe(true);
});

it("恢复冲突后明确载入现稿，再保存其他内容不会清掉已放弃采用的原候选", async () => {
  render(panel()); const input = await editor(); const dialog = await preview();
  formal = { ...formal, content: "CLI现稿", contentSha256: "sha-cli" };
  fireEvent.click(within(dialog).getByRole("button", { name: "采用已审阅的恢复稿" }));
  await screen.findByText("正文冲突，草稿已保留");
  fireEvent.click(screen.getByRole("button", { name: "载入最新正文" }));
  fireEvent.click(screen.getByRole("button", { name: "丢弃并载入最新正文" }));
  await waitFor(() => expect(input.value).toBe("CLI现稿"));
  fireEvent.change(input, { target: { value: "现稿上的新修改" } });
  await act(async () => { expect(await flush?.()).toBe(true); });
  expect(records.has(candidate.id)).toBe(true);
});

it("正常自动保存只清本编辑器已确认seq，旧恢复稿和其他候选仍保留", async () => {
  records.set("another", { ...candidate, id: "another", sequence: 9 });
  render(panel()); const input = await editor();
  fireEvent.change(input, { target: { value: "正常输入" } });
  await waitFor(() => expect(storage.writeManuscriptRecovery).toHaveBeenCalledTimes(1));
  const write = storage.writeManuscriptRecovery.mock.calls[0][0];
  await act(async () => { expect(await flush?.()).toBe(true); });
  await waitFor(() => expect(storage.clearManuscriptRecovery).toHaveBeenCalledWith(expect.objectContaining({ id: write.id, editorId: write.id, expectedSequence: 1 })));
  expect(records.has(candidate.id)).toBe(true); expect(records.has("another")).toBe(true);
});

it("第一份本机恢复副本在 IPC 回执前不闪现进行中提示，不写正式正文", async () => {
  records.clear();
  const writeOriginal = storage.writeManuscriptRecovery.getMockImplementation()!;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  storage.writeManuscriptRecovery.mockImplementationOnce(async (input: ManuscriptRecoveryWrite) => {
    await pending;
    return writeOriginal(input);
  });
  render(panel());
  const input = await editor();
  fireEvent.change(input, { target: { value: "仍在等待回执的正文" } });
  await waitFor(() => expect(storage.writeManuscriptRecovery).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(/本机恢复副本正在写入|最新输入尚未确认可恢复/)).toBeNull();
  expect(screen.queryByRole("button", { name: "查看恢复稿" })).toBeNull();
  expect(records.size).toBe(0);
  expect(input.value).toBe("仍在等待回执的正文");
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  await act(async () => { release(); });
  await waitFor(() => expect(screen.queryByText(/本机恢复副本正在写入|最新输入尚未确认可恢复/)).toBeNull());
  expect(records.size).toBe(1);
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});

it("恢复存储异常可见但正文仍可正常保存，错误草稿内容不进入提示", async () => {
  storage.writeManuscriptRecovery.mockRejectedValue(new Error("disk full"));
  render(panel()); const input = await editor(); fireEvent.change(input, { target: { value: "不应输出到错误信息的正文" } });
  const warning = await screen.findByText(/恢复副本未确认写入/);
  expect(warning.textContent).not.toContain(input.value);
  await act(async () => { expect(await flush?.()).toBe(true); });
  expect(formal.content).toBe("不应输出到错误信息的正文");
  await waitFor(() => expect(screen.queryByText(/恢复副本未确认写入/)).toBeNull());
});

it("丢弃必须单独确认且只删除该id和seq，不修改正式稿", async () => {
  render(panel()); await editor(); await preview();
  fireEvent.click(screen.getByRole("button", { name: "丢弃这份恢复稿" }));
  expect(storage.clearManuscriptRecovery).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认丢弃恢复稿" }));
  await waitFor(() => expect(records.has(candidate.id)).toBe(false));
  expect(storage.clearManuscriptRecovery).toHaveBeenCalledWith(expect.objectContaining({ id: candidate.id, expectedSequence: 7, editorId: expect.any(String) }));
  expect(formal.content).toBe("当前正式正文"); expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});

it("归档与其他活跃编辑器的候选只能预览，不能接管或丢弃", async () => {
  const view = render(panel(true)); await editor(); const dialog = await preview();
  expect((within(dialog).getByRole("button", { name: "采用已审阅的恢复稿" }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(dialog).getByRole("button", { name: "丢弃这份恢复稿" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "稍后处理" })); view.unmount();
  records.set(candidate.id, { ...candidate, ownerActive: true });
  render(panel()); await editor(); const active = await preview();
  expect((within(active).getByRole("button", { name: "采用已审阅的恢复稿" }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(active).getByRole("button", { name: "丢弃这份恢复稿" }) as HTMLButtonElement).disabled).toBe(true);
  expect(storage.clearManuscriptRecovery).not.toHaveBeenCalled();
});

it("候选在预览后重新变成活跃草稿时，接管前的版本核验阻止采用", async () => {
  render(panel()); await editor(); const dialog = await preview();
  records.set(candidate.id, { ...candidate, ownerActive: true });
  fireEvent.click(within(dialog).getByRole("button", { name: "采用已审阅的恢复稿" }));
  await within(dialog).findByText(/这份恢复稿正在被使用或版本已变化/);
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled(); expect((await editor()).value).toBe("当前正式正文");
});

it("恢复稿已经等于正式稿时，显式采用只清对应候选而不伪造正文保存", async () => {
  records.set(candidate.id, { ...candidate, content: formal.content, contentSha256: formal.contentSha256 });
  render(panel()); await editor(); const dialog = await preview();
  expect(within(dialog).getByText(/两稿相同，正式正文已经保存/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "确认清理相同恢复稿" }));
  await waitFor(() => expect(records.has(candidate.id)).toBe(false));
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled(); expect(storage.writeManuscriptRecovery).not.toHaveBeenCalled();
});

it("切项目后迟到的恢复全文不能回写新项目或保留旧预览", async () => {
  let resolve!: (record: ManuscriptRecoveryRecord) => void;
  storage.getManuscriptRecovery.mockReturnValueOnce(new Promise<ManuscriptRecoveryRecord>(r => { resolve = r; }));
  const view = render(panel()); await editor();
  fireEvent.click(await screen.findByRole("button", { name: "查看恢复稿" }));
  fireEvent.click(screen.getByRole("button", { name: "预览恢复稿" }));
  const other = { ...first, id: "p2c1", projectId: "p2", title: "另一本书章节", content: "另一本书正文", contentSha256: "sha-p2" };
  api.novelChapterList.mockImplementation(async projectId => ({ chapters: projectId === "p2" ? [other] : [first, second] }));
  api.novelChapterGet.mockImplementation(async id => ({ chapter: id === other.id ? other : formal }));
  view.rerender(<NovelManuscriptPanel {...props} projectId="p2" />);
  const input = await screen.findByLabelText<HTMLTextAreaElement>("另一本书章节正文");
  await act(async () => { resolve({ ...candidate }); });
  expect(input.value).toBe(other.content); expect(screen.queryByRole("dialog", { name: "恢复正文" })).toBeNull();
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
});

it("正文缺失哈希时拒绝无条件保存并保留草稿", async () => {
  formal = { ...formal, contentSha256: "" }; render(panel()); const input = await editor();
  fireEvent.change(input, { target: { value: "仍须保留的草稿" } });
  await act(async () => { expect(await flush?.()).toBe(false); });
  expect(input.value).toBe("仍须保留的草稿"); expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  expect(props.onNotice).toHaveBeenCalledWith("error", expect.stringContaining("正文版本信息缺失"));
});

it("切章释放旧队列；重新进入同一章与StrictMode重挂后仍可使用新身份写入", async () => {
  records.clear(); render(<StrictMode>{panel()}</StrictMode>); const input = await editor();
  fireEvent.change(input, { target: { value: "第一次输入" } });
  await waitFor(() => expect(storage.writeManuscriptRecovery).toHaveBeenCalledTimes(1));
  const firstId = storage.writeManuscriptRecovery.mock.calls[0][0].id;
  fireEvent.click(screen.getByRole("button", { name: /下一章/ }));
  await screen.findByLabelText("第二章正文");
  await waitFor(() => expect(storage.listManuscriptRecoveries.mock.calls.some(([args]) => args.releaseEditorId === firstId)).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: /上一章/ })); const returned = await editor();
  fireEvent.change(returned, { target: { value: "重新进入后的输入" } });
  await waitFor(() => expect(storage.writeManuscriptRecovery.mock.calls.some(([args]) => args.content === "重新进入后的输入")).toBe(true));
  const last = storage.writeManuscriptRecovery.mock.calls.at(-1)?.[0]; expect(last.id).not.toBe(firstId);
});

function countNonWhitespace(text: string) {
  let count = 0;
  for (const ch of text) { if (!/\p{White_Space}/u.test(ch)) count += 1; }
  return count;
}

it("对比列展示按非空白字符派生的字数，两列正文均为只读 textarea", async () => {
  render(panel()); await editor(); const dialog = await preview();
  const formalTa = within(dialog).getByLabelText(/当前正式稿/) as HTMLTextAreaElement;
  const draftTa = within(dialog).getByLabelText(/恢复稿 ·/) as HTMLTextAreaElement;
  expect(formalTa.readOnly).toBe(true);
  expect(draftTa.readOnly).toBe(true);
  expect(formalTa.value).toBe("当前正式正文");
  expect(draftTa.value).toBe(candidate.content);
  const counts = Array.from(dialog.querySelectorAll(".manuscript-recovery-column-count"));
  expect(counts[0].textContent).toBe(`${countNonWhitespace("当前正式正文")} 字`);
  expect(counts[1].textContent).toBe(`${countNonWhitespace(candidate.content)} 字`);
});

it("正式稿晚于草稿变化时横幅为 warning；候选对齐正式稿重新审阅后转为 success", async () => {
  render(panel()); await editor(); const dialog = await preview();
  const warning = within(dialog).getByRole("status");
  expect(warning.getAttribute("data-tone")).toBe("warning");
  expect(warning.textContent).toMatch(/正式稿在这份草稿之后有变化/);

  records.set(candidate.id, { ...candidate, content: formal.content, contentSha256: formal.contentSha256 });
  fireEvent.click(within(dialog).getByRole("button", { name: "重新审阅最新正式稿" }));
  await waitFor(() => {
    const success = within(dialog).getByRole("status");
    expect(success.getAttribute("data-tone")).toBe("success");
    expect(success.textContent).toMatch(/两稿相同，正式正文已经保存/);
  });
});

it("当前预览候选带 aria-current 与「正在预览」，其余候选保持「预览恢复稿」", async () => {
  records.set("another", { ...candidate, id: "another", sequence: 9, updatedAt: "2026-12-09T09:58:00Z" });
  render(panel()); await editor();
  fireEvent.click(await screen.findByRole("button", { name: "查看恢复稿" }));
  const dialog = await screen.findByRole("dialog", { name: "恢复正文" });
  const list = within(dialog).getByRole("list", { name: "本章恢复稿" });
  const previewButtons = within(list).getAllByRole("button", { name: "预览恢复稿" });
  fireEvent.click(previewButtons[0]);
  await within(dialog).findByLabelText(/当前正式稿/);

  const items = within(list).getAllByRole("listitem");
  const current = items.find(li => within(li).queryByRole("button", { name: "正在预览" }));
  const other = items.find(li => within(li).queryByRole("button", { name: "预览恢复稿" }));
  expect(current).toBeTruthy();
  expect(current?.getAttribute("aria-current")).toBe("true");
  expect(other).toBeTruthy();
  expect(other?.getAttribute("aria-current")).toBeNull();
});

it("「重新审阅最新正式稿」与危险态「丢弃这份恢复稿」同处操作分组容器", async () => {
  render(panel()); await editor(); const dialog = await preview();
  const actions = dialog.querySelector(".manuscript-recovery-actions");
  expect(actions).toBeTruthy();
  const reviewBtn = within(actions as HTMLElement).getByRole("button", { name: "重新审阅最新正式稿" });
  const discardBtn = within(actions as HTMLElement).getByRole("button", { name: "丢弃这份恢复稿" });
  expect(reviewBtn).toBeTruthy();
  expect(discardBtn.classList.contains("is-danger")).toBe(true);
});
