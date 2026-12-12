//! Phase 2 (Skip-R2): the in-memory live screenshot cache.
//!
//! Live `grim` captures stay ON the host, keyed by `screenshot_id`, and are
//! streamed to paired devices directly over the iroh plane as
//! `IrohMessage::ContextBlob` chunks. Uploading the encrypted bytes to the
//! Worker's R2 bucket is a SEPARATE, opt-in archive path gated on
//! `rules.archive_screenshots_offline`: when that flag is off, R2 never
//! sees a screenshot at all — devices `ContextFetch` the live capture
//! instead, and nothing outlives the 5-minute TTL below.
//!
//! Bounds: entries expire after 5 minutes and at most 16 screenshots are
//! retained (LRU eviction), so a busy desktop cannot grow this unboundedly.
//! The cached bytes are already compact WebP/JPEG produced by the agent.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Live captures expire after this long.
pub const SCREENSHOT_TTL: Duration = Duration::from_secs(5 * 60);
/// Bounded memory: at most 16 cached screenshots (LRU eviction beyond that).
pub const SCREENSHOT_CACHE_CAPACITY: usize = 16;
/// `ContextBlob` chunk payload size, pre-base64.
pub const CONTEXT_CHUNK_BYTES: usize = 64 * 1024;

/// A live capture handed back to the iroh plane.
#[derive(Debug, Clone)]
pub struct Shot {
    pub mime: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone)]
struct CachedShot {
    screenshot_id: String,
    mime: String,
    bytes: Vec<u8>,
    expires_at: Instant,
}

#[derive(Default)]
struct CacheInner {
    /// Back of the deque = most recently used; front = first to evict.
    entries: VecDeque<CachedShot>,
    /// `request_id` -> `screenshot_id` so `ContextFetch { request_id }`
    /// can resolve the capture bound to a sudo prompt.
    request_index: HashMap<String, String>,
}

impl CacheInner {
    fn purge_expired(&mut self, now: Instant) {
        let before = self.entries.len();
        self.entries.retain(|e| e.expires_at > now);
        if self.entries.len() != before {
            let live: std::collections::HashSet<&str> = self
                .entries
                .iter()
                .map(|e| e.screenshot_id.as_str())
                .collect();
            self.request_index.retain(|_, v| live.contains(v.as_str()));
        }
    }

    fn drop_index_entries_for(&mut self, screenshot_id: &str) {
        self.request_index.retain(|_, v| v != screenshot_id);
    }
}

/// Bounded LRU+TTL cache of live screenshots.
#[derive(Default)]
pub struct ScreenshotCache {
    inner: Mutex<CacheInner>,
}

impl ScreenshotCache {
    pub fn new() -> ScreenshotCache {
        ScreenshotCache::default()
    }

    /// Cache one live capture for the current moment.
    pub fn insert(&self, request_id: Option<&str>, screenshot_id: &str, mime: &str, bytes: Vec<u8>) {
        self.insert_at(request_id, screenshot_id, mime, bytes, Instant::now());
    }

    /// Clock-injectable insert (tests simulate expiry with a past `now`).
    pub fn insert_at(
        &self,
        request_id: Option<&str>,
        screenshot_id: &str,
        mime: &str,
        bytes: Vec<u8>,
        now: Instant,
    ) {
        if screenshot_id.is_empty() || bytes.is_empty() {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        inner.purge_expired(now);
        // Replace any earlier entry under the same id.
        inner
            .entries
            .retain(|e| e.screenshot_id != screenshot_id);
        inner.drop_index_entries_for(screenshot_id);
        if let Some(req) = request_id {
            inner.request_index.remove(req);
        }
        inner.entries.push_back(CachedShot {
            screenshot_id: screenshot_id.to_string(),
            mime: mime.to_string(),
            bytes,
            expires_at: now + SCREENSHOT_TTL,
        });
        if let Some(req) = request_id {
            inner
                .request_index
                .insert(req.to_string(), screenshot_id.to_string());
        }
        // LRU eviction: drop the least recently used entries past capacity.
        while inner.entries.len() > SCREENSHOT_CACHE_CAPACITY {
            if let Some(evicted) = inner.entries.pop_front() {
                inner.drop_index_entries_for(&evicted.screenshot_id);
            }
        }
    }

    /// Fetch by `screenshot_id`, refreshing the entry's LRU position.
    pub fn get(&self, screenshot_id: &str) -> Option<Shot> {
        self.lookup(screenshot_id, Instant::now(), false)
    }

    /// Fetch the capture bound to a sudo `request_id` (`ContextFetch`).
    pub fn get_by_request(&self, request_id: &str) -> Option<Shot> {
        let screenshot_id = {
            let inner = self.inner.lock().unwrap();
            inner.request_index.get(request_id).cloned()?
        };
        self.lookup(&screenshot_id, Instant::now(), true)
    }

    /// Number of retained (unexpired) entries.
    pub fn len(&self) -> usize {
        let mut inner = self.inner.lock().unwrap();
        inner.purge_expired(Instant::now());
        inner.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn lookup(&self, screenshot_id: &str, now: Instant, via_request: bool) -> Option<Shot> {
        let mut inner = self.inner.lock().unwrap();
        inner.purge_expired(now);
        let pos = inner
            .entries
            .iter()
            .position(|e| e.screenshot_id == screenshot_id)?;
        let entry = inner.entries.remove(pos)?;
        if !via_request {
            // LRU refresh: recent lookups survive eviction longest.
            inner.entries.push_back(entry.clone());
        } else {
            inner.entries.insert(pos, entry.clone());
        }
        Some(Shot {
            mime: entry.mime,
            bytes: entry.bytes,
        })
    }
}

/// How many `ContextBlob` chunks a capture splits into (64 KiB each).
pub fn chunk_count(bytes: &[u8]) -> u32 {
    if bytes.is_empty() {
        return 0;
    }
    let chunks = bytes.len().div_ceil(CONTEXT_CHUNK_BYTES);
    u32::try_from(chunks).unwrap_or(u32::MAX)
}

/// Sniff the capture format the agent produced (WebP/JPEG by contract).
pub fn detect_mime(bytes: &[u8]) -> &'static str {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return "image/jpeg";
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return "image/png";
    }
    "application/octet-stream"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shot_bytes(tag: u8, len: usize) -> Vec<u8> {
        let mut v = vec![0xFF, 0xD8, 0xFF, tag]; // JPEG magic
        v.resize(len, tag);
        v
    }

    #[test]
    fn detects_jpeg_webp_and_fallback() {
        assert_eq!(detect_mime(&[0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg");
        assert_eq!(
            detect_mime(b"RIFF\x00\x00\x00\x00WEBPVP8 "),
            "image/webp"
        );
        assert_eq!(detect_mime(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]), "image/png");
        assert_eq!(detect_mime(b"random bytes"), "application/octet-stream");
        assert_eq!(detect_mime(&[]), "application/octet-stream");
    }

    #[test]
    fn chunk_count_matches_64kib_boundaries() {
        assert_eq!(chunk_count(&[]), 0);
        assert_eq!(chunk_count(&[1u8; 1]), 1);
        assert_eq!(chunk_count(&[1u8; CONTEXT_CHUNK_BYTES]), 1);
        assert_eq!(chunk_count(&[1u8; CONTEXT_CHUNK_BYTES + 1]), 2);
        assert_eq!(chunk_count(&[1u8; CONTEXT_CHUNK_BYTES * 3]), 3);
    }

    #[test]
    fn get_returns_bytes_and_refreshes_lru() {
        let cache = ScreenshotCache::new();
        cache.insert(None, "shot-1", "image/jpeg", shot_bytes(1, 128));
        let shot = cache.get("shot-1").unwrap();
        assert_eq!(shot.mime, "image/jpeg");
        assert_eq!(shot.bytes, shot_bytes(1, 128));
        assert!(cache.get("missing").is_none());
    }

    #[test]
    fn request_index_resolves_context_fetch() {
        let cache = ScreenshotCache::new();
        cache.insert(Some("req-9"), "shot-7", "image/webp", vec![1, 2, 3]);
        let shot = cache.get_by_request("req-9").unwrap();
        assert_eq!(shot.bytes, vec![1, 2, 3]);
        // Direct id lookup works too.
        assert!(cache.get("shot-7").is_some());
        assert!(cache.get_by_request("req-other").is_none());
        // Re-inserting under a new request rebinds the index.
        cache.insert(Some("req-10"), "shot-7", "image/webp", vec![4, 5]);
        assert!(cache.get_by_request("req-9").is_none());
        assert_eq!(cache.get_by_request("req-10").unwrap().bytes, vec![4, 5]);
    }

    #[test]
    fn entries_expire_after_the_ttl() {
        let cache = ScreenshotCache::new();
        let now = Instant::now();
        // Inserted "6 minutes ago": already past the 5-minute TTL.
        cache.insert_at(
            Some("req-old"),
            "shot-old",
            "image/jpeg",
            vec![9],
            now - Duration::from_secs(6 * 60),
        );
        // Inserted "now": still live.
        cache.insert(Some("req-new"), "shot-new", "image/jpeg", vec![8]);

        assert!(cache.get("shot-old").is_none());
        assert!(cache.get_by_request("req-old").is_none());
        assert!(cache.get("shot-new").is_some());
        // The expired entry was purged from the bookkeeping entirely.
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn capacity_sixteen_evicts_least_recently_used() {
        let cache = ScreenshotCache::new();
        for i in 0..20 {
            cache.insert(None, &format!("shot-{i}"), "image/jpeg", shot_bytes(i as u8, 64));
        }
        assert_eq!(cache.len(), SCREENSHOT_CACHE_CAPACITY);
        // Oldest four were evicted; the newest 16 survive.
        for i in 0..4 {
            assert!(cache.get(&format!("shot-{i}")).is_none());
        }
        for i in 4..20 {
            assert!(cache.get(&format!("shot-{i}")).is_some());
        }

        // A read refreshes LRU position: shot-4 survives the next eviction,
        // shot-5 does not.
        assert!(cache.get("shot-4").is_some());
        cache.insert(None, "shot-20", "image/jpeg", shot_bytes(20, 64));
        assert!(cache.get("shot-4").is_some());
        assert!(cache.get("shot-5").is_none());
        assert_eq!(cache.len(), SCREENSHOT_CACHE_CAPACITY);
    }

    #[test]
    fn eviction_drops_the_request_index_too() {
        let cache = ScreenshotCache::new();
        for i in 0..(SCREENSHOT_CACHE_CAPACITY + 1) {
            cache.insert(Some(&format!("req-{i}")), &format!("shot-{i}"), "image/jpeg", vec![i as u8]);
        }
        // shot-0/req-0 evicted: neither lookup resolves.
        assert!(cache.get("shot-0").is_none());
        assert!(cache.get_by_request("req-0").is_none());
        assert!(cache.get_by_request("req-16").is_some());
    }

    #[test]
    fn empty_ids_and_bytes_are_rejected() {
        let cache = ScreenshotCache::new();
        cache.insert(Some("req"), "", "image/jpeg", vec![1]);
        cache.insert(Some("req"), "shot", "image/jpeg", Vec::new());
        assert!(cache.is_empty());
    }
}
