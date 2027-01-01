//! A bounded replay window for a single paired phone. The caller holds
//! the daemon's state lock. Neither the records nor the pairing generation
//! are serialized; the normal durable audit cursor is independent of both.
use std::{collections::VecDeque, sync::Arc};
use sudoloco_protocol::AuditRecord;

use sudoloco_protocol::ALPHA_HISTORY_RECORDS as MAX_RECORDS;
// Leave room for the response envelope under the 1 MiB auth frame limit.
const MAX_BYTES: usize = 512 * 1024;

#[derive(Clone, Default)]
pub(crate) struct History {
    generation: Arc<()>,
    entries: VecDeque<(usize, AuditRecord)>,
    bytes: usize,
}

impl std::fmt::Debug for History {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("History").field("count", &self.entries.len()).finish()
    }
}

impl History {
    pub(crate) fn generation(&self) -> Arc<()> {
        self.generation.clone()
    }

    pub(crate) fn current(&self, generation: &Arc<()>) -> bool {
        Arc::ptr_eq(&self.generation, generation)
    }

    /// Keep issued records readable across pauses, but prevent a request
    /// started before a pause from being registered or published afterwards.
    pub(crate) fn interrupt_requests(&mut self) {
        self.generation = Arc::new(());
    }

    pub(crate) fn push(&mut self, record: &AuditRecord) {
        // Keep a single contiguous suffix. A skipped decision (for example
        // during a pause) must never look like a complete run of decisions.
        let bytes = serde_json::to_vec(record).map_or(usize::MAX, |v| v.len());
        if bytes > MAX_BYTES || self.entries.back().is_some_and(|(_, prev)|
            prev.seq.checked_add(1) != Some(record.seq) || prev.hash != record.prev_hash)
        {
            self.entries.clear();
            self.bytes = 0;
        }
        if bytes > MAX_BYTES { return; }
        while self.entries.len() >= MAX_RECORDS || self.bytes + bytes > MAX_BYTES {
            let (size, _) = self.entries.pop_front().expect("nonempty history");
            self.bytes -= size;
        }
        self.entries.push_back((bytes, record.clone()));
        self.bytes += bytes;
    }

    pub(crate) fn page(&self, pending: Option<&[String]>) -> Vec<AuditRecord> {
        // A decision poll returns the intervening links needed for verification
        // only if it can resolve one of the requested IDs.
        if let Some(ids) = pending
            && !self.entries.iter().any(|(_, rec)| ids.contains(&rec.request.id))
        {
            return Vec::new();
        }
        self.entries.iter().map(|(_, record)| record.clone()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{PairedPeer, State};
    use sudoloco_protocol::{DecisionMethod, SudoDecision, SudoRequestPayload, verify_chain};

    fn sample(st: &mut State, command: &str) -> AuditRecord {
        let id = (st.audit_seq + 1).to_string();
        st.append_audit(SudoRequestPayload {
            id: id.clone(), host_id: st.host_id.clone(), hostname: st.hostname.clone(),
            user: "root".into(), ruser: "user".into(), cwd: "/".into(), command: command.into(),
            process_chain: vec![], active_window: None, screenshot_id: None,
            created_at: 1, expires_at: 61, webauthn_challenge_b64: String::new(),
        }, SudoDecision {
            request_id: id, approved: false, method: DecisionMethod::Replied,
            reason: "show me the test".into(), decided_at: 2,
        }, None, None).unwrap()
    }

    #[test]
    fn replay_is_bounded_contiguous_and_cleared_on_pairing_changes() {
        let mut st = State::new("test").unwrap();
        let phone = PairedPeer {
            peer_node_id: "ab".repeat(32), device_name: "phone".into(),
            webauthn_cred_id: None, webauthn_pubkey_b64: None,
            capabilities: crate::alpha::PHONE,
        };
        st.upsert_peer(phone.clone());
        let original = st.history.generation();
        for _ in 0..MAX_RECORDS + 3 {
            let record = sample(&mut st, "example-command");
            st.history.push(&record);
        }
        let records = st.history.page(None);
        assert_eq!(records.len(), MAX_RECORDS);
        assert_eq!(records[0].seq, 4);
        assert_eq!(st.history.page(Some(&["4".into()])), records);
        assert!(st.history.page(Some(&["3".into()])).is_empty());
        verify_chain(&records, &st.host_signing_key().unwrap().verifying_key()).unwrap();
        let json = serde_json::to_string(&st).unwrap();
        assert!(!json.contains("example-command") && !json.contains("show me the test"));
        assert!(!format!("{:?}", st.history).contains("example-command"));
        let restored: State = serde_json::from_str(&json).unwrap();
        assert!(restored.history.page(None).is_empty());
        assert_eq!(restored.audit_seq, st.audit_seq);
        assert_eq!(restored.last_audit_hash, st.last_audit_hash);
        let _skipped = sample(&mut st, "withheld");
        let last = sample(&mut st, "next");
        st.history.push(&last);
        assert_eq!(st.history.page(None), vec![last]);
        assert!(st.history.current(&original));
        assert!(st.remove_peer(&phone.peer_node_id));
        assert!(st.history.page(None).is_empty());
        assert!(!st.history.current(&original));
        st.upsert_peer(phone);
        assert!(!st.history.current(&original));
        assert!(st.history.page(None).is_empty());
    }

    #[test]
    fn replay_window_evicts_by_wire_size_and_never_truncates_a_record() {
        let mut st = State::new("test").unwrap();
        let mut history = History::default();
        for _ in 0..3 {
            let record = sample(&mut st, &"a".repeat(MAX_BYTES / 2));
            history.push(&record);
            assert_eq!(history.page(None), vec![record]);
        }
        history.push(&sample(&mut st, &"b".repeat(MAX_BYTES)));
        assert!(history.page(None).is_empty());
    }
}
