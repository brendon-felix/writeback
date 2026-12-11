use serde::Serialize;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

pub const EXTENSIONS: &[&str] = &["md", "markdown", "txt"];

pub fn supported(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            EXTENSIONS
                .iter()
                .any(|known| ext.eq_ignore_ascii_case(known))
        })
}

pub fn resolve(path: &str, base: &Path, home: &Path) -> PathBuf {
    let path = Path::new(path);
    if path == Path::new("~") {
        home.to_owned()
    } else if let Ok(rest) = path.strip_prefix("~") {
        home.join(rest)
    } else {
        base.join(path)
    }
}

#[derive(Serialize)]
pub struct Match {
    path: String,
    label: String,
}

fn score(text: &str, query: &str) -> Option<usize> {
    if text == query {
        return Some(0);
    }
    if let Some(at) = text.find(query) {
        return Some(1 + at + text.len() / 8);
    }
    let mut chars = text.char_indices();
    let mut first = None;
    let mut last = 0;
    for wanted in query.chars() {
        let (at, _) = chars.find(|(_, ch)| *ch == wanted)?;
        first.get_or_insert(at);
        last = at;
    }
    Some(200 + last - first.unwrap_or(0) + text.len() / 8)
}

pub fn find(root: &Path, query: &str) -> Vec<Match> {
    let query = query.to_lowercase().replace('\\', "/");
    let mut results = Vec::new();
    for entry in WalkDir::new(root)
        .max_depth(8)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|e| {
            e.depth() == 0
                || (!e.file_name().to_string_lossy().starts_with('.')
                    && !matches!(
                        e.file_name().to_str(),
                        Some("node_modules" | "target" | "Library")
                    ))
        })
        .take(20_000)
        .filter_map(std::result::Result::ok)
    {
        if !entry.file_type().is_file() || !supported(entry.path()) {
            continue;
        }
        let Some(path) = entry.path().to_str() else {
            continue;
        };
        let label = entry
            .path()
            .strip_prefix(root)
            .unwrap_or(entry.path())
            .to_string_lossy();
        let label_lower = label.to_lowercase().replace('\\', "/");
        let basename = entry.file_name().to_string_lossy().to_lowercase();
        if let Some(rank) =
            score(&basename, &query).or_else(|| score(&label_lower, &query).map(|s| s + 400))
        {
            results.push((rank, label.into_owned(), path.to_owned()));
        }
    }
    results.sort_unstable();
    results
        .into_iter()
        .take(40)
        .map(|(_, label, path)| Match { path, label })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn resolves_home_and_relative_paths() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let base = home.join("notes");
        fs::create_dir(&base).unwrap();
        let file = home.join("Test File.md");
        fs::write(&file, "test").unwrap();
        for path in ["../Test File.md", "~/Test File.md", file.to_str().unwrap()] {
            assert_eq!(
                resolve(path, &base, home).canonicalize().unwrap(),
                file.canonicalize().unwrap()
            );
        }
        assert_eq!(resolve("./New.md", &base, home), base.join("New.md"));
    }

    #[test]
    fn finds_subsequences_and_prefers_filenames() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir(tmp.path().join("course")).unwrap();
        for path in [
            "Design.md",
            "course/Desk Design.markdown",
            "Design.pdf",
            ".Design.md",
        ] {
            fs::write(tmp.path().join(path), "").unwrap();
        }
        let results = find(tmp.path(), "dsgn");
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].label, "Design.md");
        assert_eq!(find(tmp.path(), "course/desk").len(), 1);
    }
}
