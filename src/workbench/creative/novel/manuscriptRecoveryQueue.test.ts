import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ listManuscriptRecoveries: vi.fn(), writeManuscriptRecovery: vi.fn(), clearManuscriptRecovery: vi.fn(), clearSavedManuscriptRecovery: vi.fn() }));
vi.mock("./manuscriptRecoveryIpc", () => api);
import { ManuscriptRecoveryQueue } from "./manuscriptRecoveryQueue";
import type { ManuscriptRecoveryWrite } from "./manuscriptRecoveryIpc";

const snapshot = (content: string) => ({ content, baseSha256: "sha-formal", selectionStart: 0, selectionEnd: content.length, scrollTop: 0 });
const meta = (input: ManuscriptRecoveryWrite) => ({ ...input, contentSha256: "sha-recovery", updatedAt: "t", ownerActive: true });
const tick = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks();
  api.listManuscriptRecoveries.mockResolvedValue({ items: [] });
  api.writeManuscriptRecovery.mockImplementation(async input => meta(input));
  api.clearManuscriptRecovery.mockResolvedValue(undefined);
  api.clearSavedManuscriptRecovery.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

it("首次输入立即登记并写入，登记返回前不越过所有权保护", async () => {
  const registered = deferred<{ items: [] }>(); api.listManuscriptRecoveries.mockReturnValueOnce(registered.promise);
  const report = vi.fn(); const q = new ManuscriptRecoveryQueue("p", "c", report);
  q.capture(snapshot("第一句话"));
  expect(api.listManuscriptRecoveries).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p", chapterId: "c", editorId: q.id, viewSessionId: expect.any(String) }));
  expect(api.writeManuscriptRecovery).not.toHaveBeenCalled();
  registered.resolve({ items: [] }); await tick();
  expect(api.writeManuscriptRecovery).toHaveBeenCalledWith(expect.objectContaining({ id: q.id, sequence: 1, content: "第一句话" }));
  expect(report).toHaveBeenLastCalledWith({ pending: false, error: null });
});

it("在途只保留最新版本；持续输入按有界checkpoint合并且不并发", async () => {
  const first = deferred<ReturnType<typeof meta>>(); api.writeManuscriptRecovery.mockReturnValueOnce(first.promise);
  const q = new ManuscriptRecoveryQueue("p", "c", vi.fn());
  q.capture(snapshot("A")); await tick(); q.capture(snapshot("AB")); q.capture(snapshot("ABC"));
  await vi.advanceTimersByTimeAsync(900);
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(1);
  first.resolve(meta(api.writeManuscriptRecovery.mock.calls[0][0])); await tick();
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(2);
  expect(api.writeManuscriptRecovery.mock.calls[1][0]).toMatchObject({ content: "ABC", sequence: 3 });
  q.capture(snapshot("ABCD")); q.capture(snapshot("ABCDE"));
  await vi.advanceTimersByTimeAsync(299); expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1); expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(3);
  expect(api.writeManuscriptRecovery.mock.calls[2][0].content).toBe("ABCDE");
});

it("旧检查点回执不能清掉最新输入的待确认状态", async () => {
  const first = deferred<ReturnType<typeof meta>>();
  const second = deferred<ReturnType<typeof meta>>();
  api.writeManuscriptRecovery.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const report = vi.fn();
  const q = new ManuscriptRecoveryQueue("p", "c", report);
  q.capture(snapshot("旧输入")); await tick();
  q.capture(snapshot("最新输入")); await vi.advanceTimersByTimeAsync(300);

  first.resolve(meta(api.writeManuscriptRecovery.mock.calls[0][0])); await tick();
  expect(api.writeManuscriptRecovery.mock.calls[1][0]).toMatchObject({ sequence: 2, content: "最新输入" });
  expect(report).toHaveBeenLastCalledWith({ pending: true, error: null });
  expect(report.mock.calls.every(([status]) => status.pending)).toBe(true);
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();

  second.resolve(meta(api.writeManuscriptRecovery.mock.calls[1][0])); await tick();
  expect(report).toHaveBeenLastCalledWith({ pending: false, error: null });
});

it("正式稿保存与旧checkpoint竞争时先等写入确认，再精确清理自己的seq", async () => {
  const write = deferred<ReturnType<typeof meta>>(); api.writeManuscriptRecovery.mockReturnValueOnce(write.promise);
  const q = new ManuscriptRecoveryQueue("p", "c", vi.fn());
  q.capture(snapshot("A")); await tick(); q.saved("A");
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();
  write.resolve(meta(api.writeManuscriptRecovery.mock.calls[0][0])); await tick(); await vi.advanceTimersByTimeAsync(300);
  expect(api.clearSavedManuscriptRecovery).toHaveBeenCalledWith({ projectId: "p", chapterId: "c", id: q.id, editorId: q.id, expectedSequence: 1,
    expectedFormalSha256: "sha-recovery", expectedRecoverySha256: "sha-recovery" });
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(1);
});

it("保存旧正文不能清除在保存期间输入的新草稿", async () => {
  const q = new ManuscriptRecoveryQueue("p", "c", vi.fn());
  q.capture(snapshot("A")); await tick(); q.capture(snapshot("AB")); q.saved("A"); await tick();
  await vi.advanceTimersByTimeAsync(300);
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.writeManuscriptRecovery.mock.calls.at(-1)?.[0]).toMatchObject({ content: "AB", sequence: 2 });
});

it("清理在途期间的新输入必须等清理结束再写更高seq", async () => {
  const clear = deferred<void>(); api.clearSavedManuscriptRecovery.mockReturnValueOnce(clear.promise);
  const q = new ManuscriptRecoveryQueue("p", "c", vi.fn());
  q.capture(snapshot("A")); await tick(); q.saved("A"); await tick(); q.capture(snapshot("B"));
  await vi.advanceTimersByTimeAsync(900); expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(1);
  clear.resolve(); await tick();
  expect(api.writeManuscriptRecovery.mock.calls.at(-1)?.[0]).toMatchObject({ content: "B", sequence: 2 });
});

it("恢复写入失败保留最新值并报告，显式重试后才继续", async () => {
  api.writeManuscriptRecovery.mockRejectedValueOnce(new Error("disk full"));
  const report = vi.fn(); const q = new ManuscriptRecoveryQueue("p", "c", report);
  q.capture(snapshot("保留")); await tick(); await vi.advanceTimersByTimeAsync(1000);
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(1);
  expect(report.mock.calls.at(-1)?.[0].error.message).toBe("disk full");
  q.retry(); await tick(); expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(2);
  expect(api.writeManuscriptRecovery.mock.calls[1][0]).toMatchObject({ content: "保留", sequence: 1 });
});

it("旧检查点与最终成功保存的新稿不同，必须保留旧副本，后续输入才写入新ID", async () => {
  const report = vi.fn();
  const q = new ManuscriptRecoveryQueue("p", "c", report);
  q.capture(snapshot("已确认旧稿")); await tick();
  api.writeManuscriptRecovery.mockRejectedValueOnce(new Error("checkpoint failed"));
  q.capture(snapshot("最新正文")); await vi.advanceTimersByTimeAsync(300);
  expect(report).toHaveBeenLastCalledWith({ pending: true, error: expect.any(Error) });

  q.saved("已确认旧稿"); await tick();
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();
  expect(report).toHaveBeenLastCalledWith({ pending: true, error: expect.any(Error) });

  const oldId = q.id;
  q.saved("最新正文"); await tick();
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(2);
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.listManuscriptRecoveries).toHaveBeenCalledWith(expect.objectContaining({ releaseEditorId: oldId }));
  expect(q.id).not.toBe(oldId);
  expect(report).toHaveBeenLastCalledWith({ pending: false, error: null, retained: { id: oldId, item: undefined } });
  q.capture(snapshot("后续新输入")); await tick();
  expect(api.writeManuscriptRecovery.mock.calls[2][0]).toMatchObject({ id: q.id, sequence: 1, content: "后续新输入" });
});

it("原子清理拒绝时保留旧ID，清理在途期间更新的新输入在新ID写入", async () => {
  const report = vi.fn(); const q = new ManuscriptRecoveryQueue("p", "c", report);
  const clear = deferred<void>(); api.clearSavedManuscriptRecovery.mockReturnValueOnce(clear.promise);
  q.capture(snapshot("A")); await tick(); const oldId = q.id;
  q.saved("A"); await tick(); q.capture(snapshot("新内容B"));
  const previous = meta(api.writeManuscriptRecovery.mock.calls[0][0]);
  api.listManuscriptRecoveries.mockResolvedValueOnce({ items: [{ ...previous, ownerActive: false }] });
  clear.reject(new Error("content_conflict: 正式稿已变化")); await tick(); await vi.advanceTimersByTimeAsync(300);
  expect(api.clearSavedManuscriptRecovery).toHaveBeenCalledExactlyOnceWith({ projectId: "p", chapterId: "c",
    id: oldId, editorId: oldId, expectedSequence: 1, expectedFormalSha256: "sha-recovery", expectedRecoverySha256: "sha-recovery" });
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(q.id).not.toBe(oldId);
  expect(api.writeManuscriptRecovery.mock.calls.at(-1)?.[0]).toMatchObject({ id: q.id, sequence: 1, content: "新内容B" });
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ retained: { id: oldId, item: expect.objectContaining({ ownerActive: false }) } }));
});

it("未保存或失败仍保留检查点，只有明确丢弃当前编辑器草稿可走普通clear", async () => {
  const q = new ManuscriptRecoveryQueue("p", "c", vi.fn());
  q.capture(snapshot("未落库正文")); await tick(); await vi.advanceTimersByTimeAsync(400);
  const id = q.id;
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  q.discard(); await tick();
  expect(api.clearManuscriptRecovery).toHaveBeenCalledExactlyOnceWith({ projectId: "p", chapterId: "c", id, editorId: id, expectedSequence: 1 });
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();
});

it("正式稿先保存成功时，恢复写的迟到失败不会卡住已保存正文", async () => {
  const write = deferred<ReturnType<typeof meta>>();
  api.writeManuscriptRecovery.mockReturnValueOnce(write.promise);
  const report = vi.fn();
  const q = new ManuscriptRecoveryQueue("p", "c", report);
  q.capture(snapshot("已保存")); await tick();
  q.saved("已保存");
  write.reject(new Error("late failure")); await tick(); await vi.advanceTimersByTimeAsync(300);
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(1);
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();
  expect(report).toHaveBeenLastCalledWith({ pending: false, error: null });
});

it("旧检查点失败仍写入最新草稿，只有最新写入失败才需要显式重试", async () => {
  const old = deferred<ReturnType<typeof meta>>();
  const newest = deferred<ReturnType<typeof meta>>();
  api.writeManuscriptRecovery.mockImplementationOnce(async input => meta(input))
    .mockReturnValueOnce(old.promise).mockReturnValueOnce(newest.promise);
  const report = vi.fn();
  const q = new ManuscriptRecoveryQueue("p", "c", report);
  q.capture(snapshot("已确认")); await tick();
  q.capture(snapshot("旧输入")); await vi.advanceTimersByTimeAsync(300);
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(2);
  q.capture(snapshot("最新输入"));
  old.reject(new Error("old write failed")); await tick();
  expect(report).toHaveBeenLastCalledWith({ pending: true, error: null });
  await vi.advanceTimersByTimeAsync(300);
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(3);
  expect(api.writeManuscriptRecovery.mock.calls[2][0]).toMatchObject({ sequence: 3, content: "最新输入" });
  expect(report).toHaveBeenLastCalledWith({ pending: true, error: null });
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();

  const error = new Error("latest write failed");
  newest.reject(error); await tick(); await vi.advanceTimersByTimeAsync(1000);
  expect(report).toHaveBeenLastCalledWith({ pending: true, error });
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(3);
  expect(api.clearManuscriptRecovery).not.toHaveBeenCalled();
  expect(api.clearSavedManuscriptRecovery).not.toHaveBeenCalled();

  q.retry(); await tick();
  expect(api.writeManuscriptRecovery.mock.calls[3][0]).toMatchObject({ sequence: 3, content: "最新输入" });
  expect(report).toHaveBeenLastCalledWith({ pending: false, error: null });
});

it("卸载停止后续checkpoint，在途结束后释放当前realm所有权", async () => {
  const write = deferred<ReturnType<typeof meta>>(); api.writeManuscriptRecovery.mockReturnValueOnce(write.promise);
  const q = new ManuscriptRecoveryQueue("p", "c", vi.fn());
  q.capture(snapshot("A")); await tick(); q.capture(snapshot("B")); q.detach();
  expect(api.listManuscriptRecoveries).toHaveBeenCalledTimes(1);
  write.resolve(meta(api.writeManuscriptRecovery.mock.calls[0][0])); await tick(); await vi.advanceTimersByTimeAsync(1000);
  expect(api.writeManuscriptRecovery).toHaveBeenCalledTimes(1);
  expect(api.listManuscriptRecoveries.mock.calls.at(-1)?.[0]).toMatchObject({ releaseEditorId: q.id, viewSessionId: expect.any(String) });
});

it("8MiB正文使用原字符串引用，连续输入不做同步全文哈希或JSON序列化", async () => {
  const hash = vi.spyOn(crypto.subtle, "digest"); const json = vi.spyOn(JSON, "stringify");
  const q = new ManuscriptRecoveryQueue("p", "c", vi.fn()); const content = "x".repeat(8 * 1024 * 1024);
  q.capture(snapshot(content)); await tick();
  expect(api.writeManuscriptRecovery.mock.calls[0][0].content).toBe(content);
  expect(hash).not.toHaveBeenCalled(); expect(json).not.toHaveBeenCalled(); hash.mockRestore(); json.mockRestore();
});
