//! 桌面舱全量搜索状态：本地快捷指令/桌面文件/暂存托盘 + 后端 global_search，
//! 180ms 防抖调用后端，↑↓ 选择、Enter 打开/执行、Esc 分层收起。

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { globalSearch, type GlobalSearchGroup, type GlobalSearchResult } from "../../lib/globalSearchBridge";
import { errorMessage } from "../../lib/errors";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import type { ShelfItem } from "../../lib/contracts/models";
import type { CabinZone } from "./cabinModel";
import type { CommandRow, CommandId, SearchSection, SearchRow } from "./cabinSearchModel";
import { buildLocalSections, flattenSections, mergeGlobalSections } from "./cabinSearchModel";

const DEBOUNCE_MS = 180;
const LIMIT_PER_CATEGORY = 6;
const EMPTY_GROUPS: GlobalSearchGroup[] = [];

export interface CabinSearchState {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  setQuery: (value: string) => void;
  sections: SearchSection[];
  rows: SearchRow[];
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  loading: boolean;
  error: string | null;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  chooseIndex: (index: number) => void;
}

export interface CabinSearchOptions {
  open: boolean;
  focusNonce: number;
  scopeKey?: number;
  commands: CommandRow[];
  files: DesktopFileItem[];
  zoneLabels: Record<CabinZone, string>;
  shelfItems: ShelfItem[];
  onChooseCommand: (id: CommandId) => void;
  onChooseFile: (item: DesktopFileItem) => void;
  onChooseShelf: (id: string) => void;
  onChooseResult: (item: GlobalSearchResult, keyword: string) => void;
  onEscapeEmpty: () => void;
}

export function useCabinSearch(options: CabinSearchOptions): CabinSearchState {
  const {
    open,
    focusNonce,
    scopeKey = 0,
    commands,
    files,
    zoneLabels,
    shelfItems,
    onChooseCommand,
    onChooseFile,
    onChooseShelf,
    onChooseResult,
    onEscapeEmpty,
  } = options;

  const inputRef = useRef<HTMLInputElement>(null);
  const [request, setRequest] = useState(() => ({ scope: scopeKey, value: "" }));
  const [response, setResponse] = useState<{ request: typeof request; groups: GlobalSearchGroup[]; error: string | null } | null>(null);
  // Identity, not just query text, prevents A → B → A or reopened-scope stale results.
  const query = open && request.scope === scopeKey ? request.value : "";
  const currentResponse = query.trim() && response?.request === request ? response : null;
  const groups = currentResponse?.groups ?? EMPTY_GROUPS;
  const loading = Boolean(query.trim()) && !currentResponse;
  const error = currentResponse?.error ?? null;
  const [activeIndex, setActiveIndex] = useState(0);
  function setQuery(value: string) {
    setRequest(current => current.scope === scopeKey && current.value === value ? current : { scope: scopeKey, value });
    setActiveIndex(0);
  }

  const onChooseCommandRef = useRef(onChooseCommand);
  onChooseCommandRef.current = onChooseCommand;
  const onChooseFileRef = useRef(onChooseFile);
  onChooseFileRef.current = onChooseFile;
  const onChooseShelfRef = useRef(onChooseShelf);
  onChooseShelfRef.current = onChooseShelf;
  const onChooseResultRef = useRef(onChooseResult);
  onChooseResultRef.current = onChooseResult;
  const onEscapeRef = useRef(onEscapeEmpty);
  onEscapeRef.current = onEscapeEmpty;

  // 本地分组：快捷指令 → 桌面文件 → 暂存托盘。
  const localSections = useMemo(
    () => buildLocalSections(query, files, zoneLabels, shelfItems, commands),
    [query, files, zoneLabels, shelfItems, commands],
  );
  // 后端分组追加在本地结果之后；暂存条目与本地托盘去重，其余不做后过滤。
  const sections = useMemo(
    () => mergeGlobalSections(localSections, groups, new Set(shelfItems.map((item) => item.id))),
    [localSections, groups, shelfItems],
  );
  const rows = useMemo(() => flattenSections(sections), [sections]);

  useEffect(() => {
    if (!open) {
      setRequest({ scope: scopeKey, value: "" });
      setResponse(null);
      setActiveIndex(0);
      return;
    }
    // 每次打开舱（或点搜索入口）都把焦点交给搜索框，键盘路径一步到位；
    // 但若用户已进入行内重命名 / 桌面便签等输入框（打开动画下一帧前开始操作），不抢走焦点。
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement as HTMLElement | null;
      const editing =
        active &&
        active !== inputRef.current &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.isContentEditable ||
          active.closest("[contenteditable='true']") !== null);
      if (editing) return;
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, focusNonce, scopeKey]);

  useEffect(() => {
    if (!open || request.scope !== scopeKey || !request.value.trim()) return;
    let alive = true;
    const trimmed = request.value.trim();
    const timer = window.setTimeout(() => {
      void globalSearch(trimmed, null, LIMIT_PER_CATEGORY).then(
        (result) => {
          if (!alive) return;
          setResponse({ request, groups: result.groups, error: null });
          setActiveIndex(0);
        },
        (cause) => {
          if (!alive) return;
          setResponse({ request, groups: [], error: errorMessage(cause) });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, request, scopeKey]);

  useEffect(() => {
    if (activeIndex >= rows.length) setActiveIndex(0);
  }, [rows.length, activeIndex]);

  function chooseIndex(index: number) {
    const row = rows[index];
    if (!row) return;
    switch (row.kind) {
      case "command":
        onChooseCommandRef.current(row.id);
        break;
      case "file":
        onChooseFileRef.current(row.item);
        break;
      case "shelf":
        onChooseShelfRef.current(row.item.id);
        break;
      case "global":
        onChooseResultRef.current(row.item, query.trim());
        break;
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (rows.length > 0) setActiveIndex((index) => (index + 1) % rows.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length > 0) setActiveIndex((index) => (index - 1 + rows.length) % rows.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      chooseIndex(activeIndex);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query.trim()) {
        setQuery("");
      } else {
        onEscapeRef.current();
      }
    }
  }

  return {
    inputRef,
    query,
    setQuery,
    sections,
    rows,
    activeIndex,
    setActiveIndex,
    loading,
    error,
    onKeyDown,
    chooseIndex,
  };
}
