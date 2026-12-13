# Task Dock 公共分区能力架构

> 状态：当前规范（2026-12-05）
> 服务对象：暂存架、浏览器，以及未来**确实需要逻辑分区**的模块
> 事实依据：`src/grouping/*`、`src/lib/contracts/models/grouping.ts`、
> `src-tauri/src/grouping.rs`、`src-tauri/src/shelf/lists.rs`、
> `src-tauri/src/navigation/browser_groups.rs`

## 1. 职责与边界

公共分区能力只抽象**逻辑分组的共性**：

- 名称校验与唯一性规则；
- 图标/语义颜色白名单与展示映射；
- 排序策略与完整集合校验；
- 分区管理 UI（列表、创建、重命名、删除确认、外观、拖动排序）；
- 可折叠分区容器；
- 折叠偏好持久化；
- 通用内部拖拽会话核心（Pointer 阈值、坐标追踪、命中、取消、点击抑制）。

**不负责**：

- 具体业务表结构、CRUD SQL、事务边界；
- 业务数据作用域（全局/项目）；
- 文件投递、网址打开、整组投递等模块专属动作；
- 通用数据库、规则引擎、插件系统或多态 JSON 存储。

## 2. 依赖方向

```text
暂存架业务层                       浏览器业务层
   │                                  │
   ├──────────────┬───────────────────┤
                  ↓
        公共分区组件层（src/grouping）
                  ↓
        公共分区逻辑层（order / visuals / collapse）
                  ↓
        通用类型与契约（src/lib/contracts/models/grouping.ts）
```

- 浏览器不得直接依赖 `useShelfStore`、`ShelfItem`、`ShelfGroup`、文件投递服务；
- 暂存架不得反向依赖浏览器模块；
- 公共组件内部不得出现 `if (module === "shelf"|"browser")`；
- 业务专属能力通过 props / 回调 / 插槽 / footer 注入。

## 3. 数据契约

```ts
interface GroupMetadata {
  id: string;
  name: string;
  sort_order: number;
  icon_key: GroupIconKey;
  color_token: GroupColorToken;
}

interface GroupPresentation extends GroupMetadata {
  item_count: number;
  builtin?: boolean;
}
```

这是**显示与交互契约**，不代表所有模块共用一张表：

- 暂存架继续保留 `file_count` / `folder_count` / `builtin` / 文件夹特殊限制与投递能力；
- 浏览器使用 `browser_groups` + `navigation_targets.browser_group_id/browser_sort_order`；
- 禁止把无关业务字段全部塞进通用接口，也禁止用通用接口替代关系约束。

## 4. 前端公共层

| 文件 | 职责 |
|---|---|
| `src/lib/contracts/models/grouping.ts` | `GroupIconKey` / `GroupColorToken` / `GroupMetadata` / `GroupPresentation` / `GroupOrderPolicy` / 白名单 |
| `src/grouping/visuals.tsx` | 图标与颜色语义映射（主题 class，不含色值） |
| `src/grouping/order.ts` | `moveGroupByOffset` / `reorderGroupBefore` / `validateGroupOrder` / `applyGroupOrder` / `fixedFirst` |
| `src/grouping/useGroupCollapseState.ts` | 命名空间 + 稳定 ID 的折叠偏好，清理失效 ID |
| `src/grouping/GroupManager.tsx` | 通用分区管理 Dialog 核心 |
| `src/grouping/GroupSection.tsx` | 可折叠分区容器（标题、计数、插槽、空态、落点高亮） |

兼容层：

- `src/components/shelf/shelfGroupVisuals.tsx` 保留原导出，内部 re-export 公共映射；
- `src/components/shelf/ShelfGroupManager.tsx` 是 `GroupManager` 的暂存架适配层；
- 暂存架 DOM class 通过 `classPrefix="shelf-group"` 保持，现有样式与测试不需要重写。

## 5. 排序策略

```ts
type GroupOrderPolicy = { kind: "any" } | { kind: "fixed-first"; id: string };
```

- 暂存架：`fixedFirst("shelf-default")`，默认分区必须第一位；
- 浏览器：`{ kind: "any" }`，自定义分区自由排序；未分组虚拟区域不参与持久化排序；
- 公共函数不接受 `shelf-default` 等具体 ID，策略由业务传入；
- 提交失败必须恢复 Store 权威顺序；弹层不得长期保留与 Store 不一致的 `ordered` 状态。

## 6. GroupManager 接入

必需 props：`groups`、`onCreate/onRename/onDelete/onAppearance/onReorder`、`policy`、
`classPrefix`、`labels`、`itemUnit`。

`onCreate` 可返回新分区实体或 ID，管理器会选中它。返回实体时，列表刷新失败也能在同一 ID 上继续保存外观。返回空值时沿用原选择。

可选：

- `confirmDelete`：业务确认文案（浏览器使用含网址数量的明确说明）；
- `footer`：模块专属操作（暂存架整组投递、浏览器一键打开）；
- `focusNewName`：从新建入口打开时，让对话框聚焦名称输入框；
- `dotClass/fillClass`：沿用既有视觉 class。

组件内部只处理选择、草稿、忙碌、错误、空态、拖动与上下移；删除网格等业务动作不在公共层。

外观草稿绑定到选中分区的 ID。活动行与右侧编辑器读取同一草稿，关闭、取消或切换时丢弃未保存的修改。没有分区时，右侧编辑器可预设首个分区的外观。

## 7. GroupSection 接入

职责：标题、折叠按钮、图标/颜色、计数、右侧操作插槽、内容区、空分区提示、
加载/错误状态、当前落点高亮、无障碍属性。

业务层负责：

- 内容渲染（文件卡片 / 网址卡片）；
- 拖拽命中与 drop 提交（通过 `dropHandlers`，公共层不查数据库、不打开网址/投递文件）；
- 分区专属动作（`headerActions`）。

`dataAttributes` 必须带模块自己的分区 ID（如 `data-browser-group`），供落点解析限定作用域。

## 8. 折叠偏好

- `useGroupCollapseState(namespace, groupIds)`；
- 键为 `${prefix}${namespace}`，值为稳定分区 ID 数组；
- 不使用名称作为键；重命名后状态保持；
- 权威列表载入后清理失效 ID，首次加载期间保留本地折叠偏好；
- 未分组等虚拟区域可使用业务侧稳定伪 ID，但仍不写业务表；
- 存储失败（隐私模式/配额）降级为会话内存态，不影响业务。

## 9. 通用拖拽核心（边界）

已明确的共性：Pointer 会话、启动阈值、坐标追踪、当前目标识别、松手重新命中、
取消/失焦/`pointercancel` 清理、点击抑制、拖拽预览状态。

仍归业务所有：

- 暂存架 Alt 拖拽语义、OLE 拖出、垃圾桶落点优先级、文件投递；
- 浏览器拖拽手柄与 HTML5 drag 事件、网址归组/排序提交；
- 目标类型由业务层定义，公共 Hook 不写死垃圾桶或暂存架语义。

`useGroupDragSession<T>` 供浏览器网址看板和两侧共用的 `GroupManager` 使用。
它处理 HTML5 拖拽载荷、落点预览、Esc/失焦取消和单次 drop 消费。
暂存架的 `useShelfInternalDrag` 仍持有 Pointer 命中、Alt 和 OLE 路由。

## 10. 后端公共层

`src-tauri/src/grouping.rs` 提供领域无关能力：

- `GROUP_ICONS` / `GROUP_COLORS` 白名单；
- `validate_group_name` / `group_name_key`（Unicode 小写折叠）；
- `validate_group_name_against_reserved`；
- `validate_group_visuals`；
- `normalize_ids`；
- `FirstFixed` + `validate_group_order`。

数据库 CRUD 与事务仍由各领域负责：

- 暂存架 `shelf/lists.rs` 保留 `group_assign_many`（当前部分拒绝策略）；
- 浏览器 `navigation/browser_groups.rs` 使用全量校验 + 事务内写入的严格策略。

禁止公共层直接查业务表，也禁止用公共校验替代事务内唯一性检查。

## 11. 扩展新模块的检查清单

1. 是否真的需要逻辑分区（不是一次性筛选）；
2. 分区实体归属哪个领域，是否与现有表有真实外键关系；
3. 是否复用 `GroupManager` / `GroupSection` / `order` / `collapse`，而不是复制；
4. 计数是否从业务事实表派生；
5. 删除分区是否只解除归属，不删除业务数据；
6. 排序策略是否显式传入，固定首位是否只属于该模块；
7. 折叠命名空间是否唯一，ID 是否稳定；
8. 批量/拖拽是否在 drop/提交时写库，是否有事务边界；
9. 是否引入与现有设计体系冲突的组件库或第二套视觉 Token；
10. 是否为假设需求提前建设通用数据库/规则引擎。
