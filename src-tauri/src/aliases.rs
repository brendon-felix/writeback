use crate::search::Document;
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use std::{collections::HashSet, sync::LazyLock};

pub(crate) const MAX_HEADER: usize = 64_000;
const MAX_ALIASES: usize = 48;
const MAX_HITS: usize = 100;
static EXCLUDED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s:%%.*?(?:%%|\z))|(?i:https?://)[^\s<>]+").unwrap());
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[\p{L}\p{M}\p{N}_]$").unwrap());

pub(crate) fn read(text: &str) -> Vec<String> {
    let mut end = text.len().min(MAX_HEADER);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let Some((header, close)) = crate::tags::yaml(&text[..end]) else {
        return Vec::new();
    };
    if close == end && end < text.len() && !text[..end].ends_with('\n') {
        return Vec::new();
    }
    let Ok(value) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(header) else {
        return Vec::new();
    };
    let Some(list) = value.as_mapping().and_then(|mapping| {
        mapping.iter().find_map(|(key, value)| {
            key.as_str()?
                .eq_ignore_ascii_case("aliases")
                .then(|| value.as_sequence())
                .flatten()
        })
    }) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    list.iter()
        .filter_map(|value| value.as_str().map(str::trim))
        .filter(|value| {
            !value.is_empty()
                && !value.contains(['[', ']', '|'])
                && !value.chars().any(char::is_control)
                && value.chars().count() <= 160
                && seen.insert(value.to_lowercase())
        })
        .take(MAX_ALIASES)
        .map(str::to_owned)
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    pub id: String,
    pub aliases: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Mention {
    id: String,
    title: String,
    line: usize,
    column: usize,
    matched: String,
    snippet: String,
    revision: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mentions {
    hits: Vec<Mention>,
    truncated: bool,
}

fn word(char: char) -> bool {
    WORD.is_match(char.encode_utf8(&mut [0; 4]))
}

pub(crate) fn mentions(
    aliases: &[String],
    target: &str,
    documents: impl IntoIterator<Item = Document>,
) -> Mentions {
    let mut alternatives: Vec<_> = aliases.iter().collect();
    alternatives.sort_by_key(|alias| std::cmp::Reverse(alias.len()));
    let Ok(pattern) = RegexBuilder::new(
        &alternatives
            .into_iter()
            .map(|alias| regex::escape(alias))
            .collect::<Vec<_>>()
            .join("|"),
    )
    .case_insensitive(true)
    .build() else {
        return Mentions::default();
    };
    let mut result = Mentions::default();
    if aliases.is_empty() {
        return result;
    }
    for doc in documents.into_iter().filter(|doc| doc.markdown) {
        if doc.id == target || doc.group == "Files" {
            continue;
        }
        let skip = crate::tags::yaml(&doc.text).map_or(0, |(_, end)| end);
        let body = &doc.text[skip..];
        if !pattern.is_match(body) {
            continue;
        }
        let excluded: Vec<_> = EXCLUDED.find_iter(body).map(|item| item.range()).collect();
        let mut skipped = 0usize;
        let mut lower = 0;
        let mut count = 0;
        let mut revision = None;
        let options = Options::ENABLE_WIKILINKS | Options::ENABLE_GFM | Options::ENABLE_MATH;
        for (event, range) in Parser::new_ext(body, options).into_offset_iter() {
            match event {
                Event::Start(
                    Tag::Link { .. } | Tag::Image { .. } | Tag::CodeBlock(_) | Tag::HtmlBlock,
                ) => skipped += 1,
                Event::End(
                    TagEnd::Link | TagEnd::Image | TagEnd::CodeBlock | TagEnd::HtmlBlock,
                ) => skipped = skipped.saturating_sub(1),
                Event::Text(_) if skipped == 0 => {
                    lower = lower.max(range.start);
                    let Some(segment) = body.get(lower..range.end) else {
                        continue;
                    };
                    for hit in pattern.find_iter(segment) {
                        let from = lower + hit.start();
                        let to = lower + hit.end();
                        let previous = body[..from].chars().next_back();
                        let next = body[to..].chars().next();
                        let candidate = excluded.partition_point(|range| range.end <= from);
                        if previous.is_some_and(|c| word(c) || c == '#')
                            || next.is_some_and(word)
                            || body[to..].starts_with(']')
                            || body[from..].starts_with('[')
                            || excluded
                                .get(candidate)
                                .is_some_and(|range| range.start < to)
                        {
                            continue;
                        }
                        if result.hits.len() == MAX_HITS {
                            result.truncated = true;
                            return result;
                        }
                        if count == 8 {
                            count += 1;
                            result.truncated = true;
                            break;
                        }
                        count += 1;
                        let before = &doc.text[..skip + from];
                        let prefix = before.rsplit('\n').next().unwrap_or_default();
                        let suffix = body[to..].split('\n').next().unwrap_or_default();
                        let excerpt: String = prefix
                            .chars()
                            .rev()
                            .take(65)
                            .collect::<Vec<_>>()
                            .into_iter()
                            .rev()
                            .collect();
                        let suffix: String = suffix.chars().take(65).collect();
                        result.hits.push(Mention {
                            id: doc.id.clone(),
                            title: doc.title.clone(),
                            line: before.bytes().filter(|byte| *byte == b'\n').count() + 1,
                            column: prefix.encode_utf16().count(),
                            matched: hit.as_str().to_owned(),
                            snippet: format!("{excerpt}{}{suffix}", hit.as_str())
                                .trim()
                                .to_owned(),
                            revision: revision
                                .get_or_insert_with(|| crate::workspace::revision(&doc.text))
                                .clone(),
                        });
                    }
                    lower = range.end;
                    if count > 8 {
                        break;
                    }
                }
                _ => {}
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_multiple_aliases_and_ignores_invalid_or_unrelated_values() {
        assert_eq!(
            read("---\naliases: [Doggo, Woofer, DOGGO, 4, 'x|y', '  perro  ']\n---\n\n# Dog"),
            ["Doggo", "Woofer", "perro"]
        );
        assert_eq!(
            read("---\n{\"aliases\":[\"AI\",\"人工智慧\"]}\n---\n"),
            ["AI", "人工智慧"]
        );
        assert!(read("# Dog\n\naliases: [Doggo]").is_empty());
        assert!(read("---\nalias: old\n---\n").is_empty());
    }

    #[test]
    fn finds_only_unlinked_whole_aliases_at_utf16_columns() {
        let text = "---\ntext: AI\n---\n\n🎉 ai helps AI Safety. CHAIR #AI `AI` [[AI]] [[Other|AI]] [AI](https://example.test/) %% AI %%\n\n```text\nAI\n```\n";
        let result = mentions(
            &["AI".into(), "AI Safety".into()],
            "target",
            [Document {
                id: "source".into(),
                title: "Source".into(),
                group: "Workspace",
                text: text.into(),
                markdown: true,
                path: None,
                modified_ms: 0,
                created_ms: None,
            }],
        );
        let hits: Vec<_> = result
            .hits
            .iter()
            .map(|hit| (hit.line, hit.column, hit.matched.as_str()))
            .collect();
        assert_eq!(hits, [(5, 3, "ai"), (5, 12, "AI Safety")]);
    }
}
