//! Song files: `songs/<name>.js`. A name is 1-64 of `a-z 0-9 -`, not starting with `-`,
//! so a name can never leave the songs folder.

use crate::header::{self, Header};
use serde::Serialize;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongSummary {
    pub name: String,
    /// `@title` from the header; None when missing or the header does not parse.
    pub title: Option<String>,
    /// When the song was last opened (filled in from the store by the caller).
    pub opened_at: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct SongList {
    pub songs: Vec<SongSummary>,
    /// `.js` files that could not be listed or whose header does not parse, one line each.
    pub problems: Vec<String>,
}

/// The starter snippets in ide/snippets.toml are written in C minor, so a new song's key is C minor.
pub const STARTER_KEY: &str = "C minor";

/// A new song's code: the header (title, genre, @bars 32, key) followed by `body`.
pub fn new_song_code(title: &str, genre: &str, body: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 80 || title.chars().any(char::is_control) {
        return Err("title must be 1-80 characters on one line".into());
    }
    let head = Header {
        title: Some(title.to_string()),
        genre: Some(genre.to_string()),
        bars: Some(32),
        key: Some(STARTER_KEY.to_string()),
        ..Default::default()
    };
    Ok(header::render(&head) + body)
}

pub fn validate_name(name: &str) -> Result<(), String> {
    let ok = (1..=64).contains(&name.len())
        && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if ok {
        Ok(())
    } else {
        Err(format!("invalid song name \"{name}\""))
    }
}

fn path_of(dir: &Path, name: &str) -> Result<PathBuf, String> {
    validate_name(name)?;
    Ok(dir.join(format!("{name}.js")))
}

/// Turns a title into a file name: lowercase ASCII letters and digits, runs of anything else become `-`.
pub fn slug(title: &str) -> String {
    let mut out = String::new();
    for c in title.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed: String = out.trim_matches('-').chars().take(64).collect();
    let trimmed = trimmed.trim_end_matches('-');
    if trimmed.is_empty() {
        "untitled".into()
    } else {
        trimmed.into()
    }
}

/// A `.js` file whose name is not valid UTF-8 cannot be a song name; says so (lossy path) instead of skipping it.
fn non_utf8_problem(path: &Path) -> Option<String> {
    let lossy = path.display().to_string();
    lossy.ends_with(".js").then(|| format!("{lossy}: not listed, the file name is not valid UTF-8"))
}

/// Lists `*.js` songs sorted by name. A `.js` file that is unreadable, badly named or has a broken header
/// is reported in `problems` (a broken header still lists the song, without a title).
pub fn list(dir: &Path) -> Result<SongList, String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut out = SongList::default();
    for entry in entries {
        let path = match entry {
            Ok(entry) => entry.path(),
            Err(e) => {
                out.problems.push(format!("{}: {e}", dir.display()));
                continue;
            }
        };
        let Some(file) = path.file_name().and_then(|f| f.to_str()).map(String::from) else {
            out.problems.extend(non_utf8_problem(&path));
            continue;
        };
        let Some(name) = file.strip_suffix(".js").map(String::from) else { continue };
        if validate_name(&name).is_err() {
            out.problems.push(format!("{file}: not listed, a song name is a-z, 0-9 and -"));
            continue;
        }
        let code = match std::fs::read_to_string(&path) {
            Ok(code) => code,
            Err(e) => {
                out.problems.push(format!("{file}: {e}"));
                continue;
            }
        };
        let title = match header::parse(&code) {
            Ok(h) => h.title,
            Err(e) => {
                out.problems.push(format!("{file}: {e}"));
                None
            }
        };
        out.songs.push(SongSummary { name, title, opened_at: None });
    }
    out.songs.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub fn read(dir: &Path, name: &str) -> Result<String, String> {
    let path = path_of(dir, name)?;
    std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))
}

/// Overwrites an existing song, atomically (temp file + rename).
pub fn write(dir: &Path, name: &str, code: &str) -> Result<(), String> {
    let path = path_of(dir, name)?;
    if !path.is_file() {
        return Err(format!("song \"{name}\" does not exist"));
    }
    let tmp = dir.join(format!(".{name}.js.tmp"));
    std::fs::write(&tmp, code).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("{}: {e}", path.display()))
}

/// Creates a new song file named after `base`, adding `-2`, `-3`, ... if taken. Returns the name used.
pub fn create(dir: &Path, base: &str, code: &str) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    for n in 1..1000 {
        let name = if n == 1 { base.to_string() } else { format!("{}-{n}", &base[..base.len().min(60)]) };
        let path = path_of(dir, &name)?;
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(code.as_bytes()).map_err(|e| format!("{}: {e}", path.display()))?;
                return Ok(name);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{}: {e}", path.display())),
        }
    }
    Err(format!("too many songs named \"{base}\""))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn temp_dir() -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir()
            .join(format!("strudel-ide-songs-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn new_song_code_writes_the_header_then_the_body() {
        let code = new_song_code("  Night Bus ", "house", "setcpm(124/4)\n").unwrap();
        assert_eq!(code, "// @title Night Bus\n// @genre house\n// @bars 32\n// @key C minor\nsetcpm(124/4)\n");
        assert_eq!(header::parse(&code).unwrap().bars, Some(32));
    }

    #[test]
    fn new_song_title_must_fit_on_one_line() {
        for bad in ["", "   ", "a\n// @genre dnb", &"x".repeat(81)] {
            assert!(new_song_code(bad, "house", "").is_err(), "{bad:?}");
        }
    }

    #[test]
    fn names_cannot_leave_the_folder() {
        assert!(validate_name("night-bus-2").is_ok());
        for bad in ["", "../x", "a/b", "Night", "x.js", "-x", ".hidden", &"a".repeat(65)] {
            assert!(validate_name(bad).is_err(), "{bad:?} should be rejected");
        }
        assert_eq!(read(Path::new("/tmp"), "../etc/passwd").unwrap_err(), "invalid song name \"../etc/passwd\"");
    }

    #[test]
    fn slug_makes_a_valid_name() {
        assert_eq!(slug("Night Bus!"), "night-bus");
        assert_eq!(slug("  --DnB #2 -- "), "dnb-2");
        assert_eq!(slug("!!"), "untitled");
        assert_eq!(slug(&"ab ".repeat(40)).len(), 64);
        for title in ["Night Bus!", "!!", &"ab ".repeat(40), "Über café"] {
            assert!(validate_name(&slug(title)).is_ok(), "{title}");
        }
    }

    #[test]
    fn create_picks_a_free_name_and_never_overwrites() {
        let dir = temp_dir();
        assert_eq!(create(&dir, "night-bus", "a").unwrap(), "night-bus");
        assert_eq!(create(&dir, "night-bus", "b").unwrap(), "night-bus-2");
        assert_eq!(read(&dir, "night-bus").unwrap(), "a");
        assert_eq!(read(&dir, "night-bus-2").unwrap(), "b");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn write_replaces_an_existing_song_only() {
        let dir = temp_dir();
        create(&dir, "a", "old").unwrap();
        write(&dir, "a", "new").unwrap();
        assert_eq!(read(&dir, "a").unwrap(), "new");
        assert!(write(&dir, "missing", "x").unwrap_err().contains("does not exist"));
        assert!(!dir.join(".a.js.tmp").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_reads_titles_and_reports_what_it_cannot_list() {
        let dir = temp_dir();
        create(&dir, "b-song", "// @title Night Bus\ns(\"bd\")").unwrap();
        create(&dir, "a-song", "s(\"bd\")").unwrap();
        std::fs::write(dir.join("Bad Name.js"), "").unwrap();
        std::fs::write(dir.join("notes.txt"), "").unwrap();
        std::fs::write(dir.join("c-song.js"), "// @bars many\n").unwrap();
        std::fs::create_dir(dir.join("d-song.js")).unwrap(); // unreadable as a file
        let listed = list(&dir).unwrap();
        let names: Vec<(&str, Option<&str>)> =
            listed.songs.iter().map(|s| (s.name.as_str(), s.title.as_deref())).collect();
        assert_eq!(names, [("a-song", None), ("b-song", Some("Night Bus")), ("c-song", None)]);
        let mut problems = listed.problems.clone();
        problems.sort();
        assert_eq!(problems.len(), 3, "{problems:?}");
        assert!(problems[0].starts_with("Bad Name.js: not listed"), "{problems:?}");
        assert!(problems[1].starts_with("c-song.js: line 1: @bars"), "{problems:?}");
        assert!(problems[2].starts_with("d-song.js: "), "{problems:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_js_file_name_that_is_not_utf8_is_reported() {
        use std::os::unix::ffi::OsStrExt;
        let bad = Path::new(std::ffi::OsStr::from_bytes(b"songs/caf\xe9.js"));
        let problem = non_utf8_problem(bad).unwrap();
        assert!(problem.contains("caf") && problem.contains("not valid UTF-8"), "{problem}");
        assert_eq!(non_utf8_problem(Path::new(std::ffi::OsStr::from_bytes(b"caf\xe9.txt"))), None);
    }
}
