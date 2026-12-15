use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{path::Path, sync::mpsc, thread, time::Duration};

fn hidden(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).is_ok_and(|relative| {
        relative
            .components()
            .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
    })
}

// Native notifications only invalidate the catalog. Rescanning is what tells
// us which paths still exist, regardless of how each OS reports a move.
pub fn watch(
    root: &Path,
    changed: impl Fn() + Send + 'static,
) -> notify::Result<RecommendedWatcher> {
    let (wake, pending) = mpsc::sync_channel(1);
    let watched = root.to_owned();
    let mut watcher = RecommendedWatcher::new(
        move |event: notify::Result<Event>| {
            // Reads by the catalog itself must not trigger another scan. Ignore
            // hidden entries (e.g. .git, Trash) just like the vault index does.
            if event.is_ok_and(|event| {
                !event.need_rescan()
                    && (matches!(event.kind, EventKind::Access(_))
                        || (!event.paths.is_empty()
                            && event.paths.iter().all(|path| hidden(&watched, path))))
            }) {
                return;
            }
            // Errors, dropped notifications and moves with only one visible
            // side are also reasons to reconcile with the actual directory.
            let _ = wake.try_send(());
        },
        Config::default().with_follow_symlinks(false),
    )?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    thread::spawn(move || {
        while pending.recv().is_ok() {
            // Coalesce create/write/rename bursts, without waiting forever
            // when a large copy or sync keeps producing more events.
            thread::sleep(Duration::from_millis(150));
            match pending.try_recv() {
                Err(mpsc::TryRecvError::Disconnected) => break,
                _ => changed(),
            }
        }
    });
    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn detects_external_copy_edit_move_and_delete_in_a_nested_folder() {
        let vault = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let folder = vault.path().join("Nested");
        fs::create_dir(&folder).unwrap();
        let source = outside.path().join("Source.md");
        fs::write(&source, "original").unwrap();
        let (send, receive) = mpsc::channel();
        let _watcher = watch(vault.path(), move || {
            let _ = send.send(());
        })
        .unwrap();
        let saw_change = || receive.recv_timeout(Duration::from_secs(8)).unwrap();
        let copy = folder.join("Copy.md");
        fs::copy(&source, &copy).unwrap();
        saw_change();
        fs::write(&copy, "edited").unwrap();
        saw_change();
        let moved = vault.path().join("Moved.md");
        fs::rename(&copy, &moved).unwrap();
        saw_change();
        fs::rename(&moved, outside.path().join("Trashed.md")).unwrap();
        saw_change();
        fs::write(&moved, "recreated").unwrap();
        saw_change();
        fs::remove_file(moved).unwrap();
        saw_change();
    }
}
