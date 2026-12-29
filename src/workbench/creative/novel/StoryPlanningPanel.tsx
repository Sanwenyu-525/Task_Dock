//! 小说「故事规划」模块：企划 / 大纲 / 进度对照 / 剧情线。
//!
//! 约束：
//! - 只读快照来自 `novel_story_planning_snapshot`，不在前端拼跨项目数据；
//! - 切项目由壳层换 key 重挂，本模块不缓存跨项目状态；
//! - 归档态只读，所有写入口置灰并说明原因；
//! - 大纲父链循环、跨项目父节点、章节弱引用都由后端事务校验，前端只做即时提示；
//! - 大纲与正文互不覆盖：节点只保存计划字段，不写 `novel_chapters.content`。

import { useEffect, useState, type ComponentType } from "react";
import { BookOpenText, ListChecks, ListTree, Route } from "lucide-react";
import { PageHeader, SectionTabs, WorkspaceState } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import { LoadError } from "./shared";
import { OutlineBriefBoard } from "./OutlineBriefBoard";
import { OutlineBriefImpact } from "./OutlineBriefImpact";
import { OutlineProgressPanel } from "./OutlineProgressPanel";
import type { OutlineProgressView } from "./outlineProgress";
import { PlotlineBoard } from "./PlotlineBoard";
import { BriefForm } from "./StoryBriefForm";
import { NovelCreativeRulesPanel } from "./NovelCreativeRulesPanel";
import type { NovelChapterSummary } from "./types";
import { useStoryPlanningData } from "./useStoryPlanningData";
import { useContinuityObjectNavigation } from "./useContinuityObjectNavigation";
import "./storyPlanning.css";
import "./storyPlanningBrief.css";
import "./storyPlanningOutline.css";

export type PlanningTab = "brief" | "outline" | "plotlines" | "progress";

const TABS: Array<{ id: PlanningTab; label: string; icon: ComponentType<{ size?: number }> }> = [
  { id: "brief", label: "企划", icon: BookOpenText },
  { id: "outline", label: "大纲", icon: ListTree },
  { id: "progress", label: "进度对照", icon: ListChecks },
  { id: "plotlines", label: "剧情线", icon: Route },
];

function StoryArchivedBanner() {
  return (
    <div className="novel-banner novel-banner-archived" role="status">
      项目已归档，故事规划只读；恢复为进行中后才能修改企划、大纲或剧情线。
    </div>
  );
}

// ── 主面板 ──────────────────────────────────────────────────────────

interface StoryPlanningPanelProps extends CreativeModuleProps {
  openManuscriptChapter?: (chapterId: string | null) => void;
  initialTab?: PlanningTab;
}

export function StoryPlanningPanel({ projectId, projectName, archived, onNotice, switchModule, openManuscriptChapter, initialTab = "brief",
  navigationRequest, onNavigationConsumed, navigateTo }: StoryPlanningPanelProps) {
  const [plotlineDirty, setPlotlineDirty] = useState(false);
  const [briefDirty, setBriefDirty] = useState(false);
  const [rulesEditing, setRulesEditing] = useState(false);
  const [outlineDirty, setOutlineDirty] = useState(false);
  const [tab, setTab] = useState<PlanningTab>(initialTab);
  const [outlineNodeId, setOutlineNodeId] = useState<string | null>(null);
  const [progressOrigin, setProgressOrigin] = useState<string | null>(null);
  const [progressReturn, setProgressReturn] = useState<{ id: string; view: OutlineProgressView } | null>(null);
  const [initialChapter, setInitialChapter] = useState<NovelChapterSummary | null>(null);
  const [sourceChapter, setSourceChapter] = useState<{ nodeId: string; chapterId: string } | null>(null);
  const [plotlineId, setPlotlineId] = useState<string | null>(null);
  const [sourcePlotline, setSourcePlotline] = useState<{ nodeId: string; plotlineId: string } | null>(null);
  const { snapshot, chapters, volumes, volumeError, pagingError, firstChapter, chapterOrderError, loading, loadError, load, refresh, readForNavigation } = useStoryPlanningData(projectId, onNotice);
  useEffect(() => {
    setTab(initialTab);
    setProgressReturn(null);
    setProgressOrigin(null);
    setBriefDirty(false);
    setRulesEditing(false);
    setPlotlineDirty(false); setOutlineDirty(false);
    setOutlineNodeId(null);
    setInitialChapter(null);
    setSourceChapter(null);
    setPlotlineId(null);
    setSourcePlotline(null);
  }, [projectId, initialTab]);
  useEffect(() => {
    if (tab !== "progress" && !progressOrigin) setProgressReturn(null);
  }, [tab, progressOrigin]);

  const firstLoadFailed = Boolean(loadError) && snapshot === null;
  const staleRefreshFailed = Boolean(loadError) && snapshot !== null;
  const tabsLocked = briefDirty || plotlineDirty || outlineDirty || rulesEditing;
  useContinuityObjectNavigation({ moduleId: "storyPlanning", projectId, navigationRequest, onNavigationConsumed, onNotice,
    ready: Boolean(snapshot) && !loading && !loadError, blocked: tabsLocked, selectedId: null,
    locate: target => {
      setProgressOrigin(null);
      setSourcePlotline(null);
      setSourceChapter(null);
      if ("progress" in target) {
        if (!navigationRequest) return null;
        setProgressReturn({ id: navigationRequest.id, view: target.progress });
        setTab("progress");
        return target.progress.rowId;
      }
      if (target.outlineNodeId) {
        const node = snapshot?.nodes.find(row => row.id === target.outlineNodeId && row.projectId === projectId);
        if (!node || (target.fromChapterId && node.targetChapterId !== target.fromChapterId)) return null;
        if (target.fromChapterId) setSourceChapter({ nodeId: node.id, chapterId: target.fromChapterId });
        setOutlineNodeId(node.id); setTab("outline"); return node.id;
      }
      if (target.plotlineId && snapshot?.plotlines.some(row => row.id === target.plotlineId && row.projectId === projectId)) {
        setPlotlineId(target.plotlineId); setTab("plotlines"); return target.plotlineId;
      }
      return null;
    },
  });
  async function openPlanningLink(nodeId: string, plotlineId: string, destination: "outline" | "plotlines",
    isCurrent: () => boolean, returning = false) {
    if (tabsLocked || !isCurrent()) return;
    const latest = await readForNavigation();
    if (!latest || !isCurrent()) return;
    if (!latest.plotlines.some(row => row.projectId === projectId && row.id === plotlineId)) {
      onNotice("info", "这条剧情线已不存在。"); return;
    }
    if (!returning && (!latest.nodes.some(row => row.projectId === projectId && row.id === nodeId) ||
      !latest.nodePlotlines.some(link => link.projectId === projectId && link.nodeId === nodeId && link.plotlineId === plotlineId))) {
      onNotice("info", "节点或关联已变化，请查看更新后的记录。"); return;
    }
    setSourcePlotline(destination === "outline" ? { plotlineId, nodeId } : null);
    if (destination === "outline") setOutlineNodeId(nodeId);
    else setPlotlineId(plotlineId);
    setProgressOrigin(null);
    setTab(destination);
  }
  const writingLabel = firstChapter && openManuscriptChapter
    ? (archived ? "查看首章" : "打开首章继续写")
    : !pagingError && chapters.length === 0 && !archived ? "开始写作" : "打开正文";

  function openWriting() {
    if (tabsLocked || loading) return;
    if (openManuscriptChapter) openManuscriptChapter(firstChapter?.id ?? null);
    else void switchModule("manuscript");
  }

  return (
    <section className="novel-planning-root novel-sp-root" aria-label="故事规划">
      {(tab !== "progress" || !snapshot) && <PageHeader
        title="故事规划"
        subtitle="在这里维护故事企划、大纲结构和剧情线。"
        testId="story-planning-header"
        primary={snapshot && tab === "brief" ? (
          <button type="button" className="novel-btn-ghost" disabled={tabsLocked || loading} onClick={openWriting}>
            <BookOpenText size={14} /> {writingLabel}
          </button>
        ) : undefined}
      />}

      {archived && <StoryArchivedBanner />}

      {firstLoadFailed ? (
        <LoadError message={loadError ?? "读取失败"} onRetry={() => void load()} />
      ) : !snapshot ? (
        <WorkspaceState kind="loading" title="正在读取故事规划…" />
      ) : (
        <>
          {staleRefreshFailed && (
            <WorkspaceState
              kind="stale-error"
              title="更新失败，正在显示上次数据"
              hint={loadError ?? undefined}
              action={
                <button type="button" className="novel-btn" onClick={() => void refresh()}>
                  重新读取
                </button>
              }
              testId="sp-stale-error"
            />
          )}
          {loading && !staleRefreshFailed && (
            <WorkspaceState kind="refreshing" density="inline" title="正在更新…" />
          )}

          <SectionTabs
            items={TABS.map((item) => ({
              id: item.id,
              label: item.label,
              icon: item.icon,
              disabled: tabsLocked && item.id !== tab,
            }))}
            activeId={tab}
            onChange={(id) => { setSourcePlotline(null); setSourceChapter(null); setProgressOrigin(null); setTab(id as PlanningTab); }}
            aria-label="故事规划子视图"
            idPrefix="sp"
          />

          <div
            id="sp-panel-brief"
            role="tabpanel"
            aria-labelledby="sp-tab-brief"
            hidden={tab !== "brief"}
          >
            <p className="novel-meta novel-sp-brief-meta">
              {tabsLocked ? "请先保存或取消未保存的故事规划修改，再进入正文。" :
                !pagingError && chapters.length === 0
                  ? (archived ? "当前还没有章节；项目已归档，恢复为进行中后可在正文创建第一章。" : "当前还没有章节；进入正文后，在章节目录中新建第一章。")
                  : chapterOrderError
                    ? `暂时无法确定首章：${chapterOrderError}`
                    : firstChapter && openManuscriptChapter
                      ? `按出版顺序打开首章：${firstChapter.title}。${archived ? "归档项目仅可查看。" : ""}`
                      : "进入正文后，在章节目录中选择要继续写的章节。"}
            </p>
            <NovelCreativeRulesPanel key={projectId} projectId={projectId} archived={archived}
              blocked={briefDirty || plotlineDirty || outlineDirty || loading} onNotice={onNotice} onEditingChange={setRulesEditing} />
            <div inert={rulesEditing}>
            <BriefForm
              key={projectId}
              projectId={projectId}
              brief={snapshot.brief}
              revision={snapshot.briefRevision}
              onDirtyChange={setBriefDirty}
              projectName={projectName}
              archived={archived}
              onSaved={refresh}
              onNotice={onNotice}
            />
            </div>
            {tab === "brief" && <OutlineBriefImpact projectId={projectId} snapshot={snapshot} blocked={tabsLocked || loading} onOpenNode={(nodeId) => {
              if (tabsLocked || loading) return;
              setOutlineNodeId(nodeId); setTab("outline");
            }} />}
          </div>
          {tab === "outline" && (
            <div id="sp-panel-outline" role="tabpanel" aria-labelledby="sp-tab-outline">
              {pagingError ? <p role="alert" className="novel-inline-error">{pagingError}</p> : <OutlineBriefBoard
                key={projectId}
                onDirtyChange={setOutlineDirty}
                projectId={projectId}
                snapshot={snapshot}
                chapters={chapters}
                volumes={volumes}
                volumeError={volumeError}
                archived={archived}
                refresh={refresh}
                onNotice={onNotice}
                onGoPlotlines={() => { setProgressOrigin(null); setTab("plotlines"); }}
                onReturnToProgress={progressOrigin ? () => {
                  if (tabsLocked || loading) return;
                  setProgressOrigin(null); setTab("progress");
                } : undefined}
                sourcePlotline={sourcePlotline}
                sourceChapter={sourceChapter}
                onOpenPlotline={(nodeId, lineId, current, returning) => void openPlanningLink(nodeId, lineId, "plotlines", current, returning)}
                openManuscriptChapter={openManuscriptChapter}
                navigateTo={navigateTo}
                onOpenScene={navigateTo ? (sceneId, nodeId) => navigateTo({
                  moduleId: "scenePlanning", sceneId, returnTo: { moduleId: "storyPlanning", outlineNodeId: nodeId },
                }) : undefined}
                refreshing={loading || Boolean(loadError)}
                initialNodeId={outlineNodeId}
                initialChapter={initialChapter}
                onNodeOpened={() => { setOutlineNodeId(null); setInitialChapter(null); }}
              />}
            </div>
          )}
          {tab === "plotlines" && (
            <div id="sp-panel-plotlines" role="tabpanel" aria-labelledby="sp-tab-plotlines">
              <PlotlineBoard
                key={projectId}
                onDirtyChange={setPlotlineDirty}
                initialPlotlineId={plotlineId} onPlotlineOpened={() => setPlotlineId(null)}
                onOpenOutlineNode={(nodeId, lineId, current) => void openPlanningLink(nodeId, lineId, "outline", current)}
                projectId={projectId}
                snapshot={snapshot}
                archived={archived}
                refresh={refresh}
                onNotice={onNotice}
              />
            </div>
          )}
          {(tab === "progress" || progressOrigin) && (
            <div id="sp-panel-progress" role="tabpanel" aria-labelledby="sp-tab-progress" hidden={tab !== "progress"}>
              <OutlineProgressPanel key={progressReturn?.id ?? projectId} projectId={projectId} snapshot={snapshot} pausedAt={progressOrigin}
                initialView={progressReturn?.view}
                onReadChapter={navigateTo ? (chapterId, progress) => navigateTo({
                  moduleId: "manuscript", chapterId, returnTo: { moduleId: "storyPlanning", progress },
                }) : undefined}
                blocked={tabsLocked || loading || staleRefreshFailed} archived={archived} refreshPlanning={refresh}
                onPlanChapter={pagingError || archived ? undefined : chapterId => {
                  const chapter = chapters.find(row => row.id === chapterId && row.projectId === projectId);
                  if (!chapter || snapshot.nodes.some(row => row.status !== "dropped" && row.targetChapterId === chapterId)) {
                    onNotice("info", "章节或大纲关联已变化，请刷新进度对照。");
                    return;
                  }
                  setProgressOrigin(`chapter:${chapterId}`);
                  setOutlineNodeId(null); setInitialChapter(chapter); setTab("outline");
                }}
                onOpenNode={(nodeId) => {
                  if (tabsLocked || loading) return;
                  setProgressOrigin(`node:${nodeId}`);
                  setOutlineNodeId(nodeId || null); setTab("outline");
                }}
                openManuscriptChapter={openManuscriptChapter} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
