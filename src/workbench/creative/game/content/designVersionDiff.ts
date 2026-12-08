import {
  GAME_CONTENT_FIELD_GROUPS,
  type GameContentFields,
  type GameContentDesignVersion,
} from "../types";

interface DesignDiffRow {
  label: string;
  left: string;
  right: string;
}

function designFieldLabel(key: keyof GameContentFields): string {
  for (const groups of Object.values(GAME_CONTENT_FIELD_GROUPS)) {
    const found = groups.find((group) => group.key === key);
    if (found) return found.label;
  }
  return key;
}

/** 前端只做展示级 diff；快照内容与哈希由后端持有，互不覆盖。 */
export function designVersionDiff(
  left: GameContentDesignVersion,
  right: GameContentDesignVersion,
): DesignDiffRow[] {
  const rows: DesignDiffRow[] = [];
  if (left.content.name !== right.content.name) {
    rows.push({
      label: "对象名称",
      left: left.content.name,
      right: right.content.name,
    });
  }
  if (left.content.summary !== right.content.summary) {
    rows.push({
      label: "摘要",
      left: left.content.summary || "（空）",
      right: right.content.summary || "（空）",
    });
  }
  const fieldKeys = new Set([
    ...Object.keys(left.content.fields),
    ...Object.keys(right.content.fields),
  ] as Array<keyof GameContentFields>);
  for (const key of fieldKeys) {
    const before = left.content.fields[key] ?? "";
    const after = right.content.fields[key] ?? "";
    if (before === after) continue;
    rows.push({
      label: designFieldLabel(key),
      left: before || "（空）",
      right: after || "（空）",
    });
  }

  const beforeParams = new Map(
    left.content.parameters.map((row) => [row.key, row]),
  );
  const afterParams = new Map(
    right.content.parameters.map((row) => [row.key, row]),
  );
  const keys = new Set([...beforeParams.keys(), ...afterParams.keys()]);
  for (const key of keys) {
    const before = beforeParams.get(key);
    const after = afterParams.get(key);
    const label = after?.displayName || before?.displayName || key;
    if (!before || !after) {
      rows.push({
        label: `参数 ${label}`,
        left: before ? "已移除" : "未包含",
        right: after ? "新增" : "已移除",
      });
      continue;
    }
    const attributes: Array<[string, string, string]> = [
      ["显示名", before.displayName, after.displayName],
      ["类型", before.valueType, after.valueType],
      ["单位", before.unit, after.unit],
      ["默认值", before.defaultValue, after.defaultValue],
      ["最小值", before.minValue, after.minValue],
      ["最大值", before.maxValue, after.maxValue],
      ["公式", before.formula, after.formula],
      ["设计理由", before.designReason, after.designReason],
      ["验证标准", before.verificationCriteria, after.verificationCriteria],
    ];
    for (const [attribute, beforeValue, afterValue] of attributes) {
      if (beforeValue === afterValue) continue;
      rows.push({
        label: `参数 ${label} · ${attribute}`,
        left: beforeValue || "（空）",
        right: afterValue || "（空）",
      });
      if (rows.length >= 120) return rows;
    }
  }
  return rows;
}
