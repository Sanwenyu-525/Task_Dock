# 组件库 V3 覆盖率审计

> 生成时间：2026-11-30T13:58:41.246Z
> 数据源：`src/lib/componentLibrary/builtinManifest.generated.ts`；不启动组件、不导入源码。

## 扫描与资产总量

| 指标 | 数值 |
|---|---:|
| 扫描文件 | 602 |
| React 资产 | 670 |
| 公开组件 | 25 |
| 模块内部 | 478 |
| 私有实现 | 167 |
| Hook | 70 |
| 样式资产 | 9 |
| Design Token | 361 |
| 可交互预览 | 20 |
| 展示预览 | 6 |
| 需要宿主 | 353 |
| 仅元数据 | 291 |
| complete | 668 |
| partial | 2 |

## 分类维度

| 层级 | 数量 |
|---|---:|
| business | 424 |
| internal | 160 |
| page | 56 |
| composite | 20 |
| primitive | 10 |

| 公开程度 | 数量 |
|---|---:|
| module | 478 |
| private | 167 |
| public | 25 |

## 模块覆盖矩阵

| 模块 | 总数 | 公共基元 | 复合 | 业务 | 内部 | 页面 | 交互预览 | 仅元数据 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| creative | 130 | 0 | 0 | 72 | 54 | 4 | 0 | 42 |
| clipboard | 49 | 0 | 0 | 49 | 0 | 0 | 0 | 33 |
| files | 45 | 0 | 0 | 25 | 15 | 5 | 1 | 21 |
| workbench | 40 | 0 | 0 | 28 | 11 | 1 | 0 | 20 |
| capability | 39 | 0 | 0 | 36 | 3 | 0 | 0 | 35 |
| capsule | 38 | 0 | 0 | 29 | 4 | 5 | 0 | 17 |
| resource | 32 | 0 | 0 | 31 | 1 | 0 | 0 | 28 |
| roadmap | 31 | 0 | 0 | 12 | 12 | 7 | 0 | 5 |
| settings | 31 | 0 | 0 | 14 | 0 | 17 | 0 | 8 |
| ui | 30 | 10 | 20 | 0 | 0 | 0 | 19 | 5 |
| agents | 23 | 0 | 0 | 7 | 14 | 2 | 0 | 6 |
| shelf | 23 | 0 | 0 | 16 | 7 | 0 | 0 | 6 |
| mobile | 19 | 0 | 0 | 16 | 3 | 0 | 0 | 16 |
| collab | 17 | 0 | 0 | 14 | 1 | 2 | 0 | 11 |
| widgets | 15 | 0 | 0 | 11 | 4 | 0 | 0 | 9 |
| component-library | 14 | 0 | 0 | 5 | 7 | 2 | 0 | 11 |
| vault | 14 | 0 | 0 | 1 | 13 | 0 | 0 | 0 |
| components | 13 | 0 | 0 | 6 | 3 | 4 | 0 | 2 |
| tasks | 9 | 0 | 0 | 6 | 1 | 2 | 0 | 1 |
| workflows | 7 | 0 | 0 | 2 | 1 | 4 | 0 | 0 |
| global-search | 6 | 0 | 0 | 4 | 2 | 0 | 0 | 5 |
| navigation | 6 | 0 | 0 | 5 | 1 | 0 | 0 | 3 |
| diagnostics | 5 | 0 | 0 | 5 | 0 | 0 | 0 | 2 |
| help | 5 | 0 | 0 | 4 | 1 | 0 | 0 | 1 |
| transfer | 5 | 0 | 0 | 5 | 0 | 0 | 0 | 2 |
| devwork | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| focus | 3 | 0 | 0 | 2 | 1 | 0 | 0 | 0 |
| notes | 3 | 0 | 0 | 2 | 1 | 0 | 0 | 0 |
| apps | 2 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| collection | 2 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| inbox | 2 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| onboarding | 2 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| actions | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| context | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| feature | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 1 |
| history | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| life | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| lifecycle | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| workspace | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 1 |

## 点名样本

| 组件 | 匹配数 | 稳定 ID / 层级 / 公开度 / 预览 / 解析 |
|---|---:|---|
| AppIcon | 2 | `taskdock:src/components/mobile/virtual-display/app-picker.tsx#AppIcon` · internal · private · metadata-only · complete · 1 Props<br>`taskdock:src/components/ui/AppIcon.tsx#AppIcon` · composite · module · metadata-only · complete · 7 Props |
| CalendarGrid | 1 | `taskdock:src/components/ui/CalendarGrid.tsx#CalendarGrid` · composite · module · metadata-only · complete · 7 Props |
| PointerMenu | 1 | `taskdock:src/components/ui/PointerMenu.tsx#PointerMenu` · composite · module · metadata-only · complete · 12 Props |
| TooltipLayer | 1 | `taskdock:src/components/ui/TooltipLayer.tsx#TooltipLayer` · composite · module · metadata-only · complete · 0 Props |
| Toast | 1 | `taskdock:src/components/Toast.tsx#Toast` · business · module · host-required · complete · 0 Props |
| ClipboardItemCard | 1 | `taskdock:src/components/clipboard/ClipboardItemCard.tsx#ClipboardItemCard` · business · module · metadata-only · complete · 17 Props |
| ClipboardGroupCard | 1 | `taskdock:src/components/clipboard/ClipboardGroupCard.tsx#ClipboardGroupCard` · business · module · metadata-only · complete · 15 Props |
| FileList | 1 | `taskdock:src/components/files/FileList.tsx#FileList` · business · module · interactive · complete · 28 Props |
| ShelfPanel | 1 | `taskdock:src/components/shelf/ShelfPanel.tsx#ShelfPanel` · business · module · host-required · complete · 0 Props |
| WorkspaceNavigation | 1 | `taskdock:src/workbench/WorkspaceNavigation.tsx#WorkspaceNavigation` · business · module · metadata-only · complete · 14 Props |
| WorkbenchThemeMenu | 1 | `taskdock:src/workbench/WorkbenchThemeMenu.tsx#WorkbenchThemeMenu` · business · module · host-required · complete · 0 Props |
| TimelinePanel | 1 | `taskdock:src/workbench/creative/novel/TimelinePanel.tsx#TimelinePanel` · business · module · host-required · complete · 13 Props |

## 未解析

- `taskdock:src/components/ErrorBoundary.tsx#ErrorBoundary`：partial
- `taskdock:src/workbench/creative/ModuleBoundary.tsx#ModuleBoundary`：partial

## 样式资产

| 资产 | 选择器 | 变体 | 尺寸 |
|---|---|---:|---:|
| Button | `.btn` | 4 | 2 |
| IconButton | `.icon-btn` | 2 | 2 |
| Badge | `.badge` | 7 | 1 |
| Chip | `.chip` | 1 | 1 |
| TextInput | `input:not(.input-embedded)` | 1 | 1 |
| ListRow | `.ui-list-row` | 3 | 1 |
| PanelBlock | `.panel-block` | 1 | 1 |
| Toast | `.toast` | 4 | 1 |
| Field | `.field` | 1 | 1 |
