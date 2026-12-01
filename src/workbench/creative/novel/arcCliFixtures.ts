export const arc = {
  revision: 1,
  id: "arc-1",
  projectId: "p1",
  characterId: "char-echo",
  characterName: "沈砚",
  title: "从复仇到守城",
  premise: "只想杀仇人",
  initialBelief: "血债必须血偿",
  initialGoal: "找到仇人",
  innerFlaw: "把所有人当工具",
  keyChallenge: "仇人与全城只能救一个",
  finalState: "放下私仇守城",
  status: "in_progress" as const,
  sortOrder: 0,
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

export const node = {
  id: "node-1", projectId: "p1", arcId: arc.id, revision: 1,
  title: "关键选择", nodeKind: "turn" as const, description: "原节点",
  chapterId: null, sceneId: null, timelineEventId: null, outlineNodeId: null,
  chapterTitle: "", sceneTitle: "", timelineEventTitle: "", outlineNodeTitle: "",
  sortOrder: 0, createdAt: arc.createdAt, updatedAt: arc.updatedAt,
};
export const relation = {
  id: "rel-1", projectId: "p1", revision: 1,
  fromCharacterId: arc.characterId, toCharacterId: "person-b", fromName: arc.characterName, toName: "同伴",
  relationType: "friend" as const, description: "朋友", createdAt: arc.createdAt, updatedAt: arc.updatedAt,
};
export const stage = {
  id: "stage-1", projectId: "p1", relationId: relation.id, revision: 1,
  fromName: relation.fromName, toName: relation.toName,
  label: "结盟", relationType: "friend" as const, changeReason: "原阶段",
  chapterId: null, sceneId: null, startEventId: null, endEventId: null,
  chapterTitle: "", sceneTitle: "", startEventTitle: "", endEventTitle: "",
  effectiveFrom: "", effectiveTo: "", isCurrent: true, sortOrder: 0,
  createdAt: arc.createdAt, updatedAt: arc.updatedAt,
};
