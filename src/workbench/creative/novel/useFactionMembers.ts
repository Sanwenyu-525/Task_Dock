import { useEffect, useRef, useState } from "react";
import { novelCharacterList } from "./ipc";
import { errorText } from "./shared";
import type { NovelCharacter } from "./types";

const PAGE_LIMIT = 200;
interface MemberPage {
  key: string;
  characters: NovelCharacter[];
  charactersLoaded: boolean;
  charactersTotal?: number;
  charactersTruncated?: boolean;
  charactersLoadingMore: boolean;
  charactersMoreError: string | null;
  error: string | null;
}
interface MemberRequest {
  projectId: string;
  entryId: string;
  offset: number;
  busy: boolean;
}
function empty(key: string): MemberPage {
  return { key, characters: [], charactersLoaded: false, charactersLoadingMore: false,
    charactersMoreError: null, error: null };
}

/** 势力详情成员页：按稳定 ID 读取，独立持有分页、失败重试和旧响应隔离。 */
export function useFactionMembers(projectId: string, entryId: string | null, refresh: number) {
  const key = JSON.stringify([projectId, entryId, refresh]);
  const [page, setPage] = useState(() => empty(key));
  const request = useRef<MemberRequest | null>(null);
  const current = page.key === key ? page : empty(key);

  async function load(scope: MemberRequest, append: boolean) {
    if (scope.busy) return;
    scope.busy = true;
    if (append) setPage((previous) => ({ ...previous, charactersLoadingMore: true, charactersMoreError: null }));
    try {
      const result = await novelCharacterList(scope.projectId, null, {
        factionEntryId: scope.entryId, limit: PAGE_LIMIT, offset: scope.offset,
      });
      if (request.current !== scope) return;
      if (!result || !Array.isArray(result.characters)) throw new Error("势力成员列表返回不完整");
      scope.offset += result.characters.length;
      setPage((previous) => ({
        key,
        characters: append
          ? [...new Map([...previous.characters, ...result.characters].map((row) => [row.id, row])).values()]
          : result.characters,
        charactersLoaded: true,
        charactersTotal: typeof result.total === "number" ? result.total : undefined,
        charactersTruncated: Boolean(result.truncated) && result.characters.length > 0,
        charactersLoadingMore: false,
        charactersMoreError: null,
        error: null,
      }));
    } catch (cause) {
      if (request.current !== scope) return;
      setPage((previous) => append
        ? { ...previous, charactersLoadingMore: false, charactersMoreError: errorText(cause) }
        : { ...empty(key), error: errorText(cause) });
    } finally {
      scope.busy = false;
    }
  }

  useEffect(() => {
    setPage(empty(key));
    if (!entryId) { request.current = null; return; }
    const scope: MemberRequest = { projectId, entryId, offset: 0, busy: false };
    request.current = scope;
    void load(scope, false);
    return () => { if (request.current === scope) request.current = null; };
  }, [projectId, entryId, refresh, key]);

  function onLoadMoreCharacters() {
    if (!current.charactersTruncated || !request.current) return;
    void load(request.current, true);
  }

  const { key: _key, ...result } = current;
  return { ...result, onLoadMoreCharacters };
}
