use regex::RegexBuilder;
use serde::Serialize;

const MAX_HITS: usize = 100;
const MAX_PER_NOTE: usize = 8;

pub(crate) struct Document {
    pub id: String,
    pub title: String,
    pub group: &'static str,
    pub text: String,
    pub markdown: bool,
    pub path: Option<String>,
    pub modified_ms: u64,
    pub created_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Hit {
    id: String,
    title: String,
    group: &'static str,
    line: usize,
    column: usize,
    snippet: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Results {
    hits: Vec<Hit>,
    truncated: bool,
}

pub(crate) fn matches(query: &str, documents: impl IntoIterator<Item = Document>) -> Results {
    let query = query.trim();
    if query.is_empty() || query.len() > 1024 {
        return Results::default();
    }
    if query
        .get(..4)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("tag:"))
    {
        let tag = query[4..].trim();
        let target = tag.strip_prefix('#').unwrap_or(tag);
        if !crate::tags::valid_path(target) {
            return Results::default();
        }
        let target = target.to_lowercase();
        let prefix = format!("{target}/");
        let mut results = Results::default();
        for doc in documents.into_iter().filter(|doc| doc.markdown) {
            let Some(tag) = crate::tags::extract(&doc.text).into_iter().find(|tag| {
                let name = tag.name.to_lowercase();
                name == target || name.starts_with(&prefix)
            }) else {
                continue;
            };
            if results.hits.len() == MAX_HITS {
                results.truncated = true;
                break;
            }
            let before = &doc.text[..tag.offset];
            let line = before.bytes().filter(|&b| b == b'\n').count() + 1;
            let column = before
                .rsplit('\n')
                .next()
                .unwrap_or_default()
                .encode_utf16()
                .count();
            results.hits.push(Hit {
                id: doc.id,
                title: doc.title,
                group: doc.group,
                line,
                column,
                snippet: format!("#{}", tag.name),
            });
        }
        return results;
    }
    let Ok(regex) = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
    else {
        return Results::default();
    };
    let mut titles = Vec::new();
    let mut body = Vec::new();
    let mut truncated = false;
    for doc in documents {
        let hit = |line, column, snippet| Hit {
            id: doc.id.clone(),
            title: doc.title.clone(),
            group: doc.group,
            line,
            column,
            snippet,
        };
        let title_match = regex.is_match(&doc.title);
        let title_line = title_match
            .then(|| {
                doc.text.lines().enumerate().find(|(_, line)| {
                    let line = line.trim();
                    line == doc.title
                        || (doc.markdown && line.strip_prefix("# ") == Some(doc.title.as_str()))
                })
            })
            .flatten();
        if title_match {
            if titles.len() == MAX_HITS {
                truncated = true;
                break;
            }
            let (line, column) = title_line.map_or((1, 0), |(index, line)| {
                let column = regex
                    .find(line)
                    .map_or(0, |found| line[..found.start()].encode_utf16().count());
                (index + 1, column)
            });
            titles.push(hit(line, column, String::new()));
        }
        if titles.len() + body.len() >= MAX_HITS {
            truncated = true;
            continue;
        }
        let mut count = 0;
        for (index, line) in doc.text.lines().enumerate() {
            if title_line.is_some_and(|(title_index, _)| title_index == index) {
                continue;
            }
            let Some(found) = regex.find(line) else {
                continue;
            };
            if count == MAX_PER_NOTE || titles.len() + body.len() >= MAX_HITS {
                truncated = true;
                break;
            }
            let before = &line[..found.start()];
            let start = before
                .char_indices()
                .rev()
                .nth(48)
                .map_or(0, |(at, c)| at + c.len_utf8());
            let tail = &line[start..];
            let end = tail
                .char_indices()
                .nth(176)
                .map_or(tail.len(), |(at, _)| at);
            let snippet = format!(
                "{}{}{}",
                if start > 0 { "…" } else { "" },
                tail[..end].trim(),
                if end < tail.len() { "…" } else { "" },
            );
            body.push(hit(index + 1, before.encode_utf16().count(), snippet));
            count += 1;
        }
    }
    truncated |= titles.len() + body.len() > MAX_HITS;
    titles.extend(body.into_iter().take(MAX_HITS - titles.len()));
    Results {
        hits: titles,
        truncated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(id: &str, title: &str, text: &str) -> Document {
        Document {
            id: id.into(),
            title: title.into(),
            group: "Workspace",
            text: text.into(),
            markdown: true,
            path: None,
            modified_ms: 0,
            created_ms: None,
        }
    }

    #[test]
    fn source_text_is_searchable_but_has_no_markdown_tags() {
        let source = || Document {
            markdown: false,
            ..doc("code", "main.py", "# comment")
        };
        assert_eq!(matches("comment", [source()]).hits.len(), 1);
        assert!(matches("tag:comment", [source()]).hits.is_empty());
        assert!(crate::tags::catalog([source()]).is_empty());
    }

    #[test]
    fn tag_search_matches_descendants_not_prefixes_and_counts_each_note_once() {
        let docs = || {
            [
                doc("a", "First", "Greeting\r\n🪴 #Inbox/To-read #inbox/DONE"),
                doc(
                    "b",
                    "Second",
                    "---\ntags:\n  - inbox\n  - '東京'\n---\n\nBody",
                ),
                doc("c", "Third", "#inboxes #inbox/ #elsewhere\n\n`#inbox`"),
            ]
        };
        let hits = matches("TAG:#inbox", docs()).hits;
        assert_eq!(hits.len(), 2);
        assert_eq!(
            (hits[0].id.as_str(), hits[0].line, hits[0].column),
            ("a", 2, 3)
        );
        assert_eq!((hits[1].id.as_str(), hits[1].line), ("b", 1));
        assert_eq!(matches("tag:inbox/to-READ", docs()).hits.len(), 1);
        let counts = crate::tags::catalog(docs());
        let root = counts.iter().find(|tag| tag.name == "Inbox").unwrap();
        assert_eq!(root.count, 2);
    }

    #[test]
    fn searches_literal_unicode_and_reports_utf16_columns() {
        let results = matches(
            "É[1]",
            [
                doc("a", "First", "ignored\r\n🪴 é[1]"),
                doc("b", "É[1] title", ""),
            ],
        );
        assert_eq!(results.hits.len(), 2);
        assert_eq!(results.hits[0].id, "b");
        let hit = &results.hits[1];
        assert_eq!(
            (hit.line, hit.column, hit.snippet.as_str()),
            (2, 3, "🪴 é[1]")
        );
    }

    #[test]
    fn searches_managed_notes_opened_files_and_drafts_without_crawling_disk() {
        let temp = tempfile::tempdir().unwrap();
        let mut workspace = crate::workspace::Workspace::open(temp.path().join("preview")).unwrap();
        let note = workspace.create_note("synthetic needle note").unwrap();
        let capture = format!("capture-{}", uuid::Uuid::new_v4());
        std::fs::write(
            workspace.path(&capture).unwrap(),
            "synthetic needle capture",
        )
        .unwrap();
        let opened = temp.path().join("open.md");
        std::fs::write(&opened, "synthetic needle opened").unwrap();
        workspace.open_file(&opened).unwrap();
        std::fs::write(temp.path().join("unopened.md"), "synthetic needle hidden").unwrap();
        let drafts = [("welcome".into(), "synthetic needle draft".into())].into();
        let hits = workspace.search("synthetic needle", &drafts).unwrap().hits;
        assert_eq!(hits.len(), 4);
        assert!(hits.iter().any(|hit| hit.id.starts_with("note-")));
        assert_eq!(note.text, "synthetic needle note");
        assert!(hits.iter().any(|hit| hit.group == "Capture"));
        assert!(hits.iter().any(|hit| hit.group == "Files"));
        assert!(hits.iter().any(|hit| hit.id == "welcome"));
    }

    #[test]
    fn limits_matches_per_note_and_does_not_duplicate_a_title_heading() {
        let text = format!("# Match\n{}", "match\n".repeat(30));
        let results = matches("match", [doc("a", "Match", &text)]);
        assert_eq!(results.hits.len(), MAX_PER_NOTE + 1);
        assert_eq!(results.hits[1].line, 2);
        assert!(results.truncated);
    }
}
