import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { novelChapterGet } from "../../../lib/bridge";
import type { ChapterResearchRecord } from "./chapterResearchIpc";
import { focusResearchManuscript, type ChapterResearchAnchor } from "./chapterResearchManuscript";
import { textSearchAnchor } from "./NovelTextSearchAnchor";
import { novelTextSearchSource, type NovelTextSearchHit } from "./NovelTextSearchIpc";
import type { ManuscriptIssueReturn } from "./ManuscriptChapterNavigation";

interface FocusRequest {
  projectId: string;
  chapterId: string;
  anchor?: ChapterResearchAnchor;
  hit?: NovelTextSearchHit;
  researchHash?: string;
}

interface WritingFocusScope {
  projectId: string;
  selectedId: string | null;
  chapterReady: boolean;
  issueReturn?: ManuscriptIssueReturn;
  drawerActive: boolean;
  textarea: RefObject<HTMLTextAreaElement | null>;
  currentProject: RefObject<string>;
  currentChapter: RefObject<string | null>;
  draft: RefObject<string>;
  persisted: RefObject<string>;
  hash: RefObject<string | null>;
  flush: RefObject<() => Promise<boolean>>;
  mounted: RefObject<boolean>;
  // Shared with ordinary directory navigation; even a click on the current
  // chapter cancels older asynchronously resolved search or research intents.
  navigationGeneration: RefObject<number>;
  selectChapter: (id: string) => boolean;
  engageEditor: () => void;
  rememberPosition: (textarea: HTMLTextAreaElement) => void;
  onChanged: (message?: string) => void;
}

export function useManuscriptWritingFocus(scope: WritingFocusScope) {
  const [request, setRequest] = useState<FocusRequest | null>(null);
  const origin = scope.issueReturn?.target;
  const pendingEvidence = useRef(origin?.moduleId === "review" ? origin.evidenceLocation : undefined);

  // 仅在审校明确发起查找时覆盖一次停笔位置。换章、改稿或返回版本页后不再抢焦点。
  useLayoutEffect(() => {
    const location = pendingEvidence.current;
    if (!location) return;
    if (origin?.moduleId !== "review" || location !== origin.evidenceLocation ||
      location.projectId !== scope.projectId || scope.issueReturn?.chapterId !== location.chapterId ||
      (scope.selectedId && scope.selectedId !== location.chapterId)) {
      pendingEvidence.current = undefined;
      return;
    }
    if (!scope.chapterReady || scope.selectedId !== location.chapterId) return;
    const input = scope.textarea.current;
    if (scope.drawerActive || !input) { scope.engageEditor(); return; }
    pendingEvidence.current = undefined;
    const { contentHash, start, end } = location;
    if (!contentHash || contentHash !== scope.hash.current || scope.draft.current !== scope.persisted.current ||
      input.value !== scope.draft.current.replace(/\r\n?/g, "\n") ||
      !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > input.value.length) {
      input.setSelectionRange(input.selectionStart, input.selectionStart);
      scope.onChanged("正文已变化，未定位原证据。请返回审校问题重新查找。");
      return;
    }
    focusResearchManuscript(input, { start, end, text: input.value.slice(start, end) });
    scope.rememberPosition(input);
  }, [scope, origin]);

  function requestWritingFocus(anchor?: ChapterResearchAnchor) {
    if (!scope.selectedId) return;
    scope.engageEditor();
    setRequest({ projectId: scope.projectId, chapterId: scope.selectedId, anchor });
  }

  async function openTextSearchHit(hit: NovelTextSearchHit, signal?: AbortSignal): Promise<boolean> {
    if (hit.kind !== "chapter" || hit.chapterId !== hit.id) return false;
    const previousId = scope.currentChapter.current;
    const token = ++scope.navigationGeneration.current;
    const active = () => !signal?.aborted && scope.mounted.current &&
      scope.navigationGeneration.current === token && scope.currentProject.current === scope.projectId &&
      scope.currentChapter.current === previousId;
    if (!active() || !(await scope.flush.current()) || !active()) return false;
    const previousDraft = scope.draft.current;
    const chapter = await novelTextSearchSource(scope.projectId, hit);
    const anchor = textSearchAnchor(chapter.content, chapter.contentHash, hit);
    if (!anchor || signal?.aborted || chapter.kind !== "chapter" || chapter.id !== hit.id ||
      chapter.projectId !== scope.projectId || chapter.volumeId !== hit.volumeId ||
      !active() || scope.draft.current !== previousDraft || scope.draft.current !== scope.persisted.current) return false;

    if (previousId === hit.id && !textSearchAnchor(scope.draft.current, scope.hash.current ?? "", hit)) return false;
    if (!scope.selectChapter(hit.id)) return false;
    scope.engageEditor();
    setRequest({ projectId: scope.projectId, chapterId: hit.id, anchor, hit });
    return true;
  }

  async function openResearchRecord(record: ChapterResearchRecord, signal?: AbortSignal): Promise<boolean> {
    const origin = scope.currentChapter.current;
    const token = ++scope.navigationGeneration.current;
    const active = () => !signal?.aborted && scope.mounted.current && scope.currentProject.current === scope.projectId
      && scope.navigationGeneration.current === token && scope.currentChapter.current === origin;
    if (!record.chapterAvailable || !active() || !await scope.flush.current() || !active()) return false;
    const previousDraft = scope.draft.current;
    const { chapter } = await novelChapterGet(record.chapterId, scope.projectId);
    if (!active() || scope.draft.current !== previousDraft || scope.draft.current !== scope.persisted.current) return false;
    if (chapter.id !== record.chapterId || chapter.projectId !== scope.projectId) {
      throw new Error("当前作品中找不到登记的章节。");
    }
    const anchor = record.locationCurrent ? record.anchor : null;
    if (anchor && (chapter.contentSha256 !== record.contentSha256 ||
      chapter.content.replace(/\r\n?/g, "\n").slice(anchor.start, anchor.end) !== anchor.text)) {
      throw new Error("登记后正文已变化，请重新打开调研记录，查看当前正文。");
    }
    if (chapter.id === origin && scope.draft.current !== chapter.content) {
      throw new Error("当前编辑器与已保存正文不一致，请先核对正文。");
    }
    if (!scope.selectChapter(chapter.id)) return false;
    scope.engageEditor();
    setRequest({ projectId: scope.projectId, chapterId: chapter.id,
      ...(anchor && { anchor, researchHash: record.contentSha256 }) });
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
    const persistedBody = scope.draft.current === scope.persisted.current &&
      input.value === scope.draft.current.replace(/\r\n?/g, "\n");
    if (request.anchor && request.researchHash && (!persistedBody || scope.hash.current !== request.researchHash ||
      input.value.slice(request.anchor.start, request.anchor.end) !== request.anchor.text)) {
      scope.onChanged("正文已变化，原调研选段无法定位。");
      return;
    }
    const anchor = request.hit
      ? textSearchAnchor(scope.draft.current, scope.hash.current ?? "", request.hit)
      : request.anchor;
    if (request.hit && (!persistedBody || !anchor)) {
      scope.onChanged();
      return;
    }
    focusResearchManuscript(input, anchor ?? undefined);
    scope.rememberPosition(input);
  }, [request, scope]);

  return { requestWritingFocus, openTextSearchHit, openResearchRecord };
}
