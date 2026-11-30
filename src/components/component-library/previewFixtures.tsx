//! 旧版单一夹具表（兼容出口）。
//!
//! 旧的 `PREVIEW_FIXTURES` 只有一组 props + 一个 Adapter，无法表达多场景。
//! 现在由 `preview/scenarios/*` 提供完整场景，本文件仅把每个组件的默认场景
//! 投影成旧结构，供历史引用过渡；新代码请使用 `preview/registry`。
//!
//! Popover 的 ref 绑定修复位于 `preview/scenarios/overlayDialog.tsx` 的
//! `PopoverAdapter`，并从本文件继续导出，避免旧测试引用断裂。

import type { ComponentType } from "react";

import { PREVIEW_REGISTRY } from "./preview/registry";
import type { PreviewAdapterProps } from "./preview/types";

export { PopoverAdapter } from "./preview/scenarios/overlayDialog";

export interface PreviewFixture {
  props: Record<string, unknown>;
  Adapter?: ComponentType<PreviewAdapterProps>;
}

export const PREVIEW_FIXTURES: Record<string, PreviewFixture> = Object.fromEntries(
  Object.entries(PREVIEW_REGISTRY).map(([name, entry]) => {
    const scenario = entry.scenarios[0];
    return [name, { props: scenario?.initialProps ?? {}, Adapter: scenario?.Adapter }];
  }),
);
