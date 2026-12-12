import { useEffect, useState } from "react";
import { novelManuscriptRevisionList } from "./ipc";
import { Select } from "../../../components/ui";
import type { NovelManuscriptRevision } from "./revisionsReview";
import { Field, errorText } from "./shared";

interface ReviewIssueRevisionPickerProps {
  projectId: string;
  chapterId: string | null;
  revisionId: string | null;
  disabled: boolean;
  onChange: (id: string | null) => void;
}

export function ReviewIssueRevisionPicker({
  projectId, chapterId, revisionId, disabled, onChange,
}: ReviewIssueRevisionPickerProps) {
  const [revisions, setRevisions] = useState<NovelManuscriptRevision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!chapterId) return;
    let active = true;
    void novelManuscriptRevisionList(projectId, chapterId).then(list => {
      if (!active) return;
      if (list?.chapter?.id !== chapterId || !Array.isArray(list.revisions) ||
          list.revisions.some(item => item.chapterId !== chapterId || item.projectId !== projectId)) {
        throw new Error("快照与当前章节不一致，请重新读取。");
      }
      setRevisions(list.revisions);
    }).catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [projectId, chapterId, attempt]);

  const loading = Boolean(chapterId && !revisions && !error);
  const available = revisions ?? [];
  const options = [
    { value: "", label: "不绑定版本" },
    ...available.map((revision) => ({
      value: revision.id,
      label: `第 ${revision.revisionNo} 版 · ${revision.matchesCurrent ? "与当前正文一致" : "历史正文"}`,
    })),
  ];
  let placeholder = "该章还没有历史快照";
  if (!chapterId) placeholder = "先选择章节";
  else if (loading) placeholder = revisionId ? "正在读取已绑定版本…" : "正在读取正文版本…";
  else if (error) placeholder = revisionId ? "已绑定版本暂时无法核对" : "不绑定版本";
  else if (revisionId) placeholder = "未找到已绑定版本";

  return (
    <div className="novel-field-stack">
      <Field label="绑定正文版本">
        <Select
          ariaLabel="问题绑定正文版本"
          value={revisionId ?? (available.length ? "" : null)}
          options={options}
          placeholder={placeholder}
          disabled={disabled || !chapterId || loading || (!revisionId && !available.length)}
          onChange={(value) => onChange(value || null)}
        />
      </Field>
      {chapterId && !loading && error && (
        <div className="novel-field-error" role="alert">
          该章版本列表读取失败：{error}
          <button type="button" className="novel-btn" disabled={disabled} onClick={() => { setError(null); setAttempt(value => value + 1); }}>
            重试
          </button>
        </div>
      )}
    </div>
  );
}
