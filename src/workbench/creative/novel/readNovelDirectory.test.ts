import { expect, it, vi } from "vitest";
import { readNovelDirectory } from "./readNovelDirectory";
import type { NovelDirectoryPage, NovelDirectoryPageRequest } from "../../../lib/contracts/models/novel-directory";

const volume = { id: "v", projectId: "p", title: "卷", sortOrder: 0 };
const chapter = (id: string, volumeId: string | null = "v") => ({
  id, projectId: "p", title: id, volumeId, sortOrder: 0, createdAt: id,
});
type Page = NovelDirectoryPage<ReturnType<typeof chapter>, typeof volume>;
const first = (): Page => ({ chapters: Array.from({ length: 1000 }, (_, i) => chapter(String(i))),
  truncated: true, volumes: [volume], pageTokens: ["tail"] });
const list = () => vi.fn<(project: string, request: NovelDirectoryPageRequest) => Promise<Page>>();

it("卷章来自同一轮，后续只校验对应页令牌，未分卷排在目录末尾", async () => {
  const initial = first();
  initial.chapters[0] = chapter("序章", null);
  const read = list().mockResolvedValueOnce(initial).mockResolvedValueOnce({ chapters: [chapter("终章")], truncated: false });
  const readVolumes = vi.fn();
  const directory = await readNovelDirectory("p", read, readVolumes);
  expect(directory.chapters).toHaveLength(1001);
  expect(directory.chapters.at(-1)?.id).toBe("序章");
  expect(readVolumes).not.toHaveBeenCalled();
  expect(read.mock.calls).toEqual([["p", { offset: 0, limit: 1000, directorySnapshot: true }],
    ["p", { offset: 1000, limit: 1000, expectedPageToken: "tail" }]]);
});

it("拒绝截断的旧后端以及重复、短页和跨项目结果", async () => {
  const readVolumes = vi.fn();
  for (const result of [
    { ...first(), volumes: undefined, pageTokens: undefined },
    { ...first(), chapters: [chapter("missing")] },
    { chapters: [chapter("1"), chapter("1")], volumes: [volume], pageTokens: [], truncated: false },
    { chapters: [{ ...chapter("1"), projectId: "else" }], volumes: [volume], pageTokens: [], truncated: false },
  ]) {
    await expect(readNovelDirectory("p", list().mockResolvedValue(result), readVolumes)).rejects.toThrow();
  }
});

it("切项目后丢弃已发出的页，不再发下一批请求", async () => {
  const initial = { ...first(), pageTokens: ["two", "three"] };
  let active = true;
  let finish!: (page: Page) => void;
  const read = list().mockResolvedValueOnce(initial).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const loading = readNovelDirectory("p", read, vi.fn(), () => active);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  active = false; finish(initial);
  await expect(loading).rejects.toThrow("已离开");
  expect(read).toHaveBeenCalledTimes(2);
});
