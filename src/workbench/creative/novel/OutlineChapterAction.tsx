import { BookOpenText } from "lucide-react";
import { useState } from "react";
import { Select } from "../../../components/ui";
import { Field } from "./shared";
import { readManuscriptResume } from "./useManuscriptResume";
import type { NovelChapterSummary } from "./types";
import type { NovelOutlineNode } from "./storyPlanning";

export function OutlineChapterAction({ node, projectId, chapters, volumes, volumeError, archived, blocked, dirty, saving, onCreate, onOpen }: {
  node: NovelOutlineNode | null;
  projectId: string;
  chapters: NovelChapterSummary[];
  volumes: Array<{ id: string; title: string; sortOrder: number }>;
  volumeError: string | null;
  archived: boolean;
  blocked: boolean;
  dirty: boolean;
  saving: boolean;
  onCreate: (open: (chapterId: string) => void, volumeId: string | null) => Promise<void>;
  onOpen?: (chapterId: string | null) => void;
}) {
  const [volumeId, setVolumeId] = useState(() => {
    const resumeId = readManuscriptResume(projectId)?.chapterId;
    const last = chapters.find((row) => row.id === resumeId);
    if (last?.volumeId === null) return "";
    return volumes.find((row) => row.id === last?.volumeId)?.id
      ?? [...volumes].sort((a, b) => a.sortOrder - b.sortOrder)[0]?.id ?? "";
  });
  if (!node || node.nodeKind !== "chapter_ref") return null;
  const linked = node.targetChapterId;
  const selectedVolumeId = volumes.some((row) => row.id === volumeId) ? volumeId : "";
  return (
    <div className="novel-field">
      {!linked && volumes.length > 0 && <Field label="新章所属卷">
        <Select ariaLabel="新章所属卷" value={selectedVolumeId} disabled={blocked || archived}
          options={[{ value: "", label: "未分卷" }, ...[...volumes].sort((a, b) => a.sortOrder - b.sortOrder).map((row) => ({ value: row.id, label: row.title }))]}
          onChange={setVolumeId} />
      </Field>}
      <button type="button" className="novel-btn"
        disabled={blocked || !onOpen || (!linked && (archived || Boolean(volumeError)))}
        onClick={() => {
          if (!onOpen) return;
          if (linked) onOpen(linked);
          else void onCreate(onOpen, selectedVolumeId || null);
        }}>
        <BookOpenText size={14} aria-hidden="true" />
        {saving ? "处理中…" : linked ? (archived ? "查看关联正文" : "打开关联正文") : "创建章节并写作"}
      </button>
      <p className="novel-meta">
        {dirty ? "请先保存或放弃大纲修改，再进入正文。" : !onOpen ? "正文导航暂不可用。" : linked
          ? "打开此节点关联的章节，保留已写正文。"
          : archived ? "项目已归档，恢复为进行中后可创建正文。" : volumeError ??
            `创建空白正文并关联此节点；新章位于「${volumes.find((row) => row.id === selectedVolumeId)?.title ?? "未分卷"}」，大纲摘要不会复制到正文。`}
      </p>
    </div>
  );
}
