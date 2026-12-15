use pulldown_cmark::{Event, Options, Parser, Tag as MarkdownTag, TagEnd};
use regex::Regex;
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    sync::LazyLock,
};

static NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[\p{L}\p{M}\p{N}\p{S}_\x{200D}-]+(?:/[\p{L}\p{M}\p{N}\p{S}_\x{200D}-]+)*$")
        .unwrap()
});
static INLINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"#[\p{L}\p{M}\p{N}\p{S}_/\x{200D}-]+").unwrap());
static NON_NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{S}_-]").unwrap());
static SPECIAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?s:%%.*?%%|<!--.*?-->)|!?\[\[[^\r\n\[\]]*\]\]|(?i:https?://)[^\s<>]+|<[a-zA-Z][^<>]*>",
    )
    .unwrap()
});

pub(crate) struct Tag {
    pub name: String,
    pub offset: usize,
}

pub(crate) fn valid_path(name: &str) -> bool {
    name.encode_utf16().count() <= 235 && name.split('/').count() <= 32 && NAME.is_match(name)
}

pub(crate) fn yaml(text: &str) -> Option<(&str, usize)> {
    let (first, rest) = text.split_once('\n')?;
    if first.trim_start_matches('\u{feff}').trim_end() != "---" {
        return None;
    }
    let mut mapping = false;
    let mut at = first.len() + 1;
    let start = at;
    for line in rest.split_inclusive('\n') {
        if matches!(line.trim_end(), "---" | "...") {
            return mapping.then_some((&text[start..at], at + line.len()));
        }
        // Same initial mapping check as the editor's frontmatter fold.
        if !mapping && !line.trim().is_empty() && !line.trim_start().starts_with('#') {
            if !line.trim_start().starts_with('{') {
                let (key, value) = line.split_once(':')?;
                if key.is_empty()
                    || key.starts_with(char::is_whitespace)
                    || !value.starts_with(char::is_whitespace) && !value.is_empty()
                {
                    return None;
                }
            }
            mapping = true;
        }
        at += line.len();
    }
    None
}

pub(crate) fn extract(text: &str) -> Vec<Tag> {
    let mut tags = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |name: &str, offset| {
        if tags.len() < 512
            && valid_path(name)
            && NON_NUMBER.is_match(name)
            && seen.insert(name.to_lowercase())
        {
            tags.push(Tag {
                name: name.into(),
                offset,
            });
        }
    };
    let mut start = 0;
    if let Some((front, end)) = yaml(text) {
        start = end;
        if front.len() <= 64 * 1024 {
            if let Ok(value) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(front) {
                let list = value.as_mapping().and_then(|mapping| {
                    mapping.iter().find_map(|(key, value)| {
                        if key.as_str()?.eq_ignore_ascii_case("tags") {
                            value.as_sequence()
                        } else {
                            None
                        }
                    })
                });
                if let Some(list) = list {
                    for entry in list.iter().take(512) {
                        if let Some(name) = entry.as_str() {
                            push(name.strip_prefix('#').unwrap_or(name), 0);
                        }
                    }
                }
            }
        }
    }
    let body = &text[start..];
    let mut skip = 0usize;
    let mut lower = 0usize;
    let excluded: Vec<_> = SPECIAL.find_iter(body).map(|m| m.range()).collect();
    let mut hidden = 0;
    let options = Options::ENABLE_TABLES | Options::ENABLE_GFM | Options::ENABLE_MATH;
    for (event, range) in Parser::new_ext(body, options).into_offset_iter() {
        match event {
            Event::Start(
                MarkdownTag::CodeBlock(_)
                | MarkdownTag::Link { .. }
                | MarkdownTag::Image { .. }
                | MarkdownTag::HtmlBlock,
            ) => skip += 1,
            Event::End(TagEnd::CodeBlock | TagEnd::Link | TagEnd::Image | TagEnd::HtmlBlock) => {
                skip = skip.saturating_sub(1)
            }
            Event::Text(_) if skip == 0 => {
                lower = lower.max(range.start);
                let Some(segment) = body.get(lower..range.end) else {
                    continue;
                };
                for found in INLINE.find_iter(segment) {
                    let at = lower + found.start();
                    while excluded.get(hidden).is_some_and(|r| r.end <= at) {
                        hidden += 1;
                    }
                    if excluded.get(hidden).is_some_and(|r| r.start <= at) {
                        continue;
                    }
                    if body[..at]
                        .chars()
                        .next_back()
                        .is_some_and(|c| c.is_alphanumeric() || matches!(c, '#' | '_' | '/'))
                    {
                        continue;
                    }
                    if body[..at].bytes().rev().take_while(|&b| b == b'\\').count() % 2 == 1 {
                        continue;
                    }
                    let name = &found.as_str()[1..];
                    push(name, start + at);
                }
                lower = range.end;
            }
            _ => {}
        }
    }
    tags
}

#[derive(Serialize)]
pub(crate) struct Count {
    pub name: String,
    pub count: usize,
}

pub(crate) fn catalog(documents: impl IntoIterator<Item = crate::search::Document>) -> Vec<Count> {
    let mut counts = BTreeMap::<String, Count>::new();
    for doc in documents.into_iter().filter(|doc| doc.markdown) {
        let mut seen = HashSet::new();
        for tag in extract(&doc.text) {
            let mut prefix = tag.name.as_str();
            loop {
                let key = prefix.to_lowercase();
                if seen.insert(key.clone()) {
                    if counts.len() < 8192 || counts.contains_key(&key) {
                        counts
                            .entry(key)
                            .or_insert_with(|| Count {
                                name: prefix.into(),
                                count: 0,
                            })
                            .count += 1;
                    }
                }
                let Some((parent, _)) = prefix.rsplit_once('/') else {
                    break;
                };
                prefix = parent;
            }
        }
    }
    counts.into_values().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_tags_in_json_properties_without_indexing_text_properties() {
        let text = "---\n{\n  \"Tags\": [\"journal\"],\n  \"title\": \"#literal\"\n}\n---\n\n#body";
        let tags: Vec<_> = extract(text).into_iter().map(|tag| tag.name).collect();
        assert_eq!(tags, ["journal", "body"]);
    }

    #[test]
    fn extracts_case_insensitive_yaml_and_visible_markdown_tags() {
        let text = "---\ntags: [Inbox/Read, '📚', cooking]\nother: '#not'\n---\n\n# Heading\n\n#inbox/read #Inbox/Done #1984 #y1984 #東京 #snake_case\n\n`#code` %% #comment %% [[Note#anchor]] [#label](#target) https://example.test/#no \\#escape\n\n```text\n#fenced\n```";
        let tags: Vec<_> = extract(text).into_iter().map(|tag| tag.name).collect();
        assert_eq!(
            tags,
            [
                "Inbox/Read",
                "📚",
                "cooking",
                "Inbox/Done",
                "y1984",
                "東京",
                "snake_case"
            ]
        );
    }
}
