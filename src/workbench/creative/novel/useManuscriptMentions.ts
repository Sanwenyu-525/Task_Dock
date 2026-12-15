import { useEffect, useMemo, useState } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { novelCharacterList, novelWorldviewList } from "./ipc";

export const MANUSCRIPT_MENTION_CATEGORIES = ["character", "location", "item"] as const;
export type ManuscriptMentionCategory = (typeof MANUSCRIPT_MENTION_CATEGORIES)[number];
export type ManuscriptMentionEntity = { id: string; name: string; aliases?: string };
export type ManuscriptMentionRange = { start: number; end: number };
type MentionResult = { ranges: ManuscriptMentionRange[]; entities: number };
type Catalog = { entries: ManuscriptMentionEntity[]; partial: boolean };
type CategoryMap<T> = Record<ManuscriptMentionCategory, T>;

const RESOURCE_KINDS = ["novel.character", "novel.worldview"];
const PAGE_SIZE = 200;
const PAGE_LIMIT = 4;

type CatalogPage = { entries: ManuscriptMentionEntity[]; seen: number; more: boolean };
export async function readManuscriptMentionCatalog(
  projectId: string, category: ManuscriptMentionCategory, isCurrent: () => boolean,
): Promise<Catalog> {
  const entries: ManuscriptMentionEntity[] = [];
  let offset = 0;
  for (let page = 0; page < PAGE_LIMIT && isCurrent(); page++) {
    let result: CatalogPage;
    if (category === "character") {
      const reply = await novelCharacterList(projectId, null, { limit: PAGE_SIZE, offset });
      result = { entries: reply.characters.filter(entity => entity.projectId === projectId),
        seen: reply.characters.length, more: reply.truncated || offset + reply.characters.length < reply.total };
    } else {
      const reply = await novelWorldviewList(projectId, category, null, { limit: PAGE_SIZE, offset, includeKindCounts: false });
      result = { entries: reply.entries.filter(entity => entity.projectId === projectId && entity.kind === category),
        seen: reply.entries.length, more: reply.truncated || offset + reply.entries.length < reply.filteredTotal };
    }
    if (!isCurrent()) break;
    entries.push(...result.entries);
    if (!result.more) return { entries, partial: false };
    if (!result.seen) break;
    offset += result.seen;
  }
  return { entries, partial: true };
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const asciiWord = (character: string) => /^[A-Za-z0-9_]$/.test(character);
export function buildManuscriptMentionMatcher(entities: ManuscriptMentionEntity[]) {
  const byName = new Map<string, Set<string>>();
  for (const {id, name, aliases} of entities) {
    for (const part of [name, ...(aliases?.split(/[,，、;；|\n\r]+/) ?? [])]) {
      const spelling = part.trim();
      if (!spelling) continue;
      const ids = byName.get(spelling) ?? new Set<string>();
      ids.add(id);
      byName.set(spelling, ids);
    }
  }
  const alternatives = [...byName.keys()].sort((a, b) => b.length - a.length).map(name =>
    (asciiWord(name[0]) ? "(?<![A-Za-z0-9_])" : "") + literal(name)
      + (asciiWord(name[name.length - 1]) ? "(?![A-Za-z0-9_])" : ""),
  );
  const pattern = alternatives.length ? new RegExp(alternatives.join("|"), "gu") : null;
  return (draft: string, includeRanges = true): MentionResult => {
    const matches = new Set<string>();
    const ranges: ManuscriptMentionRange[] = [];
    if (pattern && draft) {
      pattern.lastIndex = 0;
      for (const match of draft.matchAll(pattern)) {
        const start = match.index;
        const ids = byName.get(match[0]);
        // Consume a shared spelling without attributing it to an entity or
        // matching a shorter name inside that ambiguous occurrence.
        if (ids?.size !== 1) continue;
        const [id] = ids;
        matches.add(id);
        if (includeRanges) ranges.push({ start, end: start + match[0].length });
      }
    }
    return { ranges, entities: matches.size };
  };
}

type CatalogState = { status: "loading" } | { status: "error" } | ({ status: "ready" } & Catalog);
const LOADING: CatalogState = { status: "loading" };
const pendingCatalog = (): CategoryMap<CatalogState> => ({ character: LOADING, location: LOADING, item: LOADING });

export function useManuscriptMentions(projectId: string, chapterId: string | null, draft: string) {
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ projectId: string; revision: number; categories: CategoryMap<CatalogState> }>();
  const [selection, setSelection] = useState<{ projectId: string; chapterId: string; category: ManuscriptMentionCategory }>();
  // Clear during the scope render, and on every committed chapter transition (including A→B→A).
  const activeCategory = chapterId && selection?.projectId === projectId && selection.chapterId === chapterId ? selection.category : null;
  useEffect(() => { setSelection(undefined); }, [projectId, chapterId]);
  const retry = () => setRevision(current => current + 1);
  useProjectOperationRefresh(projectId, RESOURCE_KINDS, retry);

  useEffect(() => {
    let active = true;
    for (const category of MANUSCRIPT_MENTION_CATEGORIES) {
      const publish = (state: CatalogState) => {
        if (!active) return;
        setLoaded(previous => ({
          projectId, revision,
          categories: { ...(previous?.projectId === projectId && previous.revision === revision ? previous.categories : pendingCatalog()), [category]: state },
        }));
      };
      void readManuscriptMentionCatalog(projectId, category, () => active)
        .then(catalog => publish({ status: "ready", ...catalog }), () => publish({ status: "error" }));
    }
    return () => { active = false; };
  }, [projectId, revision]);

  const categories = loaded?.projectId === projectId && loaded.revision === revision ? loaded.categories : undefined;
  const matchers = useMemo(() => Object.fromEntries(MANUSCRIPT_MENTION_CATEGORIES.map(category => {
    const catalog = categories?.[category];
    return [category, catalog?.status === "ready" ? buildManuscriptMentionMatcher(catalog.entries) : null];
  })) as CategoryMap<ReturnType<typeof buildManuscriptMentionMatcher> | null>, [categories]);
  const matches = useMemo(() => Object.fromEntries(MANUSCRIPT_MENTION_CATEGORIES.map(category => [
    category, matchers[category]?.(chapterId ? draft : "", category === activeCategory) ?? { ranges: [], entities: 0 },
  ])) as CategoryMap<MentionResult>, [activeCategory, chapterId, draft, matchers]);

  return {
    categories: categories ?? pendingCatalog(), matches, activeCategory, retry,
    toggle(category: ManuscriptMentionCategory) {
      if (!chapterId || (category !== activeCategory && !matches[category].entities)) return;
      setSelection(category === activeCategory ? undefined : { projectId, chapterId, category });
    },
  };
}
