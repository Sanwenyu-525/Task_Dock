//! Rank registry evidence for the *fallback* only; never execute a command here.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum Rank {
    DirectoryAndName,
    ExactIcon,
}

// Pure textual normalization. Reject unsupported paths rather than guessing or touching disk.
fn path(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let raw = raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')).unwrap_or(raw);
    let p = raw.replace('/', "\\").to_lowercase();
    let p = p.trim_end_matches('\\');
    let b = p.as_bytes();
    let parts = if p.starts_with(r"\\") {
        let rest = &p[2..];
        if rest.starts_with(r"?\") || rest.starts_with(r".\") || rest.split('\\').count() < 3 {
            return None;
        }
        rest
    } else if b.len() > 3 && b[0].is_ascii_alphabetic() && &b[1..3] == b":\\" {
        &p[3..]
    } else {
        return None;
    };
    if parts.split('\\').any(|part| part.is_empty() || part == "." || part == ".." ||
        part.ends_with(['.', ' ']) || part.contains(['"', ':', '%', '*', '?', '<', '>', '|']) ||
        part.chars().any(char::is_control)) {
        return None;
    }
    Some(p.to_owned())
}

fn icon_path(raw: &str) -> Option<String> {
    // A comma can be part of an actual filename. Strip only a numeric resource index.
    let file = raw.rsplit_once(',').and_then(|(p, i)| i.trim().parse::<i32>().ok().map(|_| p))
        .unwrap_or(raw);
    path(file)
}

fn rank(app: &str, exe: &str, install: &str, icon: &str, display: &str) -> Option<Rank> {
    let exe = path(exe)?;
    if !exe.ends_with(".exe") {
        return None;
    }
    let dir = if install.trim().is_empty() { None } else { Some(path(install)?) };
    if let Some(dir) = &dir {
        if !exe.strip_prefix(dir.as_str()).is_some_and(|rest| rest.starts_with('\\')) {
            return None; // registered directory conflicts with the target
        }
    }
    if !icon.trim().is_empty() {
        let icon = icon_path(icon)?;
        if icon == exe {
            return Some(Rank::ExactIcon);
        }
        // A different executable is contrary evidence; non-executable icon resources
        // can support the name+directory fallback only inside the same installation.
        let dir = dir.as_ref()?;
        if !(icon.ends_with(".ico") || icon.ends_with(".dll"))
            || !icon.strip_prefix(dir.as_str()).is_some_and(|rest| rest.starts_with('\\')) {
            return None;
        }
    }
    let (parent, _) = exe.rsplit_once('\\')?;
    (dir.as_deref() == Some(parent) && !app.trim().is_empty()
        && app.trim().to_lowercase() == display.trim().to_lowercase())
        .then_some(Rank::DirectoryAndName)
}

#[cfg(test)]
pub(super) fn matches_identity(app: &str, exe: &str, install: &str, icon: &str, display: &str) -> bool {
    rank(app, exe, install, icon, display).is_some()
}

/// 只有单个可辨识 EXE 能进入直接启动，不展开环境变量、脚本、搜索路径或命令链。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Program {
    SystemMsi,
    Absolute(String),
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct InteractiveLaunch {
    pub(super) program: Program,
    pub(super) args: Vec<String>,
}

fn known_noninteractive(argument: &str, msi: bool) -> bool {
    let arg = argument.to_ascii_lowercase();
    let key = arg.split(['=', ':']).next().unwrap_or_default();
    if matches!(key,
        "/s" | "-s" | "/q" | "-q" | "/qn" | "/qb" | "/qr" |
        "/quiet" | "-quiet" | "--quiet" | "/silent" | "-silent" | "--silent" |
        "/verysilent" | "-verysilent" | "--verysilent" | "/passive" | "--passive" |
        "/unattended" | "-unattended" | "--unattended" | "--unattendedmodeui" |
        "/noninteractive" | "-noninteractive" | "--noninteractive" | "--non-interactive" |
        "/noui" | "-noui" | "--no-ui" | "--headless" | "--assume-yes" | "--yes"
    ) || matches!(arg.as_str(), "silent" | "unattended" | "silent=1" | "unattended=1") {
        return true;
    }
    // MSI /q* (except explicit full UI) includes quiet/basic/reduced/no-UI modes.
    msi && ((arg.starts_with("/q") || arg.starts_with("-q"))
        && !matches!(arg.as_str(), "/qf" | "/qf+" | "-qf" | "-qf+")
        || matches!(arg.as_str(), "uilevel=2" | "uilevel=3" | "uilevel=4"))
}

/// 纯解析，复用项目现有 Windows 参数分割，不调用 registry、Shell 或进程。
pub(super) fn interactive_launch(command: &str) -> Option<InteractiveLaunch> {
    if command.len() > 32767 || command.chars().any(char::is_control) {
        return None;
    }
    let command = command.trim();
    let first = if let Some(quoted) = command.strip_prefix('"') {
        let (program, tail) = quoted.split_once('"')?;
        if !tail.is_empty() && !tail.starts_with(char::is_whitespace) {
            return None;
        }
        program
    } else {
        command.split_whitespace().next()?
    };
    let mut argv = crate::navigation::split_launch_args(command).into_iter();
    if argv.next()?.as_str() != first || first.contains('"') {
        return None;
    }
    let args: Vec<String> = argv.collect();
    let lower = first.to_ascii_lowercase();
    let (program, msi) = if matches!(lower.as_str(), "msiexec" | "msiexec.exe") {
        // 仅此已知裸系统程序映射到受信 System32，不使用 PATH 搜索。
        (Program::SystemMsi, true)
    } else {
        let normalized = path(first)?;
        // 直接执行只接受本地盘符绝对 exe，拒绝 UNC、无法确认的脚本解释器或 shell wrapper。
        if normalized.starts_with(r"\\") || !normalized.ends_with(".exe") {
            return None;
        }
        let name = normalized.rsplit('\\').next()?;
        if matches!(name,
            "cmd.exe" | "powershell.exe" | "pwsh.exe" | "wscript.exe" | "cscript.exe" |
            "mshta.exe" | "rundll32.exe" | "regsvr32.exe" | "explorer.exe" | "dllhost.exe" |
            "bash.exe" | "sh.exe" | "wsl.exe" | "python.exe" | "pythonw.exe" | "node.exe" |
            "msbuild.exe" | "schtasks.exe"
        ) { return None; }
        (Program::Absolute(first.to_owned()), name == "msiexec.exe")
    };
    if args.iter().any(|arg| known_noninteractive(arg, msi)
        || matches!(arg.as_str(), "&" | "&&" | "|" | "||" | ">" | ">>" | "<" | "2>&1")) {
        return None;
    }
    Some(InteractiveLaunch { program, args })
}

#[derive(Default)]
pub(super) struct Candidates {
    best: Option<(Rank, Option<String>)>,
    tied: bool,
}

impl Candidates {
    pub(super) fn consider(&mut self, app: &str, exe: &str, install: &str,
        icon: &str, display: &str, interactive: Option<String>) {
        let Some(rank) = rank(app, exe, install, icon, display) else { return };
        match self.best.as_ref().map(|(current, _)| *current) {
            Some(current) if current > rank => (),
            Some(current) if current == rank => self.tied = true,
            _ => {
                self.best = Some((rank, interactive));
                self.tied = false;
            }
        }
    }

    pub(super) fn finish(self) -> Option<String> {
        if self.tied {
            return None;
        }
        // Missing standard command on the best candidate must not promote a weaker product.
        self.best?.1.filter(|s| !s.trim().is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const DIR: &str = r"C:\Fixture\Product B";
    const EXE: &str = r"C:\Fixture\Product B\app.exe";
    type Row<'a> = (&'a str, &'a str, &'a str, Option<&'a str>);

    fn select(rows: &[Row<'_>]) -> Option<String> {
        let mut candidates = Candidates::default();
        for &(dir, icon, display, cmd) in rows {
            candidates.consider("App", EXE, dir, icon, display, cmd.map(str::to_owned));
        }
        candidates.finish()
    }

    #[test]
    fn exact_identity_wins_regardless_of_enumeration_order() {
        let weak = (DIR, "", "App", Some("TOKEN_SECONDARY"));
        let exact = (DIR, EXE, "Localized title", Some("TOKEN_EXACT"));
        let unrelated = (r"C:\Fixture", "", "Suite", Some("TOKEN_WRONG"));
        for rows in [[weak, unrelated, exact], [exact, unrelated, weak], [unrelated, weak, exact]] {
            assert_eq!(select(&rows).as_deref(), Some("TOKEN_EXACT"));
        }
    }

    #[test]
    fn directory_requires_direct_parent_and_exact_display_name() {
        assert_eq!(select(&[(DIR, "", "APP", Some("TOKEN_NORMAL"))]).as_deref(), Some("TOKEN_NORMAL"));
        assert_eq!(select(&[(DIR, "", "Different", Some("TOKEN_WRONG"))]), None);
        assert_eq!(select(&[(r"C:\Fixture", "", "App", Some("TOKEN_WRONG"))]), None);
        assert_eq!(select(&[("", "", "App", Some("TOKEN_WRONG"))]), None);
    }

    #[test]
    fn contradictory_paths_and_prefix_siblings_do_not_authorize() {
        assert_eq!(select(&[(r"C:\Fixture\Product", EXE, "App", Some("TOKEN_WRONG"))]), None);
        assert_eq!(select(&[(DIR, r"C:\Fixture\Product B\other.exe", "App", Some("TOKEN_WRONG"))]), None);
        assert_eq!(select(&[(DIR, r"C:\Else\other.ico", "App", Some("TOKEN_WRONG"))]), None);
        assert_eq!(select(&[(DIR, r"C:\Fixture\Product B\app.ico", "App", Some("TOKEN_OK"))]).as_deref(),
            Some("TOKEN_OK"));
    }

    #[test]
    fn competing_top_records_never_resolve_even_if_commands_match() {
        let a = (DIR, EXE, "App", Some("TOKEN_A"));
        let b = (DIR, EXE, "App", Some("TOKEN_B"));
        assert_eq!(select(&[a, b]), None);
        assert_eq!(select(&[b, a]), None);
        assert_eq!(select(&[a, a]), None);
        assert_eq!(select(&[(DIR, "", "App", Some("TOKEN_LOWER")),
                             (DIR, "", "App", None), a]).as_deref(), Some("TOKEN_A"));
    }

    #[test]
    fn missing_interactive_command_cannot_select_a_weaker_record() {
        let weak = (DIR, "", "App", Some("TOKEN_WRONG"));
        for missing in [None, Some("  ")] {
            let strongest = (DIR, EXE, "App", missing);
            assert_eq!(select(&[weak, strongest]), None);
            assert_eq!(select(&[strongest, weak]), None);
        }
    }

    #[test]
    fn actual_icon_commas_quoted_resource_numbers_and_case_are_supported() {
        let exe = r"C:\Fixture\App, B.EXE";
        assert_eq!(rank("App", exe, "", r#""c:/fixture/app, b.exe",-123"#, "Other"),
                   Some(Rank::ExactIcon));
        assert!(rank("App", exe, "", r"C:\Fixture\..\App, B.exe,0", "App").is_none());
        assert!(rank("App", exe, "", r"C:\Fixture\App, B.exe,broken", "App").is_none());
    }
    #[test]
    fn interactive_registry_options_preserve_quoted_arguments_and_msi_product() {
        assert_eq!(interactive_launch(r#""C:\Fixture Product\uninstall.exe" --mode interactive "Fixture Section""#),
            Some(InteractiveLaunch {
                program: Program::Absolute(r"C:\Fixture Product\uninstall.exe".into()),
                args: vec!["--mode".into(), "interactive".into(), "Fixture Section".into()],
            }));
        assert_eq!(interactive_launch("MsiExec.exe /X{FIXTURE-ONLY} /qf"),
            Some(InteractiveLaunch { program: Program::SystemMsi, args: vec!["/X{FIXTURE-ONLY}".into(), "/qf".into()] }));
    }

    #[test]
    fn known_silent_modes_and_non_direct_commands_are_not_launchable() {
        for command in [
            r#""C:\Fixture Product\uninstall.exe" /S"#,
            r#""C:\Fixture Product\uninstall.exe" --silent"#,
            "msiexec.exe /X{FIXTURE-ONLY} /qn",
            "msiexec.exe /X{FIXTURE-ONLY} /qb!",
            r"C:\Fixture Product\uninstall.exe",
            r"C:\Fixture\cmd.exe /C TOKEN_FIXTURE_ONLY",
            r"C:\Fixture\powershell.exe --interactive",
            r#""C:\Fixture\uninstall.exe" --interactive & TOKEN_FIXTURE_ONLY"#,
        ] {
            assert!(interactive_launch(command).is_none(), "unsafe fixture command accepted");
        }
    }

    #[test]
    fn malformed_first_token_and_remote_program_are_not_launchable() {
        for command in [r#""C:\Fixture\uninstall.exe"#, r#""C:\Fixture\uninstall.exe"extra"#,
            r"\\FixtureServer\share\uninstall.exe", "uninstall.exe --interactive", r"C:\Fixture\uninstall.cmd"] {
            assert!(interactive_launch(command).is_none());
        }
    }

}
