//! 全局搜索状态：查询、防抖、乱序防护、分类筛选、最近搜索与统一跳转。
//!
//! 设计要点：
//! - 输入防抖 220ms（任务书建议 180–250ms）；请求代际 `seq` 保证旧响应不覆盖新结果。
//! - 弹窗关闭时清理防抖定时器；最近搜索持久化在 localStorage（见 globalSearchBridge）。
//! - 页面跳转与命令执行交给搜索服务；目标模块只消费切页成功后投递的 pendingLocate。
//! - 同一弹窗的键盘顺序为句式、最近搜索（仅空查询）、命令、数据，写操作仍需二次确认。

import { create } from "zustand";

import {
  globalSearch,
  GLOBAL_SEARCH_SCOPE_CATEGORIES,
  loadRecentSearches,
  persistRecentSearches,
  clearRecentSearches as clearRecentPersisted,
  saveRecentSearch,
  type GlobalSearchCategoryFilter,
  type GlobalSearchResult,
} from "../lib/globalSearchBridge";
import {
  COMPONENT_SEARCH_LIMIT,
  mergeComponentSearchResults,
  searchBuiltinComponents,
} from "../lib/globalSearchComponents";
import type { CommandDef } from "../lib/commandRegistry";
import { t as translate } from "../i18n";
import { resolveCommandPhrase, type PhraseResolution } from "../lib/bridge";
import { looksLikePhrase, phraseRowCount } from "../lib/commandPhrases";
import {
  commandsForQuery,
  executePhraseWrite,
  executeSearchCommand,
  hydrateCommandSources,
} from "../services/globalSearchCommands";
import {
  navigateToPhraseItem,
  navigateToSearchResult,
  navigateToSearchTarget,
  type SearchLocateTarget,
} from "../services/globalSearchNavigation";

export interface GlobalSearchLocateIntent extends SearchLocateTarget {
  /** 每次实际投递时递增，支持重复定位同一对象。 */
  token: number;
}

const SEARCH_DEBOUNCE_MS = 220;
/** 句式解析防抖：比数据搜索更短，保证命令反馈跟手；后端解析是纯本地查库。 */
const PHRASE_DEBOUNCE_MS = 120;

interface GlobalSearchState {
  open: boolean;
  query: string;
  /** 仅筛选维度；"all" = 全部分类。 */
  activeCategory: GlobalSearchCategoryFilter;
  /**
   * 项目作用域（沉浸工作空间 P1）：非空时只搜与该 Profile 有显式关联的数据。
   * 由 WorkbenchShell 随「有效沉浸态 + 选中项目」同步；退出沉浸态自动清空。
   */
  scopeProjectId: string | null;
  scopeProjectName: string | null;
  /** 当前可见态下应恢复的作用域（用户点「搜索全部」只暂停本次，关窗后恢复）。 */
  scopeDefaultProjectId: string | null;
  scopeDefaultProjectName: string | null;
  results: Awaited<ReturnType<typeof globalSearch>> | null;
  loading: boolean;
  error: string | null;
  activeIndex: number;
  recent: string[];
  pendingLocate: GlobalSearchLocateIntent | null;
  /** 交互提示（如应用启动失败原因），弹窗底部展示。 */
  notice: string | null;
  /**
   * 当前展示的命令列表（空查询 = 默认列表；有关键词 = 全量过滤后的前 N 条）。
   * flat 键盘序中位于数据结果之前。
   */
  commands: CommandDef[];
  /**
   * 句式命令解析结果。null = 帧表未命中/时间不可解析/整句标题冲突，
   * 一律按普通搜索处理（不提示错误、不改变搜索行为）。
   */
  phrase: PhraseResolution | null;
  phraseLoading: boolean;
  /** 已用第一次 Enter 武装的候选任务 id；再次 Enter 才真正写入。 */
  phraseArmed: string | null;
  /** 写意图执行在途：阻止重复 Enter 造成「完成→反开」这类二次切换。 */
  phraseExecuting: boolean;

  openSearch: () => void;
  closeSearch: () => void;
  toggleSearch: () => void;
  setQuery: (q: string) => void;
  setActiveCategory: (c: GlobalSearchCategoryFilter) => void;
  /**
   * 设置项目作用域。`id = null` 回到全局搜索；`name` 仅用于弹窗展示。
   * 作用域变化会收敛分类筛选（离开有效分类时回落到"all"），进行中的查询立即重查。
   */
  setScopeProject: (id: string | null, name?: string | null) => void;
  /**
   * 暂停项目作用域（弹窗「搜索全部」）：本次搜索回到全局，但保留默认作用域，
   * 关窗后下一次打开仍按当前 Profile 收敛。
   */
  suspendScope: () => void;
  /** 恢复默认项目作用域（弹窗「仅当前项目」）；无默认作用域时为空操作。 */
  resumeScope: () => void;
  retry: () => void;
  moveActive: (delta: number) => void;
  setActiveIndex: (i: number) => void;
  /** 组装命令列表（读当前 query 与场景/工作流最新数据；纯本地，不发请求）。 */
  refreshCommands: () => void;
  /** 弹窗打开时水合动态实体列表（场景/工作流；既有列表命令，自带守卫），
   * 完成后重建命令列表。失败静默降级为静态命令，不弹数据搜索的错误横幅。 */
  hydrateCommands: () => void;
  /** 执行命令（只允许打开/跳转/草稿/运行类动作，见 commandRegistry 白名单）。 */
  executeCommand: (cmd: CommandDef) => void;
  /** 解析当前输入；仅 looksLikePhrase 命中时由 setQuery 调度。 */
  refreshPhrase: () => Promise<void>;
  /** Escape 先取消二次确认；返回是否消费了这次 Escape。 */
  disarmPhrase: () => boolean;
  /** 激活句式区第 index 行：写意图两段式确认，查询项直接跳转。 */
  activatePhraseRow: (index: number) => void;
  /** 执行结果跳转（记录最近搜索 → 分类分发）。 */
  openResult: (item: GlobalSearchResult) => void;
  /** 目标模块消费定位意图后调用（清除意图）。 */
  consumeLocate: () => void;
  /** 通用一次性定位意图（Agent 操作记录等来源复用同一通道）。 */
  requestLocate: (intent: Omit<GlobalSearchLocateIntent, "token">) => void;
  /** 胶囊「最近暂存」跳转完整暂存架并定位条目（复用同一 pendingLocate 通道）。 */
  requestShelfLocate: (id: string, kind: string) => void;
  /**
   * 从 Agent 会话跳转到规划功能详情（ADR-0010）：
   * planId 是功能所属计划 ID；workspaceProjectId 是项目根，导航/授权用它。
   */
  requestPlanningFeatureLocate: (
    featureId: string,
    planId: string,
    workspaceProjectId?: string | null,
  ) => void;
  clearRecent: () => void;
  setNotice: (n: string | null) => void;
}

let debounceTimer: number | undefined;
let phraseDebounceTimer: number | undefined;
let searchSeq = 0;
let phraseSeq = 0;
let locateSeq = 0;

function clearDebounce() {
  if (debounceTimer !== undefined) {
    window.clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
}

function clearPhraseDebounce() {
  if (phraseDebounceTimer !== undefined) {
    window.clearTimeout(phraseDebounceTimer);
    phraseDebounceTimer = undefined;
  }
}

/** 条件变化时立即作废旧请求和可选中行，不能等到下一次防抖结束。 */
function invalidateResults() {
  clearDebounce();
  searchSeq += 1;
  return { results: null, loading: false, error: null, activeIndex: 0, phraseArmed: null };
}

function scopeSelection(id: string | null, name: string | null, category: GlobalSearchCategoryFilter) {
  const allowed = !id || category === "all" || GLOBAL_SEARCH_SCOPE_CATEGORIES.includes(category);
  return {
    ...invalidateResults(),
    scopeProjectId: id,
    scopeProjectName: name,
    activeCategory: allowed ? category : "all" as const,
  };
}

export const useGlobalSearchStore = create<GlobalSearchState>((set, get) => ({
  open: false,
  query: "",
  activeCategory: "all",
  scopeProjectId: null,
  scopeProjectName: null,
  scopeDefaultProjectId: null,
  scopeDefaultProjectName: null,
  results: null,
  loading: false,
  error: null,
  activeIndex: 0,
  recent: loadRecentSearches(),
  pendingLocate: null,
  notice: null,
  commands: [],
  phrase: null,
  phraseLoading: false,
  phraseArmed: null,
  phraseExecuting: false,

  openSearch: () => {
    clearPhraseDebounce();
    phraseSeq += 1;
    set({
      ...invalidateResults(),
      open: true,
      notice: null,
      phrase: null,
      phraseLoading: false,
    });
    get().hydrateCommands();
    // 关窗保留输入，重新打开时按当前分类和项目读取数据。
    const { query } = get();
    if (query.trim()) void get().retry();
    if (looksLikePhrase(query)) void get().refreshPhrase();
  },

  closeSearch: () => {
    clearPhraseDebounce();
    phraseSeq += 1;
    const s = get();
    set({
      ...scopeSelection(s.scopeDefaultProjectId, s.scopeDefaultProjectName, s.activeCategory),
      open: false,
      phrase: null,
      phraseLoading: false,
    });
  },

  toggleSearch: () => {
    if (get().open) get().closeSearch();
    else get().openSearch();
  },

  setQuery: (q) => {
    const trimmed = q.trim();
    if (trimmed && trimmed === get().query.trim()) {
      // 仅空格变化不重复查库，输入发生编辑仍需重新确认写入。
      set({ query: q, phraseArmed: null });
      return;
    }
    clearPhraseDebounce();
    phraseSeq += 1;
    set({
      ...invalidateResults(),
      query: q,
      notice: null,
      phrase: null,
      phraseLoading: false,
      loading: !!trimmed,
    });
    // 本地命令即时更新，数据和句式独立防抖。
    get().refreshCommands();
    if (!trimmed) return;
    if (looksLikePhrase(trimmed)) {
      phraseDebounceTimer = window.setTimeout(() => {
        phraseDebounceTimer = undefined;
        void get().refreshPhrase();
      }, PHRASE_DEBOUNCE_MS);
    }
    debounceTimer = window.setTimeout(() => {
      debounceTimer = undefined;
      void get().retry();
    }, SEARCH_DEBOUNCE_MS);
  },

  setActiveCategory: (c) => {
    if (c === get().activeCategory) return;
    set({ ...invalidateResults(), activeCategory: c });
    if (get().query.trim()) void get().retry();
  },

  setScopeProject: (id, name) => {
    const nextId = id?.trim() || null;
    const current = get();
    // 默认作用域由工作台维护。「搜索全部」只暂停当前选择，更名不能解除暂停。
    if (nextId === current.scopeDefaultProjectId) {
      if (nextId && name !== undefined && current.scopeDefaultProjectName !== name) {
        set({ scopeDefaultProjectName: name, scopeProjectName: current.scopeProjectId ? name : null });
      }
      return;
    }
    const nextName = nextId ? name ?? null : null;
    const defaults = { scopeDefaultProjectId: nextId, scopeDefaultProjectName: nextName };
    if (current.scopeProjectId === nextId) {
      // 暂停期间退出项目，当前已是全局，只撤销关窗后恢复旧项目的意图。
      set(defaults);
      return;
    }
    set({ ...scopeSelection(nextId, nextName, current.activeCategory), ...defaults });
    if (current.open && current.query.trim()) void get().retry();
  },

  suspendScope: () => {
    const current = get();
    if (current.scopeProjectId === null) return;
    set(scopeSelection(null, null, current.activeCategory));
    if (current.open && current.query.trim()) void get().retry();
  },

  resumeScope: () => {
    const current = get();
    if (current.scopeProjectId !== null || current.scopeDefaultProjectId === null) return;
    set(scopeSelection(current.scopeDefaultProjectId, current.scopeDefaultProjectName, current.activeCategory));
    if (current.open && current.query.trim()) void get().retry();
  },

  retry: async () => {
    clearDebounce();
    const { query, activeCategory, scopeProjectId } = get();
    const trimmed = query.trim();
    if (!trimmed) return;
    const seq = ++searchSeq;
    set({ loading: true, error: null });
    try {
      const categories = activeCategory === "all" ? null : [activeCategory];
      let res = await globalSearch(trimmed, categories, null, scopeProjectId);
      if (seq !== searchSeq) return;
      // 组件库 = 后端外部组件索引 + 前端内置静态目录；项目作用域内组件库分类不参与。
      if (
        res &&
        scopeProjectId === null &&
        (activeCategory === "all" || activeCategory === "components")
      ) {
        const builtinItems = await searchBuiltinComponents(trimmed, COMPONENT_SEARCH_LIMIT);
        if (seq !== searchSeq) return;
        res = mergeComponentSearchResults(res, builtinItems, trimmed, COMPONENT_SEARCH_LIMIT);
      }
      // 保留句式的二次确认位置，避免数据迟到时 Enter 改选其他候选。
      const { phrase, activeIndex } = get();
      set({
        results: res,
        loading: false,
        activeIndex: activeIndex < phraseRowCount(phrase) ? activeIndex : 0,
      });
    } catch (e) {
      if (seq !== searchSeq) return;
      // 只保留同一组条件下重试前的结果。
      set({ loading: false, error: String(e).slice(0, 200) });
    }
  },

  moveActive: (delta) => {
    // flat 序 = 句式区 + 最近搜索（仅空查询）+ 命令组 + 数据结果，与弹窗渲染顺序一致；
    // 命令组只在「全部」分类下展示（与弹窗 showCommands 同一判定）。
    const { commands, results, activeIndex, activeCategory, phrase, query, recent } = get();
    const phraseCount = phraseRowCount(phrase);
    const recentCount = !query.trim() && recent.length > 0 ? recent.length : 0;
    const cmdCount = activeCategory === "all" ? commands.length : 0;
    const total =
      phraseCount +
      recentCount +
      cmdCount +
      (results?.groups.reduce((n, g) => n + g.items.length, 0) ?? 0);
    if (total === 0) return;
    const next = (activeIndex + delta + total) % total;
    // 移动选中即离开原候选：取消武装，避免预览行与执行目标错位。
    set({ activeIndex: next, phraseArmed: null });
  },

  setActiveIndex: (i) => set({ activeIndex: i }),

  refreshPhrase: async () => {
    const trimmed = get().query.trim();
    if (!trimmed || !looksLikePhrase(trimmed)) return;
    const seq = ++phraseSeq;
    set({ phraseLoading: true });
    try {
      const res = await resolveCommandPhrase(trimmed);
      if (seq !== phraseSeq) return; // 输入已变化，旧解析作废
      set({ phrase: res, phraseLoading: false, phraseArmed: null, activeIndex: 0 });
    } catch {
      if (seq !== phraseSeq) return;
      // 解析失败不阻断搜索：如实提示一次，搜索链路继续工作。
      set({
        phrase: null,
        phraseLoading: false,
        phraseArmed: null,
        notice: translate("commandPhrases.notice.parseFailed"),
      });
    }
  },

  disarmPhrase: () => {
    if (!get().phraseArmed) return false;
    set({ phraseArmed: null });
    return true;
  },

  activatePhraseRow: (index) => {
    const { phrase, phraseArmed, phraseExecuting } = get();
    if (!phrase || phraseExecuting) return;

    if (phrase.kind === "query") {
      const item = phrase.items[index];
      if (!item) return;
      get().closeSearch();
      navigateToPhraseItem(item, get().requestLocate);
      return;
    }

    const candidate = phrase.candidates[index];
    if (!candidate) return;
    if (phraseArmed !== candidate.id) {
      set({ activeIndex: index, phraseArmed: candidate.id });
      return;
    }

    const seq = phraseSeq;
    set({ activeIndex: index, phraseArmed: null, phraseExecuting: true });
    void executePhraseWrite(phrase, candidate).then(({ ok, notice }) => {
      set({ phraseExecuting: false });
      // 已提交的写入仍需反馈，但不得关掉下一次搜索或覆盖新输入。
      if (seq !== phraseSeq) return;
      if (ok) get().closeSearch();
      else set({ notice });
    });
  },

  refreshCommands: () => set({ commands: commandsForQuery(get().query) }),

  hydrateCommands: () => {
    get().refreshCommands();
    hydrateCommandSources(get().refreshCommands);
  },

  executeCommand: (cmd) => {
    get().closeSearch();
    executeSearchCommand(cmd.action);
  },

  openResult: (item) => {
    const { query, recent: previous } = get();
    const recent = saveRecentSearch(query, previous);
    persistRecentSearches(recent);
    set({ recent });
    get().closeSearch();

    const seq = searchSeq;
    navigateToSearchResult(item, query.trim(), get().requestLocate, (notice) => {
      if (seq !== searchSeq) return false;
      get().openSearch();
      set({ notice });
      return true;
    });
  },

  consumeLocate: () => set({ pendingLocate: null }),

  requestLocate: (intent) =>
    set({
      pendingLocate: {
        ...intent,
        // 所有定位入口共用同一模块级单调序列；consumeLocate 清空 pendingLocate
        // 不能让下一次定位从 1 重来，否则已消费但仍在途的旧请求会与新请求同 token。
        token: ++locateSeq,
      },
    }),

  requestShelfLocate: (id, kind) =>
    get().requestLocate({ category: "shelf", id, kind, parentId: null, keyword: "" }),

  requestPlanningFeatureLocate: (featureId, planId, workspaceProjectId) => {
    navigateToSearchTarget({
      category: "planning",
      id: featureId,
      kind: "feature",
      parentId: planId,
      workspaceProjectId: workspaceProjectId ?? null,
      keyword: "",
    }, get().requestLocate);
  },

  clearRecent: () => {
    clearRecentPersisted();
    set({ recent: [] });
  },

  setNotice: (n) => set({ notice: n }),
}));

/** 测试用：重置请求代际与防抖定时器（避免跨用例污染）。 */
export function resetGlobalSearchTimers() {
  clearDebounce();
  clearPhraseDebounce();
  searchSeq += 1;
  phraseSeq += 1;
  // 测试隔离：定位 token 是模块级全局序列，重置避免用例间继承。
  locateSeq = 0;
}
