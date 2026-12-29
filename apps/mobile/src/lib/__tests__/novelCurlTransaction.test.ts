import { describe, expect, it, vi } from "vitest";
import { executeReaderCurlTransaction, type ReaderCurlTransaction } from "../novelCurlTransaction";
import type { ReaderPageTurn } from "../novelPageInteraction";

const scope = { sourceKey: "book/a/chapter/b/rev-7", generation: "portrait/17" };
const turn: ReaderPageTurn = {
  ...scope, fromIndex: 0, fromTop: 0, toIndex: 1, toTop: 96,
  anchor: { sourceKey: scope.sourceKey, kind: "text", paragraphIndex: 0, offset: 10 },
  direction: 1, requestedMode: "curl", effectiveMode: "curl",
};
function fixture() {
  const sequence: string[] = [];
  const controller = new AbortController();
  let current = true;
  let eligible = true;
  const adapter: ReaderCurlTransaction = {
    turn, signal: controller.signal,
    sameLayout: () => current,
    eligible: () => eligible,
    captureOutgoing: vi.fn(async () => { sequence.push("capture-current"); return true; }),
    stage: vi.fn(async () => { sequence.push("stage-target"); return { ...scope, observedTop: 96 }; }),
    captureTarget: vi.fn(async () => { sequence.push("capture-target"); return true; }),
    onPrepared: vi.fn(() => { sequence.push("drag-ready"); }),
    waitForIntent: vi.fn(async () => { sequence.push("intent"); return "commit" as const; }),
    settle: vi.fn(async (complete: boolean) => { sequence.push("settle:"+complete); return true; }),
    finish: vi.fn(async intent => { sequence.push("finish:"+intent); return { ...scope, observedTop: intent === "commit" ? 96 : 0 }; }),
    release: vi.fn(async () => { sequence.push("release"); }),
  };
  return { adapter, sequence, controller, changeSource: () => { current = false; }, block: () => { eligible = false; } };
}
describe("real curl speculative scroll transaction", () => {
  it("captures actual outgoing then stages and verifies target, settles, commits once and releases", async () => {
    const f = fixture();
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("committed");
    expect(f.sequence).toEqual(["capture-current","stage-target","capture-target","drag-ready","intent","settle:true","finish:commit","release"]);
    expect(f.adapter.finish).toHaveBeenCalledTimes(1);
  });
  it("cancels to the original source position before release, no commit", async () => {
    const f = fixture();
    f.adapter.waitForIntent = vi.fn(async () => "cancel" as const);
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("canceled");
    expect(f.adapter.finish).toHaveBeenCalledExactlyOnceWith("cancel");
    expect(f.sequence.slice(-3)).toEqual(["settle:false","finish:cancel","release"]);
  });
  it("never speculatively scrolls if outgoing capture unavailable", async () => {
    const f = fixture();
    f.adapter.captureOutgoing = vi.fn(async () => false);
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("unavailable");
    expect(f.adapter.stage).not.toHaveBeenCalled();
    expect(f.adapter.finish).not.toHaveBeenCalled();
    expect(f.adapter.release).toHaveBeenCalledTimes(1);
  });
  it("restores same-layout position if stage throws after moving native scroll", async () => {
    const f = fixture();
    f.adapter.stage = vi.fn(async () => { throw new Error("native readback failed"); });
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("canceled");
    expect(f.adapter.captureTarget).not.toHaveBeenCalled();
    expect(f.adapter.finish).toHaveBeenCalledExactlyOnceWith("cancel");
  });
  it("refuses wrong target observation and restores instead of capturing incorrect text", async () => {
    const f = fixture();
    f.adapter.stage = vi.fn(async () => ({ ...scope, observedTop: 12 }));
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("canceled");
    expect(f.adapter.captureTarget).not.toHaveBeenCalled();
    expect(f.adapter.finish).toHaveBeenCalledExactlyOnceWith("cancel");
  });
  it("restores after allocation/capture failure, without fake destination or commit", async () => {
    const f = fixture();
    f.adapter.captureTarget = vi.fn(async () => false);
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("canceled");
    expect(f.adapter.onPrepared).not.toHaveBeenCalled();
    expect(f.adapter.finish).toHaveBeenCalledExactlyOnceWith("cancel");
  });
  it("avoids stale rollback after source or orientation changed during stage", async () => {
    const f = fixture();
    f.adapter.stage = vi.fn(async () => { f.changeSource(); return { ...scope, observedTop: 96 }; });
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("invalidated");
    expect(f.adapter.captureTarget).not.toHaveBeenCalled();
    expect(f.adapter.finish).not.toHaveBeenCalled();
    expect(f.adapter.release).toHaveBeenCalledTimes(1);
  });
  it("selection interruption or same-layout abort rolls back safely", async () => {
    for (const abort of [false, true]) {
      const f = fixture();
      f.adapter.waitForIntent = vi.fn(async () => {
        if (abort) f.controller.abort(); else f.block();
        return "commit" as const;
      });
      expect(await executeReaderCurlTransaction(f.adapter)).toBe("canceled");
      expect(f.adapter.finish).toHaveBeenCalledExactlyOnceWith("cancel");
    }
  });
  it("settle failure does not count as commit; verifies restore", async () => {
    const f = fixture();
    f.adapter.settle = vi.fn(async () => false);
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("canceled");
    expect(f.adapter.finish).toHaveBeenCalledExactlyOnceWith("cancel");
  });
  it("wrong restore readback remains an explicit unconfirmed rollback", async () => {
    const f = fixture();
    f.adapter.captureTarget = vi.fn(async () => false);
    f.adapter.finish = vi.fn(async () => ({ ...scope, observedTop: 96 }));
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("rollback-unconfirmed");
    expect(f.adapter.release).toHaveBeenCalledTimes(1);
  });
  it("ambiguous commit is never repeated or silently replaced with rollback", async () => {
    const f = fixture();
    f.adapter.finish = vi.fn(async () => null);
    expect(await executeReaderCurlTransaction(f.adapter)).toBe("commit-unconfirmed");
    expect(f.adapter.finish).toHaveBeenCalledExactlyOnceWith("commit");
    expect(f.adapter.release).toHaveBeenCalledTimes(1);
  });
});
