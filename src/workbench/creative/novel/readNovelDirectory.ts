import type { NovelDirectoryPage, NovelDirectoryPageRequest } from "../../../lib/contracts/models/novel-directory";

const PAGE_SIZE = 1000;
export class UnsupportedChapterPagingError extends Error {}
type ProjectRow = { id: string; projectId: string };
type ChapterRow = ProjectRow & { volumeId: string | null; sortOrder: number; createdAt: string };

/** 同一份卷章目录分批传输。调用者只会收到完整结果，关闭或换项目后停止请求后续页。 */
export async function readNovelChapterPages<C extends ChapterRow, V extends ProjectRow>(
  projectId: string,
  listChapters: (projectId: string, page: NovelDirectoryPageRequest) => Promise<NovelDirectoryPage<C, V>>,
  isCurrent: () => boolean = () => true,
) {
  function checkScope() {
    if (!isCurrent()) throw new Error("已离开当前卷章目录。");
  }
  checkScope();
  const first = await listChapters(projectId, { limit: PAGE_SIZE, offset: 0, directorySnapshot: true });
  checkScope();
  if (!Array.isArray(first?.chapters)) throw new Error("章节数据返回为空");
  const volumes = first.volumes;
  const tokens = first.pageTokens;
  if (first.truncated && (!tokens?.length || !volumes)) {
    throw new UnsupportedChapterPagingError("当前桌面版本无法核对后续章节，请更新后重新读取目录。");
  }
  const seen = new Set<string>();
  const chapters: C[] = [];
  function append(page: NovelDirectoryPage<C, V>, hasMore: boolean) {
    if (Boolean(page.truncated) !== hasMore || (hasMore && page.chapters.length !== PAGE_SIZE)) {
      throw new Error("卷章目录在读取期间有变化，请重新读取。");
    }
    for (const row of page.chapters) {
      if (row.projectId !== projectId || seen.has(row.id)) {
        throw new Error("章节顺序或卷归属不一致，请重新读取。");
      }
      seen.add(row.id);
      chapters.push(row);
    }
  }
  const later = tokens ?? [];
  append(first, later.length > 0);
  for (const [index, token] of later.entries()) {
    checkScope();
    const page = await listChapters(projectId, { limit: PAGE_SIZE, offset: (index + 1) * PAGE_SIZE, expectedPageToken: token });
    checkScope();
    if (!page.chapters.length) throw new Error("后续章节页为空，请重新读取目录。");
    append(page, index + 1 < later.length);
  }
  return { chapters, volumes };
}

export async function readNovelDirectory<C extends ChapterRow, V extends ProjectRow>(
  projectId: string,
  listChapters: (projectId: string, page: NovelDirectoryPageRequest) => Promise<NovelDirectoryPage<C, V>>,
  listVolumes: (projectId: string) => Promise<{ volumes: V[]; truncated?: boolean }>,
  isCurrent: () => boolean = () => true,
) {
  const directory = await readNovelChapterPages(projectId, listChapters, isCurrent);
  const { chapters } = directory;
  let volumes = directory.volumes;
  if (!volumes) {
    if (!isCurrent()) throw new Error("已离开当前卷章目录。");
    const legacy = await listVolumes(projectId);
    if (!isCurrent()) throw new Error("已离开当前卷章目录。");
    if (!Array.isArray(legacy?.volumes) || legacy.truncated) throw new Error("卷目录未完整加载，请重新读取。");
    volumes = legacy.volumes;
  }
  const volumeOrder = new Map<string | null, number>(volumes.map((row, index) => [row.id, index]));
  if (volumes.some(volume => volume.projectId !== projectId) || volumeOrder.size !== volumes.length ||
      chapters.some(row => row.volumeId !== null && !volumeOrder.has(row.volumeId))) {
    throw new Error("章节顺序或卷归属不一致，请重新读取。");
  }
  volumeOrder.set(null, volumes.length);
  const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  chapters.sort((a, b) => volumeOrder.get(a.volumeId)! - volumeOrder.get(b.volumeId)! ||
    a.sortOrder - b.sortOrder || compareText(a.createdAt, b.createdAt) || compareText(a.id, b.id));
  return { chapters, volumes };
}
