import {
  desktopShellApps,
  desktopShellSetDockOrder,
  desktopShellSetStartPinnedOrder,
  type DesktopShellApps,
  type DesktopShellOrderReceipt,
  type DesktopShellOrderSnapshot,
} from "../lib/bridge";
import { pinnedDockIds } from "./dockModel";

export type PinOrderSurface = "dock" | "start";

interface Authority {
  snapshot: DesktopShellOrderSnapshot;
  order: string[];
}

interface Intent extends Authority {
  generation: number;
}

interface PinOrderState {
  confirmed: Authority | null;
  pending: Intent | null;
  failed: boolean;
  readFailed: boolean;
  refreshVersion: number;
}

type Persist = (order: string[], snapshot: DesktopShellOrderSnapshot) => Promise<DesktopShellOrderReceipt>;

function equalOrder(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function sameIds(a: string[], b: string[]) {
  return new Set(a).size === a.length && new Set(b).size === b.length
    && equalOrder([...a].sort(), [...b].sort());
}

export function writableScope(snapshot: DesktopShellOrderSnapshot | undefined, order: string[]): string | null {
  if (!order.length || snapshot?.can_reorder !== true || typeof snapshot.revision !== "string" || !snapshot.revision
      || (snapshot.source !== "shell_complete" && snapshot.source !== "library_fallback")
      || !Array.isArray(snapshot.active_ids) || !snapshot.active_ids.every(id => typeof id === "string" && id.length > 0) || !sameIds(snapshot.active_ids, order)) return null;
  return JSON.stringify([snapshot.source, [...snapshot.active_ids].sort()]);
}

function sameTicket(a: Authority | null, b: Authority) {
  const scope = writableScope(a?.snapshot, a?.order ?? []);
  return Boolean(scope && scope === writableScope(b.snapshot, b.order)
    && a?.snapshot.revision === b.snapshot.revision);
}

function validReceipt(receipt: DesktopShellOrderReceipt, intent: Intent) {
  return Boolean(receipt && Array.isArray(receipt.order)
    && writableScope(receipt.snapshot, receipt.order) === writableScope(intent.snapshot, intent.order)
    && writableScope(receipt.snapshot, receipt.order)
    && equalOrder(receipt.order, intent.order));
}

export function getPinOrderAuthority(data: DesktopShellApps | null, surface: PinOrderSurface): Authority | null {
  if (!data) return null;
  const snapshot = surface === "dock" ? data.dock_order_snapshot : data.start_order_snapshot;
  if (!snapshot || data.pin_source !== snapshot.source) return null;
  return { snapshot, order: surface === "dock" ? pinnedDockIds(data.dock) : data.pinned.map(app => app.target_id) };
}

/** 每个窗口 runtime / surface 各一条写队列。关闭菜单只取消未落位指针，不撤销已松手请求。 */
export function createPinOrderStore(
  persist: Persist,
  readBack: () => Promise<boolean>,
  currentReadId: () => number,
) {
  let state: PinOrderState = { confirmed: null, pending: null, failed: false, readFailed: false, refreshVersion: 0 };
  let queued: Intent | null = null;
  let running = false;
  let generation = 0;
  let observedReadId = 0;
  const listeners = new Set<() => void>();

  const publish = (patch: Partial<PinOrderState>) => {
    state = { ...state, ...patch };
    listeners.forEach(notify => notify());
  };
  const scopeOf = (value: Authority | null) => writableScope(value?.snapshot, value?.order ?? []);

  function observe(authority: Authority | null, readId: number) {
    if (readId <= observedReadId) return;
    observedReadId = readId;
    if (scopeOf(authority) !== scopeOf(state.confirmed)) {
      generation++;
      queued = null;
      publish({
        confirmed: authority,
        pending: null,
        failed: Boolean(state.pending),
        readFailed: false,
      });
    } else {
      publish({ confirmed: authority, readFailed: false });
    }
  }

  function failLatest() {
    queued = null;
    publish({ pending: null, failed: true });
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (queued) {
        const intent: Intent = queued;
        queued = null;
        if (intent.generation !== generation) continue;
        if (!sameTicket(state.confirmed, intent)) {
          failLatest();
          continue;
        }
        try {
          const receipt = await persist(intent.order, intent.snapshot);
          if (intent.generation !== generation) continue;
          if (!validReceipt(receipt, intent)
              || (!sameTicket(state.confirmed, intent) && !sameTicket(state.confirmed, receipt))) {
            throw new Error("Unconfirmed pin order receipt");
          }
          // 只接纳真实回执；发起于回执确认前的读取不得回滚它。
          observedReadId = Math.max(observedReadId, currentReadId());
          const next = queued as Intent | null;
          if (next && next.generation === generation && sameTicket(intent, next)) {
            queued = { ...next, snapshot: receipt.snapshot };
          }
          publish({
            confirmed: receipt,
            pending: queued,
            failed: false,
          });
        } catch {
          if (intent.generation !== generation) continue;
          // 失败可能是 CAS 冲突或通信结果未知。先回读；绝不凭未确认意图改基准。
          let readOk = false;
          try { readOk = await readBack(); } catch { /* 保留已确认快照 */ }
          if (intent.generation !== generation) continue;
          const next = queued as Intent | null;
          if (next && readOk && sameTicket(state.confirmed, next)) continue;
          if (!readOk) publish({ readFailed: true });
          failLatest();
        }
      }
    } finally {
      running = false;
      publish({ refreshVersion: state.refreshVersion + 1 });
    }
  }

  return {
    observe,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => state,
    submit(order: string[], displayedSnapshot: DesktopShellOrderSnapshot | null) {
      const confirmed = state.confirmed;
      // 手势只能提交其实际所在来源/完整集合/版本。即使同名ID另一域也拒绝。
      if (!confirmed || !displayedSnapshot || state.readFailed
          || !sameTicket(confirmed, { snapshot: displayedSnapshot, order })) return;
      const intent = { snapshot: confirmed.snapshot, order: [...order], generation };
      queued = intent;
      publish({ pending: intent, failed: false });
      void drain();
    },
    dismissError() { publish({ failed: false }); },
  };
}

let readId = 0;

export async function readShellApps() {
  const id = ++readId;
  return { data: await desktopShellApps(), id };
}

export function observeShellPinOrders(data: DesktopShellApps, id: number) {
  dockOrderStore.observe(getPinOrderAuthority(data, "dock"), id);
  startOrderStore.observe(getPinOrderAuthority(data, "start"), id);
}

async function readBackPinOrders() {
  try {
    const { data, id } = await readShellApps();
    observeShellPinOrders(data, id);
    return true;
  } catch {
    return false;
  }
}

const dockOrderStore = createPinOrderStore(desktopShellSetDockOrder, readBackPinOrders, () => readId);
const startOrderStore = createPinOrderStore(desktopShellSetStartPinnedOrder, readBackPinOrders, () => readId);

export function pinOrderStore(surface: PinOrderSurface) {
  return surface === "dock" ? dockOrderStore : startOrderStore;
}
