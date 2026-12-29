//! Native pin mutation has stronger authority than the tolerant display projection.
use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;

use super::{
    shell_verbs::{self, RequestError, ShellVerb, StrictShortcutLaunch},
    taskbar_pins::{self, PinSource, TaskbarPin, TaskbarPinsRead},
    AppContextAction,
};
use crate::{
    db::Db,
    navigation::{
        self,
        target_resolver::{get_target, NavTargetRow},
    },
};

const NOT_READY: &str = "未提交：Windows 固定列表或应用身份暂无法完整核验，请刷新后检查";
const UNCONFIRMED: &str =
    "系统固定请求已尝试，暂无法确认 Windows 固定列表结果；请先检查或刷新，不要重复提交";
const AMBIGUOUS: &str = "未提交：无法唯一确认该应用的 Windows 固定项，请在系统任务栏中核对";
static NATIVE_PIN_GATE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq)]
enum Identity {
    Exe(StrictShortcutLaunch),
    Package(String),
}
#[derive(Debug, Clone)]
struct AppSpec {
    name: String,
    identity: Identity,
}

fn key(s: &str) -> String {
    s.trim().to_lowercase()
}
fn path_key(s: &str) -> String {
    s.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}
fn exe_parent(exe: &str) -> String {
    path_key(
        Path::new(exe)
            .parent()
            .and_then(Path::to_str)
            .unwrap_or_default(),
    )
}
fn default_cwd(exe: &str, cwd: &str) -> bool {
    cwd.is_empty() || path_key(cwd) == exe_parent(exe)
}

impl AppSpec {
    fn from_row(row: NavTargetRow) -> Result<Self, String> {
        if row.hidden || row.target_type != "application" || row.shortcut_kind != "app" {
            return Err(AMBIGUOUS.into());
        }
        let identity = if !row.app_user_model_id.trim().is_empty() {
            if !row.launch_args.trim().is_empty()
                || !row.working_dir.trim().is_empty()
                || navigation::validate_aumid(&row.app_user_model_id).is_err()
            {
                return Err(AMBIGUOUS.into());
            }
            Identity::Package(row.app_user_model_id.trim().to_string())
        } else {
            if row.exe_path.trim().is_empty()
                || !Path::new(&row.exe_path).is_absolute()
                || !Path::new(&row.exe_path)
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
            {
                return Err(AMBIGUOUS.into());
            }
            Identity::Exe(StrictShortcutLaunch {
                exe: row.exe_path,
                args: row.launch_args,
                cwd: row.working_dir,
            })
        };
        Ok(Self {
            name: row.display_name,
            identity,
        })
    }
    fn supported_pin(&self) -> bool {
        match &self.identity {
            Identity::Package(_) => true,
            Identity::Exe(launch) => {
                launch.args.trim().is_empty() && default_cwd(&launch.exe, &launch.cwd)
            }
        }
    }
    fn pin_name(&self) -> String {
        match &self.identity {
            Identity::Package(aumid) => format!("shell:AppsFolder\\{aumid}"),
            Identity::Exe(launch) => launch.exe.clone(),
        }
    }
    fn matches(&self, actual: &Identity) -> bool {
        match (&self.identity, actual) {
            (Identity::Package(a), Identity::Package(b)) => key(a) == key(b),
            (Identity::Exe(a), Identity::Exe(b)) => {
                !a.exe.is_empty()
                    && path_key(&a.exe) == path_key(&b.exe)
                    && a.args.trim() == b.args.trim()
                    && if a.args.trim().is_empty() && a.cwd.trim().is_empty() {
                        default_cwd(&a.exe, &b.cwd)
                    } else {
                        path_key(&a.cwd) == path_key(&b.cwd)
                    }
            }
            _ => false,
        }
    }
}

fn complete(read: Option<TaskbarPinsRead>) -> Result<Vec<TaskbarPin>, String> {
    let read = read
        .filter(|read| read.source == PinSource::ShellComplete)
        .ok_or_else(|| NOT_READY.to_string())?;
    let mut keys = HashSet::new();
    if !read
        .pins
        .iter()
        .all(|pin| !key(&pin.key).is_empty() && keys.insert(key(&pin.key)))
    {
        return Err(AMBIGUOUS.into());
    }
    Ok(read.pins)
}

/// A packaged app may be represented directly or by its exact explorer AppsFolder shortcut.
/// Never infer it from app display name. Unknown identities remain unknown.
fn actual_identity(
    pin: &TaskbarPin,
    launch: Option<StrictShortcutLaunch>,
    explorer: &str,
) -> Option<Identity> {
    if !pin.app_user_model_id.trim().is_empty() && pin.shortcut_path.trim().is_empty() {
        return navigation::validate_aumid(&pin.app_user_model_id)
            .is_ok()
            .then(|| Identity::Package(pin.app_user_model_id.clone()));
    }
    let launch = launch?;
    if path_key(&launch.exe) == path_key(explorer)
        && launch
            .args
            .to_ascii_lowercase()
            .starts_with("shell:appsfolder\\")
    {
        let aumid = &launch.args["shell:AppsFolder\\".len()..];
        if navigation::validate_aumid(aumid).is_ok() && launch.cwd.is_empty() {
            return Some(Identity::Package(aumid.to_string()));
        }
        return None;
    }
    Some(Identity::Exe(launch))
}

trait PinIo {
    fn read(&mut self) -> Option<TaskbarPinsRead>;
    fn identities(&mut self, pins: &[TaskbarPin]) -> Vec<Option<Identity>>;
    fn exact_target(&mut self, pin: &TaskbarPin) -> Option<(String, String)>;
    fn verb(&mut self, name: &str, verb: ShellVerb) -> Result<bool, RequestError>;
    fn pin_fallback(&mut self, app: &AppSpec) -> Result<(), RequestError>;
    fn unpin_fallback(&mut self, shortcut: &str, aumid: &str) -> Result<(), RequestError>;
    fn pause(&mut self);
}
struct NativeIo;
impl PinIo for NativeIo {
    fn read(&mut self) -> Option<TaskbarPinsRead> {
        taskbar_pins::read_taskbar_pins(true)
    }
    fn identities(&mut self, pins: &[TaskbarPin]) -> Vec<Option<Identity>> {
        if pins.is_empty() {
            return Vec::new();
        }
        let paths = pins
            .iter()
            .map(taskbar_pins::checked_pin_shortcut)
            .collect();
        let launches = shell_verbs::read_pin_launches(paths);
        let explorer = std::env::var("WINDIR")
            .map(|dir| {
                Path::new(&dir)
                    .join("explorer.exe")
                    .to_string_lossy()
                    .into_owned()
            })
            .unwrap_or_else(|_| r"C:\Windows\explorer.exe".into());
        pins.iter()
            .zip(launches)
            .map(|(pin, launch)| actual_identity(pin, launch, &explorer))
            .collect()
    }
    fn exact_target(&mut self, pin: &TaskbarPin) -> Option<(String, String)> {
        if !pin.shortcut_path.is_empty() {
            return Some((taskbar_pins::checked_pin_shortcut(pin)?, String::new()));
        }
        navigation::validate_aumid(&pin.app_user_model_id).ok()?;
        Some((String::new(), pin.app_user_model_id.clone()))
    }
    fn verb(&mut self, name: &str, verb: ShellVerb) -> Result<bool, RequestError> {
        shell_verbs::invoke_request(name, verb)
    }
    fn pin_fallback(&mut self, app: &AppSpec) -> Result<(), RequestError> {
        match &app.identity {
            Identity::Package(a) => shell_verbs::pin_via_pinned_list(&app.name, "", a),
            Identity::Exe(launch) => shell_verbs::pin_via_pinned_list(&app.name, &launch.exe, ""),
        }
    }
    fn unpin_fallback(&mut self, shortcut: &str, aumid: &str) -> Result<(), RequestError> {
        shell_verbs::unpin_via_pinned_list(shortcut, aumid)
    }
    fn pause(&mut self) {
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

fn request_error(error: RequestError) -> String {
    match error {
        RequestError::NotSubmitted(_) => {
            "未提交：Windows 固定操作无法准备，请检查应用或刷新固定列表".into()
        }
        RequestError::OutcomeUnknown(_) => UNCONFIRMED.into(),
    }
}

fn exact_match(
    io: &mut impl PinIo,
    pins: &[TaskbarPin],
    app: &AppSpec,
) -> Result<Option<usize>, String> {
    let identities = io.identities(pins);
    // A missing/non-resolved row can hide another matching identity; enumeration complete != metadata complete.
    if identities.len() != pins.len() || identities.iter().any(Option::is_none) {
        return Err(NOT_READY.into());
    }
    let mut found = identities.iter().enumerate().filter_map(|(idx, identity)| {
        identity
            .as_ref()
            .filter(|value| app.matches(value))
            .map(|_| idx)
    });
    let result = found.next();
    if found.next().is_some() {
        return Err(AMBIGUOUS.into());
    }
    Ok(result)
}

fn pin(io: &mut impl PinIo, app: &AppSpec) -> Result<bool, String> {
    if !app.supported_pin() {
        return Err("未提交：暂不支持将自定义启动参数或工作目录转换成 Windows 固定项".into());
    }
    let before = complete(io.read())?;
    if exact_match(io, &before, app)?.is_some() {
        return Err("未提交：该应用已固定在 Windows 任务栏".into());
    }
    let existing: HashSet<_> = before.iter().map(|pin| key(&pin.key)).collect();
    if !io
        .verb(&app.pin_name(), ShellVerb::PinTaskbar)
        .map_err(request_error)?
    {
        io.pin_fallback(app).map_err(request_error)?;
    }
    for attempt in 0..10 {
        if let Ok(after) = complete(io.read()) {
            if let Ok(Some(idx)) = exact_match(io, &after, app) {
                if !existing.contains(&key(&after[idx].key)) {
                    return Ok(true);
                }
            }
        }
        if attempt < 9 {
            io.pause();
        }
    }
    Err(UNCONFIRMED.into())
}

fn unpin(
    io: &mut impl PinIo,
    native_key: Option<&str>,
    app: Option<&AppSpec>,
) -> Result<bool, String> {
    let before = complete(io.read())?;
    let selected = if let Some(native_key) = native_key {
        before.iter().find(|pin| key(&pin.key) == key(native_key))
    } else {
        exact_match(io, &before, app.ok_or_else(|| AMBIGUOUS.to_string())?)?.map(|idx| &before[idx])
    }
    .ok_or_else(|| AMBIGUOUS.to_string())?;
    let (shortcut, aumid) = io
        .exact_target(selected)
        .ok_or_else(|| NOT_READY.to_string())?;
    let name = if !shortcut.is_empty() {
        shortcut.clone()
    } else {
        format!("shell:AppsFolder\\{aumid}")
    };
    if !io
        .verb(&name, ShellVerb::UnpinTaskbar)
        .map_err(request_error)?
    {
        // Revalidate selected shortcut before the one allowed alternate native mutation.
        let (current_shortcut, current_aumid) = io
            .exact_target(selected)
            .ok_or_else(|| NOT_READY.to_string())?;
        if current_shortcut != shortcut || current_aumid != aumid {
            return Err(NOT_READY.into());
        }
        io.unpin_fallback(&shortcut, &aumid)
            .map_err(request_error)?;
    }
    for attempt in 0..4 {
        if let Ok(after) = complete(io.read()) {
            // A reused key is not absence; other same-exe/profile keys do not prevent confirmation.
            if !after.iter().any(|pin| key(&pin.key) == key(&selected.key)) {
                return Ok(true);
            }
        }
        if attempt < 3 {
            io.pause();
        }
    }
    Err(UNCONFIRMED.into())
}

fn load_app(db: &Db, target_id: &str) -> Result<AppSpec, String> {
    let row = get_target(db, target_id)
        .map_err(|_| NOT_READY.to_string())?
        .ok_or_else(|| AMBIGUOUS.to_string())?;
    AppSpec::from_row(row)
}

pub(super) fn run(db: &Db, target_id: &str, action: AppContextAction) -> Result<bool, String> {
    // A process-local gate prevents overlapping menu requests between preflight and readback.
    // This is not a lock on Explorer/other applications, nor a DB/STATE lock.
    let _gate=NATIVE_PIN_GATE.try_lock().map_err(|error| match error {
        std::sync::TryLockError::WouldBlock => "未提交：另一项 Windows 固定操作正在确认，请稍后刷新".to_string(),
        std::sync::TryLockError::Poisoned(_) => "未提交：上一项 Windows 固定操作异常，状态未确认；请检查系统固定列表，必要时重启应用后操作".to_string(),
    })?;
    let target_id = target_id.trim();
    let mut io = NativeIo;
    if let Some(native_key) = taskbar_pins::pin_key_from_target_id(target_id) {
        return match action {
            AppContextAction::UnpinTaskbar => unpin(&mut io, Some(native_key), None),
            _ => Err("未提交：请刷新检查该 Windows 固定项".into()),
        };
    }
    let app = load_app(db, target_id)?;
    match action {
        AppContextAction::PinTaskbar => {
            if let Identity::Exe(launch) = &app.identity {
                navigation::validate_exe_path(&launch.exe).map_err(|_| NOT_READY.to_string())?;
            }
            pin(&mut io, &app)
        }
        AppContextAction::UnpinTaskbar => unpin(&mut io, None, Some(&app)),
        _ => Err("不支持的应用操作".into()),
    }
}

#[cfg(test)]
mod tests;
