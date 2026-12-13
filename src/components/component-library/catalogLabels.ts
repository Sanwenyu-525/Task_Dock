import { t, type MessageKey } from "../../i18n";
import type { CatalogAsset } from "./catalogModel";

export function statusKey(prefix: string, value: string): MessageKey {
  return `${prefix}.${value}` as MessageKey;
}

export function typeLabel(asset: CatalogAsset): string {
  return asset.style ? t("cl.asset.styleHint") : t(statusKey("cl.asset.type", asset.assetType));
}

export function previewLabel(asset: CatalogAsset): string {
  return t(statusKey("cl.asset.preview", asset.previewCapability));
}

