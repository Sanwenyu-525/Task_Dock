import type { SelectOption } from "../../../components/ui";
import type { CharacterArcNodeDraft, RelationStageDraft } from "./arcsThreads";
import type { ArcDataState } from "./useArcData";

/** 保留历史 ID 与名称，并提供显式解除入口；不可将失效历史引用作为新候选。 */
export function withCurrentLocation(options: SelectOption<string>[], value: string | null, label: string | undefined, emptyLabel: string) {
  const result: SelectOption<string>[] = [{ value: "", label: emptyLabel }, ...options];
  if (value && !options.some(option => option.value === value)) {
    result.splice(1, 0, { value, label: `${label || value}（历史关联 / 待核验）`, disabled: true });
  }
  return result;
}

export function compatibleSceneOptions(data: ArcDataState, chapterId: string | null): SelectOption<string>[] {
  const chapters = new Map(data.chapters.map(row => [row.id, row.title]));
  const verified = !data.auxLoading && !data.auxErrors.chapters;
  return data.scenes.filter(scene => (!chapterId || scene.chapterId === chapterId) &&
    (!verified || chapters.has(scene.chapterId))).map(scene => ({
    value: scene.id, label: `${scene.title}（${chapters.get(scene.chapterId) || "所属章节待核验"}）`,
  }));
}

/** 弧光节点与关系阶段写入均校验全部非空引用，不同于允许原样保留的伏笔弱引用。 */
export function arcLocationIssue(draft: CharacterArcNodeDraft | RelationStageDraft, data: ArcDataState): string | null {
  const verify = (id: string | null, group: keyof ArcDataState["auxErrors"], rows: ReadonlyArray<{ id: string }>, label: string) => {
    if (!id) return null;
    if (data.auxLoading || data.auxErrors[group]) return `${label}尚未核验，请重读或解除关联。`;
    return rows.some(row => row.id === id) ? null : `${label}关联已失效，请重新选择或解除关联。`;
  };
  const chapterIssue = verify(draft.chapterId, "chapters", data.chapters, "章节");
  if (chapterIssue) return chapterIssue;
  const sceneIssue = verify(draft.sceneId, "scenes", data.scenes, "场景");
  if (sceneIssue) return sceneIssue;
  if (draft.sceneId) {
    const scene = data.scenes.find(row => row.id === draft.sceneId)!;
    if (data.auxLoading || data.auxErrors.chapters) return "场景所属章节尚未核验，请重读或解除关联。";
    if (!data.chapters.some(row => row.id === scene.chapterId)) return "场景所属章节已失效，请重新选择或解除关联。";
    if (draft.chapterId && scene.chapterId !== draft.chapterId) return "所选场景不属于指定章节，请调整章节或解除场景关联。";
  }
  return "timelineEventId" in draft
    ? verify(draft.timelineEventId, "events", data.events, "时间事件") || verify(draft.outlineNodeId, "planning", data.outlineNodes, "大纲节点")
    : verify(draft.startEventId, "events", data.events, "起始事件") || verify(draft.endEventId, "events", data.events, "结束事件");
}
