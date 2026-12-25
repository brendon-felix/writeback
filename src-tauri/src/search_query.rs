//! Obsidian-style vault search: words, phrases, regular expressions, boolean
//! groups, operators and properties. Embedded queries use `search.rs`.

use crate::{search::Document, tags};
use pulldown_cmark::{Event, Options as MarkdownOptions, Parser as Markdown, Tag, TagEnd};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_yaml_ng::Value;
use std::{cmp::Reverse, ops::Range, sync::LazyLock};

const MAX_HITS: usize = 200;
const MAX_PER_NOTE: usize = 8;
const MAX_DEPTH: usize = 32;
const MAX_FOUND: usize = 200;

static TASK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*(?:[-*+]|\d+[.)])\s+\[(.)\](?:\s|$)").unwrap());

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Sort {
    #[default]
    Relevance,
    NameAsc,
    NameDesc,
    ModifiedDesc,
    ModifiedAsc,
    CreatedDesc,
    CreatedAsc,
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
    /// UTF-16 ranges to mark in the snippet and title.
    ranges: Vec<(usize, usize)>,
    title_ranges: Vec<(usize, usize)>,
}

/// Terms the client can mark in rendered card previews.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Highlight {
    kind: &'static str,
    text: String,
    match_case: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Results {
    hits: Vec<Hit>,
    truncated: bool,
    highlights: Vec<Highlight>,
}

#[derive(Clone, Copy, PartialEq)]
enum Op {
    File,
    Path,
    Content,
    Line,
    Block,
    Section,
    Task,
    TaskTodo,
    TaskDone,
}

enum Expr {
    All(Vec<Expr>),
    Any(Vec<Expr>),
    Not(Box<Expr>),
    Text(Regex, Highlight),
    Tag(String),
    In(Op, Box<Expr>),
    Property(String, Option<PropertyTest>),
}

enum PropertyTest {
    Null,
    Compare(std::cmp::Ordering, String),
    Query(Box<Expr>),
}

struct Parser<'a> {
    rest: &'a str,
    depth: usize,
}

impl<'a> Parser<'a> {
    fn space(&mut self) {
        self.rest = self.rest.trim_start();
    }

    /// Incomplete groups close at the end, so results stay useful while typing.
    fn any(&mut self, case: bool) -> Result<Option<Expr>, String> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("This search has too many nested groups.".into());
        }
        let mut groups = Vec::new();
        let mut terms = Vec::new();
        loop {
            self.space();
            if self.rest.is_empty() || self.rest.starts_with(')') {
                break;
            }
            if self.word() == "OR" {
                self.rest = &self.rest[2..];
                groups.extend(all(std::mem::take(&mut terms)));
                continue;
            }
            terms.extend(self.term(case)?);
        }
        groups.extend(all(terms));
        self.depth -= 1;
        Ok(if groups.len() > 1 {
            Some(Expr::Any(groups))
        } else {
            groups.pop()
        })
    }

    fn word(&self) -> &'a str {
        let end = self
            .rest
            .find(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | '"'))
            .unwrap_or(self.rest.len());
        &self.rest[..end]
    }

    fn term(&mut self, case: bool) -> Result<Option<Expr>, String> {
        if let Some(rest) = self.rest.strip_prefix('-') {
            if rest.starts_with(|c: char| !c.is_whitespace() && c != ')') {
                self.depth += 1;
                if self.depth > MAX_DEPTH {
                    return Err("This search has too many nested groups.".into());
                }
                self.rest = rest;
                let term = self.term(case)?;
                self.depth -= 1;
                return Ok(term.map(|term| Expr::Not(Box::new(term))));
            }
        }
        if let Some(rest) = self.rest.strip_prefix('(') {
            self.rest = rest;
            let group = self.any(case)?;
            self.rest = self.rest.strip_prefix(')').unwrap_or(self.rest);
            return Ok(group);
        }
        if self.rest.starts_with('"') {
            let text = self.quoted();
            return if text.is_empty() {
                Ok(None)
            } else {
                literal(text, case).map(Some)
            };
        }
        if self.rest.starts_with('/') {
            if let Some(end) = regex_end(self.rest) {
                let source = &self.rest[1..end];
                self.rest = &self.rest[end + 1..];
                return pattern(source, source.into(), "regex", case).map(Some);
            }
        }
        if self.rest.starts_with('[') {
            if let Some(end) = bracket_end(self.rest) {
                let inner = &self.rest[1..end];
                if !inner.trim().is_empty() {
                    self.rest = &self.rest[end + 1..];
                    return property(inner, case, self.depth).map(Some);
                }
                // `[ ]` is an unchecked box, not a property.
                let text = self.rest[..=end].to_string();
                self.rest = &self.rest[end + 1..];
                return literal(text, case).map(Some);
            }
        }
        let word = self.word();
        if let Some((name, _)) = word.split_once(':') {
            let after = &self.rest[name.len() + 1..];
            let op = match name.to_ascii_lowercase().as_str() {
                "file" => Some(Op::File),
                "path" => Some(Op::Path),
                "content" => Some(Op::Content),
                "line" => Some(Op::Line),
                "block" => Some(Op::Block),
                "section" => Some(Op::Section),
                "task" => Some(Op::Task),
                "task-todo" => Some(Op::TaskTodo),
                "task-done" => Some(Op::TaskDone),
                _ => None,
            };
            if let Some(op) = op {
                self.rest = after;
                let inner = self.argument(case)?;
                let task = matches!(op, Op::Task | Op::TaskTodo | Op::TaskDone);
                // A bare task operator finds every task of that kind.
                return Ok(inner
                    .or(task.then(|| Expr::All(Vec::new())))
                    .map(|inner| Expr::In(op, Box::new(inner))));
            }
            if name.eq_ignore_ascii_case("match-case") || name.eq_ignore_ascii_case("ignore-case") {
                self.rest = after;
                return self.argument(name.eq_ignore_ascii_case("match-case"));
            }
            if name.eq_ignore_ascii_case("tag") {
                self.rest = after;
                self.space();
                let tag = if self.rest.starts_with('"') {
                    self.quoted()
                } else {
                    let word = self.word();
                    self.rest = &self.rest[word.len()..];
                    word.to_string()
                };
                let tag = tag.trim().trim_start_matches('#').trim_end_matches('/');
                return Ok((!tag.is_empty()).then(|| Expr::Tag(tag.to_lowercase())));
            }
        }
        if word.is_empty() {
            // Unreachable for valid prefixes, but always consume something.
            let next = self.rest.chars().next().map_or(0, char::len_utf8);
            self.rest = &self.rest[next..];
            return Ok(None);
        }
        self.rest = &self.rest[word.len()..];
        literal(word.into(), case).map(Some)
    }

    fn argument(&mut self, case: bool) -> Result<Option<Expr>, String> {
        self.space();
        if self.rest.is_empty() || self.rest.starts_with(')') || self.word() == "OR" {
            return Ok(None);
        }
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("This search has too many nested groups.".into());
        }
        let term = self.term(case);
        self.depth -= 1;
        term
    }

    fn quoted(&mut self) -> String {
        let mut text = String::new();
        let mut escaped = false;
        for (at, c) in self.rest.char_indices().skip(1) {
            if escaped {
                if !matches!(c, '"' | '\\') {
                    text.push('\\');
                }
                text.push(c);
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                self.rest = &self.rest[at + 1..];
                return text;
            } else {
                text.push(c);
            }
        }
        self.rest = "";
        text
    }
}

fn all(mut terms: Vec<Expr>) -> Option<Expr> {
    if terms.len() > 1 {
        Some(Expr::All(terms))
    } else {
        terms.pop()
    }
}

fn regex_end(text: &str) -> Option<usize> {
    let mut escaped = false;
    for (at, c) in text.char_indices().skip(1) {
        if escaped {
            escaped = false;
        } else if c == '\\' {
            escaped = true;
        } else if c == '/' && at > 1 {
            let next = text[at + 1..].chars().next();
            if next.is_none_or(|c| c.is_whitespace() || c == ')') {
                return Some(at);
            }
        }
    }
    None
}

fn bracket_end(text: &str) -> Option<usize> {
    let mut quoted = false;
    for (at, c) in text.char_indices().skip(1) {
        match c {
            '"' => quoted = !quoted,
            ']' if !quoted => return Some(at),
            _ => {}
        }
    }
    None
}

fn literal(text: String, case: bool) -> Result<Expr, String> {
    pattern(&regex::escape(&text), text, "text", case)
}

fn pattern(source: &str, text: String, kind: &'static str, case: bool) -> Result<Expr, String> {
    let regex = RegexBuilder::new(source)
        .case_insensitive(!case)
        .multi_line(true)
        .size_limit(1 << 20)
        .build()
        .map_err(|_| format!("This regular expression isn’t valid or supported: /{text}/"))?;
    Ok(Expr::Text(
        regex,
        Highlight {
            kind,
            text,
            match_case: case,
        },
    ))
}

fn property(inner: &str, case: bool, depth: usize) -> Result<Expr, String> {
    let (name, value) = inner
        .split_once(':')
        .map_or((inner, None), |(name, value)| (name, Some(value.trim())));
    let name = name.trim().trim_matches('"').to_lowercase();
    let test = match value {
        None | Some("") => None,
        Some("null") => Some(PropertyTest::Null),
        Some(value) if value.len() > 1 && value.starts_with(['<', '>']) => {
            let order = if value.starts_with('<') {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
            Some(PropertyTest::Compare(order, value[1..].trim().into()))
        }
        Some(value) => Parser { rest: value, depth }
            .any(case)?
            .map(|expr| PropertyTest::Query(Box::new(expr))),
    };
    Ok(Expr::Property(name, test))
}

fn highlights(expr: &Expr, out: &mut Vec<Highlight>) {
    match expr {
        Expr::All(terms) | Expr::Any(terms) => terms.iter().for_each(|term| highlights(term, out)),
        Expr::Text(_, highlight) if !out.contains(highlight) => out.push(highlight.clone()),
        Expr::Tag(tag) => out.push(Highlight {
            kind: "tag",
            text: tag.clone(),
            match_case: false,
        }),
        Expr::In(op, inner) if !matches!(op, Op::File | Op::Path) => highlights(inner, out),
        _ => {}
    }
}

#[derive(Clone)]
enum Scope<'a> {
    Note,
    Body(Range<usize>),
    /// A path or property value, which has no position in the text.
    Value(&'a str),
    FileName(&'a str),
}

#[derive(Default)]
struct Found {
    title: Vec<Range<usize>>,
    titled: bool,
    body: Vec<Range<usize>>,
}

fn file_name(doc: &Document) -> &str {
    doc.path
        .as_deref()
        .and_then(|path| path.rsplit(['/', '\\']).next())
        .unwrap_or(&doc.title)
}

fn find(regex: &Regex, text: &str, offset: usize, out: &mut Vec<Range<usize>>) {
    out.extend(
        regex
            .find_iter(text)
            .filter(|found| !found.is_empty())
            .take(MAX_FOUND)
            .map(|found| offset + found.start()..offset + found.end()),
    );
}

fn find_name(regex: &Regex, doc: &Document, name: &str, found: &mut Found) -> bool {
    if !regex.is_match(&doc.title) && !regex.is_match(name) {
        return false;
    }
    found.titled = true;
    find(regex, &doc.title, 0, &mut found.title);
    true
}

fn matches(expr: &Expr, doc: &Document, scope: &Scope, found: &mut Found) -> bool {
    match expr {
        Expr::All(terms) => {
            let mut inner = Found::default();
            if !terms
                .iter()
                .all(|term| matches(term, doc, scope, &mut inner))
            {
                return false;
            }
            merge(found, inner);
            true
        }
        Expr::Any(terms) => {
            let mut any = false;
            for term in terms {
                any |= matches(term, doc, scope, found);
            }
            any
        }
        Expr::Not(inner) => !matches(inner, doc, scope, &mut Found::default()),
        Expr::Text(regex, _) => match scope {
            Scope::Note => {
                let named = find_name(regex, doc, file_name(doc), found);
                let inside = regex.is_match(&doc.text);
                if inside {
                    find(regex, &doc.text, 0, &mut found.body);
                }
                named || inside
            }
            Scope::Body(range) => {
                let text = &doc.text[range.clone()];
                let matched = regex.is_match(text);
                if matched {
                    find(regex, text, range.start, &mut found.body);
                }
                matched
            }
            Scope::Value(text) => regex.is_match(text),
            Scope::FileName(name) => find_name(regex, doc, name, found),
        },
        Expr::Tag(target) => {
            if !doc.markdown {
                return false;
            }
            let range = match scope {
                Scope::Body(range) => range.clone(),
                _ => 0..doc.text.len(),
            };
            let mut any = false;
            for tag in tags::extract(&doc.text[range.clone()]) {
                let name = tag.name.to_lowercase();
                if name != *target
                    && !name
                        .strip_prefix(target.as_str())
                        .is_some_and(|rest| rest.starts_with('/'))
                {
                    continue;
                }
                any = true;
                let at = range.start + tag.offset;
                if doc.text[at..].starts_with('#') {
                    found.body.push(at..at + 1 + tag.name.len());
                } else if let Some(at) = tags::yaml(&doc.text).and_then(|(front, _)| {
                    let start = front.as_ptr() as usize - doc.text.as_ptr() as usize;
                    Some(start + front.find(&tag.name)?)
                }) {
                    found.body.push(at..at + tag.name.len());
                }
            }
            any
        }
        Expr::In(op, inner) => {
            let whole = match scope {
                Scope::Body(range) => range.clone(),
                _ => 0..doc.text.len(),
            };
            let units: Vec<Range<usize>> = match op {
                Op::File => return matches(inner, doc, &Scope::FileName(file_name(doc)), found),
                Op::Path => {
                    let path = doc.path.as_deref().unwrap_or(&doc.title);
                    return matches(inner, doc, &Scope::Value(path), found);
                }
                Op::Content => vec![whole.clone()],
                Op::Line => lines(&doc.text, whole.clone()),
                _ if !doc.markdown => return false,
                Op::Section => sections(&doc.text),
                Op::Block => blocks(&doc.text),
                Op::Task | Op::TaskTodo | Op::TaskDone => blocks(&doc.text)
                    .into_iter()
                    .filter(|range| {
                        TASK.captures(&doc.text[range.clone()]).is_some_and(|task| {
                            let done = matches!(&task[1], "x" | "X");
                            match op {
                                Op::TaskTodo => !done && &task[1] != "-",
                                Op::TaskDone => done,
                                _ => true,
                            }
                        })
                    })
                    .collect(),
            };
            let mut any = false;
            for unit in units {
                let unit = unit.start.max(whole.start)..unit.end.min(whole.end);
                if unit.start > unit.end {
                    continue;
                }
                let mut within = Found::default();
                if !matches(inner, doc, &Scope::Body(unit.clone()), &mut within) {
                    continue;
                }
                any = true;
                if within.body.is_empty() && *op != Op::Content {
                    // Show the matching task or line even without a word to mark.
                    within.body.push(unit.start..unit.start);
                }
                merge(found, within);
                if found.body.len() > MAX_FOUND {
                    break;
                }
            }
            any
        }
        Expr::Property(name, test) => {
            if !doc.markdown {
                return false;
            }
            let Some(value) = tags::yaml(&doc.text)
                .filter(|(front, _)| front.len() <= 64 * 1024)
                .and_then(|(front, _)| serde_yaml_ng::from_str::<Value>(front).ok())
                .and_then(|value| {
                    value.as_mapping()?.iter().find_map(|(key, value)| {
                        (key.as_str()?.to_lowercase() == *name).then(|| value.clone())
                    })
                })
            else {
                return false;
            };
            let Some(test) = test else { return true };
            if matches!(test, PropertyTest::Null) {
                return value.is_null();
            }
            let values: Vec<String> = match &value {
                Value::Sequence(items) => items.iter().filter_map(scalar).collect(),
                value => scalar(value).into_iter().collect(),
            };
            values.iter().any(|value| match test {
                PropertyTest::Null => false,
                PropertyTest::Compare(order, limit) => {
                    match (value.parse::<f64>(), limit.parse::<f64>()) {
                        (Ok(value), Ok(limit)) => value.partial_cmp(&limit) == Some(*order),
                        // ISO dates order as text.
                        (Err(_), Err(_)) => value.as_str().cmp(limit) == *order,
                        _ => false,
                    }
                }
                PropertyTest::Query(expr) => {
                    matches(expr, doc, &Scope::Value(value), &mut Found::default())
                }
            })
        }
    }
}

fn merge(into: &mut Found, from: Found) {
    into.titled |= from.titled;
    into.title.extend(from.title);
    into.body.extend(from.body);
}

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(value) => Some(value.to_string()),
        _ => None,
    }
}

fn lines(text: &str, range: Range<usize>) -> Vec<Range<usize>> {
    let mut at = range.start;
    text[range]
        .split_inclusive('\n')
        .map(|line| {
            let start = at;
            at += line.len();
            start..start + line.trim_end_matches(['\r', '\n']).len()
        })
        .collect()
}

fn markdown(text: &str) -> (usize, impl Iterator<Item = (Event<'_>, Range<usize>)>) {
    let start = tags::yaml(text).map_or(0, |(_, end)| end);
    let options = MarkdownOptions::ENABLE_TABLES | MarkdownOptions::ENABLE_GFM;
    (
        start,
        Markdown::new_ext(&text[start..], options).into_offset_iter(),
    )
}

fn sections(text: &str) -> Vec<Range<usize>> {
    let (offset, events) = markdown(text);
    let mut starts = vec![0];
    starts.extend(events.filter_map(|(event, range)| {
        matches!(event, Event::Start(Tag::Heading { .. })).then_some(offset + range.start)
    }));
    starts.push(text.len());
    starts.windows(2).map(|pair| pair[0]..pair[1]).collect()
}

/// Top-level blocks, with each list item separate from its nested items.
fn blocks(text: &str) -> Vec<Range<usize>> {
    let (offset, events) = markdown(text);
    let mut out: Vec<Range<usize>> = Vec::new();
    let mut items: Vec<usize> = Vec::new();
    let mut depth = 0usize;
    for (event, range) in events {
        let range = offset + range.start..offset + range.end;
        match event {
            Event::Start(tag) => {
                if matches!(tag, Tag::Item) {
                    if let Some(&parent) = items.last() {
                        out[parent].end = out[parent].end.min(range.start);
                    }
                    items.push(out.len());
                    out.push(range);
                } else if depth == 0 && !matches!(tag, Tag::List(_)) {
                    out.push(range);
                }
                depth += 1;
            }
            Event::End(tag) => {
                depth = depth.saturating_sub(1);
                if matches!(tag, TagEnd::Item) {
                    items.pop();
                }
            }
            _ => {}
        }
    }
    out
}

fn utf16(text: &str) -> usize {
    text.encode_utf16().count()
}

fn merged(mut ranges: Vec<Range<usize>>) -> Vec<Range<usize>> {
    ranges.sort_by_key(|range| (range.start, range.end));
    let mut out: Vec<Range<usize>> = Vec::new();
    for range in ranges {
        match out.last_mut() {
            Some(last) if range.start < last.end => last.end = last.end.max(range.end),
            _ => out.push(range),
        }
    }
    out
}

fn mark(text: &str, ranges: &[Range<usize>], prefix: usize) -> Vec<(usize, usize)> {
    ranges
        .iter()
        .filter(|range| range.start < range.end)
        .map(|range| {
            let from = prefix + utf16(&text[..range.start]);
            (from, from + utf16(&text[range.clone()]))
        })
        .collect()
}

fn excerpt(line: &str, ranges: &[Range<usize>]) -> (String, Vec<(usize, usize)>) {
    let first = &ranges[0];
    let start = line[..first.start]
        .char_indices()
        .rev()
        .nth(48)
        .map_or(0, |(at, c)| at + c.len_utf8());
    let after = |from: usize, count: usize| {
        line[from..]
            .char_indices()
            .nth(count)
            .map_or(line.len(), |(at, _)| from + at)
    };
    let end = after(start, 176).max(first.end.min(after(first.start, 400)));
    let shown = &line[start..end];
    let lead = shown.len() - shown.trim_start().len();
    let from = start + lead;
    let shown = shown.trim();
    let to = from + shown.len();
    let clipped: Vec<_> = ranges
        .iter()
        .map(|range| range.start.clamp(from, to) - from..range.end.clamp(from, to) - from)
        .collect();
    let snippet = format!(
        "{}{shown}{}",
        if start > 0 { "…" } else { "" },
        if end < line.len() { "…" } else { "" }
    );
    (snippet, mark(shown, &clipped, usize::from(start > 0)))
}

struct Match {
    name: String,
    exact: bool,
    titled: bool,
    count: usize,
    modified: u64,
    created: Option<u64>,
    id: String,
    hits: Vec<Hit>,
    truncated: bool,
}

fn note_match(doc: Document, found: Found, query: &str) -> Match {
    let title_ranges = mark(&doc.title, &merged(found.title), 0);
    let count = title_ranges.len() + found.body.len();
    let hit = |line, column, snippet, ranges| Hit {
        id: doc.id.clone(),
        title: doc.title.clone(),
        group: doc.group,
        line,
        column,
        snippet,
        ranges,
        title_ranges: title_ranges.clone(),
    };
    let body = merged(found.body);
    let all = lines(&doc.text, 0..doc.text.len());
    let mut hits = Vec::new();
    let mut title_line = None;
    if found.titled || body.is_empty() {
        title_line = all.iter().position(|range| {
            let line = doc.text[range.clone()].trim();
            line == doc.title || doc.markdown && line.strip_prefix("# ") == Some(doc.title.as_str())
        });
        let column = title_line.map_or(0, |index| {
            let line = &all[index];
            body.iter()
                .find(|range| line.contains(&range.start))
                .map_or(0, |range| utf16(&doc.text[line.start..range.start]))
        });
        hits.push(hit(
            title_line.map_or(1, |index| index + 1),
            column,
            String::new(),
            Vec::new(),
        ));
    }
    let mut truncated = false;
    let mut next = 0;
    let mut shown = 0;
    for (index, line) in all.iter().enumerate() {
        let mut ranges = Vec::new();
        while let Some(range) = body.get(next).filter(|range| range.start <= line.end) {
            ranges.push(
                range.start.max(line.start) - line.start..range.end.min(line.end) - line.start,
            );
            next += 1;
        }
        if ranges.is_empty() || title_line == Some(index) {
            continue;
        }
        if shown == MAX_PER_NOTE {
            truncated = true;
            break;
        }
        shown += 1;
        let text = &doc.text[line.clone()];
        let (snippet, marks) = excerpt(text, &ranges);
        // An empty snippet denotes a title result.
        let snippet = if snippet.is_empty() {
            "…".into()
        } else {
            snippet
        };
        hits.push(hit(
            index + 1,
            utf16(&text[..ranges[0].start]),
            snippet,
            marks,
        ));
    }
    Match {
        name: natural(file_name(&doc)),
        exact: doc.title.to_lowercase() == query.to_lowercase(),
        titled: found.titled,
        count,
        modified: doc.modified_ms,
        created: doc.created_ms,
        id: doc.id,
        hits,
        truncated,
    }
}

/// Pad digit runs so "Note 2" sorts before "Note 10".
fn natural(name: &str) -> String {
    let mut out = String::new();
    let mut digits = String::new();
    for c in name.to_lowercase().chars().chain(['\0']) {
        if c.is_ascii_digit() {
            digits.push(c);
            continue;
        }
        if !digits.is_empty() {
            out.push_str(&format!("{digits:0>20}"));
            digits.clear();
        }
        out.push(c);
    }
    out
}

pub(crate) fn run(
    query: &str,
    match_case: bool,
    sort: Sort,
    documents: impl IntoIterator<Item = Document>,
) -> Result<Results, String> {
    let query = query.trim();
    if query.len() > 4096 {
        return Err("This search is too long.".into());
    }
    let mut parser = Parser {
        rest: query,
        depth: 0,
    };
    let mut parts = Vec::new();
    while !parser.rest.is_empty() {
        parts.extend(parser.any(match_case)?);
        // Ignore an unmatched closing parenthesis.
        parser.rest = parser.rest.strip_prefix(')').unwrap_or(parser.rest);
    }
    let Some(expr) = all(parts) else {
        return Ok(Results::default());
    };
    let mut results = Results::default();
    highlights(&expr, &mut results.highlights);
    let mut notes: Vec<Match> = documents
        .into_iter()
        .filter_map(|doc| {
            let mut found = Found::default();
            matches(&expr, &doc, &Scope::Note, &mut found).then(|| note_match(doc, found, query))
        })
        .collect();
    notes.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
    match sort {
        Sort::Relevance => {
            notes.sort_by_key(|note| Reverse((note.exact, note.titled, note.count, note.modified)))
        }
        Sort::NameAsc => {}
        Sort::NameDesc => notes.reverse(),
        Sort::ModifiedDesc => notes.sort_by_key(|note| Reverse(note.modified)),
        Sort::ModifiedAsc => notes.sort_by_key(|note| note.modified),
        Sort::CreatedDesc => notes.sort_by_key(|note| Reverse(note.created)),
        Sort::CreatedAsc => notes.sort_by_key(|note| note.created.unwrap_or(u64::MAX)),
    }
    for note in notes {
        results.truncated |= note.truncated;
        for hit in note.hits {
            if results.hits.len() == MAX_HITS {
                results.truncated = true;
                return Ok(results);
            }
            results.hits.push(hit);
        }
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(path: &str, text: &str) -> Document {
        Document {
            id: path.into(),
            title: path
                .rsplit('/')
                .next()
                .unwrap()
                .trim_end_matches(".md")
                .into(),
            group: "Workspace",
            text: text.into(),
            markdown: path.ends_with(".md"),
            path: Some(path.into()),
            modified_ms: 0,
            created_ms: None,
        }
    }

    fn ids(query: &str, docs: &[(&str, &str)]) -> Vec<String> {
        let docs = docs.iter().map(|(path, text)| doc(path, text));
        let mut ids: Vec<_> = run(query, false, Sort::NameAsc, docs)
            .unwrap()
            .hits
            .into_iter()
            .map(|hit| hit.id)
            .collect();
        ids.dedup();
        ids
    }

    #[test]
    fn combines_words_phrases_groups_and_exclusions() {
        let docs = [
            ("a.md", "meeting about work"),
            ("b.md", "meeting then meetup"),
            ("c.md", "work and meeting, personal"),
            ("d.md", "they said \"hello\" twice"),
        ];
        assert_eq!(ids("meeting work", &docs), ["a.md", "c.md"]);
        assert_eq!(ids("\"meeting about\"", &docs), ["a.md"]);
        assert_eq!(
            ids("meeting (work OR meetup)", &docs),
            ["a.md", "b.md", "c.md"]
        );
        assert_eq!(ids("meeting -work", &docs), ["b.md"]);
        assert_eq!(ids("meeting -(work personal)", &docs), ["a.md", "b.md"]);
        assert_eq!(ids(r#""said \"hello\"""#, &docs), ["d.md"]);
        assert_eq!(ids("/me+t(ing|up)$/", &docs), ["b.md"]);
        // Input stays useful while it is being typed.
        for query in [
            "meetup (",
            "meetup OR",
            "meetup tag:",
            "\"meetup",
            "meetup )",
            "meetup -(",
        ] {
            assert_eq!(ids(query, &docs), ["b.md"], "{query}");
        }
        for query in ["", "()", "\"\"", "OR", "tag:", "-(", ")"] {
            assert!(ids(query, &docs).is_empty(), "{query}");
        }
        assert!(run("/(/", false, Sort::Relevance, []).is_err());
        assert!(run(&"(".repeat(500), false, Sort::Relevance, []).is_err());
        assert!(run(&"-".repeat(500), false, Sort::Relevance, []).is_err());
        assert!(run(&"line:".repeat(100), false, Sort::Relevance, []).is_err());
    }

    #[test]
    fn filters_by_file_path_tag_and_case() {
        let docs = [
            ("Daily/One.md", "HappyCat #Inbox/read"),
            ("Other/Daily.md", "happycat #inboxes"),
            ("Other/code.rs", "// #inbox daily"),
        ];
        assert_eq!(ids("file:daily", &docs), ["Other/Daily.md"]);
        assert_eq!(ids("file:.rs", &docs), ["Other/code.rs"]);
        assert_eq!(ids("path:\"daily/\"", &docs), ["Daily/One.md"]);
        assert_eq!(ids("content:daily", &docs), ["Other/code.rs"]);
        assert_eq!(ids("tag:#inbox", &docs), ["Daily/One.md"]);
        assert_eq!(ids("match-case:HappyCat", &docs), ["Daily/One.md"]);
        let run = |query| {
            let docs = docs.iter().map(|(path, text)| doc(path, text));
            super::run(query, true, Sort::Relevance, docs)
                .unwrap()
                .hits
                .len()
        };
        assert_eq!((run("happycat"), run("ignore-case:happycat")), (1, 2));
    }

    #[test]
    fn scopes_terms_to_lines_blocks_sections_and_tasks() {
        let text = "# One\n\nmix the\nflour\n\nwater\n\n# Two\n\n- [ ] call Ann\n  - [x] email Bob\n- [/] call Cy\n- [-] call Di";
        let docs = [("a.md", text)];
        let found = |query: &str| !ids(query, &docs).is_empty();
        assert!(!found("line:(mix flour)") && found("line:(mix the)"));
        assert!(found("block:(mix flour)") && !found("block:(mix water)"));
        assert!(found("section:(mix water)") && !found("section:(mix call)"));
        assert!(found("task:(email bob)") && !found("task:(ann bob)"));
        assert!(found("task-done:email") && !found("task-todo:email") && !found("task-done:call"));
        let todo = run("task-todo:", false, Sort::Relevance, [doc("a.md", text)]).unwrap();
        assert_eq!(
            todo.hits.iter().map(|hit| hit.line).collect::<Vec<_>>(),
            [10, 12]
        );
        assert!(!found("-line:water") && found("-line:absent"));
    }

    #[test]
    fn filters_by_properties() {
        let docs = [
            (
                "a.md",
                "---\nstatus: Draft\nduration: 4\naliases:\ndue: 2025-01-02\n---\n",
            ),
            (
                "b.md",
                "---\nstatus: Published\nduration: 10\naliases: [Name, Other]\n---\n",
            ),
            ("c.md", "status: Draft"),
        ];
        assert_eq!(ids("[status]", &docs), ["a.md", "b.md"]);
        assert_eq!(ids("[Status:draft]", &docs), ["a.md"]);
        assert_eq!(ids("[status:Draft OR Published]", &docs), ["a.md", "b.md"]);
        assert_eq!(ids("[aliases:null]", &docs), ["a.md"]);
        assert_eq!(ids("[aliases:Name]", &docs), ["b.md"]);
        assert_eq!(ids("[duration:<5]", &docs), ["a.md"]);
        assert_eq!(ids("[duration:>5]", &docs), ["b.md"]);
        assert_eq!(ids("[due:<2025-02-01]", &docs), ["a.md"]);
        assert_eq!(ids("-[status:draft]", &docs), ["b.md", "c.md"]);
    }

    #[test]
    fn marks_every_match_with_utf16_ranges() {
        let text = format!("{}🪴 é one É", "before ".repeat(20));
        let results = run("é", false, Sort::Relevance, [doc("É.md", &text)]).unwrap();
        assert_eq!(results.hits[0].title_ranges, [(0, 1)]);
        let hit = &results.hits[1];
        let units: Vec<u16> = hit.snippet.encode_utf16().collect();
        assert!(hit.snippet.starts_with('…'));
        assert_eq!(hit.ranges.len(), 2);
        for &(from, to) in &hit.ranges {
            assert_eq!(
                String::from_utf16(&units[from..to]).unwrap().to_lowercase(),
                "é"
            );
        }
        assert_eq!(hit.column, 143);
        let tag = run(
            "tag:x",
            false,
            Sort::Relevance,
            [doc("a.md", "---\ntags: [x]\n---\n")],
        )
        .unwrap();
        assert_eq!(
            (tag.hits[0].line, tag.hits[0].snippet.as_str()),
            (2, "tags: [x]")
        );
        let marked = run(
            "one file:b path:c -d [e:f] tag:g",
            false,
            Sort::Relevance,
            [],
        )
        .unwrap();
        assert_eq!(
            marked
                .highlights
                .iter()
                .map(|h| h.text.as_str())
                .collect::<Vec<_>>(),
            ["one", "g"]
        );
    }

    #[test]
    fn sorts_notes_and_keeps_their_matches_together() {
        let docs = || {
            [
                ("Note 10.md", 3, Some(1)),
                ("Note 2.md", 1, None),
                ("Alpha.md", 2, Some(5)),
            ]
            .map(|(path, modified_ms, created_ms)| Document {
                modified_ms,
                created_ms,
                ..doc(path, if path == "Alpha.md" { "note\nnote" } else { "" })
            })
        };
        let order = |sort| {
            let mut ids: Vec<_> = run("note", false, sort, docs())
                .unwrap()
                .hits
                .into_iter()
                .map(|hit| hit.id.trim_end_matches(".md").to_string())
                .collect();
            ids.dedup();
            ids.join(",")
        };
        assert_eq!(order(Sort::Relevance), "Note 10,Note 2,Alpha");
        assert_eq!(order(Sort::NameAsc), "Alpha,Note 2,Note 10");
        assert_eq!(order(Sort::NameDesc), "Note 10,Note 2,Alpha");
        assert_eq!(order(Sort::ModifiedDesc), "Note 10,Alpha,Note 2");
        assert_eq!(order(Sort::ModifiedAsc), "Note 2,Alpha,Note 10");
        assert_eq!(order(Sort::CreatedDesc), "Alpha,Note 10,Note 2");
        assert_eq!(order(Sort::CreatedAsc), "Note 10,Alpha,Note 2");
    }
}
