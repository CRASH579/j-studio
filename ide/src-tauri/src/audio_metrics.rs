//! Loudness measurements for rendered audio (EBU R128 via the `ebur128` crate).

use ebur128::{EbuR128, Mode};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Loudness {
    /// Integrated loudness in LUFS; `f64::NEG_INFINITY` for silence.
    pub integrated_lufs: f64,
    /// Highest true peak across channels, in dBTP.
    pub true_peak_dbtp: f64,
    /// Samples whose magnitude is above 1.0 (full scale).
    pub clipped_samples: usize,
}

/// Measures interleaved float samples.
pub fn measure(interleaved: &[f32], channels: u32, sample_rate: u32) -> Result<Loudness, ebur128::Error> {
    let mut meter = EbuR128::new(channels, sample_rate, Mode::I | Mode::TRUE_PEAK)?;
    meter.add_frames_f32(interleaved)?;
    let mut peak: f64 = 0.0;
    for channel in 0..channels {
        peak = peak.max(meter.true_peak(channel)?);
    }
    Ok(Loudness {
        integrated_lufs: meter.loudness_global()?,
        true_peak_dbtp: 20.0 * peak.log10(),
        clipped_samples: interleaved.iter().filter(|s| s.abs() > 1.0).count(),
    })
}

/// Reads a 32-bit float WAV (the format ide/src/wav.js writes) and measures it.
pub fn measure_wav(path: &Path) -> Result<Loudness, String> {
    let fail = |e: &dyn std::fmt::Debug| format!("{}: {e:?}", path.display());
    let mut reader = hound::WavReader::open(path).map_err(|e| fail(&e))?;
    let spec = reader.spec();
    if spec.sample_format != hound::SampleFormat::Float || spec.bits_per_sample != 32 {
        return Err(format!("{}: expected a 32-bit float WAV", path.display()));
    }
    let samples: Vec<f32> = reader.samples::<f32>().collect::<Result<_, _>>().map_err(|e| fail(&e))?;
    measure(&samples, spec.channels as u32, spec.sample_rate).map_err(|e| fail(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stereo_sine(freq: f32, amplitude: f32, seconds: f32, rate: u32) -> Vec<f32> {
        let frames = (seconds * rate as f32) as usize;
        (0..frames)
            .flat_map(|i| {
                let s = amplitude * (2.0 * std::f32::consts::PI * freq * i as f32 / rate as f32).sin();
                [s, s]
            })
            .collect()
    }

    // Same byte layout as ide/src/wav.js encodeWavFloat32: 18-byte fmt chunk, format 3, data at byte 46.
    fn js_layout_wav(interleaved: &[f32], channels: u16, rate: u32) -> Vec<u8> {
        let data_bytes = (interleaved.len() * 4) as u32;
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(38 + data_bytes).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&18u32.to_le_bytes());
        out.extend_from_slice(&3u16.to_le_bytes());
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        out.extend_from_slice(&(rate * channels as u32 * 4).to_le_bytes());
        out.extend_from_slice(&(channels * 4).to_le_bytes());
        out.extend_from_slice(&32u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data_bytes.to_le_bytes());
        for s in interleaved {
            out.extend_from_slice(&s.to_le_bytes());
        }
        out
    }

    #[test]
    fn sine_at_minus_20_dbfs_reads_minus_20_lufs() {
        // BS.1770 calibration: a 1 kHz sine at 0 dBFS in both stereo channels reads 0 LUFS.
        let m = measure(&stereo_sine(1000.0, 0.1, 5.0, 48000), 2, 48000).unwrap();
        assert!((m.integrated_lufs + 20.0).abs() < 0.1, "got {}", m.integrated_lufs);
        assert!((m.true_peak_dbtp + 20.0).abs() < 0.1, "got {}", m.true_peak_dbtp);
        assert_eq!(m.clipped_samples, 0);
    }

    #[test]
    fn half_amplitude_reads_6_db_quieter() {
        let loud = measure(&stereo_sine(1000.0, 0.1, 5.0, 48000), 2, 48000).unwrap();
        let quiet = measure(&stereo_sine(1000.0, 0.05, 5.0, 48000), 2, 48000).unwrap();
        assert!((loud.integrated_lufs - quiet.integrated_lufs - 6.02).abs() < 0.1);
    }

    #[test]
    fn counts_samples_above_full_scale() {
        let m = measure(&stereo_sine(1000.0, 1.1, 1.0, 48000), 2, 48000).unwrap();
        assert!(m.clipped_samples > 0);
        assert!(m.true_peak_dbtp > 0.0);
    }

    #[test]
    fn silence_reads_negative_infinity() {
        let m = measure(&vec![0.0; 96_000], 2, 48000).unwrap();
        assert_eq!(m.integrated_lufs, f64::NEG_INFINITY);
    }

    #[test]
    fn reads_wavs_written_in_the_js_layout() {
        let path = std::env::temp_dir().join("strudel-ide-js-layout.wav");
        std::fs::write(&path, js_layout_wav(&stereo_sine(1000.0, 0.1, 5.0, 48000), 2, 48000)).unwrap();
        let m = measure_wav(&path).unwrap();
        assert!((m.integrated_lufs + 20.0).abs() < 0.1, "got {}", m.integrated_lufs);
    }
}
