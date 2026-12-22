//! MIDI input for Keys: every MIDI input port is connected with midir 0.11 and its note-on
//! and note-off messages go to the main window as `midi-note` events. WKWebView has no Web MIDI, so this lives
//! in Rust.

use serde::Serialize;
use std::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct NoteEvent {
    pub on: bool,
    pub note: u8,
    pub velocity: u8,
}

/// A note-on or note-off on any channel; everything else (CC, clock, sysex) is ignored.
/// A note-on with velocity 0 is a note-off, as the MIDI spec says.
pub fn parse(bytes: &[u8]) -> Option<NoteEvent> {
    let (&status, data) = bytes.split_first()?;
    let (&note, rest) = data.split_first()?;
    let &velocity = rest.first()?;
    if note > 127 || velocity > 127 {
        return None;
    }
    match status & 0xf0 {
        0x90 if velocity > 0 => Some(NoteEvent { on: true, note, velocity }),
        0x90 | 0x80 => Some(NoteEvent { on: false, note, velocity: 0 }),
        _ => None,
    }
}

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct Inputs {
    /// Connected port names.
    pub ports: Vec<String>,
    /// Ports that could not be connected, one line each.
    pub errors: Vec<String>,
}

/// The open input connections. Connecting again replaces them, so a keyboard plugged in later is found.
#[derive(Default)]
pub struct MidiIn {
    connections: Mutex<Vec<midir::MidiInputConnection<()>>>,
    /// Every port name seen by the last connect, connected or not.
    seen: Mutex<Vec<String>>,
    /// CoreMIDI keeps its port list current through the run loop of the thread that made the process's first
    /// MIDI client, so `watching` makes this client on the main thread; the port list is read through it.
    probe: Option<Mutex<midir::MidiInput>>,
}

fn names(probe: &midir::MidiInput) -> Vec<String> {
    probe.ports().iter().map(|p| probe.port_name(p).unwrap_or_else(|_| "unnamed port".into())).collect()
}

impl MidiIn {
    /// Call on the main thread (see `probe`).
    pub fn watching() -> Self {
        MidiIn { probe: midir::MidiInput::new("strudel-ide").ok().map(Mutex::new), ..Default::default() }
    }

    /// Whether ports came or went since the last connect.
    pub fn changed(&self) -> bool {
        self.probe.as_ref().is_some_and(|p| *self.seen.lock().unwrap() != names(&p.lock().unwrap()))
    }

    pub fn connect_all(&self, on_note: impl Fn(NoteEvent) + Send + Clone + 'static) -> Result<Inputs, String> {
        let mut connections = self.connections.lock().unwrap();
        connections.clear(); // closes the old connections first
        let probe = midir::MidiInput::new("strudel-ide").map_err(|e| format!("MIDI: {e}"))?;
        let mut inputs = Inputs::default();
        for port in probe.ports() {
            let name = probe.port_name(&port).unwrap_or_else(|_| "unnamed port".into());
            let input = midir::MidiInput::new("strudel-ide").map_err(|e| format!("MIDI: {e}"))?;
            let send = on_note.clone();
            match input.connect(&port, "strudel-ide-keys", move |_, bytes, _| {
                if let Some(event) = parse(bytes) {
                    send(event)
                }
            }, ()) {
                Ok(connection) => {
                    connections.push(connection);
                    inputs.ports.push(name);
                }
                Err(e) => inputs.errors.push(format!("{name}: {e}")),
            }
        }
        *self.seen.lock().unwrap() = names(&probe);
        Ok(inputs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_note_on_and_off_on_any_channel() {
        assert_eq!(parse(&[0x90, 60, 100]), Some(NoteEvent { on: true, note: 60, velocity: 100 }));
        assert_eq!(parse(&[0x93, 48, 1]), Some(NoteEvent { on: true, note: 48, velocity: 1 }));
        assert_eq!(parse(&[0x80, 60, 64]), Some(NoteEvent { on: false, note: 60, velocity: 0 }));
        assert_eq!(parse(&[0x90, 60, 0]), Some(NoteEvent { on: false, note: 60, velocity: 0 }));
    }

    #[test]
    fn ignores_everything_else() {
        for bytes in [&[0xb0, 7, 100][..], &[0xf8], &[0x90, 60], &[], &[0x90, 200, 10], &[0xe0, 0, 64]] {
            assert_eq!(parse(bytes), None, "{bytes:?}");
        }
    }
}

/// Needs the IAC Driver online (Audio MIDI Setup → MIDI Studio → IAC Driver → "Device is online").
/// Run: cargo test --lib midi -- --ignored --test-threads 1 --nocapture
#[cfg(test)]
mod iac {
    use super::*;
    use std::sync::mpsc;
    use std::thread::sleep;
    use std::time::{Duration, Instant};

    fn iac_out() -> midir::MidiOutputConnection {
        let out = midir::MidiOutput::new("strudel-ide-test").unwrap();
        let port = out
            .ports()
            .into_iter()
            .find(|p| out.port_name(p).unwrap_or_default().contains("IAC"))
            .expect("IAC Driver is offline: Audio MIDI Setup → MIDI Studio → IAC Driver → \"Device is online\"");
        out.connect(&port, "strudel-ide-test-out").unwrap()
    }

    #[test]
    #[ignore]
    fn a_note_sent_to_iac_arrives_as_a_note_event() {
        let mut out = iac_out();
        let (tx, rx) = mpsc::channel();
        let midi = MidiIn::default();
        let inputs = midi.connect_all(move |e| {
            let _ = tx.send(e);
        })
        .unwrap();
        assert!(inputs.ports.iter().any(|p| p.contains("IAC")), "{inputs:?}");
        // warm up: CoreMIDI can take a moment before a new connection delivers
        for _ in 0..20 {
            out.send(&[0x90, 1, 1]).unwrap();
            if rx.recv_timeout(Duration::from_millis(100)).is_ok() {
                break;
            }
        }
        while rx.try_recv().is_ok() {}
        out.send(&[0x90, 60, 100]).unwrap();
        out.send(&[0x80, 60, 0]).unwrap();
        let got: Vec<NoteEvent> = (0..2).map(|_| rx.recv_timeout(Duration::from_secs(2)).expect("no note came back")).collect();
        assert_eq!(got, [NoteEvent { on: true, note: 60, velocity: 100 }, NoteEvent { on: false, note: 60, velocity: 0 }]);
    }

    /// The app running (`pnpm tauri dev`) with Night Bus open, its bass selected, REC armed and playing.
    /// Plays c2 eb2 g2 bb2 twice on the IAC Driver, one note per beat at 124 BPM; then press REC, wait for the
    /// bar line and press ⌘S. Passes when songs/night-bus.js has the take.
    #[test]
    #[ignore]
    fn notes_sent_over_iac_are_recorded_into_the_song_by_the_running_app() {
        let song = crate::Paths::from_crate().songs.join("night-bus.js");
        let has_take = || std::fs::read_to_string(&song).unwrap_or_default().contains("bassRec1");
        assert!(!has_take(), "{} already has a bassRec1: remove it first", song.display());
        let mut out = iac_out();
        let half_beat = Duration::from_secs_f64(30.0 / 124.0);
        for note in [36u8, 39, 43, 46, 36, 39, 43, 46] {
            out.send(&[0x90, note, 100]).unwrap();
            sleep(half_beat);
            out.send(&[0x80, note, 0]).unwrap();
            sleep(half_beat);
        }
        println!("sent 8 notes: press REC, wait for the bar line, then ⌘S");
        let deadline = Instant::now() + Duration::from_secs(90);
        while !has_take() {
            assert!(Instant::now() < deadline, "no bassRec1 in {} after 90 s", song.display());
            sleep(Duration::from_millis(500));
        }
    }
}
