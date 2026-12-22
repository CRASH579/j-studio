//! SQLite store (`ide/data/ide.sqlite`).
//! `drafts` (unsaved edits, one row per song), `playback_sessions` (one row per play: the health meter,
//! the preload and the speed measurements) and `launches` (launch-to-playable time). `songs.opened_at`
//! records the last time a song was opened, so the app reopens it and ⌘O lists recent songs first.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::Path;

const SCHEMA: &str = "
CREATE TABLE songs     (id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, claude_session_id TEXT, opened_at TEXT);
CREATE TABLE versions  (id INTEGER PRIMARY KEY, song_id INTEGER NOT NULL REFERENCES songs,
                        code TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('user','ai')),
                        created_at TEXT NOT NULL);
CREATE TABLE proposals (id INTEGER PRIMARY KEY, song_id INTEGER NOT NULL REFERENCES songs,
                        turn_id TEXT NOT NULL, attempt INTEGER NOT NULL, code TEXT NOT NULL,
                        summary TEXT NOT NULL,
                        status TEXT NOT NULL CHECK (status IN ('checked','offered','accepted','rejected')));
CREATE TABLE check_runs  (id INTEGER PRIMARY KEY, song_id INTEGER NOT NULL REFERENCES songs,
                          proposal_id INTEGER REFERENCES proposals, code_hash TEXT NOT NULL,
                          started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL, passed INTEGER NOT NULL);
CREATE TABLE check_items (run_id INTEGER NOT NULL REFERENCES check_runs, check_no INTEGER NOT NULL,
                          metric TEXT NOT NULL, value REAL, min REAL, max REAL,
                          passed INTEGER NOT NULL, message TEXT NOT NULL, line INTEGER);
CREATE TABLE ratings     (id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES check_runs,
                          thumbs INTEGER NOT NULL CHECK (thumbs IN (-1, 1)), note TEXT,
                          created_at TEXT NOT NULL);
CREATE TABLE drafts      (song_id INTEGER PRIMARY KEY REFERENCES songs, code TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE playback_sessions (id INTEGER PRIMARY KEY, song_id INTEGER REFERENCES songs,
                          started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
                          latency_ms REAL NOT NULL, tick_ms REAL NOT NULL,
                          preload_bars INTEGER NOT NULL, preload_sounds INTEGER NOT NULL,
                          preload_failed INTEGER NOT NULL, preload_ms REAL NOT NULL,
                          late_events INTEGER NOT NULL, max_late_ms REAL NOT NULL,
                          load_drops INTEGER NOT NULL, late_drops INTEGER NOT NULL, late_loads INTEGER NOT NULL,
                          max_main_thread_gap_ms REAL NOT NULL, frames INTEGER NOT NULL, slow_frames INTEGER NOT NULL,
                          panel_edits INTEGER NOT NULL, max_edit_doc_ms REAL NOT NULL, max_edit_apply_ms REAL NOT NULL,
                          max_edit_heard_ms REAL NOT NULL, key_notes INTEGER NOT NULL, max_key_latency_ms REAL NOT NULL);
CREATE TABLE launches    (id INTEGER PRIMARY KEY, ready_ms REAL NOT NULL, created_at TEXT NOT NULL);
";

const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/// Opens (creating if needed) the database and brings its schema up to date.
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "foreign_keys", true)?;
    migrate(&conn)?;
    Ok(conn)
}

/// Creates the schema on an empty database. `user_version` records the schema version.
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version < 1 {
        let tx = conn.unchecked_transaction()?; // dropped without commit on error: rolls back
        tx.execute_batch(&format!("{SCHEMA} PRAGMA user_version = 1;"))?;
        tx.commit()?;
    }
    Ok(())
}

/// The id of the `songs` row for `song_path` (a file name inside `songs/`, e.g. `night-bus.js`), created if missing.
pub fn song_id(conn: &Connection, song_path: &str) -> rusqlite::Result<i64> {
    conn.execute("INSERT OR IGNORE INTO songs (path) VALUES (?1)", [song_path])?;
    conn.query_row("SELECT id FROM songs WHERE path = ?1", [song_path], |row| row.get(0))
}

/// Records that a song was opened now.
pub fn mark_opened(conn: &Connection, song_path: &str) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    let song = song_id(&tx, song_path)?;
    tx.execute(&format!("UPDATE songs SET opened_at = {NOW} WHERE id = ?1"), [song])?;
    tx.commit()
}

/// `opened_at` by song path, for songs that have been opened.
pub fn opened(conn: &Connection) -> rusqlite::Result<HashMap<String, String>> {
    let mut stmt = conn.prepare("SELECT path, opened_at FROM songs WHERE opened_at IS NOT NULL")?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    rows.collect()
}

/// Records one saved version of a song and drops its draft. `source` is 'user' or 'ai'. Returns the version id.
pub fn record_version(conn: &Connection, song_path: &str, code: &str, source: &str) -> rusqlite::Result<i64> {
    let tx = conn.unchecked_transaction()?;
    let song = song_id(&tx, song_path)?;
    tx.execute(
        &format!("INSERT INTO versions (song_id, code, source, created_at) VALUES (?1, ?2, ?3, {NOW})"),
        params![song, code, source],
    )?;
    let id = tx.last_insert_rowid();
    tx.execute("DELETE FROM drafts WHERE song_id = ?1", [song])?;
    tx.commit()?;
    Ok(id)
}

/// Keeps unsaved edits (`Some`) or drops them (`None`).
pub fn set_draft(conn: &Connection, song_path: &str, code: Option<&str>) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    let song = song_id(&tx, song_path)?;
    match code {
        Some(code) => tx.execute(
            &format!(
                "INSERT INTO drafts (song_id, code, updated_at) VALUES (?1, ?2, {NOW})
                 ON CONFLICT (song_id) DO UPDATE SET code = excluded.code, updated_at = excluded.updated_at"
            ),
            params![song, code],
        )?,
        None => tx.execute("DELETE FROM drafts WHERE song_id = ?1", [song])?,
    };
    tx.commit()
}

pub fn draft(conn: &Connection, song_path: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT d.code FROM drafts d JOIN songs s ON s.id = d.song_id WHERE s.path = ?1",
        [song_path],
        |row| row.get(0),
    )
    .optional()
}

/// One play, as the UI measured it. Deserialized from camelCase JSON (`startedAt`, `lateEvents`, ...).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlaybackSession {
    /// Song name (e.g. "night-bus"), or None when no song is open.
    pub song: Option<String>,
    pub started_at: String,
    pub ended_at: String,
    pub latency_ms: f64,
    pub tick_ms: f64,
    pub preload_bars: u32,
    pub preload_sounds: u32,
    pub preload_failed: u32,
    pub preload_ms: f64,
    pub late_events: u32,
    pub max_late_ms: f64,
    pub load_drops: u32,
    pub late_drops: u32,
    pub late_loads: u32,
    pub max_main_thread_gap_ms: f64,
    pub frames: u32,
    pub slow_frames: u32,
    pub panel_edits: u32,
    pub max_edit_doc_ms: f64,
    pub max_edit_apply_ms: f64,
    pub max_edit_heard_ms: f64,
    pub key_notes: u32,
    pub max_key_latency_ms: f64,
}

/// Stores one play. A named song always gets its `songs` row (created if this is its first play).
pub fn record_playback(conn: &Connection, s: &PlaybackSession) -> rusqlite::Result<i64> {
    let tx = conn.unchecked_transaction()?;
    let song = match &s.song {
        Some(name) => Some(song_id(&tx, &format!("{name}.js"))?),
        None => None,
    };
    tx.execute(
        "INSERT INTO playback_sessions (song_id, started_at, ended_at, latency_ms, tick_ms, preload_bars,
            preload_sounds, preload_failed, preload_ms, late_events, max_late_ms, load_drops, late_drops, late_loads,
            max_main_thread_gap_ms, frames, slow_frames, panel_edits, max_edit_doc_ms, max_edit_apply_ms,
            max_edit_heard_ms, key_notes, max_key_latency_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)",
        params![
            song,
            s.started_at,
            s.ended_at,
            s.latency_ms,
            s.tick_ms,
            s.preload_bars,
            s.preload_sounds,
            s.preload_failed,
            s.preload_ms,
            s.late_events,
            s.max_late_ms,
            s.load_drops,
            s.late_drops,
            s.late_loads,
            s.max_main_thread_gap_ms,
            s.frames,
            s.slow_frames,
            s.panel_edits,
            s.max_edit_doc_ms,
            s.max_edit_apply_ms,
            s.max_edit_heard_ms,
            s.key_notes,
            s.max_key_latency_ms
        ],
    )?;
    let id = tx.last_insert_rowid();
    tx.commit()?;
    Ok(id)
}

/// Stores one launch-to-playable time.
pub fn record_launch(conn: &Connection, ready_ms: f64) -> rusqlite::Result<i64> {
    conn.execute(&format!("INSERT INTO launches (ready_ms, created_at) VALUES (?1, {NOW})"), [ready_ms])?;
    Ok(conn.last_insert_rowid())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", true).unwrap();
        migrate(&conn).unwrap();
        conn
    }

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    fn session(song: Option<&str>) -> PlaybackSession {
        PlaybackSession {
            song: song.map(String::from),
            started_at: "2026-11-13T10:00:00.000Z".into(),
            ended_at: "2026-11-13T10:02:00.000Z".into(),
            latency_ms: 200.0,
            tick_ms: 25.0,
            preload_bars: 32,
            preload_sounds: 14,
            preload_failed: 3,
            preload_ms: 840.5,
            late_events: 2,
            max_late_ms: 12.5,
            load_drops: 4,
            late_drops: 5,
            late_loads: 6,
            max_main_thread_gap_ms: 40.0,
            frames: 7200,
            slow_frames: 7,
            panel_edits: 9,
            max_edit_doc_ms: 3.5,
            max_edit_apply_ms: 8.25,
            max_edit_heard_ms: 21.0,
            key_notes: 12,
            max_key_latency_ms: 11.75,
        }
    }

    #[test]
    fn migrates_an_empty_database_to_all_tables() {
        let conn = db();
        let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").unwrap();
        let tables: Vec<String> = stmt.query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(
            tables,
            ["check_items", "check_runs", "drafts", "launches", "playback_sessions", "proposals", "ratings", "songs", "versions"]
        );
        assert_eq!(count(&conn, "PRAGMA user_version"), 1);
    }

    #[test]
    fn migrating_twice_is_a_no_op_and_files_reopen() {
        let path = std::env::temp_dir().join(format!("strudel-ide-store-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        open(&path).unwrap();
        let conn = open(&path).unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM sqlite_master WHERE type = 'table'"), 9);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn every_save_adds_a_version_under_one_song_row_and_drops_the_draft() {
        let conn = db();
        set_draft(&conn, "night-bus.js", Some("s(\"bd\") // typing")).unwrap();
        let first = record_version(&conn, "night-bus.js", "s(\"bd\")", "user").unwrap();
        let second = record_version(&conn, "night-bus.js", "s(\"bd*4\")", "user").unwrap();
        assert_ne!(first, second);
        assert_eq!(count(&conn, "SELECT count(*) FROM songs"), 1);
        assert_eq!(count(&conn, "SELECT count(*) FROM versions"), 2);
        assert_eq!(draft(&conn, "night-bus.js").unwrap(), None);
        let created: String = conn.query_row("SELECT created_at FROM versions WHERE id = ?1", [second], |r| r.get(0)).unwrap();
        assert!(created.ends_with('Z') && created.len() == 24, "{created}");
    }

    #[test]
    fn version_source_is_constrained() {
        assert!(record_version(&db(), "a.js", "x", "robot").is_err());
    }

    #[test]
    fn drafts_are_kept_replaced_and_dropped_per_song() {
        let conn = db();
        assert_eq!(draft(&conn, "a.js").unwrap(), None);
        set_draft(&conn, "a.js", Some("one")).unwrap();
        set_draft(&conn, "a.js", Some("two")).unwrap();
        set_draft(&conn, "b.js", Some("other")).unwrap();
        assert_eq!(draft(&conn, "a.js").unwrap().as_deref(), Some("two"));
        set_draft(&conn, "a.js", None).unwrap();
        assert_eq!(draft(&conn, "a.js").unwrap(), None);
        assert_eq!(draft(&conn, "b.js").unwrap().as_deref(), Some("other"));
    }

    #[test]
    fn opening_records_the_time_per_song() {
        let conn = db();
        record_version(&conn, "never-opened.js", "x", "user").unwrap();
        mark_opened(&conn, "night-bus.js").unwrap();
        let opened = opened(&conn).unwrap();
        assert_eq!(opened.len(), 1);
        assert!(opened["night-bus.js"].ends_with('Z'));
    }

    #[test]
    fn playback_creates_the_song_row_and_keeps_every_number() {
        let conn = db();
        let id = record_playback(&conn, &session(Some("night-bus"))).unwrap();
        let song = song_id(&conn, "night-bus.js").unwrap();
        let col = |c: &str| -> f64 {
            conn.query_row(&format!("SELECT {c} FROM playback_sessions WHERE id = ?1"), [id], |r| r.get(0)).unwrap()
        };
        let text = |c: &str| -> String {
            conn.query_row(&format!("SELECT {c} FROM playback_sessions WHERE id = ?1"), [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(col("song_id"), song as f64);
        assert_eq!(text("started_at"), "2026-11-13T10:00:00.000Z");
        assert_eq!(text("ended_at"), "2026-11-13T10:02:00.000Z");
        // every value in the fixture is distinct, so any swapped pair of columns fails here
        let expected = [
            ("latency_ms", 200.0), ("tick_ms", 25.0), ("preload_bars", 32.0), ("preload_sounds", 14.0),
            ("preload_failed", 3.0), ("preload_ms", 840.5), ("late_events", 2.0), ("max_late_ms", 12.5),
            ("load_drops", 4.0), ("late_drops", 5.0), ("late_loads", 6.0), ("max_main_thread_gap_ms", 40.0),
            ("frames", 7200.0), ("slow_frames", 7.0), ("panel_edits", 9.0), ("max_edit_doc_ms", 3.5),
            ("max_edit_apply_ms", 8.25), ("max_edit_heard_ms", 21.0), ("key_notes", 12.0), ("max_key_latency_ms", 11.75),
        ];
        let values: Vec<f64> = expected.iter().map(|e| e.1).collect();
        for (i, a) in values.iter().enumerate() {
            assert!(!values[i + 1..].contains(a), "fixture value {a} is not distinct");
        }
        for (name, want) in expected {
            assert_eq!(col(name), want, "{name}");
        }
    }

    #[test]
    fn a_failing_write_rolls_back_the_whole_save() {
        let conn = db();
        conn.execute_batch("DROP TABLE drafts").unwrap();
        assert!(record_version(&conn, "a.js", "x", "user").is_err());
        assert_eq!(count(&conn, "SELECT count(*) FROM versions"), 0);
        assert_eq!(count(&conn, "SELECT count(*) FROM songs"), 0);
        assert!(conn.is_autocommit(), "connection left inside a transaction");
    }

    #[test]
    fn a_failing_migration_rolls_back_and_leaves_no_open_transaction() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE versions (x)").unwrap(); // collides with the schema's second table
        assert!(migrate(&conn).is_err());
        assert!(conn.is_autocommit());
        assert_eq!(count(&conn, "SELECT count(*) FROM sqlite_master WHERE type = 'table'"), 1);
        assert_eq!(count(&conn, "PRAGMA user_version"), 0);
    }

    #[test]
    fn playback_without_an_open_song_has_no_song_id() {
        let conn = db();
        record_playback(&conn, &session(None)).unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM playback_sessions WHERE song_id IS NULL"), 1);
        assert_eq!(count(&conn, "SELECT count(*) FROM songs"), 0);
    }

    #[test]
    fn playback_json_is_camel_case_and_strict() {
        let json = r#"{"song":"a","startedAt":"x","endedAt":"y","latencyMs":200,"tickMs":25,"preloadBars":32,
            "preloadSounds":1,"preloadFailed":0,"preloadMs":1,"lateEvents":0,"maxLateMs":0,"loadDrops":0,
            "lateDrops":0,"lateLoads":0,"maxMainThreadGapMs":3,"frames":10,"slowFrames":0,"panelEdits":0,"maxEditDocMs":0,
            "maxEditApplyMs":0,"maxEditHeardMs":0,"keyNotes":0,"maxKeyLatencyMs":0}"#;
        assert_eq!(serde_json::from_str::<PlaybackSession>(json).unwrap().preload_bars, 32);
        assert!(serde_json::from_str::<PlaybackSession>(&json.replace("\"tickMs\"", "\"tick\"")).is_err());
    }

    #[test]
    fn launches_are_recorded() {
        let conn = db();
        record_launch(&conn, 812.0).unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM launches WHERE ready_ms = 812.0"), 1);
    }
}
