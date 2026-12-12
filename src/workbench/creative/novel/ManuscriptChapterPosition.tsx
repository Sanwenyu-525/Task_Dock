import { normalizeChapterSearch } from "./chapterTitleSearch";
import "./ManuscriptChapterPosition.css";

type Props = {
  volumeTitle: string;
  volumeOrdinal: number | null;
  bookOrdinal: number | null;
  unfiled: boolean;
  title: string;
};

export function ManuscriptChapterPosition({ volumeTitle, volumeOrdinal, bookOrdinal, unfiled, title }: Props) {
  const volume = unfiled ? "未分卷" : volumeTitle;
  const local = unfiled ? null : volumeOrdinal;
  const positions = [];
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
  if (prefix && match) {
    heading = title.slice(prefix[0].length);
    // 纯章号直接由标题承载，避免重复朗读或留下空标题。
    if (!heading) {
      heading = match.label;
      positions.splice(positions.indexOf(match), 1);
    }
  }

  return (
    <nav className="novel-msx-breadcrumb" aria-label="章节位置" data-dual={positions.length > 1}>
      {volume && <span className="novel-msx-breadcrumb-path" data-tip={volume}>{volume}</span>}
      {volume && positions.length > 0 && <span className="novel-msx-breadcrumb-sep" aria-hidden="true">/</span>}
      {positions.length > 0 && (
        <span className="novel-msx-breadcrumb-path novel-msx-ordinals">
          {positions.map(({ label }) => <span key={label}>{label}</span>)}
        </span>
      )}
      {title && (volume || positions.length > 0) && (
        <span className="novel-msx-breadcrumb-sep novel-msx-title-sep" aria-hidden="true">/</span>
      )}
      {title && <h2 className="manuscript-editor-title" aria-label={title} data-tip={title}>{heading}</h2>}
    </nav>
  );
}
