//! 追加收集到已有笔记：选择目标笔记 → 后端单事务追加。
//!
//! 目标笔记不在编辑器中时直接按摘要 revision 做 CAS；编辑器打开时复用
//! store action：它会先落盘最新正文，再用落盘后的 revision 做 CAS。
//! 追加只写正文与来源关系；附件不迁移。

import { useEffect, useMemo, useState } from "react";
import { Search, StickyNote } from "lucide-react";
import Spinner from "../ui/Spinner";
import { Dialog, SearchField } from "../ui";
import {
  notesList,
  quickCaptureGet,
  type CaptureItem,
  type NoteSummary,
} from "../../lib/bridge";
import { invokeCommand, errorMessage, normalizeError } from "../../lib/errors";
import { useNotesStore } from "../../store/useNotesStore";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";

const NOTES_PAGE_SIZE = 50;

interface AppendResult {
  note: { id: string; title: string; revision: number };
  appended: number;
  skipped: number;
}

interface CaptureAppendDialogProps {
  open: boolean;
  captureIds: string[];
  onClose: () => void;
  onDone: (result: { appended: number; skipped: number }) => void;
}

function kindLabel(t: (key: MessageKey) => string, kind: string): string {
  const key = `inbox.kind.${kind}` as MessageKey;
  const resolved = t(key);
  return resolved === key ? kind : resolved;
}

export default function CaptureAppendDialog({
  open,
  captureIds,
  onClose,
  onDone,
}: CaptureAppendDialogProps) {
  const { t } = useLocale();
  const activeId = useNotesStore((s) => s.activeId);
  const refreshNotes = useNotesStore((s) => s.load);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previews, setPreviews] = useState<CaptureItem[]>([]);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setSelectedId(null);
    setError(null);
    setBusy(false);
    setOffset(0);
  }, [open]);

  // 目标笔记分页：搜索复位到首屏；翻页追加到既有列表，>50 篇仍可继续选择。
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    const timer = window.setTimeout(
      () => {
        void notesList({ query: search.trim() || null, limit: NOTES_PAGE_SIZE, offset })
          .then((rows) => {
            if (!alive) return;
            setNotes((prev) => (offset === 0 ? rows : [...prev, ...rows]));
            setHasMore(rows.length === NOTES_PAGE_SIZE);
            setLoading(false);
          })
          .catch((e) => {
            if (!alive) return;
            setNotes([]);
            setLoading(false);
            setError(errorMessage(e));
          });
      },
      search ? 220 : 0,
    );
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, search, offset]);

  // 追加预览：读取真实捕获内容（正文 / 链接 / 备注），不用占位文案。
  useEffect(() => {
    if (!open || captureIds.length === 0) {
      setPreviews([]);
      return;
    }
    let alive = true;
    void Promise.all(
      captureIds.map((id: string) => quickCaptureGet(id).catch(() => null)),
    ).then((items) => {
      if (alive) setPreviews(items.filter((x): x is CaptureItem => !!x));
    });
    return () => {
      alive = false;
    };
  }, [open, captureIds]);

  const selected = useMemo(
    () => notes.find((note) => note.id === selectedId) ?? null,
    [notes, selectedId],
  );

  const estimatedChars = useMemo(() => {
    if (!selected) return null;
    const appended = previews.reduce((sum, item) => {
      const text = [item.content, item.url, item.note].filter(Boolean).join("\n");
      return sum + text.length + 16; // 追加区块标题/分隔线等固定开销
    }, 0);
    return selected.content_chars + appended;
  }, [previews, selected]);

  const append = async () => {
    if (busy || !selected || captureIds.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      // 目标就是当前编辑中的笔记时复用 store action：它会先落盘最新正文、
      // 再用落盘后的 revision 做 CAS，并把追加后的正文与 revision 同步回
      // 编辑器，避免后续自动保存用旧正文覆盖刚追加的内容。
      const result =
        selected.id === activeId
          ? await useNotesStore.getState().appendCaptures(captureIds)
          : await invokeCommand<AppendResult>("notes_append_captures", {
              id: selected.id,
              captureIds,
              expectedRevision: selected.revision,
            });
      void refreshNotes({ silent: true }).catch(() => undefined);
      onDone({ appended: result.appended, skipped: result.skipped });
      onClose();
    } catch (e) {
      const normalized = normalizeError(e);
      setError(normalized.code === "CONFLICT" ? t("notes.append.conflict") : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (busy) return;
        onClose();
      }}
      title={t("notes.append.title")}
      size="md"
      dismissOnScrim={!busy}
      footer={
        <>
          <button
            type="button"
            className="btn primary sm"
            disabled={busy || !selected || captureIds.length === 0}
            onClick={() => void append()}
          >
            {busy ? <Spinner size={12} /> : <StickyNote size={12} />}
            {t("notes.append.confirmCount", { count: captureIds.length })}
          </button>
          <button type="button" className="btn sm" disabled={busy} onClick={onClose}>
            {t("notes.append.cancel")}
          </button>
        </>
      }
    >
      <div className="capture-append-dialog">
        <p className="capture-deliver-hint">{t("notes.append.hint")}</p>
        <SearchField
          value={search}
          onChange={setSearch}
          ariaLabel={t("notes.append.searchAria")}
          placeholder={t("notes.append.searchPlaceholder")}
          clearLabel={t("notes.append.clearSearch")}
          size="compact"
        />
        <div className="capture-append-list" role="listbox" aria-label={t("notes.append.listAria")}>
          {loading ? (
            <p className="capture-deliver-empty">
              <Search size={12} /> {t("notes.append.loading")}
            </p>
          ) : notes.length === 0 ? (
            <p className="capture-deliver-empty">{t("notes.append.empty")}</p>
          ) : (
            notes.map((note) => (
              <button
                key={note.id}
                type="button"
                role="option"
                aria-selected={selectedId === note.id}
                className={`capture-append-note${selectedId === note.id ? " is-selected" : ""}`}
                onClick={() => setSelectedId(note.id)}
              >
                <span className="capture-append-title">
                  {note.title || t("notes.untitled")}
                  {note.id === activeId && <em>{t("notes.append.editing")}</em>}
                </span>
                <span className="capture-append-excerpt">{note.excerpt}</span>
              </button>
            ))
          )}
        </div>
        {hasMore && !loading && (
          <button
            type="button"
            className="btn sm capture-append-more"
            onClick={() => setOffset((current) => current + NOTES_PAGE_SIZE)}
          >
            {t("transfer.loadMore")}
          </button>
        )}
        {selected && (
          <p className="capture-append-target">
            {t("notes.append.targetSummary", {
              title: selected.title || t("notes.untitled"),
              chars: selected.content_chars,
            })}
            {estimatedChars !== null &&
              t("notes.append.estimatedChars", { chars: estimatedChars })}
          </p>
        )}
        {previews.length > 0 && (
          <div className="capture-append-previews" aria-label={t("notes.append.previewsAria")}>
            {previews.map((item) => (
              <div key={item.id} className="capture-append-preview">
                <em>{kindLabel(t, item.kind)}</em>
                <span>{item.content || item.url || item.note || "—"}</span>
              </div>
            ))}
          </div>
        )}
        <p className="capture-deliver-hint">{t("notes.append.attachmentHint")}</p>
        {error && (
          <p className="capture-deliver-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
