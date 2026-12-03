import type { NovelCharacter, NovelEntityRef, NovelWorldviewEntry } from "./types";

export function character(id: string, name: string, aliases = "", tags: string[] = []): NovelCharacter {
  return {
    id,
    projectId: "p1",
    name,
    aliases,
    tags,
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active",
    notes: "",
    sortOrder: 0,
    createdAt: "2026-11-23T09:00:00+00:00",
    updatedAt: "2026-11-23T09:00:00+00:00",
  };
}

export function worldview(
  id: string,
  kind: NovelWorldviewEntry["kind"],
  name: string,
  description = "",
): NovelWorldviewEntry {
  return {
    id,
    projectId: "p1",
    kind,
    name,
    description: description || `${name}的描述`,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-11-23T09:00:00+00:00",
    updatedAt: "2026-11-23T09:00:00+00:00",
  };
}

export const hero = character("ca", "林雷", "雷子", ["主角"]);
export const ally = character("cb", "艾米");
export const gate = worldview("w1", "location", "青云宗山门");
export const backhill = worldview("w2", "location", "后山禁地");
export const sect = worldview("w3", "faction", "青云宗");

export function ref(
  input: Partial<NovelEntityRef> & Pick<NovelEntityRef, "id" | "entityId" | "entityType">,
): NovelEntityRef {
  return {
    projectId: "p1",
    entityName: "",
    entityKind: "",
    chapterId: "c1",
    chapterTitle: "第一章",
    volumeTitle: "第一卷",
    appearanceType: "",
    sortOrder: 0,
    note: "",
    createdAt: "2026-11-23T09:00:00+00:00",
    revision: 1,
    ...input,
  } as NovelEntityRef;
}

export const refHero = ref({
  id: "r1",
  entityType: "character",
  entityId: "ca",
  entityName: "林雷",
  appearanceType: "on_stage",
  note: "初登场",
  sortOrder: 0,
});
export const refAlly = ref({
  id: "r2",
  entityType: "character",
  entityId: "cb",
  entityName: "艾米",
  appearanceType: "mentioned",
  sortOrder: 1,
});
export const refGate = ref({
  id: "r3",
  entityType: "worldview",
  entityId: "w1",
  entityName: "青云宗山门",
  entityKind: "location",
  note: "开场",
});
export const refSect = ref({
  id: "r4",
  entityType: "worldview",
  entityId: "w3",
  entityName: "青云宗",
  entityKind: "faction",
});
