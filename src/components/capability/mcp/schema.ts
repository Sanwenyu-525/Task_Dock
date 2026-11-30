//! MCP 工具 inputSchema 的轻量解析与提交前校验。
//!
//! 边界：这里只做表单生成与「可提交性」校验（JSON 可解析、必填、基础类型、enum 取值），
//! 不做完整 JSON Schema 推理；真实授权与副作用判定以后端策略为准。

export interface SchemaProperty {
  type?: string;
  description?: string;
  enum?: unknown[];
  items?: SchemaProperty;
  properties?: Record<string, SchemaProperty>;
  required?: string[];
  default?: unknown;
}

export interface ParsedSchema {
  properties: Record<string, SchemaProperty>;
  required: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeProperty(raw: unknown): SchemaProperty {
  const record = asRecord(raw);
  if (!record) return {};
  const type = typeof record.type === "string" ? record.type : undefined;
  const description = typeof record.description === "string" ? record.description : undefined;
  const enumList = Array.isArray(record.enum) ? record.enum : undefined;
  const items = asRecord(record.items) ? normalizeProperty(record.items) : undefined;
  const properties = asRecord(record.properties)
    ? Object.fromEntries(
        Object.entries(record.properties as Record<string, unknown>).map(([key, value]) => [
          key,
          normalizeProperty(value),
        ]),
      )
    : undefined;
  const required = Array.isArray(record.required)
    ? record.required.filter((item): item is string => typeof item === "string")
    : undefined;
  return { type, description, enum: enumList, items, properties, required };
}

/** 从工具 inputSchema（unknown）提取 properties / required；非法 schema 退化为空表单。 */
export function parseSchema(inputSchema: unknown): ParsedSchema {
  const root = asRecord(inputSchema);
  if (!root) return { properties: {}, required: [] };
  const propertiesRecord = asRecord(root.properties);
  const properties: Record<string, SchemaProperty> = propertiesRecord
    ? Object.fromEntries(
        Object.entries(propertiesRecord).map(([key, value]) => [key, normalizeProperty(value)]),
      )
    : {};
  const required = Array.isArray(root.required)
    ? root.required.filter((item): item is string => typeof item === "string")
    : [];
  return { properties, required };
}

export type FieldType = "string" | "number" | "boolean" | "enum" | "array" | "object" | "unknown";

/** 字段展示类型：enum 优先于基础类型；缺失类型按 unknown 走 JSON 编辑。 */
export function fieldType(prop: SchemaProperty): FieldType {
  if (Array.isArray(prop.enum) && prop.enum.length > 0) return "enum";
  switch (prop.type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "array":
      return "array";
    case "object":
      return "object";
    default:
      return "unknown";
  }
}

export type IssueCode = "invalidJson" | "required" | "type" | "enum" | "number";

export interface ValidationIssue {
  field: string;
  code: IssueCode;
  /** 类型校验失败时的期望类型（用于本地化文案）。 */
  expected?: string;
}

/** 解析原始 JSON 文本；返回解析结果或语法错误。 */
export function parseArgsJson(text: string):
  | { ok: true; value: unknown }
  | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeMatches(prop: SchemaProperty, value: unknown): boolean {
  if (value === undefined || value === null) return true; // 空值由 required 单独判定
  switch (fieldType(prop)) {
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    case "enum":
      return true; // enum 取值在下方单独校验
    case "string":
      return typeof value === "string";
    default:
      return true;
  }
}

/** 按 schema 校验已解析的参数对象；返回逐字段问题列表（空数组 = 通过）。 */
export function validateArgs(schema: ParsedSchema, value: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(value)) {
    issues.push({ field: "", code: "type", expected: "object" });
    return issues;
  }
  for (const [field, prop] of Object.entries(schema.properties)) {
    const raw = value[field];
    const present = Object.prototype.hasOwnProperty.call(value, field);
    const empty =
      raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
    if (schema.required.includes(field) && empty) {
      issues.push({ field, code: "required" });
      continue;
    }
    if (!present || empty) continue;
    if (Array.isArray(prop.enum) && prop.enum.length > 0) {
      if (!prop.enum.some((option) => option === raw)) {
        issues.push({ field, code: "enum" });
      }
      continue;
    }
    if (!typeMatches(prop, raw)) {
      issues.push({ field, code: "type", expected: prop.type ?? "unknown" });
    }
  }
  return issues;
}

/** 表单序列化为可提交的参数对象：空字符串字段剔除，数字字段尝试转换。 */
export function serializeFormValues(
  schema: ParsedSchema,
  values: Record<string, unknown>,
): { value: Record<string, unknown>; issues: ValidationIssue[] } {
  const output: Record<string, unknown> = {};
  const issues: ValidationIssue[] = [];
  for (const [field, prop] of Object.entries(schema.properties)) {
    const raw = values[field];
    const type = fieldType(prop);
    const empty = raw === undefined || raw === null || raw === "";
    if (schema.required.includes(field) && empty) {
      issues.push({ field, code: "required" });
      continue;
    }
    if (empty) continue;

    if (type === "number") {
      const numeric = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(numeric)) {
        issues.push({ field, code: "number" });
        continue;
      }
      output[field] = numeric;
      continue;
    }
    if (type === "array" || type === "object") {
      // 复合类型在表单里以 JSON 文本编辑。
      if (typeof raw === "string") {
        const parsed = parseArgsJson(raw);
        if (!parsed.ok) {
          issues.push({ field, code: "invalidJson" });
          continue;
        }
        output[field] = parsed.value;
      } else {
        output[field] = raw;
      }
      continue;
    }
    output[field] = raw;
  }
  return { value: output, issues };
}
