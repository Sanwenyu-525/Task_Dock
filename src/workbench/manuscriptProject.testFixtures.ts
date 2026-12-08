import type { NovelChapterSummary, NovelVolume } from "../lib/bridge";

/** 两个项目切换用例共用完整的卷、章节与正文归属，避免旧夹具串用项目 ID。 */
export function manuscriptProjectFixture(volume: NovelVolume, first: NovelChapterSummary, firstContent: string) {
  function chapterOf(projectId: string) {
    return projectId === "p2" ? { ...first, id: "p2c1", projectId, title: "P2 第一章" } : first;
  }
  return {
    volumeList: async (projectId: string) => ({ volumes: [{ ...volume, projectId }] }),
    chapterList: async (projectId: string) => ({ chapters: [chapterOf(projectId)] }),
    chapterGet: async (id: string) => ({ chapter: {
      ...chapterOf(id === "p2c1" ? "p2" : "p1"), content: id === "p2c1" ? "P2 正文" : firstContent,
    } }),
  };
}
