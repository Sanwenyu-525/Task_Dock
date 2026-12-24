//! 全局搜索面板：Ctrl+Shift+F 唤起的统一检索入口。
//!
//! 两种承载形态共用同一条业务链路：
//! 1) 传入 `anchorRef` → 锚定在顶栏搜索字段下方的**下拉层**（工作台主入口）；
//! 2) 未传 → 居中**模态弹窗**（主窗口只有快捷键、没有可见的搜索字段）。
//!
//! - 常挂载组件：open=false 时仅保留快捷键监听，不渲染面板（输入不重挂弹层）。
//! - 模态：overlayStack（"dialog" 层）+ 焦点陷阱；Escape 先取消二次确认再关窗。
//! - 下拉：外层交给 ui/Popover 的 "menu" 层——外部点击收起、不锁 Tab 焦点；
//!   武装态（写意图已按过一次 Enter）另注册一层内层 "menu"，让 Escape 先取消
//!   二次确认、再按一次才收起整层，与底部「Esc 取消确认」的提示保持一致。
//! - 键盘：↑/↓ 移动选中、Enter 打开、输入框 Ctrl+A/Ctrl+Backspace 走原生编辑语义。
//! - 命令层（v0.16）：命令分组固定置于数据结果之前（仅「全部」分类下展示），
//!   flat 选中序 = 命令组在前 + 数据结果在后；Enter 按序号分发到命令或数据结果。

import { useEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  X,
  Search,
  Clock,
  Wand2,
  FolderSearch,
  CalendarCheck,
  CalendarRange,
  AlarmClock,
  Boxes,
} from "lucide-react";

import { Popover, useFocusTrap, useOverlayLayer } from "../ui";
import Spinner from "../ui/Spinner";
import {
  GLOBAL_SEARCH_CATEGORIES,
  GLOBAL_SEARCH_CATEGORY_LABELS,
  GLOBAL_SEARCH_SCOPE_CATEGORIES,
  type GlobalSearchCategoryFilter,
} from "../../lib/globalSearchBridge";
import { SEARCH_METRICS } from "../../lib/layoutMetrics";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useGlobalSearchShortcut } from "../../hooks/useGlobalSearchShortcut";
import useImeComposition from "../../hooks/useImeComposition";
import { useLocale } from "../../hooks/useLocale";
import { phraseHints, phraseRowCount } from "../../lib/commandPhrases";
import {
  GLOBAL_SEARCH_SUGGESTIONS,
  globalSearchGreeting,
} from "../../lib/globalSearchSuggestions";
import { GlobalSearchResults } from "./GlobalSearchResults";
import { GlobalSearchCommands } from "./GlobalSearchCommands";
import { GlobalSearchPhrase } from "./GlobalSearchPhrase";

/** 静息态建议行的图标按建议 id 固定：数据层（globalSearchSuggestions）不依赖图标库。 */
const SUGGEST_ICONS: Record<string, ReactNode> = {
  today: <CalendarCheck size={15} strokeWidth={2} aria-hidden="true" />,
  week: <CalendarRange size={15} strokeWidth={2} aria-hidden="true" />,
  overdue: <AlarmClock size={15} strokeWidth={2} aria-hidden="true" />,
  components: <Boxes size={15} strokeWidth={2} aria-hidden="true" />,
};

export interface GlobalSearchDialogProps {
  /**
   * 下拉形态的锚点（顶栏搜索字段）。提供时渲染为锚定弹层；
   * 缺省保持居中模态框，不改变主窗口既有快捷键入口。
   */
  anchorRef?: RefObject<HTMLElement | null>;
  /**
   * 下拉形态下承载输入行的容器（顶栏字段内部节点，portal 目标）：
   * 提供时输入就在字段本体里，面板不再重复一个输入框；
   * 缺省则输入行留在面板首行（模态形态没有外部字段可借）。
   */
  inputHost?: HTMLElement | null;
  /** 收起后焦点归还目标（缺省用锚点）。下拉形态传字段里的触发按钮：
   *  锚点容器本身不可聚焦。 */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function GlobalSearchDialog({
  anchorRef,
  inputHost,
  returnFocusRef,
}: GlobalSearchDialogProps = {}) {
  const dropdown = anchorRef !== undefined;
  // 输入行搬到顶栏字段的条件：下拉形态 + 字段已把宿主节点挂好。
  const portaledInput = dropdown && !!inputHost;
  const open = useGlobalSearchStore((s) => s.open);
  const query = useGlobalSearchStore((s) => s.query);
  const activeCategory = useGlobalSearchStore((s) => s.activeCategory);
  const scopeProjectId = useGlobalSearchStore((s) => s.scopeProjectId);
  const scopeProjectName = useGlobalSearchStore((s) => s.scopeProjectName);
  const scopeDefaultProjectId = useGlobalSearchStore((s) => s.scopeDefaultProjectId);
  const scopeDefaultProjectName = useGlobalSearchStore((s) => s.scopeDefaultProjectName);
  const results = useGlobalSearchStore((s) => s.results);
  const loading = useGlobalSearchStore((s) => s.loading);
  const error = useGlobalSearchStore((s) => s.error);
  const activeIndex = useGlobalSearchStore((s) => s.activeIndex);
  const recent = useGlobalSearchStore((s) => s.recent);
  const notice = useGlobalSearchStore((s) => s.notice);
  const commands = useGlobalSearchStore((s) => s.commands);
  const phrase = useGlobalSearchStore((s) => s.phrase);
  const phraseLoading = useGlobalSearchStore((s) => s.phraseLoading);
  const phraseArmed = useGlobalSearchStore((s) => s.phraseArmed);
  const phraseExecuting = useGlobalSearchStore((s) => s.phraseExecuting);

  const closeSearch = useGlobalSearchStore((s) => s.closeSearch);
  const setQuery = useGlobalSearchStore((s) => s.setQuery);
  const setActiveCategory = useGlobalSearchStore((s) => s.setActiveCategory);
  const suspendScope = useGlobalSearchStore((s) => s.suspendScope);
  const resumeScope = useGlobalSearchStore((s) => s.resumeScope);
  const retry = useGlobalSearchStore((s) => s.retry);
  const moveActive = useGlobalSearchStore((s) => s.moveActive);
  const setActiveIndex = useGlobalSearchStore((s) => s.setActiveIndex);
  const openResult = useGlobalSearchStore((s) => s.openResult);
  const executeCommand = useGlobalSearchStore((s) => s.executeCommand);
  const clearRecent = useGlobalSearchStore((s) => s.clearRecent);
  const setNotice = useGlobalSearchStore((s) => s.setNotice);
  const disarmPhrase = useGlobalSearchStore((s) => s.disarmPhrase);
  const activatePhraseRow = useGlobalSearchStore((s) => s.activatePhraseRow);

  // 应用内快捷键（Ctrl+Shift+F）：挂在常驻组件上，弹窗关闭时也可唤起。
  useGlobalSearchShortcut();

  const { t } = useLocale();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const ime = useImeComposition();
  // 模态：Escape 先取消二次确认（不关窗），没有再关弹窗：一次按键只做一件事。
  useOverlayLayer(
    "dialog",
    open && !dropdown,
    () => {
      if (!disarmPhrase()) closeSearch();
    },
    rootRef,
  );
  // 下拉形态的武装态同样「一次按键只做一件事」：底部写「Esc 取消确认」，就必须
  // 第一次只取消确认、保留面板与输入（重新打一遍整句才算真正的绕）。
  // 注册一层 menu，root 是面板本体——它比 Popover 外壳更内层，Escape 先命中它；
  // 弹层栈命中即出栈，第二次 Escape 自然落回外层把整层收起。
  useOverlayLayer(
    "menu",
    open && dropdown && phraseArmed !== null,
    () => {
      disarmPhrase();
    },
    rootRef,
  );
  // 下拉层不锁 Tab 焦点：它不是模态框，用户仍可直接操作页面其他控件。
  useFocusTrap(open && !dropdown, rootRef, { initial: inputRef });

  const flatItems = useMemo(
    () => results?.groups.flatMap((g) => g.items) ?? [],
    [results],
  );

  // flat 键盘序 = 句式区 → 最近搜索 → 命令组 → 数据结果（与 store.moveActive 同序）。
  // 命令组只在「全部」分类下展示（选择了数据分类 = 明确的数据检索意图）；
  // 最近搜索只在空查询时出现——它是「重新发起一次搜索」的入口，必须先能被
  // 键盘选中（否则键盘用户在这排历史前面只能靠鼠标，等于没有）。
  const phraseCount = phraseRowCount(phrase);
  // 静息态（对齐参考稿的「随时可以开始」）：无关键词、无句式、无错误时才出现
  // 问候 + 大搜索胶囊 + 建议行；一旦有关键词就让位给结果，不做第二次开屏。
  const heroOpen = !query.trim() && !phrase && !error;
  const greeting = globalSearchGreeting();
  const showRecent = !query.trim() && recent.length > 0;
  const recentRows = showRecent ? recent.length : 0;
  const showCommands = activeCategory === "all" && commands.length > 0;
  const recentOffset = phraseCount;
  const cmdOffset = phraseCount + recentRows;
  const resultOffset = phraseCount + recentRows + (showCommands ? commands.length : 0);

  // 帧表近似命中但未解析成功时的模板提示（例：少写空格/用词不在表内）。
  const hints = useMemo(
    () => (!phrase && !phraseLoading ? phraseHints(query) : []),
    [phrase, phraseLoading, query],
  );

  // 武装行与当前选中行一致时才是「再按 Enter 确认」；把鼠标移到别的候选
  // 后选中行已变化，此时 Enter 是重新预览该行，不应显示确认文案。
  const armedHere =
    phrase !== null &&
    phrase.kind !== "query" &&
    phraseArmed !== null &&
    phrase.candidates[activeIndex]?.id === phraseArmed;

  // 打开时聚焦输入框（焦点陷阱 initial 之外兜底）。
  // 关窗保留上一次的关键词，重开时把整段选中：直接打字就是重新搜索，
  // 不必先手动全选/删一遍（否则新输入会接在旧词尾巴上）。
  useEffect(() => {
    if (!open) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    if (el.value) el.select();
  }, [open]);

  // 最近搜索在键盘序里排在最前：选中项落在这一组时保持可见（面板可能已滚到别处）。
  // 悬停驱动选中项时不滚动，避免滚轮划过条目时列表与吸顶组头跳动。
  const recentActiveRef = useRef<HTMLButtonElement | null>(null);
  const recentHoverDrivenRef = useRef(false);
  useEffect(() => {
    if (recentHoverDrivenRef.current) {
      recentHoverDrivenRef.current = false;
      return;
    }
    if (recentRows > 0 && activeIndex < recentRows) {
      recentActiveRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, recentRows]);

  // 下拉层关闭后把焦点归还触发字段：否则焦点随着面板卸载掉到 body，
  // 键盘用户会丢失当前位置。仅当没有别的控件接走焦点时才抢，避免干扰
  // 「点导航/点结果」这类本来就该落在目标控件上的操作。
  const dropdownWasOpen = useRef(false);
  useEffect(() => {
    if (!dropdown) return;
    if (open) {
      dropdownWasOpen.current = true;
      return;
    }
    if (!dropdownWasOpen.current) return;
    dropdownWasOpen.current = false;
    if (document.activeElement === document.body) {
      (returnFocusRef ?? anchorRef)?.current?.focus();
    }
  }, [open, dropdown, anchorRef, returnFocusRef]);

  // 键盘：↑↓ 移动、Enter 打开/执行；输入法组合中把方向键留给候选列表。
  // 挂在这里而不是只挂面板：输入行可能被 portal 到顶栏字段（面板之外），
  // 需要由输入行自己接到同一个处理器。
  const onKeyDown = (e: React.KeyboardEvent) => {
    // 输入法组合中：方向键留给候选列表，Enter 只确认候选，不打开结果
    if (ime.isComposing(e)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveActive(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveActive(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activeIndex < phraseCount) {
        activatePhraseRow(activeIndex);
        return;
      }
      if (activeIndex < cmdOffset) {
        // 最近搜索：Enter 等于用这条历史重新发起搜索（输入框接住焦点继续编辑）。
        const keyword = recent[activeIndex - recentOffset];
        if (keyword) {
          setQuery(keyword);
          inputRef.current?.focus();
        }
        return;
      }
      if (showCommands && activeIndex < resultOffset) {
        const cmd = commands[activeIndex - cmdOffset];
        if (cmd) executeCommand(cmd);
        return;
      }
      const item = flatItems[activeIndex - resultOffset];
      if (item) openResult(item);
    }
    // Escape 由 overlayStack 捕获分发，这里不处理。
  };

  if (!open) return null;

  const showEmpty =
    !!query.trim() &&
    !loading &&
    !error &&
    flatItems.length === 0 &&
    !showCommands &&
    !phrase &&
    hints.length === 0;
  const scoped = scopeProjectId !== null;
  // 项目作用域下只展示有意义的分类：剪贴板/应用等没有项目关联，
  // 暴露按钮只会得到必然为空的列表。
  const categoryTabs: GlobalSearchCategoryFilter[] = scoped
    ? ["all", ...GLOBAL_SEARCH_SCOPE_CATEGORIES]
    : ["all", ...GLOBAL_SEARCH_CATEGORIES];

  // 输入行：模态留在面板首行；下拉形态下由顶栏字段把输入行 portal 进去，
  // 面板里不再出现第二个输入框。输入行在面板外时事件不会冒泡到弹层，
  // 因此这一份自己接 onKeyDown（否则 ↑↓/Enter 只有焦点在面板里才生效）。
  const inputRow = (
    <div className="gs-input-row" onKeyDown={portaledInput ? onKeyDown : undefined}>
      <Search size={15} strokeWidth={2} aria-hidden="true" className="gs-input-icon" />
      <input
        ref={inputRef}
        data-autofocus
        /* input-embedded：components 层的通用输入默认值（1px 边框 + 白底 +
           聚焦 3px 柔光环）按约定排除本输入——焦点视觉只由容器负责
           （顶栏字段外圈 / 弹层输入行下边线），否则出现「大圈套小圈」。 */
        className="gs-input input-embedded"
        type="text"
        value={query}
        placeholder={
          heroOpen
            ? scoped
              ? "在当前项目里搜索…"
              : "搜索任务、剪贴板、应用、网址与组件…"
            : scoped
              ? "搜索当前项目内的任务、文件、工作现场与规划…"
              : "搜索任务、剪贴板、收集箱、文件、应用、网址、Agent、现场与规划…"
        }
        aria-label="搜索关键词"
        maxLength={200}
        onChange={(e) => setQuery(e.target.value)}
        onCompositionStart={ime.onCompositionStart}
        onCompositionEnd={ime.onCompositionEnd}
      />
      {loading ? (
        <span className="gs-loading" role="status" aria-label="搜索中">
          <Spinner size={14} />
        </span>
      ) : null}
      {/* 输入框只保留右侧这一枚 X：有内容时出现，点击清空输入框（不做第二个关闭按钮；
          关闭走 Esc / 点击外部 / 模态遮罩）。 */}
      {query ? (
        <button
          type="button"
          className="gs-iconbtn"
          aria-label="清空搜索"
          data-tip="清空"
          onClick={() => {
            // 清空 = 回到默认浏览态：分类也回「全部」，否则停在某个数据分类时
            // 命令组与示例都不渲染，用户还得再点一次分类才知道下一步能做什么。
            setQuery("");
            setActiveCategory("all");
            inputRef.current?.focus();
          }}
        >
          <X size={15} strokeWidth={2} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );

  // 面板本体：分类 / 结果区 / 提示与键位说明（输入行在上方按承载形态放置）。
  // 两种承载形态共用同一份，差异只在「外面套遮罩模态还是锚定下拉」这一层。
  const panel = (
    <>
      {portaledInput ? null : inputRow}
      {/* 静息态问候：CSS 用 order:-1 把它排到输入行之上，DOM 仍保持「输入行是
          面板首个子节点」——焦点视觉只由首行承担（R13）与既有约定不冲突。 */}
      {heroOpen ? (
        <div className="gs-hero" data-testid="gs-hero">
          <div className="gs-hero-greet">{greeting}</div>
          <div className="gs-hero-sub">
            {scoped
              ? `在「${scopeProjectName ?? "当前项目"}」里找什么？`
              : "输入关键词，或直接说一句话"}
          </div>
        </div>
      ) : null}
      <div className="gs-cats" role="tablist" aria-label="搜索分类">
        {categoryTabs.map((c) => (
          <button
            key={c}
            type="button"
            role="tab"
            aria-selected={activeCategory === c}
            className={`gs-cat${activeCategory === c ? " active" : ""}`}
            onClick={() => setActiveCategory(c)}
          >
            {GLOBAL_SEARCH_CATEGORY_LABELS[c]}
          </button>
        ))}
      </div>

      {scoped ? (
        <div className="gs-scope" role="status">
          <FolderSearch size={13} strokeWidth={2} aria-hidden="true" className="gs-scope-icon" />
          <span className="gs-scope-label">
            当前项目内搜索：
            <span className="gs-scope-name">{scopeProjectName ?? "当前项目"}</span>
          </span>
          <button
            type="button"
            className="gs-scope-exit"
            onClick={() => suspendScope()}
          >
            搜索全部
          </button>
        </div>
      ) : scopeDefaultProjectId ? (
        // 「搜索全部」后仍可在本次会话内回到项目范围，不用先关窗再重开。
        <div className="gs-scope gs-scope-muted" role="status">
          <FolderSearch size={13} strokeWidth={2} aria-hidden="true" className="gs-scope-icon" />
          <span className="gs-scope-label">全局搜索</span>
          <button
            type="button"
            className="gs-scope-exit"
            onClick={() => resumeScope()}
          >
            仅当前项目 ·{" "}
            <span className="gs-scope-name">{scopeDefaultProjectName ?? ""}</span>
          </button>
        </div>
      ) : null}

      <div className="gs-body">
        {/* 静息态建议行：点一下就是一次真实搜索（三条交给帧表解析、一条组件库检索），
            替代原先只在空态出现的静态「句式示例」条——同样的可发现性，但可点。 */}
        {heroOpen ? (
          <div className="gs-suggest" role="group" aria-label="可以试试">
            {GLOBAL_SEARCH_SUGGESTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                className="gs-suggest-row"
                data-gs-suggest={s.id}
                onClick={() => {
                  setQuery(s.query);
                  inputRef.current?.focus();
                }}
              >
                <span className="gs-suggest-icon" aria-hidden="true">
                  {SUGGEST_ICONS[s.id]}
                </span>
                <span className="gs-suggest-label">
                  {s.labelKey ? t(s.labelKey) : s.labelText}
                </span>
                <span className="gs-suggest-kind">{s.kind === "phrase" ? "句式" : "搜索"}</span>
              </button>
            ))}
          </div>
        ) : null}
        {error ? (
          <div className="gs-state gs-error" role="alert">
            <span>搜索失败：{error}</span>
            <button type="button" className="gs-retry" aria-label="重试搜索" onClick={() => void retry()}>
              重试
            </button>
          </div>
        ) : (
          <>
            {/* 句式命令：帧表解析结果固定在最前；写意图两段式确认。 */}
            {phrase ? (
              <GlobalSearchPhrase
                phrase={phrase}
                activeIndex={activeIndex}
                armedId={phraseArmed}
                executing={phraseExecuting}
                onActivate={activatePhraseRow}
                onHoverIndex={setActiveIndex}
              />
            ) : null}
            {hints.length > 0 ? (
              <div className="gs-phrase-hints" role="status">
                <Wand2 size={12} strokeWidth={2} aria-hidden="true" />
                <span>{t("commandPhrases.hint.title")}</span>
                {hints.map((key) => (
                  <span key={key} className="gs-phrase-hint">
                    {t(key)}
                  </span>
                ))}
              </div>
            ) : null}
            {/* 空查询的可发现性已由静息态建议行承担（可点、带类型），不再另铺一条
                静态示例条：两处讲同一批句式只会让面板底部重复同样的话。 */}
            {/* 最近搜索：空查询时的「重新发起一次搜索」入口。放在命令组之上——
                默认命令有十余条，把历史压到列表末尾等于要用户先滚过一整组才看得到。 */}
            {showRecent ? (
              <div className="gs-recent">
                <header className="gs-recent-head">
                  <Clock size={13} strokeWidth={2} aria-hidden="true" />
                  <span>最近搜索</span>
                  <button
                    type="button"
                    className="gs-recent-clear"
                    aria-label="清除最近搜索"
                    onClick={clearRecent}
                  >
                    清除
                  </button>
                </header>
                <div className="gs-recent-list" role="listbox" aria-label="最近搜索">
                  {recent.map((r, i) => {
                    const active = i === activeIndex - recentOffset;
                    return (
                      <button
                        key={r}
                        type="button"
                        role="option"
                        aria-selected={active}
                        ref={active ? recentActiveRef : undefined}
                        className={`gs-recent-item${active ? " active" : ""}`}
                        onClick={() => {
                          setQuery(r);
                          inputRef.current?.focus();
                        }}
                        onMouseEnter={() => {
                          if (!active) recentHoverDrivenRef.current = true;
                          setActiveIndex(i + recentOffset);
                        }}
                      >
                        {r}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {/* 命令分组：独立于八类数据结果，紧接示例条（可辨识视觉见 CSS）。 */}
            {showCommands ? (
              <GlobalSearchCommands
                commands={commands}
                activeIndex={activeIndex - cmdOffset}
                onSelect={executeCommand}
                onHoverIndex={(i) => setActiveIndex(i + cmdOffset)}
              />
            ) : null}
            {/* 加载中： body 区给独立状态，避免请求在途时面板只剩输入框小转圈、出现空白面板。
                已有结果（旧结果保留）时不打断旧列表，转圈只保留在输入行。 */}
            {loading &&
            !showCommands &&
            !phrase &&
            flatItems.length === 0 &&
            !showRecent &&
            hints.length === 0 ? (
              <div className="gs-state" role="status" aria-label="搜索中">
                <span className="gs-loading">
                  <Spinner size={14} />
                </span>
                <span>搜索中…</span>
              </div>
            ) : null}
            {showEmpty ? (
              <div className="gs-state">
                {scoped
                  ? "当前项目内没有匹配的结果，可点「搜索全部」扩大范围"
                  : "没有匹配的结果"}
              </div>
            ) : null}
            {results && flatItems.length > 0 ? (
              <GlobalSearchResults
                groups={results.groups}
                keyword={query}
                activeIndex={activeIndex - resultOffset}
                onSelect={openResult}
                onHoverIndex={(i) => setActiveIndex(i + resultOffset)}
              />
            ) : null}
            {/* 空查询的「输入关键词开始搜索」空态已由静息态 hero 取代：
                问候 + 大搜索胶囊 + 可点建议行，比一句提示更能说明下一步。 */}
          </>
        )}
      </div>

      {notice ? (
        <div className="gs-notice" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="gs-iconbtn"
            aria-label="关闭提示"
            onClick={() => setNotice(null)}
          >
            <X size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <footer className="gs-foot" aria-hidden="true">
        {armedHere ? (
          <>
            <span>{t("commandPhrases.footer.arm")}</span>
            <span>{t("commandPhrases.footer.disarm")}</span>
          </>
        ) : phraseArmed !== null ? (
          // 武装在别的候选上（鼠标移开/改了选中）：Enter 是重新预览该行，
          // Esc 仍然取消那次确认——键位说明按真实行为写，不留「说一套做一套」。
          <>
            <span>{t("commandPhrases.footer.preview")}</span>
            <span>{t("commandPhrases.footer.disarm")}</span>
          </>
        ) : phrase && phrase.kind !== "query" ? (
          <>
            <span>{t("commandPhrases.footer.preview")}</span>
            <span>Esc 关闭</span>
          </>
        ) : (
          <>
            <span>↑↓ 选择</span>
            <span>
              Enter{" "}
              {phrase
                ? t("commandPhrases.footer.locate")
                : !query.trim() && recentRows > 0
                  ? "执行"
                  : "打开"}
            </span>
            <span>Esc 关闭</span>
          </>
        )}
        <span className="gs-foot-hint">仅本地搜索，不上传任何内容</span>
      </footer>
    </>
  );

  if (anchorRef) {
    return (
      <>
        {/* 输入行走顶栏字段本体（字段即搜索框），面板只保留分类/结果/键位说明。 */}
        {inputHost ? createPortal(inputRow, inputHost) : null}
        <Popover
          open={open}
          onOpenChange={(next) => {
            // 下拉层不是模态：外部点击 / Escape 都直接收起整层，
            // 不保留「只取消二次确认却不关层」的半截状态。
            if (!next) closeSearch();
          }}
          anchorRef={anchorRef}
          placement="bottom-start"
          offsetPx={6}
          // 面板与顶栏字段严格等宽（左右缘对齐搜索框）；maxWidth 只作
          // 可用宽兜底，正常情况下字段宽（≤392）远小于它。
          widthMode="exact-match"
          maxWidth={SEARCH_METRICS.panelMax}
          maxHeight={520}
          className="gs-popover"
          role="dialog"
          ariaLabel="全局搜索"
          layer="menu"
          onKeyDown={onKeyDown}
          // 焦点由本组件显式管理：打开时聚焦输入框。基元的自动归还在
          // StrictMode 首次挂载的 effect 重放里会把焦点抢回触发按钮，
          // 导致刚打开的输入框丢掉焦点、打字落到页面上。
          restoreFocus={false}
        >
          <div
            className={`gs-panel gs-dropdown-panel${heroOpen ? " is-hero" : ""}`}
            ref={rootRef}
          >
            {panel}
          </div>
        </Popover>
      </>
    );
  }

  return createPortal(
    <div
      className="ui-dialog-mask gs-mask"
      ref={rootRef}
      onKeyDown={onKeyDown}
      // 模态形态没有可见的关闭按钮：点遮罩空白处同样关闭（与 Esc 并存）。
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeSearch();
      }}
    >
      <div
        className={`ui-dialog gs-panel${heroOpen ? " is-hero" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索"
      >
        {panel}
      </div>
    </div>,
    document.body,
  );
}
