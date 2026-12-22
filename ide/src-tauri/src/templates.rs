//! Loads the genre templates (`ide/templates/*.toml`) and the snippet data (`ide/snippets.toml`),
//! checks that they agree, and builds a new song's starter code (⌘N).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Template {
    pub name: String,
    pub bpm: [f64; 2],
    pub tracks: Vec<String>,
    pub key_min_share: f64,
    pub block_bars: u32,
    pub min_distinct: u32,
    pub lufs: [f64; 2],
    pub true_peak_max_db: f64,
    pub density: BTreeMap<String, [f64; 2]>,
    pub starter: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Song,
    Track,
    Method,
    Expr,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Snippet {
    pub id: String,
    pub group: String,
    pub label: String,
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track: Option<String>,
    #[serde(default)]
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Catalog {
    pub templates: Vec<Template>,
    pub snippets: Vec<Snippet>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SnippetFile {
    snippet: Vec<Snippet>,
}

/// Parses one template; `file_stem` must equal its `name`.
pub fn parse_template(file_stem: &str, text: &str) -> Result<Template, String> {
    let fail = |msg: String| format!("templates/{file_stem}.toml: {msg}");
    let t: Template = toml::from_str(text).map_err(|e| fail(e.to_string()))?;
    if t.name != file_stem {
        return Err(fail(format!("name \"{}\" must match the file name", t.name)));
    }
    if t.tracks.is_empty() {
        return Err(fail("tracks is empty".into()));
    }
    for (field, [lo, hi]) in [("bpm", t.bpm), ("lufs", t.lufs)] {
        if lo > hi {
            return Err(fail(format!("{field} range [{lo}, {hi}] is reversed")));
        }
    }
    if !(t.key_min_share > 0.0 && t.key_min_share <= 1.0) {
        return Err(fail(format!("key_min_share {} must be in (0, 1]", t.key_min_share)));
    }
    if t.block_bars == 0 || t.min_distinct == 0 {
        return Err(fail("block_bars and min_distinct must be above 0".into()));
    }
    let tracks: BTreeSet<&String> = t.tracks.iter().collect();
    if tracks.len() != t.tracks.len() {
        return Err(fail("tracks has a duplicate".into()));
    }
    for (table, keys) in [("density", t.density.keys().collect::<BTreeSet<_>>()), ("starter", t.starter.keys().collect())] {
        if keys != tracks {
            return Err(fail(format!("[{table}] must have exactly one entry per track in `tracks`")));
        }
    }
    for (track, [lo, hi]) in &t.density {
        if lo > hi || *lo < 0.0 {
            return Err(fail(format!("density.{track} range [{lo}, {hi}] is invalid")));
        }
    }
    Ok(t)
}

fn is_identifier(s: &str) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase()) && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// Every `${` must open a CodeMirror tab stop `${N}` or `${N:default}` whose default has no braces.
fn check_tab_stops(body: &str) -> Result<(), String> {
    if body.contains("#{") {
        return Err("`#{` is CodeMirror field syntax; write fields as ${N:default}".into());
    }
    let mut rest = body;
    while let Some(start) = rest.find("${") {
        let after = &rest[start + 2..];
        let end = after.find('}').ok_or("unclosed ${")?;
        let field = &after[..end];
        let (number, default) = field.split_once(':').unwrap_or((field, ""));
        if number.is_empty() || !number.chars().all(|c| c.is_ascii_digit()) || default.contains('{') {
            return Err(format!("bad tab stop ${{{field}}}; use ${{N}} or ${{N:default}}"));
        }
        rest = &after[end + 1..];
    }
    Ok(())
}

/// Parses `snippets.toml` and checks each entry against its kind's rules.
pub fn parse_snippets(text: &str) -> Result<Vec<Snippet>, String> {
    let file: SnippetFile = toml::from_str(text).map_err(|e| format!("snippets.toml: {e}"))?;
    let mut ids = BTreeSet::new();
    for s in &file.snippet {
        let fail = |msg: &str| format!("snippets.toml: snippet \"{}\": {msg}", s.id);
        if s.id.is_empty() || !s.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
            return Err(fail("id must be lowercase letters, digits and -"));
        }
        if !ids.insert(&s.id) {
            return Err(fail("duplicate id"));
        }
        if s.group.is_empty() || s.label.is_empty() {
            return Err(fail("group and label are required"));
        }
        match (s.kind, &s.track) {
            (Kind::Track, Some(track)) if is_identifier(track) => {}
            (Kind::Track, _) => return Err(fail("kind \"track\" needs `track`, a lowercase name like \"hats\"")),
            (_, Some(_)) => return Err(fail("only kind \"track\" takes `track`")),
            _ => {}
        }
        match s.kind {
            Kind::Song if !s.body.is_empty() => return Err(fail("kind \"song\" has no body")),
            Kind::Song => {}
            _ if s.body.is_empty() => return Err(fail("body is required")),
            Kind::Method if !s.body.starts_with('.') => return Err(fail("kind \"method\" body must start with \".\"")),
            _ => {}
        }
        check_tab_stops(&s.body).map_err(|e| fail(&e))?;
    }
    Ok(file.snippet)
}

/// Loads every `*.toml` in `templates_dir` (sorted by name) and `snippets_path`, and checks that
/// each template's `[starter]` names an existing snippet of kind "track".
pub fn load_catalog(templates_dir: &Path, snippets_path: &Path) -> Result<Catalog, String> {
    let read = |path: &Path| std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()));
    let snippets = parse_snippets(&read(snippets_path)?)?;
    let dir_err = |e: std::io::Error| format!("{}: {e}", templates_dir.display());
    let mut paths = Vec::new();
    for entry in std::fs::read_dir(templates_dir).map_err(dir_err)? {
        let path = entry.map_err(dir_err)?.path(); // an unreadable entry is an error, not a missing template
        if path.extension().is_some_and(|ext| ext == "toml") {
            paths.push(path);
        }
    }
    paths.sort();
    let mut templates = Vec::new();
    for path in paths {
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_string();
        let template = parse_template(&stem, &read(&path)?)?;
        for (track, id) in &template.starter {
            if !snippets.iter().any(|s| &s.id == id && s.kind == Kind::Track) {
                return Err(format!("templates/{stem}.toml: starter.{track} = \"{id}\" is not a track snippet in snippets.toml"));
            }
        }
        templates.push(template);
    }
    if templates.is_empty() {
        return Err(format!("{}: no templates", templates_dir.display()));
    }
    Ok(Catalog { templates, snippets })
}

/// The text a snippet inserts when every tab stop keeps its default: `${N:default}` -> `default`, `${N}` -> nothing.
/// Bodies are validated by `parse_snippets`, so every `${` is closed.
pub fn expand_tab_stops(body: &str) -> String {
    let mut out = String::new();
    let mut rest = body;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let end = after.find('}').unwrap_or(after.len());
        out.push_str(after[..end].split_once(':').map_or("", |(_, default)| default));
        rest = after.get(end + 1..).unwrap_or("");
    }
    out.push_str(rest);
    out
}

/// A new song's code below the header: the tempo at the middle of the template's range, then one starter
/// line per template track, in the template's track order.
pub fn starter_code(template: &Template, snippets: &[Snippet]) -> Result<String, String> {
    let bpm = ((template.bpm[0] + template.bpm[1]) / 2.0).round();
    let mut code = format!("setcpm({bpm}/4)\n\n");
    for track in &template.tracks {
        let id = &template.starter[track];
        let snippet = snippets
            .iter()
            .find(|s| &s.id == id)
            .ok_or_else(|| format!("templates/{}.toml: starter snippet \"{id}\" is missing", template.name))?;
        code.push_str(&format!("{track}: {}\n", expand_tab_stops(&snippet.body)));
    }
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn ide_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
    }

    fn real_catalog() -> Catalog {
        load_catalog(&ide_dir().join("templates"), &ide_dir().join("snippets.toml")).unwrap()
    }

    const MINIMAL: &str = r#"
name = "x"
bpm = [100, 120]
tracks = ["pad"]
key_min_share = 0.9
block_bars = 8
min_distinct = 2
lufs = [-20.0, -10.0]
true_peak_max_db = -1.0
[density]
pad = [1, 4]
[starter]
pad = "pad-supersaw"
"#;

    #[test]
    fn loads_the_four_spec_templates() {
        let names: Vec<_> = real_catalog().templates.into_iter().map(|t| t.name).collect();
        assert_eq!(names, ["ambient", "dnb", "hiphop", "house"]);
    }

    #[test]
    fn house_matches_spec_section_7() {
        let house = real_catalog().templates.into_iter().find(|t| t.name == "house").unwrap();
        assert_eq!(house.bpm, [118.0, 130.0]);
        assert_eq!(house.tracks, ["kick", "hats", "bass", "chords"]);
        assert_eq!(house.key_min_share, 0.9);
        assert_eq!((house.block_bars, house.min_distinct), (8, 3));
        assert_eq!(house.lufs, [-14.0, -7.0]);
        assert_eq!(house.true_peak_max_db, -1.0);
        assert_eq!(house.density["kick"], [4.0, 4.0]);
        assert_eq!(house.density["chords"], [1.0, 8.0]);
        assert_eq!(house.starter["kick"], "kick-4");
    }

    #[test]
    fn other_templates_match_spec_section_7() {
        let by_name: BTreeMap<_, _> = real_catalog().templates.into_iter().map(|t| (t.name.clone(), t)).collect();
        let (hiphop, dnb, ambient) = (&by_name["hiphop"], &by_name["dnb"], &by_name["ambient"]);
        assert_eq!((hiphop.bpm, hiphop.min_distinct, hiphop.lufs), ([70.0, 95.0], 2, [-16.0, -8.0]));
        assert_eq!(hiphop.density["drums"], [4.0, 24.0]);
        assert_eq!((dnb.bpm, dnb.key_min_share, dnb.tracks.clone()), ([160.0, 178.0], 0.85, vec!["drums".to_string(), "bass".into()]));
        assert_eq!(dnb.density["drums"], [6.0, 32.0]);
        assert_eq!((ambient.bpm, ambient.key_min_share, ambient.lufs), ([50.0, 110.0], 0.95, [-24.0, -12.0]));
        assert_eq!(ambient.density["pad"], [0.25, 8.0]);
        for t in by_name.values() {
            assert_eq!((t.true_peak_max_db, t.block_bars), (-1.0, 8), "{}", t.name);
        }
    }

    #[test]
    fn every_snippet_doc_names_a_doc_json_entry() {
        let path = ide_dir().parent().unwrap().join("strudel/doc.json");
        let json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let mut names = BTreeSet::new();
        for doc in json["docs"].as_array().unwrap() {
            names.extend(doc["name"].as_str().map(String::from));
            for synonym in doc["synonyms"].as_array().into_iter().flatten() {
                names.extend(synonym.as_str().map(String::from));
            }
        }
        for s in real_catalog().snippets {
            if let Some(doc) = &s.doc {
                assert!(names.contains(doc), "snippet {} names unknown doc \"{doc}\"", s.id);
            }
        }
    }

    #[test]
    fn accepts_a_minimal_template() {
        assert_eq!(parse_template("x", MINIMAL).unwrap().density["pad"], [1.0, 4.0]);
    }

    #[test]
    fn rejects_malformed_templates() {
        let cases = [
            ("x", MINIMAL.replace("bpm = [100, 120]", "bpm = [120, 100]"), "bpm range"),
            ("x", MINIMAL.replace("min_distinct = 2", "min_distinct = 2\nmin_distinc = 2"), "unknown field"),
            ("x", MINIMAL.replace("lufs = [-20.0, -10.0]\n", ""), "missing field"),
            ("x", MINIMAL.replace("pad = [1, 4]", "pads = [1, 4]"), "[density]"),
            ("x", MINIMAL.replace("pad = \"pad-supersaw\"", ""), "[starter]"),
            ("y", MINIMAL.to_string(), "must match the file name"),
            ("x", MINIMAL.replace("key_min_share = 0.9", "key_min_share = 1.5"), "key_min_share"),
        ];
        for (stem, text, expected) in cases {
            let err = parse_template(stem, &text).unwrap_err();
            assert!(err.contains(expected), "expected \"{expected}\" in: {err}");
        }
    }

    fn one(body: &str, kind: &str, track: Option<&str>) -> Result<Vec<Snippet>, String> {
        let track = track.map(|t| format!("track = \"{t}\"\n")).unwrap_or_default();
        parse_snippets(&format!("[[snippet]]\nid = \"a\"\ngroup = \"G\"\nlabel = \"A\"\nkind = \"{kind}\"\n{track}body = '{body}'\n"))
    }

    #[test]
    fn snippet_rules_by_kind() {
        assert!(one("s(\"${1:bd*4}\")", "track", Some("kick")).is_ok());
        assert!(one(".lpf(${1:800})", "method", None).is_ok());
        assert!(one("s(\"bd\")", "track", None).unwrap_err().contains("needs `track`"));
        assert!(one("s(\"bd\")", "track", Some("Synth")).unwrap_err().contains("lowercase"));
        assert!(one(".lpf(1)", "expr", Some("kick")).unwrap_err().contains("only kind"));
        assert!(one("lpf(1)", "method", None).unwrap_err().contains("must start with"));
        assert!(one("", "expr", None).unwrap_err().contains("body is required"));
        assert!(one("x", "song", None).unwrap_err().contains("has no body"));
        assert!(one("x", "chorus", None).unwrap_err().contains("unknown variant"));
    }

    #[test]
    fn snippet_tab_stops_must_be_well_formed() {
        assert!(one("${1}x${2:a b}", "expr", None).is_ok());
        assert!(one("${x}", "expr", None).unwrap_err().contains("bad tab stop"));
        assert!(one("${1:a", "expr", None).unwrap_err().contains("unclosed"));
        assert!(one("#{1}", "expr", None).unwrap_err().contains("#{"));
    }

    #[test]
    fn snippet_ids_are_unique() {
        let entry = "[[snippet]]\nid = \"a\"\ngroup = \"G\"\nlabel = \"A\"\nkind = \"expr\"\nbody = \"~\"\n";
        assert!(parse_snippets(&format!("{entry}{entry}")).unwrap_err().contains("duplicate id"));
    }

    #[test]
    fn starter_must_name_a_track_snippet() {
        let dir = std::env::temp_dir().join(format!("strudel-ide-templates-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("x.toml"), MINIMAL.replace("pad-supersaw", "lpf")).unwrap();
        let err = load_catalog(&dir, &ide_dir().join("snippets.toml")).unwrap_err();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(err.contains("starter.pad = \"lpf\" is not a track snippet"), "{err}");
    }

    #[test]
    fn tab_stops_expand_to_their_defaults() {
        assert_eq!(expand_tab_stops(r#"s("${1:bd*4}").bank("${2:RolandTR909}")"#), r#"s("bd*4").bank("RolandTR909")"#);
        assert_eq!(expand_tab_stops("a${1}b"), "ab");
        assert_eq!(expand_tab_stops("~"), "~");
    }

    #[test]
    fn house_starter_is_the_spec_section_4_song() {
        let catalog = real_catalog();
        let house = catalog.templates.iter().find(|t| t.name == "house").unwrap();
        assert_eq!(
            starter_code(house, &catalog.snippets).unwrap(),
            "setcpm(124/4)\n\nkick: s(\"bd*4\").bank(\"RolandTR909\")\nhats: s(\"[~ hh]*4\").bank(\"RolandTR909\").gain(.6)\nbass: note(\"<c2 c2 eb2 g1>*2\").s(\"sawtooth\").lpf(600)\nchords: chord(\"<Cm7 Ab^7 Eb^7 Bb7>\").voicing().s(\"gm_epiano1\").room(.4)\n"
        );
    }

    #[test]
    fn every_template_has_a_starter_at_its_middle_tempo() {
        let catalog = real_catalog();
        for t in &catalog.templates {
            let code = starter_code(t, &catalog.snippets).unwrap();
            let bpm = ((t.bpm[0] + t.bpm[1]) / 2.0).round();
            assert!(code.starts_with(&format!("setcpm({bpm}/4)\n\n")), "{}", t.name);
            assert_eq!(code.lines().filter(|l| l.contains(": ")).count(), t.tracks.len(), "{}", t.name);
            assert!(!code.contains("${"), "{}", t.name);
        }
    }
}
