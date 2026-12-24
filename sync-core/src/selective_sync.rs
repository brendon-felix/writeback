use std::collections::HashSet;

use unicode_normalization::{is_nfc, UnicodeNormalization};

/// Literal vault-relative paths excluded from syncing, including their descendants.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Exclusions {
    paths: HashSet<String>,
}

impl Exclusions {
    /// Parse one path per line (LF or CRLF). Empty lines are ignored, and all
    /// other whitespace is treated literally. An invalid entry rejects the list.
    pub fn new(input: &str) -> Result<Self, String> {
        let mut paths = HashSet::new();
        for (index, line) in input.lines().enumerate() {
            if line.is_empty() {
                continue;
            }
            validate_path(line)
                .map_err(|error| format!("exclusion line {}: {error}", index + 1))?;
            paths.insert(line.to_owned());
        }
        Ok(Self { paths })
    }

    /// Whether a valid path matches an exclusion or is below it at a `/`
    /// boundary. Matching is case-sensitive and does not normalize Unicode.
    /// Invalid paths are not members; reject them separately before syncing.
    pub fn contains(&self, mut path: &str) -> bool {
        if validate_path(path).is_err() {
            return false;
        }
        loop {
            if self.paths.contains(path) {
                return true;
            }
            match path.rsplit_once('/') {
                Some((parent, _)) => path = parent,
                None => return false,
            }
        }
    }
}

/// Validate the lexical form of a portable, slash-separated vault-relative path.
/// This does not inspect the filesystem for symlinks or name collisions.
pub fn validate_path(path: &str) -> Result<(), String> {
    for component in path.split('/') {
        if component.is_empty() {
            return Err("path must be relative with no empty components".into());
        }
        if component.starts_with('.') {
            return Err("hidden and dot path components are not allowed".into());
        }
        if component.len() > 255 {
            return Err("path components must be at most 255 UTF-8 bytes".into());
        }
        if component.ends_with(['.', ' ']) {
            return Err("path components must not end with a dot or space".into());
        }
        if component
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '\\' | '|' | '?' | '*'))
        {
            return Err("path contains a control character or non-portable punctuation".into());
        }
        if is_windows_device_name(component) {
            return Err("path contains a reserved Windows device name".into());
        }
    }
    Ok(())
}

fn is_windows_device_name(component: &str) -> bool {
    // These names remain reserved before an extension, and regardless of case.
    let (stem, _) = component.split_once('.').unwrap_or((component, ""));
    let stem = stem.trim_end_matches(' ');
    if ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"]
        .iter()
        .any(|name| stem.eq_ignore_ascii_case(name))
    {
        return true;
    }
    let Some(prefix) = stem.get(..3) else {
        return false;
    };
    (prefix.eq_ignore_ascii_case("COM") || prefix.eq_ignore_ascii_case("LPT"))
        && matches!(
            &stem[3..],
            "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
        )
}

/// Key under which case-insensitive or normalizing filesystems may alias names.
pub fn fold_name(name: &str) -> String {
    if name.is_ascii() {
        return name.to_ascii_lowercase();
    }
    name.nfc().flat_map(char::to_lowercase).nfc().collect()
}

/// Whether two names could refer to the same entry on another platform.
pub fn same_name(a: &str, b: &str) -> bool {
    if a.is_ascii() && b.is_ascii() {
        return a.eq_ignore_ascii_case(b);
    }
    fold_name(a) == fold_name(b)
}

/// [`validate_path`] plus replica bounds. Paths must be NFC so every device
/// stores one spelling.
pub fn validate_sync_path(path: &str) -> Result<(), String> {
    validate_path(path)?;
    if path.len() > 1024 || path.split('/').count() > 24 {
        return Err("path is too long or too deeply nested to sync".into());
    }
    if !is_nfc(path) {
        return Err("path must use composed (NFC) Unicode".into());
    }
    Ok(())
}
