import type { ReactNode } from "react";
import { ChapterOutlineReference } from "./ChapterOutlineReference";
import { ChapterThreadReferences } from "./ChapterThreadReferences";

export interface ChapterContextReferencesProps {
  projectId: string;
  chapterId: string | null;
  /** 资料栏隐藏时暂停大纲和伏笔读取。 */
  active?: boolean;
  researchSection?: ReactNode;
  onResumeWriting?: () => void;
  onOpenThreadLink?: (chapterId: string, linkId: string) => void;
  onOpenOutlineNode?: (chapterId: string, nodeId: string) => void;
}

export function ChapterContextReferences({ projectId, chapterId, active = true, researchSection,
  onResumeWriting, onOpenThreadLink, onOpenOutlineNode }: ChapterContextReferencesProps) {
  if (!chapterId) return null;
  return <>
    <ChapterOutlineReference projectId={projectId} chapterId={chapterId} active={active}
      onResumeWriting={onResumeWriting} onOpenOutlineNode={onOpenOutlineNode} />
    {researchSection}
    {active && onOpenThreadLink && <ChapterThreadReferences key={JSON.stringify(["threads", projectId, chapterId])}
      projectId={projectId} chapterId={chapterId} onOpen={onOpenThreadLink} />}
  </>;
}
