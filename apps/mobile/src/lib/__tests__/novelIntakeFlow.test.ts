import { beforeEach, describe, expect, it, vi } from "vitest";

const prepareMock = vi.fn();
const queueMock = vi.fn();

vi.mock("../../db/novelIntakeSubmissions", () => ({
  prepareNovelIntakeSubmission: (...args: unknown[]) => prepareMock(...args),
  queueNovelIntakeSubmission: (...args: unknown[]) => queueMock(...args),
}));

import { submitNovelIntakeToComputer } from "../novelIntakeFlow";

const input = {
  projectId: "book-1",
  chapterId: "ch-1",
  paragraphIndex: 3,
  excerpt: "灯塔在雾里眨了三下。",
  idea: "这里埋一个伏笔。",
  savedAt: 1766830000000,
};
const permit = { connection: { destination: "desktop" }, signal: new AbortController().signal } as never;

beforeEach(() => {
  prepareMock.mockReset();
  queueMock.mockReset();
});

describe("submitNovelIntakeToComputer", () => {
  it("未配对时跳过，不创建无法入队的本机记录", async () => {
    await expect(submitNovelIntakeToComputer(input, null)).resolves.toEqual({ status: "skipped" });
    expect(prepareMock).not.toHaveBeenCalled();
    expect(queueMock).not.toHaveBeenCalled();
  });

  it("先准备提交再以同一 id 入队，返回提交 id", async () => {
    prepareMock.mockResolvedValue({ id: "submission-1" });
    queueMock.mockResolvedValue({ id: "submission-1", deliveryState: "queued" });
    await expect(submitNovelIntakeToComputer(input, permit)).resolves.toEqual({
      status: "queued",
      submissionId: "submission-1",
    });
    expect(prepareMock).toHaveBeenCalledWith(input);
    expect(queueMock).toHaveBeenCalledWith("submission-1", permit);
  });

  it("入队失败不抛错，转为可展示的失败结果", async () => {
    prepareMock.mockResolvedValue({ id: "submission-1" });
    queueMock.mockRejectedValue(new Error("当前电脑授权不可用，摘录提交仅保留本机"));
    await expect(submitNovelIntakeToComputer(input, permit)).resolves.toEqual({
      status: "failed",
      message: "当前电脑授权不可用，摘录提交仅保留本机",
    });
  });
});