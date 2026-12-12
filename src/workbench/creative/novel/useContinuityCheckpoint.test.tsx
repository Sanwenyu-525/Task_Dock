/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { observation } from "./continuityObservationFixtures";
import { revisionFixture, revisionListFixture } from "./revisionCliFixtures";
import { useContinuityCheckpoint } from "./useContinuityCheckpoint";

const api = vi.hoisted(() => ({ novelManuscriptRevisionList: vi.fn(), novelManuscriptRevisionCreate: vi.fn() }));
vi.mock("./manuscriptIpc", () => api);
const open = vi.fn(), notice = vi.fn();
const item = observation();
const chapter = { ...item.baseline.chapters[0], chapterId: "ch1", contentSha256: "body-8" };
const list = revisionListFixture(8);
const saved = revisionFixture({ id: "saved", revisionNo: 4, contentSha256: "body-8" });
const current = () => true;
function setup() {
  return renderHook(() => useContinuityCheckpoint("p1", "f1", false, notice, open));
}
beforeEach(() => {
  vi.resetAllMocks();
  api.novelManuscriptRevisionList.mockResolvedValue(list);
  api.novelManuscriptRevisionCreate.mockResolvedValue(saved);
});
afterEach(cleanup);

it("以刚读取的正文版本留稿，核实返回快照后才打开同一章", async () => {
  const h = setup();
  await h.result.current!(item, chapter, current);
  expect(api.novelManuscriptRevisionCreate).toHaveBeenCalledWith("p1", "ch1",
    { source: "manual", note: expect.stringContaining("第 2 次记录") }, 8);
  expect(open).toHaveBeenCalledWith("ch1", item.id);
  expect(notice).toHaveBeenCalledWith("ok", expect.stringContaining("保存快照 v4"));
});

it("复用同章相同内容，不误选其他项目或其他章节", async () => {
  api.novelManuscriptRevisionList.mockResolvedValue({ ...list, revisions: [
    { ...saved, projectId: "other", revisionNo: 7 }, { ...saved, chapterId: "ch2", revisionNo: 6 }, saved,
  ] });
  await setup().result.current!(item, chapter, current);
  expect(api.novelManuscriptRevisionCreate).not.toHaveBeenCalled();
  expect(notice).toHaveBeenCalledWith("ok", expect.stringContaining("复用快照 v4"));
  expect(open).toHaveBeenCalledWith("ch1", item.id);
});

it("旧正文、缺少版本、写冲突或返回其他章节均不跳转", async () => {
  const h = setup();
  await expect(h.result.current!(item, { ...chapter, contentSha256: "old" }, current)).rejects.toThrow("正文已变化");
  api.novelManuscriptRevisionList.mockResolvedValueOnce({ ...list, chapter: { ...list.chapter, revision: undefined } });
  await expect(h.result.current!(item, chapter, current)).rejects.toThrow("尚未读取");
  expect(api.novelManuscriptRevisionCreate).not.toHaveBeenCalled();
  api.novelManuscriptRevisionCreate.mockRejectedValueOnce(new Error("正文冲突"));
  await expect(h.result.current!(item, chapter, current)).rejects.toThrow("正文冲突");
  api.novelManuscriptRevisionCreate.mockResolvedValueOnce({ ...saved, chapterId: "ch2" });
  await expect(h.result.current!(item, chapter, current)).rejects.toThrow("快照与检查记录不符");
  expect(open).not.toHaveBeenCalled();
});

it("只读或无正文入口不允许写入，离开后晚到结果不能操作下一章", async () => {
  expect(renderHook(() => useContinuityCheckpoint("p1", "f1", true, notice, open)).result.current).toBeUndefined();
  expect(renderHook(() => useContinuityCheckpoint("p1", "f1", false, notice)).result.current).toBeUndefined();
  const h = setup();
  const pending = h.result.current!(item, chapter, current);
  await expect(h.result.current!(item, chapter, current)).rejects.toThrow("正在留版");
  await pending;
  expect(api.novelManuscriptRevisionCreate).toHaveBeenCalledTimes(1);
  open.mockClear();
  const second = h.result.current!(item, chapter, current);
  h.unmount();
  await act(async () => { await second; });
  expect(api.novelManuscriptRevisionCreate).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});
