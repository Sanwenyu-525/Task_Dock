/**
 * 项目管理表单的数值输入解析（纯函数，可单测）。
 *
 * 背景（第二轮验收）：第一轮用文本框 + `Number()`，`Number("abc")` 得到 `NaN`，
 * 再经 `JSON.stringify` 变成 `null`；后端把 `null` 当「显式清空」，于是
 * 「改别的字段」会意外清空目标值。这里把「空」与「非法」分开：
 *
 * - `null` 只由**真正空输入**产生（显式清空）；
 * - 非空但非法一律返回错误，调用方必须阻止提交，不得转成 `null`。
 */

export type OptionalNumberParse =
  | { ok: true; value: number | null }
  | { ok: false; message: string };

export interface OptionalNumberOptions {
  /** 必须是整数（排序等）。缺省 false。 */
  integer?: boolean;
  /** 允许的最小值；缺省 0（目标值不允许负数）。 */
  min?: number;
}

/**
 * 解析「可为空」的数字输入。
 *
 * 空串 / 纯空白 → `{ ok: true, value: null }`（显式清空）。
 * 非空：`Number.isFinite` 为假（含 `NaN`、`Infinity`、`0x` 之外的杂字符）→ 错误；
 * 非整数（声明 integer 时）/ 小于 min → 错误。
 */
export function parseOptionalNumber(
  raw: string,
  field: string,
  options: OptionalNumberOptions = {},
): OptionalNumberParse {
  const text = raw.trim();
  if (text === "") return { ok: true, value: null };
  // 只接受十进制写法（可带小数/科学计数法）：`0x10`、`1,000` 之类不当成数字。
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    return { ok: false, message: `${field}必须是有效数字（不能是文本、NaN 或无穷值）` };
  }
  const value = Number(text);
  if (!Number.isFinite(value)) {
    return { ok: false, message: `${field}必须是有效数字（不能是文本、NaN 或无穷值）` };
  }
  if (options.integer && !Number.isInteger(value)) {
    return { ok: false, message: `${field}必须是整数` };
  }
  const min = options.min ?? 0;
  if (value < min) {
    return { ok: false, message: `${field}不能小于 ${min}` };
  }
  return { ok: true, value };
}

export type SortOrderParse =
  | { ok: true; value: number | null }
  | { ok: false; message: string };

/**
 * 解析排序输入：空 = 交给调用方决定语义（新增追加 / 编辑保持），返回 `value: null`；
 * 非空必须是整数。
 */
export function parseSortOrder(raw: string): SortOrderParse {
  const parsed = parseOptionalNumber(raw, "排序", { integer: true, min: 0 });
  if (!parsed.ok) return parsed;
  return { ok: true, value: parsed.value };
}
