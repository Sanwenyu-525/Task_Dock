import { describe, expect, it } from "vitest";
import { dockViewportFits, planDockCapacity } from "./dockModel";

describe("R14 Dock actual width and first visible bounds", () => {
  it("must include both transparent paddings, not compare stage width alone", () => {
    expect(dockViewportFits(608,88,600,56,48,32)).toBe(false);
    expect(dockViewportFits(648,88,600,56,48,32)).toBe(true);
    expect(dockViewportFits(648,86,600,56,48,32)).toBe(false);
  });
  it("coherent first-stage 800 lens limit, seven/eight complete, ten overflow, eleven no overflow", () => {
    for (const n of [7,8,11]) {
      expect(planDockCapacity(2000,222,49,49,n,0)).toEqual({
        kind:"fit",fixed:n,running:0,overflowFixed:0,overflowRunning:0,
      });
    }
    expect(planDockCapacity(2000,222,49,49,15,0)).toEqual({
      kind:"fit",fixed:10,running:0,overflowFixed:5,overflowRunning:0,
    });
  });
  it("known 596 DIP counts all unpinned running slots before fixed apps", () => {
    expect(planDockCapacity(596,222,49,49,15,2)).toEqual({
      kind:"fit",fixed:4,running:2,overflowFixed:11,overflowRunning:0,
    });
  });
  it("running overflow must remain explicitly accessible, not masquerade as pins", () => {
    expect(planDockCapacity(322,222,49,49,15,3)).toEqual({
      kind:"fit",fixed:0,running:1,overflowFixed:15,overflowRunning:2,
    });
  });
  it("unknown/null budget is not zero or a newly approved capacity", () => {
    expect(planDockCapacity(undefined,222,49,49,15,0)).toEqual({kind:"legacy",fixed:8,reason:"budget-unknown"});
    expect(planDockCapacity(null,222,49,49,15,0)).toEqual({kind:"layout-pending",reason:"budget-unverified"});
  });
  it("negative/insufficient actual budget must be explicitly flagged, not expand", () => {
    expect(planDockCapacity(-5,222,49,49,15,0)).toEqual({kind:"compact-required",deficit:271});
    expect(planDockCapacity(268,222,49,49,15,0)).toEqual({kind:"compact-required",deficit:3});
  });
  it("three supplied simulated monitor budgets never select more than confirmed bounds", () => {
    // 960,1280,2048 examples; real budgets come only from native snapshot.
    for (const budget of [322,596,800]) {
      const r=planDockCapacity(budget,222,49,49,15,0);
      expect(r.kind).toBe("fit");
      if(r.kind!=="fit") throw new Error("expected fit");
      const width=222+49*(r.fixed+r.running)+(r.overflowFixed+r.overflowRunning?49:0);
      expect(width).toBeLessThanOrEqual(budget);
      expect(r.fixed+r.overflowFixed).toBe(15);
    }
  });
});
