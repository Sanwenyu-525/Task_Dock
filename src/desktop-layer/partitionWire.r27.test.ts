import { beforeEach, expect, it, vi } from "vitest";
const wire = vi.hoisted(() => vi.fn());
vi.mock("../lib/errors", async original => ({ ...await original<typeof import("../lib/errors")>(), invokeCommand: wire }));
import {
  desktopLayerPartitionMutate, desktopLayerZoneOverridesReplace, desktopLayerItemOrderReplace,
} from "../lib/bridge/desktopLayer";
const id = "custom-4c86a5ce-97d8-4fd5-a6c0-0d9c2b15ff20";
beforeEach(() => { wire.mockReset(); wire.mockResolvedValue({}); });
it("实际IPC adapter发送固定typed operation，V2归类和排序携带完整票", async () => {
  await desktopLayerPartitionMutate("zone-2", { type: "delete", id });
  expect(wire).toHaveBeenCalledWith("desktop_layer_partition_mutate", { expectedRevision: "zone-2", operation: { type: "delete", id } });
  await desktopLayerZoneOverridesReplace({ path: id }, "zone-2", 2);
  expect(wire).toHaveBeenLastCalledWith("desktop_layer_zone_overrides_replace", { overrides: { path: id }, expectedRevision: "zone-2", contractVersion: 2 });
  await desktopLayerItemOrderReplace(["path"], "order-0", "reorder", 2, "zone-2");
  expect(wire).toHaveBeenLastCalledWith("desktop_layer_item_order_replace", {
    order: ["path"], expectedRevision: "order-0", intent: "reorder", contractVersion: 2, expectedZoneRevision: "zone-2",
  });
});
it("旧二进制参数完全保留，无自动添加V2 codec", async () => {
  await desktopLayerZoneOverridesReplace({ path: "docs" });
  expect(wire).toHaveBeenLastCalledWith("desktop_layer_zone_overrides_replace", { overrides: { path: "docs" } });
  await desktopLayerItemOrderReplace(["path"], "order-v1", "restore");
  expect(wire).toHaveBeenLastCalledWith("desktop_layer_item_order_replace", { order: ["path"], expectedRevision: "order-v1", intent: "restore" });
});
