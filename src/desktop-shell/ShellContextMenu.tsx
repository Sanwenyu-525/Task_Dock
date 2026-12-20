//! 任务栏 / 托盘通用右键菜单（原型 v7）：玻璃菜单按区域标题展示，点击项执行对应真实动作。

import { forwardRef, useEffect, useRef, type CSSProperties } from "react";
import type { ShellContextItem, ShellContextSpec } from "./shellContextModel";

interface ShellContextMenuProps {
  spec: ShellContextSpec;
  onSelect: (item: ShellContextItem) => void;
  style?: CSSProperties;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}

const ShellContextMenu = forwardRef<HTMLDivElement, ShellContextMenuProps>(function ShellContextMenu(
  { spec, onSelect, style, onPointerEnter, onPointerLeave },
  ref,
) {
  const localRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    localRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.focus();
  }, [spec.zone, spec.items.length]);

  const setRefs = (node: HTMLDivElement | null) => {
    localRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };

  return (
    <div
      ref={setRefs}
      className="ds-shell-ctx"
      role="menu"
      aria-label={`${spec.title} 右键菜单`}
      style={style}
      onContextMenu={(event) => event.preventDefault()}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="ds-shell-ctx-title">{spec.title}</div>
      {spec.items.map((item) =>
        item.divider ? (
          <div key={item.id} className="ds-shell-ctx-sep" role="separator" />
        ) : (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            className="ds-shell-ctx-item"
            onClick={() => onSelect(item)}
          >
            <span>{item.label}</span>
            {item.hint ? <span className="ds-shell-ctx-hint">{item.hint}</span> : null}
          </button>
        ),
      )}
    </div>
  );
});

export default ShellContextMenu;