import { FileClock } from "lucide-react";
import { formatLocalizedDateTime } from "../../../i18n/format";
import type { NovelManuscriptRevision } from "./manuscriptTypes";

interface PublishRevisionListProps {
  revisions: readonly NovelManuscriptRevision[];
  formatCount: (words: number) => string;
}

export function PublishRevisionList({ revisions, formatCount }: PublishRevisionListProps) {
  return (
    <>
      {!revisions.some((revision) => revision.matchesCurrent) && (
        <p className="novel-meta">当前正文尚无对应快照。</p>
      )}
      <ul className="novel-pub-revisions">
        {revisions.map((revision) => (
          <li key={revision.id} className="novel-pub-revision">
            <FileClock size={15} aria-hidden="true" />
            <div className="novel-pub-revision-main">
              <div className="novel-pub-revision-title-row">
                <span className="novel-pub-revision-title">
                  v{revision.revisionNo}
                  {revision.note ? ` · ${revision.note}` : ""}
                </span>
                {revision.matchesCurrent && (
                  <span className="novel-pub-badge">与当前正文一致</span>
                )}
              </div>
              <p className="novel-pub-revision-meta novel-meta">
                {formatLocalizedDateTime(revision.createdAt)} ·{" "}
                {formatCount(revision.wordCount)} 字
              </p>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
