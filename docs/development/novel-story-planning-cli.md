# 小说故事规划 CLI 接入

最新进展（2026-12-06）：CLI 固定业务 79/79、增量辅助读取 3/3，覆盖当前 82 项已发布小说 IPC。联合脚本在独立 Windows 桌面完整通过 24 个场景。各入口的原生验收进度见[接入清单](../novel-workspace/10-Agent与外部接口接入规范.md)。

## 根因与修改

原企划保存只在UI使用的impl中自行持有事务，缺少共享资源版本与Agent幂等事务入口。企划表单每次收到快照就重置草稿；CLI外部修改后可能丢失UI未保存内容，也无法阻止旧稿覆盖新企划。

抽出 `commands/novel_story_planning/brief.rs` 连接内核心，旧impl与新增可选版本IPC共同复用；CLI领域适配器在单事务内完成项目授权、归档校验、版本比较、业务保存、版本推进、Operation和完整响应缓存。企划资源使用项目ID，规划快照增加 `briefRevision`；独立详情只读企划，不读整树。全量替换、枚举/日期/长度约束沿用既有业务；CLI要求expectedRevision和requestId，最大1 MiB载荷支持文件输入。

原巨大前端面板中的企划展示、编辑会话和快照读取分别提取；表单草稿与起始版本由编辑会话持有，不随外部快照重置。外部更新后保留可复制草稿、禁止旧版本保存，显式重读后取消编辑才接受新基线；版本缺失禁止编辑。未保存/保存中的企划先保存或取消再切页签，防止其他页签覆盖当前模块离开守卫；归档后仍保护未保存草稿。读取采用项目代次和请求序列，拒绝A→B→A晚到结果与旧刷新闭包；卸载后的保存响应不通知或刷新新项目。复用现有组件、样式、Operation订阅，无新轮询。

共享根入口、快照文件、类型与IPC中的概览摘要等其他任务改动保留，本批通过独立补丁冻结与暂存；不代提交。无数据库迁移、目标字数或正文行为变化。重要取舍更新既有[ADR-NOVEL-007](../novel-workspace/ADR-NOVEL-007-大纲节点模型与章节弱引用.md)，不新建平行架构手册。

## 验证

定向后端6项通过：CLI/UI冲突与冻结重放、响应保存失败整体回滚、同版本并发创建只成功一个、同时间戳版本推进、非法输入与日期、归档/撤权边界。隔离全小说198项通过、1项真实进程测试单独运行。Agent Access 474项、显式真实CLI进程专项1项通过；专项含10万字中文梗概文件保存、回读、跨进程重放、UI写后冲突与撤权后拒绝旧请求。本机CLI写入与显式只读模式拒绝也通过，只读拒绝无业务改动，Operation资源指针正确；`domain ops` 实际发现74项小说操作，新get/save仅声明CLI与对应projects.read/write权限。前端六文件36项、独立TypeScript通过；覆盖草稿保留、缺版本禁写、重复提交、晚到结果与旧刷新处理器。

全工作树TypeScript检查仍被其他任务 `NavIcons.test.tsx` 第49行未使用变量token阻断，未计为通过，也未修改该任务的文件。28个源码暂存规模检查通过，无新增超限、跨阈值或旧超限文件净增长；项目文档链接检查通过。当前工作树MSVC `cargo check --lib` 通过；不把现有68项警告或隔离源验证解释为原生桌面通过。

企划阶段累计54/79，剩余25项；源码小说操作定义74项，详情不额外算业务覆盖。

证据目录：本地 `tmp/acceptance/novel-cli-completion/`。后端冻结基于已验证连续性源，前端冻结基于 `continuity-ui-valid-base-58dd49b`；冻结是本任务源码验证，不代表全工作树、原生桌面或正式Release通过。首轮前端提取遗留代码与未使用导入已修复，以最终日志为准；最终仅规范三个新文件尾部空行，无行为变化。

日志：`brief-targeted-20261202.log`、`brief-novel-20261202.log`、`brief-agent_access-20261202.log`、`brief-real-cli-20261202.log`、`brief-ui-validated-final-20261202.log`、`brief-typecheck-isolated-validated-20261202.log`、`brief-typecheck-worktree-20261202.log`、`brief-rust-worktree-20261202.log`、`brief-size-staged-final-20261202.log`、`brief-local-readonly-20261202.json`、`brief-domain-ops-20261202.json`；二进制哈希见 `brief-binary-sha256.json`。

本批未执行原生桌面联动、旧读取补充验收、通用项目/事项/关联/设置联合验收。章/场景移动对审校和连续性范围、版本的跨模块影响仍待后续实测，不以企划验证替代。

文档影响检查：更新接口矩阵、原ADR与本开发记录；未改变需求、数据模型、部署和发布，无需新建重复规范。Breaking Change: No。


## 剧情线保存、删除与排序（2026-12-02）

原剧情线写入缺少Agent事务入口、共享版本与删除影响指纹；UI快照刷新会重置草稿，旧选择/删除确认也可能作用于新数据。剧情线删除只应级联移除节点关联，伏笔多态弱引用按既有设计保留并标失效，不能为了清理目标而删掉证据。

抽出剧情线连接内写入、读取/删除预览和聚合版本模块。资源版本使用 `novel.plotlines/<projectId>`，保存/排序/删除、节点关联替换、大纲级联删除导致关联减少都在原事务推进；CLI输入必须携带聚合版本。删除指纹包含剧情线、节点关联、弱引用完整持久化字段，显式confirm后再执行，完整成功响应与业务同事务冻结。旧impl和默认IPC响应兼容；UI辅助预览使用既有只读快照IPC的plotlineDeleteId参数，不增加全局handler登记；不支持该参数的旧后端仅返回普通快照，UI拒绝缺少指纹/版本的响应，不会因混用新前端和旧后端而误执行删除。

原UI规划快照不在同一读事务，多进程写入时可能得到旧内容和新版本，影响上一批企划的并发保护。本批统一读事务，并加入文件SQLite库的并发写读回归，检查brief标题与版本始终属于同一个提交。CLI授权快照原已使用事务，不重复包裹其连接内入口。

前端剧情线展示/编辑会话从巨型面板提取，保留既有样式与组件。编辑会话保留草稿/起始版本，刷新或外部删除不丢草稿，缺版本/冲突禁写；选择、新建、排序、删除和内部页签切换不得绕过未保存保护。预览绑定版本/指纹，刷新使旧确认失效；单次写入门闩和项目代次拦截重复提交、卸载晚到结果。排序完成刷新后会重新采用最新基线，不把自身提交当成外部冲突。

最终后端定向10项、隔离全小说208项、Agent Access 484项、显式真实CLI进程专项1项通过；前端十文件63项与独立TypeScript、当前工作树MSVC Rust检查通过。35个源码暂存规模门禁通过，无新增超限、跨阈值或旧超限净增长。新增三项业务，累计57/79、剩余22项；79项Operation定义与79业务基准分开计数。首次冻结不慎把当前HEAD的完整lib.rs带入旧依赖验证源，导致无关能力注册编译失败；已恢复经manifest确认的旧base，并保留本批不触碰lib.rs的方案。其他任务的工作树lib/概览摘要等改动保留，最终验证仍须区分隔离源与当前工作树。

待后续大纲链路核对：删除大纲节点会使弧光节点outline_node_id置空，其版本和UI基线是否同步；不能以本批剧情线关联版本验证替代。章节/场景移动对审校与连续性范围、版本的联合验收仍未完成。

补充复核确认：初版剧情线保存/删除使用单条Operation指针，却只推进项目聚合版本，导致响应revision=1而Operation revision=0。已通过独立CLI与隔离库复现（`plotline-operation-before-fix.json`），改为保存/删除/排序统一绑定 `novel.plotlines/<projectId>`，与版本服务及订阅保持一致；具体目标ID仍保留在业务/冻结响应。定向及真实进程增加指针、项目归属和提交版本断言，修复前日志/CLI保留在 `plotline-before-operation-fix/`，不作为最终验证。

下一批大纲联合用例：现有 `OutlineBoard` 在nodes/nodePlotlines刷新时重建草稿，保存又依次调用节点保存和关联替换两个IPC。须复现外部企划/剧情线Operation刷新是否丢大纲草稿、第二步关联校验失败是否留下第一步提交，并在大纲接入时处理；不将本批剧情线自身的草稿保护当作大纲也已验证。只读隔离库FK盘点见 `planning-foreign-keys-20261202.json`：大纲子节点/节点关联级联删除，弧光节点outline_node_id置空；弱引用影响继续与源码核对。

剧情线长度回归确认：前端JS length按UTF-16计数，而Rust按Unicode码点计数；合法的20,000个emoji摘要经CLI保存后，旧UI拒绝保存。新增回归先复现失败（`plotline-unicode-before-fix-20261202.log`），仅将剧情线名称/核心问题/摘要按码点计数，与后端200/2000/20000上限一致；保留内容和原有超限拒绝，不扩大业务上限。其他企划/大纲字段的Unicode边界在后续联合验收核对。


剧情线最终证据位于本地 `tmp/acceptance/novel-cli-completion/`：`plotline-targeted-read-preview-final-20261202.log`、`plotline-read-preview-novel-20261202.log`、`plotline-read-preview-agent_access-20261202.log`、`plotline-read-preview-real-cli-20261202.log`、`plotline-ui-unicode-final-20261202.log`、`plotline-typecheck-unicode-final-20261202.log`、`plotline-rust-read-preview-final-20261202.log`、`plotline-size-staged-validated-20261202.log`。二进制SHA256为 `plotline-read-preview-binary-sha256.json`；本机Operation/只读/发现专项为 `plotline-local-operation-validated-20261202.json`、`plotline-domain-ops-validated-20261202.json`。本机人类CLI沿用无跨进程冻结重放的公共边界，旧版本请求返回冲突；注册Agent冻结重放通过另一真实进程专项覆盖，不混淆两种身份。

全仓TypeScript仍被其他任务 `NavIcons.test.tsx` 第49行未使用token阻断，未计为通过。此前9/207/483和前端43/44/60/61项均为分阶段验证，最终以只读预览、Operation及Unicode修复后的10/208/484/63项日志为准。原生桌面、通用项目/事项/关联/设置联合验收、旧读取补充仍未完成；大纲草稿与双IPC保存、弧光弱引用版本及章/场景移动范围继续按上述待核对项推进，不宣称完整小说链路已全部打通。

## 大纲五类写入与引用版本保护（2026-12-02）

已实现七个CLI-only操作，对应既有保存、删除、移动、重排和节点剧情线关联五类业务。根因复核确认：旧大纲快照刷新会重建编辑草稿，节点与关联分别提交会出现半成功；子树删除虽由FK解除弧光引用，却不推进弧光节点/父弧光业务版本。上述待核对项在本批修复；章节/场景移动对审校与连续性范围的联合核对仍保留为后续工作。

提取连接内节点保存/排序核心和独立编辑Hook，UI节点与关联一次事务提交。大纲聚合版本保护整树与关联，章节/卷/剧情线删除造成弱引用变化同步推进版本；子树删除对弧光节点及父弧光分别去重推进版本，保留文字和正文。删除预览指纹覆盖完整子树、关联和弧光引用；所有业务、版本、Operation和冻结响应失败均回滚。修正公共幂等管线的小说聚合失败Operation指针，使用项目ID而非实体ID；不改变权限、请求ID或缓存机制。

CLI移动只回单节点、重排只回完整ID顺序，防止将大纲长摘要整树写入幂等缓存。空重排也验证父级。UI外部更新/删除保留可复制草稿，关联修改也锁住选择与内部页签，缺版本/旧版本禁写，明确放弃后采用新基线；删除成功但刷新失败不会复活已删子树。只读快照提供定向预览，避免新参数在旧后端被忽略时误触删除。大纲标题/摘要按Unicode码点计数，修正合法emoji内容被JS UTF-16长度误拒绝的问题。

最终后端定向12项、隔离全小说220项、Agent Access496项、显式真实CLI进程专项1项、前端十一文件69项与独立TypeScript通过；当前工作树MSVC Rust检查通过。本机CLI补验五类Operation的项目聚合指针、归属、提交版本及只读拒绝无版本变化。新增五项业务，累计62/79，剩余17项；Operation定义86项，与业务基准分开计数。隔离源保留manifest与精确文件列表；另一任务已结束的故事规划界面布局改动保留在工作树，冻结/暂存仅纳入本批功能差异。无数据库迁移或新增依赖，Breaking Change: No。原生桌面、通用联合、旧读取补充和其余小说写入尚未验收。

本批证据位于本地 `tmp/acceptance/novel-cli-completion/`：`outline-targeted-20261202.log`、`outline-agent-access-20261202.log`、`outline-novel-final-20261202.log`、`outline-real-cli-validated-20261202.log`、`outline-ui-validated-20261202.log`、`outline-typecheck-isolated-validated-20261202.log`、`outline-rust-worktree-20261202.log`、`outline-local-operation-validated-20261202.json`。冻结源与精确暂存文件记录于manifest/JSON，二进制SHA256见 `outline-final-binary-sha256.json`。首次真实进程用例错误预期未确认删除退出2，公共约定实际为4；仅修正测试断言后重编测试并重跑通过，未修改业务或沿用失败结论。

文档影响检查：更新接入规范、既有ADR与本记录；无需求模型、数据库、依赖、部署或README启动方式变化。文档链接与npm命令的严格检查通过（`outline-docs-novel-links-20261202.log`、`outline-docs-development-links-20261202.log`）；完整治理检查被其他任务的迁移表拆分/解析器不匹配阻断（`database_fact_source_error: 未找到 MIGRATIONS 闭合`），未记为通过。全仓TypeScript只剩其他任务 `NavIcons.test.tsx:49` 未使用token（`outline-typecheck-worktree-validated-20261202.log`），本批独立检查通过。安装、原生交互、通用联合、旧读取补充及其余17项写入仍未完成。

## 时间线七类写入接入（2026-12-02至2026-12-03）

已实现时间事件、关系、呈现的get/save/delete-impact/delete，以及事件links-set，共13个CLI-only源码操作定义，对应七项既有业务。业务通过连接内核心复用，旧impl与IPC共享项目级时间线版本；事件支持内容与关联原子保存，省略关联保留原集合。授权、归档、冲突、业务、版本、Operation和完整响应缓存同事务，失败全部回滚。

修复硬关系更新环检测未排除旧边的问题；事件删除预览覆盖锚点依赖、级联行、跨模块引用和保留弱关联。删除解除弧光/阶段/历史引用时推进对应子/父版本，文本和证据保留；删除章节/卷/场景导致呈现变化同步推进时间线版本。快照使用单读事务，只读入口提供定向删除预览。删除影响查询已收敛到目标事件，避免读取全项目关系与呈现。

最终后端定向12项、隔离全小说232项、Agent Access508项及显式真实CLI进程专项1项通过；Windows长载荷文件包含50条1000码点备注关联，事件删除后仍可跨进程恢复创建时完整响应。前端四类表单全部接入起始版本、统一离开守卫、冲突保护与三类删除预览/确认，隔离十文件75项与独立TypeScript通过；当前工作树MSVC Rust检查及三界面文件41项通过。新增七项既有业务，累计69/79、剩余10项；运行时Operation定义99项，与业务基准分开计数。

用户已确认另一任务的时间线后端拆分和TimelinePanel界面写入结束，允许整合；工作树保留其拆分和UI改动，后续精确暂存以HEAD布局的功能表示为准，不代提交其他任务改动。冻结后端继承大纲已验证源，清单为 `timeline-backend-source-files.json`；构建/测试运行期间不改冻结源。接口取舍更新既有ADR-NOVEL-008和接入清单，无数据库迁移、新依赖或README启动方式变化。

UI原加载器丢弃timelineRevision、参与方刷新会重建草稿并跳回字段页、关系/呈现表单不参与全局离开保护。已将起始版本和草稿基线交给会话Hook，外部变化保留草稿，显式放弃后才采用新数据；选择、新建、内部页签及摘要快捷跳转都有保护。子表单已提交但刷新失败时，全模块等待新快照，防止从其他表单用旧版本写入。删除先读完整只读预览，刷新使旧确认失效；旧后端返回普通快照时拒绝确认。删除成功但刷新失败不复活旧行。

前端补齐Unicode码点与Rust上限一致性：标题/时间短文160、简介4000、历法120、备注1000、叙事顺序0–1000000。规模门禁指出原timelineScene模型文件594→606行；已提取三类纯校验，公开导出兼容，最终50个源码无新增超限、跨阈值或旧大文件净增长。

最终证据位于本地 `tmp/acceptance/novel-cli-completion/`：`timeline-targeted-final-20261202.log`、`timeline-agent-access-20261203.log`、`timeline-novel-20261203.log`、`timeline-real-cli-20261203.log`、`timeline-ui-final-20261203.log`、`timeline-ui-worktree-validated-20261203.log`、`timeline-typecheck-isolated-final-20261203.log`、`timeline-rust-worktree-20261203.log`、`timeline-local-operation-validated-20261203.json`。冻结清单/manifest及 `timeline-binary-sha256.json` 标明源码与二进制来源。隔离75项使用本任务HEAD表示；工作树41项额外保留另一任务的界面布局、空返回处理和对应测试，未代提交这些改动。

文档影响检查：更新本记录、接入清单与既有ADR-NOVEL-008；无需求模型、数据库、依赖、部署或README启动方式变化。全仓TypeScript只剩其他任务NavIcons.test.tsx:49未使用token（`timeline-typecheck-worktree-validated-20261203.log`）；文档链接与npm命令严格检查通过，完整治理检查仍被迁移解析器阻断（`timeline-docs-governance-20261203.log`），两项均未记为通过。剩余场景4项、人物/设定删除2项、出场引用4项继续开发；旧读取补充、通用项目/事项/关联/设置联合验收、原生桌面及章/场景移动范围审计仍未完成。

## 场景四类写入与移章范围（2026-12-03）

新增六个场景CLI定义，对应四项既有业务；Operation定义105项，业务基准累计73/79，剩余6项。内容、关联、排序共用项目版本；一次保存字段与关联，省略links保留。授权、归档、业务、引用调整、所有版本、Operation和完整响应缓存同事务。接口和移章取舍分别维护在接入规范与既有ADR-NOVEL-008，不新增重复手册。

修复两个根因：重排只校验长度和成员存在，`[A,A]`可冒充`[A,B]`，现要求完整唯一同章集合；已有场景移章绕过新建分支的300上限，现进入目标章时统一检查，同章满额仍可编辑。旧后端提交后另读结果、前端新建后又单独保存关联会半成功，现改为同事务业务与响应、UI单次原子保存。

用户确认呈现随场景移章，审校和连续性保留原范围，失配提示重新绑定/重查，不改文字、作者状态及历史。当前弧光/关系阶段位置跟随，线索状态历史保留；所有受影响版本同事务推进。审校原读取忽略场景父章，现返回定位stale；连续性新增派生scopeValid，旧快照和定向读取共用实现。删除场景保留引用文字并推进版本，章/卷级联场景也推进集合版本。

UI固定起始版本和草稿基线，外部刷新/删除保留可复制内容；字段和关联页签共用会话，切场景/章节、新建、排序及删除不能丢稿。已提交但刷新失败时不使用旧快照再次写入，也不复活已删行。项目换key和卸载门闩隔离晚到响应；删除预览必须完整，刷新或失败后旧确认失效。

证据位于本地 `tmp/acceptance/novel-cli-completion/`：后端定向11项（`scene-targeted-final.log`）、全小说243项（`scene-all-novel-tests.log`）、Agent Access519项（`scene-agent-access-final.log`）、真实CLI进程专项1项（`scene-real-cli-final.log`）通过。独立进程覆盖Windows长载荷、50条1000码点备注关联、删除后完整重放及旧版本冲突；最终本机CLI四类写入、项目Operation指针、105项能力发现和只读拒绝无变更通过（`scene-local-operation-validated-20261203.json`）。隔离前端9文件69项（`scene-ui-isolated-final.log`）、收尾3文件24项（`scene-ui-reread-final.log`）、当前工作树6文件53项（`scene-ui-worktree-final.log`）、独立TypeScript（`scene-typecheck-isolated-reread-final.log`）和工作树MSVC Rust检查（`scene-rust-worktree-final.log`）通过。

冻结后端清单为`scene-backend-source-files.json`，二进制来源见`scene-binary-sha256.json`；独立UI源与当前界面分别验证。共享树保留另一任务的场景UI/空返回处理与后端拆分，不代提交。工作树另有统一Rust格式化，24个非共享文件经rustfmt输出比较与冻结源一致（`scene-format-equivalence.json`），未把纯格式化当作功能修改。无迁移、新依赖或启动变化，Breaking Change: No。文档影响检查更新本记录、接入规范及既有ADR；原生、通用联合、旧读取补充、章节移卷范围审计及其余6项仍待完成。

收尾补齐连续性弱目标、证据和场景范围历史运行的保留计数及删除指纹，新用例验证它们不会被删除或改写。确认框区分“解除定位”与“保留但目标失效”。核心场景/关联集合形状异常时作为读取失败处理；保存冲突或缺版本提供显式重读入口，重读保留草稿，只有放弃才采用当前基线。尚需在后续批次审计章/卷级联删除的弧光、阶段及线索历史版本传播，以及人物/设定删除的场景、时间线和出场引用版本；不将本批场景回归当作这些链路已完成。

本批48个源码的暂存区规模门禁通过（`scene-size-staged-final.log`），无新增超限、跨阈值或旧大文件净增长。文档链接/npm命令严格检查通过；完整治理仍被迁移表解析器阻断（`scene-docs-governance.log`）。全仓TypeScript仍只报其他任务的`NavIcons.test.tsx:49`未使用token（`scene-typecheck-worktree-final.log`），未记为通过。未执行安装、原生桌面或通用联合验收；文档影响检查完成，仅更新接入规范、既有ADR和本记录，未新增重复手册。

提交前复核将可见场景集合按快照/删除集合缓存，避免字段输入反复重建列表派生值；提交已成功但读取滞后时，详情标题与内容统一采用刚保存的响应。补充断言后的会话/界面2文件12项通过（`scene-ui-session-final.log`），独立TypeScript重新通过。

## 人物/设定删除与章节出场引用（2026-12-03，CLI已验证）

新增两类实体的删除预览/确认删除，以及出场引用快照、详情、增改删和完整分组重排。引用使用项目聚合 `novel.entity_refs/<projectId>`；跨章写入可能冲突，换取删除实体、卷章级联与世界观分组变化都能使旧排序和备注版本失效。保留单次重排500项上限，不把它误作每章引用创建上限。全部CLI写入的业务、版本、Operation和完整响应缓存同事务提交；删除仅清理明确的强关联，保留章节、正文和既有弱证据。

修复默认排序查询未约束引用项目的问题，历史跨项目脏引用不再抬高本项目追加位置。显式最大序号后继续追加时，在同一事务按原相对顺序压实本组；失败回滚压实结果。引用列表原已有项目隔离，不将排序缺口误述为读取泄漏。人物/设定删除指纹包含全部受影响行和资源版本，关联数量不变、时间戳不变的文字修改也使旧确认失效。

人物/设定删除推进受影响场景、时间线、出场引用聚合版本。卷/章删除推进引用聚合及弧光节点、关系阶段、线索状态历史的去重父资源版本；只解除定位并保留历史文字。世界观location和event类型切换须先解除仍有效的地点/worldview_history绑定；普通历史脏关联仍可读取、解绑，未批量改写历史。改kind导致章节资料分组变化时推进引用聚合，UI与CLI使用相同事务核心。零迁移，Breaking Change: No。

桌面人物/设定读取增加同查询revision，保存新增可选expectedRevision，原入口兼容；删除预览复用既有get的可选projectId/deletePreview参数，默认响应保持原形。引用读取携带同快照refsRevision，四类写入新增可选版本前置条件。独立引用区块订阅CLI聚合、人物和设定提交，拒绝缺版本响应的覆盖写入，并隔离在途写入后的旧范围回调。

后端11项定向、完整小说254项、Agent Access530项及显式执行的真实CLI进程专项1项通过；后两组的默认忽略进程项已单独执行。本机CLI补验六类写入、Operation真实资源/项目指针、116项能力发现及只读退出6/旧版本退出5。六项CLI业务计入后累计79/79；运行时操作定义116项，新增11项均仅声明CLI，不扩展MCP/REST/import。辅助get/预览与业务数量分开。

在隔离测试库补验12个旧读取正例（卷、章、人物、设定、关系、引用的list/get），显式只读期间引用版本未变化。通用CLI项目创建、修改名称/描述/目标日期、版本冲突，以及事项创建/列表/详情/解除关联/重新关联通过；这只覆盖项目元数据设置，未把它写成原生设置界面和工作台实例联合验收。首次对未初始化数据库运行被正确拒绝，随后使用测试库在线备份；未操作用户数据。

引用区块与IPC契约三文件28项、隔离TypeScript通过；读取缺版本禁写、CLI聚合更新及跨范围回调分别验证。后端最终冻结基于上一批已验证源，只叠加本批独立模块及HEAD补丁；界面验证使用上一批UI基线，不带入其他任务界面重写。证据目录仍为本地`tmp/acceptance/novel-cli-completion/`：`final-ref-entity-native-tests.log`、`final-all-novel-tests.log`、`final-agent-access-tests.log`、`final-ref-real-cli-tests.log`、`final-local-joint-validated.json`、`final-ref-ui-isolated.log`、`final-ref-typecheck-isolated.log`，源码与二进制哈希在本批清单登记。

人物、世界观与本章资料三个共享界面的写入归属仍待确认；现有改动保留，尚未整合固定草稿版本、完整删除确认和本章资料联动。原生桌面、辅助投影/上下文审计、章节移卷范围与原生通用联合验收仍须继续，不据此宣称整个工作空间完成。文档影响检查更新本记录、接入清单及既有ADR-NOVEL-009/012；无需求扩展、迁移、依赖、启动或发布变化，不新建重复文档。

收尾当前工作树MSVC检查通过（`final-worktree-rust-check.log`）；全树TypeScript仍只报其他任务`NavIcons.test.tsx:49`的未使用token（`final-worktree-typecheck.log`），未记为通过。候选41文件规模检查无新增超限、跨阈值或旧大文件净增长。专题及开发记录的链接/命令严格检查通过，完整治理的迁移解析器阻断仍按原证据保留。

继续审计已在隔离库复现：章节从卷A移到卷B后，同一卷A审校轮次的新问题被拒绝，但旧问题仍标chapter而非stale，旧问题及父轮次版本未推进。证据为`chapter-volume-scope-before.json`、`chapter-volume-probe.log`；此问题随后在下节移卷批次修复并单独复验；初始复现证据保留，不以本批254项小说回归替代新用例。


## 章节移卷后的审校历史范围（2026-12-03，自动化与CLI已验证）

已复现移卷后新问题被拒绝、旧问题仍有效且版本不推进的不一致。提取卷章保存连接内核心，统一UI/CLI actor，并在真正更换所属卷时同事务推进受影响问题与去重父轮次版本。读取同时核对轮次范围与章节当前所属卷，派生stale，保留原轮次、位置、证据、状态和实际历史表记录。普通改名不推进范围版本；移回、未分卷与事务收尾失败纳入回归。无迁移、新公共字段、依赖或启动变化，Breaking Change: No。

最终定向三项、完整小说257项、Agent公共层533项、显式真实注册Agent进程专项1项、审校组件10项及隔离TypeScript通过；工作树MSVC编译通过。真实移卷/移回、旧问题草稿冲突、重复请求、未分卷、失败回滚、普通改名、同轮次父版本去重与实际history集合不变均有证据。本机复现脚本同样确认旧问题派生stale、问题及轮次版本推进，实际历史表行数与内容保持不变。未执行原生交互。

注册清单另发现当前82项小说IPC比固定79项基准多三个辅助读取：novel_chapter_recent_list、novel_story_planning_summary、novel_timeline_recent_events；现有CLI没有对应入口。辅助读取单独计数，后续继续接通；不把出版导出、写作日历或AI规划功能扩大为本任务已存在能力。


本批证据仍在`tmp/acceptance/novel-cli-completion/`：`chapter-placement-targeted-final.log`、`chapter-placement-all-novel.log`、`chapter-placement-agent-access.log`、`chapter-placement-real-cli-final.log`、`chapter-volume-scope-after.json`、`chapter-placement-review-ui-isolated.log`、`chapter-placement-typecheck-isolated.log`、`chapter-placement-worktree-check.log`。14文件候选规模门禁通过；本批只增加审校组件用例，未改并行界面布局。先前失败分别为错误使用响应守卫、测试串测夹具round_no占位冲突，均修正后重跑；失败日志保留，不计为通过。正文、轮次范围、状态历史和数据模型不变，文档影响检查更新原记录、接入规范及ADR-NOVEL-010。


## 三个增量辅助读取投影（2026-12-03）

注册清单与固定业务基准对照发现：最近章节、规划摘要、最近时间线事件三个后续新增IPC没有CLI对应，不能以79/79宣称当前完整覆盖。现增加novel.chapter.recent、novel.story_planning.summary和novel.timeline.recent，复用既有连接内查询，不调用全量快照再截取。增量读取3/3，运行时操作定义119项；固定79项业务分母保持不变。

CLI授权、计数、内容与资源版本来自同一SQLite读取快照。最近章节受限100条、最近事件50条，CLI继承公共limit默认50，原IPC默认20及形状不变。UI最近章节原计数/数据查询、规划摘要原计数/brief查询只持有本进程读锁，可能跨外部提交混合；现同样使用明确读事务。最近章节核心从巨型根模块提取，公开调用路径兼容，Root净减少，不靠拼行规避规模门禁。无迁移、依赖、启动变化，Breaking Change: No。

验证：定向4项、全小说261项、Agent公共层537项、显式真实注册Agent进程专项1项通过；工作树MSVC编译通过。异常正文、窗口外事件、节点与剧情线字段BLOB夹具同时证明全量读取确实失败，而投影仍按预算返回；授权/归档/只读、空集合、排序、限额、元数据、撤权均覆盖。使用两个独立Db连接同时写入和读取同一个文件数据库，验证原UI与CLI的brief标题和节点计数始终来自同一提交。真实进程的新用例安排在原手工夹具之后，不重占旧固定轮次编号。

本机CLI显式只读调用三投影并核对Project Manifest与domain ops一致，119项操作发现、100/50上限、章节正文不返回、资源版本与Operation数量不变通过。证据目录仍为`tmp/acceptance/novel-cli-completion/`：`projection-targeted.log`、`projection-all-novel.log`、`projection-agent-access.log`、`projection-real-cli.log`、`projection-local-validated.json`、`projection-worktree-check.log`。初次本机夹具缺少大纲parentId/sortOrder被正确拒绝，补齐契约后重跑；失败日志不计为通过。

文档影响检查更新本记录和接入规范；无需求扩展、数据模型、发布或README启动变化。该批结束时，人物、设定、本章资料三个界面仍待确认写入归属；其后已获用户确认并在下节整合，不将当时的独立副本计为界面或原生通过。

## 实体编辑与本章引用的界面整合（2026-12-03）

用户确认三个共享界面的原有写入均结束后，按差异补丁整合，保留其布局与错误态改动；精确提交使用HEAD布局上的本次功能表示，避免代提交并行任务。人物与设定共用编辑会话，保存使用进入编辑时的版本；CLI更新、搜索过滤、失败重读均不清空脏草稿。缺版本或发现冲突时禁止保存，显式放弃才采用最新基线。异步入口与结果按项目代次隔离，忙碌期间拒绝重复写入和内部切换；提交已成功而刷新失败时准确提示提交结果。

人物/设定删除先读取完整影响预览，校验全部计数、目标与章节/正文保留约束；确认携带原预览的版本和指纹。影响变化或删除失败后旧确认作废，必须重新预览。原生接口路径与可选参数兼容，Breaking Change: No。

本章资料的引用读写提取为独立Hook，继续使用原有跨卸载协调器。添加、修改、解绑、排序均传读取时的项目聚合版本；备注第一次编辑时冻结基线，不在重读或CLI刷新时提升。已被外部删除的引用仍显示可复制的备注草稿。刷新失败保留旧内容并暂停写入；有备注草稿时先保存或放弃，再修改其他关联。

当前工作树11文件169项通过；HEAD表示的独立UI回归11文件158项通过。三界面相对HEAD净减少131/107/351行，新增模块均低于400行，候选20源码规模门禁无新增超限或旧超限净增长。相关日志为 `entity-ui-worktree-tests.log`、`entity-ui-owned-tests-final.log`、`entity-ui-owned-typecheck-final.log`、`entity-ui-owned-size-gate.json`；候选、整合前指纹、最小补丁与两类源码清单保存在原证据目录。直接HEAD快照的全量类型检查另受组件目录/工作空间并行依赖缺失阻断，不计为通过；本次独立UI源使用先前一致的验证基线并叠加精确功能文件。

文档影响检查更新本记录及接入规范；无新需求、数据库迁移、依赖或README启动变化，沿用已有版本与协调器取舍，无需新增ADR。原生联动尚未执行，用户已授权仅操作独立数据的Task Dock Dev实例，继续验证CLI与界面联合链路。

## 概览外部刷新与默认展开竞态（2026-12-04）

按当前累计提交重新冻结源码后，小说与正文78文件813项复验发现1项概览并发边界失败。定向补测同时确认：概览只订阅了目标、卷章、人物与设定，遗漏故事企划、大纲、剧情线和时间线的写入资源；这四类CLI提交不会触发企划摘要和最近事件重读。现补齐实际写入使用的资源种类，读取契约与轮询机制不变。

隔离诊断进一步复现：卷按钮显示闭合时点击，排队中的默认展开先更新内部集合，随后函数式翻转又将它关闭。现在手动切换按当前显示状态生成集合，并标记默认展开已完成，避免默认逻辑覆盖用户选择；保留原布局，文件无净增长。该回归受调度影响，单次未复现不能否定已保存的失败证据。

新增四个提交订阅用例在修复前全部失败；修复后当前工作树两文件21项、隔离概览三文件47项及完整TypeScript通过。首次全量的812项通过与1项失败保存在 `native-current-ui-tests.log`，不将该批记为全绿；修复与诊断分别见 `overview-refresh-before.log`、`overview-boundary-diagnostic-2.log`、`overview-refresh-after-worktree.log`、`overview-refresh-after-isolated.log`、`native-current-typecheck.log`。原生验证仍继续进行。

文档影响检查：更新本记录和接入规范；无需求扩展、公共API、数据库、依赖、部署或启动方式变化，无需新增ADR。现有其他任务的默认Dev实例和1420服务保持运行；本任务改用独立源码与1422端口，测试二进制使用独立名称以避免覆盖运行中的程序。

## 公共写作事项与原生联合验收（2026-12-04，进行中）

继续联合检查发现：小说现有“写作事项”使用公共 `workspace_items`，普通任务关联不能替代它；原 CLI 的 `development item` 会正确拒绝小说项目，因此专业领域 IPC 覆盖完成不能代表整个小说工作空间已闭环。现新增 `project item list/get/save`，将原 Development 的事项读写核心提取到公共服务，旧别名继续保留开发类型限制。完整字段、幂等与兼容边界归属[事项接入文档](../agent-workspace/development-items-acceptance.md#10-共用事项-cli-与小说写作事项2026-12-04)。

公共事项与任务关联此前没有订阅外部提交，现通过既有 Operation Hook 定向读取列表；类型声明移到独立模块，避免继续扩大历史大文件。事项与关联分别维护读取代次，互不丢弃独立刷新结果；不重读布局或重置界面表单。四个外部同步回归与既有上下文、Operation Hook 共46项通过，完整TypeScript通过。

首批公共事项CLI五项通过，Agent公共层扩展回归542通过、1项按原标记忽略；该批在执行核心按职责拆分前完成，拆分后含等号参数的定向6项、CLI分类/项目创建与更新/幂等/原Development入口兼容回归26项通过；在新Debug二进制上复跑独立进程专项1项通过，覆盖临时库、注册Agent授权与撤权、UTF-8载荷文件、版本冲突、幂等重放和Operation项目根绑定，见 `common-items-real-process.log`。证据：`common-items-tests.log`、`common-items-agent-regression.log`、`common-items-ui-tests.log`、`common-items-typecheck.log`；最终定向及兼容结果另见 `common-items-tests-final.log`、`common-items-compatibility-final.log`、`common-items-ui-tests-final.log`；候选源码哈希见 `common-items-candidate-manifest.json`。

用户授权的原生Dev实例使用独立数据库、WebView目录、1422前端和命名独立的Debug二进制。首次隔离复制漏了两个并行拆分的Rust模块、两张界面图片和一份编译期JSON夹具，补齐后构建成功；这些属于快照准备错误，不记为产品缺陷。实际运行绑定 `native-current-runtime.json` 及 `native-current-source-manifest-pre-items.json`，当前二进制尚不含公共事项新入口。

原生已验证：CLI故事企划修改在窗口恢复可见后自动刷新概览；人物旧草稿保存被版本校验拒绝，重读保留草稿，明确放弃后才采用新版，SQLite确认旧草稿未覆盖CLI数据。人物删除实际对话框列出章节引用、时间线参与、场景参与、视角绑定及弱引用影响，确认后强关联清理，章节正文和弱引用保留，外键检查通过。交互状态记录与持久数据证据分别为 `native-current-ui-steps.jsonl`、`native-current-character-conflict.json`、`native-current-character-delete-verified.json`。世界观只读详情接收CLI更新，再从原生编辑保存名称，CLI读回revision=3且保留新版描述；证据 `native-current-worldview-refresh.json`。原生验收没有覆盖全部119项操作，不据此宣称整个工作空间完成。

原生还复现人物页标题与分栏挤在同一横排：根容器继承flex默认row，在共享布局加入PageHeader后留下大块空白并挤压编辑区。仅在人物页作用域补 `flex-direction: column`，重启本任务Vite清除隔离目录被忽略监听的旧缓存后，原生确认标题在上、完整分栏在下。删除文案中的“剧情线弱引用”同时更正为实际的“伏笔与线索弱引用”。

新版隔离 Dev 实例补验写作事项与任务关联。CLI 改写事项名称时，已打开列表自动更新，随后从界面变更状态，CLI 读回 `doing`、revision 3。CLI 关联新任务后，已打开列表自动出现该任务，界面解除关联后 SQLite 确认关联行消失而任务行还在。证据见 `native-current-items-runtime.json`、`native-current-items-roundtrip.json`、`native-current-items-ui-steps.jsonl`。本章资料已验证 CLI 更新引用备注后面板自动显示新值，正文保留；该笔证据 `native-current-ref-conflict.json` 未覆盖旧草稿冲突。

## 共用事项删除（2026-12-05）

公共 CLI 与通用桌面事项页共用级联删除核心。预览指纹覆盖实际外键子树、受影响的游戏对象关联及版本，确认在写事务内重算。缺少这一维度时，新增游戏对象关联仍会级联移除且旧预览照样可用；现在关联变更要求重新确认，游戏对象保留。新桌面命令名称与旧命令分开，避免旧构建把预览当成直接删除。此处无需修改任务解绑所在的 `items.rs`。

实际独立 CLI 进程专项通过，覆盖小说过期预览、明确级联、跨进程重放一次、撤权拒绝及 SQLite 写入检查；证据见 `common-item-delete-real-process.log`、`common-item-delete-process-binaries.json`。随后加入游戏对象关联后，当前工作树 MSVC 构建和 Rust 定向 10 项通过，证据见 `common-item-delete-game-links-rust.log`。桌面组件已验证确认框显示子项与游戏对象关联数量、取消不写和提交携带原预览，最新整组测试与 TypeScript 见 `common-item-delete-settings-ui-final.log`、`common-item-delete-settings-typecheck-final.log`。

原生确认见下文。文档已同步原公共接口说明、功能矩阵和小说接入清单。Breaking Change: No；无数据库迁移、依赖或启动方式变化。

## 项目设置与 CLI 并发（2026-12-05）

设置页此前只在切换项目时加载目标资料，且基础设置保存携带整份旧名称与备注，可能覆盖 CLI 刚保存的名称。只读状态现在订阅当前项目的提交并刷新根快照与项目列表；编辑期间保留草稿。基础设置由列表快照取得同一事务读取的项目根版本，保存时与项目字段一起比对，冲突整笔拒绝。复用原项目根 revision，无数据库迁移；旧桌面调用仍可省略新增版本参数。Breaking Change: No。

外部更新复现在 `project-settings-external-before.log`。改后定向 Rust 工作空间 23 项、公共事项 10 项、前端 7 文件 166 项、完整 TypeScript 和实际独立 CLI 进程均通过。证据见 `novel-shared-settings-rust-final.log`、`common-item-delete-game-links-tests-final.log`、`novel-shared-settings-ui-final.log`、`novel-shared-settings-typecheck-final.log`、`novel-shared-settings-real-cli-final.log`。已验证项目根改名后旧基础表单不写备注，重新取得版本后可保留新版标题并补写备注。

## 原生联合验收补记（2026-12-05）

按 `7aac124` 冻结源码构建命名独立的 Debug 实例，使用 1422 前端与隔离测试数据库。构建来源、运行路径和交互树在 `novel-shared-native-source-final.json`、`novel-shared-native-runtime-final.json`、`novel-shared-native-steps-final.jsonl`。

- 项目设置：CLI 修改标题和描述，已打开的设置页自动刷新。编辑备注时 CLI 并发改名，旧保存不推进第 4 版且保留草稿。重新打开后原生保存，CLI `project get` 读回第 5 版和新版标题，描述保持。证据 `novel-shared-native-settings-roundtrip.json`。
- 共用事项：首次原生预览显示一个子项，CLI 再创建后代后旧确认被拒，三行及正文保留。重新预览显示两个子项，原生确认后级联删除三行并推进三项删除版本，CLI 列表只剩原独立事项，章节、人物、设定和引用计数保留。证据 `novel-shared-native-delete-roundtrip.json`。
- 世界观：CLI 与原生预览均显示一个章节引用、一个场景地点绑定和一个事件地点绑定。原生确认后测试地点删除、引用清理、场景和事件地点置空，章节正文完整，外键检查无错误。证据 `novel-shared-native-worldview-delete.json`。
- 本章资料：CLI 在旧备注草稿期间提交第 5 版，桌面回车和重读均保留旧稿且不覆盖 CLI。明确放弃后采用新版，再从桌面保存，CLI 读回第 6 版，正文内容和第 2 版均保持。证据 `novel-shared-native-ref-draft.json`。
- 独立 CLI 复验人物、世界观和出场引用列表、章节列表与正文读取、正文写入和过期写入拒绝，并发现 119 个小说操作。证据 `novel-shared-legacy-cli-recheck.json`。

其他领域的原生场景仍按接入清单逐项验收，本批未执行正式安装包流程。

## 可复跑的桌面联合验收

启动与 Dev 二进制对应的前端，再通过[独立桌面启动器](../ACCEPTANCE_ROUTING.md#51-隔离实例)运行[联合验收脚本](../../scripts/acceptance-novel-cli.mjs)。需要 Windows、WebView2、Node 22、Python 和仓库依赖。

```text
python scripts/acceptance/isolated_desktop.py -- node scripts/acceptance-novel-cli.mjs --cli <taskdock.exe> --gui <Dev exe> --origin http://localhost:1422
```

脚本创建新数据目录并运行独立 CLI。在真实 Tauri WebView2 中执行控件操作，再通过 CLI 和 SQLite 核对版本、持久状态以及正文保留。结果和二进制 SHA-256 写入 `tmp/acceptance/novel-cli/run-*/evidence.json`。覆盖项目基础信息与目标资料的旧稿保护、共用事项、本章资料、时间线与场景接收外部提交、审校与连续性接收外部写入、世界观解绑。原生窗口手感和正式安装包未在脚本中验证。

最终 CLI 构建与 `7aac124` 隔离 Dev 实例运行七组场景通过，证据 `tmp/acceptance/novel-cli/run-wdNHd0/evidence.json`。脚本先启动主应用迁移数据库，CLI 写完测试数据后再打开工作台，避免建库和工作台首次读取互相竞态。

新增工作台项目选择器用例。旧版仅监听桌面事件，CLI 新项目已提交但打开的列表始终未显示它。工作台复用 Operation 订阅监听项目根提交，并避免较旧的并发读取覆盖最新列表。修复前证据 `tmp/acceptance/novel-cli/run-HdOnff/evidence.json`，在同一 CLI 和 Dev 后端加修复后的前端复跑八组全过，证据 `tmp/acceptance/novel-cli/run-CZkTKX/evidence.json`。相关前端回归 61 项通过。

继续增加三组真实桌面场景。大纲和剧情线双向保存，删除剧情线前展示一个受影响的节点关联，确认后节点与章节正文保留。人物弧光、弧光节点和关系阶段接收外部新建。线索旧草稿保存被拒且保留输入，采用最新版后从桌面保存并由 CLI 回读下一版。十一组联合验收全过，证据 `tmp/acceptance/novel-cli/run-LCPSJC/evidence.json`。

线索删除回归复现于 `tmp/acceptance/novel-cli/run-EacZKq/evidence.json`。CLI 在桌面打开确认时重命名关联章节，线索版本保持不变，删除指纹已发生变化，旧桌面仍执行了删除。原确认只保存线索行版本，未保存影响预览。当前桌面获取服务端影响计数并传回指纹，桌面与 CLI 共用事务内版本和指纹校验。修复后的真实 CLI 与桌面重跑十二组全过，旧确认保留线索，重新预览后才删除，数据库确认章节正文保留。证据 `tmp/acceptance/novel-cli/run-V9XNyS/evidence.json`。Rust 回归 8 项、独立注册 Agent CLI 进程 1 项、前端回归 42 项、隔离 TypeScript 与 119 项 CLI 能力发现复验通过。

稿件历史的恢复旧稿保护在真实桌面复验通过。同期发现快照删除只核对快照和稿件历史版本，CLI 新增审校引用时版本不变，旧确认仍删除了快照。基线证据 `tmp/acceptance/novel-cli/run-LdJSC0/evidence.json`。桌面恢复和删除现在读取 CLI 同源的服务端影响预览并在写事务中重验指纹，确认框展示影响计数，面板保留冲突提示供重新预览。新版真实 CLI 和桌面十四组全过，覆盖新增审校定位与新正文拒绝旧恢复、恢复前快照回读、新引用拒绝旧删除、重新预览后解除引用且保留证据。证据 `tmp/acceptance/novel-cli/run-HsF80N/evidence.json`。相关前端回归 28 项、隔离 TypeScript 和 MSVC 构建通过。

真实桌面复现了卷章确认未绑定影响预览的缺陷。旧确认只传卷 ID，CLI 在预览后新增的章节仍被级联删除。基线证据 `tmp/acceptance/novel-cli/run-WnrmTG/evidence.json`。桌面改为提交项目、版本和预览指纹，由 CLI 同源的删除事务校验。保存草稿后重新查询影响，再由作者确认。新版十六组全过，确认新增章节时旧卷确认拒绝、重新确认后删除两章、章删除仅清除审校定位且保留证据。证据 `tmp/acceptance/novel-cli/run-kuPxnV/evidence.json`。前端回归 58 项、隔离 TypeScript 和 MSVC 构建通过。合并快照的稿件历史、卷章删除与线索 Rust 回归共 21 项，注册 Agent 独立 CLI 进程 1 项通过，日志位于 `tmp/acceptance/novel-cli-completion/structure-preview-tests-*.log` 和 `structure-preview-real-cli-process.log`。

原生联合回归复现了外部章节变动使已打开菜单消失的问题，证据 `tmp/acceptance/novel-cli/run-5Za9n8/evidence.json`。章节树收到 CLI 提交后采用后台刷新，保留当前树和菜单直到更新数据。此后在章节菜单已打开时从 CLI 新建另一章，新章出现后原菜单仍能完成删除预览，审校原文和证据保留。证据为 `tmp/acceptance/novel-cli/run-RYaoq6/evidence.json` 的对应通过场景。

审校和连续性删除使用 CLI 同源预览。原生脚本同时发现窄内容区中筛选栏换行会把问题列表挤到详情卡片下方，证据 `tmp/acceptance/novel-cli/run-3OTttu/evidence.json`。窄布局改由主列滚动，清单和详情按内容保持各自高度。五个定向场景全过，涵盖新增问题拒绝旧轮次确认、作者驳回后删除两条连续性证据和两条历史、运行规则并从 CLI 回读命中、单条问题删除保留同轮其他问题、场景移章后呈现跟随且原审校与连续性范围提示失效。证据 `tmp/acceptance/novel-cli/run-3b3Cd1/evidence.json`，移章独立 CLI 回读另见 `tmp/acceptance/novel-cli-completion/scene-move-probe-LrF4oM/evidence.json`。审校与连续性前端定向回归 61 项通过。

桌面人物弧光、弧光节点和关系阶段删除共用 CLI 影响预览，确认时写事务验证版本及指纹。真实桌面验证新增节点后拒绝旧弧光确认，再次预览明确删除两个节点。单独删除节点与阶段后，CLI 确认弧光、人物关系和正文保留。两组定向证据 `tmp/acceptance/novel-cli/run-mKejew/evidence.json`。隔离 MSVC 构建通过，审校、连续性和弧光共 106 项前端回归通过。同一新版 CLI 的独立注册 Agent 进程专项 1 项通过，证据 `tmp/acceptance/novel-cli-completion/review-arc-exact-real-cli-process.log`。

整套脚本发现删除所选人物最后一条弧光后会跳到另一人物，复现见 `tmp/acceptance/novel-cli/run-HudtNK/evidence.json`。弧光快照的人物摘要只覆盖已有弧光的人物，现只在没有显式选择时用它回填默认人物。带另一位有弧光人物的原生复验验证了删除后保留原选择、继续新建和操作同一人物的弧光，证据 `tmp/acceptance/novel-cli/run-2wiLiC/evidence.json`，该次弧光组件回归 46 项通过。

旧版人物面板点「解除关系」后立即删除关系及既有阶段。真实桌面在已有一个阶段时复现，证据 `tmp/acceptance/novel-cli/run-KKfuE2/evidence.json`。当前桌面先读取 CLI 同源影响，确认框显示会删除的阶段数，写入使用已确认的项目、版本和指纹。人物和关系面板相关回归 49 项通过。

2026-12-06 独立 Windows 桌面完整通过 24 个场景。CLI 在确认框打开后新增阶段，旧确认被拒并保留两个阶段，重新预览后才删除关系及两阶段，CLI 和 SQLite 回读确认人物档案及正文保留。整套证据含 CLI 和 Dev 二进制哈希，见 `tmp/acceptance/novel-cli/run-ZWAMKr/evidence.json`。独立桌面启动器 4 项自检通过，受影响前端生产入口的限定 TypeScript 检查通过。验收使用 Dev 构建，因首轮 LLVM 内存不足，重试仅调整隔离构建的调试信息和代码生成单元数。

时间线旧确认被拒后，界面仍可能保留旧聚合版本。第二次点击删除时，后端返回新版本的预览，旧快照无法通过校验，复现证据见 `tmp/acceptance/novel-cli/run-KCFlYf/evidence.json`。事件、关系、呈现和参与方写入遇到版本冲突后主动补读，等待补读结束后再开放操作。脏草稿由原有守卫保留，删除仍须重新打开预览并确认。时间线前端回归 57 项通过。

主动补读与后台 Operation 同时返回时，后一份同版本快照会让已打开的新确认框消失，复现见 `tmp/acceptance/novel-cli/run-s0vHNv/evidence.json`。事件、关系和呈现改为仅在时间线版本推进时关闭旧预览。跨模块引用在时间线版本不变时仍可改变删除影响，确认提交照常由事务核对指纹。

新增四个独立 Windows 桌面场景，通过 CLI 与 SQLite 回读归档及恢复、时间线旧确认拒绝与再次确认、场景双向排序、删除场景后呈现与审校证据保留。定向证据见 `tmp/acceptance/novel-cli/run-1BS981/evidence.json`，合并后的 28 个场景全部通过，证据见 `tmp/acceptance/novel-cli/run-yv3vuk/evidence.json`。场景移章用例按证据标识比较移动前后的记录，避免同一时间导入的目标记录与支持记录交换位置时误判丢失。

在独立小说中追加八个 Windows 桌面用例，验证字数目标旧稿、最近章节与时间线事件、故事企划摘要、历史快照全文和行级差异、章节人物引用、大纲与剧情线排序、时间线与场景关联。每个写入场景通过独立 CLI 回读版本、关系或保留的数据。八个定向用例通过，证据见 `tmp/acceptance/novel-cli/run-TXyR1a/evidence.json`。

使用同一验收 CLI 二进制执行注册 Agent 真实进程用例，通过授权、跨项目拒绝、幂等重放和持久化回读。项目 Manifest 与运行时注册表逐项比对通过，共 119 项小说 CLI 操作。证据位于 `tmp/acceptance/novel-cli-completion/final-novel-registered-cli-process-20261206.log` 及 `final-cli-discovery-ba156add2fb945eba19a88cd51a0a8be/`。时间线生产入口的限定 TypeScript 检查通过，见同目录 `timeline-scoped-typecheck-20261206.log`。

章节删除覆盖场景及叙事呈现：CLI 预览、旧 WebView2 IPC 和当前桌面确认框均返回 1 个场景、1 条叙事呈现。确认后保留原时间线事件、其他章节正文以及已解除定位的审校证据。见 `tmp/acceptance/novel-cli/run-f6vlcN/evidence.json` 的已通过步骤。该次联合运行在之后的章节引用用例进入了上一个项目留下的「场景」页签，脚本现明确选择「正文」。

最终复跑在同一个独立 Windows 桌面使用两个独立小说项目，36 个场景全部通过。最新时间线复验记录旧确认被后端拒绝，重新预览后按两条关系执行删除并保留两个关联事件。完整证据与二进制 SHA-256 见 `tmp/acceptance/novel-cli/run-XzjpEZ/evidence.json`。开发版验收已完成，正式安装包行为留在发布验收流程。

CLI 项目根补齐 `--goal` 更新与 `summary.targetDate` 回读。真实进程用遗留项目发现没有活动计划时会出现 `DATABASE` 错误，根因是把空 `active_plan_id` 解码为必填字符串。现按可空字段读取，旧项目无需迁移即可返回详情。Rust 项目更新 5 项通过，独立注册 Agent 进程组通过，包含无活动计划、设置及清空目标与日期、旧版本和多余参数拒绝。证据 `project-metadata-rust-tests-final.log`、`project-metadata-real-process-final.log`、`project-metadata-process-hashes.json`。
