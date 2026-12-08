interface ReferenceTarget {
  id: string;
  title: string;
  updatedAt: string;
}

interface ReferenceLink {
  id: string;
  objectId: string;
  entityId: string;
  role: string;
  note: string;
  createdAt: string;
}

export interface PlanningReferenceGroups {
  sceneLinks: ReferenceLink[];
  eventLinks: ReferenceLink[];
  scenes: ReferenceTarget[];
  timelineEvents: ReferenceTarget[];
  sceneRevision: number | null;
  timelineRevision: number | null;
}

export interface PlanningReferenceCounts {
  sceneLinksRemoved?: number;
  eventLinksRemoved?: number;
  scenesTouched?: number;
  timelineEventsTouched?: number;
}

function displayTargets(targets: readonly ReferenceTarget[]): string {
  const names = targets.slice(0, 3).map(({ title }) => `「${title}」`);
  if (targets.length > names.length) names.push(`另有 ${targets.length - names.length} 项`);
  return names.length ? `（${names.join("、")}）` : "";
}

export function planningReferencesRemoved(counts: PlanningReferenceCounts, references?: PlanningReferenceGroups): string {
  const { sceneLinksRemoved = 0, eventLinksRemoved = 0 } = counts;
  const scenes = references?.scenes ?? [];
  const events = references?.timelineEvents ?? [];
  const parts: string[] = [];
  if (sceneLinksRemoved) {
    parts.push(`${counts.scenesTouched ?? scenes.length} 个场景${displayTargets(scenes)}将解除 ${sceneLinksRemoved} 条关联。`);
  }
  if (eventLinksRemoved) {
    parts.push(`${counts.timelineEventsTouched ?? events.length} 个时间事件${displayTargets(events)}将解除 ${eventLinksRemoved} 条关联。`);
  }
  return parts.join("");
}
