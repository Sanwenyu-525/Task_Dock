import type { ReactNode } from "react";

/**
 * 开发工作空间模块抬头：对应原型 `.mod-head`（标题 + 右侧操作）。
 * 每个模块页首统一使用，操作按钮由调用方按真实能力传入。
 */
export interface DevModuleHeadProps {
  title: string;
  actions?: ReactNode;
}

export function DevModuleHead({ title, actions }: DevModuleHeadProps) {
  return (
    <header className="d1-modhead">
      <div className="d1-modhead-main">
        <div className="d1-modhead-heading">
          <h2 className="d1-modhead-title">{title}</h2>
        </div>
      </div>
      {actions ? <div className="d1-modhead-actions">{actions}</div> : null}
    </header>
  );
}