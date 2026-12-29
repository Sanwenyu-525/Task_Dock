use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

// Cargo may reuse the compiled build script when worktrees share a target directory.
fn package_manifest_dir() -> PathBuf {
    PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR")
            .expect("CARGO_MANIFEST_DIR must be provided by Cargo at build-script runtime"),
    )
}

fn main() {
    // Re-run target-specific linker output when optional binaries are added or removed.
    println!("cargo:rerun-if-changed=Cargo.toml");
    // Tao/WebView2 must start on the main thread. Reserve stack in the PE header
    // for native startup and IPC dispatch, including unoptimized Windows builds.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        println!("cargo:rustc-link-arg-bin=task-dock=/STACK:8388608");
    }
    emit_build_info();
    emit_test_manifest();
    println!("cargo:rerun-if-changed=app-manifest.xml");
    // Windows 资源嵌入会按 ANSI 代码页重写清单；清单声明为 UTF-8，含非 ASCII 字符时
    // 会产生非法 XML，导致进程启动阶段报 SideBySide 激活上下文错误。这里阻止回归。
    if !include_str!("app-manifest.xml").is_ascii() {
        panic!("src-tauri/app-manifest.xml 必须为纯 ASCII（非 ASCII 字符会破坏内嵌清单的 UTF-8 编码）");
    }
    // 在自定义应用清单中写入稀疏包身份元数据（<msix>），
    // 与 src-tauri/msix/AppxManifest.xml 保持一致；同时保留 Tauri 默认清单内容。
    let windows_attributes = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("app-manifest.xml"));
    let attributes = tauri_build::Attributes::new().windows_attributes(windows_attributes);
    tauri_build::try_build(attributes).expect("failed to run tauri build script");
}

/// Rust 测试 exe 不会继承 Tauri 主程序的 manifest。`rfd`（tauri-plugin-dialog
/// 的 Windows 后端）静态引用 `comctl32!TaskDialogIndirect`，该导出只存在于
/// Common-Controls v6；缺少 manifest 时测试进程在加载阶段即 0xC0000139
/// STATUS_ENTRYPOINT_NOT_FOUND（主程序正常）。这里把 manifest 编成 .res 资源，
/// 只链接到测试目标（`rustc-link-arg-tests`），不改变发布二进制。
///
/// 说明：直接用 `/MANIFESTINPUT` 链接参数会被 rustc 的默认 manifest 策略覆盖，
/// 因此走 rc.exe → .res → 资源链接的路径。
#[cfg(windows)]
fn emit_test_manifest() {
    let manifest_dir = package_manifest_dir();
    let rc = manifest_dir.join("tests-manifest.rc");
    println!("cargo:rerun-if-changed={}", rc.display());
    println!(
        "cargo:rerun-if-changed={}",
        manifest_dir.join("tests.manifest").display()
    );
    println!("cargo:rerun-if-env-changed=TASK_DOCK_TEST_MANIFEST");
    if let Err(err) =
        embed_resource::compile_for_tests(&rc, embed_resource::NONE).manifest_required()
    {
        // 不阻断非测试构建（例如没有 rc.exe 的环境）；测试 exe 若因此仍是旧
        // 状态，会在运行阶段以明确的 STATUS_ENTRYPOINT_NOT_FOUND 暴露。
        eprintln!("embed test manifest failed: {err:?}");
        return;
    }

    // `cargo:rustc-link-arg-tests` 只覆盖 test target，不覆盖 `cargo test --lib`
    // 生成的 lib test。需要验证 lib test 时显式设置 TASK_DOCK_TEST_MANIFEST=1，
    // 把同一个 .lib 复制到 target/<profile>/ 并用 rustc-link-arg 链入全部目标；
    // 不设置时发布二进制与普通 cargo build 不受影响。
    if std::env::var_os("TASK_DOCK_TEST_MANIFEST").is_none() {
        return;
    }
    let out_dir =
        PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR is set by cargo for build scripts"));
    // embed-resource 在 MSVC 工具链产出 tests-manifest.lib，在 GNU windres 下产出
    // libtests-manifest.a；两者都能作为 rustc-link-arg 直接传给链接器。
    let built = ["tests-manifest.lib", "libtests-manifest.a"]
        .into_iter()
        .map(|name| out_dir.join(name))
        .find(|path| path.is_file());
    let stable = out_dir
        .ancestors()
        .nth(3)
        .unwrap_or(out_dir.as_path())
        .join("tests-manifest.lib");
    match built {
        Some(built) => match std::fs::copy(&built, &stable) {
            Ok(_) => println!("cargo:rustc-link-arg={}", stable.display()),
            Err(err) => eprintln!(
                "copy test manifest lib to {} failed: {err:?}",
                stable.display()
            ),
        },
        None => eprintln!("test manifest resource not found under {}", out_dir.display()),
    }
}

#[cfg(not(windows))]
fn emit_test_manifest() {}

/// 构建溯源：三处版本号相同（0.5.0）无法区分不同构建，因此在编译期注入
/// 短 commit 与构建时间，由 `commands::system::performance_diagnostics`
/// 的 `build` 字段返回（本地诊断面板，不写公开日志）。
fn emit_build_info() {
    let manifest_dir = package_manifest_dir();
    let repo_root = manifest_dir
        .join("..")
        .canonicalize()
        .unwrap_or_else(|_| manifest_dir.join(".."));
    emit_git_watch_paths(&repo_root);

    let commit = git_output(&repo_root, &["rev-parse", "--short", "HEAD"])
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=TASK_DOCK_GIT_COMMIT={commit}");

    // 完整 commit 与短 commit 同源、同一次 build.rs 采集：详情弹窗要能区分
    // 「短号用于一行展示」与「40 位完整号用于追溯」。git 不可用时两者都为
    // unknown，前端不得用运行期 rev-parse 补造。
    let commit_full = git_output(&repo_root, &["rev-parse", "HEAD"])
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=TASK_DOCK_GIT_COMMIT_FULL={commit_full}");

    // 轻量 dirty 标记：只表示构建时是否存在未提交的已跟踪修改
    //（未跟踪文件不计入，避免 .screenshots/ 等长期未跟踪项恒为脏）。
    // 不做全仓哈希；git 不可用时报 unknown，不误判为干净。
    let dirty = match git_status_dirty(&repo_root) {
        Some(true) => "true",
        Some(false) => "false",
        None => "unknown",
    };
    println!("cargo:rustc-env=TASK_DOCK_GIT_DIRTY={dirty}");

    let built_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    println!("cargo:rustc-env=TASK_DOCK_BUILD_TIME={built_at}");
}

fn git_status_dirty(repo_root: &Path) -> Option<bool> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo_root)
        .args(["status", "--porcelain", "--untracked-files=no"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(
        String::from_utf8(output.stdout)
            .ok()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false),
    )
}

fn git_output(repo_root: &Path, args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo_root)
        .args(args)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn git_path(repo_root: &Path, path: &str) -> Option<PathBuf> {
    let resolved = git_output(repo_root, &["rev-parse", "--git-path", path])?;
    let path = PathBuf::from(resolved);
    Some(if path.is_absolute() {
        path
    } else {
        repo_root.join(path)
    })
}

fn emit_git_watch_paths(repo_root: &Path) {
    let Some(head_path) = git_path(repo_root, "HEAD") else {
        return;
    };
    println!("cargo:rerun-if-changed={}", head_path.display());

    if let Ok(head) = std::fs::read_to_string(&head_path) {
        if let Some(reference) = head.trim().strip_prefix("ref:") {
            if let Some(reference_path) = git_path(repo_root, reference.trim()) {
                println!("cargo:rerun-if-changed={}", reference_path.display());
            }
        }
    }

    // A packed branch ref can move without a loose refs/heads/<name> file.
    if let Some(packed_refs_path) = git_path(repo_root, "packed-refs") {
        println!("cargo:rerun-if-changed={}", packed_refs_path.display());
    }
}
