import { describe, expect, it } from "vitest";
import { dockBackdropSizeCss, planDockCapacity } from "./dockModel";

describe("R20 actual-capture ceiling and pixel geometry", () => {
  it("old default still 800; 1020 corridor + verified 1200 strip admits 15; 1200 cap still folds overflow", () => {
    expect(planDockCapacity(2000,222,49,49,15,0)).toMatchObject({fixed:10,overflowFixed:5});
    expect(planDockCapacity(1020,222,49,49,15,0,1200)).toMatchObject({fixed:15,overflowFixed:0});
    expect(planDockCapacity(2000,222,49,49,25,0,1200)).toMatchObject({fixed:18,overflowFixed:7});
    expect(planDockCapacity(1200,222,49,49,15,0,800)).toMatchObject({fixed:10,overflowFixed:5});
  });
  it("raw image size divided by DPR, native height checked; wrong/unknown/too-large images rejected", () => {
    expect(dockBackdropSizeCss({widthPx:1500,heightPx:70},1.25)).toEqual({width:1200,height:56});
    expect(dockBackdropSizeCss({widthPx:960,heightPx:70},1.25)).toEqual({width:768,height:56});
    expect(dockBackdropSizeCss({widthPx:1200,heightPx:56},1.25)).toBeNull();
    expect(dockBackdropSizeCss({widthPx:1501,heightPx:70},1.25)).toBeNull();
    expect(dockBackdropSizeCss(null,1)).toBeNull();
    expect(dockBackdropSizeCss({widthPx:1200,heightPx:56},0)).toBeNull();
  });
  it("real running priority and native columns at 960/1280/2048 never exceed the measured free budget", () => {
    for (const [native,strip] of [[322,768],[596,1200],[1020,1200]]) {
      const c=planDockCapacity(native,222,49,49,15,3,strip);
      expect(c.kind).toBe("fit"); if(c.kind!=="fit") throw new Error("expected fit");
      expect(c.running+c.overflowRunning).toBe(3);
      expect(c.fixed+c.overflowFixed).toBe(15);
      expect(c.running).toBe(Math.min(3,c.fixed+c.running));
      expect(222+49*(c.fixed+c.running)+((c.overflowFixed+c.overflowRunning)?49:0)).toBeLessThanOrEqual(Math.min(native,strip));
    }
  });
});
