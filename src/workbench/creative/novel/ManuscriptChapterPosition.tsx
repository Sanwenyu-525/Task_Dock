import { useRef } from "react";
import { normalizeChapterSearch } from "./chapterTitleSearch";
import "./ManuscriptChapterPosition.css";

type Props = {
  volumeTitle: string;
  volumeOrdinal: number | null;
  bookOrdinal: number | null;
  unfiled: boolean;
  title: string;
};

interface DerivedPosition {
  volume: string;
  positions: Array<{ number: number; label: string }>;
  heading: string;
  ordinalOnly: boolean;
  title: string;
}

/** 解析卷名 / 章序与章名标题：保留原标题大小写、标点与全角字符。 */
function derivePosition({ volumeTitle, volumeOrdinal, bookOrdinal, unfiled, title }: Props): DerivedPosition {
  const volume = unfiled ? "未分卷" : volumeTitle;
  const local = unfiled ? null : volumeOrdinal;
  const positions: Array<{ number: number; label: string }> = [];
  if (local !== null) {
    positions.push({ number: local, label: `${local === bookOrdinal ? "" : "卷内"}第 ${local} 章` });
  }
  if (bookOrdinal !== null && bookOrdinal !== local) {
    positions.push({ number: bookOrdinal, label: `全书第 ${bookOrdinal} 章` });
  }

  // 只规范化章号用于比较，保留正文标题的原始大小写、标点和全角字符。
  const prefix = /^\s*(第\s*[0-9０-９零〇一二两三四五六七八九十百千]+\s*章)(?:[\s:：、·—-]+(?=\S)|\s*$)/u.exec(title);
  const normalized = prefix && normalizeChapterSearch(prefix[1]);
  const match = positions.find((position) => normalized === `第${position.number}章`);
  let heading = title;
  let ordinalOnly = false;
  if (prefix && match) {
    heading = title.slice(prefix[0].length);
    // 纯章号直接由标题承载，避免重复朗读或留下空标题；它只是位置信息，
    // 视觉上必须和卷名同级（章序），不能升为顶栏主标题盖过所属卷。
    if (!heading) {
      heading = match.label;
      ordinalOnly = true;
      positions.splice(positions.indexOf(match), 1);
    }
  }

  return { volume, positions, heading, ordinalOnly, title };
}

/** 顶栏 crumbs：卷名 + 章序位置（不含章名 h2）。 */
export function ManuscriptChapterCrumbs({ volumeTitle, volumeOrdinal, bookOrdinal, unfiled, title }: Props) {
  const derived = derivePosition({ volumeTitle, volumeOrdinal, bookOrdinal, unfiled, title });
  return (
    <nav className="novel-msx-breadcrumb" aria-label="章节位置" data-dual={derived.positions.length > 1}>
      {derived.volume && <span className="novel-msx-breadcrumb-path" data-tip={derived.volume}>{derived.volume}</span>}
      {derived.volume && derived.positions.length > 0 && (
        <span className="novel-msx-breadcrumb-sep" aria-hidden="true">/</span>
      )}
      {derived.positions.length > 0 && (
        <span className="novel-msx-breadcrumb-path novel-msx-ordinals">
          {derived.positions.map(({ label }) => <span key={label}>{label}</span>)}
        </span>
      )}
    </nav>
  );
}

/** 正文列顶部章名 h2：26px/650，直接接正文，位于提示条下方、正文上方。
 *  点击（或 Enter / Space）进入行内编辑；Enter / 失焦保存、Esc 取消，IME 组词不误提交，
 *  粘贴自动转单行纯文本。归档只读时保持纯展示。 */
type TitleEditProps = {
  editing?: boolean;
  draft?: string;
  readOnly?: boolean;
  onDraftChange?: (value: string) => void;
  onSubmit?: () => void;
  onCancel?: () => void;
  onStartEdit?: () => void;
};

export function ManuscriptChapterTitle({
  volumeTitle, volumeOrdinal, bookOrdinal, unfiled, title,
  editing = false, draft = "", readOnly = false, onDraftChange, onSubmit, onCancel, onStartEdit,
}: Props & TitleEditProps) {
  const derived = derivePosition({ volumeTitle, volumeOrdinal, bookOrdinal, unfiled, title });
  const composingRef = useRef(false);

  if (editing && !readOnly) {
    return <input
      className={`manuscript-editor-title manuscript-editor-title-input${derived.ordinalOnly ? " manuscript-editor-title--ordinal" : ""}`}
      value={draft}
      autoFocus
      aria-label="编辑章节标题"
      onChange={(event) => onDraftChange?.(event.currentTarget.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (composingRef.current) return;
        if (event.key === "Enter") { event.preventDefault(); onSubmit?.(); }
        else if (event.key === "Escape") { event.preventDefault(); onCancel?.(); }
      }}
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={() => { composingRef.current = false; }}
      onBlur={() => onSubmit?.()}
      onPaste={(event) => {
        event.preventDefault();
        const text = event.clipboardData.getData("text/plain").replace(/\r?\n/g, " ").trim();
        const el = event.currentTarget;
        const start = el.selectionStart ?? draft.length;
        const end = el.selectionEnd ?? draft.length;
        onDraftChange?.(draft.slice(0, start) + text + draft.slice(end));
      }}
    />;
  }

  if (!derived.title) return null;
  const editable = !readOnly && !!onStartEdit;
  return (
    <h2
      className={`manuscript-editor-title${derived.ordinalOnly ? " manuscript-editor-title--ordinal" : ""}${editable ? " manuscript-editor-title--editable" : ""}`}
      aria-label={derived.title}
      data-tip={editable ? "点击编辑章节名" : derived.title}
      tabIndex={editable ? 0 : undefined}
      onClick={editable ? onStartEdit : undefined}
      onKeyDown={(event) => {
        if (!editable) return;
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onStartEdit?.(); }
      }}
    >
      {derived.heading}
    </h2>
  );
}

/** 兼容组合：crumbs 与章名 h2 同处一条导航（既有调用点与测试继续使用）。 */
export function ManuscriptChapterPosition({ volumeTitle, volumeOrdinal, bookOrdinal, unfiled, title }: Props) {
  const derived = derivePosition({ volumeTitle, volumeOrdinal, bookOrdinal, unfiled, title });
  return (
    <nav className="novel-msx-breadcrumb" aria-label="章节位置" data-dual={derived.positions.length > 1}>
      {derived.volume && <span className="novel-msx-breadcrumb-path" data-tip={derived.volume}>{derived.volume}</span>}
      {derived.volume && derived.positions.length > 0 && (
        <span className="novel-msx-breadcrumb-sep" aria-hidden="true">/</span>
      )}
      {derived.positions.length > 0 && (
        <span className="novel-msx-breadcrumb-path novel-msx-ordinals">
          {derived.positions.map(({ label }) => <span key={label}>{label}</span>)}
        </span>
      )}
      {derived.title && (
        <h2
          className={`manuscript-editor-title${derived.ordinalOnly ? " manuscript-editor-title--ordinal" : ""}`}
          aria-label={derived.title}
          data-tip={derived.title}
        >
          {derived.heading}
        </h2>
      )}
    </nav>
  );
}
