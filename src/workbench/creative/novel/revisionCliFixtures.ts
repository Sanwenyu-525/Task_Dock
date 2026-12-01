import { vi } from "vitest";
import type { NovelManuscriptRevision, NovelManuscriptRevisionList } from "./revisionsReview";
import type { RevisionData } from "./useRevisionData";

export function revisionFixture(overrides: Partial<NovelManuscriptRevision> = {}): NovelManuscriptRevision {
  return { id: "r1", projectId: "p1", chapterId: "ch1", revision: 1, revisionNo: 1,
    wordCount: 3, charCount: 3, contentSha256: "snapshot-hash", source: "manual", note: "原始稿",
    createdBy: "author", createdAt: "2026-12-02", matchesCurrent: false, ...overrides };
}
export function revisionListFixture(revision = 7, historyRevision = 3): NovelManuscriptRevisionList {
  return { chapter: { id: "ch1", title: "第一章", wordCount: 4, charCount: 4, contentSha256: `body-${revision}`,
    updatedAt: "2026-12-02", revisionCount: 1, revision, historyRevision }, revisions: [revisionFixture()] };
}
export function revisionDataFixture(overrides: Partial<RevisionData> = {}): RevisionData {
  return { scopeReady: true, initialLoaded: true, chapters: [], volumes: [], snapshot: null, chapterId: "ch1",
    list: revisionListFixture(), selectedId: "r1", selected: revisionFixture(), compareId: null, diff: null,
    busy: false, loadError: null, actionError: null, preview: null, previewOpen: false, previewLoading: false, previewError: null,
    setChapterId: vi.fn(), setSelectedId: vi.fn(), setCompareId: vi.fn(), setPreviewError: vi.fn(), setPreviewOpen: vi.fn(),
    loadInitial: vi.fn().mockResolvedValue(undefined), loadVersions: vi.fn().mockResolvedValue(undefined),
    togglePreview: vi.fn().mockResolvedValue(undefined), reload: vi.fn().mockResolvedValue(undefined), ...overrides };
}
