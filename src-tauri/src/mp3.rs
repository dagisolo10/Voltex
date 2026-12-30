use std::mem::MaybeUninit;

use mp3lame_encoder::{Bitrate, Builder, FlushNoGap, InterleavedPcm, MonoPcm};

fn wav_pcm(wav: &[u8]) -> Result<(u32, u8, Vec<i16>), String> {
    if wav.len() < 44 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return Err("Generated audio is not a valid WAV file.".to_string());
    }
    let mut offset = 12usize;
    let mut format: Option<[u8; 16]> = None;
    let mut data: Option<&[u8]> = None;
    while offset.checked_add(8) <= Some(wav.len()) {
        let size = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let start = offset + 8;
        let end = start.checked_add(size).ok_or("Invalid WAV chunk size.")?;
        if end > wav.len() {
            return Err("Invalid WAV chunk size.".to_string());
        }
        match &wav[offset..offset + 4] {
            b"fmt " if size >= 16 => format = Some(wav[start..start + 16].try_into().unwrap()),
            b"data" => data = Some(&wav[start..end]),
            _ => {}
        }
        offset = end + (size % 2);
    }
    let fmt = format.ok_or("WAV has no format header.")?;
    let bytes = data.ok_or("WAV has no audio data.")?;
    if fmt[0..2] != [1, 0] || fmt[14..16] != [16, 0] {
        return Err("Only 16-bit PCM WAV audio can be exported as MP3.".to_string());
    }
    let rate = u32::from_le_bytes(fmt[4..8].try_into().unwrap());
    let channels = u16::from_le_bytes(fmt[2..4].try_into().unwrap()) as u8;
    if rate == 0 || channels == 0 || channels > 2 || bytes.len() % 2 != 0 {
        return Err("Unsupported WAV audio format.".to_string());
    }
    let samples: Vec<i16> = bytes
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]))
        .collect();
    Ok((rate, channels, samples))
}

#[cfg(test)]
pub fn encode_mp3(wav: &[u8]) -> Result<Vec<u8>, String> {
    encode_mp3_with_progress(wav, |_| {})
}

pub fn encode_mp3_with_progress(
    wav: &[u8],
    mut progress: impl FnMut(u8),
) -> Result<Vec<u8>, String> {
    let (rate, channels, samples) = wav_pcm(wav)?;
    let encoder = Builder::new()
        .ok_or("Could not initialize MP3 encoder.")?
        .with_sample_rate(rate)
        .map_err(|e| format!("MP3 sample rate error: {e}"))?
        .with_num_channels(channels)
        .map_err(|e| format!("MP3 channel error: {e}"))?
        .with_brate(Bitrate::Kbps128)
        .map_err(|e| format!("MP3 bitrate error: {e}"))?
        .build()
        .map_err(|e| format!("Could not build MP3 encoder: {e}"))?;
    let mut encoder = encoder;
    let mut out = Vec::new();
    let mut buf = vec![MaybeUninit::<u8>::uninit(); 8192];
    let frame_size = 1152 * channels as usize;
    let total_chunks = samples.chunks(frame_size).len().max(1);
    let mut last_pct = 0u8;
    for (idx, chunk) in samples.chunks(frame_size).enumerate() {
        let pct = ((idx * 100) / total_chunks) as u8;
        if pct >= last_pct + 5 {
            last_pct = pct;
            progress(pct);
        }
        let written = if channels == 1 {
            encoder
                .encode(MonoPcm(chunk), &mut buf)
                .map_err(|e| format!("MP3 encoding failed: {e}"))?
        } else {
            encoder
                .encode(InterleavedPcm(chunk), &mut buf)
                .map_err(|e| format!("MP3 encoding failed: {e}"))?
        };
        out.extend(buf[..written].iter().map(|b| unsafe { b.assume_init() }));
    }
    let flushed = encoder
        .flush::<FlushNoGap>(&mut buf)
        .map_err(|e| format!("MP3 encoding failed: {e}"))?;
    out.extend(buf[..flushed].iter().map(|b| unsafe { b.assume_init() }));
    progress(100);
    if out.is_empty() {
        return Err("MP3 encoder produced no audio.".to_string());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_silent_pcm_wav_to_mp3() {
        let mut wav = Vec::new();
        let sample_rate = 22050u32;
        let frames = 2205usize;
        let data_len = frames * 2;
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_len as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        let mut fmt = [0u8; 16];
        fmt[0..2].copy_from_slice(&1u16.to_le_bytes());
        fmt[2..4].copy_from_slice(&1u16.to_le_bytes());
        fmt[4..8].copy_from_slice(&sample_rate.to_le_bytes());
        fmt[12..14].copy_from_slice(&2u16.to_le_bytes());
        fmt[14..16].copy_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(&fmt);
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(data_len as u32).to_le_bytes());
        wav.resize(wav.len() + data_len, 0);
        let mp3 = encode_mp3(&wav).expect("mp3");
        assert!(mp3.starts_with(b"ID3") || mp3[0] == 0xFF);
        assert!(mp3.len() > 100);
    }
}
