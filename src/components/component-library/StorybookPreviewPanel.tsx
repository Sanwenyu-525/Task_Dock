//! 用户已有 Storybook 的连接面板。
//!
//! 用户显式输入地址并点击连接后，才由后端读取本机 index.json；Story 在独立
//! 窗口打开，不继承主窗口 Tauri 权限。断开只关闭窗口并清配置，扫描索引不变。

import { useMemo, useState } from "react";
import { ExternalLink, Link2, Link2Off } from "lucide-react";

import StatusBadge from "../ui/StatusBadge";
import SearchField from "../ui/SearchField";
import {
  clearStorybookConnection,
  closeStorybookPreview,
  loadStorybookConnection,
  matchStoriesForComponent,
  openStorybookStory,
  probeStorybook,
  saveStorybookConnection,
  type StorybookConnection,
  type StorybookMatch,
} from "../../lib/componentLibrary/storybook";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function StorybookPreviewPanel({
  sourceId,
  componentName,
  modulePath,
}: {
  sourceId: string;
  componentName: string;
  modulePath: string;
}) {
  const [connection, setConnection] = useState<StorybookConnection | null>(() =>
    loadStorybookConnection(sourceId),
  );
  const [baseUrl, setBaseUrl] = useState(() => connection?.baseUrl ?? "http://localhost:6006");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const matches = useMemo(
    () => (connection ? matchStoriesForComponent(connection, componentName, modulePath) : []),
    [connection, componentName, modulePath],
  );

  const otherStories = useMemo<StorybookMatch[]>(() => {
    if (!connection) return [];
    const needle = query.trim().toLowerCase();
    return connection.stories
      .filter((story) => !matches.some((match) => match.id === story.id))
      .filter((story) => {
        if (!needle) return true;
        return (
          story.title.toLowerCase().includes(needle) ||
          story.name.toLowerCase().includes(needle) ||
          story.id.toLowerCase().includes(needle) ||
          story.importPath.toLowerCase().includes(needle)
        );
      })
      .slice(0, 30)
      .map((story) => ({ ...story, reason: "全部 Story" }));
  }, [connection, matches, query]);

  async function connect() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const index = await probeStorybook(baseUrl.trim());
      const saved = saveStorybookConnection(sourceId, index);
      setConnection(saved);
      setBaseUrl(saved.baseUrl);
      setNotice(`已连接：读取到 ${saved.storyCount} 个 Story。`);
    } catch (nextError) {
      setError(`连接失败：${errorMessage(nextError)}`);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setError(null);
    setNotice(null);
    try {
      await closeStorybookPreview();
    } catch {
      // 窗口可能已被用户手动关闭；断开配置才是关键。
    }
    clearStorybookConnection(sourceId);
    setConnection(null);
    setNotice("已断开预览并清除本机连接配置；扫描索引与 Props 保持不变。");
  }

  async function open(story: StorybookMatch) {
    if (!connection) return;
    setError(null);
    setNotice(null);
    try {
      await openStorybookStory({
        baseUrl: connection.baseUrl,
        storyId: story.id,
        title: `${story.title} / ${story.name}`,
      });
      setNotice(`已在隔离窗口打开：${story.title} / ${story.name}。`);
    } catch (nextError) {
      setError(`打开失败：${errorMessage(nextError)}`);
    }
  }

  return (
    <section className="cl-storybook" aria-label="Storybook 预览连接">
      <header className="cl-section-head">
        <div>
          <h4>Storybook 预览</h4>
          <p className="cl-preview-sub">
            仅读取本机 index.json；不启动项目、不执行 npm 脚本；Story 在独立窗口打开
          </p>
        </div>
        {connection ? (
          <StatusBadge tone="success" size="sm">
            已连接 · {connection.storyCount} Story
          </StatusBadge>
        ) : (
          <StatusBadge tone="neutral" size="sm">
            未连接
          </StatusBadge>
        )}
      </header>

      <div className="cl-storybook-connect">
        <input
          className="cl-input cl-storybook-url"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
          aria-label="Storybook 地址"
          placeholder="http://localhost:6006"
          spellCheck={false}
          disabled={busy}
        />
        <button type="button" className="btn sm" onClick={() => void connect()} disabled={busy}>
          <Link2 size={14} aria-hidden="true" />
          {busy ? "连接中…" : connection ? "重新连接" : "连接"}
        </button>
        {connection ? (
          <button type="button" className="btn sm cl-ghost" onClick={() => void disconnect()} disabled={busy}>
            <Link2Off size={14} aria-hidden="true" />
            断开预览
          </button>
        ) : null}
      </div>
      <p className="cl-storybook-security">
        只接受 localhost / 127.0.0.1 / [::1]；不会把外部页面嵌入主窗口，预览窗口没有 Tauri IPC。
      </p>

      {error ? (
        <p className="cl-storybook-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="cl-storybook-notice" role="status">
          {notice}
        </p>
      ) : null}

      {connection ? (
        <>
          <div className="cl-storybook-matches">
            <h5>与 {componentName} 关联的 Story</h5>
            {matches.length === 0 ? (
              <p className="cl-muted">
                没有从 title / name / importPath 匹配到该组件；可从下方全部 Story 中手动选择。
              </p>
            ) : (
              <ul>
                {matches.map((story) => (
                  <StoryRow key={story.id} story={story} onOpen={() => void open(story)} />
                ))}
              </ul>
            )}
          </div>

          <details className="cl-storybook-all">
            <summary>
              全部 Story（{connection.storyCount}）· 搜索 ID / 标题 / 路径
            </summary>
            <div className="cl-storybook-search">
              <SearchField
                value={query}
                onChange={setQuery}
                placeholder="搜索 Story ID、标题或路径"
                ariaLabel="搜索 Storybook Story"
                size="compact"
              />
            </div>
            <ul>
              {otherStories.map((story) => (
                <StoryRow key={story.id} story={story} onOpen={() => void open(story)} />
              ))}
            </ul>
            {otherStories.length === 0 ? <p className="cl-muted">没有匹配的 Story。</p> : null}
          </details>
        </>
      ) : null}
    </section>
  );
}

function StoryRow({ story, onOpen }: { story: StorybookMatch; onOpen: () => void }) {
  return (
    <li className="cl-storybook-row">
      <span className="cl-storybook-story">
        <strong>
          {story.title} / {story.name}
        </strong>
        <code>{story.id}</code>
        <span className="cl-muted">{story.reason}</span>
      </span>
      <button type="button" className="btn sm cl-ghost" onClick={onOpen}>
        <ExternalLink size={14} aria-hidden="true" />
        打开
      </button>
    </li>
  );
}
