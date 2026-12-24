//! 单选实体选择器（POV 人物 / 场景地点）：触发钮 + 弹层搜索 + 列表单选。
//!
//! 触发钮外观与输入框一致：未选显示 placeholder，已选回显名称（解析不到时
//! 「已选对象」），右侧清除按钮置 null。弹层沿用 `useCandidateSearch` 的服务端
//! 搜索、加载更多与截断口径；键盘 ↑/↓ 移动、Enter 选中、Esc 关闭并把焦点还给
//! 触发钮；外部 pointerdown 关闭。不可用态由调用方用 WorkspaceState 承接。

import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import type { WorldviewKind } from "./types";
import { candidateCountHint, useCandidateSearch, type CandidateRow, type CandidateSource } from "./useTimelineCandidates";
import { candidateRowLabel } from "./panelCandidateLabel";
import { LoadError } from "./shared";

interface SceneEntityPickerProps {
  projectId: string;
  source: CandidateSource;
  kind: WorldviewKind | null;
  disabled: boolean;
  selectedId: string | null;
  selectedName: string | null;
  onPick: (row: CandidateRow) => void;
  onClear: () => void;
  placeholder: string;
  triggerAriaLabel: string;
  searchAriaLabel: string;
  clearLabel: string;
}

export function SceneEntityPicker({
  projectId,
  source,
  kind,
  disabled,
  selectedId,
  selectedName,
  onPick,
  onClear,
  placeholder,
  triggerAriaLabel,
  searchAriaLabel,
  clearLabel,
}: SceneEntityPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [retryToken, setRetryToken] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [pickedName, setPickedName] = useState<string | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const state = useCandidateSearch(projectId, source, kind, query, open && !disabled, retryToken);
  const selectedLabel = selectedId ? (selectedName ?? pickedName ?? "已选对象") : null;

  const optionId = (row: CandidateRow) => `${source}-${kind ?? "all"}-${row.id}`;
  const listboxId = `${triggerAriaLabel}-listbox`;

  useEffect(() => {
    setActiveIndex(0);
  }, [state.rows, query]);

  function close(focusTrigger: boolean) {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  }

  function openPopover() {
    if (disabled) return;
    setOpen(true);
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }

  // 外部 pointerdown 关闭；弹层与触发钮自身不触发。
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function pick(row: CandidateRow) {
    setPickedName(candidateRowLabel(row));
    onPick(row);
    close(true);
  }

  function clear() {
    setPickedName(null);
    onClear();
    close(true);
  }

  function onListKeyDown(event: React.KeyboardEvent) {
    const rows = state.rows;
    if (rows.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % rows.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + rows.length) % rows.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[activeIndex];
      if (row) pick(row);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  }

  const hint = useMemo(() => candidateCountHint(state), [state]);

  return (
    <div className="novel-entity-picker">
      <div className="novel-entity-trigger">
        <button
          ref={triggerRef}
          type="button"
          className="novel-entity-trigger-btn"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-label={triggerAriaLabel}
          disabled={disabled}
          onClick={openPopover}
        >
          <Search size={13} aria-hidden="true" className="novel-entity-trigger-icon" />
          <span className={selectedLabel ? "novel-entity-trigger-value" : "novel-entity-trigger-placeholder"}>
            {selectedLabel ?? placeholder}
          </span>
        </button>
        {selectedLabel && (
          <button
            type="button"
            className="novel-icon-btn novel-entity-clear"
            aria-label={clearLabel}
            disabled={disabled}
            onClick={clear}
          >
            <X size={12} aria-hidden="true" />
          </button>
        )}
      </div>

      {open && (
        <div ref={popoverRef} className="novel-entity-popover" role="dialog" aria-label={triggerAriaLabel}>
          <div className="novel-entity-search">
            <input
              ref={searchRef}
              type="text"
              className="novel-input novel-entity-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={placeholder}
              aria-label={searchAriaLabel}
              role="combobox"
              aria-expanded="true"
              aria-controls={listboxId}
              aria-autocomplete="list"
              onKeyDown={onListKeyDown}
            />
          </div>

          {state.status === "loading" && <p className="novel-muted novel-entity-status">正在搜索…</p>}
          {state.status === "error" && (
            <LoadError
              message={`搜索失败：${state.error ?? "未知错误"}`}
              onRetry={() => setRetryToken((token) => token + 1)}
            />
          )}
          {state.status === "ready" && state.rows.length === 0 && (
            <p className="novel-muted novel-entity-status">没有匹配条目；可继续输入关键词。</p>
          )}
          {state.status === "idle" && (
            <p className="novel-muted novel-entity-status">输入关键词搜索…</p>
          )}

          {state.rows.length > 0 && (
            <ul id={listboxId} role="listbox" className="novel-entity-list">
              {state.rows.map((row, index) => (
                <li key={row.id}>
                  <button
                    type="button"
                    id={optionId(row)}
                    role="option"
                    aria-selected={row.id === selectedId}
                    aria-label={candidateRowLabel(row)}
                    className={`novel-entity-option${index === activeIndex ? " is-active" : ""}`}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => pick(row)}
                  >
                    <span className="novel-entity-option-name">{candidateRowLabel(row)}</span>
                    {row.hint && <span className="novel-entity-option-hint">{row.hint}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {hint && <p className="novel-scb-field-hint novel-entity-status">{hint}</p>}
          {state.status === "ready" && state.truncated && (
            <button
              type="button"
              className="novel-btn-ghost novel-entity-more"
              disabled={disabled || state.loadingMore}
              onClick={state.loadMore}
            >
              {state.loadingMore ? "正在加载…" : state.error ? "重试加载候选" : "加载更多候选"}
            </button>
          )}
          {state.status === "ready" && state.error && <p role="alert">加载后续候选失败：{state.error}</p>}
        </div>
      )}
    </div>
  );
}
