//! 桌面便签面板：舱内可持久化速记面板。
//! 实际编辑发生在桌面舱窗口（桌面层窗口按设计不放文本输入）。

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { useLocale } from "../../hooks/useLocale";
import type { CabinNote } from "./useCabinNote";
import { formatSavedTime } from "./cabinNoteModel";

interface Props {
  note: CabinNote;
  locale: string;
  t: ReturnType<typeof useLocale>["t"];
}

export default function CabinNote({ note, locale, t }: Props) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // 面板打开后聚焦并把光标移到末尾；关闭后不再抢占焦点。
  useEffect(() => {
    if (!note.open) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [note.open]);

  if (!note.open) return null;

  const savedTime = formatSavedTime(note.updatedAt, locale);
  const statusText =
    note.status === "saving"
      ? t("desktopLayer.note.saving")
      : note.status === "error"
        ? t("desktopLayer.note.error", { reason: note.error ?? "" })
        : savedTime
          ? t("desktopLayer.note.saved", { time: savedTime })
          : "";

  return (
    <div className="dlc-note-layer" data-testid="desktop-layer-cabin-note">
      <section className="dlc-note-panel" aria-label={t("desktopLayer.note.title")}>
        <header className="dlc-note-head">
          <div className="dlc-note-title">
            <b>{t("desktopLayer.note.title")}</b>
            <small>{t("desktopLayer.note.subtitle")}</small>
          </div>
          <button
            type="button"
            className="dlc-icon-btn dlc-note-close"
            data-testid="desktop-layer-cabin-note-close"
            aria-label={t("desktopLayer.note.close")}
            title={t("desktopLayer.note.close")}
            onClick={note.closeNote}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>
        <textarea
          ref={inputRef}
          className="dlc-note-input"
          data-testid="desktop-layer-cabin-note-input"
          value={note.text}
          placeholder={t("desktopLayer.note.placeholder")}
          aria-label={t("desktopLayer.note.title")}
          onChange={(event) => note.setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              // 便签优先收起；阻止冒泡到舱级全局 Esc（不清搜索、不关舱）。
              event.stopPropagation();
              event.preventDefault();
              note.closeNote();
            }
          }}
          onBlur={note.flush}
          autoFocus
          spellCheck={false}
        />
        <footer className="dlc-note-foot">
          <span className={`dlc-note-count${note.overLimit ? " is-over" : ""}`}>
            {t("desktopLayer.note.words", { count: note.charCount })}
          </span>
          <span className={`dlc-note-status is-${note.status}`} role="status">
            {statusText}
          </span>
        </footer>
      </section>
    </div>
  );
}
