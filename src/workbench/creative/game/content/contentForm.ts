import {
  GAME_CONTENT_FIELD_GROUPS,
  type GameContentObjectType,
  type GameContentLifecycle,
  type GameContentDesignStatus,
  type GameContentImplementationStatus,
  type GameContentVerificationStatus,
  type GameContentFields,
  type GameContentParameterDraft,
  type GameContentObject,
  type GameContentDetail,
} from "../types";

export interface ContentForm {
  mode: "create" | "edit";
  id?: string;
  objectType: GameContentObjectType;
  name: string;
  slug: string;
  summary: string;
  parentObjectId: string;
  lifecycleStatus: GameContentLifecycle;
  designStatus: GameContentDesignStatus;
  implementationStatus: GameContentImplementationStatus;
  verificationStatus: GameContentVerificationStatus;
  sortOrder: string;
  revision?: number;
  fields: Partial<GameContentFields>;
  parameterRows: GameContentParameterDraft[];
}

export function emptyForm(
  objectType: GameContentObjectType = "system",
): ContentForm {
  return {
    mode: "create",
    objectType,
    name: "",
    slug: "",
    summary: "",
    parentObjectId: "",
    lifecycleStatus: "draft",
    designStatus: "draft",
    implementationStatus: "not_started",
    verificationStatus: "not_tested",
    sortOrder: "0",
    fields: {},
    parameterRows: [],
  };
}

/** 保存只提交本类型的字段：后端按类型白名单校验，详情接口会带出全部字段（含空串）。 */
export function pickTypeFields(form: ContentForm): Partial<GameContentFields> {
  const allowed = new Set(
    GAME_CONTENT_FIELD_GROUPS[form.objectType].map((group) => group.key),
  );
  const picked: Partial<GameContentFields> = {};
  for (const [key, value] of Object.entries(form.fields)) {
    if (!allowed.has(key as keyof GameContentFields)) continue;
    picked[key as keyof GameContentFields] = value ?? "";
  }
  return picked;
}

export function formFromObject(
  object: GameContentObject,
  parameters: GameContentDetail["parameters"] = [],
): ContentForm {
  return {
    mode: "edit",
    id: object.id,
    objectType: object.objectType,
    name: object.name,
    slug: object.slug,
    summary: object.summary,
    parentObjectId: object.parentObjectId ?? "",
    lifecycleStatus: object.lifecycleStatus,
    designStatus: object.designStatus,
    implementationStatus: object.implementationStatus,
    verificationStatus: object.verificationStatus,
    sortOrder: String(object.sortOrder),
    revision: object.revision,
    fields: { ...object.fields },
    parameterRows: parameters.map((row) => ({
      key: row.key,
      displayName: row.displayName,
      valueType: row.valueType,
      unit: row.unit,
      defaultValue: row.defaultValue,
      minValue: row.minValue,
      maxValue: row.maxValue,
      formula: row.formula,
      designReason: row.designReason,
      verificationCriteria: row.verificationCriteria,
    })),
  };
}
