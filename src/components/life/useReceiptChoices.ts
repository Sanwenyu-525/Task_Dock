import { useCallback, useEffect, useRef, useState } from "react";
import { shelfList, type ShelfItem } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";

const PAGE_SIZE = 50;

export function useReceiptChoices() {
  const [choices, setChoices] = useState<ShelfItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const nextOffset = useRef(0);
  const version = useRef(0);

  const load = useCallback(async (append = false) => {
    const offset = append ? nextOffset.current : 0;
    const request = ++version.current;
    if (!append) {
      nextOffset.current = 0;
      setChoices([]);
      setHasMore(false);
    }
    setLoading(true);
    setError(null);
    try {
      const pages = await Promise.all((["image", "file"] as const).map(kind =>
        shelfList({ kind, offset, limit: PAGE_SIZE, sort: "recent" })));
      if (request !== version.current) return;
      const more = pages.flatMap(page => page.items);
      setChoices(previous => {
        const unique = new Map((append ? [...previous, ...more] : more).map(item => [item.id, item]));
        return [...unique.values()].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
      });
      nextOffset.current = offset + PAGE_SIZE;
      setHasMore(pages.some(page => page.total > nextOffset.current));
    } catch (reason) {
      if (request === version.current) setError(errorMessage(reason));
    } finally {
      if (request === version.current) setLoading(false);
    }
  }, []);
  useEffect(() => () => { version.current += 1; }, []);
  return { choices, loading, error, hasMore, load };
}
