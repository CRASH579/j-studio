pub mod audio_metrics;
pub mod header;
pub mod midi;
pub mod songs;
pub mod store;
pub mod templates;

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Instant;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// Where the IDE's files live, fixed at compile time from this crate's location.
pub struct Paths {
    pub songs: PathBuf,
    pub templates: PathBuf,
    pub snippets: PathBuf,
    pub db: PathBuf,
}

impl Paths {
    pub fn from_crate() -> Self {
        let ide = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        Paths {
            songs: ide.parent().unwrap().join("songs"),
            templates: ide.join("templates"),
            snippets: ide.join("snippets.toml"),
            db: ide.join("data").join("ide.sqlite"),
        }
    }
}

struct Ide {
    paths: Paths,
    db: Mutex<rusqlite::Connection>,
}

impl Ide {
    /// The database connection. A panic while the lock was held poisons the mutex; every write commits in its
    /// own transaction and SQLite rolls an unfinished one back when it is dropped, so the connection is safe to reuse.
    fn db(&self) -> MutexGuard<'_, rusqlite::Connection> {
        self.db.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

static STARTED: OnceLock<Instant> = OnceLock::new();

#[derive(Debug, serde::Serialize)]
struct SongFile {
    name: String,
    code: String,
    /// Unsaved edits kept from a previous session, if any.
    draft: Option<String>,
}

fn db_err(e: rusqlite::Error) -> String {
    format!("database: {e}")
}

fn song_path(name: &str) -> Result<String, String> {
    songs::validate_name(name)?;
    Ok(format!("{name}.js"))
}

// The command logic lives in these plain functions (tested below); each command only calls one. File work never
// runs while the database lock is held: each function locks `ide.db()` only around its store calls.

/// Songs, most recently opened first, then by name (never-opened songs last).
fn list_songs_in(ide: &Ide) -> Result<songs::SongList, String> {
    let mut list = songs::list(&ide.paths.songs)?;
    let opened = store::opened(&ide.db()).map_err(db_err)?;
    for song in &mut list.songs {
        song.opened_at = opened.get(&format!("{}.js", song.name)).cloned();
    }
    list.songs.sort_by(|a, b| b.opened_at.cmp(&a.opened_at).then_with(|| a.name.cmp(&b.name)));
    Ok(list)
}

/// Reads the song, marks it opened, and returns the kept draft only when it differs from the file.
fn open_song_in(ide: &Ide, name: String) -> Result<SongFile, String> {
    let path = song_path(&name)?;
    let code = songs::read(&ide.paths.songs, &name)?;
    let db = ide.db();
    store::mark_opened(&db, &path).map_err(db_err)?;
    let draft = store::draft(&db, &path).map_err(db_err)?.filter(|d| *d != code);
    Ok(SongFile { name, code, draft })
}

/// Writes the file, then its `versions` row (which also drops the draft; `record_version` commits its writes
/// together): the row is recorded only if the file write succeeded, and a failed record is reported.
fn save_song_in(ide: &Ide, name: &str, code: &str) -> Result<(), String> {
    let path = song_path(name)?;
    songs::write(&ide.paths.songs, name, code)?;
    store::record_version(&ide.db(), &path, code, "user")
        .map(|_| ())
        .map_err(|e| format!("{path} saved, but its version was not recorded: {e}"))
}

/// Creates the file, then records its first version and marks it opened. If the database refuses, the file
/// just created is removed (a retry would otherwise create `title-2.js`) and the error names it.
fn create_song_in(ide: &Ide, title: &str, genre: &str) -> Result<SongFile, String> {
    let paths = &ide.paths;
    let catalog = templates::load_catalog(&paths.templates, &paths.snippets)?;
    let template = catalog.templates.iter().find(|t| t.name == genre).ok_or(format!("unknown genre \"{genre}\""))?;
    let body = templates::starter_code(template, &catalog.snippets)?;
    let code = songs::new_song_code(title, genre, &body)?;
    let name = songs::create(&paths.songs, &songs::slug(title), &code)?;
    let path = format!("{name}.js");
    let recorded = {
        let db = ide.db();
        store::record_version(&db, &path, &code, "user").and_then(|_| store::mark_opened(&db, &path))
    };
    if let Err(e) = recorded {
        let file = paths.songs.join(&path);
        return Err(match std::fs::remove_file(&file) {
            Ok(()) => format!("{path} was not created: database: {e}"),
            Err(rm) => format!("{path} was written but not recorded (database: {e}), and removing it failed: {rm}"),
        });
    }
    Ok(SongFile { name, code, draft: None })
}

fn record_playback_in(ide: &Ide, session: &store::PlaybackSession) -> Result<(), String> {
    if let Some(name) = &session.song {
        songs::validate_name(name)?;
    }
    store::record_playback(&ide.db(), session).map(|_| ()).map_err(db_err)
}

// Commands are `async` so file and database work runs on Tauri's thread pool, never on the main thread.

#[tauri::command]
async fn list_songs(ide: State<'_, Ide>) -> Result<songs::SongList, String> {
    list_songs_in(&ide)
}

#[tauri::command]
async fn open_song(ide: State<'_, Ide>, name: String) -> Result<SongFile, String> {
    open_song_in(&ide, name)
}

#[tauri::command]
async fn save_song(ide: State<'_, Ide>, name: String, code: String) -> Result<(), String> {
    save_song_in(&ide, &name, &code)
}

/// Keeps unsaved edits (`code`) or drops them (`null`).
#[tauri::command]
async fn save_draft(ide: State<'_, Ide>, name: String, code: Option<String>) -> Result<(), String> {
    let path = song_path(&name)?;
    store::set_draft(&ide.db(), &path, code.as_deref()).map_err(db_err)
}

/// ⌘N: a new song from a genre template. Rust writes the header and the template's starter lines.
#[tauri::command]
async fn create_song(ide: State<'_, Ide>, title: String, genre: String) -> Result<SongFile, String> {
    create_song_in(&ide, &title, &genre)
}

#[tauri::command]
async fn list_genres(ide: State<'_, Ide>) -> Result<Vec<String>, String> {
    let catalog = templates::load_catalog(&ide.paths.templates, &ide.paths.snippets)?;
    Ok(catalog.templates.into_iter().map(|t| t.name).collect())
}

#[tauri::command]
fn parse_header(code: String) -> Result<header::Header, String> {
    header::parse(&code)
}

#[tauri::command]
async fn record_playback(ide: State<'_, Ide>, session: store::PlaybackSession) -> Result<(), String> {
    record_playback_in(&ide, &session)
}

/// The UI is playable: records and returns the milliseconds since the process started.
#[tauri::command]
async fn app_ready(ide: State<'_, Ide>) -> Result<f64, String> {
    let ms = STARTED.get().map_or(0.0, |t| t.elapsed().as_secs_f64() * 1000.0);
    store::record_launch(&ide.db(), ms).map_err(db_err)?;
    Ok(ms)
}

/// Connects every MIDI input. Notes arrive in the main window as `midi-note` events; ports that failed are
/// listed in `errors` for the Keys tab to show.
#[tauri::command]
async fn midi_inputs(app: AppHandle, midi: State<'_, midi::MidiIn>) -> Result<midi::Inputs, String> {
    connect_midi(&app, &midi)
}

fn connect_midi(app: &AppHandle, midi: &midi::MidiIn) -> Result<midi::Inputs, String> {
    let app = app.clone();
    midi.connect_all(move |note| {
        let _ = app.emit_to("main", "midi-note", note); // the window is gone only while the app quits
    })
}

/// A keyboard plugged in (or out) while the app runs: every 2 s the port list is compared with the last
/// connect's, and on a change every input is connected again and the Keys tab told (`midi-inputs`).
fn watch_midi(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let midi = app.state::<midi::MidiIn>();
        if midi.changed() {
            let inputs = connect_midi(&app, &midi).unwrap_or_else(|e| midi::Inputs { ports: vec![], errors: vec![e] });
            let _ = app.emit_to("main", "midi-inputs", inputs);
        }
    });
}

/// The page the main window opens. `IDE_PAGE` (the M0 dev pages and the mock) is honoured only in debug builds.
fn start_page() -> PathBuf {
    #[cfg(debug_assertions)]
    if let Ok(page) = std::env::var("IDE_PAGE") {
        return PathBuf::from(page);
    }
    PathBuf::from("index.html")
}

pub fn run() {
    STARTED.get_or_init(Instant::now);
    let paths = Paths::from_crate();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            list_songs,
            open_song,
            save_song,
            save_draft,
            create_song,
            list_genres,
            parse_header,
            record_playback,
            app_ready,
            midi_inputs
        ])
        .setup(move |app| {
            std::fs::create_dir_all(&paths.songs)?;
            std::fs::create_dir_all(paths.db.parent().unwrap())?;
            let db = store::open(&paths.db)?;
            app.manage(Ide { paths, db: Mutex::new(db) });
            app.manage(midi::MidiIn::watching());
            watch_midi(app.handle().clone());
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App(start_page()))
                .title("JStudio")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1180.0, 720.0)
                // Keep timers, workers and animation running when the window is hidden or covered (macOS 14+):
                // WebKit otherwise throttles or suspends them, and the song stutters or stops.
                .background_throttling(BackgroundThrottlingPolicy::Disabled)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running JStudio");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Real templates, a throwaway songs folder and an in-memory database.
    fn setup() -> Ide {
        static N: AtomicUsize = AtomicUsize::new(0);
        let mut paths = Paths::from_crate();
        paths.songs = std::env::temp_dir().join(format!("strudel-ide-lib-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&paths.songs);
        std::fs::create_dir_all(&paths.songs).unwrap();
        let db = rusqlite::Connection::open_in_memory().unwrap();
        store::migrate(&db).unwrap();
        Ide { paths, db: Mutex::new(db) }
    }

    fn js_files(paths: &Paths) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(&paths.songs).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        v.sort();
        v
    }

    #[test]
    fn list_orders_opened_songs_newest_first_then_by_name() {
        let ide = setup();
        for n in ["a", "b", "c", "d"] {
            songs::create(&ide.paths.songs, n, "x").unwrap();
        }
        for (n, at) in [("c", "2026-11-13T10:00:00.000Z"), ("b", "2026-11-13T11:00:00.000Z")] {
            store::mark_opened(&ide.db(), &format!("{n}.js")).unwrap();
            ide.db().execute("UPDATE songs SET opened_at = ?1 WHERE path = ?2", [at, &format!("{n}.js")]).unwrap();
        }
        let names: Vec<String> = list_songs_in(&ide).unwrap().songs.into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["b", "c", "a", "d"]);
    }

    #[test]
    fn open_returns_a_draft_only_when_it_differs_from_the_file() {
        let ide = setup();
        songs::create(&ide.paths.songs, "a", "saved").unwrap();
        assert_eq!(open_song_in(&ide, "a".into()).unwrap().draft, None);
        store::set_draft(&ide.db(), "a.js", Some("saved")).unwrap();
        assert_eq!(open_song_in(&ide, "a".into()).unwrap().draft, None);
        store::set_draft(&ide.db(), "a.js", Some("edited")).unwrap();
        let opened = open_song_in(&ide, "a".into()).unwrap();
        assert_eq!((opened.code.as_str(), opened.draft.as_deref()), ("saved", Some("edited")));
        assert!(store::opened(&ide.db()).unwrap().contains_key("a.js"));
        assert!(open_song_in(&ide, "../a".into()).is_err());
    }

    #[test]
    fn save_writes_the_file_and_a_version_and_names_the_file_when_the_version_fails() {
        let ide = setup();
        songs::create(&ide.paths.songs, "a", "old").unwrap();
        store::set_draft(&ide.db(), "a.js", Some("draft")).unwrap();
        save_song_in(&ide, "a", "new").unwrap();
        assert_eq!(songs::read(&ide.paths.songs, "a").unwrap(), "new");
        assert_eq!(store::draft(&ide.db(), "a.js").unwrap(), None);
        let versions: i64 = ide.db().query_row("SELECT COUNT(*) FROM versions", [], |r| r.get(0)).unwrap();
        assert_eq!(versions, 1);
        ide.db().execute_batch("DROP TABLE versions").unwrap();
        let err = save_song_in(&ide, "a", "newer").unwrap_err();
        assert!(err.starts_with("a.js saved, but its version was not recorded"), "{err}");
        assert!(save_song_in(&ide, "missing", "x").is_err());
    }

    #[test]
    fn create_writes_header_and_template_records_it_and_removes_the_file_when_the_database_fails() {
        let ide = setup();
        let song = create_song_in(&ide, "Night Bus", "house").unwrap();
        assert_eq!(song.name, "night-bus");
        assert!(song.code.starts_with("// @title Night Bus\n// @genre house\n"), "{}", song.code);
        assert!(store::opened(&ide.db()).unwrap().contains_key("night-bus.js"));
        assert!(create_song_in(&ide, "Night Bus", "polka").unwrap_err().contains("unknown genre"));
        assert_eq!(js_files(&ide.paths), ["night-bus.js"]);

        ide.db().execute_batch("DROP TABLE versions").unwrap();
        let err = create_song_in(&ide, "Second", "dnb").unwrap_err();
        assert!(err.starts_with("second.js was not created: database:"), "{err}");
        assert_eq!(js_files(&ide.paths), ["night-bus.js"], "the failed create must leave no file");
    }

    #[test]
    fn playback_rejects_a_song_name_that_could_leave_the_folder() {
        let ide = setup();
        let json = r#"{"song":"../x","startedAt":"x","endedAt":"y","latencyMs":200,"tickMs":25,"preloadBars":32,
            "preloadSounds":1,"preloadFailed":0,"preloadMs":1,"lateEvents":0,"maxLateMs":0,"loadDrops":0,
            "lateDrops":0,"lateLoads":0,"maxMainThreadGapMs":3,"frames":10,"slowFrames":0,"panelEdits":0,"maxEditDocMs":0,
            "maxEditApplyMs":0,"maxEditHeardMs":0,"keyNotes":0,"maxKeyLatencyMs":0}"#;
        let mut session: store::PlaybackSession = serde_json::from_str(json).unwrap();
        assert!(record_playback_in(&ide, &session).unwrap_err().contains("invalid song name"));
        let rows: i64 = ide.db().query_row("SELECT COUNT(*) FROM playback_sessions", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 0);
        session.song = Some("night-bus".into());
        record_playback_in(&ide, &session).unwrap();
        let rows: i64 = ide.db().query_row("SELECT COUNT(*) FROM playback_sessions", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 1);
    }

    #[test]
    fn a_poisoned_lock_is_recovered() {
        let ide = std::sync::Arc::new(setup());
        let held = ide.clone();
        assert!(std::thread::spawn(move || {
            let _guard = held.db();
            panic!("poison the lock");
        })
        .join()
        .is_err());
        assert!(ide.db.is_poisoned());
        let n: i64 = ide.db().query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    /// Runs `call` on another thread while this one holds the database lock, and waits (up to 5 s) for `done`
    /// to show that the file work finished although the lock was held. Then releases the lock and joins.
    fn file_work_finishes_while_locked<T: Send + 'static>(
        ide: &std::sync::Arc<Ide>,
        call: impl FnOnce(&Ide) -> T + Send + 'static,
        done: impl Fn() -> bool,
    ) -> T {
        let guard = ide.db();
        let worker = ide.clone();
        let handle = std::thread::spawn(move || call(&worker));
        let start = Instant::now();
        while !done() {
            assert!(start.elapsed().as_secs() < 5, "file work did not finish while the database lock was held");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        drop(guard);
        handle.join().unwrap()
    }

    #[test]
    fn saving_and_creating_do_their_file_work_without_the_database_lock() {
        let ide = std::sync::Arc::new(setup());
        songs::create(&ide.paths.songs, "a", "old").unwrap();
        let songs_dir = ide.paths.songs.clone();
        let check = songs_dir.clone();
        file_work_finishes_while_locked(&ide, |ide| save_song_in(ide, "a", "new").unwrap(), move || {
            std::fs::read_to_string(check.join("a.js")).unwrap() == "new"
        });
        let check = songs_dir.clone();
        let made = file_work_finishes_while_locked(&ide, |ide| create_song_in(ide, "Night Bus", "house").unwrap(), move || {
            check.join("night-bus.js").exists()
        });
        assert_eq!(made.name, "night-bus");
    }
}
