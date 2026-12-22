# JStudio

A macOS music workstation built around [Strudel](https://codeberg.org/uzu/strudel). Each song is a JavaScript file. Click a drum step or move a note in the piano roll and watch the corresponding line change in the editor. Both kinds of edits share one undo history.

## Start developing

On macOS, install Xcode Command Line Tools (`xcode-select --install`), [Git](https://git-scm.com/downloads/mac) 2.49 or newer, [Rust with Cargo](https://rustup.rs/), [Node.js](https://nodejs.org/) 22 and [pnpm](https://pnpm.io/installation) 10.

```sh
git clone https://github.com/CRASH579/j-studio.git
cd j-studio
make dev
```

`make dev` downloads the [pinned Strudel revision](strudel.rev), installs the locked dependencies, builds the sound control reference and opens JStudio. The first launch also compiles the Rust app. Run the same command for your next session. Use **Ctrl+C** in the terminal to stop development.

For a quick look without the toolchain, open [ide/mock.html](ide/mock.html) in a browser after cloning.

![Night Bus in Code view, with six tracks and the bass piano roll open](screenshots/code.png)

<a href="screenshots/session.png"><img src="screenshots/session.png" width="49%" alt="Session view with clips grouped by song section and a mixer"></a>
<a href="screenshots/arrangement.png"><img src="screenshots/arrangement.png" width="49%" alt="Arrangement view with a 64-bar timeline and the kick drum step sequencer"></a>

*Night Bus in Code, Session and Arrangement.* The screenshots show the HTML prototype, which simulates playback. Session, Arrangement, the mixer and suggested edits are prototype features.

## Play your first loop

1. Choose **house** in the genre picker and name the song **Green Line**. The picker opens on first launch or with **⌘N**.
2. Click step **8** in the **kick** row. The editor expands `bd*4` into a 16-step pattern with the extra hit.
3. Press **Space** outside the editor to play. Try changing the bass line in the editor and press **⌘Enter** to hear the change. Press **⌘.** to stop.
4. Press **⌘S** to save, then **⌘O** to reopen the song. The edited pattern is in `songs/green-line.js`.

For live input, select a melodic track and arm **Keys** with **⇧⌘K**. With focus outside the editor, play notes on **A W S E D F T G Y H U J K** or use a MIDI keyboard. **F9** toggles recording.

## How it works

- [The editor](ide/src/engine.js) applies panel edits immediately. [Change mapping](ide/src/applied.js) keeps unfinished typing out of the playing loop until you run it.
- [The pattern model](ide/src/model.js) locates editable expressions. [Panel edits](ide/src/edits.js) update those ranges in the source. Computed values stay read-only when a control cannot safely rewrite them.
- [The Tauri backend](ide/src-tauri/src/lib.rs) stores songs in `songs/` and drafts, versions and playback measurements in `ide/data/ide.sqlite`. Both locations are relative to the source checkout at build time and ignored by Git.

Songs run as JavaScript. Only open and run code you trust. The [default sound banks](ide/src/sounds.js) fetch samples over the network.

## Development checks

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `make setup` | Prepare the dependencies without launching JStudio. |
| `make check` | Run setup, the JavaScript suite, the production frontend build and the Rust suite. |
| `pnpm --dir ide test` | Rerun just the editor and engine tests. |
| `cd ide/src-tauri && cargo test --locked` | Rerun just the native tests. Two MIDI port tests are skipped by default. |

The editor and audio engine share packages from `strudel/`. Setup leaves an edited or mismatched checkout alone. Move that directory aside and run `make setup` to get the pinned version again. If port 5173 is busy, stop the other development server before starting JStudio.

## License

[AGPL-3.0-or-later](LICENSE). JStudio uses Strudel’s editor and audio engine. Adapted Strudel code is credited in the source files.
