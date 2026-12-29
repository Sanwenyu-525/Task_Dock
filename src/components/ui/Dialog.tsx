//! 模态对话框与确认框。
//!
//! 两套主题共用同一结构：遮罩 + 面板 + 头/体/脚。Escape 由全局弹层栈处理，
//! 因此确认框永远优先于下层抽屉/菜单被关闭；关闭后焦点回到打开它的控件。

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowLeft, Pencil, X } from "lucide-react";
import Spinner from "./Spinner";
import { useFocusTrap, useOverlayLayer, useOverlayPortalTarget } from "./overlay";
import { t as i18n } from "../../i18n";

export interface DialogProps {
  /** 仅在明确启用的详情内，将后续 Dialog 显示为同一面板中的页面。 */
  pageNavigation?: boolean;
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  /** 按 DOM 顺序渲染；操作组的主操作在前，取消在组末，保持视觉与 Tab 顺序一致。 */
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  className?: string;
  /** 面板的无障碍名称（不给则用标题文本兜底） */
  ariaLabel?: string;
  /** 点击遮罩关闭（危险确认框应关掉它） */
  dismissOnScrim?: boolean;
  /** 面板上额外的 class（如任务编辑器的 modal） */
  panelClassName?: string;
  /**
   * 自定义头部内容：替换默认的标题文本，用于「身份 + 元数据」这类内容型弹窗。
   * 关闭按钮、焦点陷阱、Escape 与 aria-label 仍由 Dialog 统一负责；
   * 未传时行为与旧版完全一致。
   */
  header?: ReactNode;
  /** 头部右侧附加信息（排在关闭按钮之前），例如文件序号。 */
  headerAside?: ReactNode;
}

type Page = {
  id: string;
  dismissOnScrim?: boolean;
  label?: string;
  panelClassName?: string;
  className?: string;
  back: () => void;
};
interface Navigation {
  panel: HTMLDivElement;
  active?: Page;
  setPages: React.Dispatch<React.SetStateAction<Page[]>>;
}
const PageContext = createContext<Navigation | null>(null);

export function Dialog(props: DialogProps) {
  const navigation = useContext(PageContext);
  if (navigation) return props.open ? <DialogPage {...props} navigation={navigation} /> : null;
  return <DialogShell {...props} />;
}

// 子页挂在同一面板下，与上页平级。隐藏上页但保留 DOM，返回时可恢复输入、滚动和焦点。
function DialogPage({ navigation, ...props }: DialogProps & { navigation: Navigation }) {
  const { panel, setPages, active } = navigation;
  const id = useId();
  const close = useRef(props.onClose);
  close.current = props.onClose;
  const label = props.ariaLabel ?? (typeof props.title === "string" ? props.title : undefined);
  const { panelClassName, className, dismissOnScrim = true } = props;
  const [backLabel] = useState(() => active ? "返回上一步" : "返回详情");
  useLayoutEffect(() => {
    const origin = document.activeElement;
    setPages(stack => [...stack, { id, back: () => close.current() }]);
    return () => {
      setPages(stack => stack.filter(page => page.id !== id));
      queueMicrotask(() => {
        if (!panel.isConnected) return;
        if (origin instanceof HTMLElement && panel.contains(origin) && !origin.closest("[hidden]")) {
          origin.focus({ preventScroll: true });
        }
        if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
      });
    };
  }, [id, panel, setPages]);
  useLayoutEffect(() => {
    setPages(stack => stack.map(page => page.id === id ? { ...page, label, panelClassName, className, dismissOnScrim } : page));
  }, [id, label, panelClassName, className, dismissOnScrim, setPages]);
  const visible = active?.id === id;
  useLayoutEffect(() => {
    if (!visible) return;
    const target = panel.querySelector<HTMLElement>("[data-autofocus]:not([hidden] *):not(:disabled)");
    (target ?? panel).focus({ preventScroll: true });
  }, [visible, panel]);
  return createPortal(<DialogContent {...props} hidden={!visible} backLabel={backLabel} />, panel);
}

function DialogShell({
  open,
  onClose,
  title,
  children,
  footer,
  size = "md",
  className,
  ariaLabel,
  dismissOnScrim = true,
  panelClassName,
  header,
  headerAside,
  pageNavigation = false,
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [pages, setPages] = useState<Page[]>([]);
  const active = pages.at(-1);
  useLayoutEffect(() => {
    if (pageNavigation) setPanel(open ? panelRef.current : null);
  }, [open, pageNavigation]);
  // 遮罩同时是对话框内弹层（Select/Combobox/DateTimePicker）的 Portal 宿主，
  // 注册为弹层栈根节点后，栈可据 DOM 包含关系判定「菜单在对话框内部」。
  const maskRef = useRef<HTMLDivElement>(null);
  const portalTarget = useOverlayPortalTarget();

  useFocusTrap(open, panelRef);
  useOverlayLayer("dialog", open, active?.back ?? onClose, maskRef);

  if (!open) return null;

  return createPortal(
    <div
      ref={maskRef}
      className={`ui-dialog-mask ${(active ? active.className : className) ?? ""}`}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // 遮罩按下时阻止浏览器把焦点移到 body，避免盖掉关闭后的焦点恢复。
        e.preventDefault();
        if (active ? active.dismissOnScrim : dismissOnScrim) (active?.back ?? onClose)();
      }}
    >
      <div
        ref={panelRef}
        className={`ui-dialog size-${size} ${(active ? active.panelClassName : panelClassName) ?? ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={active ? active.label : ariaLabel ?? (typeof title === "string" ? title : undefined)}
        tabIndex={-1}
      >
        {(!pageNavigation || panel) && <PageContext.Provider value={pageNavigation && panel ? { panel, setPages, active } : null}>
          <DialogContent open onClose={onClose} title={title} header={header} headerAside={headerAside}
            footer={footer} hidden={!!active}>{children}</DialogContent>
        </PageContext.Provider>}
      </div>
    </div>,
    portalTarget ?? document.body,
  );
}

function DialogContent({ header, title, headerAside, onClose, children, footer, hidden, backLabel }:
  DialogProps & { hidden: boolean; backLabel?: string }) {
  const inactive = hidden ? { hidden: true, style: { display: "none" } } : {};
  return <>
        <header {...inactive} className={`ui-dialog-head${header ? " is-custom" : ""}`}>
          {backLabel && <button type="button" className="btn ghost small" onClick={onClose}>
            <ArrowLeft size={14} aria-hidden="true" />{backLabel}</button>}
          {header ? (
            <div className="ui-dialog-head-slot">{header}</div>
          ) : (
            <span className="ui-dialog-title">{title}</span>
          )}
          {headerAside ? <div className="ui-dialog-head-aside">{headerAside}</div> : null}
          <button
            type="button"
            className="icon-btn sm"
            aria-label={i18n("dialog.close")}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </header>
        <div {...inactive} className="ui-dialog-body">{children}</div>
        {footer ? <footer {...inactive} className="ui-dialog-foot">{footer}</footer> : null}
  </>;
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  detail?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** @deprecated 仅兼容旧调用。确认始终在前、取消始终在后，此参数不再改变顺序。 */
  confirmFirst?: boolean;
  danger?: boolean;
  busy?: boolean;
  /** 禁止确认但保留取消操作（例如影响预览尚未就绪）。 */
  confirmDisabled?: boolean;
  /**
   * 外观变体：
   * - `default`：共享确认框外观（危险标题带三角图标、实心危险按钮）。
   * - `novel`：小说工作空间「推进」组两页（写作事项 / 任务关联）像素对齐统一原型的
   *   独立确认弹窗外观（无警告三角、480 宽、描边危险按钮 + hover 实心红、28px 小按钮）。
   *   样式全部挂在 `.ui-confirm-novel` 下，不影响共享 Dialog 默认外观。
   */
  variant?: "default" | "novel";
  onConfirm: () => void;
  onCancel: () => void;
}

/** 危险操作确认框：主按钮用 danger 样式，默认聚焦在「取消」上。 */
export function ConfirmDialog({
  open,
  title,
  detail,
  confirmLabel = i18n("dialog.confirm"),
  cancelLabel = i18n("dialog.cancel"),
  danger = false,
  busy = false,
  confirmDisabled = false,
  variant = "default",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const novelVariant = variant === "novel";
  const cancelButton = (
    <button
      key="cancel"
      type="button"
      className="btn"
      onClick={onCancel}
      disabled={busy}
      data-autofocus={danger ? true : undefined}
    >
      {cancelLabel}
    </button>
  );
  const confirmButton = (
    <button
      key="confirm"
      type="button"
      className={`btn ${danger ? "danger" : "primary"}`}
      onClick={onConfirm}
      disabled={busy || confirmDisabled}
      data-autofocus={danger ? undefined : true}
    >
      {busy ? <Spinner size={13} aria-hidden="true" /> : null}
      {confirmLabel}
    </button>
  );
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      size="sm"
      dismissOnScrim={false}
      ariaLabel={title}
      className={`ui-confirm-mask${novelVariant ? " ui-confirm-novel" : ""}`}
      panelClassName={novelVariant ? "ui-confirm-novel" : undefined}
      title={
        novelVariant ? (
          title
        ) : (
          <span className={`ui-confirm-title ${danger ? "is-danger" : ""}`}>
            {danger ? <AlertTriangle size={14} aria-hidden="true" /> : null}
            {title}
          </span>
        )
      }
      footer={[confirmButton, cancelButton]}
    >
      {detail ? <div className="ui-confirm-detail">{detail}</div> : null}
    </Dialog>
  );
}

export interface PromptDialogProps {
  open: boolean;
  title: string;
  description?: string;
  icon?: ReactNode;
  defaultValue?: string;
  placeholder?: string;
  maxLength?: number;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 输入框的无障碍名称；不给时沿用 title */
  inputLabel?: string;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

/** 命令输入对话框（2026-12-18 视觉选型 D）：图标磁贴 + 标题 + 说明 + 外层聚焦环输入框；
 *  支持 Enter 提交、Esc 取消。打开即全选默认值，直接输入即可替换。 */
export function PromptDialog({
  open,
  title,
  description,
  icon,
  defaultValue = "",
  placeholder,
  maxLength,
  confirmLabel = i18n("dialog.confirm"),
  cancelLabel = i18n("dialog.cancel"),
  inputLabel,
  onConfirm,
  onCancel,
}: PromptDialogProps) {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(defaultValue);
    // 等 Dialog 的焦点陷阱完成首轮聚焦后再接管：聚焦输入框并全选默认值。
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, defaultValue]);

  function submit() {
    const next = value.trim();
    if (!next) {
      inputRef.current?.focus();
      return;
    }
    onConfirm(next);
  }

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      size="sm"
      dismissOnScrim={false}
      ariaLabel={title}
      panelClassName="ui-prompt-dialog"
      title={title}
      header={
        <div className="ui-prompt-head">
          <span className="ui-prompt-icon" aria-hidden="true">
            {icon ?? <Pencil size={16} />}
          </span>
          <span className="ui-prompt-head-text">
            <span className="ui-prompt-title">{title}</span>
            {description ? <span className="ui-prompt-desc">{description}</span> : null}
          </span>
        </div>
      }
      footer={
        <div className="ui-prompt-foot">
          <button type="button" className="btn primary" onClick={submit}>
            {confirmLabel}
          </button>
          <button type="button" className="btn" onClick={onCancel}>
            {cancelLabel}
          </button>
        </div>
      }
    >
      <div className="ui-prompt-field">
        <input
          ref={inputRef}
          // 外层 .ui-prompt-field 负责表面与聚焦环；必须挂 .input-embedded，
          // 否则 components 层的全局 input 规则会再画一层边框/白底（套框）。
          className="ui-prompt-input input-embedded"
          type="text"
          value={value}
          placeholder={placeholder}
          maxLength={maxLength}
          aria-label={inputLabel ?? title}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // 输入法组合中的 Enter 只确认候选词，不提交对话框（与弹层栈 Escape 守卫一致）。
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            submit();
          }}
        />
        {maxLength ? (
          <span className="ui-prompt-count">
            {value.length} / {maxLength}
          </span>
        ) : null}
      </div>
    </Dialog>
  );
}
