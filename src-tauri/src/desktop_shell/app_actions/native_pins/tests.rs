use super::*;
use std::collections::VecDeque;

struct FakeIo {
    reads: VecDeque<Option<TaskbarPinsRead>>,
    verb_result: Result<bool, RequestError>,
    fallback_result: Result<(), RequestError>,
    verbs: Vec<(String, ShellVerb)>,
    fallback_pin: usize,
    fallback_unpin: Vec<(String, String)>,
    unresolved: HashSet<String>,
    target_available: bool,
}
impl FakeIo {
    fn new(reads: Vec<Option<TaskbarPinsRead>>, verb_result: Result<bool, RequestError>) -> Self {
        Self {
            reads: reads.into(),
            verb_result,
            fallback_result: Ok(()),
            verbs: vec![],
            fallback_pin: 0,
            fallback_unpin: vec![],
            unresolved: HashSet::new(),
            target_available: true,
        }
    }
    fn submissions(&self) -> usize {
        self.verbs.len() + self.fallback_pin + self.fallback_unpin.len()
    }
}
impl PinIo for FakeIo {
    fn read(&mut self) -> Option<TaskbarPinsRead> {
        self.reads.pop_front().flatten()
    }
    fn identities(&mut self, pins: &[TaskbarPin]) -> Vec<Option<Identity>> {
        // These are injected *strict* getter results, not production presentation data.
        pins.iter()
            .map(|pin| {
                let launch = (!self.unresolved.contains(&pin.key) && !pin.exe_path.is_empty())
                    .then(|| StrictShortcutLaunch {
                        exe: pin.exe_path.clone(),
                        args: pin.launch_args.clone(),
                        cwd: pin.working_dir.clone(),
                    });
                actual_identity(pin, launch, r"C:\Windows\explorer.exe")
            })
            .collect()
    }
    fn exact_target(&mut self, pin: &TaskbarPin) -> Option<(String, String)> {
        self.target_available
            .then(|| (pin.shortcut_path.clone(), pin.app_user_model_id.clone()))
    }
    fn verb(&mut self, name: &str, verb: ShellVerb) -> Result<bool, RequestError> {
        self.verbs.push((name.into(), verb));
        self.verb_result.clone()
    }
    fn pin_fallback(&mut self, _app: &AppSpec) -> Result<(), RequestError> {
        self.fallback_pin += 1;
        self.fallback_result.clone()
    }
    fn unpin_fallback(&mut self, shortcut: &str, aumid: &str) -> Result<(), RequestError> {
        self.fallback_unpin.push((shortcut.into(), aumid.into()));
        self.fallback_result.clone()
    }
    fn pause(&mut self) {}
}
fn native(key: &str, args: &str, cwd: &str) -> TaskbarPin {
    TaskbarPin {
        key: key.into(),
        shortcut_path: format!(r"C:\FixturePins\{key}"),
        display_name: "Browser".into(),
        exe_path: r"C:\Fixture\Browser.exe".into(),
        launch_args: args.into(),
        working_dir: cwd.into(),
        app_user_model_id: String::new(),
    }
}
fn package() -> TaskbarPin {
    let aumid = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
    TaskbarPin {
        key: aumid.into(),
        shortcut_path: String::new(),
        display_name: "Calculator".into(),
        exe_path: String::new(),
        launch_args: String::new(),
        working_dir: String::new(),
        app_user_model_id: aumid.into(),
    }
}
fn app(args: &str, cwd: &str) -> AppSpec {
    AppSpec {
        name: "Browser".into(),
        identity: Identity::Exe(StrictShortcutLaunch {
            exe: r"C:\Fixture\Browser.exe".into(),
            args: args.into(),
            cwd: cwd.into(),
        }),
    }
}
fn read(source: PinSource, pins: Vec<TaskbarPin>) -> Option<TaskbarPinsRead> {
    Some(TaskbarPinsRead { source, pins })
}
fn full(pins: Vec<TaskbarPin>) -> Option<TaskbarPinsRead> {
    read(PinSource::ShellComplete, pins)
}
#[test]
fn untrusted_preflight_never_submits() {
    for state in [
        None,
        read(PinSource::ShellPartial, vec![]),
        read(PinSource::DirectoryPartial, vec![]),
        read(PinSource::LibraryFallback, vec![]),
        read(PinSource::Unknown, vec![]),
    ] {
        let mut io = FakeIo::new(vec![state.clone()], Ok(true));
        assert_eq!(pin(&mut io, &app("", "")), Err(NOT_READY.into()));
        assert_eq!(io.submissions(), 0);
        let mut io = FakeIo::new(vec![state], Ok(true));
        assert_eq!(unpin(&mut io, Some("A.lnk"), None), Err(NOT_READY.into()));
        assert_eq!(io.submissions(), 0);
    }
}
#[test]
fn accepted_or_fallback_unpin_unknown_partial_or_unchanged_not_success() {
    let a = native("A.lnk", "--work", "");
    for verb_result in [Ok(true), Ok(false)] {
        for readback in [
            None,
            read(PinSource::DirectoryPartial, vec![]),
            full(vec![a.clone()]),
        ] {
            let mut reads = vec![full(vec![a.clone()])];
            reads.extend(vec![readback; 4]);
            let mut io = FakeIo::new(reads, verb_result.clone());
            assert_eq!(unpin(&mut io, Some(&a.key), None), Err(UNCONFIRMED.into()));
            assert_eq!(
                io.verbs,
                vec![(a.shortcut_path.clone(), ShellVerb::UnpinTaskbar)]
            );
            assert_eq!(
                io.fallback_unpin.len(),
                usize::from(verb_result == Ok(false))
            );
        }
    }
}
#[test]
fn exact_native_unpin_removes_only_selected_key_with_other_profile_surviving() {
    let a = native("A.lnk", "--work", "");
    let b = native("B.lnk", "--home", "");
    let mut io = FakeIo::new(
        vec![full(vec![a.clone(), b.clone()]), full(vec![b])],
        Ok(false),
    );
    // Exact key can be removed even if presentation metadata was unavailable.
    io.unresolved.insert(a.key.clone());
    assert_eq!(unpin(&mut io, Some(&a.key), None), Ok(true));
    assert_eq!(io.fallback_unpin, vec![(a.shortcut_path, String::new())]);
    assert_eq!(io.verbs.len(), 1);
}
#[test]
fn duplicate_or_reused_native_key_never_confirms_inferred_absence() {
    let a = native("A.lnk", "--work", "");
    let changed = native("a.LNK", "--home", "");
    let mut io = FakeIo::new(vec![full(vec![a.clone(), changed.clone()])], Ok(true));
    assert_eq!(unpin(&mut io, Some(&a.key), None), Err(AMBIGUOUS.into()));
    assert_eq!(io.submissions(), 0);
    let mut reads = vec![full(vec![a.clone()])];
    reads.extend(vec![full(vec![changed]); 4]);
    let mut io = FakeIo::new(reads, Ok(true));
    assert_eq!(unpin(&mut io, Some(&a.key), None), Err(UNCONFIRMED.into()));
}
#[test]
fn pin_accepted_missing_prior_key_or_other_profile_not_success() {
    let prior = native("A.lnk", "--home", "");
    for verb_result in [Ok(true), Ok(false)] {
        for after in [
            None,
            read(PinSource::ShellPartial, vec![native("New.lnk", "", "")]),
            full(vec![prior.clone()]),
            full(vec![native("A.lnk", "", "")]),
            full(vec![native("B.lnk", "--work", "")]),
        ] {
            let mut reads = vec![full(vec![prior.clone()])];
            reads.extend(vec![after; 10]);
            let mut io = FakeIo::new(reads, verb_result.clone());
            assert_eq!(pin(&mut io, &app("", "")), Err(UNCONFIRMED.into()));
            assert_eq!(io.verbs.len(), 1);
            assert_eq!(io.fallback_pin, usize::from(verb_result == Ok(false)));
        }
    }
}

#[test]
fn ordinary_default_pin_then_alias_unpin_confirmed_without_other_profile() {
    let work = native("Work.lnk", "--work", r"C:\Fixture\Work");
    let normal = native("New.lnk", "", r"C:\Fixture");
    let target = app("", "");
    let initial = vec![work.clone()];
    let after = vec![work.clone(), normal.clone()];
    let mut io = FakeIo::new(vec![full(initial.clone()), full(after.clone())], Ok(false));
    assert_eq!(pin(&mut io, &target), Ok(true));
    assert_eq!(io.fallback_pin, 1);
    let mut io = FakeIo::new(vec![full(after), full(initial)], Ok(true));
    assert_eq!(unpin(&mut io, None, Some(&target)), Ok(true));
    assert_eq!(
        io.verbs,
        vec![(normal.shortcut_path, ShellVerb::UnpinTaskbar)]
    );
}
#[test]
fn explicit_cwd_and_profile_alias_match_exactly_or_refuse() {
    let a = native("A.lnk", "--work", r"C:\Fixture\Work");
    let b = native("B.lnk", "--work", r"C:\Fixture\Home");
    let mut io = FakeIo::new(
        vec![full(vec![a.clone(), b.clone()]), full(vec![b.clone()])],
        Ok(true),
    );
    assert_eq!(
        unpin(&mut io, None, Some(&app("--work", r"C:\Fixture\Work"))),
        Ok(true)
    );
    assert_eq!(io.verbs[0].0, a.shortcut_path);
    let mut io = FakeIo::new(vec![full(vec![a.clone(), b])], Ok(true));
    assert_eq!(
        unpin(&mut io, None, Some(&app("--work", ""))),
        Err(AMBIGUOUS.into())
    );
    assert_eq!(io.submissions(), 0);
    let mut io = FakeIo::new(
        vec![full(vec![
            native("Default.lnk", "", ""),
            native("Parent.lnk", "", r"C:\Fixture"),
        ])],
        Ok(true),
    );
    assert_eq!(
        unpin(&mut io, None, Some(&app("", ""))),
        Err(AMBIGUOUS.into())
    );
    assert_eq!(io.submissions(), 0);
}
#[test]
fn unsupported_customized_pin_never_submits() {
    for target in [app("--work", ""), app("", r"C:\Custom")] {
        let mut io = FakeIo::new(vec![full(vec![])], Ok(true));
        assert!(pin(&mut io, &target).unwrap_err().starts_with("未提交"));
        assert_eq!(io.submissions(), 0);
    }
}
#[test]
fn unresolved_metadata_rejects_alias_and_pin_without_using_display_fallback() {
    let a = native("A.lnk", "", "");
    let mut io = FakeIo::new(vec![full(vec![a.clone()])], Ok(true));
    io.unresolved.insert(a.key.clone());
    assert_eq!(
        unpin(&mut io, None, Some(&app("", ""))),
        Err(NOT_READY.into())
    );
    assert_eq!(io.submissions(), 0);
    let mut io = FakeIo::new(vec![full(vec![a.clone()])], Ok(true));
    io.unresolved.insert(a.key.clone());
    assert_eq!(pin(&mut io, &app("", "")), Err(NOT_READY.into()));
    assert_eq!(io.submissions(), 0);
}
#[test]
fn packaged_complete_success_and_partial_absence_never_confirm() {
    let p = package();
    let target = AppSpec {
        name: p.display_name.clone(),
        identity: Identity::Package(p.app_user_model_id.clone()),
    };
    let mut io = FakeIo::new(vec![full(vec![]), full(vec![p.clone()])], Ok(true));
    assert_eq!(pin(&mut io, &target), Ok(true));
    assert_eq!(
        io.verbs[0].0,
        format!("shell:AppsFolder\\{}", p.app_user_model_id)
    );
    let mut io = FakeIo::new(vec![full(vec![p.clone()]), full(vec![])], Ok(false));
    assert_eq!(unpin(&mut io, Some(&p.key), None), Ok(true));
    assert_eq!(
        io.fallback_unpin,
        vec![(String::new(), p.app_user_model_id.clone())]
    );
    let mut reads = vec![full(vec![p.clone()])];
    reads.extend(vec![read(PinSource::DirectoryPartial, vec![]); 4]);
    let mut io = FakeIo::new(reads, Ok(false));
    assert_eq!(unpin(&mut io, Some(&p.key), None), Err(UNCONFIRMED.into()));
}
#[test]
fn request_error_classification_no_automatic_second_mutation() {
    for error in [
        RequestError::NotSubmitted("prep".into()),
        RequestError::OutcomeUnknown("attempt".into()),
    ] {
        let expected = request_error(error.clone());
        let mut io = FakeIo::new(vec![full(vec![])], Err(error.clone()));
        assert_eq!(pin(&mut io, &app("", "")), Err(expected.clone()));
        assert_eq!(io.submissions(), 1);
        assert_eq!(io.fallback_pin, 0);
        let a = native("A.lnk", "", "");
        let mut io = FakeIo::new(vec![full(vec![a.clone()])], Err(error.clone()));
        assert_eq!(unpin(&mut io, Some(&a.key), None), Err(expected.clone()));
        assert_eq!(io.submissions(), 1);
        assert!(io.fallback_unpin.is_empty());
        let mut io = FakeIo::new(vec![full(vec![])], Ok(false));
        io.fallback_result = Err(error);
        assert_eq!(pin(&mut io, &app("", "")), Err(expected));
        assert_eq!(io.submissions(), 2);
    }
}
#[test]
fn missing_exact_target_never_falls_back_to_generic_exe() {
    let a = native("A.lnk", "", "");
    let mut io = FakeIo::new(vec![full(vec![a.clone()])], Ok(false));
    io.target_available = false;
    assert_eq!(unpin(&mut io, Some(&a.key), None), Err(NOT_READY.into()));
    assert_eq!(io.submissions(), 0);
}

#[test]
fn database_identity_accepts_only_visible_ordinary_application_not_installed_or_window() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn|{
    for (id,kind,target_type,hidden) in [("ordinary","app","application",0),("hidden","app","application",1),("window","window","application",0),("url","app","url",0)] {
        conn.execute(r"INSERT INTO navigation_targets(id,display_name,target_type,app_key,exe_path,launch_args,working_dir,shortcut_kind,hidden,created_at,updated_at) VALUES(?1,?1,?2,?1,'C:\Fixture\Browser.exe','--work','C:\Fixture\Work',?3,?4,'fixture','fixture')",rusqlite::params![id,target_type,kind,hidden])?;
    }
    Ok(())
 }).unwrap();
    let app = load_app(&db, "ordinary").unwrap();
    assert_eq!(
        app.identity,
        Identity::Exe(StrictShortcutLaunch {
            exe: r"C:\Fixture\Browser.exe".into(),
            args: "--work".into(),
            cwd: r"C:\Fixture\Work".into()
        })
    );
    for id in ["hidden", "window", "url", "installed:fixture", "missing"] {
        assert!(load_app(&db, id).is_err(), "{id}");
    }
}

#[test]
fn packaged_shortcut_requires_actual_explorer_apps_folder_launch() {
    let mut p = native("App.lnk", "", "");
    let aumid = package().app_user_model_id;
    let launch = StrictShortcutLaunch {
        exe: r"C:\Windows\explorer.exe".into(),
        args: format!("shell:AppsFolder\\{aumid}"),
        cwd: String::new(),
    };
    assert_eq!(
        actual_identity(&p, Some(launch.clone()), r"C:\Windows\explorer.exe"),
        Some(Identity::Package(aumid.clone()))
    );
    let mut custom = launch.clone();
    custom.cwd = r"C:\Fixture".into();
    assert_eq!(
        actual_identity(&p, Some(custom), r"C:\Windows\explorer.exe"),
        None
    );
    p.display_name = "Calculator".into();
    assert_eq!(actual_identity(&p, None, r"C:\Windows\explorer.exe"), None);
}
