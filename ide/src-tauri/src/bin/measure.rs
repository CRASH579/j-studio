//! M0 parity check: compares the loudness of the same tunes rendered by two engines.
//! Usage: measure <reference_dir> <candidate_dir> [tolerance_lu]

use std::{collections::BTreeSet, path::Path, process::ExitCode};
use strudel_ide_lib::audio_metrics::measure_wav;

#[derive(Debug, PartialEq)]
enum Status {
    Pass,
    Fail(String),
    Skip(String),
}

fn judge(reference: Result<f64, String>, candidate: Result<f64, String>, tolerance: f64) -> Status {
    match (reference, candidate) {
        (Err(e), _) => Status::Skip(format!("reference unusable: {e}")),
        (Ok(r), _) if r == f64::NEG_INFINITY => Status::Skip("silent in reference engine".into()),
        (Ok(_), Err(e)) => Status::Fail(e),
        (Ok(_), Ok(c)) if c == f64::NEG_INFINITY => Status::Fail("silent in candidate engine".into()),
        (Ok(r), Ok(c)) if (r - c).abs() <= tolerance => Status::Pass,
        (Ok(r), Ok(c)) => Status::Fail(format!("{:+.2} LU", c - r)),
    }
}

/// A run succeeds only if nothing failed and at least one tune was actually compared.
fn run_succeeded(failed: usize, compared: usize) -> bool {
    failed == 0 && compared > 0
}

fn wav_names(dir: &Path) -> BTreeSet<String> {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok()?.path().file_name()?.to_str()?.strip_suffix(".wav").map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: measure <reference_dir> <candidate_dir> [tolerance_lu]");
        return ExitCode::from(2);
    }
    let (reference_dir, candidate_dir) = (Path::new(&args[1]), Path::new(&args[2]));
    let tolerance: f64 = match args.get(3).map(|t| t.parse()) {
        None => 0.5,
        Some(Ok(t)) => t,
        Some(Err(_)) => {
            eprintln!("tolerance must be a number");
            return ExitCode::from(2);
        }
    };
    let names = wav_names(reference_dir);
    if names.is_empty() {
        eprintln!("no .wav files in {}", reference_dir.display());
        return ExitCode::from(2);
    }

    let lufs = |dir: &Path, name: &str| measure_wav(&dir.join(format!("{name}.wav"))).map(|m| m.integrated_lufs);
    let show = |v: &Result<f64, String>| v.as_ref().map(|x| format!("{x:.2}")).unwrap_or_else(|_| "-".into());
    let (mut failed, mut skipped) = (0, 0);
    println!("{:<24} {:>9} {:>9}  status", "tune", "ref LUFS", "cand LUFS");
    for name in &names {
        let (r, c) = (lufs(reference_dir, name), lufs(candidate_dir, name));
        let (r_text, c_text) = (show(&r), show(&c));
        let status = judge(r, c, tolerance);
        match status {
            Status::Fail(_) => failed += 1,
            Status::Skip(_) => skipped += 1,
            Status::Pass => {}
        }
        println!("{name:<24} {r_text:>9} {c_text:>9}  {status:?}");
    }
    let total = names.len();
    let compared = total - skipped;
    println!("{failed} failed, {skipped} skipped, {compared} compared of {total} (tolerance {tolerance} LU)");
    if run_succeeded(failed, compared) { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn within_tolerance_passes() {
        assert_eq!(judge(Ok(-14.0), Ok(-14.4), 0.5), Status::Pass);
    }

    #[test]
    fn outside_tolerance_fails_with_the_difference() {
        assert_eq!(judge(Ok(-14.0), Ok(-15.0), 0.5), Status::Fail("-1.00 LU".into()));
    }

    #[test]
    fn missing_candidate_fails() {
        assert!(matches!(judge(Ok(-14.0), Err("missing".into()), 0.5), Status::Fail(_)));
    }

    #[test]
    fn silent_candidate_fails() {
        assert_eq!(judge(Ok(-14.0), Ok(f64::NEG_INFINITY), 0.5), Status::Fail("silent in candidate engine".into()));
    }

    #[test]
    fn unusable_reference_is_skipped() {
        assert!(matches!(judge(Err("no file".into()), Ok(-14.0), 0.5), Status::Skip(_)));
    }

    #[test]
    fn failures_fail_the_run() {
        assert!(!run_succeeded(1, 5));
    }

    #[test]
    fn comparing_nothing_fails_the_run() {
        assert!(!run_succeeded(0, 0));
    }

    #[test]
    fn clean_comparison_passes_the_run() {
        assert!(run_succeeded(0, 3));
    }

    #[test]
    fn silent_reference_is_skipped() {
        assert!(matches!(judge(Ok(f64::NEG_INFINITY), Ok(f64::NEG_INFINITY), 0.5), Status::Skip(_)));
    }
}
