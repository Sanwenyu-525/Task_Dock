//! Resources Tab：只展示 Server 声明的资源清单。
//!
//! 当前版本未实现 Resource 读取：明确标注能力状态，提供 URI 复制，不伪造内容预览。

import { useState } from "react";
import { Check, Copy, FileWarning } from "lucide-react";
import type { McpResourceInfo } from "../../../lib/bridge";
import { copyText } from "../../../lib/clipboard";
import { useLocale } from "../../../hooks/useLocale";

interface McpResourcesTabProps {
  resources: McpResourceInfo[];
}

export default function McpResourcesTab({ resources }: McpResourcesTabProps) {
  const { t } = useLocale();
  const [copiedUri, setCopiedUri] = useState<string | null>(null);

  async function copyUri(uri: string) {
    const ok = await copyText(uri);
    if (ok) {
      setCopiedUri(uri);
      window.setTimeout(() => setCopiedUri((current) => (current === uri ? null : current)), 1500);
    }
  }

  return (
    <div className="mcp-readonly-tab">
      <div className="cap-warning" role="status">
        <FileWarning size={13} aria-hidden="true" />
        <div>
          <strong>{t("cap.mcp.resources.unsupported")}</strong>
          <p className="cap-muted">{t("cap.mcp.resources.unsupportedHint")}</p>
        </div>
      </div>

      {resources.length === 0 ? (
        <p className="cap-muted">{t("cap.mcp.noResources")}</p>
      ) : (
        <div className="cap-sources">
          {resources.map((resource) => (
            <div key={resource.uri} className="cap-source">
              <span className="cap-list-title cap-ellipsis">
                {resource.name || resource.uri}
              </span>
              <span className="cap-muted cap-ellipsis">{resource.uri}</span>
              {resource.description ? (
                <span className="cap-muted">{resource.description}</span>
              ) : null}
              <span className="cap-inline">
                <span className="cap-muted">{resource.mimeType || "—"}</span>
                <button type="button" className="btn sm" onClick={() => void copyUri(resource.uri)}>
                  {copiedUri === resource.uri ? <Check size={12} /> : <Copy size={12} />}
                  {t("cap.mcp.copyUri")}
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
