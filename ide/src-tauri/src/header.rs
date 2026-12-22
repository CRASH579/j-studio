//! The `// @tag value` song header. This module is the only parser and writer of it.
//! The header is the leading run of `//` comment lines (blank lines allowed) before the first code line.

use serde::Serialize;

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct Header {
    pub title: Option<String>,
    pub by: Option<String>,
    pub genre: Option<String>,
    pub bars: Option<u32>,
    pub key: Option<String>,
}

/// Parses the header. Unknown tags are ignored; a known tag that is empty, repeated,
/// or (for `@bars`) not a whole number above 0 is an error naming the line.
pub fn parse(code: &str) -> Result<Header, String> {
    let mut header = Header::default();
    for (index, line) in code.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Some(comment) = line.strip_prefix("//") else { break };
        let Some(tagged) = comment.trim().strip_prefix('@') else { continue };
        let (tag, value) = tagged.split_once(char::is_whitespace).unwrap_or((tagged, ""));
        let value = value.trim();
        let n = index + 1;
        let slot = match tag {
            "title" => &mut header.title,
            "by" => &mut header.by,
            "genre" => &mut header.genre,
            "key" => &mut header.key,
            "bars" => {
                if header.bars.is_some() {
                    return Err(format!("line {n}: @bars is set twice"));
                }
                match value.parse::<u32>() {
                    Ok(bars) if bars > 0 => header.bars = Some(bars),
                    _ => return Err(format!("line {n}: @bars must be a whole number above 0, got \"{value}\"")),
                }
                continue;
            }
            _ => continue,
        };
        if value.is_empty() {
            return Err(format!("line {n}: @{tag} has no value"));
        }
        if slot.is_some() {
            return Err(format!("line {n}: @{tag} is set twice"));
        }
        *slot = Some(value.to_string());
    }
    Ok(header)
}

/// Writes the set tags as `// @tag value` lines, in the order title, by, genre, bars, key.
pub fn render(header: &Header) -> String {
    let bars = header.bars.map(|b| b.to_string());
    [
        ("title", header.title.as_deref()),
        ("by", header.by.as_deref()),
        ("genre", header.genre.as_deref()),
        ("bars", bars.as_deref()),
        ("key", header.key.as_deref()),
    ]
    .iter()
    .filter_map(|(tag, value)| value.map(|v| format!("// @{tag} {v}\n")))
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC_EXAMPLE: &str = "// @title Night Bus\n// @by Utkarsh\n// @genre house\n// @bars 64\n// @key C minor\nsetcpm(124/4)\n\nkick: s(\"bd*4\").bank(\"RolandTR909\")\n";

    #[test]
    fn parses_all_five_tags() {
        assert_eq!(
            parse(SPEC_EXAMPLE).unwrap(),
            Header {
                title: Some("Night Bus".into()),
                by: Some("Utkarsh".into()),
                genre: Some("house".into()),
                bars: Some(64),
                key: Some("C minor".into()),
            }
        );
    }

    #[test]
    fn missing_tags_are_none() {
        assert_eq!(parse("setcpm(120/4)\n").unwrap(), Header::default());
    }

    #[test]
    fn stops_at_the_first_code_line() {
        let h = parse("// @title A\ns(\"bd\")\n// @genre house\n").unwrap();
        assert_eq!(h.title.as_deref(), Some("A"));
        assert_eq!(h.genre, None);
    }

    #[test]
    fn allows_blank_lines_plain_comments_and_unknown_tags() {
        let h = parse("\n// my sketch\n//@title A\n// @license CC0\n\n// @bars 8\ns(\"bd\")").unwrap();
        assert_eq!(h.title.as_deref(), Some("A"));
        assert_eq!(h.bars, Some(8));
    }

    #[test]
    fn rejects_bad_bars_with_the_line_number() {
        assert_eq!(parse("// @title A\n// @bars many\n").unwrap_err(), "line 2: @bars must be a whole number above 0, got \"many\"");
        assert!(parse("// @bars 0\n").is_err());
    }

    #[test]
    fn rejects_empty_and_repeated_tags() {
        assert_eq!(parse("// @key\n").unwrap_err(), "line 1: @key has no value");
        assert_eq!(parse("// @genre house\n// @genre dnb\n").unwrap_err(), "line 2: @genre is set twice");
    }

    #[test]
    fn render_round_trips() {
        let h = parse(SPEC_EXAMPLE).unwrap();
        assert_eq!(render(&h), "// @title Night Bus\n// @by Utkarsh\n// @genre house\n// @bars 64\n// @key C minor\n");
        assert_eq!(parse(&render(&h)).unwrap(), h);
    }

    #[test]
    fn render_skips_unset_tags() {
        let h = Header { title: Some("A".into()), bars: Some(32), ..Default::default() };
        assert_eq!(render(&h), "// @title A\n// @bars 32\n");
    }
}
