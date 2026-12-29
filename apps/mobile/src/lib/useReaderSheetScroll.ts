import { useEffect, useRef, type ComponentRef } from "react";
import type { ScrollView } from "react-native";

export type ReaderSheetTab = "toc" | "notes" | "bookmarks";
interface SheetScope {
  projectId: string;
  signal: AbortSignal;
  offsets: Record<ReaderSheetTab, number>;
  focusedChapter: string | null;
}
interface SheetVisit {
  key: number;
  owner: SheetScope;
  tab: ReaderSheetTab;
  chapterId: string | null;
  opened: boolean;
  contentReady: boolean;
  pending: "current" | "offset" | null;
  viewport: number;
  content: number;
  row: { top: number; height: number } | null;
  restoringY: number | null;
}
const normalize = (y: number) => Number.isFinite(y) ? Math.max(0, y) : 0;
export function readerSheetScrollTarget(requested: number, content: number, viewport: number): number {
  return Math.min(normalize(requested), Math.max(0, normalize(content) - normalize(viewport)));
}

/** One sheet, three separate scroll memories. Exact measured current-row
 * coordinates are used when entering a new chapter's TOC; no guessed row height. */
export function useReaderSheetScroll({ open, tab, projectId, sourceSignal, chapterId, contentReady = true }: {
  open: boolean;
  tab: ReaderSheetTab;
  projectId: string;
  sourceSignal: AbortSignal;
  chapterId: string | null;
  /** A loading placeholder must not consume or clamp remembered list pixels. */
  contentReady?: boolean;
}) {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const scope = useRef<SheetScope>({ projectId, signal: sourceSignal, offsets: { toc: 0, notes: 0, bookmarks: 0 }, focusedChapter: null });
  const visitRef = useRef<SheetVisit | null>(null);
  const nextKey = useRef(0);
  if (scope.current.projectId !== projectId || scope.current.signal !== sourceSignal) {
    scope.current = { projectId, signal: sourceSignal, offsets: { toc: 0, notes: 0, bookmarks: 0 }, focusedChapter: null };
  }
  const owner = scope.current;
  const previous = visitRef.current;
  if (!previous || previous.owner !== owner || previous.tab !== tab || (open && !previous.opened) ||
      previous.contentReady !== contentReady || (tab === "toc" && previous.chapterId !== chapterId)) {
    const focus = tab === "toc" && chapterId !== null && owner.focusedChapter !== chapterId;
    visitRef.current = { key: ++nextKey.current, owner, tab, chapterId, opened: open, contentReady,
      pending: focus ? "current" : "offset", viewport: 0, content: 0, row: null, restoringY: null };
  } else {
    previous.opened = open;
  }
  const visit = visitRef.current!;
  const isCurrent = () => mounted.current && visitRef.current === visit && visit.opened &&
    scope.current === owner && visit.contentReady && !owner.signal.aborted;
  const restore = () => {
    if (!isCurrent() || !visit.pending || !scrollRef.current || !(visit.viewport > 0 && visit.content > 0)) return;
    if (visit.pending === "current" && !visit.row) return;
    const wanted = visit.pending === "current" && visit.row
      ? visit.row.top - Math.max(0, (visit.viewport - visit.row.height) / 2)
      : owner.offsets[tab];
    const target = readerSheetScrollTarget(wanted, visit.content, visit.viewport);
    visit.pending = null;
    visit.restoringY = target;
    owner.offsets[tab] = target;
    if (tab === "toc") owner.focusedChapter = chapterId;
    scrollRef.current.scrollTo({ y: target, animated: false });
  };
  const onScroll = ({ nativeEvent }: { nativeEvent: { contentOffset: { y: number } } }) => {
    if (!isCurrent() || visit.pending) return;
    const y = normalize(nativeEvent.contentOffset.y);
    // The first mount may emit offset=0 before our exact scroll request.
    if (visit.restoringY !== null && Math.abs(y - visit.restoringY) > 1) return;
    visit.restoringY = null;
    owner.offsets[tab] = y;
  };
  const onScrollBeginDrag = (event: { nativeEvent: { contentOffset: { y: number } } }) => {
    if (!isCurrent()) return;
    // Actual user movement always wins over a delayed layout/restoration.
    visit.pending = null;
    visit.restoringY = null;
    if (tab === "toc") owner.focusedChapter = chapterId;
    onScroll(event);
  };
  return {
    scrollRef, key: visit.key, onScroll, onScrollBeginDrag,
    onLayout: ({ nativeEvent }: { nativeEvent: { layout: { height: number } } }) => {
      if (!isCurrent()) return;
      visit.viewport = normalize(nativeEvent.layout.height); restore();
    },
    onContentSizeChange: (_width: number, height: number) => {
      if (!isCurrent()) return;
      visit.content = normalize(height); restore();
    },
    onCurrentChapterLayout: (top: number, height: number) => {
      if (!isCurrent() || tab !== "toc" || visit.pending !== "current" || !Number.isFinite(top) || !Number.isFinite(height) || height <= 0) return;
      visit.row = { top: normalize(top), height }; restore();
    },
  };
}
