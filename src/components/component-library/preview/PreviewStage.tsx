//! 预览舞台：真实组件渲染、场景 Adapter、交互日志与错误隔离。

import {
  Component,
  Suspense,
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type ErrorInfo,
  type ReactNode,
} from "react";

import { buildPreviewHandlers } from "../../../lib/componentLibrary/previewState";
import type { BuiltinComponentMeta } from "../../../lib/componentLibrary/manifestTypes";
import LoadingState from "../../ui/LoadingState";
import type { PreviewRegistryEntry } from "./registry";
import type { PreviewLogEntry, PreviewScenario } from "./types";
import { PreviewHost, type PreviewSize, type PreviewThemeMode } from "./PreviewHost";

class PreviewErrorBoundary extends Component<
  { children: ReactNode; componentName: string },
  { error: Error | null; resetKey: number }
> {
  state = { error: null as Error | null, resetKey: 0 };

  componentDidCatch(error: Error, _info: ErrorInfo) {
    this.setState({ error });
  }

  retry = () => {
    this.setState((prev) => ({ error: null, resetKey: prev.resetKey + 1 }));
  };

  render() {
    if (this.state.error) {
      return (
        <div className="cl-preview-error" role="alert">
          <strong>「{this.props.componentName}」预览渲染失败</strong>
          <p>{this.state.error.message || "未知错误"}</p>
          <button type="button" className="btn sm" onClick={this.retry}>
            重试
          </button>
        </div>
      );
    }
    return <div key={this.state.resetKey}>{this.props.children}</div>;
  }
}

/**
 * 组件在真实业务中的典型容器宽度。
 *
 * 只用于给预览舞台一个合理的排版宽度；不复制、不覆盖组件自身样式。
 * 用户选择「标准 / 宽」时由 Host 的尺寸档位覆盖。
 */
const PREVIEW_CONTENT_WIDTH: Record<string, number> = {
  Select: 360,
  Combobox: 360,
  NumberInput: 240,
  SearchField: 360,
  DatePicker: 320,
  DateTimePicker: 360,
  DateTimeDualPicker: 380,
  DateTimePlannerPicker: 700,
  DateTimeCapsulePicker: 340,
  Checkbox: 320,
  Switch: 320,
  MotionCheck: 320,
  MotionBackButton: 360,
  BootSplash: 340,
  Tooltip: 360,
  Popover: 420,
  DropdownMenu: 420,
  SplitButton: 420,
  Dialog: 480,
  ConfirmDialog: 480,
  SectionTabs: 720,
  SectionNavigation: 720,
  CollapsibleSection: 720,
  ChapterRow: 560,
  VolumeRow: 560,
  EmptyState: 640,
  WorkspaceState: 640,
  WorkspacePanel: 720,
  PageHeader: 900,
  DataCard: 640,
};

/** 在真实业务中通常占满表单列宽的自适应组件；仅约束容器宽度，不改组件样式。 */
const FILL_COMPONENTS = new Set([
  "Select",
  "Combobox",
  "NumberInput",
  "SearchField",
  "DatePicker",
  "DateTimePicker",
  "Checkbox",
  "Switch",
  "MotionCheck",
  "SectionTabs",
  "SectionNavigation",
  "CollapsibleSection",
  "FileList",
  "ShelfPanel",
]);

export interface PreviewStageProps {
  entry: PreviewRegistryEntry;
  component: BuiltinComponentMeta;
  scenario: PreviewScenario;
  /** 场景 initialProps 与 Playground 当前值的合并结果。 */
  props: Record<string, unknown>;
  onPropChange: (name: string, value: unknown) => void;
  size: PreviewSize;
  theme?: PreviewThemeMode;
  showFeedback?: boolean;
  /** Use the bounded canvas in the focus workbench, independent of preview content. */
  fillCanvas?: boolean;
  /** 将真实交互日志同步给外部检查器；舞台自身反馈仍可独立控制。 */
  onEvent?: (message: string) => void;
  events?: PreviewLogEntry[];
  onClearEvents?: () => void;
}

export default function PreviewStage({
  entry,
  component,
  scenario,
  props,
  onPropChange,
  size,
  theme = "light",
  showFeedback = true,
  fillCanvas = false,
  onEvent,
  events: sharedEvents,
  onClearEvents,
}: PreviewStageProps) {
  const seq = useRef(0);
  const [localEvents, setEvents] = useState<PreviewLogEntry[]>([]);
  const events = sharedEvents ?? localEvents;
  const log = useCallback((message: string) => {
    seq.current += 1;
    const entryValue = { id: seq.current, text: message };
    if (!sharedEvents) setEvents((prev) => [entryValue, ...prev].slice(0, 8));
    onEvent?.(message);
  }, [onEvent, sharedEvents]);

  const handlers = buildPreviewHandlers({
    component,
    values: props,
    setValue: onPropChange,
    log,
  });
  const Adapter = scenario.Adapter;
  const Component = entry.Component;
  const contentStyle = {
    "--cl-preview-content-width": `${PREVIEW_CONTENT_WIDTH[entry.name] ?? 1000}px`,
  } as CSSProperties;
  const fill = FILL_COMPONENTS.has(entry.name);

  return (
    <div className="cl-preview-stage" data-scenario={scenario.scenarioId} data-interaction={entry.interaction}>
      <PreviewHost
        size={size}
        theme={theme}
        className={fillCanvas ? undefined : "cl-preview-canvas"}
        fillCanvas={fillCanvas}
      >
        <div className="cl-preview-content" style={contentStyle} data-preview-component={entry.name}>
          <PreviewErrorBoundary componentName={entry.name}>
            <Suspense
              fallback={
                <LoadingState className="cl-preview-loading" density="block" title="正在加载真实组件…" />
              }
            >
              <div className={fill ? "cl-preview-fill" : "cl-preview-intrinsic"}>
                {Adapter ? (
                  <Adapter props={props} log={log} setProp={onPropChange} />
                ) : (
                  <Component {...props} {...handlers} />
                )}
              </div>
            </Suspense>
          </PreviewErrorBoundary>
        </div>
      </PreviewHost>
      {showFeedback ? (
        <div className="cl-preview-feedback" aria-live="polite">
          <div className="cl-preview-feedback-head">
            <span>交互反馈</span>
            <span className="cl-preview-feedback-count">{events.length > 0 ? `${events.length} 条` : "等待操作"}</span>
            <button
              type="button"
              className="cl-link"
              onClick={() => onClearEvents ? onClearEvents() : setEvents([])}
              disabled={events.length === 0}
            >
              清空
            </button>
          </div>
          {events.length === 0 ? (
            <p className="cl-preview-feedback-empty">尝试上方交互，结果会记录在这里。</p>
          ) : (
            <ul className="cl-preview-feedback-list">
              {events.slice(0, 3).map((item) => (
                <li key={item.id} data-preview-event>
                  {item.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

export { PreviewErrorBoundary };
