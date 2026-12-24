//! 中栏底部操作条：保存状态圆点 + 主操作 / 次操作。
//!
//! 主操作靠左、次操作在右（原型 `.sc-main-foot`）；按钮文案、disabled 条件、
//! onClick 全部由调用方按既有行为传入，本组件只负责状态派生与外观。

interface SceneMainFootProps {
  saving: boolean;
  dirty: boolean;
  primaryLabel: string;
  primaryDisabled: boolean;
  onPrimary: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

type SaveState = "saved" | "dirty" | "saving";

function saveState(saving: boolean, dirty: boolean): SaveState {
  if (saving) return "saving";
  if (dirty) return "dirty";
  return "saved";
}

const STATE_TEXT: Record<SaveState, string> = {
  saved: "已保存",
  dirty: "有未保存的修改",
  saving: "保存中…",
};

export function SceneMainFoot({
  saving,
  dirty,
  primaryLabel,
  primaryDisabled,
  onPrimary,
  secondaryLabel,
  onSecondary,
}: SceneMainFootProps) {
  const state = saveState(saving, dirty);
  return (
    <div className="novel-scb-foot">
      <div className={`novel-scb-save-state is-${state}`} role="status">
        <span className="novel-scb-save-dot" aria-hidden="true" />
        <span>{STATE_TEXT[state]}</span>
      </div>
      <div className="novel-scb-foot-acts">
        <button
          type="button"
          className="novel-btn"
          disabled={primaryDisabled}
          onClick={onPrimary}
        >
          {primaryLabel}
        </button>
        {secondaryLabel && onSecondary && (
          <button type="button" className="novel-btn novel-btn-ghost" onClick={onSecondary}>
            {secondaryLabel}
          </button>
        )}
      </div>
    </div>
  );
}
