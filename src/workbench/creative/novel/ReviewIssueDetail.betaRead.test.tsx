// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issue } from "./reviewCliFixtures";

const api = vi.hoisted(() => ({ novelBetaReadIssueSource: vi.fn(), novelBetaReadOriginalGet: vi.fn() }));
vi.mock("./betaReadIpc", () => api);

import { ReviewIssueDetail } from "./ReviewIssueDetail";
import type { novelBetaReadIssueSource } from "./betaReadIpc";

type Source = NonNullable<Awaited<ReturnType<typeof novelBetaReadIssueSource>>>;
const source: Source = {
  roundId: "beta-round-1",
  feedbackId: "feedback-1",
  exportId: "export-1",
  reader: "读者甲",
  chapterTitle: "导出时的第一章",
  revisionNo: 3,
};

function detailProps(overrides: Partial<ComponentProps<typeof ReviewIssueDetail>> = {}) {
  return {
    projectId: "p1",
    issue: issue({ sourceDetail: "试读反馈：作者登记的反馈", revisionNo: 12 }),
    history: [],
    hasManuscriptChapter: true,
    reveal: false,
    onRevealed: vi.fn(),
    navigateTo: vi.fn(),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.novelBetaReadIssueSource.mockResolvedValue(null);
});
afterEach(cleanup);

describe("审校详情的试读反馈来源", () => {
  it("核验后显示原读者、导出章节及原版本，并精确打开原反馈", async () => {
    const pending = deferred<Source | null>();
    api.novelBetaReadIssueSource.mockReturnValueOnce(pending.promise);
    const props = detailProps();
    render(<ReviewIssueDetail {...props} />);
    expect(screen.getByText("正在核验试读反馈来源…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看试读反馈" })).toBeNull();

    await act(async () => pending.resolve(source));
    expect(screen.getByText("读者：读者甲")).toBeTruthy();
    expect(screen.getByText("导出上下文：导出时的第一章 · 导出时版本 v3")).toBeTruthy();
    expect(api.novelBetaReadIssueSource).toHaveBeenCalledWith("p1", "issue-1");
    fireEvent.click(screen.getByRole("button", { name: "查看试读反馈" }));
    expect(props.navigateTo).toHaveBeenCalledWith({
      moduleId: "publish", exportId: "export-1", betaReadFeedbackId: "feedback-1",
    });
  });

  it("作者修改来源说明后仍按真实关联展示，不依赖来源标记", async () => {
    api.novelBetaReadIssueSource.mockResolvedValueOnce(source);
    render(<ReviewIssueDetail {...detailProps({ issue: issue({ sourceDetail: "作者已核对" }) })} />);
    expect(await screen.findByText("读者：读者甲")).toBeTruthy();
    expect(screen.getByText(/作者已核对/)).toBeTruthy();
  });

  it("作者修改问题描述后，仍通过独立的真实关联回到读者原反馈", async () => {
    const description = "作者整理后的修改目标：补上人物转念前的行动。";
    api.novelBetaReadIssueSource.mockResolvedValueOnce(source);
    const props = detailProps({ issue: issue({ description, sourceDetail: "试读反馈：feedback-1" }) });
    const view = render(<ReviewIssueDetail {...props} />);
    expect(await screen.findByText("读者：读者甲")).toBeTruthy();
    expect(view.container.querySelector(".novel-rv-detail-desc")?.textContent).toBe(description);
    fireEvent.click(screen.getByRole("button", { name: "查看试读反馈" }));
    expect(props.navigateTo).toHaveBeenCalledExactlyOnceWith({
      moduleId: "publish", exportId: "export-1", betaReadFeedbackId: "feedback-1",
    });
  });

  it("全稿反馈展示整份导出，不猜测章节或正文版本", async () => {
    api.novelBetaReadIssueSource.mockResolvedValueOnce({ ...source, chapterTitle: null, revisionNo: null });
    render(<ReviewIssueDetail {...detailProps()} />);
    expect(await screen.findByText("导出上下文：整份导出")).toBeTruthy();
    expect(screen.queryByText(/导出时版本/)).toBeNull();
  });

  it("伪造标记没有真实来源时保留普通说明，不提供反馈跳转", async () => {
    render(<ReviewIssueDetail {...detailProps()} />);
    expect(await screen.findByText("未找到可核验的试读反馈来源，原来源说明仍保留。")).toBeTruthy();
    expect(screen.getByText(/试读反馈：作者登记的反馈/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看试读反馈" })).toBeNull();
  });

  it("读取失败保留问题描述，局部重试成功后才提供来源入口", async () => {
    api.novelBetaReadIssueSource.mockRejectedValueOnce(new Error("数据库暂不可用")).mockResolvedValueOnce(source);
    render(<ReviewIssueDetail {...detailProps()} />);
    const failure = await screen.findByText("试读反馈来源读取失败：数据库暂不可用");
    expect(failure.getAttribute("aria-live")).toBe("polite");
    expect(screen.getByText("前文暖黄，后文冷白")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看试读反馈" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试读取试读来源" }));
    expect(await screen.findByText("读者：读者甲")).toBeTruthy();
    expect(api.novelBetaReadIssueSource).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/来源读取失败/)).toBeNull();
  });

  it("普通问题的可选来源查询失败不遮蔽原详情", async () => {
    api.novelBetaReadIssueSource.mockRejectedValueOnce(new Error("不可用"));
    render(<ReviewIssueDetail {...detailProps({ issue: issue({ sourceDetail: "作者手工记录" }) })} />);
    await waitFor(() => expect(api.novelBetaReadIssueSource).toHaveBeenCalledTimes(1));
    expect(screen.getByText("前文暖黄，后文冷白")).toBeTruthy();
    expect(screen.getByText(/作者手工记录/)).toBeTruthy();
    expect(screen.queryByText(/试读反馈来源读取失败/)).toBeNull();
    expect(screen.queryByRole("button", { name: "查看试读反馈" })).toBeNull();
  });

  it("从已核验问题快切时立即清除旧读者与跳转，等待新来源", async () => {
    const pending = deferred<Source | null>();
    api.novelBetaReadIssueSource.mockResolvedValueOnce(source).mockReturnValueOnce(pending.promise);
    const props = detailProps();
    const view = render(<ReviewIssueDetail {...props} />);
    await screen.findByText("读者：读者甲");
    view.rerender(<ReviewIssueDetail {...props} issue={issue({ id: "issue-2", sourceDetail: "试读反馈：另一条" })} />);
    expect(screen.queryByText("读者：读者甲")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看试读反馈" })).toBeNull();
    await act(async () => pending.resolve({ ...source, reader: "读者乙", feedbackId: "feedback-2" }));
    fireEvent.click(screen.getByRole("button", { name: "查看试读反馈" }));
    expect(props.navigateTo).toHaveBeenCalledWith({
      moduleId: "publish", exportId: "export-1", betaReadFeedbackId: "feedback-2",
    });
  });

  it("旧问题的晚到响应不会覆盖当前问题", async () => {
    const old = deferred<Source | null>();
    api.novelBetaReadIssueSource.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ ...source, reader: "读者乙" });
    const props = detailProps();
    const view = render(<ReviewIssueDetail {...props} />);
    view.rerender(<ReviewIssueDetail {...props} issue={issue({ id: "issue-2" })} />);
    expect(await screen.findByText("读者：读者乙")).toBeTruthy();
    await act(async () => old.resolve(source));
    expect(screen.queryByText("读者：读者甲")).toBeNull();
    expect(screen.getByText("读者：读者乙")).toBeTruthy();
  });

  it("项目切换即使问题 ID 相同也不复用旧来源", async () => {
    const old = deferred<Source | null>();
    api.novelBetaReadIssueSource.mockReturnValueOnce(old.promise).mockResolvedValueOnce(null);
    const props = detailProps();
    const view = render(<ReviewIssueDetail {...props} />);
    view.rerender(<ReviewIssueDetail {...props} projectId="p2" />);
    await screen.findByText("未找到可核验的试读反馈来源，原来源说明仍保留。");
    await act(async () => old.resolve(source));
    expect(api.novelBetaReadIssueSource).toHaveBeenLastCalledWith("p2", "issue-1");
    expect(screen.queryByText("读者：读者甲")).toBeNull();
  });

  it("问题外部更新后重新核验，清除不再存在的来源", async () => {
    api.novelBetaReadIssueSource.mockResolvedValueOnce(source).mockResolvedValueOnce(null);
    const props = detailProps();
    const view = render(<ReviewIssueDetail {...props} />);
    await screen.findByText("读者：读者甲");
    view.rerender(<ReviewIssueDetail {...props} issue={{ ...props.issue, revision: 2 }} />);
    expect(screen.queryByText("读者：读者甲")).toBeNull();
    await screen.findByText("未找到可核验的试读反馈来源，原来源说明仍保留。");
    expect(screen.queryByRole("button", { name: "查看试读反馈" })).toBeNull();
  });

  it("原章与版本定位失效时仍显示导出历史，导航不可用有明确说明", async () => {
    api.novelBetaReadIssueSource.mockResolvedValueOnce(source);
    render(<ReviewIssueDetail {...detailProps({
      issue: issue({ chapterId: null, revisionId: null, revisionNo: null, chapterTitle: "" }),
      hasManuscriptChapter: false,
      navigateTo: undefined,
    })} />);
    expect(await screen.findByText("导出上下文：导出时的第一章 · 导出时版本 v3")).toBeTruthy();
    expect(screen.getByText("未找到可用的关联章节，无法打开对应正文。")).toBeTruthy();
    expect(screen.getByText("当前无法定位试读反馈，请在出版与交付中查看。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看试读反馈" })).toBeNull();
  });

  it("已转换问题在原章合章后仍可只读原交付稿并精确返回原反馈", async () => {
    api.novelBetaReadIssueSource.mockResolvedValueOnce({ ...source, chapterId: "old-chapter", revisionId: "old-version", contentSha256: "hash" });
    api.novelBetaReadOriginalGet.mockResolvedValueOnce({ ...source, chapterId: "old-chapter", revisionId: "old-version",
      contentSha256: "hash", chapterState: "merged", currentChapterTitle: "冻结原章", mergedTargetChapterId: "merge-target",
      content: "读者当时看到的原章全文", readFrom: "export_file", unavailableReason: null });
    const props = detailProps({ issue: issue({ chapterId: null, revisionId: null, revisionNo: null }), hasManuscriptChapter: false });
    render(<ReviewIssueDetail {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "阅读当时交付原稿" }));
    expect(await screen.findByText("读者当时看到的原章全文")).toBeTruthy();
    expect(screen.getByText(/原章已合章并冻结/)).toBeTruthy();
    expect(api.novelBetaReadOriginalGet).toHaveBeenCalledExactlyOnceWith("p1", "beta-round-1", "old-chapter");
    fireEvent.click(screen.getByRole("button", { name: "查看试读反馈" }));
    expect(props.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "publish", exportId: "export-1", betaReadFeedbackId: "feedback-1" });
  });
});
