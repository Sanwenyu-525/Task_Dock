//! Prompts Tab：只展示 Server 声明的提示词清单。
//!
//! 当前版本未实现 Prompt 获取/预览：明确标注能力状态，提供名称复制，不伪造参数或正文。

import { useState } from "react";
import { Check, Copy, MessageSquareWarning } from "lucide-react";
import type { McpPromptInfo } from "../../../lib/bridge";
import { copyText } from "../../../lib/clipboard";
import { useLocale } from "../../../hooks/useLocale";
import { prettyJson } from "./format";

interface McpPromptsTabProps {
  prompts: McpPromptInfo[];
}

export default function McpPromptsTab({ prompts }: McpPromptsTabProps) {
  const { t } = useLocale();
  const [copiedName, setCopiedName] = useState<string | null>(null);

  async function copyName(name: string) {
    const ok = await copyText(name);
    if (ok) {
      setCopiedName(name);
      window.setTimeout(() => setCopiedName((current) => (current === name ? null : current)), 1500);
    }
  }

  return (
    <div className="mcp-readonly-tab">
      <div className="cap-warning" role="status">
        <MessageSquareWarning size={13} aria-hidden="true" />
        <div>
          <strong>{t("cap.mcp.prompts.unsupported")}</strong>
          <p className="cap-muted">{t("cap.mcp.prompts.unsupportedHint")}</p>
        </div>
      </div>

      {prompts.length === 0 ? (
        <p className="cap-muted">{t("cap.mcp.noPrompts")}</p>
      ) : (
        <div className="cap-sources">
          {prompts.map((prompt) => (
            <div key={prompt.name} className="cap-source">
              <span className="cap-list-title cap-ellipsis">{prompt.name}</span>
              {prompt.description ? (
                <span className="cap-muted">{prompt.description}</span>
              ) : null}
              {prompt.arguments ? (
                <pre className="cap-content">{prettyJson(prompt.arguments)}</pre>
              ) : null}
              <span className="cap-inline">
                <button type="button" className="btn sm" onClick={() => void copyName(prompt.name)}>
                  {copiedName === prompt.name ? <Check size={12} /> : <Copy size={12} />}
                  {t("cap.mcp.copyName")}
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
