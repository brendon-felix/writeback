//! Decodes text files in Unicode and legacy encodings, and writes them back unchanged.
use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
use encoding_rs::{Encoding, GB18030, GBK, ISO_2022_JP, UTF_16BE, UTF_16LE, UTF_8};
use std::{fs, io::Read, path::Path};

const PREFIX: usize = 8 * 1024;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Format {
    pub encoding: &'static Encoding,
    /// Only for UTF-16. A UTF-8 byte order mark stays in the text.
    bom: bool,
}

const UTF8: Format = Format {
    encoding: UTF_8,
    bom: false,
};

/// Binary data can decode in a legacy encoding, but rarely without control characters.
fn printable(text: &str) -> bool {
    text.chars().all(|c| {
        !c.is_control()
            || matches!(
                c,
                '\t' | '\n' | '\r' | '\u{8}' | '\u{c}' | '\u{1a}' | '\u{1b}'
            )
    })
}

/// UTF-16 without a byte order mark: mostly ASCII, so zeros fill one side of each pair.
fn bare_utf16(bytes: &[u8]) -> Option<&'static Encoding> {
    let pairs = bytes.len() / 2;
    let zeros = |side: usize| bytes.chunks_exact(2).filter(|pair| pair[side] == 0).count();
    let (high, low) = (zeros(0), zeros(1));
    if pairs < 2 {
        None
    } else if high == 0 && low * 2 > pairs {
        Some(UTF_16LE)
    } else if low == 0 && high * 2 > pairs {
        Some(UTF_16BE)
    } else {
        None
    }
}

fn utf16(bytes: &[u8]) -> Option<Format> {
    let (encoding, bom) = match bytes {
        [0xff, 0xfe, ..] => (UTF_16LE, true),
        [0xfe, 0xff, ..] => (UTF_16BE, true),
        _ => (bare_utf16(bytes)?, false),
    };
    Some(Format { encoding, bom })
}

/// Decodes only if encoding the text again gives the same bytes.
pub fn decode_as(bytes: &[u8], format: Format) -> Option<String> {
    let body = if format.bom { bytes.get(2..)? } else { bytes };
    let text = format
        .encoding
        .decode_without_bom_handling_and_without_replacement(body)?
        .into_owned();
    (!text.contains('\0') && encode(&text, format).is_ok_and(|again| again == bytes))
        .then_some(text)
}

pub fn decode(bytes: &[u8]) -> Option<(String, Format)> {
    // ISO-2022-JP is all ASCII bytes. Terminal logs use other escapes, but not these.
    let japanese = bytes
        .windows(3)
        .any(|part| matches!(part, b"\x1b$B" | b"\x1b$@"));
    if japanese {
        let format = Format {
            encoding: ISO_2022_JP,
            bom: false,
        };
        if let Some(text) = decode_as(bytes, format) {
            return Some((text, format));
        }
    }
    if !bytes.contains(&0) {
        if let Ok(text) = std::str::from_utf8(bytes) {
            return Some((text.to_owned(), UTF8));
        }
    }
    if let Some(format) = utf16(bytes) {
        return decode_as(bytes, format)
            .filter(|text| printable(text))
            .map(|text| (text, format));
    }
    if bytes.contains(&0) || cut_short(bytes) {
        return None;
    }
    let mut detector = EncodingDetector::new(Iso2022JpDetection::Deny);
    detector.feed(bytes, true);
    let guess = detector.guess(None, Utf8Detection::Deny);
    // GB18030 extends GBK, which is all the detector reports.
    [Some(guess), (guess == GBK).then_some(GB18030)]
        .into_iter()
        .flatten()
        .find_map(|encoding| {
            let format = Format {
                encoding,
                bom: false,
            };
            decode_as(bytes, format)
                .filter(|text| printable(text))
                .map(|text| (text, format))
        })
}

/// UTF-8 that stops inside a character, as when another program is still writing it.
fn cut_short(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes)
        .is_err_and(|error| error.error_len().is_none() && !bytes[..error.valid_up_to()].is_ascii())
}

pub fn encode(text: &str, format: Format) -> Result<Vec<u8>, String> {
    let encoding = format.encoding;
    if encoding == UTF_16LE || encoding == UTF_16BE {
        let mark = format.bom.then_some(0xfeff);
        return Ok(mark
            .into_iter()
            .chain(text.encode_utf16())
            .flat_map(|unit| {
                if encoding == UTF_16LE {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                }
            })
            .collect());
    }
    let (bytes, _, unmappable) = encoding.encode(text);
    if unmappable {
        return Err(format!(
            "This file uses the {} encoding, which cannot store some of the characters you added. Remove them to save.",
            encoding.name()
        ));
    }
    Ok(bytes.into_owned())
}

/// Reading a cloud placeholder would download it.
fn downloaded(metadata: &fs::Metadata) -> bool {
    #[cfg(target_os = "macos")]
    {
        const SF_DATALESS: u32 = 0x4000_0000;
        use std::os::macos::fs::MetadataExt;
        metadata.st_flags() & SF_DATALESS == 0
    }
    #[cfg(windows)]
    {
        const OFFLINE_OR_RECALL: u32 = 0x1000 | 0x4_0000 | 0x40_0000;
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & OFFLINE_OR_RECALL == 0
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = metadata;
        true
    }
}

/// Whether a regular file holds text, whatever its name. Most binaries are ruled out by their start.
pub fn is_text_file(path: &Path, metadata: &fs::Metadata, max_bytes: u64) -> bool {
    if !metadata.is_file() || metadata.len() > max_bytes || !downloaded(metadata) {
        return false;
    }
    if metadata.len() == 0 {
        return true;
    }
    let read = || -> std::io::Result<Option<Vec<u8>>> {
        let mut file = fs::File::open(path)?;
        let mut bytes = Vec::new();
        file.by_ref().take(PREFIX as u64).read_to_end(&mut bytes)?;
        if bytes.contains(&0) && utf16(&bytes).is_none() {
            return Ok(None);
        }
        file.take(max_bytes + 1 - bytes.len() as u64)
            .read_to_end(&mut bytes)?;
        Ok(Some(bytes))
    };
    read().ok().flatten().is_some_and(|bytes| {
        bytes.len() as u64 <= max_bytes
            && (decode(&bytes).is_some_and(|(text, _)| text.len() as u64 <= max_bytes)
                || !bytes.contains(&0) && cut_short(&bytes))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn common_encodings_are_detected_and_round_trip() {
        let cases = [
            (
                "windows-1252",
                "Le café était fermé, mais la crêperie à côté était déjà ouverte.\r\n",
            ),
            (
                "windows-1251",
                "Съешь же ещё этих мягких французских булок, да выпей чаю.\n",
            ),
            (
                "KOI8-U",
                "Съешь же ещё этих мягких французских булок, да выпей чаю.\n",
            ),
            (
                "Shift_JIS",
                "これは日本語のテキストファイルです。文字コードを判定します。\n",
            ),
            (
                "EUC-JP",
                "これは日本語のテキストファイルです。文字コードを判定します。\n",
            ),
            ("ISO-2022-JP", "これは日本語のテキストファイルです。\n"),
            (
                "EUC-KR",
                "이것은 한국어 텍스트 파일입니다. 인코딩을 감지합니다.\n",
            ),
            ("GBK", "这是一个中文文本文件，用来检测字符编码是否正确。\n"),
            ("Big5", "這是一個中文文字檔案，用來檢測字元編碼是否正確。\n"),
        ];
        for (label, text) in cases {
            let encoding = Encoding::for_label(label.as_bytes()).unwrap();
            let bytes = encoding.encode(text).0.into_owned();
            let (decoded, format) = decode(&bytes).unwrap_or_else(|| panic!("{label}"));
            assert_eq!(decoded, text, "{label} read as {}", format.encoding.name());
            assert_eq!(encode(&decoded, format).unwrap(), bytes, "{label}");
        }
        for encoding in [UTF_16LE, UTF_16BE] {
            for bom in [true, false] {
                let format = Format { encoding, bom };
                let bytes = encode("Name=Zoë 🎉\r\nPath=C:\\Temp\r\n", format).unwrap();
                let (text, found) = decode(&bytes).unwrap();
                assert_eq!(
                    (text.as_str(), found),
                    ("Name=Zoë 🎉\r\nPath=C:\\Temp\r\n", format)
                );
            }
        }
        assert_eq!(
            decode("\u{feff}naïve".as_bytes()).unwrap().0,
            "\u{feff}naïve"
        );
    }

    #[test]
    fn binary_data_and_unstorable_characters_are_refused() {
        for bytes in [
            &b"\x00\x9f"[..],
            b"\x7fELF\x02\x01\x01\x00\x00\x00",
            b"\x00\xff\xf0binary fixture",
            b"\x1f\x8b\x08\x08\x01\x02\xfe\xc3\x07\x91",
        ] {
            assert!(decode(bytes).is_none(), "{bytes:?}");
        }
        let (_, format) = decode(b"Le caf\xe9 est ferm\xe9.").unwrap();
        assert!(encode("Le café 🎉", format).is_err());
    }

    #[test]
    fn a_partly_written_character_keeps_a_file_classified_as_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("log.custom");
        let bytes = "é and é".as_bytes();
        fs::write(&path, &bytes[..bytes.len() - 1]).unwrap();
        assert!(is_text_file(&path, &fs::metadata(&path).unwrap(), 1024));
        assert!(!is_text_file(&path, &fs::metadata(&path).unwrap(), 2));
    }
}
