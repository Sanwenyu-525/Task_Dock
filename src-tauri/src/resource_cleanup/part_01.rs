use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    Temporary,
    Tts,
    OrphanThumbnails,
}

impl Category {
    pub(crate) fn all() -> [Self; 3] {
        [Self::Temporary, Self::Tts, Self::OrphanThumbnails]
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSnapshot {
    pub sampled_at: String,
    pub application: ApplicationSnapshot,
    pub memory: MemorySnapshot,
    pub disks: Vec<DiskSnapshot>,
    pub disk_catalog_status: &'static str,
    pub disk_catalog_error_code: Option<String>,
    /// 本应用进程指标：CPU（差分窗口）、内存、运行时长。
    pub process: SelfProcessSnapshot,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplicationSnapshot {
    pub known_cache_bytes: Option<u64>,
    pub known_cache_files: Option<u64>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySnapshot {
    pub total_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSnapshot {
    pub volume: String,
    /// fixed / removable / remote / ramdisk / optical / unknown（只读展示用）
    pub kind: String,
    pub total_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryPreview {
    pub category: Category,
    pub status: String,
    pub candidates: u64,
    pub estimated_bytes: u64,
    pub protected_files: u64,
    pub skipped_files: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub preview_id: String,
    pub created_at: String,
    pub expires_at: String,
    pub categories: Vec<CategoryPreview>,
    pub total_candidates: u64,
    pub total_estimated_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryResult {
    pub category: Category,
    pub status: String,
    pub candidates: u64,
    pub estimated_bytes: u64,
    pub freed_bytes: u64,
    pub deleted_files: u64,
    pub skipped_files: u64,
    pub failed_files: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionReport {
    pub job_id: String,
    pub started_at: String,
    pub finished_at: String,
    pub status: String,
    pub total_freed_bytes: u64,
    pub total_deleted_files: u64,
    pub categories: Vec<CategoryResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) enum Owner {
    Tts,
    Clipboard,
    Shelf,
    ShelfTemporary,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Candidate {
    pub(crate) owner: Owner,
    pub(crate) name: String,
    pub(crate) size: u64,
    pub(crate) modified_ns: u128,
    pub(crate) file_identity: u128,
}

#[derive(Debug)]
pub(crate) struct PlannedCategory {
    pub(crate) candidates: Vec<Candidate>,
    pub(crate) skipped_files: u64,
    pub(crate) protected_files: u64,
    pub(crate) incomplete: bool,
    pub(crate) error_code: Option<String>,
}

#[derive(Debug)]
pub(crate) struct PreviewRecord {
    pub(crate) expires: Instant,
    pub(crate) categories: HashMap<Category, PlannedCategory>,
}

#[derive(Default)]
pub struct ResourceCleanupState {
    previews: Mutex<HashMap<String, PreviewRecord>>,
    pub(crate) executing: Mutex<()>,
    /// 只读诊断的 CPU 差分基线：跨命令复用，首次无基线时由调用方做一次短窗口采样。
    sampler: CpuSampler,
    /// 应用数据根：只读占用分布用。测试或非标准启动时为 None（命令明确报不可用）。
    data_root: Option<PathBuf>,
    /// TTS 语音缓存目录（便携模式在数据根下，安装模式在 app_cache_dir 下）。
    tts_cache_root: Option<PathBuf>,
    /// 用户级磁盘垃圾清理：独立的预览记录与作业闸，不共享应用缓存的删除范围。
    user_junk: UserJunkState,
}

impl ResourceCleanupState {
    /// 绑定应用数据根与 TTS 缓存根（与剪贴板/暂存架/备份/语音同一实际目录）。
    pub fn with_roots(root: PathBuf, tts_cache: Option<PathBuf>) -> Self {
        // 复制暂存账本落在数据根；启动时只做一次「可证明归属」的清理：
        // 中断的目录复制只报告不删除，详见 `file_workspace::stage`。
        crate::file_workspace::stage::init_and_recover(&root);
        Self {
            data_root: Some(root),
            tts_cache_root: tts_cache,
            ..Self::default()
        }
    }

    /// 只读扫描应用数据目录的占用分布（有界、不跟随链接）。
    pub fn disk_usage(&self) -> Option<StorageBreakdown> {
        self.data_root.as_deref().map(|root| {
            storage::scan(storage::Roots {
                data: root,
                tts_cache: self.tts_cache_root.as_deref(),
            })
        })
    }

    /// 只读统计应用自身可回收的内存缓存。
    pub fn memory_catalog(&self, audio: &AudioService) -> MemoryCatalog {
        memory::catalog(audio)
    }

    /// 释放应用自身的可回收内存缓存（只清空缓存副本，不触碰磁盘缓存与运行中任务）。
    pub fn release_memory(&self, audio: &AudioService) -> MemoryReleaseReport {
        memory::release(audio)
    }

    /// 扫描用户级磁盘垃圾（回收站 / 临时文件 / 崩溃转储）。只读，不删除。
    /// 回收站统计优先复用 `RecycleService` 的索引缓存（同一数据源 + 新鲜度），
    /// 无索引/索引过期时回退到有界文件系统遍历。
    pub fn preview_user_junk(
        &self,
        categories: Vec<JunkCategory>,
        recycle: Option<&crate::recycle::RecycleService>,
    ) -> AppResult<JunkPreview> {
        self.user_junk.preview(categories, recycle)
    }

    /// 执行用户级垃圾清理；只接受服务端预览 ID，预览一次性消费。
    /// 回收站清空走统一 `fsops` 任务（统一调度、状态与索引对账）。
    pub fn execute_user_junk(
        &self,
        preview_id: String,
        categories: Vec<JunkCategory>,
        app: &tauri::AppHandle,
        recycle: &Arc<crate::recycle::RecycleService>,
    ) -> AppResult<JunkExecutionReport> {
        self.user_junk.execute(preview_id, categories, app, recycle)
    }
}

impl ResourceCleanupState {
    pub fn snapshot(
        &self,
        clipboard: &ClipboardRuntime,
        shelf_state: &ShelfState,
        audio: &AudioService,
        catalog: Result<crate::file_workspace::volume_catalog::VolumeCatalogResult, String>,
    ) -> ResourceSnapshot {
        let mut known_bytes = 0u64;
        let mut known_files = 0u64;
        let mut partial = false;
        let mut metrics_available = true;
        let mut available_sources = 0u8;

        match audio.resource_cache_files() {
            Ok(scan) => {
                available_sources += 1;
                add_counts(
                    &mut known_bytes,
                    &mut known_files,
                    scan.files.iter().map(|f| f.size),
                );
                partial |= scan.skipped_files > 0 || scan.incomplete;
            }
            Err(_) => {
                partial = true;
                metrics_available = false;
            }
        }
        match scan_thumbnails(clipboard, shelf_state) {
            Ok(scan) => {
                available_sources += 1;
                known_bytes = known_bytes.saturating_add(scan.known_bytes);
                known_files = known_files.saturating_add(scan.known_files);
                partial |= scan.skipped > 0 || scan.incomplete;
            }
            Err(_) => {
                partial = true;
                metrics_available = false;
            }
        }
        match scan_shelf_temporaries(&shelf_state.root) {
            Ok(scan) => {
                available_sources += 1;
                known_bytes = known_bytes.saturating_add(scan.known_bytes);
                known_files = known_files.saturating_add(scan.known_files);
                partial |= scan.skipped > 0 || scan.incomplete || scan.protected > 0;
            }
            Err(_) => {
                partial = true;
                metrics_available = false;
            }
        }

        let (memory_total, memory_available) = probes::system_memory();
        let disk_catalog = volumes::collect(&clipboard.root, catalog);

        ResourceSnapshot {
            sampled_at: chrono::Utc::now().to_rfc3339(),
            application: ApplicationSnapshot {
                known_cache_bytes: metrics_available.then_some(known_bytes),
                known_cache_files: metrics_available.then_some(known_files),
                status: if available_sources == 0 {
                    "unavailable"
                } else if partial {
                    "partial"
                } else {
                    "ready"
                }
                .into(),
            },
            // 不可读时保持 None（未知），绝不以 0 冒充。
            memory: MemorySnapshot {
                total_bytes: memory_total,
                available_bytes: memory_available,
            },
            disks: disk_catalog.disks,
            disk_catalog_status: disk_catalog.status,
            disk_catalog_error_code: disk_catalog.error_code,
            process: diagnostics::self_process(&self.sampler),
        }
    }

    /// 只读进程诊断：仅在用户显式请求时调用，不注册任何后台轮询。
    pub fn process_diagnostics(&self) -> ProcessDiagnostics {
        diagnostics::diagnostics(&self.sampler)
    }

    pub fn preview(
        &self,
        categories: Vec<Category>,
        clipboard: &ClipboardRuntime,
        shelf_state: &ShelfState,
        audio: &AudioService,
    ) -> AppResult<Preview> {
        let _job = self.try_begin_job()?;
        if categories.is_empty() || categories.iter().any(|c| !Category::all().contains(c)) {
            return Err(AppError::Validation("清理类别为空或无效".into()));
        }
        let unique = categories.iter().copied().collect::<HashSet<_>>();
        if unique.len() != categories.len() {
            return Err(AppError::Validation("清理类别不能重复".into()));
        }

        let mut category_previews = Vec::with_capacity(categories.len());
        let mut plans = HashMap::new();
        for category in categories {
            let scan = match category {
                // 仅清理 Shelf 自有、规范 UUID 命名且超过 24 小时的原子写入 `.part`。
                // Agent spool 与 backup/restore 临时文件属于恢复状态，不纳入白名单。
                Category::Temporary => {
                    scan_shelf_temporaries(&shelf_state.root).map_err(|_| ScanError {
                        code: "SCAN_UNAVAILABLE".into(),
                        message: "暂存架临时文件当前不可读取".into(),
                    })
                }
                Category::Tts => audio
                    .resource_cache_files()
                    .map(|scan| Scan {
                        candidates: scan.files.into_iter().map(tts_candidate).collect(),
                        skipped: scan.skipped_files as u64,
                        incomplete: scan.incomplete,
                        ..Scan::default()
                    })
                    .map_err(|code| ScanError {
                        code,
                        message: "TTS 缓存当前不可读取".into(),
                    }),
                Category::OrphanThumbnails => scan_thumbnails(clipboard, shelf_state),
            };
            match scan {
                Ok(scan) => {
                    let total = scan.candidates.iter().map(|candidate| candidate.size).sum();
                    let incomplete_code = if scan.incomplete {
                        Some("SCAN_LIMIT_REACHED")
                    } else if category == Category::Temporary && scan.protected > 0 {
                        Some("TEMP_SOURCES_PROTECTED")
                    } else {
                        None
                    };
                    category_previews.push(CategoryPreview {
                        category,
                        status: if scan.skipped > 0 || scan.incomplete || scan.protected > 0 {
                            "partial"
                        } else {
                            "ready"
                        }
                        .into(),
                        candidates: scan.candidates.len() as u64,
                        estimated_bytes: total,
                        protected_files: scan.protected,
                        skipped_files: scan.skipped,
                        error_code: if let Some(code) = incomplete_code {
                            Some(code.into())
                        } else if scan.skipped > 0 {
                            Some("SCAN_UNAVAILABLE".into())
                        } else {
                            None
                        },
                        error_message: if scan.incomplete {
                            Some("扫描达到数量或时间上限，当前结果不完整".into())
                        } else if category == Category::Temporary && scan.protected > 0 {
                            Some("未超过 24 小时的 Shelf 临时文件受到保护".into())
                        } else if scan.skipped > 0 {
                            Some("部分文件因路径或身份无法验证而跳过".into())
                        } else {
                            None
                        },
                    });
                    plans.insert(
                        category,
                        PlannedCategory {
                            candidates: scan.candidates,
                            skipped_files: scan.skipped,
                            protected_files: scan.protected,
                            incomplete: scan.incomplete,
                            error_code: if let Some(code) = incomplete_code {
                                Some(code.into())
                            } else if scan.skipped > 0 {
                                Some("SCAN_UNAVAILABLE".into())
                            } else {
                                None
                            },
                        },
                    );
                }
                Err(error) => {
                    tracing::warn!(category = ?category, error_code = %error.code, "资源清理类别扫描不可用");
                    category_previews.push(CategoryPreview {
                        category,
                        status: "unavailable".into(),
                        candidates: 0,
                        estimated_bytes: 0,
                        protected_files: 0,
                        skipped_files: 0,
                        error_code: Some(error.code),
                        error_message: Some(error.message),
                    });
                }
            }
        }

        let created = chrono::Utc::now();
        let expires = created
            + chrono::Duration::from_std(PREVIEW_TTL).unwrap_or(chrono::Duration::minutes(5));
        let id = Uuid::new_v4().to_string();
        let mut state = self
            .previews
            .lock()
            .map_err(|_| AppError::Unavailable("清理预览状态不可用".into()))?;
        let now = Instant::now();
        state.retain(|_, record| record.expires > now);
        while state.len() >= MAX_PREVIEWS {
            let Some(oldest) = state
                .iter()
                .min_by_key(|(_, record)| record.expires)
                .map(|(id, _)| id.clone())
            else {
                break;
            };
            state.remove(&oldest);
        }
        state.insert(
            id.clone(),
            PreviewRecord {
                expires: now + PREVIEW_TTL,
                categories: plans,
            },
        );
        Ok(Preview {
            preview_id: id,
            created_at: created.to_rfc3339(),
            expires_at: expires.to_rfc3339(),
            total_candidates: category_previews.iter().map(|c| c.candidates).sum(),
            total_estimated_bytes: category_previews.iter().map(|c| c.estimated_bytes).sum(),
            categories: category_previews,
        })
    }

    pub fn execute(
        &self,
        preview_id: String,
        categories: Vec<Category>,
        clipboard: &ClipboardRuntime,
        shelf_state: &ShelfState,
        audio: &AudioService,
    ) -> AppResult<ExecutionReport> {
        let started = chrono::Utc::now();
        let started_at = Instant::now();
        let _job = self.try_begin_job()?;
        if categories.is_empty() || categories.iter().any(|c| !Category::all().contains(c)) {
            return Err(AppError::Validation("清理类别为空或无效".into()));
        }
        let unique = categories.iter().copied().collect::<HashSet<_>>();
        if unique.len() != categories.len() {
            return Err(AppError::Validation("清理类别不能重复".into()));
        }
        let plan = consume_preview(&self.previews, &preview_id, &categories)?;

        let job_id = Uuid::new_v4().to_string();
        let mut results = Vec::with_capacity(categories.len());
        for category in categories {
            let planned = plan.categories.get(&category).expect("validated category");
            results.push(self.execute_category(category, planned, clipboard, shelf_state, audio));
        }
        let total_freed_bytes = results.iter().map(|result| result.freed_bytes).sum();
        let total_deleted_files = results.iter().map(|result| result.deleted_files).sum();
        let status = overall_status(&results);
        tracing::info!(
            job_id = %job_id,
            status,
            total_freed_bytes,
            total_deleted_files,
            elapsed_ms = started_at.elapsed().as_millis() as u64,
            "资源清理执行结束"
        );
        Ok(ExecutionReport {
            job_id,
            started_at: started.to_rfc3339(),
            finished_at: chrono::Utc::now().to_rfc3339(),
            status: status.into(),
            total_freed_bytes,
            total_deleted_files,
            categories: results,
        })
    }

    pub(crate) fn try_begin_job(&self) -> AppResult<std::sync::MutexGuard<'_, ()>> {
        match self.executing.try_lock() {
            Ok(guard) => Ok(guard),
            Err(std::sync::TryLockError::WouldBlock) => {
                Err(AppError::Conflict("CLEANUP_BUSY".into()))
            }
            Err(std::sync::TryLockError::Poisoned(_)) => {
                Err(AppError::Unavailable("清理执行锁不可用".into()))
            }
        }
    }

    fn execute_category(
        &self,
        category: Category,
        planned: &PlannedCategory,
        clipboard: &ClipboardRuntime,
        shelf_state: &ShelfState,
        audio: &AudioService,
    ) -> CategoryResult {
        let candidates = planned.candidates.len() as u64;
        let estimated_bytes = planned.candidates.iter().map(|c| c.size).sum();
        if category == Category::Temporary {
            let Some(_maintenance) = shelf_state.try_acquire_maintenance_permit() else {
                let skipped = candidates + planned.skipped_files + planned.protected_files;
                return result(
                    category,
                    "skipped",
                    candidates,
                    estimated_bytes,
                    0,
                    0,
                    skipped,
                    0,
                    Some("CLEANUP_BUSY".into()),
                    Some("暂存架文件操作进行中，请稍后重新扫描".into()),
                );
            };
            let mut deleted = 0u64;
            let mut skipped = planned.skipped_files + planned.protected_files;
            let mut failed = 0u64;
            let mut freed = 0u64;
            for candidate in &planned.candidates {
                match delete_shelf_temporary(&shelf_state.root, candidate) {
                    Ok(DeleteOutcome::Deleted(bytes)) => {
                        deleted += 1;
                        freed = freed.saturating_add(bytes);
                    }
                    Ok(DeleteOutcome::Skipped) => skipped += 1,
                    Err(_) => failed += 1,
                }
            }
            let status = if planned.incomplete {
                "partial"
            } else {
                classify(deleted, skipped, failed, candidates)
            };
            return result(
                category,
                status,
                candidates,
                estimated_bytes,
                freed,
                deleted,
                skipped,
                failed,
                planned
                    .error_code
                    .clone()
                    .or_else(|| (failed > 0).then(|| "PARTIAL_FAILURE".into())),
                None,
            );
        }
        if category == Category::Tts {
            let expected = planned
                .candidates
                .iter()
                .filter_map(|candidate| {
                    if candidate.owner != Owner::Tts {
                        return None;
                    }
                    Some(ResourceCacheFile {
                        name: candidate.name.clone(),
                        size: candidate.size,
                        modified_ns: candidate.modified_ns,
                        file_identity: candidate.file_identity,
                    })
                })
                .collect::<Vec<_>>();
            return match audio.clear_resource_cache_files(&expected) {
                Ok(stats) => {
                    let skipped_files = stats.skipped_files as u64
                        + planned.skipped_files
                        + planned.protected_files;
                    let status = if planned.incomplete {
                        "partial"
                    } else {
                        classify(
                            stats.deleted_files as u64,
                            skipped_files,
                            stats.failed_files as u64,
                            candidates,
                        )
                    };
                    result(
                        category,
                        status,
                        candidates,
                        estimated_bytes,
                        stats.freed_bytes,
                        stats.deleted_files as u64,
                        skipped_files,
                        stats.failed_files as u64,
                        (stats.failed_files > 0)
                            .then(|| "PARTIAL_FAILURE".into())
                            .or_else(|| planned.error_code.clone()),
                        None,
                    )
                }
                Err(code) => {
                    tracing::warn!(category = ?category, error_code = %code, "TTS 缓存执行不可用");
                    let skipped = planned.skipped_files + planned.protected_files;
                    result(
                        category,
                        classify(0, skipped, 1, candidates),
                        candidates,
                        estimated_bytes,
                        0,
                        0,
                        skipped,
                        1,
                        Some(code),
                        Some("TTS 缓存暂不可用，未删除文件".into()),
                    )
                }
            };
        }

        let _capture = match clipboard.capture_gate.lock() {
            Ok(gate) => gate,
            Err(_) => {
                let skipped = candidates + planned.skipped_files + planned.protected_files;
                return result(
                    category,
                    classify(0, skipped, 1, candidates),
                    candidates,
                    estimated_bytes,
                    0,
                    0,
                    skipped,
                    1,
                    Some("CLEANUP_BUSY".into()),
                    Some("剪贴板采集同步锁不可用".into()),
                );
            }
        };
        if clipboard.paste.is_active() {
            let skipped = candidates + planned.skipped_files + planned.protected_files;
            return result(
                category,
                "skipped",
                skipped,
                estimated_bytes,
                0,
                0,
                candidates,
                0,
                Some("CLEANUP_BUSY".into()),
                Some("粘贴任务进行中，请稍后重新扫描".into()),
            );
        }
        let Some(_shelf_maintenance) = shelf_state.try_acquire_maintenance_permit() else {
            let skipped = candidates + planned.skipped_files + planned.protected_files;
            return result(
                category,
                "skipped",
                candidates,
                estimated_bytes,
                0,
                0,
                skipped,
                0,
                Some("CLEANUP_BUSY".into()),
                Some("暂存架文件操作进行中，请稍后重新扫描".into()),
            );
        };
        let mut deleted = 0u64;
        let mut skipped = planned.skipped_files + planned.protected_files;
        let mut failed = 0u64;
        let mut freed = 0u64;
        let mut error_code = None;
        for (index, candidate) in planned.candidates.iter().enumerate() {
            let outcome = match candidate.owner {
                Owner::Clipboard => {
                    delete_clipboard_thumbnail(&clipboard.db, &clipboard.root, candidate)
                }
                Owner::Shelf => {
                    delete_shelf_thumbnail(&shelf_state.db, &shelf_state.root, candidate)
                }
                Owner::Tts => {
                    skipped += 1;
                    continue;
                }
                Owner::ShelfTemporary => {
                    skipped += 1;
                    continue;
                }
            };
            match outcome {
                Ok(DeleteOutcome::Deleted(bytes)) => {
                    deleted += 1;
                    freed = freed.saturating_add(bytes);
                }
                Ok(DeleteOutcome::Skipped) => skipped += 1,
                Err(error) => {
                    failed += 1;
                    let code = cleanup_error_code(&error);
                    error_code.get_or_insert_with(|| code.to_string());
                    if matches!(
                        code,
                        "DATABASE_READ_FAILED" | "CLEANUP_BUSY" | "PATH_UNSAFE"
                    ) {
                        // 引用/路径状态不可确定时，不再对本类别后续候选执行删除。
                        skipped += (planned.candidates.len() - index - 1) as u64;
                        break;
                    }
                }
            }
        }
        let status = if planned.incomplete {
            "partial"
        } else {
            classify(deleted, skipped, failed, candidates)
        };
        result(
            category,
            status,
            candidates,
            estimated_bytes,
            freed,
            deleted,
            skipped,
            failed,
            error_code
                .or_else(|| planned.error_code.clone())
                .or_else(|| (failed > 0).then(|| "PARTIAL_FAILURE".into())),
            None,
        )
    }
}

pub(crate) fn consume_preview(
    previews: &Mutex<HashMap<String, PreviewRecord>>,
    preview_id: &str,
    categories: &[Category],
) -> AppResult<PreviewRecord> {
    let mut state = previews
        .lock()
        .map_err(|_| AppError::Unavailable("清理预览状态不可用".into()))?;
    let now = Instant::now();
    state.retain(|_, record| record.expires > now);
    let Some(record) = state.remove(preview_id) else {
        return Err(AppError::Conflict("PREVIEW_EXPIRED".into()));
    };
    if categories
        .iter()
        .any(|category| !record.categories.contains_key(category))
    {
        return Err(AppError::Validation("清理类别不属于此预览".into()));
    }
    Ok(record)
}

#[derive(Default)]
pub(crate) struct Scan {
    pub(crate) candidates: Vec<Candidate>,
    pub(crate) protected: u64,
    pub(crate) skipped: u64,
    pub(crate) known_bytes: u64,
    pub(crate) known_files: u64,
    pub(crate) incomplete: bool,
}

pub(crate) struct ScanError {
    pub(crate) code: String,
    pub(crate) message: String,
}

pub(crate) fn scan_shelf_temporaries(root: &Path) -> AppResult<Scan> {
    let mut total = Scan::default();
    for sub in ["files", "images", "thumbs"] {
        let scan = scan_shelf_temporary_directory(root, sub, MAX_SCAN_ENTRIES, SCAN_TIME_BUDGET)?;
        total.candidates.extend(scan.candidates);
        total.protected = total.protected.saturating_add(scan.protected);
        total.skipped = total.skipped.saturating_add(scan.skipped);
        total.known_bytes = total.known_bytes.saturating_add(scan.known_bytes);
        total.known_files = total.known_files.saturating_add(scan.known_files);
        total.incomplete |= scan.incomplete;
    }
    Ok(total)
}
