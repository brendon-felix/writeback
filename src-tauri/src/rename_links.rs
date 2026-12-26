use pulldown_cmark::{Event, LinkType, Options, Parser, Tag};
use std::{collections::HashMap, ops::Range};

fn stem(path: &str) -> &str {
    path.rsplit_once('.')
        .filter(|(_, ext)| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
        .map_or(path, |(stem, _)| stem)
}
fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}
fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

pub(crate) struct Catalog<'a> {
    paths: HashMap<&'a str, &'a str>,
    stems: HashMap<&'a str, Option<&'a str>>,
    names: HashMap<&'a str, Vec<&'a str>>,
}

/// Of files with the same name, the one sharing the most folders with the source, unless several tie.
/// Keep this and `resolve` the same as `nearestPath` and the link resolvers in the frontend.
fn nearest<'a>(paths: &[&'a str], source: &str) -> Option<&'a str> {
    let shared = |path: &str| {
        let folders = |path| parent(path).split('/').filter(|part| !part.is_empty());
        folders(path)
            .zip(folders(source))
            .take_while(|(a, b)| a == b)
            .count()
    };
    let most = paths.iter().map(|path| shared(path)).max()?;
    let mut best = paths.iter().filter(|path| shared(path) == most);
    best.next().copied().filter(|_| best.next().is_none())
}

impl<'a> Catalog<'a> {
    pub(crate) fn new(paths: &'a [String]) -> Self {
        let mut result = Self {
            paths: HashMap::new(),
            stems: HashMap::new(),
            names: HashMap::new(),
        };
        fn add<'a>(map: &mut HashMap<&'a str, Option<&'a str>>, key: &'a str, path: &'a str) {
            map.entry(key)
                .and_modify(|previous| {
                    if *previous != Some(path) {
                        *previous = None;
                    }
                })
                .or_insert(Some(path));
        }
        for path in paths {
            result.paths.insert(path, path);
            add(&mut result.stems, stem(path), path);
            result.names.entry(basename(path)).or_default().push(path);
            if stem(path) != path {
                let name = basename(stem(path));
                result.names.entry(name).or_default().push(path);
            }
        }
        result
    }

    fn resolve(&self, source: &str, target: &str, wiki: bool) -> Option<&'a str> {
        let at = |path: &str| {
            self.paths
                .get(path)
                .map(|p| Some(*p))
                .or_else(|| self.stems.get(path).copied())
        };
        let outer = |target: &str| {
            if target.split('/').any(|part| matches!(part, "." | "..")) {
                return None;
            }
            let mut folder = parent(parent(source));
            while !folder.is_empty() {
                if let Some(found) = at(&format!("{folder}/{target}")) {
                    return Some(found);
                }
                folder = parent(folder);
            }
            None
        };
        let named = |name: &str| nearest(self.names.get(name)?, source);
        if let Some(rooted) = target.strip_prefix('/') {
            return at(rooted)
                .or_else(|| outer(rooted))
                .unwrap_or_else(|| named(rooted).filter(|path| wiki && stem(path) == *path));
        }
        let mut parts: Vec<_> = parent(source)
            .split('/')
            .filter(|s| !s.is_empty())
            .collect();
        for part in target.split('/') {
            match part {
                ".." => {
                    parts.pop()?;
                }
                "." | "" => {}
                _ => parts.push(part),
            }
        }
        if let Some(found) = at(&parts.join("/")) {
            return found;
        }
        at(target)
            .or_else(|| outer(target))
            .unwrap_or_else(|| named(target).filter(|path| wiki || stem(path) != *path))
    }
}

fn relative(source: &str, target: &str) -> String {
    let source: Vec<_> = parent(source)
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    let target: Vec<_> = target.split('/').collect();
    let common = source
        .iter()
        .zip(&target)
        .take_while(|(a, b)| a == b)
        .count();
    format!(
        "{}{}",
        "../".repeat(source.len() - common),
        target[common..].join("/")
    )
}

fn decode(value: &str) -> Option<String> {
    let mut bytes = Vec::new();
    let mut source = value.bytes();
    while let Some(byte) = source.next() {
        if byte == b'%' {
            let high = (source.next()? as char).to_digit(16)?;
            let low = (source.next()? as char).to_digit(16)?;
            bytes.push((high * 16 + low) as u8);
        } else {
            bytes.push(byte);
        }
    }
    String::from_utf8(bytes).ok()
}

fn encode(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"/-_~.".contains(&b) {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

fn url_range(text: &str, bracket: bool) -> Option<Range<usize>> {
    let from = if bracket { text.find("]:")? + 2 } else { 0 };
    let value = text[from..].trim_start();
    let start = text.len() - value.len();
    if let Some(value) = value.strip_prefix('<') {
        return Some(start + 1..start + 1 + value.find('>')?);
    }
    let len = value.find(char::is_whitespace).unwrap_or(value.len());
    Some(start..start + len)
}

pub(crate) fn changes(
    text: &str,
    source: &str,
    before: &Catalog<'_>,
    after: &Catalog<'_>,
    old: &str,
    new: &str,
) -> Vec<(Range<usize>, String)> {
    let yaml = crate::tags::yaml(text);
    let offset = yaml.map_or(0, |(_, end)| end);
    let body = &text[offset..];
    let parser = Parser::new_ext(
        body,
        Options::ENABLE_WIKILINKS
            | Options::ENABLE_GFM
            | Options::ENABLE_TABLES
            | Options::ENABLE_MATH,
    );
    static COMMENTS: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"(?s)%%.*?(?:%%|\z)").unwrap());
    let hidden: Vec<_> = COMMENTS.find_iter(body).map(|item| item.range()).collect();
    let new_source = if source == old { new } else { source };
    let mut result = Vec::new();
    let mut replace = |span: Range<usize>, wiki, decoded_url: Option<&str>, quote| {
        let Some(raw) = text.get(span.clone()) else {
            return;
        };
        if span.start >= offset {
            let excluded = hidden.partition_point(|item| item.end <= span.start - offset);
            if hidden
                .get(excluded)
                .is_some_and(|item| item.start < span.end - offset)
            {
                return;
            }
        }
        let file = raw.split('#').next().unwrap_or_default();
        let trimmed = file.trim();
        if trimmed.is_empty() {
            return;
        }
        let path = if quote == Some('\'') {
            trimmed.replace("''", "'")
        } else if wiki {
            trimmed.to_owned()
        } else {
            // Avoid scheme URLs, queries and destinations whose unusual escaping
            // makes the source span differ from what the Markdown parser read.
            if trimmed.contains([':', '?', '\\'])
                || trimmed.starts_with("//")
                || decoded_url.is_some_and(|url| url != raw)
            {
                return;
            }
            let Some(path) = decode(trimmed) else { return };
            path
        };
        if before.resolve(source, &path, wiki) != Some(old) {
            return;
        }
        let name = if stem(&path) == path { stem(new) } else { new };
        let updated = if wiki {
            let rooted = format!("/{name}");
            let candidates = if path.starts_with('/') {
                [rooted.as_str(), name, basename(name)]
            } else if path.contains('/') {
                [name, rooted.as_str(), basename(name)]
            } else {
                [basename(name), name, rooted.as_str()]
            };
            candidates
                .iter()
                .copied()
                .find(|candidate| {
                    !candidate.contains(['[', ']', '|', '#', '\n', '\r'])
                        && after.resolve(new_source, candidate, true) == Some(new)
                })
                .map(str::to_owned)
        } else {
            let path = if path.starts_with('/') {
                format!("/{name}")
            } else {
                relative(new_source, name)
            };
            (after.resolve(new_source, &path, false) == Some(new)).then(|| encode(&path))
        };
        if let Some(updated) = updated.filter(|new| new != trimmed) {
            let start = span.start + (file.len() - file.trim_start().len());
            let updated = if quote == Some('\'') {
                updated.replace('\'', "''")
            } else {
                updated
            };
            result.push((start..start + trimmed.len(), updated));
        }
    };
    if let Some((header, _)) = yaml {
        // Obsidian stores property links as quoted strings. Limit this to
        // top-level scalar properties and their block lists, never comments
        // or text inside a literal/folded YAML block.
        static PROPERTY: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r#"^[^ \t#][^:\r\n]*:[ \t]*(.*)$"#).unwrap()
        });
        static LINK: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(
                r#"^(["'])\[\[([^\[\]|#]+)(?:[#|][^\[\]]*)?\]\](["'])(?:[ \t]+#.*)?[ \t]*$"#,
            )
            .unwrap()
        });
        let mut at = text.find('\n').expect("frontmatter opening fence") + 1;
        let mut list = false;
        let mut list_indent = None;
        for raw in header.split_inclusive('\n') {
            let line = raw.trim_end_matches(['\r', '\n']);
            let value = if let Some(property) = PROPERTY.captures(line).and_then(|row| row.get(1)) {
                list = property.as_str().is_empty() || property.as_str().starts_with('#');
                list_indent = None;
                Some((property.start(), property.as_str()))
            } else if list {
                let item = line.trim_start_matches([' ', '\t']);
                let indent = line.len() - item.len();
                item.strip_prefix("- ")
                    .filter(|_| *list_indent.get_or_insert(indent) == indent)
                    .map(|value| {
                        let value = value.trim_start_matches([' ', '\t']);
                        (line.len() - value.len(), value)
                    })
            } else {
                None
            };
            if let Some((start, value)) = value {
                if let Some(link) = LINK.captures(value).filter(|link| link[1] == link[3]) {
                    let target = link.get(2).expect("link target");
                    if !target.as_str().contains(['\\', '"']) {
                        replace(
                            at + start + target.start()..at + start + target.end(),
                            true,
                            None,
                            link[1].chars().next(),
                        );
                    }
                }
            }
            at += raw.len();
        }
    }
    for (_, definition) in parser.reference_definitions().iter() {
        if let Some(url) = url_range(&body[definition.span.clone()], true) {
            replace(
                offset + definition.span.start + url.start
                    ..offset + definition.span.start + url.end,
                false,
                Some(&definition.dest),
                None,
            );
        }
    }
    for (event, range) in parser.into_offset_iter() {
        let (link_type, destination) = match event {
            Event::Start(
                Tag::Link {
                    link_type,
                    dest_url,
                    ..
                }
                | Tag::Image {
                    link_type,
                    dest_url,
                    ..
                },
            ) => (link_type, dest_url),
            _ => continue,
        };
        let raw = &body[range.clone()];
        match link_type {
            LinkType::WikiLink { .. } => {
                let Some(from) = raw.find("[[").map(|i| i + 2) else {
                    continue;
                };
                let inner = raw[from..].trim_end_matches(']');
                let end = inner
                    .find('|')
                    .map_or(inner.len(), |i| i - usize::from(inner[..i].ends_with('\\')));
                replace(
                    offset + range.start + from..offset + range.start + from + end,
                    true,
                    None,
                    None,
                );
            }
            LinkType::Inline => {
                // The parsed event already supplies the exact destination. Match
                // it only immediately after the final label's opening paren.
                let Some(close) = raw.strip_suffix(')') else {
                    continue;
                };
                for (i, _) in close.rmatch_indices("](") {
                    let rest = &close[i + 2..];
                    let Some(url) = url_range(rest, false) else {
                        continue;
                    };
                    if &rest[url.clone()] == destination.as_ref() {
                        replace(
                            offset + range.start + i + 2 + url.start
                                ..offset + range.start + i + 2 + url.end,
                            false,
                            Some(&destination),
                            None,
                        );
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    result.sort_by_key(|(span, _)| span.start);
    let mut end = 0;
    result.retain(|(range, _)| {
        if range.start < end {
            return false;
        }
        end = range.end;
        true
    });
    result
}

/// Rewrite the links in a whiteboard's text, which its SVG holds as JSON metadata.
/// The drawing itself is left alone; Writeback redraws it on the next save.
pub(crate) fn board_changes(
    svg: &str,
    source: &str,
    before: &Catalog<'_>,
    after: &Catalog<'_>,
    old: &str,
    new: &str,
) -> Option<String> {
    const OPEN: &str = "<metadata id=\"writeback-board\">";
    let from = svg.find(OPEN)? + OPEN.len();
    let to = from + svg[from..].find("</metadata>")?;
    let json = svg[from..to]
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    let mut data: serde_json::Value = serde_json::from_str(&json).ok()?;
    let mut changed = false;
    for (list, field) in [("items", "text"), ("embeds", "source")] {
        let Some(entries) = data.get_mut(list).and_then(|value| value.as_array_mut()) else {
            continue;
        };
        for entry in entries {
            let Some(serde_json::Value::String(text)) = entry.get_mut(field) else {
                continue;
            };
            for (range, insert) in changes(text, source, before, after, old, new)
                .into_iter()
                .rev()
            {
                text.replace_range(range, &insert);
                changed = true;
            }
        }
    }
    changed.then(|| {
        let json = data
            .to_string()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        format!("{}{json}{}", &svg[..from], &svg[to..])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_names_resolve_to_the_nearest_copy() {
        let paths = [
            "Main/Files/Soup.png",
            "Projects/Test/Files/Soup.png",
            "Main/Files/Deep/Pie.png",
            "Main/Notes/Tea.md",
            "Projects/Test/Tea.md",
        ]
        .map(String::from);
        let catalog = Catalog::new(&paths);
        let get = |target, source, wiki| catalog.resolve(source, target, wiki);
        let main = "Main/Cook/Soup.md";
        assert_eq!(get("Soup.png", main, true), Some(paths[0].as_str()));
        assert_eq!(get("/Soup.png", main, true), Some(paths[0].as_str()));
        assert_eq!(get("/Files/Soup.png", main, true), Some(paths[0].as_str()));
        assert_eq!(get("Files/Soup.png", main, false), Some(paths[0].as_str()));
        assert_eq!(
            get("Soup.png", "Projects/Test/a.md", true),
            Some(paths[1].as_str())
        );
        assert_eq!(get("Soup.png", "Other/a.md", true), None);
        assert_eq!(get("Soup.png", main, false), None);
        assert_eq!(get("Tea", main, true), Some(paths[3].as_str()));
        assert_eq!(get("/Tea", main, true), None);
    }

    #[test]
    fn rewrites_quoted_property_links_but_not_comments_or_block_strings() {
        let old = vec!["Old.pdf".to_owned()];
        let new = vec!["Class's Report.pdf".to_owned()];
        let text = "---\n# [[Old.pdf]]\nrelated: '[[Old.pdf#page=2]]'\nfiles:\n  - \"[[Old.pdf|Read it]]\"\nplain: |\n  - '[[Old.pdf]]'\n---\n";
        let edits = changes(
            text,
            "Index.md",
            &Catalog::new(&old),
            &Catalog::new(&new),
            &old[0],
            &new[0],
        );
        assert_eq!(edits.len(), 2);
        let mut updated = text.to_owned();
        for (span, value) in edits.into_iter().rev() {
            updated.replace_range(span, &value);
        }
        assert_eq!(updated, "---\n# [[Old.pdf]]\nrelated: '[[Class''s Report.pdf#page=2]]'\nfiles:\n  - \"[[Class's Report.pdf|Read it]]\"\nplain: |\n  - '[[Old.pdf]]'\n---\n");
    }

    #[test]
    fn renames_resolved_links_only_and_preserves_labels_anchors_and_source() {
        let before = [
            "Work/Old.md".into(),
            "Work/Source.md".into(),
            "Other/Old.md".into(),
        ];
        let after = [
            "Work/New name.md".into(),
            "Work/Source.md".into(),
            "Other/Old.md".into(),
        ];
        let input = "[[Old|alias]] ![[Old#^block]] [label](Old.md#Part) [ref]\n\n[ref]: <Old.md#Header> \"a title\"\n\n`[[Old]]` %% [[Old]] %% [[Other/Old]]";
        let edits = changes(
            input,
            "Work/Source.md",
            &Catalog::new(&before),
            &Catalog::new(&after),
            "Work/Old.md",
            "Work/New name.md",
        );
        let mut result = input.to_owned();
        for (span, insert) in edits.into_iter().rev() {
            result.replace_range(span, &insert);
        }
        assert_eq!(result, "[[New name|alias]] ![[New name#^block]] [label](New%20name.md#Part) [ref]\n\n[ref]: <New%20name.md#Header> \"a title\"\n\n`[[Old]]` %% [[Old]] %% [[Other/Old]]");
        assert!(changes(
            "[[Old]]",
            "Source.md",
            &Catalog::new(&before),
            &Catalog::new(&after),
            "Work/Old.md",
            "Work/New name.md"
        )
        .is_empty());
    }
}
