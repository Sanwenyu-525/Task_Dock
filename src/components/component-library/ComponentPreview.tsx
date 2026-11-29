//! 组件真实预览：白名单加载 + 错误边界 + Playground 受控绑定。

import { Component, Suspense, useState, type ErrorInfo, type ReactNode } from "react";

import type { BuiltinComponentMeta } from "../../lib/componentLibrary/manifestTypes";
import { buildPreviewHandlers, initialEditableValues } from "../../lib/componentLibrary/previewState";
import { previewEntryFor } from "./previewRegistry";

class PreviewBoundary extends Component<
  { children: ReactNode; title: string },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 只记录组件名与错误消息，不把组件树写进日志。
    console.warn(`[component-library] 预览渲染失败：${this.props.title}`, error.message, info.componentStack?.split("\n")[1] ?? "");
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="cl-preview-error" role="alert">
          <strong>预览渲染失败</strong>
          <span>该组件依赖特定上下文或触发了运行时错误，已隔离，不影响页面其它区域。</span>
          <button type="button" className="btn btn-ghost" onClick={() => this.setState({ failed: false })}>
            重试
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface ComponentPreviewProps {
  component: BuiltinComponentMeta;
  /** 受控值（详情页 Playground）；不传时组件内部自管。 */
  values?: Record<string, unknown>;
  onPropChange?: (name: string, value: unknown) => void;
  variant?: "card" | "detail";
}

export default function ComponentPreview({
  component,
  values,
  onPropChange,
  variant = "card",
}: ComponentPreviewProps) {
  const registryEntry = previewEntryFor(component.name);
  const [localValues, setLocalValues] = useState<Record<string, unknown>>(() =>
    initialEditableValues(component, registryEntry?.fixture.props ?? {}),
  );

  if (!registryEntry) {
    return (
      <div className={`cl-preview cl-preview--${variant} cl-preview--empty`} data-testid="cl-preview-metadata">
        <span className="cl-preview-note">仅元数据</span>
        <p>该组件需要特定宿主或全局状态，暂不提供内联预览；Props 与源码位置仍可查看。</p>
      </div>
    );
  }

  const active = values ?? localValues;
  const setValue = onPropChange ?? ((name: string, next: unknown) => {
    setLocalValues((previous) => ({ ...previous, [name]: next }));
  });
  const handlers = buildPreviewHandlers({ component, values: active, setValue });
  const Adapter = registryEntry.fixture.Adapter;
  const Component = registryEntry.Component;

  return (
    <div className={`cl-preview cl-preview--${variant}`} data-testid="cl-preview">
      <PreviewBoundary title={component.name} key={component.name}>
        <Suspense fallback={<span className="cl-preview-note">正在加载预览…</span>}>
          {Adapter ? (
            <Adapter />
          ) : (
            <Component {...registryEntry.fixture.props} {...active} {...handlers} />
          )}
        </Suspense>
      </PreviewBoundary>
    </div>
  );
}
