import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EmptyState } from "../../../components/ui";
import { X, RefreshCw, MapPin, AlertTriangle, CircleAlert, ChevronDown, Plus, Copy } from "lucide-react";
import { copyText } from "../../../lib/clipboard";
import { radioTabIndex, useRovingRadioGroup } from "../../../components/ui/radioGroup";
import { classifyAnnotationKind, isExplicitAnnotation, type AnnotationKind } from "./annotationKind";
import type { ChapterResearchAnchor } from "./chapterResearchManuscript";
import "./manuscriptAnnotations.css";
import { novelAnnotationKindVersion, novelAnnotationList, novelAnnotationWrite, type AnnotationFields, type AnnotationRow, type AnnotationWrite } from "./annotationIpc";
import { errorText } from "./shared";
import type { ManuscriptSavedMark } from "./ManuscriptSelectionBackdrop";
import { AnnotationRevisionEvidenceAction } from "./AnnotationRevisionEvidenceAction";
import { readAnnotationAdoptionList, type AnnotationAdoptionList, type AnnotationApplyHandler, type AnnotationApplyReceiptHandler, type AnnotationApplyObservation } from "./annotationRevisionApplyIpc";

type CaptureIntent = AnnotationKind;
export type AnnotationCapture = { manuscript: string; paragraphIndex: number; excerpt: string; intent?: CaptureIntent };
type Edit = { id: string; rev: number; fields: AnnotationFields; intent: CaptureIntent | null; initialDraft?: string; initialCaptureGeneration?: number };
type FrozenNewAnchor = {
  key: string; generation: number; draft: string; capture: AnnotationCapture;
  projectId: string; chapterId: string; kind: CaptureIntent; chapterHash: string | null; anchorHash: string | null;
};
type KindCapability = "checking" | "supported" | "unverified";
const kindLabel = (kind: AnnotationKind | null) => kind === "annotation" ? "批注" : kind === "excerpt" ? "摘录" : "类型未知";
type Props = { projectId: string; chapterId: string; chapterTitle: string; draft: string;
  capture: AnnotationCapture | null; readOnly: boolean; onClose: () => void;
  onLocate?: (anchor: ChapterResearchAnchor, manuscript: string) => void; visible?: boolean; onShowContext?: () => void; onApply?: AnnotationApplyHandler; onCheckApplyReceipt?: AnnotationApplyReceiptHandler; observedReceipt?: AnnotationApplyObservation; revisionImpact?: ReactNode; onSavedMarks?: (draft: string, marks: readonly ManuscriptSavedMark[]) => void };

type AnnotationSelection = { capture: AnnotationCapture; reason: null } | { capture: null; reason: string };

function uniqueQuoteOffset(line: string, quote: string): number {
  const at = line.indexOf(quote);
  return at < 0 || line.indexOf(quote, at + 1) >= 0 ? -1 : at;
}

/** 当前持久化协议只有段号/引文及内容指纹，未保存同段内的出现位置。
 * 与历史定位共用唯一性契约，避免记录一条明知无法对应实际选区的锚点。 */
export function inspectAnnotationSelection(input: HTMLTextAreaElement | null): AnnotationSelection {
  const invalid = (reason: string): AnnotationSelection => ({ capture: null, reason });
  if (!input) return invalid("请先选中需要记录的原文。");
  const manuscript = input.value;
  const start = input.selectionStart, end = input.selectionEnd;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > manuscript.length || end <= start) {
    return invalid("请先选中需要记录的原文。");
  }
  const selected = manuscript.slice(start, end).trim();
  if (!selected) return invalid("请选中有效原文，而不是空白。");
  if (/[\r\n]/.test(selected)) return invalid("批注和摘录需要选中同一段原文。");
  if (selected.length > 120) return invalid("原文最多 120 字，请缩短选段。");
  // 程序化选区可能切开 UTF-16 代理对，不能把半个字符写作无法往返的引文。
  if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(selected)) {
    return invalid("选区截断了字符，请重新选中完整原文。");
  }
  let offset = 0, paragraphIndex = 0;
  for (const line of manuscript.split("\n")) {
    const trimmed = line.trim();
    if (trimmed && start >= offset && end <= offset + line.length) {
      if (uniqueQuoteOffset(line, selected) < 0) return invalid("引文在本段重复出现，请扩大或调整选段至唯一原文。");
      return { capture: { manuscript, paragraphIndex, excerpt: selected }, reason: null };
    }
    if (trimmed) paragraphIndex++;
    offset += line.length + 1;
  }
  return invalid("批注和摘录需要选中同一段原文。");
}
export function captureAnnotation(input: HTMLTextAreaElement | null): AnnotationCapture | null {
  return inspectAnnotationSelection(input).capture;
}

/** 原生 select 可在显式点击菜单后再次报告同一个选区；保留同一对象及作者明确选择的 intent。 */
export function retainAnnotationCapture(previous: AnnotationCapture | null, current: AnnotationCapture | null): AnnotationCapture | null {
  return previous && current && previous.manuscript === current.manuscript &&
    previous.paragraphIndex === current.paragraphIndex && previous.excerpt === current.excerpt ? previous : current;
}
/** The desktop editor normalizes CRLF and lone CR; mobile counts nonempty LF
 * lines. A raw-hash record has no client tag, so veto a different possible mobile
 * target rather than showing the wrong same-text selection. */
function conflictingReaderTarget(raw: string, paragraphIndex: number, quote: string, desktopStart: number): boolean {
  if (!raw.slice(0, desktopStart).includes("\r")) return false;
  let offset = 0, index = 0;
  for (const line of raw.split("\n")) {
    const end = offset + line.length + Number(offset + line.length < raw.length);
    if (line.trim()) {
      if (index === paragraphIndex) {
        if (desktopStart >= offset && desktopStart < end) return false;
        // Mobile collapses whitespace only to detect an alternative target, never
        // to choose a replacement range or display a guessed mark.
        return line.trim().replace(/\s+/g, " ").includes(quote);
      }
      index++;
    }
    offset = end;
  }
  return false;
}

export function annotationLocation(draft: string, chapterHash: string | null, row: AnnotationRow, normalizedHash: string | null = null): ChapterResearchAnchor | null {
  const quote = row.fields.excerpt, claimed = row.fields.chapterHash;
  if (!chapterHash || !claimed || (claimed !== chapterHash && claimed !== normalizedHash) || !quote || /[\r\n]/.test(quote) ||
      !Number.isSafeInteger(row.fields.paragraphIndex) || row.fields.paragraphIndex < 0) return null;
  let normalizedOffset = 0, index = 0;
  // Keep both raw UTF-16 indices (for reader ambiguity) and normalized textarea
  // offsets (for actual setSelectionRange), without fuzzy quote matching.
  for (const part of draft.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    const line = part[1];
    if (line.trim()) {
      if (index === row.fields.paragraphIndex) {
        const at = uniqueQuoteOffset(line, quote);
        if (at < 0) return null;
        if (part.index === undefined) return null;
        const rawStart = part.index + at;
        if (claimed === chapterHash && conflictingReaderTarget(draft, index, quote, rawStart)) return null;
        return { start: normalizedOffset + at, end: normalizedOffset + at + quote.length, text: quote };
      }
      index++;
    }
    normalizedOffset += line.length + (part[2] ? 1 : 0);
  }
  return null;
}
async function sha(value: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

/** Only live scoped rows with exact chapter and quote hashes and a unique paragraph
 * location can become persistent body marks. Unknown or stale records remain in the inspector. */
export async function verifiedAnnotationMarks(projectId: string, chapterId: string, draft: string, chapterHash: string | null, rows: readonly AnnotationRow[]): Promise<ManuscriptSavedMark[]> {
  if (!chapterHash || await sha(draft) !== chapterHash) return [];
  const normalized = draft.replace(/\r\n?/g, "\n");
  const normalizedHash = normalized === draft ? chapterHash : await sha(normalized);
  const results = await Promise.all(rows.map(async (row): Promise<ManuscriptSavedMark | null> => {
    if (row.entity !== "novel_annotation" || row.deleted || row.fields.projectId !== projectId || row.fields.chapterId !== chapterId || !row.fields.anchorHash) return null;
    const classification = classifyAnnotationKind(row.fields);
    if (classification.provenance === "unknown") return null;
    const range = annotationLocation(draft, chapterHash, row, normalizedHash);
    if (!range || await sha(row.fields.excerpt) !== row.fields.anchorHash) return null;
    return { start: range.start, end: range.end,
      kind: classification.provenance === "legacy" ? "legacy" : classification.kind };
  }));
  return results.filter((mark): mark is ManuscriptSavedMark => mark !== null);
}

// Keep the exact frozen request across dialog closure/chapter switch for this app session.
// No automatic rebasing or new IDs after an unknown response.
const unresolved = new Map<string, AnnotationWrite>();
const keyFor = (projectId: string, chapterId: string) => JSON.stringify([projectId, chapterId]);

export function ManuscriptAnnotations({ projectId, chapterId, chapterTitle, draft, capture, readOnly, onClose, onLocate, visible: shown = true, onShowContext, onApply, onCheckApplyReceipt, observedReceipt, revisionImpact, onSavedMarks }: Props) {
  const key = keyFor(projectId, chapterId);
  const [rows, setRows] = useState<AnnotationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [kindCapability, setKindCapability] = useState<KindCapability>("checking");
  const capabilityRef = useRef<KindCapability>("checking");
  const capabilityGeneration = useRef(0);
  const [copyStatus, setCopyStatus] = useState("");
  const kindChoice = useRovingRadioGroup();
  const aiGroupId = useId();
  const [aiOpen, setAiOpen] = useState<string | null>(null);
  // Once visited, retain pending/preview state even when another row is expanded.
  const [aiVisited, setAiVisited] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState(() => unresolved.get(key) ?? null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AnnotationRow | null>(null);
  const [conflict, setConflict] = useState(false);
  const [hashResult, setHashResult] = useState<{ draft: string; hash: string | null; normalizedHash: string | null } | null>(null);
  const chapterHash = hashResult?.draft === draft ? hashResult.hash : null;
  const normalizedHash = hashResult?.draft === draft ? hashResult.normalizedHash : null;
  const adoptionEnabled = !!onApply || !!onCheckApplyReceipt;
  const [adoption, setAdoption] = useState<{ key: string; hash: string; result?: AnnotationAdoptionList; failed?: boolean } | null>(null);
  const adoptionResult = adoption?.key === key && adoption.hash === chapterHash ? adoption.result : undefined;
  const adoptionError = adoption?.key === key && adoption.hash === chapterHash && adoption.failed;
  const active = useRef(false);
  const writing = useRef(false);
  const reading = useRef(false);
  const readGeneration = useRef(0);
  const visible = useRef<HTMLDivElement>(null);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const marksRequestedRef = useRef(!!onSavedMarks);
  marksRequestedRef.current = !!onSavedMarks;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const currentCapture = useRef({ draft, capture, key, generation: 0 });
  if (currentCapture.current.draft !== draft || currentCapture.current.capture !== capture || currentCapture.current.key !== key) {
    currentCapture.current = { draft, capture, key, generation: currentCapture.current.generation + 1 };
  }
  const openedCapture = useRef<AnnotationCapture | null>(null);

  async function checkKindCapability() {
    const generation = ++capabilityGeneration.current;
    const observe = (next: KindCapability) => {
      if (!active.current || generation !== capabilityGeneration.current || currentCapture.current.key !== key) return false;
      capabilityRef.current = next;
      setKindCapability(next);
      return next === "supported";
    };
    observe("checking");
    try {
      const version = await novelAnnotationKindVersion();
      return observe(version === 2 ? "supported" : "unverified");
    } catch { return observe("unverified"); }
  }

  async function copyUnknownQuote(row: AnnotationRow) {
    if (typeof row.fields.excerpt !== "string") return;
    const current = () => active.current && currentCapture.current.key === key;
    try { const ok = await copyText(row.fields.excerpt); if (current()) setCopyStatus(ok ? "已复制原文" : "复制失败，请重试。"); }
    catch { if (current()) setCopyStatus("复制失败，请重试。"); }
  }

  async function refresh() {
    if (reading.current || writing.current || !active.current) return;
    reading.current = true;
    const gen = ++readGeneration.current;
    try {
      const next = await novelAnnotationList(projectId, chapterId);
      if (active.current && gen === readGeneration.current) {
        setRows(next.filter(row => row.entity === "novel_annotation" && !row.deleted &&
          row.fields.projectId === projectId && row.fields.chapterId === chapterId));
        setLoadError("");
      }
    } catch (cause) {
      if (active.current && gen === readGeneration.current) setLoadError(errorText(cause));
    } finally {
      reading.current = false;
      if (active.current) {
        if (gen === readGeneration.current) setLoading(false);
        else if (!writing.current) void refresh();
      }
    }
  }

  useEffect(() => {
    active.current = true;
    void checkKindCapability();
    void refresh();
    const timer = window.setInterval(() => {
      if ((shownRef.current || marksRequestedRef.current) && document.visibilityState === "visible") void refresh();
    }, 5000);
    return () => { active.current = false; ++readGeneration.current; ++capabilityGeneration.current; clearInterval(timer); };
  }, [key]);

  useEffect(() => {
    let current = true;
    setHashResult(null);
    const normalized = draft.replace(/\r\n?/g, "\n");
    const raw = sha(draft);
    void Promise.all([raw, normalized === draft ? raw : sha(normalized)]).then(([hash, normalizedHash]) => { if (current) setHashResult({ draft, hash, normalizedHash }); }).catch(() => {
      if (current) setHashResult({ draft, hash: null, normalizedHash: null });
    });
    return () => { current = false; };
  }, [draft]);

  // Body and inspector consume the same scoped row read. Never expose an old hash
  // while a draft changes, and omit unverified/ambiguous anchors rather than guessing.
  useEffect(() => {
    if (!onSavedMarks) return;
    if (loading || loadError || !chapterHash) { onSavedMarks(draft, []); return; }
    let active = true;
    void verifiedAnnotationMarks(projectId, chapterId, draft, chapterHash, rows).then(marks => {
      if (active) onSavedMarks(draft, marks);
    }).catch(() => { if (active) onSavedMarks(draft, []); });
    return () => { active = false; };
  }, [onSavedMarks, projectId, chapterId, draft, chapterHash, rows, loading, loadError]);

  // A separate private author read leaves ordinary sync annotations unchanged.
  // Scope/hash/revision masking prevents old async results from showing as current.
  useEffect(() => {
    if (!adoptionEnabled || !shown || !chapterHash || !rows.length) return;
    let current = true;
    void readAnnotationAdoptionList(projectId, chapterId, chapterHash).then(result => {
      if (current) setAdoption({ key, hash: chapterHash, result });
    }).catch(() => {
      if (current) setAdoption({ key, hash: chapterHash, failed: true });
    });
    return () => { current = false; };
  }, [adoptionEnabled, shown, key, chapterHash, rows, observedReceipt]);

  function location(row: AnnotationRow) {
    if (row.fields.projectId !== projectId || row.fields.chapterId !== chapterId) return null;
    return annotationLocation(draft, chapterHash, row, normalizedHash);
  }
  const matchingIds = rows.filter(row => capture?.manuscript === draft.replace(/\r\n?/g, "\n") &&
    capture.paragraphIndex === row.fields.paragraphIndex && capture.excerpt === row.fields.excerpt && location(row))
    .map(row => row.id);
  const matchedKinds = rows.filter(row => matchingIds.includes(row.id)).map(row => classifyAnnotationKind(row.fields));
  const hasMatchingExcerpt = matchedKinds.some(value => value.provenance === "explicit" && value.kind === "excerpt");
  const matchedLabel = matchedKinds.length > 0 && matchedKinds.every(value => value.provenance === "explicit" && value.kind === "excerpt")
    ? "摘录" : matchedKinds.length > 0 && matchedKinds.every(value => value.provenance === "explicit" && value.kind === "annotation") ? "批注" : "记录";
  const matchKey = JSON.stringify(matchingIds);
  useEffect(() => {
    if (!shown || !matchingIds.length) return;
    visible.current?.querySelector<HTMLElement>("[data-annotation-match=true]")?.scrollIntoView?.({ block: "nearest" });
  }, [shown, matchKey]);
  useEffect(() => { if (shown) void refresh(); }, [shown]);

  async function newEdit(intent: CaptureIntent = "annotation") {
    if (!capture || readOnly || pending || edit || writing.current) return;
    if (intent === "excerpt" && (loading || loadError || !chapterHash || hasMatchingExcerpt)) return;
    if (capture.manuscript !== draft.replace(/\r\n?/g, "\n")) {
      setError("正文已改变，请返回并重新选择原文。"); return;
    }
    const generation = currentCapture.current.generation;
    writing.current = true; setBusy(true); setError(""); setConflict(false);
    try {
      // With lone CR the textarea's actual LF representation proves desktop
      // paragraph numbering; CRLF-only raw proof remains compatible with both clients.
      const source = /\r(?!\n)/.test(draft) ? capture.manuscript : draft;
      const [anchorHash, chapterHash] = await Promise.all([sha(capture.excerpt), sha(source)]);
      if (!active.current || readOnlyRef.current) return;
      if (currentCapture.current.generation !== generation || currentCapture.current.key !== key ||
          currentCapture.current.draft !== draft || currentCapture.current.capture !== capture) {
        setError("正文或选段已改变，请重新选择原文。"); return;
      }
      if (intent === "excerpt" && (!anchorHash || !chapterHash)) {
        setError("当前无法核验原文指纹，未创建摘录。"); return;
      }
      setEdit({ id: crypto.randomUUID(), rev: 0, intent, initialDraft: draft, initialCaptureGeneration: generation, fields: { projectId, chapterId,
        paragraphIndex: capture.paragraphIndex, excerpt: capture.excerpt, note: "", anchorHash, chapterHash, timestamp: Date.now(), kind: intent } });
    } catch (cause) { if (active.current) setError(errorText(cause)); }
    finally { writing.current = false; if (active.current) setBusy(false); }
  }

  // An explicit contextual annotation or excerpt opens an inline editor, never writes on mount.
  // Wait until the scoped rows and current manuscript hash are known so an existing
  // exact selection can be shown instead of silently creating a duplicate.
  useEffect(() => {
    if (!shown || !capture?.intent || openedCapture.current === capture ||
      loading || hashResult?.draft !== draft) return;
    openedCapture.current = capture;
    if (!readOnly && !pending && !edit && !busy && !loadError && (capture.intent === "annotation" || !hasMatchingExcerpt)) {
      if (!chapterHash) setError(capture.intent === "excerpt" ? "当前无法核验原文指纹，未创建摘录。" : "当前无法核验原文指纹，未创建批注。");
      else void newEdit(capture.intent);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, capture, loading, hashResult, draft, readOnly, pending, edit, busy, loadError, matchKey, hasMatchingExcerpt]);

  function matchesFrozenAnchor(request: AnnotationWrite, original: FrozenNewAnchor) {
    const live = currentCapture.current;
    return live.key === original.key && live.generation === original.generation &&
      live.draft === original.draft && live.capture === original.capture &&
      original.capture.manuscript === original.draft.replace(/\r\n?/g, "\n") &&
      request.projectId === original.projectId && request.chapterId === original.chapterId &&
      request.fields.projectId === original.projectId && request.fields.chapterId === original.chapterId &&
      request.fields.paragraphIndex === original.capture.paragraphIndex && request.fields.excerpt === original.capture.excerpt &&
      request.fields.kind === original.kind && request.fields.chapterHash === original.chapterHash && request.fields.anchorHash === original.anchorHash;
  }

  async function submit(request: AnnotationWrite, freshAnchor?: FrozenNewAnchor) {
    if (readOnlyRef.current || writing.current || currentCapture.current.key !== key) return;
    const classification = classifyAnnotationKind(request.fields);
    if (classification.provenance === "unknown" ||
        (classification.provenance === "explicit" && capabilityRef.current !== "supported")) {
      setError("当前运行版本尚未核实批注类型支持，已保留输入。请更新后刷新。");
      return;
    }
    writing.current = true;
    ++readGeneration.current;
    setBusy(true); setError(""); setConflict(false);
    // Lock while checking the actual runtime again. A failed read-only version
    // check has not sent a write and must not manufacture an unknown receipt.
    const retryingOriginal = unresolved.get(key) === request;
    const preflightFailure = retryingOriginal ? "本次重试未发送，原请求仍待确认，已保留原请求。"
      : "本次操作未发送：运行版本尚未核实类型支持，已保留输入或原记录。";
    let dispatched = false;
    try {
      if (classification.provenance === "explicit") {
        const supported = await checkKindCapability();
        if (!active.current || currentCapture.current.key !== key) return;
        if (!supported || readOnlyRef.current) {
          setError(preflightFailure);
          return;
        }
      }
      if (!retryingOriginal && request.baseRevision === 0 && !request.deleted &&
          (!freshAnchor || !matchesFrozenAnchor(request, freshAnchor))) {
        setError("正文或选段已改变，本次操作未发送，已保留输入。请重新选择原文。");
        return;
      }
      unresolved.set(key, request); setPending(request);
      dispatched = true;
      // A late read from before the write must not overwrite a newer server result.
      const reply = await novelAnnotationWrite(request);
      const ack = reply.ack.includes(request.operationId);
      const failure = reply.conflicts.find(row => row.op_id === request.operationId);
      if (!ack && !failure) throw new Error("未收到明确保存回执");
      unresolved.delete(key);
      if (!active.current) return;
      setPending(null);
      if (ack) {
        setEdit(null); setConfirmDelete(null);
      } else {
        const typedRejected = classification.provenance === "explicit" && failure?.reason === "invalid_patch";
        setConflict(!typedRejected);
        setError(failure?.reason === "stale_revision"
          ? "批注已被另一端修改或删除。已保留你的输入，请刷新核对，不会覆盖另一端。"
          : typedRejected ? "新版类型写入未被接受，已保留输入。请刷新核对运行版本。" : "无法保存批注：" + failure?.reason);
        if (!request.deleted) setEdit(current => ({ id: request.id, rev: request.baseRevision,
          fields: request.fields, intent: classification.provenance === "explicit" ? classification.kind : null,
          initialDraft: current?.id === request.id ? current.initialDraft : undefined,
          initialCaptureGeneration: current?.id === request.id ? current.initialCaptureGeneration : undefined }));
        if (typedRejected) void checkKindCapability();
        setConfirmDelete(null);
      }
    } catch (cause) {
      if (active.current) setError(dispatched ? "保存结果未确认，可用原请求重试：" + errorText(cause)
        : preflightFailure + " " + errorText(cause));
    } finally {
      writing.current = false;
      if (active.current) { setBusy(false); void refresh(); }
    }
  }

  function persist(current: Edit, deleted: boolean) {
    if (readOnly || conflict || busy || pending || writing.current) return;
    const classification = classifyAnnotationKind(current.fields);
    if (classification.provenance === "unknown") {
      setError("记录类型未核实，只能查看和复制。"); return;
    }
    if (!deleted && (!current.intent ||
        (classification.provenance === "explicit" && classification.kind !== current.intent))) {
      setError("请明确确认记录类型。"); return;
    }
    const typedWrite = !deleted || classification.provenance === "explicit";
    if (typedWrite && capabilityRef.current !== "supported") {
      setError("当前运行版本尚未核实批注类型支持，已保留输入。请更新后刷新。"); return;
    }
    if (!deleted && current.intent === "annotation" && !current.fields.note.trim()) {
      setError("请输入批注内容。"); return;
    }
    // New annotations may be composed while the author edits the manuscript. Never
    // submit the old anchor, even on platforms without Web Crypto. Existing rows
    // and exact retries retain their original revision semantics.
    if (!deleted && current.rev === 0 && current.intent === "annotation" && current.initialDraft !== draft) {
      setError("正文已改变，已保留批注输入，请重新选择原文后保存。"); return;
    }
    if (!deleted && current.rev === 0 && current.intent === "excerpt" &&
        (!chapterHash || !current.fields.chapterHash || (current.fields.chapterHash !== chapterHash && current.fields.chapterHash !== normalizedHash))) {
      setError("正文已改变，已保留摘录输入，请重新核对原文后保存。"); return;
    }
    let freshAnchor: FrozenNewAnchor | undefined;
    if (!deleted && current.rev === 0) {
      const live = currentCapture.current;
      if (!current.intent || !live.capture || current.initialDraft !== live.draft ||
          current.initialCaptureGeneration !== live.generation || current.fields.paragraphIndex !== live.capture.paragraphIndex ||
          current.fields.excerpt !== live.capture.excerpt) {
        setError("正文或选段已改变，已保留输入。请重新选择原文。");
        return;
      }
      freshAnchor = { key, generation: live.generation, draft: live.draft, capture: live.capture,
        projectId, chapterId, kind: current.intent, chapterHash: current.fields.chapterHash, anchorHash: current.fields.anchorHash };
    }
    const fields = deleted ? { ...current.fields, timestamp: Date.now() }
      : { ...current.fields, kind: current.intent, timestamp: Date.now() };
    void submit({ projectId, chapterId, id: current.id, baseRevision: current.rev,
      operationId: crypto.randomUUID(), fields, deleted }, freshAnchor);
  }

  return <section className="chapter-context novel-annotation-inspector" aria-label="本章批注" aria-description={chapterTitle}>
    <header className="chapter-context-head novel-annotation-head">
      <div className="chapter-context-head-main">
        <div className="novel-annotation-view-switch" role="group" aria-label="检查器视图">
          {onShowContext && <button type="button" className="btn ghost sm" onClick={onShowContext}>资料</button>}
          <h4 className="chapter-context-title-main novel-annotation-active-view" tabIndex={-1} aria-current="true">
            批注与摘录{!loading && <span className="novel-annotation-count">{rows.length}</span>}
          </h4>
        </div>
        <button type="button" className="btn ghost sm" aria-label="刷新批注" disabled={busy || loading} onClick={() => { void checkKindCapability(); void refresh(); }}><RefreshCw size={14} /></button>
        <button type="button" className="btn ghost sm" aria-label="收起批注" disabled={busy} onClick={onClose}><X size={14} /></button>
      </div>
      {((!edit && !pending && !readOnly) || matchingIds.length > 0) &&
        <div className="novel-annotation-command-row">
          {!edit && !pending && !readOnly && <>
            <button type="button" className="btn sm" disabled={!capture || busy}
              onClick={() => void newEdit()}><Plus size={13} aria-hidden="true" />新增批注</button>
            <button type="button" className="btn sm" disabled={!capture || busy || loading || !!loadError || !chapterHash || hasMatchingExcerpt}
              onClick={() => void newEdit("excerpt")}><Plus size={13} aria-hidden="true" />新增摘录</button>
          </>}
          {matchingIds.length > 0 ? <span role="status">当前选段对应 {matchingIds.length} 条{matchedLabel}</span>
            : !capture && !readOnly && !edit && !pending && <span>先选段（≤120 字）</span>}
        </div>}
    </header>
    <div ref={visible} className="novel-review-reference-content novel-annotation-scroll">
      {revisionImpact}
      {!readOnly && kindCapability === "unverified" && <p role="status" className="novel-meta">运行版本未核实批注类型支持，更新后刷新；输入与原记录仍保留。</p>}
      {copyStatus && <p role="status" className="novel-meta">{copyStatus}</p>}
      {adoptionError && <p role="status" className="novel-meta">采纳记录暂无法核对</p>}
      {adoptionResult?.truncated && <p role="status" className="novel-meta">采纳记录仅显示前 200 条</p>}
      {loadError && <p role="alert" className="novel-annotation-feedback is-error"><CircleAlert size={14} aria-hidden="true" /><span>{loadError}</span></p>}
      {error && <p role="alert" className={"novel-annotation-feedback " + (conflict ? "is-warning" : "is-error")}>
        {conflict ? <AlertTriangle size={14} aria-hidden="true" /> : <CircleAlert size={14} aria-hidden="true" />}<span>{error}</span></p>}
      {pending && <div role="status" className="novel-annotation-feedback is-warning"><AlertTriangle size={14} aria-hidden="true" />
        <span>存在尚未确认的保存请求。</span><button type="button" className="btn sm"
        disabled={busy || readOnly || (classifyAnnotationKind(pending.fields).provenance === "explicit" && kindCapability !== "supported")}
        onClick={() => void submit(pending)}>重试原请求</button></div>}
      {edit && <div className="novel-review-reference-content">
        <blockquote className="novel-review-evidence-quote">{edit.fields.excerpt}</blockquote>
        {classifyAnnotationKind(edit.fields).provenance === "legacy" && (
          <div className="novel-field"><span className="novel-field-label">确认记录类型（原记录未区分）</span>
            <div ref={kindChoice.ref} onKeyDown={kindChoice.onKeyDown} role="radiogroup" aria-label="确认记录类型" className="novel-form-actions novel-annotation-kind-choice">
              {(["annotation", "excerpt"] as const).map((choice, index) => (
                <button key={choice} type="button" role="radio" className="btn sm" aria-checked={edit.intent === choice}
                  tabIndex={radioTabIndex(edit.intent === choice, !!edit.intent, index)} disabled={busy || !!pending || readOnly}
                  onClick={() => setEdit({ ...edit, intent: choice })}>{kindLabel(choice)}</button>
              ))}
            </div>
          </div>
        )}
        <label className="novel-field"><span className="novel-field-label">{edit.intent === null ? "原备注" : edit.intent === "excerpt" ? "想法（可选）" : "批注"}</span>
          <textarea className="novel-textarea" aria-label={edit.intent === null ? "原备注" : edit.intent === "excerpt" ? "摘录想法（可选）" : "批注内容"} rows={4} maxLength={500}
          aria-required={edit.intent === "annotation" ? true : undefined}
          disabled={busy || !!pending || readOnly || !edit.intent} value={edit.fields.note}
          onChange={event => setEdit({ ...edit, fields: { ...edit.fields, note: event.target.value } })} /></label>
        <div className="novel-form-actions">
          <button type="button" className="btn primary" disabled={busy || !!pending || readOnly || conflict || !edit.intent || kindCapability !== "supported"}
            onClick={() => persist(edit, false)}>{edit.intent === null ? "确认类型并保存" : edit.intent === "excerpt" ? "保存摘录" : "保存批注"}</button>
          <button type="button" className="btn ghost" disabled={busy || !!pending}
            onClick={() => { setEdit(null); setConflict(false); setError(""); }}>取消编辑</button>
        </div>
      </div>}
      {confirmDelete && <div role="group" aria-label={`删除${classifyAnnotationKind(confirmDelete.fields).provenance === "legacy" ? "历史记录" : kindLabel(classifyAnnotationKind(confirmDelete.fields).kind)}确认`}>
        <p>删除这条{classifyAnnotationKind(confirmDelete.fields).provenance === "legacy" ? "历史记录" : kindLabel(classifyAnnotationKind(confirmDelete.fields).kind)}？删除将同步到已连接设备。</p>
        <button type="button" className="btn danger" disabled={busy || readOnly || (classifyAnnotationKind(confirmDelete.fields).provenance === "explicit" && kindCapability !== "supported")} onClick={() => persist({
          id: confirmDelete.id, rev: confirmDelete.rev, fields: confirmDelete.fields, intent: null }, true)}>确认删除</button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => setConfirmDelete(null)}>取消</button>
      </div>}
      {loading ? <EmptyState title="正在读取批注…" size="sm" />
        : !rows.length && !loadError ? <EmptyState title="本章暂无批注或摘录" size="sm" />
        : <ul className="novel-manuscript-issues-list novel-annotation-list">{rows.map(row => {
          const anchor = location(row);
          const adopted = adoptionEnabled && adoptionResult?.entries.find(entry => entry.annotationId === row.id && entry.currentAnnotationRevision === row.rev);
          const matched = matchingIds.includes(row.id);
          const classification = classifyAnnotationKind(row.fields);
          const actionable = kindCapability === "supported" && isExplicitAnnotation(row.fields);
          // Earlier clients allowed nonempty notes to act as annotations. Keep
          // that manual history lookup available across restarts and explicit
          // conversion; it is not a claim that a receipt exists.
          const possibleHistoricalNote = classification.provenance !== "unknown" &&
            typeof row.fields.note === "string" && !!row.fields.note.trim();
          const showAi = actionable || possibleHistoricalNote || aiVisited.has(row.id) || !!adopted || observedReceipt?.receipt.annotationId === row.id;
          const canEdit = classification.provenance !== "unknown";
          const canDelete = canEdit && (classification.provenance === "legacy" || kindCapability === "supported");
          const aiExpanded = aiOpen === row.id;
          const aiId = aiGroupId + "-" + encodeURIComponent(row.id);
          const blocked = busy || !!pending || !!edit || !!confirmDelete;
          return <li key={row.id} data-annotation-match={matched}>
          <div className="novel-review-reference-content novel-annotation-row">
            <strong className="novel-annotation-paragraph" data-kind={classification.provenance === "explicit" ? classification.kind : classification.provenance}>第 {row.fields.paragraphIndex + 1} 段 · {kindLabel(classification.kind)}</strong>
            {classification.provenance === "legacy" && <p className="novel-meta">历史推断 · 类型待确认</p>}
            {classification.provenance === "unknown" && <p className="novel-meta">类型未核实，仅可查看、定位或复制。</p>}
            <blockquote className="novel-review-evidence-quote">{row.fields.excerpt}</blockquote>
            {typeof row.fields.note === "string" && row.fields.note.trim() && <p className="novel-annotation-note">{row.fields.note}</p>}
            {adopted && <p role="status" className="novel-meta" data-tip="采纳记录不等于已解决批注，原始批注仍保留。">
              {adopted.status === "applied_current" ? "已采纳修改" : adopted.status === "snapshot_unverified" ? "采纳已记录 · 原稿快照待核对" : "历史采纳 · 当前版本待核对"}
            </p>}
            {!anchor && <p role="status" className="novel-annotation-unlocated"
              data-tip="版本、摘录或段落内位置无法唯一核对"><AlertTriangle size={12} aria-hidden="true" /><span>原文未定位 · 待核对</span></p>}
            {(onLocate || !readOnly || classification.provenance === "unknown") && <div className="novel-form-actions novel-annotation-row-actions">
              {onLocate && <button type="button" className="btn ghost sm novel-annotation-locate"
                aria-label="定位原文" disabled={!anchor}
                onClick={() => { if (anchor) onLocate(anchor, draft); }}><MapPin size={13} aria-hidden="true" />定位</button>}
              {classification.provenance === "unknown" && <button type="button" className="btn ghost sm" aria-label="复制原文" disabled={typeof row.fields.excerpt !== "string"}
                onClick={() => void copyUnknownQuote(row)}><Copy size={13} aria-hidden="true" />复制</button>}
              {!readOnly && <>
                {canEdit && <button type="button" className="btn sm" disabled={blocked}
                  onClick={() => { setConflict(false); setError(""); setEdit({ id: row.id, rev: row.rev, fields: { ...row.fields },
                    intent: classification.provenance === "explicit" ? classification.kind : null }); }}>{classification.provenance === "legacy" ? "确认类型" : "编辑"}</button>}
                {showAi && <button type="button" className="btn ghost sm novel-annotation-ai-toggle" aria-expanded={aiExpanded}
                  aria-controls={aiId} disabled={blocked && !aiExpanded}
                  onClick={() => {
                    setAiOpen(current => current === row.id ? null : row.id);
                    setAiVisited(current => current.has(row.id) ? current : new Set(current).add(row.id));
                  }}>{actionable ? "AI 修改" : "历史修改回执"}<ChevronDown size={12} aria-hidden="true" /></button>}
                {canEdit && <button type="button" className="btn danger-ghost sm" disabled={blocked || !canDelete}
                  onClick={() => { setConflict(false); setError(""); setConfirmDelete(row); }}>删除</button>}
              </>}
            </div>}
            {!readOnly && showAi && <div id={aiId} className="novel-form-actions novel-annotation-ai-actions" hidden={!aiExpanded}>
              {aiVisited.has(row.id) && <AnnotationRevisionEvidenceAction projectId={projectId} chapterId={chapterId}
                row={row} draft={draft} disabled={blocked} kindCapability={kindCapability === "supported"} visible={shown && aiExpanded} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt} observedReceipt={observedReceipt?.receipt.annotationId === row.id ? observedReceipt : undefined} />}
            </div>}
          </div>
        </li>; })}</ul>}
    </div>
    <footer className="novel-annotation-footer"><span data-tip="批注与摘录保存在当前项目，已连接手机自动同步，无需手动提交。">{loading ? "读取中…" : "自动同步"}</span></footer>
  </section>;
}
