//! 自 AgentPanel.tsx 原样拆出的子组件：EndpointInfo。

import { useState } from "react";
import { Copy, AlertTriangle, Eye, EyeOff } from "lucide-react";
import { copyText } from "../../../lib/clipboard";

export function EndpointInfo({
  port,
  token,
  showToast,
}: {
  port: number;
  token: string;
  showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  return (
    <div className="endpoint-info">
      <div>
        <span className="endpoint-label">HTTP 端点</span>
        <code>POST http://127.0.0.1:{port}/api/v1/events</code>
      </div>
      <div>
        <span className="endpoint-label">鉴权</span>
        <code className="token-code">
          Authorization: Bearer {revealed ? token : `${token.slice(0, 4)}${"•".repeat(Math.max(6, Math.min(20, token.length - 4)))}`}
        </code>
        <button
          className="icon-btn sm"
          data-tip={revealed ? "隐藏令牌" : "显示令牌"}
          aria-label={revealed ? "隐藏令牌" : "显示令牌"}
          onClick={() => setRevealed((v) => !v)}
        >
          {revealed ? <EyeOff size={11} /> : <Eye size={11} />}
        </button>
        <button
          className="icon-btn sm"
          data-tip="复制完整令牌"
          aria-label="复制完整令牌"
          onClick={async () => {
            const ok = await copyText(token);
            showToast(ok ? "令牌已复制" : "复制失败，请手动选择", { kind: ok ? "success" : "error" });
          }}
        >
          <Copy size={11} />
        </button>
      </div>
      <div>
        <span className="endpoint-label">文件投递</span>
        <code>%APPDATA%\com.taskdock.desktop\agent-inbox\*.json</code>
      </div>
      <div className="endpoint-hint">
        <AlertTriangle size={11} /> 仅绑定回环地址；事件 JSON：source_id / session_id / run_id? /
        state(running|waiting|completed|failed) / transport?
      </div>
    </div>
  );
}
