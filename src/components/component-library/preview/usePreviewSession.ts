//! 预览会话：专注模式 Header / Canvas / Inspector / FullPreview 共享同一份状态。
//!
//! 不渲染 UI，只把场景、Props、尺寸、主题、完整预览开关与事件日志收敛成单一对象。

import { useCallback, useMemo, useRef, useState } from "react";

import type { BuiltinComponentMeta } from "../../../lib/componentLibrary/manifestTypes";
import {
  defaultEditableValues,
  initialEditableValues,
} from "../../../lib/componentLibrary/previewState";
import { findScenario, type PreviewRegistryEntry } from "./registry";
import {
  usePreviewTheme,
  type PreviewSize,
  type PreviewThemeMode,
} from "./PreviewHost";
import type { PreviewLogEntry } from "./types";

export interface PreviewSession {
  scenarioId: string;
  scenario: ReturnType<typeof findScenario>;
  scenarios: PreviewRegistryEntry["scenarios"];
  values: Record<string, unknown>;
  previewProps: Record<string, unknown>;
  size: PreviewSize;
  theme: PreviewThemeMode;
  fullOpen: boolean;
  events: PreviewLogEntry[];
  setScenario: (scenarioId: string) => void;
  setValue: (name: string, value: unknown) => void;
  setSize: (size: PreviewSize) => void;
  setTheme: (theme: PreviewThemeMode) => void;
  setFullOpen: (open: boolean) => void;
  resetDefaults: () => void;
  resetScenario: () => void;
  clearEvents: () => void;
  logEvent: (message: string) => void;
}

export function usePreviewSession(
  component: BuiltinComponentMeta,
  entry: PreviewRegistryEntry,
): PreviewSession {
  const initialScenario = entry.scenarios[0];
  const [scenarioId, setScenarioId] = useState(initialScenario.scenarioId);
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    initialEditableValues(component, initialScenario.initialProps),
  );
  const [size, setSize] = useState<PreviewSize>("auto");
  const [fullOpen, setFullOpen] = useState(false);
  const [events, setEvents] = useState<PreviewLogEntry[]>([]);
  const eventSequence = useRef(0);
  const { mode: theme, setMode: setTheme } = usePreviewTheme("auto");

  const scenario = findScenario(entry, scenarioId);
  const previewProps = useMemo(
    () => ({ ...scenario.initialProps, ...values }),
    [scenario.initialProps, values],
  );

  const setScenario = (nextId: string) => {
    const next = findScenario(entry, nextId);
    setScenarioId(next.scenarioId);
    setValues(initialEditableValues(component, next.initialProps));
  };

  const logEvent = useCallback((message: string) => {
    const id = ++eventSequence.current;
    setEvents((prev) => [{ id, text: message }, ...prev].slice(0, 12));
  }, []);

  return {
    scenarioId,
    scenario,
    scenarios: entry.scenarios,
    values,
    previewProps,
    size,
    theme,
    fullOpen,
    events,
    setScenario,
    setValue: (name, value) => setValues((prev) => ({ ...prev, [name]: value })),
    setSize,
    setTheme,
    setFullOpen,
    resetDefaults: () => setValues(defaultEditableValues(component, scenario.initialProps)),
    resetScenario: () => setValues(initialEditableValues(component, scenario.initialProps)),
    clearEvents: () => setEvents([]),
    logEvent,
  };
}
