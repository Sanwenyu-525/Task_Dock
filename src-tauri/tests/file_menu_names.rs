use std::{fs, sync::Barrier, thread};
use task_dock_lib::error::AppError;
use task_dock_lib::file_workspace::{create_dir, create_file, rename};
use uuid::Uuid;

#[test]
fn concurrent_creators_have_one_winner_and_preserve_its_contents() {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let barrier = Barrier::new(8);
    let winners = thread::scope(|scope| {
        let threads: Vec<_> = (0..8)
            .map(|_| {
                scope.spawn(|| {
                    barrier.wait();
                    match create_file(&dir, "空白.md") {
                        Ok(path) => {
                            fs::write(path, "first").unwrap();
                            1
                        }
                        Err(AppError::Conflict(_)) => 0,
                        result => panic!("unexpected creation result: {result:?}"),
                    }
                })
            })
            .collect();
        threads
            .into_iter()
            .map(|t| t.join().unwrap())
            .sum::<usize>()
    });
    assert_eq!(winners, 1);
    assert_eq!(fs::read(dir.join("空白.md")).unwrap(), b"first");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn naming_conflicts_preserve_both_objects_and_case_only_rename_works() {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    create_dir(&dir, "Folder").unwrap();
    assert!(matches!(
        create_dir(&dir, "Folder"),
        Err(AppError::Conflict(_))
    ));
    let source = create_file(&dir, "Source.txt").unwrap();
    fs::write(&source, b"source").unwrap();
    fs::write(dir.join("target.txt"), b"target").unwrap();
    assert!(matches!(
        rename(&source, "target.txt"),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(fs::read(dir.join("target.txt")).unwrap(), b"target");
    let renamed = rename(&source, "source.txt").unwrap();
    assert_eq!(fs::read(renamed).unwrap(), b"source");
    assert!(fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .any(|e| e.file_name() == "source.txt"));
    fs::remove_dir_all(dir).unwrap();
}
