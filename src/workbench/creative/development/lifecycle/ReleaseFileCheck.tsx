import { useRef, useState } from "react";
import { Checkbox } from "../../../../components/ui";
import type { LifecycleRelease, ReleaseApproval } from "../../../../lib/developmentLifecycleDelivery";

type FileInfo = ReleaseApproval["files"][number];
export type CheckedDelivery = { approval: ReleaseApproval; recheck: () => Promise<void> };

function expectedFiles(release: LifecycleRelease) {
  const files = new Map<string, FileInfo>();
  for (const item of release.items) {
    if (!item.review) continue;
    const { artifactName: name, bytes, artifactSha256: sha256 } = item.review.artifact;
    files.set(JSON.stringify([name, bytes, sha256]), { name, bytes, sha256 });
  }
  return Array.from(files.values());
}

async function measure(file: File, expected: FileInfo[]) {
  if (file.size > 512 * 1024 * 1024 || !expected.some(item => item.name === file.name && item.bytes === file.size)) {
    throw new Error(`「${file.name}」的文件名或字节数与验收制品不一致。`);
  }
  let digest: ArrayBuffer;
  try {
    digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  } catch {
    throw new Error(`无法读取交付制品「${file.name}」，请确认文件未变更并重新选择。`);
  }
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const index = expected.findIndex(item => item.name === file.name && item.bytes === file.size && item.sha256 === sha256);
  if (index < 0) throw new Error(`「${file.name}」的 SHA-256 与验收制品不一致，请核对文件内容。`);
  return index;
}

export function ReleaseFileCheck({ release, busy, onApproval }: {
  release: LifecycleRelease; busy: boolean; onApproval: (value: CheckedDelivery | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const expected = expectedFiles(release);
  const [matches, setMatches] = useState(new Map<number, File>());
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const complete = matches.size === expected.length && matches.size > 0;
  async function choose(files: File[]) {
    if (!files.length || reading || busy) return;
    onApproval(null);
    setChecked(false);
    setReading(true);
    setError("");
    const next = complete ? new Map<number, File>() : new Map(matches);
    try {
      for (const file of files) {
        const index = await measure(file, expected);
        if (next.has(index)) throw new Error(`「${file.name}」已核对，请勿重复选择。`);
        next.set(index, file);
      }
      setMatches(next);
    } catch (cause) {
      if (complete) setMatches(new Map());
      setError(cause instanceof Error ? cause.message : "无法核对交付文件，请重新选择。");
    } finally {
      setReading(false);
    }
  }
  return <fieldset className="lifecycle-criterion release-artifact-review" disabled={busy || reading}>
    <legend>核对交付文件 · {matches.size} / {expected.length}</legend>
    <p className="lifecycle-delivery-hint">在本机核对文件名、字节数和 SHA-256。可以分次选择，文件内容不会上传。</p>
    <ul className="release-artifact-list">{expected.map((file, index) =>
      <li key={index}><strong>{file.name}</strong> · {file.bytes.toLocaleString()} 字节 · <code>{file.sha256.slice(0, 12)}…</code>
        {matches.has(index) ? " · 已匹配" : " · 待选择"}</li>)}</ul>
    <div className="lifecycle-actions">
      <input hidden ref={input} type="file" multiple aria-label="选择实际交付文件" onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        void choose(files);
      }} />
      <button className="btn small" type="button" onClick={() => input.current?.click()}>
        {reading ? "正在核对…" : complete ? "重新选择交付文件" : "选择交付文件"}
      </button>
      {!complete && !!matches.size && <button className="btn ghost small" type="button"
        onClick={() => { setMatches(new Map()); setError(""); }}>清空选择</button>}
      {error && <span role="alert">{error}</span>}
      {complete && !reading && <span role="status">全部交付文件与验收制品一致</span>}
    </div>
    <div><Checkbox label="我已核对交付文件并确认登记发布" checked={checked} disabled={!complete || busy || reading}
      onChange={value => {
        setChecked(value);
        onApproval(value ? {
          approval: { confirmed: true, files: expected },
          recheck: async () => {
            for (const [index, file] of matches) await measure(file, [expected[index]]);
          },
        } : null);
      }} /></div>
  </fieldset>;
}
