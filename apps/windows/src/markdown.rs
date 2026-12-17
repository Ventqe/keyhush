//! A small, dependency-free Markdown parser for streamed assistant replies.
//!
//! It is intentionally modest: headings, paragraphs, fenced code blocks, lists,
//! blockquotes, rules, inline code, bold, italic and http(s) links. It never
//! panics on partial input, so it can be re-run while a reply is still streaming.

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Inline {
    Text(String),
    Code(String),
    Bold(String),
    Italic(String),
    Link { label: String, url: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Block {
    Paragraph(Vec<Inline>),
    Heading { level: u8, inlines: Vec<Inline> },
    CodeBlock { lang: Option<String>, code: String },
    List { ordered: bool, items: Vec<Vec<Inline>> },
    Quote(Vec<Inline>),
    Rule,
}

/// Parse a Markdown document into display blocks.
pub fn parse_markdown(input: &str) -> Vec<Block> {
    let lines: Vec<&str> = input.lines().collect();
    let mut blocks = Vec::new();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];

        if line.trim().is_empty() {
            i += 1;
            continue;
        }

        if let Some((fence_char, fence_len, info)) = fence_info(line) {
            let lang = info
                .split_whitespace()
                .next()
                .filter(|word| !word.is_empty())
                .map(|word| word.to_string());
            i += 1;

            let mut code_lines: Vec<&str> = Vec::new();
            while i < lines.len() {
                if is_closing_fence(lines[i], fence_char, fence_len) {
                    i += 1;
                    break;
                }
                code_lines.push(lines[i]);
                i += 1;
            }

            let mut code = code_lines.join("\n");
            // Preserve code verbatim, trimming only one final newline.
            if code.ends_with('\n') {
                code.pop();
            }
            blocks.push(Block::CodeBlock { lang, code });
            continue;
        }

        if is_rule(line) {
            blocks.push(Block::Rule);
            i += 1;
            continue;
        }

        if let Some((level, content)) = heading_info(line) {
            blocks.push(Block::Heading {
                level,
                inlines: parse_inline(content),
            });
            i += 1;
            continue;
        }

        if quote_info(line).is_some() {
            let mut parts = Vec::new();
            while i < lines.len() {
                if let Some(rest) = quote_info(lines[i]) {
                    parts.push(rest.trim_end());
                    i += 1;
                } else {
                    break;
                }
            }
            blocks.push(Block::Quote(parse_inline(&parts.join("\n"))));
            continue;
        }

        if bullet_info(line).is_some() {
            let mut items = Vec::new();
            while i < lines.len() {
                if let Some(rest) = bullet_info(lines[i]) {
                    items.push(parse_inline(rest.trim_end()));
                    i += 1;
                } else {
                    break;
                }
            }
            blocks.push(Block::List {
                ordered: false,
                items,
            });
            continue;
        }

        if ordered_info(line).is_some() {
            let mut items = Vec::new();
            while i < lines.len() {
                if let Some(rest) = ordered_info(lines[i]) {
                    items.push(parse_inline(rest.trim_end()));
                    i += 1;
                } else {
                    break;
                }
            }
            blocks.push(Block::List {
                ordered: true,
                items,
            });
            continue;
        }

        // Paragraph: gather until a blank line or the start of another block.
        let mut paragraph_lines = Vec::new();
        while i < lines.len()
            && !lines[i].trim().is_empty()
            && (paragraph_lines.is_empty() || !is_block_start(lines[i]))
        {
            paragraph_lines.push(lines[i].trim_end());
            i += 1;
        }

        if paragraph_lines.is_empty() {
            // Defensive fallback: always make progress.
            paragraph_lines.push(line.trim_end());
            i += 1;
        }

        let text = paragraph_lines.join("\n");
        blocks.push(Block::Paragraph(parse_inline(text.trim())));
    }

    blocks
}

/// Parse inline Markdown into styled spans.
pub fn parse_inline(input: &str) -> Vec<Inline> {
    let mut out = Vec::new();
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        let c = bytes[i];

        // Backslash escapes for ASCII punctuation.
        if c == b'\\' && i + 1 < len {
            if let Some(next) = input[i + 1..].chars().next() {
                if is_escapable(next) {
                    let end = i + 1 + next.len_utf8();
                    push_text(&mut out, &input[i + 1..end]);
                    i = end;
                    continue;
                }
            }
        }

        // Inline code spans, single or multiple backticks.
        if c == b'`' {
            let run = count_run(bytes, i, b'`');
            if let Some((content, end)) = parse_code_span(input, i, run) {
                out.push(Inline::Code(content));
                i = end;
                continue;
            }
            push_text(&mut out, &input[i..i + run]);
            i += run;
            continue;
        }

        // Bold.
        if c == b'*' && bytes.get(i + 1) == Some(&b'*') {
            if let Some((content, end)) = parse_delimited(input, i, "**", false) {
                out.push(Inline::Bold(content));
                i = end;
                continue;
            }
            push_text(&mut out, "**");
            i += 2;
            continue;
        }
        if c == b'_' && bytes.get(i + 1) == Some(&b'_') {
            if let Some((content, end)) = parse_delimited(input, i, "__", true) {
                out.push(Inline::Bold(content));
                i = end;
                continue;
            }
            push_text(&mut out, "__");
            i += 2;
            continue;
        }

        // Italic. Underscores do not open inside a word, so snake_case stays intact.
        if c == b'*' {
            if let Some((content, end)) = parse_delimited(input, i, "*", false) {
                out.push(Inline::Italic(content));
                i = end;
                continue;
            }
            push_text(&mut out, "*");
            i += 1;
            continue;
        }
        if c == b'_' {
            if let Some((content, end)) = parse_delimited(input, i, "_", true) {
                out.push(Inline::Italic(content));
                i = end;
                continue;
            }
            push_text(&mut out, "_");
            i += 1;
            continue;
        }

        // Links: [label](https://...)
        if c == b'[' {
            if let Some((label, url, end)) = parse_link(input, i) {
                out.push(Inline::Link { label, url });
                i = end;
                continue;
            }
            push_text(&mut out, "[");
            i += 1;
            continue;
        }

        // Ordinary character (Unicode safe).
        let next = input[i..].chars().next().unwrap_or('\u{fffd}');
        let end = i + next.len_utf8();
        push_text(&mut out, &input[i..end]);
        i = end;
    }

    out
}

fn push_text(out: &mut Vec<Inline>, text: &str) {
    if text.is_empty() {
        return;
    }
    if let Some(Inline::Text(existing)) = out.last_mut() {
        existing.push_str(text);
    } else {
        out.push(Inline::Text(text.to_string()));
    }
}

fn is_escapable(c: char) -> bool {
    matches!(
        c,
        '\\' | '`'
            | '*'
            | '_'
            | '{'
            | '}'
            | '['
            | ']'
            | '('
            | ')'
            | '#'
            | '+'
            | '-'
            | '.'
            | '!'
            | '>'
            | '~'
            | '|'
    )
}

fn count_run(bytes: &[u8], start: usize, byte: u8) -> usize {
    let mut n = 0;
    while start + n < bytes.len() && bytes[start + n] == byte {
        n += 1;
    }
    n
}

fn prev_char(input: &str, index: usize) -> Option<char> {
    input[..index].chars().next_back()
}

fn next_char(input: &str, index: usize) -> Option<char> {
    input[index..].chars().next()
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Parse a code span starting at a run of `run` backticks.
fn parse_code_span(input: &str, start: usize, run: usize) -> Option<(String, usize)> {
    let bytes = input.as_bytes();
    let content_start = start + run;
    let mut j = content_start;

    while j < bytes.len() {
        if bytes[j] == b'`' {
            let close_run = count_run(bytes, j, b'`');
            if close_run == run {
                let raw = &input[content_start..j];
                let mut content = raw.replace('\n', " ");
                // CommonMark: strip one leading and trailing space when both exist
                // and the content is not all spaces.
                if content.len() >= 2
                    && content.starts_with(' ')
                    && content.ends_with(' ')
                    && content.chars().any(|c| c != ' ')
                {
                    content = content[1..content.len() - 1].to_string();
                }
                return Some((content, j + close_run));
            }
            j += close_run;
        } else {
            j += 1;
        }
    }

    None
}

/// Find a closing marker and return the raw content and the index after it.
fn parse_delimited(
    input: &str,
    start_at: usize,
    marker: &str,
    underscore: bool,
) -> Option<(String, usize)> {
    let marker_len = marker.len();
    let content_start = start_at + marker_len;
    if content_start > input.len() {
        return None;
    }

    // Underscore emphasis cannot open in the middle of a word.
    if underscore && prev_char(input, start_at).is_some_and(is_word_char) {
        return None;
    }

    let bytes = input.as_bytes();
    let marker_byte = bytes[start_at];
    let mut search_from = content_start;

    while search_from <= input.len() {
        let rel = input[search_from..].find(marker)?;
        let close = search_from + rel;
        let content = &input[content_start..close];
        let after = close + marker_len;

        let boundary_ok = if underscore {
            // Closing underscore emphasis cannot be followed by a word character.
            !next_char(input, after).is_some_and(is_word_char)
        } else if marker_len == 1 {
            // A single marker must not be part of a double marker.
            let prev_is_marker = close > content_start && bytes[close - 1] == marker_byte;
            let next_is_marker = bytes.get(after) == Some(&marker_byte);
            !prev_is_marker && !next_is_marker
        } else {
            true
        };

        let content_ok = !content.is_empty()
            && !content.chars().next().is_some_and(char::is_whitespace)
            && !content
                .chars()
                .next_back()
                .is_some_and(char::is_whitespace);

        if boundary_ok && content_ok {
            return Some((content.to_string(), after));
        }

        search_from = after;
    }

    None
}

fn parse_link(input: &str, start: usize) -> Option<(String, String, usize)> {
    let label_rest = &input[start + 1..];
    let close_bracket_rel = label_rest.find(']')?;
    let close_bracket = start + 1 + close_bracket_rel;

    if input.as_bytes().get(close_bracket + 1) != Some(&b'(') {
        return None;
    }

    let url_start = close_bracket + 2;
    let url_end_rel = input[url_start..].find(')')?;
    let url_end = url_start + url_end_rel;

    let label = input[start + 1..close_bracket].trim();
    let url = input[url_start..url_end].trim();

    if label.is_empty() || url.is_empty() || url.len() > 2048 {
        return None;
    }

    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return None;
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }

    Some((
        label.replace('\n', " "),
        url.to_string(),
        url_end + 1,
    ))
}

fn fence_info(line: &str) -> Option<(char, usize, String)> {
    let trimmed = line.trim_start();
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let run = trimmed.chars().take_while(|&c| c == first).count();
    if run < 3 {
        return None;
    }
    let info = trimmed[run..].trim();
    // CommonMark: a backtick fence's info string cannot contain a backtick.
    if first == '`' && info.contains('`') {
        return None;
    }
    Some((first, run, info.to_string()))
}

fn is_closing_fence(line: &str, fence_char: char, min_run: usize) -> bool {
    let trimmed = line.trim();
    let run = trimmed.chars().take_while(|&c| c == fence_char).count();
    run >= min_run && trimmed[run..].trim().is_empty()
}

fn is_rule(line: &str) -> bool {
    let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.len() < 3 {
        return false;
    }
    let first = compact.chars().next().unwrap_or('\0');
    matches!(first, '-' | '*' | '_') && compact.chars().all(|c| c == first)
}

fn heading_info(line: &str) -> Option<(u8, &str)> {
    let trimmed = line.trim_start();
    let hashes = trimmed.chars().take_while(|&c| c == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    let rest = &trimmed[hashes..];
    if !rest.chars().next().is_some_and(char::is_whitespace) {
        return None;
    }
    Some((hashes as u8, rest.trim()))
}

fn quote_info(line: &str) -> Option<&str> {
    let trimmed = line.trim_start();
    let rest = trimmed.strip_prefix('>')?;
    Some(rest.strip_prefix(' ').unwrap_or(rest))
}

fn bullet_info(line: &str) -> Option<&str> {
    let trimmed = line.trim_start();
    let mut chars = trimmed.chars();
    let marker = chars.next()?;
    if !matches!(marker, '-' | '*' | '+') {
        return None;
    }
    let rest = chars.as_str();
    if !rest.chars().next().is_some_and(char::is_whitespace) {
        return None;
    }
    Some(rest.trim_start())
}

fn ordered_info(line: &str) -> Option<&str> {
    let trimmed = line.trim_start();
    let digits = trimmed.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 {
        return None;
    }
    let rest = &trimmed[digits..];
    let mut chars = rest.chars();
    let delimiter = chars.next()?;
    if delimiter != '.' && delimiter != ')' {
        return None;
    }
    let after = chars.as_str();
    if !after.chars().next().is_some_and(char::is_whitespace) {
        return None;
    }
    Some(after.trim_start())
}

fn is_block_start(line: &str) -> bool {
    fence_info(line).is_some()
        || is_rule(line)
        || heading_info(line).is_some()
        || quote_info(line).is_some()
        || bullet_info(line).is_some()
        || ordered_info(line).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &str) -> Inline {
        Inline::Text(value.to_string())
    }

    fn para(value: &str) -> Block {
        Block::Paragraph(vec![text(value)])
    }

    #[test]
    fn empty_input_has_no_blocks() {
        assert!(parse_markdown("").is_empty());
        assert!(parse_markdown("  \n\n\t\n").is_empty());
        assert!(parse_inline("").is_empty());
    }

    #[test]
    fn plain_paragraphs_keep_single_newlines() {
        let blocks = parse_markdown("Hello there.\nSecond line.\n\nNext paragraph.");
        assert_eq!(
            blocks,
            vec![
                para("Hello there.\nSecond line."),
                para("Next paragraph.")
            ]
        );
    }

    #[test]
    fn parses_headings() {
        let blocks = parse_markdown("# Title\n###### Small\n\n#NotHeading\n\n####### TooDeep");
        assert_eq!(
            blocks,
            vec![
                Block::Heading {
                    level: 1,
                    inlines: vec![text("Title")]
                },
                Block::Heading {
                    level: 6,
                    inlines: vec![text("Small")]
                },
                para("#NotHeading"),
                para("####### TooDeep"),
            ]
        );
    }

    #[test]
    fn parses_fenced_code_block_with_language() {
        let blocks = parse_markdown("Before.\n```rust\nfn main() {\n    println!(\"hi\");\n}\n```\nAfter.");
        assert_eq!(
            blocks,
            vec![
                para("Before."),
                Block::CodeBlock {
                    lang: Some("rust".to_string()),
                    code: "fn main() {\n    println!(\"hi\");\n}".to_string(),
                },
                para("After."),
            ]
        );
    }

    #[test]
    fn parses_tilde_fence_and_preserves_blank_lines() {
        let blocks = parse_markdown("~~~ python title\na = 1\n\nb = 2\n~~~");
        assert_eq!(
            blocks,
            vec![Block::CodeBlock {
                lang: Some("python".to_string()),
                code: "a = 1\n\nb = 2".to_string(),
            }]
        );
    }

    #[test]
    fn unclosed_fence_goes_to_end() {
        let blocks = parse_markdown("Here:\n```js\nconst x = 1;\n\nconst y = 2;");
        assert_eq!(
            blocks,
            vec![
                para("Here:"),
                Block::CodeBlock {
                    lang: Some("js".to_string()),
                    code: "const x = 1;\n\nconst y = 2;".to_string(),
                },
            ]
        );
    }

    #[test]
    fn shorter_or_different_fence_does_not_close() {
        let blocks = parse_markdown("````\n```\nnot closed\n````");
        assert_eq!(
            blocks,
            vec![Block::CodeBlock {
                lang: None,
                code: "```\nnot closed".to_string(),
            }]
        );
    }

    #[test]
    fn code_block_content_is_not_parsed_as_markdown() {
        let blocks = parse_markdown("```\n# not a heading\n**not bold**\n- not a list\n```");
        assert_eq!(
            blocks,
            vec![Block::CodeBlock {
                lang: None,
                code: "# not a heading\n**not bold**\n- not a list".to_string(),
            }]
        );
    }

    #[test]
    fn parses_bullet_lists() {
        let blocks = parse_markdown("- one\n* two\n+ three\n\n- **four**");
        assert_eq!(
            blocks,
            vec![
                Block::List {
                    ordered: false,
                    items: vec![
                        vec![text("one")],
                        vec![text("two")],
                        vec![text("three")],
                    ],
                },
                Block::List {
                    ordered: false,
                    items: vec![vec![Inline::Bold("four".to_string())]],
                },
            ]
        );
    }

    #[test]
    fn parses_ordered_lists() {
        let blocks = parse_markdown("1. first\n2. second\n3) third");
        assert_eq!(
            blocks,
            vec![Block::List {
                ordered: true,
                items: vec![
                    vec![text("first")],
                    vec![text("second")],
                    vec![text("third")],
                ],
            }]
        );
    }

    #[test]
    fn parses_blockquote_and_rule() {
        let blocks = parse_markdown("> first\n> second\n\n---\n\n***\n\n_ _ _");
        assert_eq!(
            blocks,
            vec![
                Block::Quote(vec![text("first\nsecond")]),
                Block::Rule,
                Block::Rule,
                Block::Rule,
            ]
        );
    }

    #[test]
    fn dash_rule_is_not_a_list() {
        let blocks = parse_markdown("---\n- item");
        assert_eq!(
            blocks,
            vec![
                Block::Rule,
                Block::List {
                    ordered: false,
                    items: vec![vec![text("item")]],
                },
            ]
        );
    }

    #[test]
    fn inline_bold_and_italic() {
        assert_eq!(
            parse_inline("a **bold** and *italic* word"),
            vec![
                text("a "),
                Inline::Bold("bold".to_string()),
                text(" and "),
                Inline::Italic("italic".to_string()),
                text(" word"),
            ]
        );
        assert_eq!(
            parse_inline("__bold__ and _italic_"),
            vec![
                Inline::Bold("bold".to_string()),
                text(" and "),
                Inline::Italic("italic".to_string()),
            ]
        );
    }

    #[test]
    fn underscores_inside_snake_case_are_text() {
        assert_eq!(
            parse_inline("call my_long_function_name now"),
            vec![text("call my_long_function_name now")]
        );
        assert_eq!(
            parse_inline("foo__bar__baz"),
            vec![text("foo__bar__baz")]
        );
    }

    #[test]
    fn inline_code_single_and_double_backticks() {
        assert_eq!(
            parse_inline("use `let x = 1;` here"),
            vec![
                text("use "),
                Inline::Code("let x = 1;".to_string()),
                text(" here"),
            ]
        );
        assert_eq!(
            parse_inline("a ``code with ` tick`` b"),
            vec![
                text("a "),
                Inline::Code("code with ` tick".to_string()),
                text(" b"),
            ]
        );
        assert_eq!(
            parse_inline("` padded `"),
            vec![Inline::Code("padded".to_string())]
        );
        assert_eq!(parse_inline("`not closed"), vec![text("`not closed")]);
    }

    #[test]
    fn inline_links_only_for_http_and_https() {
        assert_eq!(
            parse_inline("see [keyhush](https://github.com/Ventqe/keyhush) now"),
            vec![
                text("see "),
                Inline::Link {
                    label: "keyhush".to_string(),
                    url: "https://github.com/Ventqe/keyhush".to_string(),
                },
                text(" now"),
            ]
        );
        assert_eq!(
            parse_inline("[bad](javascript:alert(1))"),
            vec![text("[bad](javascript:alert(1))")]
        );
        assert_eq!(parse_inline("[bad](ftp://example.com)"), vec![text("[bad](ftp://example.com)")]);
        assert_eq!(parse_inline("[no url]"), vec![text("[no url]")]);
    }

    #[test]
    fn unmatched_markers_stay_text() {
        assert_eq!(parse_inline("**open"), vec![text("**open")]);
        assert_eq!(parse_inline("a * b"), vec![text("a * b")]);
        assert_eq!(parse_inline("a _ b"), vec![text("a _ b")]);
        assert_eq!(parse_inline("``x`"), vec![text("``x`")]);
        assert_eq!(parse_inline("****"), vec![text("****")]);
    }

    #[test]
    fn escapes_keep_literal_punctuation() {
        assert_eq!(
            parse_inline(r"\*not italic\* and \`not code\`"),
            vec![text("*not italic* and `not code`")]
        );
    }

    #[test]
    fn unicode_text_is_safe() {
        let blocks = parse_markdown("# Héllo 🌍\n\n- café\n- 日本語\n\n> naïve **bold** ✓");
        assert_eq!(
            blocks,
            vec![
                Block::Heading {
                    level: 1,
                    inlines: vec![text("Héllo 🌍")],
                },
                Block::List {
                    ordered: false,
                    items: vec![vec![text("café")], vec![text("日本語")]],
                },
                Block::Quote(vec![
                    text("naïve "),
                    Inline::Bold("bold".to_string()),
                    text(" ✓"),
                ]),
            ]
        );
    }

    #[test]
    fn streaming_partial_input_never_panics() {
        let samples = [
            "Here is the code:\n```rust\nfn main() {",
            "**bold in progres",
            "`code",
            "[link](https://example.com",
            "> quote\n",
            "- item one\n- item tw",
            "1. one\n2. ",
            "~~~\ncode\nstill code",
            "\\",
            "🙂🙂🙂 **x** `y`",
        ];
        for sample in samples {
            let _ = parse_markdown(sample);
        }
        assert_eq!(
            parse_markdown("Here:\n```rust\nfn main() {"),
            vec![
                para("Here:"),
                Block::CodeBlock {
                    lang: Some("rust".to_string()),
                    code: "fn main() {".to_string(),
                },
            ]
        );
        assert_eq!(parse_inline("**bold in progress"), vec![text("**bold in progress")]);
    }

    #[test]
    fn paragraph_interrupted_by_block() {
        let blocks = parse_markdown("A paragraph\n- item\nAnother paragraph\n## Heading");
        assert_eq!(
            blocks,
            vec![
                para("A paragraph"),
                Block::List {
                    ordered: false,
                    items: vec![vec![text("item")]],
                },
                para("Another paragraph"),
                Block::Heading {
                    level: 2,
                    inlines: vec![text("Heading")],
                },
            ]
        );
    }
}
