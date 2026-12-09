import { useEffect, useMemo, useState } from "react";
import { novelWorldviewGet } from "./ipc";
import { errorText } from "./shared";
import type { SceneLinkDraft } from "./timelineScene";
import { WORLDVIEW_KIND_LABELS, type NovelWorldviewEntry } from "./types";
import type { CandidateRow } from "./useTimelineCandidates";

type Lookup = { name: string; error?: string };

/** 只为当前场景补读首屏以外的已选条目，中栏和右栏共用同一名称。 */
export function useSceneWorldviewLinks(projectId: string, links: SceneLinkDraft[], page: NovelWorldviewEntry[]) {
  const [retryToken, setRetryToken] = useState(0);
  const scope = useMemo(() => ({
    pageNames: new Map(page.filter(row => row.projectId === projectId)
      .map(row => [row.id, `${row.name}（${WORLDVIEW_KIND_LABELS[row.kind]}）`])),
    pickedNames: new Map<string, string>(),
    reads: new Map<string, Promise<Lookup>>(),
  }), [projectId, page, retryToken]);
  const [resolved, setResolved] = useState<{ scope: typeof scope; names: Map<string, Lookup> } | null>(null);
  const ids = links.filter(link => link.entityType === "worldview").map(link => link.entityId);
  const missingKey = JSON.stringify(ids.filter(id => !scope.pageNames.has(id)));

  useEffect(() => {
    const missing: string[] = JSON.parse(missingKey);
    if (!missing.length) return;
    let current = true;
    async function read(id: string): Promise<Lookup> {
      try {
        const { entry } = await novelWorldviewGet(id);
        if (entry?.id !== id || entry.projectId !== projectId || !entry.name || !Object.hasOwn(WORLDVIEW_KIND_LABELS, entry.kind)) {
          throw new Error("返回的设定与当前项目或条目不匹配");
        }
        return { name: `${entry.name}（${WORLDVIEW_KIND_LABELS[entry.kind]}）` };
      } catch (cause) {
        return { name: scope.pickedNames.get(id) ?? `设定 ${id}（名称读取失败）`, error: errorText(cause) };
      }
    }
    void Promise.all(missing.map(async id => {
      const request = scope.reads.get(id) ?? read(id);
      scope.reads.set(id, request);
      return [id, await request] as const;
    })).then(rows => { if (current) setResolved({ scope, names: new Map(rows) }); });
    return () => { current = false; };
  }, [projectId, scope, missingKey]);

  const readFor = (id: string) => resolved?.scope === scope ? resolved.names.get(id) : undefined;
  const error = ids.map(id => readFor(id)?.error).find(Boolean);
  return {
    selected: ids.map(id => {
      const name = scope.pageNames.get(id);
      const read = readFor(id);
      return {
        id,
        name: name ?? read?.name ?? scope.pickedNames.get(id) ?? `设定 ${id}（正在读取名称）`,
        readable: Boolean(name || (read && !read.error)),
      };
    }),
    remember: (row: CandidateRow) => {
      if (row.kind) scope.pickedNames.set(row.id, `${row.name}（${WORLDVIEW_KIND_LABELS[row.kind]}）`);
    },
    error: error ? `关联设定名称读取失败：${error}` : null,
    retry: () => setRetryToken(value => value + 1),
  };
}
