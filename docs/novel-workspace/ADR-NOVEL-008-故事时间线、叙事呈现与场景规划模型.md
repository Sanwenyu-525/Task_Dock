# ADR-NOVEL-008｜故事时间线、叙事呈现与场景规划模型

- 状态：Accepted（Phase 2 已按本结构落地，v103）
- 日期：2026-11-27
- 关联：`target-v1.1/06-故事时间线与事件管理.md`、`target-v1.1/07-场景设计与章节拆解.md`、`target-v1.1/18-UIUX、导航与效率规范.md`、`ADR-NOVEL-007`

## 背景

Phase 2 要同时回答三件事：故事世界里的先后、读者在正文里获知信息的先后、以及一个章节内部如何拆场景。把三者压进同一张表会带来两个直接问题：不确定时间（「战争初期」「三天后」）被强迫成日期；叙事顺序（倒叙/伏笔）被误写成事件真实发生时间。场景也需要章节归属，但不能成为正文的副本。

## 决策

1. **故事时间与叙事顺序分表**：`novel_timeline_events` 只保存世界内时间表达；`novel_event_presentations` 单独保存事件在哪个章节/场景、以何种顺序和方式被读者看到。呈现顺序不写回事件时间字段。
2. **不精确时间是一等公民**：`time_kind` 四值 `absolute/relative/interval/unknown`，`time_precision` 八值，`start_value/end_value` 为自由文本，不强制日期格式。未知时间不生成伪坐标。
3. **相对时间用锚点 + 偏移**：`relative_anchor_event_id` 自引用，`ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED`，使备份恢复可整表插入后再校验；命令层拒绝删除仍有依赖的事件，并校验锚点链不成环。
4. **关系是有向独立行**：`before/after/overlaps/starts_with/ends_with/causes/caused_by/depends_on/same_period`。硬约束只对可归一为「较早→较晚」的关系做循环检测；软约束允许闭环，避免把「互为因果」误判成脏数据。
5. **多态关联不用 JSON**：事件关联人物/世界观/剧情线/大纲节点，场景关联人物/剧情线/大纲节点/时间事件，均写独立关联行 + 唯一约束，由命令层校验同项目与实体类型。地点走场景/事件主字段，不塞进多态关联。
6. **场景是章节内计划单位**：`novel_scene_plans.chapter_id` 与 `project_id` 组成复合外键，场景不能挂到其他项目章节；正文仍只存 `novel_chapters.content`。POV 人物与地点用简单外键 `ON DELETE SET NULL`。
7. **复合外键前置索引**：v103 为 `novel_chapters`、`novel_characters`、`novel_worldview_entries` 追加 `(id, project_id)` 唯一索引。只追加，不修改 v58/v59/v95/v102 已发布迁移。
8. **删除影响可查询**：章节 / 卷删除前可经 `novel_chapter_delete_impact` / `novel_volume_delete_impact` 查询只读影响快照（`cascade / nulled / weakInvalid / preserved` 四组）；旧 `novel_scene_chapter_impact` 命令保留兼容，内部委托新章节 impact，只返回 `(scenes, presentations)`。正文删除不静默带走计划；事件本体保留。本能力零迁移，未新增表或迁移版本。
9. **归档只读**：读取允许；任何事件、关系、呈现、场景写入都校验 `kind=novel` 且 `status=active`。
10. **不注册 Agent 工具**：Phase 2 仍只做 UI/IPC 最小闭环。

## 落地表结构（v103）

迁移在 `src-tauri/src/commands/novel_timeline_scene.rs` 的 `MIGRATION_103`，六张业务表：

| 表 | 作用 | 关键约束 |
|---|---|---|
| `novel_scene_plans` | 章节内场景计划 | `(chapter_id, project_id)` 复合外键；`sort_order`/`target_word_count` 上限；状态五值 |
| `novel_scene_links` | 场景多态关联 | `(project_id, scene_id, entity_type, entity_id)` 唯一；场景复合外键级联 |
| `novel_timeline_events` | 故事时间事件 | `time_kind`/`time_precision` 白名单；锚点延迟外键 |
| `novel_timeline_event_links` | 事件多态关联 | 类型四值；唯一；事件复合外键级联 |
| `novel_timeline_event_relations` | 事件有向关系 | 类型九值；`(from,to,type)` 唯一；`hard_constraint` |
| `novel_event_presentations` | 叙事呈现 | `(event_id, project_id)`、`(chapter_id, project_id)` 复合外键；场景可空 `ON DELETE SET NULL` |

索引覆盖章节内排序、POV/地点、时间类型分布、锚点反查、关联实体反查。

## 后果

正面：

- 没有精确时间也能建事件；未知/相对时间不会污染时间轴。
- 倒叙、伏笔、转述与事件真实先后互不覆盖，冲突可定位到具体关系。
- 场景可以独立于正文存在，没有场景也能直接写正文。
- 跨项目章节、跨项目关联、锚点环与硬关系环在事务内被拒绝。

代价：

- 所有写入必须经过命令层校验，尤其是多态实体归属与锚点链。
- 时间值是自由文本，跨事件比较只能依赖显式关系或字面排序，不做日期解析。
- 场景暂不保存正文 offset；正文与场景的字符级映射延后。

## 不变量

1. 故事时间与叙事顺序是两套字段；呈现保存不得改写事件时间。
2. 未知时间不得携带时间值、锚点或偏移。
3. 相对锚点必须同项目；锚点链不得成环；仍有依赖的事件不得删除。
4. 硬约束关系不得形成「较早→较晚」环；软约束允许闭环。
5. 场景必须属于同项目章节；场景关联实体必须同项目。
6. 删除章节级联场景、场景关联与叙事呈现，章节出场引用一并删除；事件本体与事件关联行保留。呈现的 `scene_id` 为 SET NULL：删场景只断开呈现与场景的绑定，呈现本身随章节删除。卷删除经 v58 外键级联移除卷内章节，再按同一矩阵处理。
7. 归档项目写入拒绝；读取保留。
8. 六表登记 `BACKUP_TABLES` 与 `EXTENDED_TABLES`；恢复顺序先项目→章节→场景→事件→呈现。

## 实施与验证（v103）

- 后端：`novel_timeline_scene.rs`（v103 + 14 个命令 + 14 个测试）；注册于 `commands/mod.rs`、`db/mod.rs`、`lib.rs`、`backup.rs`。
- 前端：`TimelinePanel.tsx`（时间轴/泳道/列表三视图 + 字段/关联/关系与呈现三页签）、`ScenePlanningPanel.tsx`（章节选择 + 场景列表 + 场景/关联详情）、`timelineScene.ts` 纯领域逻辑、`ipc.ts` 类型化包装。
- Profile：新增 `timeline`、`scenePlanning` 模块与 `novel.timeline`、`novel.scenePlanning` 能力；导航分组「写作工作台」含正文/场景，「故事规划」含故事规划/时间线。
- 备份：六表登记 restore_order 624–629；novel 全量/快速备份测试覆盖事件锚点、硬关系、事件关联、叙事呈现、场景与场景关联往返。
- 验证：`cargo test --lib novel_timeline_scene` 14/14；备份往返 1/1；前端定向 119/119（时间线领域 13、场景面板 3、正文删章影响 35、Profile 24、导航契约 44）；`npm run typecheck` 通过。真机 Dev 验收 16/16：事件/锚点/硬关系/呈现/场景/重启持久化/删章影响提示，报告见 `tmp/acceptance/novel-phase2-20261127/report.md`。

## 评审边界

- 时间轴不画伪甘特坐标；相对/未知时间只做语义分组。
- 关联 UI 当前只选择对象，后端保留的 `role/note` 字段尚未暴露输入。
- （事实修正）删除弹窗已接入删除前影响查询：章节 / 卷确认框分别请求对应 impact 快照，严格分「永久删除」「保留但引用失效」两组，0 值也展示；旧 `novel_scene_chapter_impact` 仅作兼容委托保留。
- Agent operation 暂不注册。

## 时间线 CLI 与共享版本（2026-12-02至2026-12-03）

Phase 2不注册Agent工具是当时边界；当前为时间事件、硬关系、叙事呈现新增CLI-only操作，复用公共Agent Access身份、项目授权、幂等与Operation事务，不同时扩展MCP/REST/import。既有时间语义、锚点删除限制与故事时间/叙事顺序分离规则保留。

选择项目级 `novel.timeline/<projectId>` 版本覆盖事件、关系、呈现与事件关联；单条版本不足以保护跨事件硬关系图及锚点链，按图/事件/呈现分拆版本又增加多对象协调。代价是同项目不同事件也可能冲突，须显式重读。事件可将关联集合与完整draft一并原子保存，省略关联保留原集合；独立links-set为完整替换。全部写入与版本、Operation及注册Agent完整响应缓存同事务。旧impl/IPC保留可选版本兼容路径；当前前端显式持有起始版本，统一模块守卫覆盖事件、关联、关系和呈现；不能据自动化结果替代原生验收。

删除预览绑定事件、将级联删除的关系/呈现/关联、锚点依赖、跨模块引用版本与将保留的弱关联。事件仍有相对锚点依赖时禁止删除。解除弧光节点、关系阶段、状态历史引用时，由弧光/故事线领域推进子对象和对应父对象版本；同一父对象去重推进，保留成长文字、变更原因、历史和弱关联证据。章节/卷删除呈现或场景删除解除呈现场景引用，也推进时间线版本。无表、迁移或依赖变化。

关系更新环检测排除被替换的旧边，再加入候选边；修复合法硬关系改向被旧边误判成环的问题，真实的新环仍拒绝。保存与删除返回目标资源/影响摘要，不缓存整张时间图；删除影响只查询目标事件的关系和呈现。只读快照可选deleteKind/deleteId提供预览，旧后端忽略新参数时仍只读取。Breaking Change: No。实现、分阶段证据和未完成项见[开发记录](../development/novel-story-planning-cli.md)；本批七项经真实CLI验证后累计69/79，原生与跨模块联合证据仍单独补验。

四类表单共享草稿会话基础，事件编辑会话另管理选中对象、删除后本地可见集合及统一守卫。外部变化不把新版本绑定到旧草稿，缺版本/冲突禁写；子表单提交成功而刷新失败时，整个时间线等待新快照，防止从其他页签继续使用旧版本。项目换key重挂、读取代次与单次写门闩隔离A→B→A、重复提交和卸载晚到响应。内部页签/详情摘要跳转及事件选择不能绕过未保存保护，归档后仍保留草稿。

前端标题、简介、时间文本、历法及备注按Unicode码点对齐Rust上限，呈现顺序限制到1000000。校验从超限的模型文件拆到独立纯函数模块，原公开导出保留；不靠压行绕过规模门禁。时间线、弧光和伏笔订阅聚合操作刷新；场景写入接入及其引用展示联动随后续场景批次继续核对，不把弱关联保留误述为整本小说已验收完成。

## 场景 CLI 与移章范围决策（2026-12-03）

场景内容、关联及完整排序共用项目级 `novel.scene/<projectId>` 版本，保护跨章移动、目标章容量及完整重排；代价是不同章节的写入也可能冲突。CLI新增get/save/delete-impact/delete/reorder/links-set，保存可原子替换关联，省略links保留原集合。全部业务、跨模块调整、版本、Operation和完整响应缓存同事务；旧impl兼容，无迁移，不同时扩展MCP/REST/import。

此前未定义场景移章的历史范围语义。用户确认采用：叙事呈现跟随场景换章；审校与连续性保留原范围，失配标为失效，提示重新绑定/重查，不改历史文字、作者状态或状态历史。未全面重写旧范围，以免将历史检查误记到新章；也未一律禁止已引用场景移动。可编辑的弧光节点和关系阶段随场景更新章节，保持当前定位一致；线索状态历史保留原定位。

移章推进时间线、弧光节点/阶段及去重父资源、审校问题/轮次、Finding/检查集合版本。审校沿用scopeValid/locationState；连续性新增只读派生scopeValid，不借用作者状态字段。移入满300场景的章节被拒绝，原章满额仍可编辑；同事件重复呈现导致移动后合并时拒绝移动，不静默删证据。

删除仍按原FK语义保留文字并解除场景定位，同时推进引用版本；章/卷级联场景也推进场景集合版本。删除确认绑定目标、关联及跨模块引用版本。UI固定起始版本和草稿基线，外部刷新/删除保留可复制内容，提交成功但刷新失败时等待新快照；字段与关联页签共用会话，切场景/章节、新建、排序与删除受草稿保护。接口和验证边界见[接入规范](10-Agent与外部接口接入规范.md)及[开发记录](../development/novel-story-planning-cli.md)。
