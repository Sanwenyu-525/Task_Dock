//! 胶囊面板 · 全局搜索二级视图（直接搜，不跳完整工作台）。
//!
//! 形态（见 `docs/ui-themes/25-capsule-panel-ui-spec.md` §6·5）：
//! - 不做浮层/居中弹窗：胶囊窗口被 Win32 `SetWindowRgn` 硬裁剪，浮层必被裁掉；
//!   本视图复用面板区（与「网址分区管理」「文件预演」同一套二级页模式）；
//! - 数据走与完整工作台同一个 `global_search` 只读命令与同一套组件库合并逻辑；
//! - 结果渲染复用 `GlobalSearchResults`（分组、图标、命中高亮、键盘选中态同一份）；
//! - 点击结果：应用直接启动（`navNavigate`），其余经跨窗导航提交页面 + `locate`
//!   载荷，由工作台复用现有 `pendingLocate` 定位链路精确落到条目。
//!
//! 键盘：↑↓ 选择、Enter 打开（输入框内）；按钮聚焦时 Enter 走原生点击；
//! 输入法组合（IME）期间只更新文本、不发请求，落字后立即用最终文本检索；
//! Esc 先退出一级视图回到当前分类面板，再按一次才由外壳收起面板。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CompositionEvent as ReactCompositionEvent,
  type KeyboardEvent,
} from "react";
import { ArrowLeft, X } from "lucide-react";
import { PanelHead, type SegOption } from "./PanelKit";
import CapsuleSearchCategories from "./CapsuleSearchCategories";
import SearchField from "../ui/SearchField";
import Spinner from "../ui/Spinner";
import { GlobalSearchResults } from "../global-search/GlobalSearchResults";
import useImeComposition from "../../hooks/useImeComposition";
import { useLocale } from "../../hooks/useLocale";
import { errorMessage } from "../../lib/errors";
import {
  clearRecentSearches,
  globalSearch,
  GLOBAL_SEARCH_CATEGORIES,
  GLOBAL_SEARCH_CATEGORY_LABELS,
  loadRecentSearches,
  persistRecentSearches,
  saveRecentSearch,
  type GlobalSearchCategoryFilter,
  type GlobalSearchResponse,
  type GlobalSearchResult,
} from "../../lib/globalSearchBridge";
import {
  COMPONENT_SEARCH_LIMIT,
  mergeComponentSearchResults,
  searchBuiltinComponents,
} from "../../lib/globalSearchComponents";
import { navNavigate } from "../../lib/navigation";
import { openWorkbench } from "../../lib/workbenchNav";
import { searchResultTab } from "../../services/globalSearchNavigation";
import type { WorkbenchNavTarget } from "../../lib/bridge";

/** 输入防抖：与完整工作台全局搜索同一口径（`useGlobalSearchStore` 220ms）。 */
const SEARCH_DEBOUNCE_MS = 220;

const CATEGORY_OPTIONS: readonly SegOption<GlobalSearchCategoryFilter>[] = [
  { value: "all", label: GLOBAL_SEARCH_CATEGORY_LABELS.all },
  ...GLOBAL_SEARCH_CATEGORIES.map((c) => ({
    value: c,
    label: GLOBAL_SEARCH_CATEGORY_LABELS[c],
  })),
];

export default function CapsuleSearchLite({ onBack }: { onBack: () => void }) {
  const { t } = useLocale();
  const ime = useImeComposition();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<GlobalSearchCategoryFilter>("all");
  const [results, setResults] = useState<GlobalSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches());
  const [activeIndex, setActiveIndex] = useState(0);

  const seqRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  /** 最新输入值：compositionend 等事件回调里读取（不等下一次渲染）。 */
  const queryRef = useRef("");

  // 打开即聚焦输入框；卸载时清掉防抖定时器并作废在途响应。
  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      seqRef.current += 1;
    };
  }, []);

  // 新结果 / 切分类 / 重试后把结果区滚回顶部，不沿用上一份列表的滚动位置。
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [results, category, error]);

  const clearTimer = () => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  };

  /** 作废在途查询并清掉旧错误/选中态。`keepResults`：连续输入时保留上一份结果做淡化占位，
   *  不把正文闪成「搜索中…」；切分类 / 清空 / 重试仍直接清空。 */
  const invalidate = (keepResults = false) => {
    clearTimer();
    seqRef.current += 1;
    if (!keepResults) setResults(null);
    setError(null);
    setActiveIndex(0);
  };

  /** 统一调度一次查询：`delayMs` 为 0 表示立即（组合输入落字 / 最近搜索再次触发会走原路径）。 */
  const scheduleSearch = (value: string, delayMs: number, keepResults: boolean) => {
    queryRef.current = value;
    invalidate(keepResults);
    setLoading(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      void runSearch(value, category);
    }, delayMs);
  };

  const runSearch = useCallback(
    async (rawQuery: string, cat: GlobalSearchCategoryFilter) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        let res = await globalSearch(trimmed, cat === "all" ? null : [cat], null, null);
        if (seq !== seqRef.current) return;
        // 组件库 = 后端外部组件索引 + 前端内置静态目录（与工作台全局搜索同一合并口径）。
        if (cat === "all" || cat === "components") {
          const builtinItems = await searchBuiltinComponents(trimmed, COMPONENT_SEARCH_LIMIT);
          if (seq !== seqRef.current) return;
          res = mergeComponentSearchResults(res, builtinItems, trimmed, COMPONENT_SEARCH_LIMIT);
        }
        setResults(res);
        setLoading(false);
        setActiveIndex(0);
      } catch (e) {
        if (seq !== seqRef.current) return;
        setLoading(false);
        setError(errorMessage(e).slice(0, 200));
      }
    },
    [],
  );

  /** 输入变化：连续输入保留上一份结果做淡化占位，防抖 220ms 后发起查询。 */
  const onQueryChange = (value: string) => {
    queryRef.current = value;
    setQuery(value);
    setNotice(null);
    // 输入法组合中的拼音/假名是中间态：只更新输入框文本，不发请求；
    // 取消未发的防抖与在途响应，等 compositionend 用最终文本检索（见 onCompositionEnd）。
    if (ime.isComposingNow()) {
      clearTimer();
      seqRef.current += 1;
      setLoading(false);
      return;
    }
    if (!value.trim()) {
      invalidate(false);
      setLoading(false);
      return;
    }
    scheduleSearch(value, SEARCH_DEBOUNCE_MS, true);
  };

  /** 组合输入开始：取消未发的防抖和在途响应，避免拿半截拼音去搜。 */
  const onCompositionStart = (e: ReactCompositionEvent<HTMLDivElement>) => {
    ime.onCompositionStart(e);
    clearTimer();
    seqRef.current += 1;
    setLoading(false);
  };

  /** 组合输入结束：拿最终落字文本立即检索（键盘已选完候选，不再多等一个防抖窗口）。 */
  const onCompositionEnd = (e: ReactCompositionEvent<HTMLDivElement>) => {
    ime.onCompositionEnd(e);
    const target = e.target as HTMLInputElement | null;
    const value = target && typeof target.value === "string" ? target.value : queryRef.current;
    queryRef.current = value;
    setQuery(value);
    if (!value.trim()) {
      invalidate(false);
      setLoading(false);
      return;
    }
    scheduleSearch(value, 0, false);
  };

  /** 点最近搜索 / 重试：不防抖，立即发起。 */
  const submitNow = (value: string, cat: GlobalSearchCategoryFilter = category) => {
    queryRef.current = value;
    setQuery(value);
    setNotice(null);
    invalidate(false);
    if (!value.trim()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void runSearch(value, cat);
  };

  const onCategoryChange = (next: GlobalSearchCategoryFilter, byPointer: boolean) => {
    if (next === category) return;
    setCategory(next);
    invalidate(false);
    // 鼠标点分类 chip 后把焦点还给输入框，选完分类可以直接继续打字；
    // 键盘在分段条上用 ←→ 切换时保持焦点落在 tab 上，不抢焦点。
    if (byPointer) inputRef.current?.focus({ preventScroll: true });
    if (!query.trim()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void runSearch(query, next);
  };

  const clearRecent = () => {
    clearRecentSearches();
    setRecent([]);
  };

  const flatItems = useMemo(
    () => results?.groups.flatMap((g) => g.items) ?? [],
    [results],
  );

  const moveActive = (delta: number) => {
    if (flatItems.length === 0) return;
    setActiveIndex((i) => (i + delta + flatItems.length) % flatItems.length);
  };

  const openItem = (item: GlobalSearchResult) => {
    const q = query.trim();
    if (q) {
      const next = saveRecentSearch(q, recent);
      persistRecentSearches(next);
      setRecent(next);
    }
    setNotice(null);
    const id = item.target_id ?? item.id;

    // 应用 / 网址：直接在胶囊里启动（网址由后端按 target_type 打开，不需要打开工作台）。
    if (item.category === "apps" || item.category === "websites") {
      void (async () => {
        try {
          const result = await navNavigate(id, { action: "focus_or_launch" });
          if (!result.success) throw new Error(result.reason || t("capsule.search.launchUnavailable"));
        } catch (e) {
          setNotice(t("capsule.search.launchFailed", { reason: errorMessage(e).slice(0, 140) }));
        }
      })();
      return;
    }

    let target: WorkbenchNavTarget;
    if (item.category === "agents") {
      target = item.parent_id && id
        ? {
            tab: "agents",
            sourceId: item.parent_id,
            sessionId: id,
            refId: item.kind === "run" ? item.id : null,
          }
        : { tab: "agents" };
    } else {
      const tab = searchResultTab(item.category);
      if (!tab) {
        setNotice(t("capsule.search.unsupported"));
        return;
      }
      target = {
        tab,
        locate: {
          category: item.category,
          id,
          kind: item.kind,
          parentId: item.parent_id,
          workspaceProjectId: item.workspace_project_id,
          keyword: q.slice(0, 100),
        },
      };
    }

    void (async () => {
      try {
        const outcome = await openWorkbench(target);
        if (outcome.status === "failed") {
          setNotice(outcome.error ?? t("capsule.search.openFailed"));
        }
      } catch (e) {
        setNotice(t("capsule.search.openFailedReason", { reason: errorMessage(e).slice(0, 140) }));
      }
    })();
  };

  /** 视图根部键盘：输入框聚焦时 ↑↓ 选结果、Enter 打开当前选中项。 */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (ime.isComposing(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (flatItems.length === 0) return;
      e.preventDefault();
      moveActive(e.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (e.key === "Enter") {
      // 焦点在按钮上时 Enter 由按钮自身的点击语义处理，避免重复打开。
      const target = e.target as HTMLElement | null;
      if (target?.closest("button")) return;
      // 新查询还在防抖/请求中：屏上保留的是上一份淡化结果，Enter 不得打开旧条目。
      if (loading) return;
      const item = flatItems[activeIndex];
      if (!item) return;
      e.preventDefault();
      openItem(item);
    }
  };

  const trimmed = query.trim();
  const showRecent = !trimmed && recent.length > 0;
  const showEmpty = !!trimmed && !loading && !error && flatItems.length === 0;

  return (
    <div
      className="cap-gs"
      onKeyDown={onKeyDown}
      onCompositionStart={onCompositionStart}
      onCompositionEnd={onCompositionEnd}
    >
      <PanelHead
        title={t("capsule.search.title")}
        sub={t("capsule.search.sub")}
        layout="inline"
        back={
          <button
            type="button"
            className="cap-iconbtn cap-head-back-btn"
            aria-label={t("capsule.search.back")}
            data-tip={t("capsule.search.back")}
            data-tip-placement="bottom"
            onClick={onBack}
          >
            <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        }
      />
      <SearchField
        className="cap-gs-field ui-search--capsule"
        value={query}
        onChange={onQueryChange}
        onClear={() => setCategory("all")}
        placeholder={t("capsule.search.placeholder")}
        ariaLabel={t("capsule.search.inputAria")}
        clearLabel={t("capsule.search.clear")}
        inputRef={inputRef}
        autoFocus
      />
      <CapsuleSearchCategories
        value={category}
        label={t("capsule.search.categoriesAria")}
        options={CATEGORY_OPTIONS}
        onChange={onCategoryChange}
      />
      <div ref={bodyRef} className="cap-gs-body">
        {error ? (
          <div className="cap-gs-state is-error" role="alert">
            <span>{t("capsule.search.failed", { reason: error })}</span>
            <button
              type="button"
              className="cap-link"
              onClick={() => submitNow(query)}
            >
              {t("capsule.search.retry")}
            </button>
          </div>
        ) : results && flatItems.length > 0 ? (
          <div
            className="cap-gs-results"
            data-stale={loading ? "true" : undefined}
            aria-busy={loading || undefined}
            /* 刷新中整块不可交互（鼠标由 CSS pointer-events 挡、键盘/读屏由 inert 挡），
               不让旧结果被 Tab/Enter 误开 */
            inert={loading || undefined}
          >
            <GlobalSearchResults
              groups={results.groups}
              /* 结果还在刷新时沿用这份结果自己的关键词做高亮，和屏上条目一致 */
              keyword={results.query || query}
              activeIndex={activeIndex}
              onSelect={openItem}
              onHoverIndex={setActiveIndex}
              capsule
            />
          </div>
        ) : loading ? (
          <div
            className="cap-gs-state"
            role="status"
            aria-label={t("capsule.search.searchingAria")}
          >
            <Spinner size={14} />
            <span>{t("capsule.search.searching")}</span>
          </div>
        ) : showEmpty ? (
          <div className="cap-gs-state" role="status">{t("capsule.search.empty")}</div>
        ) : showRecent ? (
          <div className="cap-gs-recent">
            <div className="cap-gs-recent-head">
              <span>{t("capsule.search.recent")}</span>
              <button
                type="button"
                className="cap-gs-recent-clear"
                onClick={clearRecent}
              >
                {t("capsule.search.recentClear")}
              </button>
            </div>
            {recent.map((r) => (
              <button
                key={r}
                type="button"
                className="cap-gs-recent-item cap-card is-interactive"
                onClick={() => {
                  submitNow(r);
                  inputRef.current?.focus();
                }}
              >
                {r}
              </button>
            ))}
          </div>
        ) : (
          <div className="cap-gs-state">{t("capsule.search.start")}</div>
        )}
      </div>
      {notice ? (
        <div className="cap-gs-notice" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="cap-gs-notice-close"
            aria-label={t("capsule.search.noticeDismiss")}
            data-tip={t("capsule.search.noticeDismiss")}
            onClick={() => setNotice(null)}
          >
            <X size={13} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {/* 读屏播报：结果数（无匹配由空态自身的 role="status" 播报，不重复出声） */}
      <div className="sr-only" role="status">
        {loading || error || !results || flatItems.length === 0
          ? ""
          : t("capsule.search.countAria", { n: flatItems.length })}
      </div>
      <footer className="cap-foot cap-gs-foot">
        <span className="cap-foot-note">{t("capsule.search.footNav")}</span>
        <span className="cap-foot-note">{t("capsule.search.footEsc")}</span>
      </footer>
    </div>
  );
}