//! 小说概览组件测试共用的统计快照，不由生产入口导入。
import type { NovelOverviewStats } from "./types";

export function overviewStatsFixture(input: Partial<NovelOverviewStats> = {}): NovelOverviewStats {
  return {
    volumes: 2,
    chapters: 12,
    words: 345_678,
    characters: 18,
    locations: 7,
    worldviews: 24,
    recentChapters: 3,
    recentWords: 12_000,
    lastChapter: {
      chapterId: "ch-12",
      title: "第十二章 山门之变",
      volumeTitle: "第二卷 深空迷航",
      wordCount: 4321,
      updatedAt: "2026-11-22T21:30:00+08:00",
    },
    targetWords: null,
    targetUpdatedAt: null,
    goalRevision: 0,
    ...input,
  };
}
