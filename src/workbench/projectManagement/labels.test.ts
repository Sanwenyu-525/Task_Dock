/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";

import type { ProjectHubCapability } from "../../lib/contracts/models/project-hub";
import {
  capabilityGapBadge,
  capabilityGapLabel,
  currentLevelLabel,
  deriveCapabilityGap,
  masteryLabel,
  matchesGapFilter,
  targetLevelLabel,
} from "./labels";

function cap(over: Partial<ProjectHubCapability> = {}): ProjectHubCapability {
  return {
    id: "row",
    capabilityId: "cap",
    name: "叙事",
    category: "human",
    description: "",
    mastery: "expert",
    necessity: "required",
    targetLevel: "expert",
    assessmentLevel: "basic",
    status: "open",
    impact: "",
    alternative: "",
    phaseId: null,
    resourceCount: 0,
    availableResourceCount: 0,
    verifiedResourceCount: 0,
    revision: 1,
    ...over,
  };
}

const LEVELS = ["expert", "proficient", "basic", "learning", "none"] as const;
const RANK: Record<string, number> = { expert: 5, proficient: 4, basic: 3, learning: 2, none: 1 };

describe("deriveCapabilityGap", () => {
  it("未评估：null 不等于 unknown，也不显示无缺口", () => {
    const gap = deriveCapabilityGap(cap({ assessmentLevel: null, targetLevel: "expert" }));
    expect(gap.kind).toBe("unassessed");
    expect(capabilityGapLabel(gap)).toBe("待评估");
    expect(capabilityGapLabel(gap)).not.toBe("已达标");
    expect(currentLevelLabel(cap({ assessmentLevel: null }))).toBe("待评估");
  });

  it("unknown 是「已评估但无法判定」，既不参与等级差，也不算达标", () => {
    const gap = deriveCapabilityGap(cap({ assessmentLevel: "unknown", targetLevel: "expert" }));
    expect(gap.kind).toBe("unknown-current");
    expect(capabilityGapLabel(gap)).toBe("无法判定");
    expect(capabilityGapLabel(gap)).not.toContain("级");
    expect(capabilityGapBadge(gap)).toBe("ws-badge-soft");
    expect(masteryLabel("unknown")).toBe("无法判定");
    expect(currentLevelLabel(cap({ assessmentLevel: "unknown" }))).toBe("无法判定");
  });

  it("none 才是最低等级：none → expert 是 4 级缺口", () => {
    const gap = deriveCapabilityGap(cap({ assessmentLevel: "none", targetLevel: "expert" }));
    expect(gap).toEqual({ kind: "gap", current: "none", target: "expert", steps: 4 });
    expect(capabilityGapLabel(gap)).toBe("差 4 级");
    expect(capabilityGapBadge(gap)).toBe("ws-badge-limited");
  });

  it("目标不明确时不给等级差", () => {
    const gap = deriveCapabilityGap(cap({ assessmentLevel: "basic", targetLevel: "unknown" }));
    expect(gap.kind).toBe("unknown-target");
    expect(capabilityGapLabel(gap)).toBe("目标待明确");
    expect(capabilityGapLabel(gap)).not.toContain("级");
    expect(targetLevelLabel(cap({ targetLevel: "unknown" }))).toBe("无法判定");
    expect(targetLevelLabel(cap({ targetLevel: "" }))).toBe("未设置");
    expect(targetLevelLabel(cap({ targetLevel: "mystery" }))).toBe("目标不明确");
  });

  it("覆盖 7 × 6 全部组合：null/unknown 永不产生等级差，已知等级严格按序比较", () => {
    const currents = [null, ...LEVELS, "unknown", ""];
    const targets = [...LEVELS, "unknown", ""];
    for (const current of currents) {
      for (const target of targets) {
        const gap = deriveCapabilityGap(cap({ assessmentLevel: current, targetLevel: target }));
        if (current == null) {
          expect(gap.kind, `${String(current)} × ${target}`).toBe("unassessed");
          continue;
        }
        if (!(current in RANK)) {
          expect(gap.kind, `${current} × ${target}`).toBe("unknown-current");
          continue;
        }
        if (!(target in RANK)) {
          expect(gap.kind, `${current} × ${target}`).toBe("unknown-target");
          continue;
        }
        const steps = RANK[target] - RANK[current];
        if (steps <= 0) {
          expect(gap.kind, `${current} × ${target}`).toBe("met");
        } else {
          expect(gap.kind, `${current} × ${target}`).toBe("gap");
          if (gap.kind === "gap") expect(gap.steps).toBe(steps);
        }
      }
    }
  });

  it("项目级评估独立：全局 mastery 不参与计算", () => {
    const gap = deriveCapabilityGap(
      cap({ mastery: "expert", assessmentLevel: "learning", targetLevel: "basic" }),
    );
    expect(gap.kind).toBe("gap");
    if (gap.kind === "gap") expect(gap.steps).toBe(1);
  });

  it("筛选按五种状态精确匹配，不把未知并到任一侧", () => {
    const unassessed = deriveCapabilityGap(cap({ assessmentLevel: null }));
    const unknown = deriveCapabilityGap(cap({ assessmentLevel: "unknown" }));
    const met = deriveCapabilityGap(cap({ assessmentLevel: "expert" }));
    const gap = deriveCapabilityGap(cap({ assessmentLevel: "learning" }));
    const unknownTarget = deriveCapabilityGap(cap({ targetLevel: "unknown" }));

    expect(matchesGapFilter(gap, "all")).toBe(true);
    expect(matchesGapFilter(gap, "gap")).toBe(true);
    expect(matchesGapFilter(unknown, "gap")).toBe(false);
    expect(matchesGapFilter(unassessed, "met")).toBe(false);
    expect(matchesGapFilter(met, "unassessed")).toBe(false);
    expect(matchesGapFilter(unknown, "unknown-current")).toBe(true);
    expect(matchesGapFilter(unknownTarget, "unknown-target")).toBe(true);
  });
});
