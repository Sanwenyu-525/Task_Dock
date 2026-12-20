//! 自 VaultPanel.tsx 原样拆出的子组件：GeneratorTab。

import { useState } from "react";
import { ClipboardCopy, RefreshCw } from "lucide-react";
import { Switch } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { vaultApi, VaultStrength } from "../../../lib/vault";

export function GeneratorTab({ onNotice }: { onNotice: (message: string) => void }) {
  const [length, setLength] = useState(20);
  const [upper, setUpper] = useState(true);
  const [lower, setLower] = useState(true);
  const [digit, setDigit] = useState(true);
  const [symbol, setSymbol] = useState(true);
  const [excludeAmbiguous, setExcludeAmbiguous] = useState(true);
  const [result, setResult] = useState<{ password: string; entropyBits: number } | null>(null);
  const [strength, setStrength] = useState<VaultStrength | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    setError(null);
    try {
      const generated = await vaultApi.generatePassword({
        length,
        upper,
        lower,
        digit,
        symbol,
        excludeAmbiguous,
      });
      setResult(generated);
      setStrength(await vaultApi.evaluateStrength(generated.password));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="vault-form">
      <h3>密码生成器</h3>
      <div className="vault-settings-grid">
        <label className="vault-label">
          长度（8–64）
          <input
            className="input"
            type="number"
            min={8}
            max={64}
            value={length}
            onChange={(event) => setLength(Number(event.target.value))}
          />
        </label>
        <div className="vault-check">
          <Switch checked={upper} onChange={setUpper} label="大写字母" />
        </div>
        <div className="vault-check">
          <Switch checked={lower} onChange={setLower} label="小写字母" />
        </div>
        <div className="vault-check">
          <Switch checked={digit} onChange={setDigit} label="数字" />
        </div>
        <div className="vault-check">
          <Switch checked={symbol} onChange={setSymbol} label="特殊符号" />
        </div>
        <div className="vault-check">
          <Switch
            checked={excludeAmbiguous}
            onChange={setExcludeAmbiguous}
            label="排除易混淆字符（0/O、1/l/I）"
          />
        </div>
      </div>
      {error ? <div className="vault-error">{error}</div> : null}
      <button type="button" className="btn primary" onClick={() => void generate()}>
        <RefreshCw size={14} /> 生成
      </button>
      {result ? (
        <div className="vault-generated">
          <code>{result.password}</code>
          <div>
            <button
              type="button"
              className="icon-btn sm"
              aria-label="复制生成的密码"
              onClick={() => {
                void navigator.clipboard.writeText(result.password);
                onNotice("已复制生成的密码；该密码未写入保险箱");
              }}
            >
              <ClipboardCopy size={14} />
            </button>
            <span className="vault-muted">约 {result.entropyBits} bit 熵</span>
          </div>
        </div>
      ) : null}
      {strength ? (
        <div className={`vault-strength level-${strength.level}`}>
          <span>强度：{strength.level}</span>
          <span className="vault-strength-track"><i style={{ width: `${strength.score}%` }} /></span>
          <span>{strength.score}/100</span>
        </div>
      ) : null}
      <p className="vault-footnote">
        强度评分是启发式参考，不是安全保证。生成器使用操作系统 CSPRNG 与拒绝采样。
      </p>
    </div>
  );
}
