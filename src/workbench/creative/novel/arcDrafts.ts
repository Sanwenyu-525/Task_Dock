import type { CharacterArcDraft, CharacterArcNodeDraft, RelationStageDraft, NovelCharacterArc, NovelCharacterArcNode, NovelRelationStage } from "./arcsThreads";
export const EMPTY_ARC_DRAFT: CharacterArcDraft = {
  characterId: "",
  title: "",
  premise: "",
  initialBelief: "",
  initialGoal: "",
  innerFlaw: "",
  keyChallenge: "",
  finalState: "",
  status: "planned",
  sortOrder: 0,
};

export function arcDraftFrom(arc: NovelCharacterArc): CharacterArcDraft {
  return {
    characterId: arc.characterId,
    title: arc.title,
    premise: arc.premise,
    initialBelief: arc.initialBelief,
    initialGoal: arc.initialGoal,
    innerFlaw: arc.innerFlaw,
    keyChallenge: arc.keyChallenge,
    finalState: arc.finalState,
    status: arc.status,
    sortOrder: arc.sortOrder,
  };
}

export function emptyArcDraft(characterId: string, sortOrder = 0): CharacterArcDraft {
  return { ...EMPTY_ARC_DRAFT, characterId, sortOrder };
}

export function emptyArcNodeDraft(sortOrder = 0): CharacterArcNodeDraft {
  return {
    title: "",
    nodeKind: "turn",
    description: "",
    chapterId: null,
    sceneId: null,
    timelineEventId: null,
    outlineNodeId: null,
    sortOrder,
  };
}

export function arcNodeDraftFrom(node: NovelCharacterArcNode): CharacterArcNodeDraft {
  return {
    title: node.title,
    nodeKind: node.nodeKind,
    description: node.description,
    chapterId: node.chapterId,
    sceneId: node.sceneId,
    timelineEventId: node.timelineEventId,
    outlineNodeId: node.outlineNodeId,
    sortOrder: node.sortOrder,
  };
}

export function emptyStageDraft(sortOrder = 0): RelationStageDraft {
  return {
    label: "",
    relationType: "friend",
    changeReason: "",
    chapterId: null,
    sceneId: null,
    startEventId: null,
    endEventId: null,
    effectiveFrom: "",
    effectiveTo: "",
    isCurrent: false,
    sortOrder,
  };
}

export function stageDraftFrom(stage: NovelRelationStage): RelationStageDraft {
  return {
    label: stage.label,
    relationType: stage.relationType,
    changeReason: stage.changeReason,
    chapterId: stage.chapterId,
    sceneId: stage.sceneId,
    startEventId: stage.startEventId,
    endEventId: stage.endEventId,
    effectiveFrom: stage.effectiveFrom,
    effectiveTo: stage.effectiveTo,
    isCurrent: stage.isCurrent,
    sortOrder: stage.sortOrder,
  };
}
