import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopShellBluetoothActive,
  type DesktopShellBluetoothActiveDevice,
  type DesktopShellBluetoothActiveSnapshot,
} from "../lib/bridge";

export type BluetoothActiveView = Omit<DesktopShellBluetoothActiveSnapshot, "coverage"> & {
  coverage: DesktopShellBluetoothActiveSnapshot["coverage"] | "loading" | "disabled";
};

const loading = (): BluetoothActiveView => ({ coverage: "loading", devices: [], message: null });
const disabled = (): BluetoothActiveView => ({ coverage: "disabled", devices: [], message: null });
const unavailable = (message = "无法核实蓝牙连接状态，请重新读取"): BluetoothActiveView =>
  ({ coverage: "unavailable", devices: [], message });
const READ_LIMIT_MS = 8_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Reject stale/unknown contracts, retain only explicitly confirmed endpoints. */
export function normalizeBluetoothActive(value: unknown): BluetoothActiveView {
  if (!isRecord(value) || (value.coverage !== "complete" && value.coverage !== "partial" && value.coverage !== "unavailable")
    || !Array.isArray(value.devices)) return unavailable();
  const message = typeof value.message === "string" ? value.message : null;
  if (value.coverage === "unavailable") return unavailable(message ?? undefined);
  let partial = value.coverage === "partial";
  const devices: DesktopShellBluetoothActiveDevice[] = [];
  const seen = new Set<string>();
  for (const raw of value.devices) {
    if (!isRecord(raw) || raw.connected !== true || typeof raw.id !== "string" || !raw.id.trim()
      || typeof raw.name !== "string" || !raw.name.trim() || (raw.transport !== "classic" && raw.transport !== "ble")) {
      partial = true;
      continue;
    }
    const identity = raw.transport + ":" + raw.id.toLowerCase();
    if (seen.has(identity)) continue;
    seen.add(identity);
    const battery = typeof raw.battery === "number" && Number.isSafeInteger(raw.battery) && raw.battery >= 0 && raw.battery <= 100
      ? raw.battery : null;
    devices.push({ id: raw.id, name: raw.name, transport: raw.transport, connected: true, battery });
  }
  return { coverage: partial ? "partial" : "complete", devices,
    message: partial ? message ?? "部分连接状态无法核实，仅显示已确认设备" : null };
}

type Scope = { enabled: boolean };
type Request = { owner: Scope; generation: number; expired: boolean; timeout?: number };

/**
 * A separate, read-only active-device query. Polling is single-flight; explicit
 * refresh invalidates an in-flight result and queues exactly the latest request.
 * A stalled native read never spawns repeated blocking calls. Error/timeout/owner
 * change clears old online rows; battery telemetry is not a fallback.
 */
export function useBluetoothActiveDevices(enabled: boolean, pollMs = 5000) {
  const owner = useMemo(() => ({ enabled }), [enabled]);
  const current = useRef(owner);
  current.current = owner;
  const alive = useRef(false);
  const generation = useRef(0);
  const flight = useRef<Request | null>(null);
  const queued = useRef<Request | null>(null);
  const [result, setResult] = useState<{ owner: Scope; view: BluetoothActiveView }>(() =>
    ({ owner, view: enabled ? loading() : disabled() }));
  const valid = useCallback((request: Request) =>
    alive.current && current.current === request.owner && request.owner.enabled
    && generation.current === request.generation && !request.expired, []);

  const launch = useCallback(function execute(request: Request) {
    if (!valid(request)) return;
    flight.current = request;
    void Promise.resolve().then(() => desktopShellBluetoothActive()).then((next) => {
      if (valid(request)) setResult({ owner: request.owner, view: normalizeBluetoothActive(next) });
    }).catch(() => {
      if (valid(request)) setResult({ owner: request.owner, view: unavailable() });
    }).finally(() => {
      window.clearTimeout(request.timeout);
      if (flight.current !== request) return;
      flight.current = null;
      const next = queued.current;
      queued.current = null;
      if (next && valid(next)) execute(next);
    });
  }, [valid]);

  const schedule = useCallback((manual: boolean) => {
    const scope = current.current;
    if (!alive.current || !scope.enabled || (!manual && flight.current)) return;
    const request: Request = { owner: scope, generation: ++generation.current, expired: false };
    // Normal polling may keep the most recent confirmed snapshot until this read
    // finishes, bounded by the timeout. Explicit refresh always drops old rows.
    setResult((previous) => manual || previous.owner !== scope || previous.view.coverage === "unavailable"
      ? { owner: scope, view: loading() } : previous);
    request.timeout = window.setTimeout(() => {
      if (valid(request)) setResult({ owner: scope, view: unavailable("蓝牙连接状态读取超时，请稍后重试") });
      request.expired = true;
      if (queued.current === request) queued.current = null;
    }, READ_LIMIT_MS);
    if (flight.current) {
      if (queued.current) { window.clearTimeout(queued.current.timeout); queued.current.expired = true; }
      queued.current = request;
    } else {
      launch(request);
    }
  }, [launch, valid]);

  const refresh = useCallback(() => schedule(true), [schedule]);
  useEffect(() => {
    alive.current = true;
    if (owner.enabled) schedule(true);
    else setResult({ owner, view: disabled() });
    const timer = owner.enabled ? window.setInterval(() => {
      if (document.visibilityState === "visible") schedule(false);
    }, Math.max(1000, pollMs)) : undefined;
    return () => {
      alive.current = false;
      ++generation.current;
      window.clearInterval(timer);
      if (queued.current) { window.clearTimeout(queued.current.timeout); queued.current.expired = true; queued.current = null; }
      if (flight.current?.owner === owner) {
        window.clearTimeout(flight.current.timeout);
        flight.current.expired = true;
      }
    };
  }, [owner, pollMs, schedule]);

  return { view: result.owner === owner && enabled ? result.view : enabled ? loading() : disabled(), refresh };
}

export function describeBluetoothActive(view: BluetoothActiveView): string {
  if (view.coverage === "loading") return "正在读取连接状态";
  if (view.coverage === "unavailable") return "连接状态不可用";
  if (view.coverage === "disabled") return "正在核实蓝牙开关";
  if (view.coverage === "partial") return view.devices.length
    ? `${view.devices.length} 台设备已核实 · 部分状态未知` : "部分连接状态未知";
  return view.devices.length ? `${view.devices.length} 台设备已连接` : "无已连接设备";
}
