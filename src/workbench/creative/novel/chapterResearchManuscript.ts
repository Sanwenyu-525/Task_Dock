import { researchCapabilities, saveDurableResearch } from "./researchPendingJournal";
import { novelChapterResearchSave, type ChapterResearchAnchor, type ChapterResearchRecord, type ChapterResearchSource } from "./chapterResearchIpc";
import { matchesResearchSourceReceipt, verifiedResearchSave } from "./researchSaveReceipt";
export type { ChapterResearchAnchor } from "./chapterResearchIpc";

type Ref<T> = { current: T };

export interface ChapterResearchTarget {
  manuscript: string;
  anchor: ChapterResearchAnchor | null;
}

export interface ChapterResearchWriter {
  capture: () => ChapterResearchTarget;
  save: (target: ChapterResearchTarget, source: ChapterResearchSource, anchor: ChapterResearchAnchor | null, sessionCurrent?: () => boolean) => Promise<void>;
  locate: (record: ChapterResearchRecord) => boolean;
}

interface ManuscriptScope {
  projectId: string;
  chapterId: string;
  projectRef: Ref<string>;
  chapterRef: Ref<string | null>;
  current: Ref<string>;
  persisted: Ref<string>;
  sha: Ref<string | null>;
  editor: Ref<HTMLTextAreaElement | null>;
  flush: Ref<() => Promise<boolean>>;
  archived: Ref<boolean>;
  mounted: Ref<boolean>;
  resume: (anchor: ChapterResearchAnchor) => void;
}

export function chapterResearchWriter(scope: ManuscriptScope): ChapterResearchWriter {
  const isCurrent = () => scope.mounted.current && scope.projectId === scope.projectRef.current && scope.chapterId === scope.chapterRef.current;

  return {
    capture() {
      const input = scope.editor.current;
      const manuscript = scope.current.current;
      if (!isCurrent() || !input) return { manuscript, anchor: null };
      const start = input.selectionStart;
      const end = input.selectionEnd;
      const text = input.value.slice(start, end);
      return { manuscript, anchor: text.trim() ? { start, end, text } : null };
    },
    async save(target, source, anchor, sessionCurrent = () => true) {
      const checkTarget = () => sessionCurrent() && isCurrent() && !scope.archived.current && target.manuscript === scope.current.current;
      if (!checkTarget()) throw new Error("本章正文已变化，请关闭窗口后重新选择要关联的正文。");
      const frozenSource = { ...source, sourceExcerpts: [...source.sourceExcerpts] };
      const frozenAnchor = anchor ? { ...anchor } : null;
      if (!await scope.flush.current()) throw new Error("正文尚未保存。请先处理正文保存失败或冲突，再记录调研来源。");
      const sha = scope.sha.current;
      if (!checkTarget() || !sha || target.manuscript !== scope.persisted.current) {
        throw new Error("本章正文版本已变化，请关闭窗口后重新选择要关联的正文。");
      }
      const exactScope = {projectId:scope.projectId,targetKind:"chapter" as const,targetId:scope.chapterId,parentId:""};
      const capabilities = await researchCapabilities(exactScope);
      const supportsRequestId = capabilities.requestId;
      if (!checkTarget() || scope.sha.current !== sha || target.manuscript !== scope.persisted.current) {
        throw new Error("本章正文版本已变化，请关闭窗口后重新选择要关联的正文。");
      }
      const canRetry = () => sessionCurrent() && isCurrent() && !scope.archived.current;
      if (capabilities.durable) return saveDurableResearch({projectId:scope.projectId,chapterId:scope.chapterId,
        expectedContentSha256:sha,source:frozenSource,anchor:frozenAnchor},
        () => checkTarget() && scope.sha.current===sha && scope.persisted.current===target.manuscript,canRetry);
      const requestId = supportsRequestId ? crypto.randomUUID() : undefined;
      // Explicit retry invokes this frozen command, never another flush or
      // a re-capture of whichever manuscript is currently displayed.
      await verifiedResearchSave(() => novelChapterResearchSave(scope.projectId, scope.chapterId, sha, frozenSource, frozenAnchor, requestId),
        result => matchesResearchSourceReceipt(result, frozenSource) && result.chapterId === scope.chapterId
          && typeof result.chapterAvailable === "boolean" && typeof result.locationCurrent === "boolean" && result.contentSha256 === sha
          && (frozenAnchor === null ? result.anchor === null : !!result.anchor && result.anchor.start === frozenAnchor.start
            && result.anchor.end === frozenAnchor.end && result.anchor.text === frozenAnchor.text.replace(/\r\n?/g, "\n")), supportsRequestId,async()=>canRetry() && (await researchCapabilities(exactScope)).requestId && canRetry());
    },
    locate(record) {
      const anchor = record.anchor;
      const input = scope.editor.current;
      if (!isCurrent() || !anchor || !input || record.chapterId !== scope.chapterId || !record.locationCurrent ||
        scope.current.current !== scope.persisted.current || record.contentSha256 !== scope.sha.current ||
        input.value.slice(anchor.start, anchor.end) !== anchor.text) return false;
      scope.resume(anchor);
      return true;
    },
  };
}

export function focusResearchManuscript(input: HTMLTextAreaElement, anchor?: ChapterResearchAnchor, alignCenter = false) {
  const { selectionStart, selectionEnd, selectionDirection, scrollTop } = input;
  input.focus({ preventScroll: true });
  if (anchor && input.value.slice(anchor.start, anchor.end) === anchor.text) {
    focusResearchAnchor(input, anchor, alignCenter);
    return;
  }
  input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  input.scrollTop = scrollTop;
}

function focusResearchAnchor(input: HTMLTextAreaElement, anchor: ChapterResearchAnchor, alignCenter = false) {
  input.setSelectionRange(anchor.start, anchor.end);
  if (input.clientHeight === 0 || input.scrollHeight <= input.clientHeight) return;

  // 附到同宽的不可见文本流，以浏览器实际换行定位正文选段。
  const style = window.getComputedStyle(input);
  const mirror = document.createElement("div");
  const tail = document.createElement("span");
  mirror.setAttribute("aria-hidden", "true");
  Object.assign(mirror.style, {
    position: "fixed", insetInlineStart: "-10000px", visibility: "hidden", pointerEvents: "none",
    boxSizing: "border-box", width: `${input.clientWidth}px`, padding: style.padding,
    font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
    wordSpacing: style.wordSpacing, tabSize: style.tabSize, direction: style.direction,
    whiteSpace: style.whiteSpace, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap,
    textIndent: style.textIndent,
  });
  tail.textContent = input.value.slice(anchor.start);
  mirror.append(input.value.slice(0, anchor.start), tail);
  document.body.append(mirror);
  try {
    const target = alignCenter ? input.clientHeight / 2 : input.clientHeight / 3;
    input.scrollTop = Math.max(0, tail.offsetTop - target);
  } finally {
    mirror.remove();
  }
}
