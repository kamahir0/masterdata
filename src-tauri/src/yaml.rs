use crate::model::{format_float, uid, Data, Source};
use indexmap::IndexMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuoteStyle {
    Plain,
    Single,
    Double,
}

#[derive(Debug, Clone)]
pub struct AstEntry {
    pub key: String,
    pub key_style: QuoteStyle,
    pub comment_before: Vec<String>,
    pub comment_inline: Option<String>,
    pub value: AstNode,
}

#[derive(Debug, Clone)]
pub enum AstKind {
    Scalar {
        value: Data,
        style: QuoteStyle,
        raw: Option<String>,
    },
    Map(Vec<AstEntry>),
    Seq(Vec<AstNode>),
}

#[derive(Debug, Clone)]
pub struct AstNode {
    pub comment_before: Vec<String>,
    pub comment_inline: Option<String>,
    pub kind: AstKind,
}

#[derive(Debug, Clone)]
pub struct YamlDocument {
    pub leading_comments: Vec<String>,
    pub root: AstNode,
    pub trailing_comments: Vec<String>,
}

impl AstNode {
    pub fn from_data(data: &Data) -> Self {
        let kind = match data {
            Data::Null | Data::Undefined => AstKind::Scalar {
                value: Data::Null,
                style: QuoteStyle::Plain,
                raw: None,
            },
            Data::Bool(_) | Data::Int(_) | Data::Float(_) | Data::Str(_) => AstKind::Scalar {
                value: data.clone(),
                style: QuoteStyle::Plain,
                raw: None,
            },
            Data::Array(items) => {
                AstKind::Seq(items.iter().map(AstNode::from_data).collect())
            }
            Data::Map(map) => {
                let mut entries = Vec::new();
                for (k, v) in map {
                    if matches!(v, Data::Undefined) {
                        continue;
                    }
                    entries.push(AstEntry {
                        key: k.clone(),
                        key_style: QuoteStyle::Plain,
                        comment_before: Vec::new(),
                        comment_inline: None,
                        value: AstNode::from_data(v),
                    });
                }
                AstKind::Map(entries)
            }
        };
        AstNode {
            comment_before: Vec::new(),
            comment_inline: None,
            kind,
        }
    }

    pub fn to_data(&self) -> Data {
        match &self.kind {
            AstKind::Scalar { value, .. } => value.clone(),
            AstKind::Seq(items) => Data::Array(items.iter().map(|i| i.to_data()).collect()),
            AstKind::Map(entries) => {
                let mut map = IndexMap::new();
                for e in entries {
                    map.insert(e.key.clone(), e.value.to_data());
                }
                Data::Map(map)
            }
        }
    }
}

pub fn parse_source(path: &str, input: &str, id: Option<String>) -> Source {
    let source_id = id.unwrap_or_else(uid);
    match parse_yaml_document(input) {
        Ok(doc) => Source {
            id: source_id,
            path: path.to_string(),
            data: doc.root.to_data(),
            raw: None,
            format_text: Some(input.to_string()),
            syntax_error: None,
        },
        Err(err) => Source {
            id: source_id,
            path: path.to_string(),
            data: Data::Null,
            raw: Some(input.to_string()),
            format_text: None,
            syntax_error: Some(err),
        },
    }
}

pub fn parse_structured_data(input: &str) -> Result<Data, String> {
    let doc = parse_yaml_document(input)
        .map_err(|e| format!("入力データの構文が不正です: {e}"))?;
    Ok(doc.root.to_data())
}

pub fn serialize(source: &Source, saved_text: Option<&str>) -> String {
    if let Some(raw) = &source.raw {
        return raw.clone();
    }
    let original = source.format_text.as_deref().or(saved_text);
    let crlf = original.map(|s| s.contains("\r\n")).unwrap_or(false);

    let doc = match original.and_then(|orig| parse_yaml_document(orig).ok()) {
        Some(mut parsed) => {
            parsed.root = sync_node(parsed.root, &source.data);
            parsed
        }
        None => YamlDocument {
            leading_comments: Vec::new(),
            root: AstNode::from_data(&source.data),
            trailing_comments: Vec::new(),
        },
    };

    let mut out = emit_document(&doc);
    if crlf {
        out = out.replace("\r\n", "\n").replace('\n', "\r\n");
    }
    out
}

fn attach_trailing_inline_comment(node: &mut AstNode, comment: String) {
    match &mut node.kind {
        AstKind::Scalar { .. } => {
            if node.comment_inline.is_none() {
                node.comment_inline = Some(comment);
            }
        }
        AstKind::Map(entries) => {
            if let Some(last) = entries.last_mut() {
                attach_trailing_inline_comment(&mut last.value, comment);
            } else if node.comment_inline.is_none() {
                node.comment_inline = Some(comment);
            }
        }
        AstKind::Seq(items) => {
            if let Some(last) = items.last_mut() {
                attach_trailing_inline_comment(last, comment);
            } else if node.comment_inline.is_none() {
                node.comment_inline = Some(comment);
            }
        }
    }
}

// Reserve unique matches before falling back to in-place edits. A deletion
// must never lend the removed row's comment to a surviving row.
fn sequence_matches(old: &[Data], next: &[Data]) -> Vec<Option<usize>> {
    let mut result = vec![None; next.len()];
    let mut used = vec![false; old.len()];
    for key in [Some("id"), None, Some("name")] {
        let identity = |value: &Data| {
            let v = match key {
                Some(k) => value
                    .get(k)
                    .filter(|v| matches!(v, Data::Int(_) | Data::Str(_)))?,
                None => value,
            };
            Some(crate::validation::fingerprint(v))
        };
        let mut indices = std::collections::HashMap::new();
        for (i, value) in old.iter().enumerate() {
            if let Some(k) = identity(value) {
                indices
                    .entry(k)
                    .and_modify(|entry| *entry = None)
                    .or_insert(Some(i));
            }
        }
        let mut seen = std::collections::HashMap::new();
        for (j, value) in next.iter().enumerate() {
            if let Some(k) = identity(value) {
                seen.entry(k)
                    .and_modify(|entry| *entry = None)
                    .or_insert(Some(j));
            }
        }
        for (k, j) in seen {
            if let (Some(&Some(i)), Some(j)) = (indices.get(&k), j) {
                if !used[i] && result[j].is_none() {
                    result[j] = Some(i);
                    used[i] = true;
                }
            }
        }
        if result.iter().all(Option::is_some) {
            break;
        }
    }
    if old.len() == next.len() {
        for (i, matched) in result.iter_mut().enumerate() {
            if matched.is_none() && !used[i] {
                *matched = Some(i);
            }
        }
    }
    result
}

fn sync_node(mut node: AstNode, next: &Data) -> AstNode {
    match (&mut node.kind, next) {
        (AstKind::Map(entries), Data::Map(next_map)) => {
            if let Some(inline) = node.comment_inline.take() {
                if let Some(last) = entries.last_mut() {
                    attach_trailing_inline_comment(&mut last.value, inline);
                } else {
                    node.comment_inline = Some(inline);
                }
            }
            let mut kept = Vec::new();
            for mut entry in entries.drain(..) {
                if let Some(next_val) = next_map.get(&entry.key) {
                    if !matches!(next_val, Data::Undefined) {
                        entry.value = sync_node(entry.value, next_val);
                        kept.push(entry);
                    }
                }
            }
            for (k, v) in next_map {
                if matches!(v, Data::Undefined) {
                    continue;
                }
                if !kept.iter().any(|e| &e.key == k) {
                    kept.push(AstEntry {
                        key: k.clone(),
                        key_style: QuoteStyle::Plain,
                        comment_before: Vec::new(),
                        comment_inline: None,
                        value: AstNode::from_data(v),
                    });
                }
            }
            node.kind = AstKind::Map(kept);
            node
        }
        (AstKind::Seq(items), Data::Array(next_arr)) => {
            let previous = items.iter().map(AstNode::to_data).collect::<Vec<_>>();
            let matches = sequence_matches(&previous, next_arr);
            let mut old = items.drain(..).map(Some).collect::<Vec<_>>();
            let updated = next_arr
                .iter()
                .zip(matches)
                .map(|(val, index)| match index.and_then(|i| old[i].take()) {
                    Some(prev) => sync_node(prev, val),
                    None => AstNode::from_data(val),
                })
                .collect();
            node.kind = AstKind::Seq(updated);
            node
        }
        (
            AstKind::Scalar {
                value,
                style,
                raw,
            },
            Data::Null | Data::Bool(_) | Data::Int(_) | Data::Float(_) | Data::Str(_),
        ) => {
            if value != next {
                *value = next.clone();
                *raw = None;
                if !matches!(next, Data::Str(_)) {
                    *style = QuoteStyle::Plain;
                }
            }
            node
        }
        _ => {
            let mut replacement = AstNode::from_data(next);
            replacement.comment_before = node.comment_before;
            replacement.comment_inline = node.comment_inline;
            replacement
        }
    }
}

fn needs_quoting(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    if s.starts_with(' ')
        || s.ends_with(' ')
        || s.chars()
            .any(|c| (c != ' ' && c.is_whitespace()) || c.is_control() || matches!(c, '"' | '\''))
    {
        return true;
    }
    let lower = s.to_ascii_lowercase();
    if ["0x", "0o", "0b"]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
    {
        return true;
    }
    if matches!(
        lower.as_str(),
        "null"
            | "~"
            | "true"
            | "false"
            | "yes"
            | "no"
            | "on"
            | "off"
            | ".inf"
            | "+.inf"
            | "-.inf"
            | ".nan"
    ) {
        return true;
    }
    let first = s.chars().next().unwrap();
    if matches!(
        first,
        '-' | '?'
            | ':'
            | ','
            | '['
            | ']'
            | '{'
            | '}'
            | '#'
            | '&'
            | '*'
            | '!'
            | '|'
            | '>'
            | '\''
            | '"'
            | '%'
            | '@'
            | '`'
    ) {
        return true;
    }
    if s.contains(": ")
        || s.contains(" #")
        || s.contains("\t#")
        || s.ends_with(':')
        || s.contains(['{', '}', '[', ']', ','])
    {
        return true;
    }
    if s.parse::<i128>().is_ok() || s.parse::<f64>().is_ok() {
        return true;
    }
    // At the start of a line, "..." ends the document.
    if s == "..." || s.starts_with("... ") {
        return true;
    }
    if s.chars().all(|c| c.is_ascii_digit() || c == '_') {
        return true;
    }
    false
}

fn format_key(key: &str, style: QuoteStyle) -> String {
    match style {
        QuoteStyle::Double => serde_json::to_string(key).unwrap_or_else(|_| format!("\"{key}\"")),
        QuoteStyle::Single => format!("'{}'", key.replace('\'', "''")),
        QuoteStyle::Plain => {
            if needs_quoting(key) {
                serde_json::to_string(key).unwrap_or_else(|_| format!("\"{key}\""))
            } else {
                key.to_string()
            }
        }
    }
}

fn format_scalar(value: &Data, style: QuoteStyle, raw: Option<&str>) -> String {
    if let Some(r) = raw {
        return r.to_string();
    }
    match value {
        Data::Null | Data::Undefined => "null".to_string(),
        Data::Bool(b) => b.to_string(),
        Data::Int(n) => n.to_string(),
        Data::Float(f) => {
            let plain = format_float(*f);
            // A whole number beyond 128 bits is read back as text when written
            // as digits (3.4028235e38 becomes 39 digits). Keep it a number.
            if f.is_finite() && !plain.contains('.') && plain.parse::<i128>().is_err() {
                format!("{f:e}")
            } else {
                plain
            }
        }
        Data::Str(s) if s.chars().any(char::is_control) => serde_json::to_string(s).unwrap(),
        Data::Str(s) => match style {
            QuoteStyle::Double => serde_json::to_string(s).unwrap_or_else(|_| format!("\"{s}\"")),
            QuoteStyle::Single => format!("'{}'", s.replace('\'', "''")),
            QuoteStyle::Plain => {
                if needs_quoting(s) {
                    serde_json::to_string(s).unwrap_or_else(|_| format!("\"{s}\""))
                } else {
                    s.clone()
                }
            }
        },
        Data::Array(_) => "[]".to_string(),
        Data::Map(_) => "{}".to_string(),
    }
}

fn with_inline(line: String, comment: Option<&str>) -> String {
    match comment {
        Some(c) if !c.is_empty() => format!("{line} {c}"),
        _ => line,
    }
}

fn emit_document(doc: &YamlDocument) -> String {
    let mut lines = Vec::new();
    for c in &doc.leading_comments {
        lines.push(c.clone());
    }
    for c in &doc.root.comment_before {
        lines.push(c.clone());
    }
    emit_node(&doc.root, 0, &mut lines);
    for c in &doc.trailing_comments {
        lines.push(c.clone());
    }
    if lines.is_empty() {
        return "null\n".to_string();
    }
    let mut result = lines.join("\n");
    if !result.ends_with('\n') {
        result.push('\n');
    }
    result
}

fn is_empty_collection(node: &AstNode) -> Option<&'static str> {
    match &node.kind {
        AstKind::Map(entries) if entries.is_empty() => Some("{}"),
        AstKind::Seq(items) if items.is_empty() => Some("[]"),
        _ => None,
    }
}

fn emit_node(node: &AstNode, indent: usize, lines: &mut Vec<String>) {
    let pad = " ".repeat(indent);
    match &node.kind {
        AstKind::Scalar { value, style, raw } => {
            let s = format_scalar(value, *style, raw.as_deref());
            lines.push(with_inline(
                format!("{pad}{s}"),
                node.comment_inline.as_deref(),
            ));
        }
        AstKind::Map(entries) => {
            if entries.is_empty() {
                lines.push(with_inline(
                    format!("{pad}{{}}"),
                    node.comment_inline.as_deref(),
                ));
                return;
            }
            for entry in entries {
                emit_map_entry(entry, indent, None, lines);
            }
        }
        AstKind::Seq(items) => {
            if items.is_empty() {
                lines.push(with_inline(
                    format!("{pad}[]"),
                    node.comment_inline.as_deref(),
                ));
                return;
            }
            for item in items {
                emit_seq_item(item, indent, lines);
            }
        }
    }
}

fn emit_map_entry(
    entry: &AstEntry,
    indent: usize,
    first_line_prefix: Option<&str>,
    lines: &mut Vec<String>,
) {
    let pad = " ".repeat(indent);
    for c in &entry.comment_before {
        lines.push(format!("{pad}{c}"));
    }
    for c in &entry.value.comment_before {
        lines.push(format!("{pad}{c}"));
    }
    let prefix = first_line_prefix
        .map(|s| s.to_string())
        .unwrap_or_else(|| pad.clone());
    let key_str = format_key(&entry.key, entry.key_style);

    if let Some(empty_tok) = is_empty_collection(&entry.value) {
        let inline = entry
            .value
            .comment_inline
            .as_deref()
            .or(entry.comment_inline.as_deref());
        lines.push(with_inline(format!("{prefix}{key_str}: {empty_tok}"), inline));
        return;
    }

    match &entry.value.kind {
        AstKind::Scalar { value, style, raw } => {
            let val_str = format_scalar(value, *style, raw.as_deref());
            let inline = entry
                .value
                .comment_inline
                .as_deref()
                .or(entry.comment_inline.as_deref());
            lines.push(with_inline(format!("{prefix}{key_str}: {val_str}"), inline));
        }
        AstKind::Map(sub_entries) => {
            lines.push(with_inline(
                format!("{prefix}{key_str}:"),
                entry
                    .comment_inline
                    .as_deref()
                    .or(entry.value.comment_inline.as_deref()),
            ));
            for sub in sub_entries {
                emit_map_entry(sub, indent + 2, None, lines);
            }
        }
        AstKind::Seq(items) => {
            lines.push(with_inline(
                format!("{prefix}{key_str}:"),
                entry
                    .comment_inline
                    .as_deref()
                    .or(entry.value.comment_inline.as_deref()),
            ));
            for item in items {
                emit_seq_item(item, indent + 2, lines);
            }
        }
    }
}

fn emit_seq_item(item: &AstNode, indent: usize, lines: &mut Vec<String>) {
    let pad = " ".repeat(indent);
    for c in &item.comment_before {
        lines.push(format!("{pad}{c}"));
    }
    if let Some(empty_tok) = is_empty_collection(item) {
        lines.push(with_inline(
            format!("{pad}- {empty_tok}"),
            item.comment_inline.as_deref(),
        ));
        return;
    }
    match &item.kind {
        AstKind::Scalar { value, style, raw } => {
            let val_str = format_scalar(value, *style, raw.as_deref());
            lines.push(with_inline(
                format!("{pad}- {val_str}"),
                item.comment_inline.as_deref(),
            ));
        }
        AstKind::Map(entries) => {
            let first = &entries[0];
            if first.comment_before.is_empty() && first.value.comment_before.is_empty() {
                let first_prefix = format!("{pad}- ");
                emit_map_entry(first, indent + 2, Some(&first_prefix), lines);
                for rest in &entries[1..] {
                    emit_map_entry(rest, indent + 2, None, lines);
                }
            } else {
                lines.push(with_inline(
                    format!("{pad}-"),
                    item.comment_inline.as_deref(),
                ));
                for e in entries {
                    emit_map_entry(e, indent + 2, None, lines);
                }
            }
        }
        AstKind::Seq(sub_items) => {
            lines.push(with_inline(
                format!("{pad}-"),
                item.comment_inline.as_deref(),
            ));
            for sub in sub_items {
                emit_seq_item(sub, indent + 2, lines);
            }
        }
    }
}

// --- Parser ---

#[derive(Debug, Clone)]
struct LineInfo {
    indent: usize,
    content: String,
    comment: Option<String>,
}

// YAML separation uses ASCII space/tab. Quotes and flow collections only
// start at a token boundary, never inside a plain scalar.
fn separation(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r')
}

#[derive(Default)]
struct LineScanner {
    quote: Option<char>,
    depth: usize,
    plain: bool,
}

impl LineScanner {
    fn scan<'a>(&mut self, line: &'a str) -> (&'a str, Option<String>) {
        let mut chars = line.char_indices().peekable();
        let mut separated = true;
        while let Some((i, c)) = chars.next() {
            if let Some(q) = self.quote {
                if q == '"' && c == '\\' || q == '\'' && c == q && line[i + 1..].starts_with(q) {
                    chars.next();
                } else if c == q {
                    self.quote = None;
                }
            } else if c == '#' && separated {
                return (
                    line[..i].trim_end_matches(separation),
                    Some(line[i..].to_string()),
                );
            } else if (c == ':' && (self.depth > 0 || line[i + 1..].starts_with(separation)))
                || (c == '-' && !self.plain && line[i + 1..].starts_with(separation))
                || (c == ',' && self.depth > 0)
            {
                self.plain = false;
            } else if matches!(c, ']' | '}') && self.depth > 0 {
                self.depth -= 1;
                self.plain = false;
            } else if !self.plain && !separation(c) {
                match c {
                    '"' | '\'' => self.quote = Some(c),
                    '[' | '{' => self.depth += 1,
                    _ => self.plain = true,
                }
            }
            separated = separation(c);
        }
        let trimmed = line.trim_end_matches(separation);
        // Inside double quotes, "\ " at the end of a line is an escaped space.
        // Trimming it would leave "\" plus the line break: a line continuation.
        let escapes = trimmed.len() - trimmed.trim_end_matches('\\').len();
        if self.quote == Some('"') && escapes % 2 == 1 && trimmed.len() < line.len() {
            return (&line[..trimmed.len() + 1], None);
        }
        (trimmed, None)
    }
}

// Consume raw lines before comment/quote scanning. A block's #, indentation
// beyond the content column, and trailing spaces are part of its value.
fn block_scalar(
    lines: &[&str],
    idx: &mut usize,
    parent: usize,
    header: &str,
) -> Result<String, String> {
    let mut width = None;
    let mut chomp = None;
    for c in header.chars().skip(1) {
        match c {
            '1'..='9' if width.is_none() => width = Some(parent + c.to_digit(10).unwrap() as usize),
            '+' | '-' if chomp.is_none() => chomp = Some(c),
            _ => return Err("ブロックスカラーの指定が不正です。".into()),
        }
    }
    let mut result = String::new();
    let mut breaks = 0;
    let mut previous_indented = false;
    while *idx + 1 < lines.len() {
        let line = lines[*idx + 1];
        let spaces = line.len() - line.trim_start_matches(' ').len();
        if spaces < line.len() && spaces < width.unwrap_or(parent + 1) {
            break;
        }
        if spaces < line.len() {
            width.get_or_insert(spaces);
        }
        *idx += 1;
        let text = line.get(width.unwrap_or(spaces)..).unwrap_or("");
        if !text.is_empty() {
            let indented = text.starts_with([' ', '\t']);
            if header.starts_with('>') && !result.is_empty() && !indented && !previous_indented {
                if breaks == 1 {
                    result.push(' ');
                }
                breaks -= 1;
            }
            result.extend(std::iter::repeat_n('\n', breaks));
            result.push_str(text);
            previous_indented = indented;
            breaks = 0;
        }
        if *idx + 1 < lines.len() || !line.is_empty() {
            breaks += 1;
        }
    }
    match chomp {
        Some('+') => result.extend(std::iter::repeat_n('\n', breaks)),
        Some('-') => {}
        _ if !result.is_empty() && breaks > 0 => result.push('\n'),
        _ => {}
    }
    Ok(result)
}

fn parse_yaml_document(input: &str) -> Result<YamlDocument, String> {
    // A UTF-8 byte order mark is not part of the first key. The editor's
    // YAML library reads such files too and writes edited ones without it.
    // The mark may follow empty lines (files joined together).
    let after_breaks = input.trim_start_matches(['\n', '\r']);
    let input = if after_breaks.starts_with('\u{feff}') {
        after_breaks.trim_start_matches('\u{feff}')
    } else {
        input
    };
    // Any run of CR before LF is one line break ("\r\r\n" comes from a
    // CRLF file converted twice). A CR left behind would end up in values.
    let mut normalized = input.replace("\r\n", "\n");
    while normalized.contains("\r\n") {
        normalized = normalized.replace("\r\n", "\n");
    }
    // Fast check if entire document is a flow collection/scalar (e.g. JSON or multiline flow)
    let trimmed = normalized.trim_matches(separation);
    if trimmed.is_empty() {
        return Ok(YamlDocument {
            leading_comments: Vec::new(),
            root: AstNode::from_data(&Data::Null),
            trailing_comments: Vec::new(),
        });
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let mut cursor = FlowCursor::new(trimmed);
        let node = cursor.parse_flow_node()?;
        cursor.skip_ws_and_comments();
        if !cursor.is_eof() {
            return Err("YAML/JSONの末尾に不正な文字があります。".to_string());
        }
        return Ok(YamlDocument {
            leading_comments: Vec::new(),
            root: node,
            trailing_comments: Vec::new(),
        });
    }

    let raw_lines: Vec<&str> = normalized.split('\n').collect();
    let mut leading_comments = Vec::new();
    let mut parsed_lines: Vec<LineInfo> = Vec::new();
    let mut pending_comments: Vec<String> = Vec::new();
    let mut seen_content = false;
    let mut seen_start = false;

    let mut idx = 0;
    while idx < raw_lines.len() {
        let raw_line = raw_lines[idx];
        let indent = raw_line.chars().take_while(|c| *c == ' ').count();
        let rest = &raw_line[indent..];
        if rest.trim_matches(separation).is_empty() {
            idx += 1;
            continue;
        }
        // A comment may stand after tabs; only content may not.
        let rest = if rest.trim_start_matches(separation).starts_with('#') {
            rest.trim_start_matches(separation)
        } else {
            rest
        };
        if rest.starts_with('\t') {
            return Err("インデントにタブ文字は使用できません。".to_string());
        }
        // The editor's YAML library reads a tab after the dash as a separator.
        // Read as part of the value, the item would become the text "-<tab>x".
        if tab_after_dash(rest) {
            return Err("ハイフンの後のタブはサポートしていません。空白にしてください。".to_string());
        }
        if rest.starts_with('#') {
            if !seen_content {
                leading_comments.push(rest.trim_end().to_string());
            } else {
                pending_comments.push(rest.trim_end().to_string());
            }
            idx += 1;
            continue;
        }
        if !seen_content
            && indent == 0
            && (rest == "---" || rest.starts_with("--- ") || rest.starts_with("---\t"))
        {
            // Content may follow the start marker on its line. Skipping the
            // line would drop it without a word.
            let text = rest[3..].trim_matches(separation);
            if !text.is_empty() && !text.starts_with('#') {
                return Err("文書の開始の印（---）と同じ行に内容を書く形はサポートしていません。".to_string());
            }
            // A second marker starts a second document.
            if seen_start {
                return Err("複数の文書はサポートしていません。".to_string());
            }
            seen_start = true;
            idx += 1;
            continue;
        }
        // The end marker stands at the start of a line. Indented, "..." is a value.
        if indent == 0 && (rest == "..." || rest.starts_with("... ") || rest.starts_with("...\t")) {
            // The editor's YAML library reports text after the end marker as a
            // second document. Reading only the first part would hide it. Only
            // comments may follow; the editor itself writes "... # comment".
            let comment_or_blank = |text: &str| {
                let text = text.trim_matches(separation);
                text.is_empty() || text.starts_with('#')
            };
            if !comment_or_blank(&rest[3..])
                || !raw_lines[idx + 1..].iter().all(|line| comment_or_blank(line))
            {
                return Err("文書の終了の印（...）の後ろに内容があります。".to_string());
            }
            break;
        }
        seen_content = true;
        for c in pending_comments.drain(..) {
            parsed_lines.push(LineInfo {
                indent,
                content: String::new(),
                comment: Some(c),
            });
        }

        let mut scanner = LineScanner::default();
        let (first, mut comment) = scanner.scan(rest);
        let mut content = first.to_string();
        let mut gap_in_value = false;
        while scanner.depth > 0 || scanner.quote.is_some() {
            let quoted = scanner.quote.is_some();
            idx += 1;
            let line = raw_lines.get(idx).ok_or_else(|| {
                if quoted {
                    "引用符が閉じられていません。"
                } else {
                    "コレクションの括弧が閉じられていません。"
                }
            })?;
            // Across an empty line, the editor's YAML library joins a value
            // with a line break and this parser with spaces. An empty line
            // before a comma, a colon or a closing bracket continues nothing.
            let text = line.trim_start_matches(separation);
            if !quoted {
                if text.is_empty() {
                    gap_in_value |= scanner.plain;
                } else if !text.starts_with('#') {
                    let ends_value = text.starts_with([',', ']', '}'])
                        || text == ":"
                        || text.starts_with(": ")
                        || text.starts_with(":\t");
                    if gap_in_value && !ends_value {
                        return Err("かっこの中の値を、空行をはさんで続ける書き方はサポートしていません。".to_string());
                    }
                    gap_in_value = false;
                }
            }
            let (part, next_comment) = scanner.scan(text);
            content.push(if quoted { '\n' } else { ' ' });
            content.push_str(part);
            comment = next_comment;
        }
        // One line can open several nested sequences ("- - value").
        let mut item = content.as_str();
        let mut last_dash = 0;
        while let Some(rest) = item.strip_prefix("- ") {
            last_dash = content.len() - item.len();
            item = rest.trim_start_matches(' ');
            if tab_after_dash(item)
                || (item.starts_with('\t') && is_seq_line(item.trim_start_matches(separation)))
            {
                return Err("ハイフンの後のタブはサポートしていません。空白にしてください。".to_string());
            }
        }
        let pair = split_key_value(item)?;
        let header = pair.as_ref().map(|(_, _, v)| v.as_str()).unwrap_or(item);
        // A continuation line must be indented past the key, or past the
        // innermost dash when the item is a bare scalar. Otherwise the next
        // item of a nested sequence would be folded into this value.
        let parent = if pair.is_some() {
            indent + content.len() - item.len()
        } else {
            indent + last_dash
        };
        // Before nested sequences were read, a value after "-  key:" (extra
        // spaces after the dash) could continue anywhere past "dash + 2". A
        // line there that is neither a key nor an item fits no YAML structure,
        // so it can only be such a continuation. Keep reading it.
        let lenient = |line: &str| {
            let spaces = line.len() - line.trim_start_matches(' ').len();
            let text = line.trim_matches(separation);
            pair.is_some()
                && content.starts_with("-  ")
                && spaces > indent + 2
                && spaces <= parent
                && !(text.contains(": ") || text.contains(":\t") || text.ends_with(':'))
                && !is_seq_line(text)
        };
        if header.starts_with(['|', '>']) {
            let first = raw_lines[idx + 1..].iter().find(|l| !l.trim_matches(separation).is_empty());
            let parent = if first.is_some_and(|l| lenient(l)) { indent + 2 } else { parent };
            let text = block_scalar(&raw_lines, &mut idx, parent, header)?;
            content.truncate(content.len() - header.len());
            content.push_str(&serde_json::to_string(&text).unwrap());
        } else if !header.is_empty()
            && header != "-"
            && !header.starts_with(['"', '\'', '{', '[', '&', '*'])
        {
            // yaml@2 may keep a PLAIN scalar when editing it into multiple
            // lines. One physical break folds to a space, blank lines to LF.
            let mut end = idx;
            let mut value = String::new();
            while comment.is_none() {
                end += 1;
                let Some(line) = raw_lines.get(end) else {
                    break;
                };
                let spaces = line.len() - line.trim_start_matches(' ').len();
                // Leading tabs of a continuation line are not part of the value,
                // and a line of spaces and tabs is an empty line.
                let part = line.trim_start_matches(separation);
                if part.is_empty() {
                    continue;
                }
                if (spaces <= parent && !lenient(line)) || part.starts_with('#') {
                    break;
                }
                let mut continuation = LineScanner {
                    plain: true,
                    ..Default::default()
                };
                let (part, trailing) = continuation.scan(part);
                if part.contains(": ") || part.ends_with(':') || part.contains(":\t") {
                    return Err("複数行の値にマップのキーは指定できません。".into());
                }
                if value.is_empty() {
                    value.push_str(header);
                }
                if end == idx + 1 {
                    value.push(' ');
                } else {
                    value.extend(std::iter::repeat_n('\n', end - idx - 1));
                }
                value.push_str(part);
                comment = trailing;
                idx = end;
            }
            if !value.is_empty() {
                content.truncate(content.len() - header.len());
                content.push_str(&serde_json::to_string(&value).unwrap());
            }
        }
        parsed_lines.push(LineInfo {
            indent,
            content,
            comment,
        });
        idx += 1;
    }

    let trailing_comments = pending_comments;
    if parsed_lines.is_empty() {
        return Ok(YamlDocument {
            leading_comments,
            root: AstNode::from_data(&Data::Null),
            trailing_comments,
        });
    }

    let mut pos = 0;
    let base_indent = parsed_lines
        .iter()
        .find(|l| !l.content.is_empty())
        .map(|l| l.indent)
        .unwrap_or(0);
    let root = parse_block_node(&parsed_lines, &mut pos, base_indent)?;
    let mut final_trailing = trailing_comments;
    while pos < parsed_lines.len() {
        if parsed_lines[pos].content.is_empty() {
            if let Some(c) = &parsed_lines[pos].comment {
                final_trailing.push(c.clone());
            }
            pos += 1;
        } else {
            return Err(format!(
                "YAMLのインデントまたは構文が不正です: {}",
                parsed_lines[pos].content
            ));
        }
    }

    Ok(YamlDocument {
        leading_comments,
        root,
        trailing_comments: final_trailing,
    })
}

fn collect_comments(lines: &[LineInfo], pos: &mut usize, min_indent: usize) -> Vec<String> {
    let mut comments = Vec::new();
    while *pos < lines.len() && lines[*pos].content.is_empty() {
        if lines[*pos].indent < min_indent {
            break;
        }
        if let Some(c) = &lines[*pos].comment {
            comments.push(c.clone());
        }
        *pos += 1;
    }
    comments
}

fn is_seq_line(content: &str) -> bool {
    content == "-" || content.starts_with("- ")
}

// A dash followed by a tab and then a value. A tab with nothing after it is
// only space at the end of the line.
fn tab_after_dash(text: &str) -> bool {
    text.strip_prefix("-\t").is_some_and(|after| {
        let after = after.trim_start_matches(separation);
        !after.is_empty() && !after.starts_with('#')
    })
}

fn split_key_value(content: &str) -> Result<Option<(String, QuoteStyle, String)>, String> {
    let chars: Vec<char> = content.chars().collect();
    if chars.is_empty() || chars[0] == '[' || chars[0] == '{' {
        return Ok(None);
    }
    if chars[0] == '"' || chars[0] == '\'' {
        let mut cursor = FlowCursor::new(content);
        let (key, style) = cursor.parse_key_string()?;
        cursor.skip_spaces();
        if cursor.peek() == Some(':') {
            cursor.advance();
            if cursor.is_eof() || cursor.peek().map(|c| separation(c)).unwrap_or(false) {
                cursor.skip_spaces();
                let rest = cursor.remaining().to_string();
                return Ok(Some((key, style, rest)));
            }
        }
        return Ok(None);
    }
    for i in 0..chars.len() {
        if chars[i] == ':' && (i + 1 == chars.len() || separation(chars[i + 1])) {
            let key_raw: String = chars[..i].iter().collect();
            let key = key_raw.trim_matches(separation).to_string();
            if key.is_empty() {
                return Err("キー名が空です。".to_string());
            }
            let rest: String = chars[i + 1..].iter().collect();
            return Ok(Some((
                key,
                QuoteStyle::Plain,
                rest.trim_matches(separation).to_string(),
            )));
        }
    }
    Ok(None)
}

fn parse_block_node(
    lines: &[LineInfo],
    pos: &mut usize,
    expected_indent: usize,
) -> Result<AstNode, String> {
    let leading = collect_comments(lines, pos, expected_indent);
    if *pos >= lines.len() {
        let mut n = AstNode::from_data(&Data::Null);
        n.comment_before = leading;
        return Ok(n);
    }
    let line = &lines[*pos];
    if line.indent != expected_indent {
        return Err(format!(
            "インデントが不正です（期待: {}, 実際: {}）: {}",
            expected_indent, line.indent, line.content
        ));
    }

    if is_seq_line(&line.content) {
        let seq = parse_block_seq(lines, pos, expected_indent, leading)?;
        return Ok(seq);
    }

    if split_key_value(&line.content)?.is_some() {
        let map = parse_block_map(lines, pos, expected_indent, leading, None)?;
        return Ok(map);
    }

    let inline_comment = line.comment.clone();
    let content = line.content.clone();
    *pos += 1;
    let mut node = parse_inline_value(&content)?;
    node.comment_before = leading;
    node.comment_inline = inline_comment;
    Ok(node)
}

// The text of a sequence item and the column where it starts, counted from
// the dash. Other tools write more than one space after the dash.
fn after_dash(content: &str) -> (&str, usize) {
    if content == "-" {
        return ("", 2);
    }
    let rest = &content[2..];
    let text = rest.trim_start_matches(separation);
    (text.trim_end_matches(separation), 2 + rest.len() - text.len())
}

fn parse_block_seq(
    lines: &[LineInfo],
    pos: &mut usize,
    seq_indent: usize,
    first_item_comments: Vec<String>,
) -> Result<AstNode, String> {
    parse_block_seq_from(lines, pos, seq_indent, first_item_comments, None)
}

// `inline_first` is the text after the dash of a first item that shares its
// line with the dash of the enclosing sequence ("- - value").
fn parse_block_seq_from(
    lines: &[LineInfo],
    pos: &mut usize,
    seq_indent: usize,
    mut first_item_comments: Vec<String>,
    mut inline_first: Option<(&str, Option<String>)>,
) -> Result<AstNode, String> {
    let mut items = Vec::new();
    loop {
        let (content, line_comment, item_comments) = match inline_first.take() {
            Some((content, comment)) => (content, comment, std::mem::take(&mut first_item_comments)),
            None => {
                if *pos >= lines.len() {
                    break;
                }
                let mut item_comments = std::mem::take(&mut first_item_comments);
                item_comments.extend(collect_comments(lines, pos, seq_indent));
                if *pos >= lines.len() {
                    break;
                }
                let line = &lines[*pos];
                if line.indent < seq_indent {
                    break;
                }
                if line.indent > seq_indent {
                    return Err(format!("リスト要素のインデントが不正です: {}", line.content));
                }
                if !is_seq_line(&line.content) {
                    break;
                }
                let line_comment = line.comment.clone();
                *pos += 1;
                (line.content.as_str(), line_comment, item_comments)
            }
        };
        let (after_dash, offset) = after_dash(content);
        let item_indent = seq_indent + offset;

        if is_seq_line(after_dash) {
            // The editor writes a sequence inside a sequence as "- - value".
            // Read as a scalar, it would silently turn into the text "- value".
            let mut nested = parse_block_seq_from(
                lines,
                pos,
                item_indent,
                Vec::new(),
                Some((after_dash, line_comment)),
            )?;
            nested.comment_before = item_comments;
            items.push(nested);
            continue;
        }

        if after_dash.is_empty() {
            let child_comments = collect_comments(lines, pos, seq_indent + 1);
            if *pos < lines.len() && lines[*pos].indent > seq_indent {
                let child_indent = lines[*pos].indent;
                let mut item_node = parse_block_node(lines, pos, child_indent)?;
                let mut combined = item_comments;
                combined.extend(child_comments);
                item_node.comment_before = combined;
                if item_node.comment_inline.is_none() {
                    item_node.comment_inline = line_comment;
                }
                items.push(item_node);
            } else {
                let mut item_node = AstNode::from_data(&Data::Null);
                item_node.comment_before = item_comments;
                item_node.comment_inline = line_comment;
                items.push(item_node);
            }
            continue;
        }

        if let Some((k, k_style, v_rest)) = split_key_value(after_dash)? {
            // Before nested sequences were read, the keys of an item were
            // expected two columns after the dash even when the first key stood
            // further right ("-  a: 1" then "  b: 2"). A line between the dash
            // and the first key fits no YAML structure, so an item that has
            // one was written that way. Such files must stay readable.
            // 経緯: align-yaml-reading / テスト: not_yet_aligned_yaml_is_read_by_one_side_only
            let old_style = offset > 2
                && lines[*pos..]
                    .iter()
                    .take_while(|l| l.content.is_empty() || l.indent > seq_indent)
                    .any(|l| !l.content.is_empty() && l.indent < item_indent);
            let map_indent = if old_style { seq_indent + 2 } else { item_indent };
            let first_entry =
                parse_map_entry_from_parts(lines, pos, map_indent, k, k_style, &v_rest, line_comment)?;
            let map_node =
                parse_block_map(lines, pos, map_indent, item_comments, Some(first_entry))?;
            items.push(map_node);
        } else {
            let mut item_node = parse_inline_value(after_dash)?;
            item_node.comment_before = item_comments;
            item_node.comment_inline = line_comment;
            items.push(item_node);
        }
    }

    Ok(AstNode {
        comment_before: Vec::new(),
        comment_inline: None,
        kind: AstKind::Seq(items),
    })
}

fn parse_map_entry_from_parts(
    lines: &[LineInfo],
    pos: &mut usize,
    parent_indent: usize,
    key: String,
    key_style: QuoteStyle,
    v_rest: &str,
    line_comment: Option<String>,
) -> Result<AstEntry, String> {
    if !v_rest.is_empty() {
        let mut val_node = parse_inline_value(v_rest)?;
        val_node.comment_inline = line_comment;
        Ok(AstEntry {
            key,
            key_style,
            comment_before: Vec::new(),
            comment_inline: None,
            value: val_node,
        })
    } else {
        let child_comments = collect_comments(lines, pos, parent_indent);
        if *pos < lines.len() {
            let next_indent = lines[*pos].indent;
            if next_indent > parent_indent
                || (next_indent == parent_indent && is_seq_line(&lines[*pos].content))
            {
                let mut val_node = parse_block_node(lines, pos, next_indent)?;
                let mut combined = child_comments;
                combined.extend(val_node.comment_before);
                val_node.comment_before = combined;
                return Ok(AstEntry {
                    key,
                    key_style,
                    comment_before: Vec::new(),
                    comment_inline: line_comment,
                    value: val_node,
                });
            }
        }
        let mut val_node = AstNode::from_data(&Data::Null);
        val_node.comment_before = child_comments;
        val_node.comment_inline = line_comment;
        Ok(AstEntry {
            key,
            key_style,
            comment_before: Vec::new(),
            comment_inline: None,
            value: val_node,
        })
    }
}

fn parse_block_map(
    lines: &[LineInfo],
    pos: &mut usize,
    map_indent: usize,
    mut first_entry_comments: Vec<String>,
    initial_entry: Option<AstEntry>,
) -> Result<AstNode, String> {
    let mut entries: Vec<AstEntry> = Vec::new();
    let mut keys_seen = std::collections::HashSet::new();

    if let Some(mut first) = initial_entry {
        first.comment_before = std::mem::take(&mut first_entry_comments);
        keys_seen.insert(first.key.clone());
        entries.push(first);
    }

    while *pos < lines.len() {
        let save_pos = *pos;
        let mut entry_comments = std::mem::take(&mut first_entry_comments);
        entry_comments.extend(collect_comments(lines, pos, map_indent));
        if *pos >= lines.len() {
            *pos = save_pos;
            break;
        }
        let line = &lines[*pos];
        if line.indent < map_indent {
            *pos = save_pos;
            break;
        }
        if line.indent > map_indent {
            return Err(format!("マップのインデントが不正です: {}", line.content));
        }
        let Some((key, key_style, v_rest)) = split_key_value(&line.content)? else {
            return Err(format!("キーと値の形式が不正です: {}", line.content));
        };
        if !keys_seen.insert(key.clone()) {
            return Err(format!("キー「{key}」が重複しています。"));
        }
        let line_comment = line.comment.clone();
        *pos += 1;
        let mut entry =
            parse_map_entry_from_parts(lines, pos, map_indent, key, key_style, &v_rest, line_comment)?;
        entry.comment_before = entry_comments;
        entries.push(entry);
    }

    Ok(AstNode {
        comment_before: Vec::new(),
        comment_inline: None,
        kind: AstKind::Map(entries),
    })
}

fn parse_inline_value(text: &str) -> Result<AstNode, String> {
    let trimmed = text.trim_matches(separation);
    if trimmed.starts_with('*') || trimmed.starts_with('&') {
        return Err("YAMLのアンカー・エイリアスはサポートしていません。".to_string());
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') || trimmed.starts_with('"') || trimmed.starts_with('\'') {
        let mut cursor = FlowCursor::new(trimmed);
        let node = cursor.parse_flow_node()?;
        cursor.skip_spaces();
        if !cursor.is_eof() {
            return Err(format!("値の末尾に不正な文字があります: {trimmed}"));
        }
        return Ok(node);
    }
    if trimmed.contains('[') || trimmed.contains('{') || trimmed.contains(']') || trimmed.contains('}') {
        // Unquoted brackets inside plain scalar that look like broken flow syntax
        if trimmed.starts_with('[') || trimmed.starts_with('{') {
            return Err(format!("不正なコレクション構文です: {trimmed}"));
        }
    }
    Ok(parse_plain_scalar(trimmed))
}

fn parse_plain_scalar(trimmed: &str) -> AstNode {
    if trimmed.is_empty() || trimmed == "null" || trimmed == "~" {
        return AstNode {
            comment_before: Vec::new(),
            comment_inline: None,
            kind: AstKind::Scalar {
                value: Data::Null,
                style: QuoteStyle::Plain,
                raw: None,
            },
        };
    }
    if trimmed == "true" {
        return AstNode {
            comment_before: Vec::new(),
            comment_inline: None,
            kind: AstKind::Scalar {
                value: Data::Bool(true),
                style: QuoteStyle::Plain,
                raw: None,
            },
        };
    }
    if trimmed == "false" {
        return AstNode {
            comment_before: Vec::new(),
            comment_inline: None,
            kind: AstKind::Scalar {
                value: Data::Bool(false),
                style: QuoteStyle::Plain,
                raw: None,
            },
        };
    }
    // from_str_radix also accepts a sign, which would read "0x-1F" as -31.
    // 経緯: align-yaml-reading / テスト: yaml_reading_matches_the_shared_examples
    let hex = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .filter(|digits| digits.chars().all(|c| c.is_ascii_hexdigit()));
    if let Some(hex) = hex {
        if let Ok(n) = i128::from_str_radix(hex, 16) {
            return AstNode {
                comment_before: Vec::new(),
                comment_inline: None,
                kind: AstKind::Scalar {
                    value: Data::Int(n),
                    style: QuoteStyle::Plain,
                    raw: None,
                },
            };
        }
    }
    // Plain integer: optional '-', followed by digits (no leading zero unless "0")
    let is_int = {
        let digits = trimmed.strip_prefix('-').unwrap_or(trimmed);
        !digits.is_empty()
            && digits.chars().all(|c| c.is_ascii_digit())
            && (digits == "0" || !digits.starts_with('0'))
    };
    if is_int {
        if let Ok(n) = trimmed.parse::<i128>() {
            return AstNode {
                comment_before: Vec::new(),
                comment_inline: None,
                kind: AstKind::Scalar {
                    value: Data::Int(n),
                    style: QuoteStyle::Plain,
                    raw: None,
                },
            };
        }
    }
    // Plain float
    let is_float_candidate = {
        let s = trimmed.strip_prefix('-').or_else(|| trimmed.strip_prefix('+')).unwrap_or(trimmed);
        !s.is_empty()
            && (s.contains('.') || s.contains('e') || s.contains('E'))
            && s.chars()
                .all(|c| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-'))
    };
    if is_float_candidate {
        if let Ok(f) = trimmed.parse::<f64>() {
            if f.is_finite() {
                return AstNode {
                    comment_before: Vec::new(),
                    comment_inline: None,
                    kind: AstKind::Scalar {
                        value: Data::Float(f),
                        style: QuoteStyle::Plain,
                        raw: None,
                    },
                };
            }
        }
    }

    AstNode {
        comment_before: Vec::new(),
        comment_inline: None,
        kind: AstKind::Scalar {
            value: Data::Str(trimmed.to_string()),
            style: QuoteStyle::Plain,
            raw: None,
        },
    }
}

struct FlowCursor<'a> {
    input: &'a str,
    pos: usize,
}

impl<'a> FlowCursor<'a> {
    fn new(input: &'a str) -> Self {
        Self { input, pos: 0 }
    }

    fn is_eof(&self) -> bool {
        self.pos >= self.input.len()
    }

    fn remaining(&self) -> &'a str {
        &self.input[self.pos..]
    }

    fn peek(&self) -> Option<char> {
        self.remaining().chars().next()
    }

    fn advance(&mut self) -> Option<char> {
        let c = self.peek()?;
        self.pos += c.len_utf8();
        Some(c)
    }

    fn skip_spaces(&mut self) {
        while let Some(c) = self.peek() {
            if c == ' ' || c == '\t' {
                self.advance();
            } else {
                break;
            }
        }
    }

    fn skip_ws_and_comments(&mut self) {
        loop {
            while let Some(c) = self.peek() {
                if separation(c) {
                    self.advance();
                } else {
                    break;
                }
            }
            if self.peek() == Some('#') {
                while let Some(c) = self.advance() {
                    if c == '\n' {
                        break;
                    }
                }
            } else {
                break;
            }
        }
    }

    fn parse_flow_node(&mut self) -> Result<AstNode, String> {
        self.skip_ws_and_comments();
        match self.peek() {
            None => Err("予期しない終端です。".to_string()),
            Some('{') => self.parse_flow_map(),
            Some('[') => self.parse_flow_seq(),
            Some('"') => {
                let s = self.parse_double_quoted()?;
                Ok(AstNode {
                    comment_before: Vec::new(),
                    comment_inline: None,
                    kind: AstKind::Scalar {
                        value: Data::Str(s),
                        style: QuoteStyle::Double,
                        raw: None,
                    },
                })
            }
            Some('\'') => {
                let s = self.parse_single_quoted()?;
                Ok(AstNode {
                    comment_before: Vec::new(),
                    comment_inline: None,
                    kind: AstKind::Scalar {
                        value: Data::Str(s),
                        style: QuoteStyle::Single,
                        raw: None,
                    },
                })
            }
            Some('*') | Some('&') => {
                Err("YAMLのアンカー・エイリアスはサポートしていません。".to_string())
            }
            Some(_) => {
                let start = self.pos;
                while let Some(c) = self.peek() {
                    if matches!(c, ',' | ']' | '}' | ':' | '\n' | '\r') {
                        if c == ':' {
                            let after = &self.input[self.pos + 1..];
                            if after.is_empty()
                                || after.starts_with(separation)
                                || after.starts_with([',', ']', '}'])
                            {
                                break;
                            }
                        } else {
                            break;
                        }
                    }
                    if c == '#' && self.pos > start {
                        let prev = self.input[..self.pos].chars().last().unwrap_or(' ');
                        if separation(prev) {
                            break;
                        }
                    }
                    self.advance();
                }
                let token = self.input[start..self.pos].trim_matches(separation);
                if token.is_empty() {
                    return Err(format!("不正なトークンです: {}", self.remaining()));
                }
                Ok(parse_plain_scalar(token))
            }
        }
    }

    fn parse_flow_seq(&mut self) -> Result<AstNode, String> {
        self.advance(); // '['
        let mut items = Vec::new();
        loop {
            self.skip_ws_and_comments();
            match self.peek() {
                None => return Err("配列の ']' が閉じられていません。".to_string()),
                Some(']') => {
                    self.advance();
                    break;
                }
                _ => {
                    let item = self.parse_flow_node()?;
                    items.push(item);
                    self.skip_ws_and_comments();
                    match self.peek() {
                        Some(',') => {
                            self.advance();
                        }
                        Some(']') => {}
                        _ => return Err("配列の要素間に ',' または ']' が必要です。".to_string()),
                    }
                }
            }
        }
        Ok(AstNode {
            comment_before: Vec::new(),
            comment_inline: None,
            kind: AstKind::Seq(items),
        })
    }

    fn parse_flow_map(&mut self) -> Result<AstNode, String> {
        self.advance(); // '{'
        let mut entries = Vec::new();
        let mut seen = std::collections::HashSet::new();
        loop {
            self.skip_ws_and_comments();
            match self.peek() {
                None => return Err("マップの '}' が閉じられていません。".to_string()),
                Some('}') => {
                    self.advance();
                    break;
                }
                _ => {
                    let (key, key_style) = self.parse_key_string()?;
                    if !seen.insert(key.clone()) {
                        return Err(format!("キー「{key}」が重複しています。"));
                    }
                    self.skip_ws_and_comments();
                    if self.peek() != Some(':') {
                        return Err(format!("キー「{key}」の後に ':' が必要です。"));
                    }
                    self.advance();
                    self.skip_ws_and_comments();
                    let value = if matches!(self.peek(), Some(',' | '}')) {
                        AstNode::from_data(&Data::Null)
                    } else {
                        self.parse_flow_node()?
                    };
                    entries.push(AstEntry {
                        key,
                        key_style,
                        comment_before: Vec::new(),
                        comment_inline: None,
                        value,
                    });
                    self.skip_ws_and_comments();
                    match self.peek() {
                        Some(',') => {
                            self.advance();
                        }
                        Some('}') => {}
                        _ => return Err("マップの要素間に ',' または '}' が必要です。".to_string()),
                    }
                }
            }
        }
        Ok(AstNode {
            comment_before: Vec::new(),
            comment_inline: None,
            kind: AstKind::Map(entries),
        })
    }

    fn parse_key_string(&mut self) -> Result<(String, QuoteStyle), String> {
        self.skip_ws_and_comments();
        match self.peek() {
            Some('"') => Ok((self.parse_double_quoted()?, QuoteStyle::Double)),
            Some('\'') => Ok((self.parse_single_quoted()?, QuoteStyle::Single)),
            Some(_) => {
                let start = self.pos;
                while let Some(c) = self.peek() {
                    if matches!(c, ':' | ',' | '}' | ']' | '\n' | '\r') {
                        break;
                    }
                    self.advance();
                }
                let k = self.input[start..self.pos]
                    .trim_matches(separation)
                    .to_string();
                if k.is_empty() {
                    return Err("キー名が空です。".to_string());
                }
                Ok((k, QuoteStyle::Plain))
            }
            None => Err("キー名がありません。".to_string()),
        }
    }

    fn unicode_hex(&mut self, digits: usize) -> Result<u32, String> {
        let mut code = 0;
        for _ in 0..digits {
            let digit = self
                .advance()
                .and_then(|c| c.to_digit(16))
                .ok_or("Unicodeエスケープが不正です。")?;
            code = code * 16 + digit;
        }
        Ok(code)
    }

    fn fold_break(&mut self, out: &mut String, escaped: bool) {
        self.skip_spaces();
        if !escaped && self.peek() != Some('\n') {
            out.push(' ');
        }
        while self.peek() == Some('\n') {
            self.advance();
            self.skip_spaces();
            out.push('\n');
        }
    }

    fn parse_double_quoted(&mut self) -> Result<String, String> {
        self.advance(); // '"'
        let mut out = String::new();
        while let Some(c) = self.advance() {
            if c == '"' {
                return Ok(out);
            }
            if c == '\\' {
                let esc = self
                    .advance()
                    .ok_or_else(|| "エスケープシーケンスが不正です。".to_string())?;
                match esc {
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    '/' => out.push('/'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    'b' => out.push('\u{0008}'),
                    'f' => out.push('\u{000c}'),
                    '0' => out.push('\0'),
                    '\n' => self.fold_break(&mut out, true),
                    'a' => out.push('\x07'),
                    'v' => out.push('\x0b'),
                    'e' => out.push('\x1b'),
                    'N' => out.push('\u{85}'),
                    '_' => out.push('\u{a0}'),
                    'L' => out.push('\u{2028}'),
                    'P' => out.push('\u{2029}'),
                    'u' | 'x' | 'U' => {
                        let mut code = self.unicode_hex(match esc {
                            'x' => 2,
                            'u' => 4,
                            _ => 8,
                        })?;
                        if esc == 'u'
                            && (0xd800..=0xdbff).contains(&code)
                            && self.remaining().starts_with("\\u")
                        {
                            self.pos += 2;
                            let low = self.unicode_hex(4)?;
                            if !(0xdc00..=0xdfff).contains(&low) {
                                return Err("サロゲートペアが不正です。".into());
                            }
                            code = 0x10000 + (code - 0xd800) * 1024 + (low - 0xdc00);
                        }
                        let ch = char::from_u32(code)
                            .ok_or_else(|| "Unicodeスカラ値が不正です。".to_string())?;
                        out.push(ch);
                    }
                    other => out.push(other),
                }
            } else if c == '\n' {
                self.fold_break(&mut out, false);
            } else {
                out.push(c);
            }
        }
        Err("二重引用符が閉じられていません。".to_string())
    }

    fn parse_single_quoted(&mut self) -> Result<String, String> {
        self.advance(); // '\''
        let mut out = String::new();
        while let Some(c) = self.advance() {
            if c == '\'' {
                if self.peek() == Some('\'') {
                    self.advance();
                    out.push('\'');
                } else {
                    return Ok(out);
                }
            } else if c == '\n' {
                self.fold_break(&mut out, false);
            } else {
                out.push(c);
            }
        }
        Err("単一引用符が閉じられていません。".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_quotes_unicode_and_implicit_scalars_round_trip() {
        let source = parse_source(
            "q.yaml",
            "v: Hero's Sword # tag\nflow: [Don't, x\"y, 全角　#タグ, 　先頭空白, 末尾　]\n",
            None,
        );
        assert_eq!(source.syntax_error, None);
        assert_eq!(source.data.get("v").unwrap().text(), "Hero's Sword");
        let flow = source.data.get("flow").unwrap().as_array().unwrap();
        assert_eq!(
            flow.iter().map(Data::text).collect::<Vec<_>>(),
            ["Don't", "x\"y", "全角　#タグ", "　先頭空白", "末尾　"]
        );
        for value in [
            "Hero's Sword",
            "Don't panic",
            "a\"b",
            "全角　#タグ",
            "　先頭空白",
            "a\u{a0}#b",
            "0x10",
            "0Xff",
            "0o10",
            "0b10",
            "null",
            "True",
            "12e8",
            ".inf",
            "077",
            "18446744073709551615",
        ] {
            assert!(needs_quoting(value), "{value}");
            let text = format_scalar(&Data::Str(value.into()), QuoteStyle::Plain, None);
            assert_eq!(parse_structured_data(&text).unwrap().as_str(), Some(value));
        }
    }

    #[test]
    fn byte_order_mark_is_not_part_of_the_first_key() {
        for text in [
            "\u{feff}# note\nkind: schema\ntable: item\n",
            "\u{feff}kind: schema\r\ntable: item\r\n",
            "\u{feff}{\"kind\": \"schema\", \"table\": \"item\"}",
        ] {
            let mut source = parse_source("bom.yaml", text, None);
            assert_eq!(source.syntax_error, None, "{text:?}");
            assert_eq!(source.data.get("kind").and_then(Data::as_str), Some("schema"));
            // The original bytes stay the save baseline; an edited file is
            // written without the mark, as the editor's YAML library does.
            assert_eq!(source.format_text.as_deref(), Some(text));
            source
                .data
                .as_map_mut()
                .unwrap()
                .insert("table".into(), Data::Str("renamed".into()));
            let written = serialize(&source, None);
            assert!(!written.starts_with('\u{feff}'), "{written:?}");
            assert_eq!(written.contains("\r\n"), text.contains("\r\n"));
            assert_eq!(parse_structured_data(&written).unwrap(), source.data);
        }
        let broken = parse_source("bom.yaml", "\u{feff}a: [", None);
        assert_eq!(broken.raw.as_deref(), Some("\u{feff}a: ["));
    }

    #[test]
    fn block_styles_chomping_and_indentation() {
        for (style, expected) in [
            ("|", "one\ntwo\n\nthree\n"),
            ("|-", "one\ntwo\n\nthree"),
            ("|+", "one\ntwo\n\nthree\n\n"),
            (">", "one two\nthree\n"),
            (">-", "one two\nthree"),
            (">+", "one two\nthree\n\n"),
        ] {
            let text = format!("rows:\n  - text: {style} # note\n      one\n      two\n\n      three\n\n    end: 2\n");
            let source = parse_source("b.yaml", &text, None);
            assert_eq!(source.syntax_error, None, "{style}");
            let row = source.data.get("rows").unwrap().get_index(0).unwrap();
            assert_eq!(row.get("text").unwrap().text(), expected);
            let written = serialize(&source, None);
            assert!(written.contains("# note"));
            assert_eq!(parse_structured_data(&written).unwrap(), source.data);
        }
        assert_eq!(
            parse_structured_data("x: |\n  last")
                .unwrap()
                .get("x")
                .unwrap()
                .text(),
            "last\n"
        );
        let values = parse_structured_data(
            "- |2-\n   indent\n  # [unclosed \"\n- >-\n  one\n    code\n  end\n",
        )
        .unwrap();
        assert_eq!(
            values.get_index(0).unwrap().text(),
            " indent\n# [unclosed \""
        );
        assert_eq!(values.get_index(1).unwrap().text(), "one\n  code\nend");
    }

    #[test]
    fn plain_multiline_folds_only_indented_continuations() {
        let source = parse_source(
            "x",
            "rows:\n  - t: first\n      folded\n\n      'second # note\n    id: 1\n",
            None,
        );
        let row = source.data.get("rows").unwrap().get_index(0).unwrap();
        assert_eq!(row.get("t").unwrap().text(), "first folded\n'second");
        assert_eq!(row.get("id").unwrap().text(), "1");
        assert!(serialize(&source, None).contains("# note"));
        assert!(parse_structured_data("a: value\n  bad: indent\n").is_err());
    }

    #[test]
    fn quoted_line_folding_and_utf16_pairs() {
        let mut source = parse_source(
            "q.yaml",
            "a: 'line\n  folded\n\n  next'\nb: \"ab\\\n  cd\\uD83D\\uDE00\"\n",
            None,
        );
        assert_eq!(source.data.get("a").unwrap().text(), "line folded\nnext");
        assert_eq!(source.data.get("b").unwrap().text(), "abcd😀");
        for bad in [r#""\uD800""#, r#""\uDC00""#, r#""\uD800\u0041""#] {
            assert!(parse_structured_data(bad).is_err());
        }
        source
            .data
            .as_map_mut()
            .unwrap()
            .insert("a".into(), Data::Str("x\n'y\r\nz".into()));
        let output = serialize(&source, None);
        assert!(output.contains(r#""x\n'y\r\nz""#));
        assert_eq!(parse_structured_data(&output).unwrap(), source.data);
    }

    #[test]
    fn comments_follow_rows_through_reorder_edit_and_removal() {
        let mut source = parse_source(
            "rows.yaml",
            "- id: 1 # 初級\n  title: 'One'\n- id: 2 # 上級\n  title: \"Two\"\n",
            None,
        );
        let Data::Array(mut rows) = source.data.clone() else {
            panic!()
        };
        rows.reverse();
        rows[0]
            .as_map_mut()
            .unwrap()
            .insert("title".into(), Data::Str("Changed".into()));
        source.data = Data::Array(rows.clone());
        assert_eq!(
            serialize(&source, None),
            "- id: 2 # 上級\n  title: \"Changed\"\n- id: 1 # 初級\n  title: 'One'\n"
        );
        rows.pop();
        source.data = Data::Array(rows);
        assert_eq!(
            serialize(&source, None),
            "- id: 2 # 上級\n  title: \"Changed\"\n"
        );
    }
}
