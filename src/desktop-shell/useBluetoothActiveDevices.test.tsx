/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { DesktopShellBluetoothActiveSnapshot } from "../lib/bridge";
import { normalizeBluetoothActive, useBluetoothActiveDevices } from "./useBluetoothActiveDevices";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../lib/bridge", () => ({ desktopShellBluetoothActive: read }));
const connected: DesktopShellBluetoothActiveSnapshot = {
  coverage: "complete", devices: [{ id: "ble", name: "手环", transport: "ble", connected: true, battery: null }], message: null,
};
const empty: DesktopShellBluetoothActiveSnapshot = { coverage: "complete", devices: [], message: null };
beforeEach(() => read.mockReset());

it("explicit refresh supersedes an old pending active read without another native call until it settles", async () => {
  let resolveOld!: (snapshot: DesktopShellBluetoothActiveSnapshot) => void;
  let resolveNew!: (snapshot: DesktopShellBluetoothActiveSnapshot) => void;
  read.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { resolveNew = resolve; }));
  const { result } = renderHook(() => useBluetoothActiveDevices(true));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  act(() => result.current.refresh());
  expect(result.current.view.devices).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => resolveOld(connected));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(result.current.view.devices).toEqual([]);
  await act(async () => resolveNew(empty));
  expect(result.current.view).toEqual(empty);
});

it("failure clears last confirmed devices instead of claiming they are still online", async () => {
  read.mockResolvedValueOnce(connected).mockRejectedValueOnce(new Error("access unavailable"));
  const { result } = renderHook(() => useBluetoothActiveDevices(true));
  await waitFor(() => expect(result.current.view.devices).toHaveLength(1));
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.view.coverage).toBe("unavailable"));
  expect(result.current.view.devices).toEqual([]);
});

it("radio off/on invalidates old device observations and does not revive them on late completion", async () => {
  let finish!: (snapshot: DesktopShellBluetoothActiveSnapshot) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(empty);
  const { result, rerender } = renderHook(({ enabled }) => useBluetoothActiveDevices(enabled), { initialProps: { enabled: true } });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  rerender({ enabled: false });
  expect(result.current.view.coverage).toBe("disabled");
  expect(result.current.view.devices).toEqual([]);
  rerender({ enabled: true });
  await act(async () => finish(connected));
  await waitFor(() => expect(result.current.view.coverage).toBe("complete"));
  expect(result.current.view.devices).toEqual([]);
  expect(read).toHaveBeenCalledTimes(2);
});

it("malformed/partial active envelopes cannot turn paired or disconnected rows into confirmed rows", () => {
  expect(normalizeBluetoothActive({ available: true, devices: connected.devices }).coverage).toBe("unavailable");
  expect(normalizeBluetoothActive({ ...connected, coverage: "unavailable" }).devices).toEqual([]);
  const partial = normalizeBluetoothActive({ coverage: "complete", devices: [
    connected.devices[0], { ...connected.devices[0], id: "disconnected", connected: false, battery: 99 },
    { ...connected.devices[0], id: "paired", connected: undefined, battery: 85 },
    { ...connected.devices[0], id: "second", name: "手环", battery: 0 },
  ] });
  expect(partial.coverage).toBe("partial");
  expect(partial.devices.map(row => row.id)).toEqual(["ble", "second"]);
  expect(partial.devices.map(row => row.battery)).toEqual([null, 0]);
});
