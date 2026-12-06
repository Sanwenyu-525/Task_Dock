//! 重型目录卡片只消费真实场景截图；源/场景指纹不符时不回退手绘或挂载业务宿主。
import type { BuiltinComponentMeta } from "../../../lib/componentLibrary/manifestTypes";
import { BUILTIN_CATALOG } from "../../../lib/componentLibrary/builtinCatalog.generated";
import { BUSINESS_THUMBNAIL_CACHE } from "./thumbnailCache.generated";

export const BUSINESS_THUMBNAIL_IDS = BUILTIN_CATALOG.meta.thumbnailComponents ?? [];

export const thumbnailFingerprint = (sourceHash: string, scenarioId: string) => `${sourceHash}:${scenarioId}`;

export function businessThumbnail(component: BuiltinComponentMeta, scenarioId: string, theme: "light" | "dark") {
  const cached = BUSINESS_THUMBNAIL_CACHE[component.id];
  if (!cached || cached.fingerprint !== thumbnailFingerprint(BUILTIN_CATALOG.meta.sourceHash, scenarioId)) return null;
  return cached[theme];
}
