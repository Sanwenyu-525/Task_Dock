import { ChevronRight } from "lucide-react";
import type { RefObject } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { TERMINAL_SUGGESTIONS, type TerminalKind } from "../../../lib/filesWorkspace/addressInput";
import { ADDRESS_ERROR_KEYS, type AddressError } from "./paneTypes";

type Crumb = { path: string; name: string };
type Suggestion = (typeof TERMINAL_SUGGESTIONS)[number];

type PaneAddressBarProps = {
  paneId: string;
  dirPath: string;
  pathEdit: string | null;
  pathInputRef: RefObject<HTMLInputElement | null>;
  crumbsInnerRef: RefObject<HTMLDivElement | null>;
  addressError: AddressError | null;
  addressPending: boolean;
  addressSuggestions: Suggestion[];
  suggestIndex: number;
  crumbs: Crumb[];
  compact: boolean;
  compactTail: Crumb[];
  addressDropActive: boolean;
  onEdit: (value: string) => void;
  onSuggestIndex: (index: number) => void;
  onDismissSuggest: () => void;
  onSubmitInput: () => void;
  onRunTerminal: (terminal: TerminalKind) => void;
  onCloseEdit: () => void;
  onInvalidateEdit: () => void;
  onBeginEdit: (path: string) => void;
  onOpenCrumb: (path: string) => void;
};

/**
 * 面包屑 / 路径编辑地址栏：整条路径提示走全局提示条，段按钮各自带本段 `data-tip`。
 * 编辑态下 Enter 执行高亮建议或按输入意图分流，Escape 先收建议再退出编辑。
 */
export default function PaneAddressBar({
  paneId,
  dirPath,
  pathEdit,
  pathInputRef,
  crumbsInnerRef,
  addressError,
  addressPending,
  addressSuggestions,
  suggestIndex,
  crumbs,
  compact,
  compactTail,
  addressDropActive,
  onEdit,
  onSuggestIndex,
  onDismissSuggest,
  onSubmitInput,
  onRunTerminal,
  onCloseEdit,
  onInvalidateEdit,
  onBeginEdit,
  onOpenCrumb,
}: PaneAddressBarProps) {
  const { t } = useLocale();

  return (
    <div
      className="fw-crumbs"
      data-fw-address-drop=""
      data-drop-active={addressDropActive ? "true" : undefined}
      role="navigation"
      aria-label={t("fw.pane.crumbsAria")}
    >
      {pathEdit !== null ? (
        <>
          <input
            ref={pathInputRef}
            className="fw-path-input"
            value={pathEdit}
            autoFocus
            aria-label={t("fw.pane.pathAria")}
            aria-invalid={addressError !== null}
            role="combobox"
            aria-expanded={addressSuggestions.length > 0}
            aria-controls={addressSuggestions.length > 0 ? `${paneId}-path-suggest` : undefined}
            aria-activedescendant={
              addressSuggestions.length > 0
                ? `${paneId}-path-suggest-${addressSuggestions[suggestIndex]?.terminal ?? "none"}`
                : undefined
            }
            onChange={(e) => onEdit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const picked = addressSuggestions[suggestIndex];
                // 建议层可见时 Enter 执行高亮项（02 §2.3），否则按输入意图分流。
                if (picked) onRunTerminal(picked.terminal);
                else onSubmitInput();
                return;
              }
              if (e.key === "Escape") {
                // 第一次 Escape 只收起建议层，再次才取消编辑（02 §2.3）。
                if (addressSuggestions.length > 0) {
                  onDismissSuggest();
                  return;
                }
                onCloseEdit();
                return;
              }
              if (e.key === "ArrowDown" && addressSuggestions.length > 0) {
                e.preventDefault();
                onSuggestIndex((suggestIndex + 1) % addressSuggestions.length);
                return;
              }
              if (e.key === "ArrowUp" && addressSuggestions.length > 0) {
                e.preventDefault();
                onSuggestIndex((suggestIndex - 1 + addressSuggestions.length) % addressSuggestions.length);
              }
            }}
            onBlur={(e) => {
              // Switching to Explorer to start a drag must not discard the visible destination.
              // Invalidate pending keyboard navigation without clearing the cross-window draft.
              if (!e.relatedTarget && !document.hasFocus()) onInvalidateEdit();
              else onCloseEdit();
            }}
          />
          {(addressError || addressPending || addressSuggestions.length > 0) && (
            <div
              className={`fw-path-pop${addressError ? " is-error" : ""}${
                addressPending && !addressError ? " is-pending" : ""
              }`}
              id={`${paneId}-path-suggest`}
              role={addressError ? "alert" : addressPending ? "status" : "listbox"}
              aria-busy={addressPending || undefined}
              aria-label={t("fw.address.suggestionsAria")}
              data-testid="fw-path-pop"
            >
              {addressError ? (
                <div className="fw-path-pop-error">{t(ADDRESS_ERROR_KEYS[addressError])}</div>
              ) : addressPending ? (
                <div className="fw-path-pop-pending">{t("fw.address.checking")}</div>
              ) : (
                addressSuggestions.map((item, index) => (
                  <button
                    key={item.terminal}
                    id={`${paneId}-path-suggest-${item.terminal}`}
                    type="button"
                    role="option"
                    aria-selected={index === suggestIndex}
                    className={`fw-path-pop-item${index === suggestIndex ? " is-active" : ""}`}
                    // 按下时阻止默认行为：输入框不失焦，建议层不会在 click 前被卸载。
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => onSuggestIndex(index)}
                    onClick={() => onRunTerminal(item.terminal)}
                  >
                    <span className="fw-path-pop-name">{t(item.labelKey)}</span>
                    <span className="fw-path-pop-hint">{t("fw.address.terminalHint", { dir: dirPath })}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </>
      ) : (
        <div
          ref={crumbsInnerRef}
          className="fw-crumbs-inner"
          role="presentation"
          onClick={() => onBeginEdit(dirPath)}
          // 整条地址栏的完整路径提示走全局提示条：段按钮各自带本段 `data-tip`，
          // 空白处（含折叠的 `…`）落到这里。原生 `title` 会再叠一条系统气泡。
          data-tip={dirPath}
        >
          {!compact ? (
            crumbs.map((seg, i) => (
              <span key={seg.path} className="fw-crumb-wrap">
                {i > 0 && <ChevronRight size={11} aria-hidden="true" className="fw-crumb-sep" />}
                <button
                  type="button"
                  className="fw-crumb"
                  data-tip={seg.path}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenCrumb(seg.path);
                  }}
                >
                  {seg.name}
                </button>
              </span>
            ))
          ) : (
            <>
              <button
                type="button"
                className="fw-crumb"
                data-tip={crumbs[0].path}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenCrumb(crumbs[0].path);
                }}
              >
                {crumbs[0].name}
              </button>
              <ChevronRight size={11} aria-hidden="true" className="fw-crumb-sep" />
              <span className="fw-crumb-ellipsis">…</span>
              {compactTail.map((seg: Crumb) => (
                <span key={seg.path} className="fw-crumb-wrap">
                  <ChevronRight size={11} aria-hidden="true" className="fw-crumb-sep" />
                  <button
                    type="button"
                    className="fw-crumb"
                    data-tip={seg.path}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenCrumb(seg.path);
                    }}
                  >
                    {seg.name}
                  </button>
                </span>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
