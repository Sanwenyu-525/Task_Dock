/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { issue, props, round, snapshotOf } from "./reviewCliFixtures";
import type { NovelChapterSummary } from "./types";
import type { NovelReviewIssue, NovelReviewIssueDraft, NovelReviewRound, NovelReviewRoundDraft } from "./revisionsReview";

const api = vi.hoisted(() => ({
  novelReviewSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(), novelManuscriptRevisionList: vi.fn(),
  novelReviewIssueSave: vi.fn(), novelReviewRoundSave: vi.fn(), novelReviewDeletePreview: vi.fn(),
  novelReviewIssueDelete: vi.fn(), novelReviewRoundDelete: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../lib/bridge/novel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/bridge/novel")>();
  return {
    ...actual,
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
    novelMobileReviewResolve: vi.fn(async () => ({
      issueId: "",
      status: "fixed" as const,
      pushedAt: 0,
      changes: [],
    })),
  };
});
vi.mock("./ReviewIssueWorkflow", () => ({ ReviewIssueWorkflow: ({ onOpenManuscript, manuscriptChapterId, blocked, navigationBlocked }: {
  onOpenManuscript: () => void; manuscriptChapterId: string | null; blocked: boolean; navigationBlocked: boolean;
}) => <button type="button" disabled={blocked || navigationBlocked || !manuscriptChapterId} onClick={() => onOpenManuscript()}>打开关联正文</button> }));
vi.mock("./ChapterBriefReferences", () => ({ ChapterBriefReferences: () => null }));
import { ReviewPanel } from "./ReviewPanel";

const volumes = [
  { id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0 },
  { id: "v2", projectId: "p1", title: "第二卷", sortOrder: 1 },
];
function chapter(id: string, volumeId: string | null, title: string, sortOrder = 0): NovelChapterSummary {
  return { id, projectId: "p1", volumeId, title, sortOrder, wordCount: 10, createdAt: "2026-12-09", updatedAt: "2026-12-09" };
}
const chapters = [chapter("ch1", "v1", "第十二章 归来"), chapter("ch2", "v2", "第十二章 归来")];
const bookRound = { ...round, scopeKind: "book" as const, scopeChapterId: null };
let issues: NovelReviewIssue[];
let currentRound: NovelReviewRound;

beforeEach(() => {
  vi.resetAllMocks(); issues = []; currentRound = bookRound;
  api.novelReviewSnapshot.mockImplementation(async () => snapshotOf([currentRound], issues));
  api.novelChapterList.mockResolvedValue({ chapters, volumes, truncated: false, pageTokens: [] });
  api.novelVolumeList.mockResolvedValue({ volumes, truncated: false });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelManuscriptRevisionList.mockImplementation(async (_, id) => ({ chapter: { id }, revisions: [] }));
  api.novelReviewRoundSave.mockImplementation(async (_project, draft: NovelReviewRoundDraft) => {
    currentRound = { ...currentRound, ...draft, scopeChapterTitle: chapters.find(row => row.id === draft.scopeChapterId)?.title ?? "" };
    return currentRound;
  });
  api.novelReviewIssueSave.mockImplementation(async (_project, draft: NovelReviewIssueDraft) => {
    const saved = issue({ ...draft, id: "saved", chapterTitle: chapters.find(row => row.id === draft.chapterId)?.title ?? "" });
    issues = [saved]; return saved;
  });
});
afterEach(cleanup);

const fromVersion = () => ({ id: "start-round", createdAt: Date.now(),
  target: { moduleId: "review" as const, newRoundChapterId: "ch2" } });

it("从版本页进入时区分同卷同名章节，确认前不写入，确认后仅创建指定章节的轮次", async () => {
  api.novelChapterList.mockResolvedValue({ chapters: chapters.map(row => ({ ...row, volumeId: "v2" })), volumes });
  const p = props({ navigationRequest: fromVersion(), onNavigationConsumed: vi.fn() });
  render(<ReviewPanel {...p} />);
  const picker = await screen.findByRole<HTMLInputElement>("combobox", { name: "审校章节" });
  expect(picker.value).toContain("目录第 2 项");
  expect(screen.getByLabelText<HTMLInputElement>("轮次名称").value).toContain("第十二章 归来");
  expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("start-round");
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "创建轮次" }));
  await waitFor(() => expect(api.novelReviewRoundSave).toHaveBeenCalledExactlyOnceWith("p1",
    expect.objectContaining({ scopeKind: "chapter", scopeChapterId: "ch2", status: "planned" }), null, undefined));
  expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
});

it.each([true, false])("归档或章节已删除时不打开错误范围的草稿（归档 %s）", async archived => {
  if (!archived) api.novelChapterList.mockResolvedValue({ chapters: chapters.slice(0, 1), volumes });
  const p = props({ archived, navigationRequest: fromVersion(), onNavigationConsumed: vi.fn() });
  render(<ReviewPanel {...p} />);
  await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledWith("start-round"));
  expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining(archived ? "归档" : "找不到"));
  expect(screen.queryByLabelText("轮次名称")).toBeNull();
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled();
});

async function newIssue() {
  fireEvent.click(await screen.findByRole("button", { name: "记录问题" }));
  fireEvent.change(screen.getByLabelText("问题标题"), { target: { value: "核对归来时间" } });
  return screen.getByRole<HTMLInputElement>("combobox", { name: "问题关联章节" });
}

function recordNewIssue() {
  const panel = screen.getByRole("heading", { name: "记录审校问题" }).closest(".novel-form-section");
  fireEvent.click(within(panel as HTMLElement).getByRole("button", { name: "记录问题" }));
}

const versionPicker = () => screen.getByRole<HTMLButtonElement>("combobox", { name: "问题绑定正文版本" });
const versionList = (id: string, revisionNo: number) => ({
  chapter: { id }, revisions: [{ id: "r" + revisionNo, projectId: "p1", chapterId: id, revisionNo, matchesCurrent: true }],
});

it("已绑版本可单独解除，同章重选不重置绑定", async () => {
  issues = [issue({ chapterId: "ch2", revisionId: "r2", revisionNo: 2 })];
  api.novelManuscriptRevisionList.mockResolvedValue(versionList("ch2", 2));
  render(<ReviewPanel {...props()} />);
  fireEvent.click(await screen.findByRole("button", { name: "编辑问题" }));
  await screen.findByText(/第 2 版 · 与当前正文一致/);
  fireEvent.focus(screen.getByRole("combobox", { name: "问题关联章节" }));
  fireEvent.click(await screen.findByRole("option", { name: "第二卷 / 第十二章 归来" }));
  expect(versionPicker().textContent).toContain("第 2 版");
  fireEvent.click(versionPicker());
  fireEvent.click(screen.getByRole("option", { name: "不绑定版本" }));
  fireEvent.click(screen.getByRole("button", { name: "保存问题" }));
  await waitFor(() => expect(api.novelReviewIssueSave).toHaveBeenCalledWith("p1",
    expect.objectContaining({ chapterId: "ch2", revisionId: null }), "issue-1", 1));
});

it("换章立即清空原章版本，拒绝不属于新章的结果，可在草稿内重试", async () => {
  let resolve!: (list: ReturnType<typeof versionList>) => void;
  api.novelManuscriptRevisionList.mockResolvedValueOnce(versionList("ch1", 1))
    .mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValueOnce(versionList("ch2", 2));
  render(<ReviewPanel {...props()} />);
  const picker = await newIssue();
  fireEvent.focus(picker);
  fireEvent.click(await screen.findByRole("option", { name: "第一卷 / 第十二章 归来" }));
  await waitFor(() => expect(versionPicker().disabled).toBe(false));
  fireEvent.click(versionPicker());
  fireEvent.click(screen.getByRole("option", { name: /第 1 版/ }));
  fireEvent.focus(picker);
  fireEvent.click(await screen.findByRole("option", { name: "第二卷 / 第十二章 归来" }));
  expect(versionPicker().disabled).toBe(true);
  expect(versionPicker().textContent).toContain("正在读取正文版本");
  resolve(versionList("ch1", 1));
  await screen.findByText(/快照与当前章节不一致/);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(versionPicker().disabled).toBe(false));
  fireEvent.click(versionPicker());
  expect(screen.queryByRole("option", { name: /第 1 版/ })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /第 2 版/ }));
  recordNewIssue();
  await waitFor(() => expect(api.novelReviewIssueSave).toHaveBeenCalledWith("p1",
    expect.objectContaining({ title: "核对归来时间", chapterId: "ch2", revisionId: "r2" }), null, undefined));
});

it("跨卷同名章可按题面章号搜索，键盘选择、保存及回去改都使用目标章 ID", async () => {
  const p = props({ navigateTo: vi.fn() });
  render(<ReviewPanel {...p} />);
  const picker = await newIssue();
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "12" } });
  expect(await screen.findByRole("option", { name: "第一卷 / 第十二章 归来" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "第二卷 / 第十二章 归来" })).toBeTruthy();
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  fireEvent.keyDown(picker, { key: "Enter" });
  expect(picker.value).toBe("第二卷 / 第十二章 归来");
  expect(document.activeElement).toBe(picker);
  recordNewIssue();
  await waitFor(() => expect(api.novelReviewIssueSave).toHaveBeenCalledWith("p1", expect.objectContaining({ chapterId: "ch2" }), null, undefined));
  expect(await screen.findByRole("heading", { name: "核对归来时间" })).toBeTruthy();
  expect(within(document.querySelector<HTMLElement>(".novel-review-issue-meta")!).getByText("第二卷 / 第十二章 归来")).toBeTruthy();
  const open = screen.getByRole<HTMLButtonElement>("button", { name: "打开关联正文" });
  await waitFor(() => expect(open.disabled).toBe(false));
  fireEvent.click(open);
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: "ch2", returnTo: { moduleId: "review", issueId: "saved" } });
});

it("编辑问题可以搜索后取消查询、重新选择同名章，也可以明确解除章节关联", async () => {
  issues = [issue({ chapterId: "ch2", chapterTitle: "第十二章 归来" })];
  render(<ReviewPanel {...props()} />);
  fireEvent.click(await screen.findByRole("button", { name: "编辑问题" }));
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "问题关联章节" });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "找不到的章节" } });
  expect(await screen.findByText("没有匹配的章节")).toBeTruthy();
  fireEvent.blur(picker);
  expect(picker.value).toBe("第二卷 / 第十二章 归来");
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "" } });
  fireEvent.click(await screen.findByRole("option", { name: "不关联章节" }));
  fireEvent.click(screen.getByRole("button", { name: "保存问题" }));
  await waitFor(() => expect(api.novelReviewIssueSave).toHaveBeenCalledWith("p1", expect.objectContaining({ chapterId: null, sceneId: null, revisionId: null }), "issue-1", 1));
});

it("未选择章节的问题仍可直接保存", async () => {
  render(<ReviewPanel {...props()} />);
  await newIssue();
  recordNewIssue();
  await waitFor(() => expect(api.novelReviewIssueSave).toHaveBeenCalledWith("p1", expect.objectContaining({ chapterId: null }), null, undefined));
});

it("轮次的审校章节也能搜索并选中跨卷同名章", async () => {
  render(<ReviewPanel {...props()} />);
  fireEvent.click(await screen.findByRole("button", { name: "编辑轮次" }));
  fireEvent.click(screen.getByRole("combobox", { name: "审校范围" }));
  fireEvent.click(await screen.findByRole("option", { name: "按章" }));
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "审校章节" });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "第二卷" } });
  fireEvent.click(await screen.findByRole("option", { name: "第二卷 / 第十二章 归来" }));
  expect(picker.value).toBe("第二卷 / 第十二章 归来");
  fireEvent.click(screen.getByRole("button", { name: "保存轮次" }));
  await waitFor(() => expect(api.novelReviewRoundSave).toHaveBeenCalledWith("p1", expect.objectContaining({ scopeChapterId: "ch2" }), "round-1", 1));
  await waitFor(() => expect(document.querySelector(".novel-rv-round-summary")?.textContent).toContain("第二卷 / 第十二章 归来"));
  expect(within(screen.getByRole("button", { name: `审校轮次 ${bookRound.name}` })).getByText(/第二卷 \/ 第十二章 归来/)).toBeTruthy();
});

it("按章节筛选可区分同名章，并能清除筛选恢复全部问题", async () => {
  issues = [issue({ id: "first", title: "卷一问题", chapterId: "ch1", chapterTitle: "第十二章 归来" }),
    issue({ id: "second", title: "卷二问题", chapterId: "ch2", chapterTitle: "第十二章 归来" })];
  render(<ReviewPanel {...props()} />);
  await screen.findByRole("button", { name: "审校问题 卷一问题" });
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "按章节筛选" });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "第二卷" } });
  fireEvent.click(await screen.findByRole("option", { name: "第二卷 / 第十二章 归来" }));
  expect(screen.queryByRole("button", { name: "审校问题 卷一问题" })).toBeNull();
  expect(screen.getByRole("button", { name: "审校问题 卷二问题" })).toBeTruthy();
  fireEvent.focus(picker);
  fireEvent.click(await screen.findByRole("option", { name: "全部章节" }));
  expect(screen.getByRole("button", { name: "审校问题 卷一问题" })).toBeTruthy();
});

it("遗留章节的卷资料缺失时明确提示，轮次侧栏、范围和详情不误称未分卷", async () => {
  const legacy = chapter("legacy", "missing-volume", "第十二章 归来");
  const unfiled = chapter("unfiled", null, "第十三章 启程");
  currentRound = { ...bookRound, scopeKind: "chapter", scopeChapterId: legacy.id, scopeChapterTitle: legacy.title };
  issues = [issue({ chapterId: legacy.id, chapterTitle: legacy.title })];
  api.novelChapterList.mockResolvedValue({ chapters: [legacy, unfiled], volumes: [], pageTokens: [], truncated: false });
  render(<ReviewPanel {...props()} />);
  const row = await screen.findByRole("button", { name: `审校轮次 ${bookRound.name}` });
  expect(within(row).getByText(/章：所属卷暂不可用 \/ 第十二章 归来/)).toBeTruthy();
  fireEvent.click(row);
  await waitFor(() => expect(document.querySelector(".novel-rv-round-summary")?.textContent).toContain("所属卷暂不可用 / 第十二章 归来"));
  fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
  expect(within(document.querySelector<HTMLElement>(".novel-review-issue-meta")!).getByText("所属卷暂不可用 / 第十二章 归来")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" }));
  fireEvent.focus(screen.getByRole("combobox", { name: "审校章节" }));
  expect(screen.getByRole("option", { name: "所属卷暂不可用 / 第十二章 归来" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "未分卷 / 第十三章 启程" })).toBeTruthy();
});

it("后续页的已关联章节仍可定位正文，编辑时能搜索首屏之外的章节", async () => {
  const firstPage = Array.from({ length: 1000 }, (_, index) => chapter(`page-${index}`, "v1", `第${index + 1}章 旅途`, index));
  const late = chapter("late", "v2", "第一千零一章 归来");
  issues = [issue({ chapterId: late.id, chapterTitle: late.title })];
  api.novelChapterList.mockImplementation(async (_project, page) => page.offset === 0
    ? { chapters: firstPage, volumes, pageTokens: ["page-two"], truncated: true }
    : { chapters: [late], truncated: false });
  const p = props({ navigateTo: vi.fn() });
  render(<ReviewPanel {...p} />);
  const open = await screen.findByRole<HTMLButtonElement>("button", { name: "打开关联正文" });
  await waitFor(() => expect(open.disabled).toBe(false));
  expect(api.novelChapterList).toHaveBeenCalledWith("p1", { limit: 1000, offset: 1000, expectedPageToken: "page-two" });
  fireEvent.click(open);
  expect(p.navigateTo).toHaveBeenCalledWith(expect.objectContaining({ chapterId: late.id }));
  fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "问题关联章节" });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "1001" } });
  expect(await screen.findByRole("option", { name: "第二卷 / 第一千零一章 归来" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "第一卷 / 第1章 旅途" })).toBeNull();
});
