import { useEffect, useState } from "react";
import { novelImportConflictList } from "../../../lib/novelSources";
import type { NovelImportConflict } from "../../../lib/contracts/models/novel-sources";
import { errorMessage } from "../../../lib/errors";

const RESOLUTION_LABEL = {
  keep_local: "已保留本地正文",
  use_source: "已用来源替换正文",
  unlink: "已解除来源关联",
  merge: "已合并",
};

export function NovelSourceConflictHistory({ projectId, conflicts }: {
  projectId: string;
  conflicts: NovelImportConflict[];
}) {
  const [history, setHistory] = useState<{ items: NovelImportConflict[]; total: number } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setError("");
    void novelImportConflictList(projectId, "closed", 20).then(
      (rows) => { if (active) setHistory(rows); },
      (cause) => { if (active) setError(errorMessage(cause)); },
    );
    return () => { active = false; };
  }, [projectId, conflicts]);

  if (error) return <p role="alert">{error}</p>;
  if (!history || history.total === 0) {
    return <p className="novel-sources-placeholder">{history ? "还没有已处理的冲突记录。" : "正在读取记录…"}</p>;
  }
  return (
    <section aria-label="已处理的导入冲突">
      {history.items.map((row) => (
        <div className="novel-sources-conflict" key={row.id}>
          <div className="novel-sources-conflict-copy">
            <strong>{row.chapterTitle ?? "章节已移除"}</strong>
            <span>{row.status === "dismissed"
              ? row.resolution === "unlink" ? "已退出原关联 · 正文保留" : row.resolution === null
                ? "已关闭过期提醒 · 未修改正文或基线" : "已关闭提醒"
              : row.resolution ? RESOLUTION_LABEL[row.resolution] : "已解决"}</span>
            {row.relativePath && <span className="ws-meta">{row.relativePath}</span>}
          </div>
        </div>
      ))}
      {history.total > history.items.length &&
        <p className="novel-sources-placeholder">按发现时间显示最近 {history.items.length} 条，共 {history.total} 条。</p>}
    </section>
  );
}
