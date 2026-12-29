import { beforeEach, describe, expect, it, vi } from "vitest";

const listMock = vi.fn();
const prepareMock = vi.fn();
const queueMock = vi.fn();

vi.mock("../../db/novelIntakeSubmissions", () => ({
  listNovelIntakeSubmissions: (...args: unknown[]) => listMock(...args),
  prepareNovelIntakeSubmission: (...args: unknown[]) => prepareMock(...args),
  queueNovelIntakeSubmission: (...args: unknown[]) => queueMock(...args),
}));

import { sendExistingAnnotationToComputer, submitNovelIntakeToComputer } from "../novelIntakeFlow";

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
  listMock.mockReset();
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

describe("sendExistingAnnotationToComputer", () => {
  const submission = (overrides: Record<string, unknown> = {}) => ({
    id: "submission-1",
    deliveryState: "queued",
    receipt: null,
    patch: { excerpt: input.excerpt, idea: input.idea },
    ...overrides,
  });

  it("未连接电脑时返回 unpaired", async () => {
    await expect(sendExistingAnnotationToComputer(input, null)).resolves.toEqual({ status: "unpaired" });
    expect(listMock).not.toHaveBeenCalled();
  });

  it("已有相同内容在途或已送达提交时返回已有状态，不重复创建", async () => {
    listMock.mockResolvedValue([
      submission({ id: "old", deliveryState: "delivered", receipt: { status: "ignored" } }),
      submission({ id: "new", deliveryState: "delivered", receipt: { status: "materialized" } }),
    ]);
    await expect(sendExistingAnnotationToComputer(input, permit)).resolves.toEqual({
      status: "already",
      deliveryState: "delivered",
      receiptStatus: "materialized",
    });
    expect(prepareMock).not.toHaveBeenCalled();
    expect(queueMock).not.toHaveBeenCalled();
  });

  it("复用已有 local_only 记录入队，不另建新提交", async () => {
    listMock.mockResolvedValue([submission({ id: "local-1", deliveryState: "local_only" })]);
    queueMock.mockResolvedValue({ id: "local-1" });
    await expect(sendExistingAnnotationToComputer(input, permit)).resolves.toEqual({
      status: "queued",
      submissionId: "local-1",
    });
    expect(prepareMock).not.toHaveBeenCalled();
    expect(queueMock).toHaveBeenCalledWith("local-1", permit);
  });

  it("历史提交已过期或失效时新建一次提交再入队", async () => {
    listMock.mockResolvedValue([submission({ id: "stale-1", deliveryState: "stale_pair" })]);
    prepareMock.mockResolvedValue({ id: "submission-2" });
    queueMock.mockResolvedValue({ id: "submission-2" });
    await expect(sendExistingAnnotationToComputer(input, permit)).resolves.toEqual({
      status: "queued",
      submissionId: "submission-2",
    });
    expect(prepareMock).toHaveBeenCalledWith(input);
    expect(queueMock).toHaveBeenCalledWith("submission-2", permit);
  });
});