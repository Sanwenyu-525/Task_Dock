import { useLayoutEffect, useState, type RefObject } from "react";
import { novelChapterGet } from "../../../lib/bridge";
import { focusResearchManuscript, type ChapterResearchAnchor } from "./chapterResearchManuscript";
import { textSearchAnchor } from "./NovelTextSearchAnchor";
import type { NovelTextSearchHit } from "./NovelTextSearchIpc";

interface FocusRequest {
  projectId: string;
  chapterId: string;
  anchor?: ChapterResearchAnchor;
  hit?: NovelTextSearchHit;
}

interface WritingFocusScope {
  projectId: string;
  selectedId: string | null;
  chapterReady: boolean;
  drawerActive: boolean;
  textarea: RefObject<HTMLTextAreaElement | null>;
  currentProject: RefObject<string>;
  currentChapter: RefObject<string | null>;
  draft: RefObject<string>;
  hash: RefObject<string | null>;
  flush: RefObject<() => Promise<boolean>>;
  mounted: RefObject<boolean>;
  selectChapter: (id: string) => void;
  engageEditor: () => void;
  rememberPosition: (textarea: HTMLTextAreaElement) => void;
  onChanged: () => void;
}

export function useManuscriptWritingFocus(scope: WritingFocusScope) {
  const [request, setRequest] = useState<FocusRequest | null>(null);

  function requestWritingFocus(anchor?: ChapterResearchAnchor) {
    if (!scope.selectedId) return;
    scope.engageEditor();
    setRequest({ projectId: scope.projectId, chapterId: scope.selectedId, anchor });
  }

  async function openTextSearchHit(hit: NovelTextSearchHit, signal?: AbortSignal): Promise<boolean> {
    if (hit.kind !== "chapter" || hit.chapterId !== hit.id) return false;
    const previousId = scope.currentChapter.current;
    if (!(await scope.flush.current()) || signal?.aborted) return false;
    const { chapter } = await novelChapterGet(hit.id);
    const anchor = textSearchAnchor(chapter.content, chapter.contentSha256 ?? "", hit);
    if (!anchor || signal?.aborted || chapter.projectId !== scope.projectId || scope.currentProject.current !== scope.projectId ||
      !scope.mounted.current || scope.currentChapter.current !== previousId) return false;

    if (previousId === hit.id && !textSearchAnchor(scope.draft.current, scope.hash.current ?? "", hit)) return false;
    scope.selectChapter(hit.id);
    scope.engageEditor();
    setRequest({ projectId: scope.projectId, chapterId: hit.id, anchor, hit });
    return true;
  }

  useLayoutEffect(() => {
    if (!request) return;
    if (request.projectId !== scope.projectId || request.chapterId !== scope.selectedId) {
      setRequest(null);
      return;
    }
    const input = scope.textarea.current;
    if (!scope.chapterReady || scope.drawerActive || !input) return;
    setRequest(null);
    const anchor = request.hit
      ? textSearchAnchor(scope.draft.current, scope.hash.current ?? "", request.hit)
      : request.anchor;
    if (request.hit && !anchor) {
      scope.onChanged();
      return;
    }
    focusResearchManuscript(input, anchor ?? undefined);
    scope.rememberPosition(input);
  }, [request, scope]);

  return { requestWritingFocus, openTextSearchHit };
}
