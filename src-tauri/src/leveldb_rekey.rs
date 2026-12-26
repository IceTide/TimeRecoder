use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

const LEVELDB_BLOCK_SIZE: usize = 32_768;
const LEVELDB_HEADER_SIZE: usize = 7;
const LEVELDB_TABLE_MAGIC: u64 = 0xdb47_7524_8b80_fb57;
const MAX_SNAPPY_BLOCK_BYTES: usize = 64 * 1024 * 1024;
const DB_NAME_KEY_PREFIX: [u8; 5] = [0x00, 0x00, 0x00, 0x00, 0xc9];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatabaseMapping {
    pub origin: String,
    pub db_name: String,
    pub db_id_bytes: Vec<u8>,
    pub seq: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LevelDbInspection {
    pub databases: Vec<DatabaseMapping>,
    pub max_seq: u64,
    pub log_number: u64,
    pub next_file_number: u64,
    pub max_existing_file_number: u64,
}

impl LevelDbInspection {
    pub fn has_database(&self, db_name: &str) -> bool {
        self.databases.iter().any(|d| d.db_name == db_name)
    }

    pub fn has_orphan_legacy_db(&self, target_origin_prefix: &str, db_name: &str) -> bool {
        let target_origin = format!("{target_origin_prefix}@1");
        let target_entry = self
            .databases
            .iter()
            .find(|d| d.origin == target_origin && d.db_name == db_name);
        self.databases.iter().any(|d| {
            d.origin != target_origin
                && d.db_name == db_name
                && target_entry
                    .map(|t| t.db_id_bytes != d.db_id_bytes)
                    .unwrap_or(true)
        })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RekeyResult {
    pub remapped_dbs: Vec<String>,
    pub target_already_present: bool,
    pub had_any_database: bool,
    pub had_timerecoder_db: bool,
    pub written_log_file: Option<String>,
}

fn push_varint64(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(((v as u8) & 0x7f) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn read_varint64(data: &[u8], pos: &mut usize) -> Option<u64> {
    let mut result: u64 = 0;
    let mut shift: u32 = 0;
    while *pos < data.len() && shift <= 63 {
        let byte = data[*pos];
        *pos += 1;
        result |= ((byte & 0x7f) as u64) << shift;
        if byte & 0x80 == 0 {
            return Some(result);
        }
        shift += 7;
    }
    None
}

fn read_len_prefixed_slice<'a>(data: &'a [u8], pos: &mut usize) -> Option<&'a [u8]> {
    let len = read_varint64(data, pos)? as usize;
    let end = pos.checked_add(len)?;
    if end > data.len() {
        return None;
    }
    let slice = &data[*pos..end];
    *pos = end;
    Some(slice)
}

fn encode_utf16be_with_len(out: &mut Vec<u8>, s: &str) {
    let units: Vec<u16> = s.encode_utf16().collect();
    push_varint64(out, units.len() as u64);
    for u in units {
        out.extend_from_slice(&u.to_be_bytes());
    }
}

fn decode_utf16be_with_len(data: &[u8], pos: &mut usize) -> Option<String> {
    let char_len = read_varint64(data, pos)? as usize;
    let byte_len = char_len.checked_mul(2)?;
    let end = pos.checked_add(byte_len)?;
    if end > data.len() {
        return None;
    }
    let mut units = Vec::with_capacity(char_len);
    for chunk in data[*pos..end].chunks_exact(2) {
        units.push(u16::from_be_bytes([chunk[0], chunk[1]]));
    }
    *pos = end;
    String::from_utf16(&units).ok()
}

pub fn encode_database_name_key(origin: &str, db_name: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(16 + (origin.len() + db_name.len()) * 2);
    out.extend_from_slice(&DB_NAME_KEY_PREFIX);
    encode_utf16be_with_len(&mut out, origin);
    encode_utf16be_with_len(&mut out, db_name);
    out
}

pub fn decode_database_name_key(key: &[u8]) -> Option<(String, String)> {
    if key.len() < DB_NAME_KEY_PREFIX.len() || &key[..5] != &DB_NAME_KEY_PREFIX {
        return None;
    }
    let mut pos = 5;
    let origin = decode_utf16be_with_len(key, &mut pos)?;
    let db_name = decode_utf16be_with_len(key, &mut pos)?;
    if pos != key.len() {
        return None;
    }
    Some((origin, db_name))
}

fn crc32c(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0x82f6_3b78;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn mask_crc(crc: u32) -> u32 {
    crc.rotate_right(15).wrapping_add(0xa282_ead8)
}

pub fn snappy_decompress(input: &[u8]) -> Result<Vec<u8>, String> {
    let mut pos = 0usize;
    let expected_len = read_varint64(input, &mut pos)
        .ok_or_else(|| "Snappy 头部长度无效".to_string())? as usize;
    if expected_len > MAX_SNAPPY_BLOCK_BYTES {
        return Err(format!("Snappy 解压长度异常：{expected_len}"));
    }
    let mut out = Vec::with_capacity(expected_len);

    while pos < input.len() {
        let tag = input[pos];
        pos += 1;
        match tag & 0x03 {
            0 => {
                // Literal
                let len_code = (tag >> 2) as usize;
                let lit_len = if len_code < 60 {
                    len_code + 1
                } else {
                    let extra_bytes = len_code - 59;
                    if pos + extra_bytes > input.len() {
                        return Err("Snappy 字面量长度截断".to_string());
                    }
                    let mut n = 0usize;
                    for i in 0..extra_bytes {
                        n |= (input[pos + i] as usize) << (i * 8);
                    }
                    pos += extra_bytes;
                    n + 1
                };
                let end = pos
                    .checked_add(lit_len)
                    .ok_or_else(|| "Snappy 字面量溢出".to_string())?;
                if end > input.len() {
                    return Err("Snappy 字面量越界".to_string());
                }
                out.extend_from_slice(&input[pos..end]);
                pos = end;
            }
            1 => {
                // Copy with 1-byte offset
                if pos >= input.len() {
                    return Err("Snappy copy-1 截断".to_string());
                }
                let length = (((tag >> 2) & 0x07) as usize) + 4;
                let offset = (((tag >> 5) as usize) << 8) | (input[pos] as usize);
                pos += 1;
                snappy_copy_from_output(&mut out, offset, length)?;
            }
            2 => {
                // Copy with 2-byte offset
                if pos + 2 > input.len() {
                    return Err("Snappy copy-2 截断".to_string());
                }
                let length = ((tag >> 2) as usize) + 1;
                let offset = u16::from_le_bytes([input[pos], input[pos + 1]]) as usize;
                pos += 2;
                snappy_copy_from_output(&mut out, offset, length)?;
            }
            3 => {
                // Copy with 4-byte offset
                if pos + 4 > input.len() {
                    return Err("Snappy copy-4 截断".to_string());
                }
                let length = ((tag >> 2) as usize) + 1;
                let offset = u32::from_le_bytes([
                    input[pos],
                    input[pos + 1],
                    input[pos + 2],
                    input[pos + 3],
                ]) as usize;
                pos += 4;
                snappy_copy_from_output(&mut out, offset, length)?;
            }
            _ => unreachable!(),
        }
        if out.len() > expected_len {
            return Err("Snappy 解压结果超出声明长度".to_string());
        }
    }

    if out.len() != expected_len {
        return Err(format!(
            "Snappy 解压长度不匹配：期望 {expected_len}，实际 {}",
            out.len()
        ));
    }
    Ok(out)
}

fn snappy_copy_from_output(out: &mut Vec<u8>, offset: usize, length: usize) -> Result<(), String> {
    if offset == 0 || offset > out.len() {
        return Err(format!("Snappy 复制偏移非法：offset={offset}, len={}", out.len()));
    }
    out.reserve(length);
    for _ in 0..length {
        let byte = out[out.len() - offset];
        out.push(byte);
    }
    Ok(())
}

fn read_log_records(data: &[u8]) -> Vec<Vec<u8>> {
    let mut records = Vec::new();
    let mut fragment_buf = Vec::new();
    let mut in_fragment = false;

    let mut block_start = 0usize;
    while block_start < data.len() {
        let block_end = (block_start + LEVELDB_BLOCK_SIZE).min(data.len());
        let mut pos = block_start;
        while pos + LEVELDB_HEADER_SIZE <= block_end {
            let crc = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]);
            let len = u16::from_le_bytes([data[pos + 4], data[pos + 5]]) as usize;
            let rec_type = data[pos + 6];
            if rec_type == 0 && len == 0 && crc == 0 {
                break;
            }
            let payload_start = pos + LEVELDB_HEADER_SIZE;
            let Some(payload_end) = payload_start.checked_add(len) else {
                break;
            };
            if payload_end > block_end {
                break;
            }
            let payload = &data[payload_start..payload_end];
            pos = payload_end;

            match rec_type {
                1 => {
                    // Full
                    fragment_buf.clear();
                    in_fragment = false;
                    records.push(payload.to_vec());
                }
                2 => {
                    // First
                    fragment_buf.clear();
                    fragment_buf.extend_from_slice(payload);
                    in_fragment = true;
                }
                3 => {
                    // Middle
                    if in_fragment {
                        fragment_buf.extend_from_slice(payload);
                    }
                }
                4 => {
                    // Last
                    if in_fragment {
                        fragment_buf.extend_from_slice(payload);
                        records.push(std::mem::take(&mut fragment_buf));
                        in_fragment = false;
                    }
                }
                _ => {
                    fragment_buf.clear();
                    in_fragment = false;
                    break;
                }
            }
        }
        block_start += LEVELDB_BLOCK_SIZE;
    }

    records
}

fn encode_log_record(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut remaining = payload;
    let mut is_first = true;
    let mut block_offset = 0usize;

    loop {
        let leftover = LEVELDB_BLOCK_SIZE - block_offset;
        if leftover < LEVELDB_HEADER_SIZE {
            out.resize(out.len() + leftover, 0);
            block_offset = 0;
        }
        let avail = LEVELDB_BLOCK_SIZE - block_offset - LEVELDB_HEADER_SIZE;
        let frag_len = remaining.len().min(avail);
        let is_last = frag_len == remaining.len();
        let rec_type: u8 = match (is_first, is_last) {
            (true, true) => 1,
            (true, false) => 2,
            (false, false) => 3,
            (false, true) => 4,
        };
        let frag = &remaining[..frag_len];
        let mut crc_input = Vec::with_capacity(1 + frag.len());
        crc_input.push(rec_type);
        crc_input.extend_from_slice(frag);
        let masked = mask_crc(crc32c(&crc_input));

        out.extend_from_slice(&masked.to_le_bytes());
        out.extend_from_slice(&(frag.len() as u16).to_le_bytes());
        out.push(rec_type);
        out.extend_from_slice(frag);

        block_offset += LEVELDB_HEADER_SIZE + frag_len;
        remaining = &remaining[frag_len..];
        is_first = false;
        if is_last {
            break;
        }
    }
    out
}

#[derive(Default)]
struct ManifestState {
    log_number: u64,
    prev_log_number: u64,
    next_file_number: u64,
    last_sequence: u64,
    live_tables: BTreeSet<u64>,
    parsed_any: bool,
}

fn parse_manifest(dir: &Path) -> ManifestState {
    let mut state = ManifestState::default();
    let Ok(current_raw) = fs::read_to_string(dir.join("CURRENT")) else {
        return state;
    };
    let manifest_name = current_raw.trim();
    if manifest_name.is_empty() {
        return state;
    }
    let Ok(bytes) = fs::read(dir.join(manifest_name)) else {
        return state;
    };

    let mut live_by_level: BTreeSet<(u64, u64)> = BTreeSet::new();
    for rec in read_log_records(&bytes) {
        let mut pos = 0usize;
        while pos < rec.len() {
            let Some(tag) = read_varint64(&rec, &mut pos) else {
                break;
            };
            match tag {
                1 => {
                    // kComparator
                    if read_len_prefixed_slice(&rec, &mut pos).is_none() {
                        break;
                    }
                }
                2 => {
                    // kLogNumber
                    let Some(n) = read_varint64(&rec, &mut pos) else {
                        break;
                    };
                    state.log_number = n;
                    state.parsed_any = true;
                }
                3 => {
                    // kNextFileNumber
                    let Some(n) = read_varint64(&rec, &mut pos) else {
                        break;
                    };
                    state.next_file_number = n;
                    state.parsed_any = true;
                }
                4 => {
                    // kLastSequence
                    let Some(n) = read_varint64(&rec, &mut pos) else {
                        break;
                    };
                    state.last_sequence = n;
                    state.parsed_any = true;
                }
                5 => {
                    // kCompactPointer: level + internal_key
                    if read_varint64(&rec, &mut pos).is_none()
                        || read_len_prefixed_slice(&rec, &mut pos).is_none()
                    {
                        break;
                    }
                }
                6 => {
                    // kDeletedFile: level + file_number
                    let Some(level) = read_varint64(&rec, &mut pos) else {
                        break;
                    };
                    let Some(fnum) = read_varint64(&rec, &mut pos) else {
                        break;
                    };
                    live_by_level.remove(&(level, fnum));
                    state.parsed_any = true;
                }
                7 => {
                    // kNewFile: level + file_number + file_size + smallest + largest
                    let Some(level) = read_varint64(&rec, &mut pos) else {
                        break;
                    };
                    let Some(fnum) = read_varint64(&rec, &mut pos) else {
                        break;
                    };
                    if read_varint64(&rec, &mut pos).is_none()
                        || read_len_prefixed_slice(&rec, &mut pos).is_none()
                        || read_len_prefixed_slice(&rec, &mut pos).is_none()
                    {
                        break;
                    }
                    live_by_level.insert((level, fnum));
                    state.parsed_any = true;
                }
                9 => {
                    // kPrevLogNumber
                    let Some(n) = read_varint64(&rec, &mut pos) else {
                        break;
                    };
                    state.prev_log_number = n;
                    state.parsed_any = true;
                }
                _ => break,
            }
        }
    }
    state.live_tables = live_by_level.into_iter().map(|(_, fnum)| fnum).collect();
    state
}

fn parse_numeric_prefix(name: &str, suffix: &str) -> Option<u64> {
    let stem = name.strip_suffix(suffix)?;
    if stem.is_empty() || !stem.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    stem.parse::<u64>().ok()
}

fn read_sstable_block(file_bytes: &[u8], offset: u64, size: u64) -> Option<Vec<u8>> {
    let off = usize::try_from(offset).ok()?;
    let sz = usize::try_from(size).ok()?;
    let end = off.checked_add(sz)?;
    if end + 5 > file_bytes.len() {
        return None;
    }
    let raw = &file_bytes[off..end];
    let compression = file_bytes[end];
    match compression {
        0 => Some(raw.to_vec()),
        1 => snappy_decompress(raw).ok(),
        _ => None,
    }
}

fn iter_sstable_block_entries<F: FnMut(&[u8], &[u8])>(block: &[u8], mut f: F) {
    if block.len() < 4 {
        return;
    }
    let num_restarts = u32::from_le_bytes([
        block[block.len() - 4],
        block[block.len() - 3],
        block[block.len() - 2],
        block[block.len() - 1],
    ]) as usize;
    let Some(restarts_bytes) = num_restarts.checked_mul(4).and_then(|n| n.checked_add(4)) else {
        return;
    };
    if restarts_bytes > block.len() {
        return;
    }
    let entries_end = block.len() - restarts_bytes;
    let mut pos = 0usize;
    let mut key = Vec::new();
    while pos < entries_end {
        let Some(shared) = read_varint64(block, &mut pos).and_then(|v| usize::try_from(v).ok()) else {
            break;
        };
        let Some(non_shared) = read_varint64(block, &mut pos).and_then(|v| usize::try_from(v).ok()) else {
            break;
        };
        let Some(val_len) = read_varint64(block, &mut pos).and_then(|v| usize::try_from(v).ok()) else {
            break;
        };
        if shared > key.len() {
            break;
        }
        let Some(key_end) = pos.checked_add(non_shared) else {
            break;
        };
        let Some(val_end) = key_end.checked_add(val_len) else {
            break;
        };
        if val_end > entries_end {
            break;
        }
        key.truncate(shared);
        key.extend_from_slice(&block[pos..key_end]);
        let val = &block[key_end..val_end];
        pos = val_end;
        f(&key, val);
    }
}

fn record_db_entry(
    map: &mut BTreeMap<(String, String), (u64, Option<Vec<u8>>)>,
    user_key: &[u8],
    seq: u64,
    value: Option<Vec<u8>>,
) {
    let Some((origin, db_name)) = decode_database_name_key(user_key) else {
        return;
    };
    let k = (origin, db_name);
    match map.get(&k) {
        Some((prev_seq, _)) if *prev_seq > seq => {}
        _ => {
            map.insert(k, (seq, value));
        }
    }
}

fn scan_sstable_file(
    path: &Path,
    db_map: &mut BTreeMap<(String, String), (u64, Option<Vec<u8>>)>,
    max_seq: &mut u64,
) {
    let Ok(bytes) = fs::read(path) else {
        return;
    };
    if bytes.len() < 48 {
        return;
    }
    let footer = &bytes[bytes.len() - 48..];
    let magic = u64::from_le_bytes([
        footer[40], footer[41], footer[42], footer[43],
        footer[44], footer[45], footer[46], footer[47],
    ]);
    if magic != LEVELDB_TABLE_MAGIC {
        return;
    }
    let mut fpos = 0usize;
    let footer_handles = &footer[..40];
    // Skip metaindex handle
    if read_varint64(footer_handles, &mut fpos).is_none()
        || read_varint64(footer_handles, &mut fpos).is_none()
    {
        return;
    }
    let Some(idx_off) = read_varint64(footer_handles, &mut fpos) else {
        return;
    };
    let Some(idx_sz) = read_varint64(footer_handles, &mut fpos) else {
        return;
    };
    let Some(index_block) = read_sstable_block(&bytes, idx_off, idx_sz) else {
        return;
    };

    let mut handles = Vec::new();
    iter_sstable_block_entries(&index_block, |_sep, handle_val| {
        let mut hpos = 0usize;
        if let (Some(off), Some(sz)) = (
            read_varint64(handle_val, &mut hpos),
            read_varint64(handle_val, &mut hpos),
        ) {
            handles.push((off, sz));
        }
    });

    for (off, sz) in handles {
        let Some(data_block) = read_sstable_block(&bytes, off, sz) else {
            continue;
        };
        iter_sstable_block_entries(&data_block, |ikey, val| {
            if ikey.len() < 8 {
                return;
            }
            let user_key = &ikey[..ikey.len() - 8];
            let tail = &ikey[ikey.len() - 8..];
            let tag = u64::from_le_bytes([
                tail[0], tail[1], tail[2], tail[3], tail[4], tail[5], tail[6], tail[7],
            ]);
            let seq = tag >> 8;
            let val_type = (tag & 0xff) as u8;
            if seq > *max_seq {
                *max_seq = seq;
            }
            match val_type {
                1 => record_db_entry(db_map, user_key, seq, Some(val.to_vec())),
                0 => record_db_entry(db_map, user_key, seq, None),
                _ => {}
            }
        });
    }
}

fn scan_wal_file(
    path: &Path,
    db_map: &mut BTreeMap<(String, String), (u64, Option<Vec<u8>>)>,
    max_seq: &mut u64,
) {
    let Ok(bytes) = fs::read(path) else {
        return;
    };
    for rec in read_log_records(&bytes) {
        if rec.len() < 12 {
            continue;
        }
        let base_seq = u64::from_le_bytes([
            rec[0], rec[1], rec[2], rec[3], rec[4], rec[5], rec[6], rec[7],
        ]);
        let count = u32::from_le_bytes([rec[8], rec[9], rec[10], rec[11]]);
        let mut pos = 12usize;
        for i in 0..count {
            if pos >= rec.len() {
                break;
            }
            let seq = base_seq.saturating_add(i as u64);
            if seq > *max_seq {
                *max_seq = seq;
            }
            let kind = rec[pos];
            pos += 1;
            match kind {
                1 => {
                    let Some(k) = read_len_prefixed_slice(&rec, &mut pos) else {
                        break;
                    };
                    let Some(v) = read_len_prefixed_slice(&rec, &mut pos) else {
                        break;
                    };
                    record_db_entry(db_map, k, seq, Some(v.to_vec()));
                }
                0 => {
                    let Some(k) = read_len_prefixed_slice(&rec, &mut pos) else {
                        break;
                    };
                    record_db_entry(db_map, k, seq, None);
                }
                _ => break,
            }
        }
    }
}

pub fn inspect_leveldb_dir(dir: &Path) -> Result<LevelDbInspection, String> {
    if !dir.is_dir() {
        return Err(format!("LevelDB 目录不存在：{}", dir.display()));
    }
    let manifest = parse_manifest(dir);
    let mut max_seq = manifest.last_sequence;
    let mut max_existing_file_number = 0u64;
    let mut all_table_files: BTreeMap<u64, std::path::PathBuf> = BTreeMap::new();
    let mut all_log_files: BTreeMap<u64, std::path::PathBuf> = BTreeMap::new();

    let entries = fs::read_dir(dir).map_err(|e| format!("读取 LevelDB 目录失败：{e}"))?;
    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if let Some(n) = parse_numeric_prefix(&name_str, ".ldb")
            .or_else(|| parse_numeric_prefix(&name_str, ".sst"))
        {
            max_existing_file_number = max_existing_file_number.max(n);
            all_table_files.insert(n, path);
        } else if let Some(n) = parse_numeric_prefix(&name_str, ".log") {
            max_existing_file_number = max_existing_file_number.max(n);
            all_log_files.insert(n, path);
        } else if let Some(rest) = name_str.strip_prefix("MANIFEST-") {
            if let Ok(n) = rest.parse::<u64>() {
                max_existing_file_number = max_existing_file_number.max(n);
            }
        }
    }

    let mut db_map: BTreeMap<(String, String), (u64, Option<Vec<u8>>)> = BTreeMap::new();

    // Scan live SSTables from MANIFEST (or all SSTables if MANIFEST was unreadable)
    if manifest.parsed_any {
        for fnum in &manifest.live_tables {
            if let Some(p) = all_table_files.get(fnum) {
                scan_sstable_file(p, &mut db_map, &mut max_seq);
            }
        }
    } else {
        for p in all_table_files.values() {
            scan_sstable_file(p, &mut db_map, &mut max_seq);
        }
    }

    // Scan active WAL files in ascending numeric order
    for (&fnum, p) in &all_log_files {
        let active = !manifest.parsed_any
            || fnum >= manifest.log_number
            || (manifest.prev_log_number > 0 && fnum == manifest.prev_log_number);
        if active {
            scan_wal_file(p, &mut db_map, &mut max_seq);
        }
    }

    let databases = db_map
        .into_iter()
        .filter_map(|((origin, db_name), (seq, val_opt))| {
            val_opt.map(|db_id_bytes| DatabaseMapping {
                origin,
                db_name,
                db_id_bytes,
                seq,
            })
        })
        .collect();

    Ok(LevelDbInspection {
        databases,
        max_seq,
        log_number: manifest.log_number,
        next_file_number: manifest.next_file_number,
        max_existing_file_number,
    })
}

enum BatchOp {
    Delete(Vec<u8>),
    Put(Vec<u8>, Vec<u8>),
}

fn encode_write_batch(start_seq: u64, ops: &[BatchOp]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&start_seq.to_le_bytes());
    out.extend_from_slice(&(ops.len() as u32).to_le_bytes());
    for op in ops {
        match op {
            BatchOp::Delete(key) => {
                out.push(0u8);
                push_varint64(&mut out, key.len() as u64);
                out.extend_from_slice(key);
            }
            BatchOp::Put(key, val) => {
                out.push(1u8);
                push_varint64(&mut out, key.len() as u64);
                out.extend_from_slice(key);
                push_varint64(&mut out, val.len() as u64);
                out.extend_from_slice(val);
            }
        }
    }
    out
}

pub fn rekey_leveldb_origin(
    dir: &Path,
    target_origin_prefix: &str,
    force_replace_target: bool,
) -> Result<RekeyResult, String> {
    let inspection = inspect_leveldb_dir(dir)?;
    let target_origin = format!("{target_origin_prefix}@1");

    let mut result = RekeyResult {
        had_any_database: !inspection.databases.is_empty(),
        had_timerecoder_db: inspection.has_database("TimeRecoder"),
        ..Default::default()
    };

    // Group existing mappings by db_name
    let mut target_by_name: BTreeMap<String, &DatabaseMapping> = BTreeMap::new();
    let mut legacy_by_name: BTreeMap<String, Vec<&DatabaseMapping>> = BTreeMap::new();

    for mapping in &inspection.databases {
        if mapping.origin == target_origin {
            target_by_name.insert(mapping.db_name.clone(), mapping);
        } else {
            legacy_by_name
                .entry(mapping.db_name.clone())
                .or_default()
                .push(mapping);
        }
    }

    let mut ops: Vec<BatchOp> = Vec::new();

    for (db_name, sources) in legacy_by_name {
        if let Some(existing_target) = target_by_name.get(&db_name) {
            result.target_already_present = true;
            if !force_replace_target {
                continue;
            }
            let chosen = pick_preferred_legacy_source(&sources);
            for src in &sources {
                ops.push(BatchOp::Delete(encode_database_name_key(&src.origin, &src.db_name)));
            }
            if existing_target.db_id_bytes != chosen.db_id_bytes {
                ops.push(BatchOp::Put(
                    encode_database_name_key(&target_origin, &db_name),
                    chosen.db_id_bytes.clone(),
                ));
                result.remapped_dbs.push(db_name);
            }
        } else {
            let chosen = pick_preferred_legacy_source(&sources);
            for src in &sources {
                ops.push(BatchOp::Delete(encode_database_name_key(&src.origin, &src.db_name)));
            }
            ops.push(BatchOp::Put(
                encode_database_name_key(&target_origin, &db_name),
                chosen.db_id_bytes.clone(),
            ));
            result.remapped_dbs.push(db_name);
        }
    }

    if ops.is_empty() {
        return Ok(result);
    }

    let new_log_num = inspection
        .next_file_number
        .max(inspection.max_existing_file_number.saturating_add(1))
        .max(inspection.log_number.saturating_add(1));
    let start_seq = inspection.max_seq.saturating_add(1);
    let batch = encode_write_batch(start_seq, &ops);
    let wal_bytes = encode_log_record(&batch);
    let log_name = format!("{new_log_num:06}.log");
    let log_path = dir.join(&log_name);
    fs::write(&log_path, &wal_bytes)
        .map_err(|e| format!("写入重映射 LevelDB 日志 {log_name} 失败：{e}"))?;
    result.written_log_file = Some(log_name);

    Ok(result)
}

fn pick_preferred_legacy_source<'a>(sources: &[&'a DatabaseMapping]) -> &'a DatabaseMapping {
    if let Some(file_origin) = sources.iter().find(|s| s.origin == "file__0@1") {
        return file_origin;
    }
    sources
        .iter()
        .max_by_key(|s| s.seq)
        .copied()
        .unwrap_or(sources[0])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("timerecoder-ldb-rekey-{tag}-{nanos}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn build_wal_full_record(payload: &[u8]) -> Vec<u8> {
        encode_log_record(payload)
    }

    fn build_write_batch(seq: u64, ops: &[(u8, &[u8], &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&seq.to_le_bytes());
        out.extend_from_slice(&(ops.len() as u32).to_le_bytes());
        for &(kind, key, val) in ops {
            out.push(kind);
            push_varint64(&mut out, key.len() as u64);
            out.extend_from_slice(key);
            if kind == 1 {
                push_varint64(&mut out, val.len() as u64);
                out.extend_from_slice(val);
            }
        }
        out
    }

    fn build_manifest_edit(
        log_num: u64,
        next_file: u64,
        last_seq: u64,
        new_files: &[(u32, u64)],
    ) -> Vec<u8> {
        let mut edit = Vec::new();
        edit.push(1);
        push_varint64(&mut edit, 8);
        edit.extend_from_slice(b"idb_cmp1");
        edit.push(2);
        push_varint64(&mut edit, log_num);
        edit.push(3);
        push_varint64(&mut edit, next_file);
        edit.push(4);
        push_varint64(&mut edit, last_seq);
        for &(level, fnum) in new_files {
            edit.push(7);
            push_varint64(&mut edit, level as u64);
            push_varint64(&mut edit, fnum);
            push_varint64(&mut edit, 100);
            push_varint64(&mut edit, 1);
            edit.push(0);
            push_varint64(&mut edit, 1);
            edit.push(0xff);
        }
        build_wal_full_record(&edit)
    }

    fn snappy_encode_literal_only(raw: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        push_varint64(&mut out, raw.len() as u64);
        let mut i = 0;
        while i < raw.len() {
            let chunk = &raw[i..(i + 60).min(raw.len())];
            out.push(((chunk.len() - 1) as u8) << 2);
            out.extend_from_slice(chunk);
            i += chunk.len();
        }
        out
    }

    fn build_sstable(entries: &[(&[u8], u64, u8, &[u8])], use_snappy: bool) -> Vec<u8> {
        let mut data_block = Vec::new();
        for &(user_key, seq, kind, val) in entries {
            let mut ikey = Vec::with_capacity(user_key.len() + 8);
            ikey.extend_from_slice(user_key);
            let tag = (seq << 8) | (kind as u64);
            ikey.extend_from_slice(&tag.to_le_bytes());
            push_varint64(&mut data_block, 0);
            push_varint64(&mut data_block, ikey.len() as u64);
            push_varint64(&mut data_block, val.len() as u64);
            data_block.extend_from_slice(&ikey);
            data_block.extend_from_slice(val);
        }
        data_block.extend_from_slice(&0u32.to_le_bytes());
        data_block.extend_from_slice(&1u32.to_le_bytes());

        let (stored_data, comp_type) = if use_snappy {
            (snappy_encode_literal_only(&data_block), 1u8)
        } else {
            (data_block, 0u8)
        };
        let data_offset = 0u64;
        let data_size = stored_data.len() as u64;

        let mut file = Vec::new();
        file.extend_from_slice(&stored_data);
        file.push(comp_type);
        file.extend_from_slice(&0u32.to_le_bytes());

        let meta_offset = file.len() as u64;
        let mut meta_block = Vec::new();
        meta_block.extend_from_slice(&0u32.to_le_bytes());
        meta_block.extend_from_slice(&1u32.to_le_bytes());
        let meta_size = meta_block.len() as u64;
        file.extend_from_slice(&meta_block);
        file.push(0u8);
        file.extend_from_slice(&0u32.to_le_bytes());

        let index_offset = file.len() as u64;
        let mut handle = Vec::new();
        push_varint64(&mut handle, data_offset);
        push_varint64(&mut handle, data_size);
        let mut index_block = Vec::new();
        let sep = b"\xff\xff\xff\xff\xff\xff\xff\xff\xff";
        push_varint64(&mut index_block, 0);
        push_varint64(&mut index_block, sep.len() as u64);
        push_varint64(&mut index_block, handle.len() as u64);
        index_block.extend_from_slice(sep);
        index_block.extend_from_slice(&handle);
        index_block.extend_from_slice(&0u32.to_le_bytes());
        index_block.extend_from_slice(&1u32.to_le_bytes());
        let index_size = index_block.len() as u64;
        file.extend_from_slice(&index_block);
        file.push(0u8);
        file.extend_from_slice(&0u32.to_le_bytes());

        let mut footer = Vec::new();
        push_varint64(&mut footer, meta_offset);
        push_varint64(&mut footer, meta_size);
        push_varint64(&mut footer, index_offset);
        push_varint64(&mut footer, index_size);
        footer.resize(40, 0);
        footer.extend_from_slice(&LEVELDB_TABLE_MAGIC.to_le_bytes());
        file.extend_from_slice(&footer);
        file
    }

    #[test]
    fn encodes_and_decodes_exact_chromium_database_name_key() {
        let expected: &[u8] = &[
            0x00, 0x00, 0x00, 0x00, 0xc9,
            0x09,
            0x00, b'f', 0x00, b'i', 0x00, b'l', 0x00, b'e', 0x00, b'_', 0x00, b'_', 0x00, b'0', 0x00, b'@', 0x00, b'1',
            0x0b,
            0x00, b'T', 0x00, b'i', 0x00, b'm', 0x00, b'e', 0x00, b'R', 0x00, b'e', 0x00, b'c', 0x00, b'o', 0x00, b'd', 0x00, b'e', 0x00, b'r',
        ];
        let encoded = encode_database_name_key("file__0@1", "TimeRecoder");
        assert_eq!(encoded, expected);
        let decoded = decode_database_name_key(&encoded).unwrap();
        assert_eq!(decoded, ("file__0@1".to_string(), "TimeRecoder".to_string()));
    }

    #[test]
    fn snappy_decompress_handles_literals_and_overlapping_copies() {
        let compressed = [15u8, (4 << 2), b'a', b'b', b'c', b'd', b'e', 0x19, 5];
        let out = snappy_decompress(&compressed).unwrap();
        assert_eq!(out, b"abcdeabcdeabcde");
    }

    #[test]
    fn rekeys_wal_only_electron_leveldb_to_tauri_origin() {
        let dir = make_temp_dir("wal-only");
        fs::write(dir.join("CURRENT"), b"MANIFEST-000001\n").unwrap();
        fs::write(dir.join("MANIFEST-000001"), build_manifest_edit(0, 2, 0, &[])).unwrap();

        let legacy_key = encode_database_name_key("file__0@1", "TimeRecoder");
        let wal = build_wal_full_record(&build_write_batch(4, &[(1, &legacy_key, &[0x01])]));
        fs::write(dir.join("000003.log"), &wal).unwrap();

        let res = rekey_leveldb_origin(&dir, "http_tauri.localhost_0", false).unwrap();
        assert!(res.had_timerecoder_db);
        assert_eq!(res.remapped_dbs, vec!["TimeRecoder".to_string()]);
        assert_eq!(res.written_log_file.as_deref(), Some("000004.log"));

        let after = inspect_leveldb_dir(&dir).unwrap();
        assert_eq!(after.databases.len(), 1);
        assert_eq!(after.databases[0].origin, "http_tauri.localhost_0@1");
        assert_eq!(after.databases[0].db_name, "TimeRecoder");
        assert_eq!(after.databases[0].db_id_bytes, vec![0x01]);
        assert!(after.max_seq > 4);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rekeys_compacted_sstable_with_non_default_database_id() {
        let dir = make_temp_dir("sstable");
        fs::write(dir.join("CURRENT"), b"MANIFEST-000002\n").unwrap();
        fs::write(
            dir.join("MANIFEST-000002"),
            build_manifest_edit(6, 7, 120, &[(0, 5)]),
        )
        .unwrap();

        let legacy_key = encode_database_name_key("file__0@1", "TimeRecoder");
        let sst = build_sstable(&[(&legacy_key, 42, 1, &[0x03])], true);
        fs::write(dir.join("000005.ldb"), &sst).unwrap();

        let res = rekey_leveldb_origin(&dir, "http_tauri.localhost_0", false).unwrap();
        assert!(res.had_timerecoder_db);
        assert_eq!(res.remapped_dbs, vec!["TimeRecoder".to_string()]);
        assert_eq!(res.written_log_file.as_deref(), Some("000007.log"));

        let after = inspect_leveldb_dir(&dir).unwrap();
        assert_eq!(after.databases.len(), 1);
        assert_eq!(after.databases[0].origin, "http_tauri.localhost_0@1");
        assert_eq!(after.databases[0].db_id_bytes, vec![0x03]);
        assert!(after.max_seq > 120);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_multi_fragment_wal_across_32k_blocks() {
        let dir = make_temp_dir("multifrag");
        fs::write(dir.join("CURRENT"), b"MANIFEST-000001\n").unwrap();
        fs::write(dir.join("MANIFEST-000001"), build_manifest_edit(0, 2, 0, &[])).unwrap();

        let big_dummy_val = vec![b'z'; 40_000];
        let legacy_key = encode_database_name_key("file__0@1", "TimeRecoder");
        let batch = build_write_batch(
            10,
            &[(1, b"dummy-large", &big_dummy_val), (1, &legacy_key, &[0x02])],
        );
        let wal = encode_log_record(&batch);
        assert!(wal.len() > LEVELDB_BLOCK_SIZE);
        fs::write(dir.join("000003.log"), &wal).unwrap();

        let inspected = inspect_leveldb_dir(&dir).unwrap();
        assert_eq!(inspected.databases.len(), 1);
        assert_eq!(inspected.databases[0].db_id_bytes, vec![0x02]);
        assert_eq!(inspected.max_seq, 11);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn orphan_rescue_repoints_target_origin_back_to_legacy_database_id() {
        let dir = make_temp_dir("orphan-rescue");
        fs::write(dir.join("CURRENT"), b"MANIFEST-000001\n").unwrap();
        fs::write(dir.join("MANIFEST-000001"), build_manifest_edit(0, 2, 0, &[])).unwrap();

        let legacy_key = encode_database_name_key("file__0@1", "TimeRecoder");
        let empty_target_key = encode_database_name_key("http_tauri.localhost_0@1", "TimeRecoder");
        let mut wal = build_wal_full_record(&build_write_batch(4, &[(1, &legacy_key, &[0x01])]));
        wal.extend_from_slice(&build_wal_full_record(&build_write_batch(
            20,
            &[(1, &empty_target_key, &[0x02])],
        )));
        fs::write(dir.join("000003.log"), &wal).unwrap();

        let before = inspect_leveldb_dir(&dir).unwrap();
        assert!(before.has_orphan_legacy_db("http_tauri.localhost_0", "TimeRecoder"));

        let no_force = rekey_leveldb_origin(&dir, "http_tauri.localhost_0", false).unwrap();
        assert!(no_force.remapped_dbs.is_empty());
        assert!(no_force.target_already_present);

        let rescued = rekey_leveldb_origin(&dir, "http_tauri.localhost_0", true).unwrap();
        assert_eq!(rescued.remapped_dbs, vec!["TimeRecoder".to_string()]);

        let after = inspect_leveldb_dir(&dir).unwrap();
        assert_eq!(after.databases.len(), 1);
        assert_eq!(after.databases[0].origin, "http_tauri.localhost_0@1");
        assert_eq!(after.databases[0].db_id_bytes, vec![0x01]);
        assert!(!after.has_orphan_legacy_db("http_tauri.localhost_0", "TimeRecoder"));

        let _ = fs::remove_dir_all(&dir);
    }
}
