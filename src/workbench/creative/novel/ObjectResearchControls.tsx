import { useCallback, useRef, useState } from "react";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../types";
import { NovelNoteAdoptionHistory } from "./NovelNoteAdoptionHistory";
import { NovelNoteExcerpt, type NoteExcerptField, type NoteExcerptSelection } from "./NovelNoteExcerpt";
import { novelObjectResearchList, novelObjectResearchNote, novelObjectResearchSave, type ObjectResearchKind } from "./objectResearchIpc";

const FIELDS: readonly NoteExcerptField<"reference">[] = [{ value: "reference", label: "调研说明", limit: 4000 }];
const EMPTY_VALUE = { reference: "" };
const KIND_LABELS: Record<ObjectResearchKind, string> = { worldview: "世界观设定", timeline_event: "时间线事件", scene: "场景" };

function navigationTarget(kind: ObjectResearchKind, id: string): CreativeNavigationTarget | null {
  switch (kind) {
    case "worldview": return { moduleId: "worldview", entryId: id };
    case "timeline_event": return { moduleId: "timeline", eventId: id };
    case "scene": return { moduleId: "scenePlanning", sceneId: id };
    default: return null;
  }
}

type HistoryProps = Pick<CreativeModuleProps, "projectId" | "navigateTo"> & {
  targetKind: ObjectResearchKind | null;
  targetId?: string | null;
};

export function ObjectResearchHistory({ projectId, targetKind, targetId = null, navigateTo }: HistoryProps) {
  const navigation = useRef(navigateTo);
  navigation.current = navigateTo;
  const readPage = useCallback(async (limit: number, offset: number) => {
    const page = await novelObjectResearchList(projectId, targetKind, targetId, limit, offset);
    return { ...page, items: page.items.filter(item => (!targetKind || item.targetKind === targetKind) && (!targetId || item.targetId === targetId)).map(item => ({
      ...item, fieldLabel: KIND_LABELS[item.targetKind], versionLabel: item.targetTitle, appliedLabel: "作者的调研说明",
      renderContext: (close: () => void) => {
        if (!item.targetAvailable) return <p className="novel-meta">原对象已删除，仍可查看当时的调研记录。</p>;
        const target = !targetId && navigation.current && navigationTarget(item.targetKind, item.targetId);
        if (!target) return null;
        return <button type="button" className="novel-btn-ghost" onClick={() => { close(); navigation.current?.(target); }}>打开原对象</button>;
      },
    })) };
  }, [projectId, targetKind, targetId]);
  const readNote = useCallback((id: string) => novelObjectResearchNote(projectId, id), [projectId]);
  const label = targetId ? "调研记录" : targetKind ? `${KIND_LABELS[targetKind]}调研历史` : "本书设定、事件与场景调研";
  return <NovelNoteAdoptionHistory scopeKey={JSON.stringify([projectId, targetKind, targetId])}
    label={label} emptyText={targetId ? "这个对象还没有调研记录。" : "这个范围还没有调研记录。"}
    readPage={readPage} readNote={readNote} />;
}

type ControlsProps = Pick<CreativeModuleProps, "projectId" | "onNotice"> & {
  targetKind: ObjectResearchKind;
  targetId: string;
  targetTitle: string;
  disabled: boolean;
};

export function ObjectResearchControls(props: ControlsProps) {
  return <ScopedControls key={JSON.stringify([props.projectId, props.targetKind, props.targetId])} {...props} />;
}

function ScopedControls({ projectId, targetKind, targetId, targetTitle, disabled, onNotice }: ControlsProps) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const kindLabel = KIND_LABELS[targetKind];
  async function save(selection: NoteExcerptSelection<"reference">) {
    const { linkId, noteId, noteRevision, sourceExcerpts, appliedText } = selection;
    const saved = await novelObjectResearchSave(projectId, targetKind, targetId, { linkId, noteId, noteRevision, sourceExcerpts, appliedText });
    if (saved.targetId !== targetId || saved.targetKind !== targetKind) throw new Error("保存返回的对象与当前对象不一致，请重新查看调研记录。");
    setFeedback(`已保存「${saved.noteTitle || "未命名笔记"}」的调研记录。`);
  }

  return <div className="novel-form-actions" role="group" aria-label={`${kindLabel}调研`}>
    <NovelNoteExcerpt<"reference"> projectId={projectId} targetLabel={kindLabel} values={EMPTY_VALUE} fields={FIELDS}
      disabled={disabled} onNotice={onNotice} record={{ field: "reference", onSave: save,
        onOpen: () => setFeedback(null), context: () => <p className="novel-meta">关联到{kindLabel}「{targetTitle}」。</p> }} />
    <ObjectResearchHistory projectId={projectId} targetKind={targetKind} targetId={targetId} />
    {feedback && <p className="novel-meta" role="status">{feedback}</p>}
  </div>;
}
