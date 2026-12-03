//! WorkbenchThemeMenu 受控预览：真实下拉菜单与真实工作台按钮样式；
//! 菜单项只修改本地演示主题，不写 settings/IPC。

import { Monitor, Moon, Sun } from "lucide-react";
import { useState } from "react";

import WorkbenchThemeMenu from "../../../../workbench/WorkbenchThemeMenu";
import type { DropdownMenuItem } from "../../../ui";
import type { PreviewAdapterProps } from "../types";
import "../../../../workbench/workbench.css";

const OPTIONS = [
  { id: "light", label: "浅色", Icon: Sun },
  { id: "dark", label: "深色", Icon: Moon },
  { id: "system", label: "跟随系统", Icon: Monitor },
] as const;

export default function WorkbenchThemeMenuAdapter({ props, log }: PreviewAdapterProps) {
  const [current, setCurrent] = useState(String(props.current ?? "system"));
  const option = OPTIONS.find((item) => item.id === current) ?? OPTIONS[2];
  const items: DropdownMenuItem[] = OPTIONS.map((item) => ({
    key: item.id,
    label: item.label,
    icon: <item.Icon size={14} aria-hidden="true" />,
    radio: true,
    checked: item.id === current,
    onSelect: () => {
      setCurrent(item.id);
      log(`演示操作：选择主题「${item.label}」（未写入设置）`);
    },
  }));

  return (
    <div className="cl-theme-menu-preview-host">
      <WorkbenchThemeMenu
        preview={{
          items,
          currentLabel: option.label,
          CurrentIcon: option.Icon,
          label: `主题：${option.label}（演示）`,
        }}
      />
      <p className="cl-muted">当前演示主题：{option.label}。真实生产组件读取现有设置；预览不写库。</p>
    </div>
  );
}
