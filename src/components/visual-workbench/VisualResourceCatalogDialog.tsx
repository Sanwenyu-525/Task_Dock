import { useEffect, useRef, useState } from "react";
import { BookOpen, FileCode2, LayoutTemplate, Package, Palette, Search } from "lucide-react";
import { Dialog, InlineDisclosure } from "../ui";
import {
  collabVisualResourceGet,
  collabVisualResourcesList,
  type VisualResource,
  type VisualResourceSummary,
} from "../../lib/collabResources";
import type { VisualDocument } from "../../lib/collab";
import VisualResourcePreview, { canApplyVisualStyle } from "./VisualResourcePreview";
import { errorMessage } from "../../lib/errors";

const categories = [
  ["template", "模板库", LayoutTemplate],
  ["style_preset", "样式库", Palette],
  ["prompt_recipe", "提示词配方", FileCode2],
  ["component_pack", "组件包", Package],
] as const;

type CatalogKind = (typeof categories)[number][0];
type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

export default function VisualResourceCatalogDialog({
  onClose,
  onCreate,
  activeDocument,
  onApplyStyle,
}: {
  onClose: () => void;
  activeDocument?: VisualDocument | null;
  onApplyStyle?: (resource: VisualResourceSummary) => Promise<void>;
  onCreate?: (resource: VisualResourceSummary, title: string) => Promise<void>;
}) {
  const creatingRef = useRef(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<CatalogKind>("template");
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);
  const [list, setList] = useState<Load<VisualResourceSummary[]>>({ status: "loading" });
  const [selected, setSelected] = useState<VisualResourceSummary | null>(null);
  const [detail, setDetail] = useState<Load<VisualResource>>({ status: "loading" });

  useEffect(() => {
    let current = true;
    void collabVisualResourcesList({ kind, scope: "builtin" }).then(
      (data) => { if (current) setList({ status: "ready", data }); },
      (error) => { if (current) setList({ status: "error", message: errorMessage(error) }); },
    );
    return () => { current = false; };
  }, [kind, reload]);

  useEffect(() => {
    if (!selected) return;
    let current = true;
    void collabVisualResourceGet(selected.id, selected.version).then(
      (data) => { if (current) setDetail({ status: "ready", data }); },
      (error) => { if (current) setDetail({ status: "error", message: errorMessage(error) }); },
    );
    return () => { current = false; };
  }, [selected]);

  const needle = query.trim().toLowerCase();
  const items = list.status === "ready" ? list.data.filter((item) =>
    [item.id, item.name, item.description, ...item.tags].some((text) => text.toLowerCase().includes(needle)),
  ) : [];
  const setCategory = (next: CatalogKind) => {
    if (next === kind) return;
    setKind(next);
    setSelected(null);
    setCreateError("");
    setTitle("");
    setList({ status: "loading" });
  };

  const create = async () => {
    if (!onCreate || detail.status !== "ready" || detail.data.kind !== "template" ||
      detail.data.status !== "active" || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateError("");
    try {
      await onCreate(detail.data, title.trim());
    } catch (error) {
      setCreateError(errorMessage(error));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const applyStyle = async () => {
    if (!onApplyStyle || detail.status !== "ready" || !canApplyVisualStyle(detail.data, activeDocument) ||
      creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateError("");
    try {
      await onApplyStyle(detail.data);
    } catch (error) {
      setCreateError(errorMessage(error));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  return (
    <Dialog open onClose={() => { if (!creatingRef.current) onClose(); }}
      title="可视化资源库" size="lg" dismissOnScrim={!creating}>
      <div className="vwb-catalog vwb-catalog-browser">
        <div className="vwb-catalog-intro">
          <p>从内置模板开始，也可以浏览样式和提示词配方。</p>
          <span className="vwb-chip">版本固定</span>
        </div>
        <div className="vwb-catalog-toolbar">
        <div className="vwb-catalog-filters" role="group" aria-label="资源类型">
          {categories.map(([id, label, Icon]) => (
            <button key={id} type="button" className={kind === id ? "btn small" : "btn ghost small"}
              aria-pressed={kind === id} disabled={creating} onClick={() => setCategory(id)}>
              <Icon size={15} aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
          <label className="vwb-catalog-search">
            <Search size={15} aria-hidden="true" />
            <input className="input" aria-label="搜索资源" placeholder="搜索名称、ID 或标签" value={query}
              onChange={(event) => setQuery(event.target.value)} />
          </label>
        </div>
        <div className="vwb-catalog-split">
        <div className="vwb-catalog-results">
        {list.status === "loading" && <p role="status">正在读取资源…</p>}
        {list.status === "error" && (
          <div role="alert">
            <p>无法读取资源：{list.message}</p>
            <button className="btn small" onClick={() => {
              setList({ status: "loading" });
              setReload((value) => value + 1);
            }}>重试</button>
          </div>
        )}
        {list.status === "ready" && !items.length && <p role="status">{kind === "component_pack" && !list.data.length ? "目前未提供组件包。" : "没有匹配的资源。"}</p>}
        <div className="vwb-doc-list">
          {list.status === "ready" && items.length > 0 && <span className="vwb-muted">{items.length} 项资源</span>}
          {items.map((item) => (
            <button key={item.id} type="button"
              className={selected?.id === item.id ? "vwb-doc is-selected" : "vwb-doc"}
              aria-pressed={selected?.id === item.id}
              disabled={creating}
              onClick={() => {
                if (selected?.id === item.id) return;
                setDetail({ status: "loading" });
                setCreateError("");
                setTitle("");
                setSelected(item);
              }}>
              <span className="vwb-catalog-item-head">
                <span className="vwb-doc-title">{item.name}</span>
                <span className="vwb-chip">v{item.version}</span>
              </span>
              <span className="vwb-doc-meta">{item.description}</span>
            </button>
          ))}
        </div>
        </div>
        {selected ? <section className="vwb-catalog-detail" aria-label="资源详情">
          <div className="vwb-catalog-item-head"><h3>{selected.name}</h3><span className="vwb-chip">v{selected.version}</span></div>
          <p>{selected.description}</p>
          <p className="vwb-catalog-id">ID：{selected.id}</p>
          {detail.status === "loading" && <p role="status">正在读取版本内容…</p>}
          {detail.status === "error" && <p role="alert">无法读取该版本：{detail.message}</p>}
          {detail.status === "ready" && <>
            <VisualResourcePreview key={detail.data.id + detail.data.version} resource={detail.data} doc={activeDocument} />
            {detail.data.kind === "style_preset" && (
              <div className="vwb-catalog-create">
                {onApplyStyle && canApplyVisualStyle(detail.data, activeDocument) ? <>
                  <p className="vwb-muted">应用到「{activeDocument?.title}」，将生成新版本。</p>
                  {createError && <p role="alert">应用样式失败：{createError}</p>}
                  <button type="button" className="btn primary small" disabled={creating} onClick={() => void applyStyle()}>
                    {creating ? "正在应用…" : "应用此版本样式"}
                  </button>
                </> : <p className="vwb-muted">选择可编辑且兼容的图表后，才能应用此样式。</p>}
              </div>
            )}
            <InlineDisclosure key={`${detail.data.id}:${detail.data.version}`} title="查看资源内容（JSON）">
              <p className="vwb-catalog-id">SHA-256：<code>{detail.data.contentSha256}</code></p>
              <pre>{JSON.stringify(detail.data.content, null, 2)}</pre>
            </InlineDisclosure>
            {onCreate && detail.data.kind === "template" && detail.data.status === "active" && (
              <form className="vwb-catalog-create" onSubmit={(event) => { event.preventDefault(); void create(); }}>
                <label>新画布名称
                  <input className="input" value={title} disabled={creating} maxLength={200}
                    placeholder={detail.data.name}
                    onChange={(event) => setTitle(event.target.value)} />
                </label>
                {createError && <p role="alert">创建画布失败：{createError}</p>}
                <p className="vwb-muted">新画布不会覆盖现有内容。</p>
                <button className="btn primary small" type="submit" disabled={creating}>
                  {creating ? "正在创建…" : "使用此版本创建画布"}
                </button>
              </form>
            )}
          </>}
        </section> : <div className="vwb-catalog-detail vwb-catalog-placeholder">
          <BookOpen size={25} aria-hidden="true" />
          <strong>选择一项资源</strong>
          <p>查看简介、固定版本与结构化内容。</p>
        </div>}
        </div>
      </div>
    </Dialog>
  );
}
