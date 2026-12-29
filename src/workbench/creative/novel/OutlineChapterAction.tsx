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
  onOpen?: (chapterId: string) => void;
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
  const linkedAvailable = !linked || chapters.some(row => row.id === linked && row.projectId === projectId);
  const unavailableVolume = !!volumeId && !volumes.some(row => row.id === volumeId);
  const volumeOptions = [
    ...(unavailableVolume ? [{value:volumeId,label:"原选择卷已不在目录",disabled:true}] : []),
    {value:"",label:"未分卷"},
    ...[...volumes].sort((a,b)=>a.sortOrder-b.sortOrder).map(row=>({value:row.id,label:row.title})),
  ];
  // A removed target is not permission to create the chapter under unfiled.
  const disabled = blocked || !onOpen || !linkedAvailable || (!linked && (archived || Boolean(volumeError) || unavailableVolume));
  return (
    <div className="novel-field">
      {!linked && (volumes.length > 0 || unavailableVolume) && <Field label="新章所属卷">
        <Select ariaLabel="新章所属卷" value={volumeId} disabled={blocked || archived}
          options={volumeOptions}
          onChange={setVolumeId} />
      </Field>}
      <button type="button" className="novel-btn"
        disabled={disabled}
        onClick={() => {
          if (disabled || !onOpen) return;
          if (linked) onOpen(linked);
          else void onCreate(onOpen, volumeId || null);
        }}>
        <BookOpenText size={14} aria-hidden="true" />
        {saving ? "处理中…" : linked ? (archived ? "查看关联正文" : "打开关联正文") : "创建章节并写作"}
      </button>
      <p className="novel-meta">
        {dirty ? "请先保存或放弃大纲修改，再进入正文。" : !onOpen ? "正文导航暂不可用。" : linked
          ? (linkedAvailable ? "打开此节点关联的章节，保留已写正文。" : "原关联章节已不在当前目录，请刷新后核对关联。")
          : archived ? "项目已归档，恢复为进行中后可创建正文。" : volumeError ??
            (unavailableVolume ? "原选择的卷已不在目录，请重新选择所属卷后再建章。" :
            `创建空白正文并关联此节点；新章位于「${volumes.find((row) => row.id === volumeId)?.title ?? "未分卷"}」，大纲摘要不会复制到正文。`)}
      </p>
    </div>
  );
}
