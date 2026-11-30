//! 文件资源管理器：完整多级目录树。
//!
//! - 列表数据只走 `capabilitySkillFiles` 契约接口，按目录分页/按需加载；
//!   不截断前 60 个文件，大目录通过「加载更多」继续翻页。
//! - 展开/折叠、面包屑、文件名搜索、类型过滤、类型图标、大小与修改时间；
//! - 键盘导航：↑↓ 移动选择，Enter 展开/打开，Backspace 返回上级，Esc 收起当前目录。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Folder } from "lucide-react";
import { capabilitySkillFiles } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { formatSize } from "../../../lib/filesWorkspace/fileMeta";
import type {
  SkillFileCategory,
  SkillFileNode,
} from "../../../lib/contracts/models/capability-workspace";
import { fileVisual } from "../../files/preview/fileVisuals";
import { SearchField, Select } from "../../ui";
import { FILE_CATEGORIES, formatModifiedAt } from "./types";

const PAGE_SIZE = 50;

interface SkillFileTreeProps {
  installationId: string;
  selectedPath: string | null;
  onSelectFile: (node: SkillFileNode) => void;
}

interface DirPaging {
  offset: number;
  hasMore: boolean;
  total: number;
}

function dirOf(relativePath: string): string {
  const index = relativePath.lastIndexOf("/");
  return index < 0 ? "" : relativePath.slice(0, index);
}

export default function SkillFileTree({
  installationId,
  selectedPath,
  onSelectFile,
}: SkillFileTreeProps) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [currentDir, setCurrentDir] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SkillFileCategory | "">("");
  const [children, setChildren] = useState<Record<string, SkillFileNode[]>>({});
  const [paging, setPaging] = useState<Record<string, DirPaging>>({});
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const childrenRef = useRef<Record<string, SkillFileNode[]>>({});
  const generationRef = useRef(0);

  const loadDir = useCallback(
    async (dir: string, append: boolean) => {
      const generation = generationRef.current;
      setLoadingDirs((prev) => new Set(prev).add(dir));
      try {
        const page = await capabilitySkillFiles({
          installationId,
          relativeDir: dir,
          offset: append ? childrenRef.current[dir]?.length ?? 0 : 0,
          limit: PAGE_SIZE,
          query: query || undefined,
          category: category || undefined,
        });
        if (generation !== generationRef.current) return;
        setChildren((prev) => {
          const existing = append ? prev[dir] ?? [] : [];
          const merged = [...existing, ...page.nodes];
          const next = { ...prev, [dir]: merged };
          childrenRef.current = next;
          return next;
        });
        setPaging((prev) => ({
          ...prev,
          [dir]: { offset: page.offset, hasMore: page.hasMore, total: page.total },
        }));
      } catch {
        setChildren((prev) => {
          if (prev[dir]) return prev;
          const next = { ...prev, [dir]: [] };
          childrenRef.current = next;
          return next;
        });
      } finally {
        if (generation === generationRef.current) {
          setLoadingDirs((prev) => {
            const next = new Set(prev);
            next.delete(dir);
            return next;
          });
        }
      }
    },
    [installationId, query, category],
  );

  // 安装实例 / 搜索 / 类型过滤变化时重新加载根目录。
  useEffect(() => {
    generationRef.current += 1;
    childrenRef.current = {};
    setChildren({});
    setPaging({});
    setExpanded(new Set());
    setCurrentDir("");
    void loadDir("", false);
  }, [installationId, query, category, loadDir]);

  const toggleDir = useCallback(
    (node: SkillFileNode) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(node.relativePath)) next.delete(node.relativePath);
        else next.add(node.relativePath);
        return next;
      });
      setCurrentDir(node.relativePath);
      const loaded = (childrenRef.current[node.relativePath] ?? []).length > 0;
      if (!loaded) void loadDir(node.relativePath, false);
    },
    [loadDir],
  );

  const breadcrumb = useMemo(() => {
    if (!currentDir) return [];
    return currentDir.split("/").filter(Boolean).map((segment, index, segments) => ({
      label: segment,
      path: segments.slice(0, index + 1).join("/"),
    }));
  }, [currentDir]);

  // 扁平化可见节点，用于键盘导航。
  const visibleNodes = useMemo(() => {
    const out: SkillFileNode[] = [];
    const walk = (dir: string) => {
      for (const node of children[dir] ?? []) {
        out.push(node);
        if (node.isDir && expanded.has(node.relativePath)) {
          walk(node.relativePath);
        }
      }
    };
    walk("");
    return out;
  }, [children, expanded]);

  const focusIndex = focusedPath
    ? visibleNodes.findIndex((node) => node.relativePath === focusedPath)
    : -1;

  const moveFocus = useCallback(
    (delta: number) => {
      if (visibleNodes.length === 0) return;
      const next =
        focusIndex < 0 ? 0 : Math.min(Math.max(focusIndex + delta, 0), visibleNodes.length - 1);
      setFocusedPath(visibleNodes[next].relativePath);
    },
    [visibleNodes, focusIndex],
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const node = visibleNodes[focusIndex];
      if (!node) return;
      if (node.isDir) toggleDir(node);
      else onSelectFile(node);
    } else if (event.key === "Backspace") {
      event.preventDefault();
      setCurrentDir(dirOf(currentDir));
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (focusedPath) {
        setExpanded((prev) => {
          const next = new Set(prev);
          next.delete(focusedPath);
          return next;
        });
      }
    }
  };

  const renderNode = (node: SkillFileNode, depth: number) => {
    const visual = fileVisual({ name: node.name, category: node.category });
    const Icon = node.isDir ? Folder : visual.Icon;
    const isExpanded = expanded.has(node.relativePath);
    const isFocused = focusedPath === node.relativePath;
    return (
      <div key={node.relativePath}>
        <div
          className={`sk-tree-row${isFocused ? " focused" : ""}${
            selectedPath === node.relativePath ? " active" : ""
          }`}
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          role="treeitem"
          aria-expanded={node.isDir ? isExpanded : undefined}
          tabIndex={-1}
          onClick={() => {
            setFocusedPath(node.relativePath);
            if (node.isDir) toggleDir(node);
            else onSelectFile(node);
          }}
        >
          {node.isDir ? (
            <ChevronRight size={12} className={`sk-tree-chevron${isExpanded ? " open" : ""}`} />
          ) : (
            <span className="sk-tree-chevron-placeholder" />
          )}
          <Icon size={13} className="sk-tree-icon" />
          <span className="sk-tree-name" data-tip={node.relativePath}>{node.name}</span>
          <span className="sk-tree-meta">
            {formatSize(node.sizeBytes)} · {formatModifiedAt(node.modifiedAt)}
          </span>
        </div>
        {node.isDir && isExpanded ? (
          <div role="group">
            {(children[node.relativePath] ?? []).map((child) => renderNode(child, depth + 1))}
            {paging[node.relativePath]?.hasMore ? (
              <button
                type="button"
                className="sk-tree-more"
                onClick={() => void loadDir(node.relativePath, true)}
              >
                {t("cap.skill.loadMore", {
                  shown: children[node.relativePath]?.length ?? 0,
                  total: paging[node.relativePath].total,
                })}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="sk-tree">
      <div className="sk-tree-toolbar">
        <SearchField
          value={query}
          onChange={setQuery}
          ariaLabel={t("cap.skill.fileSearch")}
          placeholder={t("cap.skill.fileSearch")}
          size="compact"
        />
        <Select
          value={category}
          ariaLabel={t("cap.skill.categoryFilter")}
          size="sm"
          options={[
            { value: "", label: t("common.all") },
            ...FILE_CATEGORIES.map((item) => ({
              value: item,
              label: t(`cap.skill.category.${item}` as "cap.skill.category.manifest"),
            })),
          ]}
          onChange={(value) => setCategory(value as SkillFileCategory | "")}
        />
      </div>
      <div className="sk-tree-breadcrumb" aria-label={t("cap.skill.breadcrumbRoot")}>
        <button type="button" className="sk-tree-crumb" onClick={() => setCurrentDir("")}>
          {t("cap.skill.breadcrumbRoot")}
        </button>
        {breadcrumb.map((segment) => (
          <span key={segment.path} className="sk-tree-crumb-chain">
            <ChevronRight size={11} aria-hidden="true" />
            <button
              type="button"
              className="sk-tree-crumb"
              onClick={() => setCurrentDir(segment.path)}
            >
              {segment.label}
            </button>
          </span>
        ))}
      </div>
      <div className="sk-tree-body" role="tree" onKeyDown={onKeyDown}>
        {(children[""] ?? []).length === 0 && !loadingDirs.has("") ? (
          <p className="sk-tree-empty">{t("cap.skill.treeEmpty")}</p>
        ) : null}
        {(children[""] ?? []).map((node) => renderNode(node, 0))}
        {paging[""]?.hasMore ? (
          <button
            type="button"
            className="sk-tree-more"
            onClick={() => void loadDir("", true)}
          >
            {t("cap.skill.loadMore", {
              shown: children[""]?.length ?? 0,
              total: paging[""].total,
            })}
          </button>
        ) : null}
      </div>
    </div>
  );
}
