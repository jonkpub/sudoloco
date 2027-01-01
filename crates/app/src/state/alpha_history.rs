//! Live events may race a reconnect page. Merge by signed sequence, preserve
//! newer rows, and commit a page only after the entire result verifies.
use super::*;
use sudoloco_protocol::ALPHA_HISTORY_RECORDS;

impl App {
    /// Replace the full-product demo data in native phone previews. Use the
    /// same harmless trial command and verification path as a live page.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn prepare_alpha_preview(&mut self) {
        if self.hosts.is_empty() {
            return;
        }
        let key = SigningKey::from_bytes(&SAMPLE_HOST_KEY);
        let node: String = key.verifying_key().as_bytes().iter().map(|b| format!("{b:02x}")).collect();
        self.hosts.truncate(1);
        self.host.node_id = node.clone();
        self.host.hostname = "ubuntu-trial".into();
        self.hosts[0].node_id = node;
        self.hosts[0].hostname.clone_from(&self.host.hostname);
        let example = |id: &str, at: u64| {
            let mut r = req(id, "alice", "sudo -k /usr/bin/id -u", "/home/alice", &["bash", "sudo"], at);
            r.hostname = "ubuntu-trial".into();
            r.active_window = None;
            r.screenshot_id = None;
            r
        };
        if let Some(item) = self.pending.first_mut() {
            item.request = example("pending-example", SAMPLE_NOW - 8);
        }
        self.audit.clear();
        self.audit_key = Some(key.verifying_key());
        let examples = [
            (DecisionMethod::Timeout, "timeout", 60),
            (DecisionMethod::DeniedByUser, "Please wait.", 6),
            (DecisionMethod::Replied, "Which terminal?", 4),
            (DecisionMethod::FaceIdIroh, "approved", 3),
        ];
        let mut records = Vec::new();
        let mut previous = sudoloco_protocol::GENESIS_HASH.to_string();
        for (i, (method, reason, seconds)) in examples.into_iter().enumerate() {
            let seq = i as u64 + 1;
            let at = SAMPLE_NOW - (5 - seq) * 300;
            let id = format!("example-{seq}");
            let approved = method == DecisionMethod::FaceIdIroh;
            let signed = sign_audit_record(&key, seq, &previous, example(&id, at),
                decision(&id, approved, method, reason, at + seconds), None, Some(seconds * 1000))
                .expect("sign example decision");
            previous.clone_from(&signed.hash);
            records.push(signed);
        }
        self.accept_alpha_records(records, true);
    }

    pub fn accept_audit(&mut self, record: AuditRecord) {
        self.accept_alpha_records(vec![record], false);
    }

    pub(crate) fn accept_alpha_records(&mut self, records: Vec<AuditRecord>, page: bool) {
        let Some(key) = self.audit_key else { return };
        let Some(first) = records.first() else { return };
        let invalid = || ChainHealth {
            verified: false,
            detail: "verification failed: inconsistent history".into(),
        };
        if records.len() > ALPHA_HISTORY_RECORDS || first.seq == 0
            || records.windows(2).any(|w| w[0].seq.checked_add(1) != Some(w[1].seq))
        {
            self.chain = invalid();
            return;
        }

        let newest = self.audit.first().map(|r| r.record.seq);
        let oldest = self.audit.last().map(|r| r.record.seq);
        if oldest.is_some_and(|seq| records.last().unwrap().seq.saturating_add(1) < seq) {
            return; // A stale response cannot rewind the displayed window.
        }
        // Only a complete, requested host page can start a new window after
        // a gap. Never silently cross a gap on the strength of a live event.
        let separate = page && newest.is_some_and(|seq| first.seq > seq.saturating_add(1));
        let mut merged = BTreeMap::new();
        if !separate {
            for row in &self.audit { merged.insert(row.record.seq, row.record.clone()); }
        }
        for record in records {
            if merged.get(&record.seq).is_some_and(|known| known != &record)
                || record.decision.request_id != record.request.id
            {
                self.chain = invalid();
                return;
            }
            merged.insert(record.seq, record);
        }
        let records: Vec<_> = merged.into_values().collect();
        if records.first().unwrap().seq.checked_add((records.len() - 1) as u64).is_none() {
            self.chain = invalid();
            return;
        }
        self.chain = ChainHealth::of(&records, &key);
        if !self.chain.verified { return; }
        self.pending.retain(|p| !records.iter().any(|r| r.request.id == p.request.id));
        self.audit = records.into_iter().rev().take(ALPHA_HISTORY_RECORDS)
            .map(|record| AuditRow {
                expanded: self.audit.iter().any(|row| row.record.seq == record.seq && row.expanded),
                record,
            }).collect();
        let start = self.audit.last().unwrap().record.seq;
        let end = self.audit[0].record.seq;
        self.chain.detail = format!("Signed decisions #{start}–#{end}. Only recent records are shown.");
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub(crate) fn refresh_alpha_history(&self) {
        if let Some(chan) = self.inbox.latest.get(&self.host.node_id) {
            let (done, _) = tokio::sync::oneshot::channel();
            let _ = chan.try_send(done);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reconnect_page_can_fill_a_gap_without_losing_a_newer_event() {
        let mut app = App::unpaired();
        app.audit_key = Some(sample_host_verifying_key());
        let rows = sample_audit();
        app.accept_audit(rows[3].clone());
        app.audit[0].expanded = true;
        app.accept_alpha_records(rows[..3].to_vec(), true);
        assert!(app.chain.verified);
        assert_eq!(app.audit.len(), 4);
        assert!(app.audit[0].expanded);
        app.accept_audit(rows[5].clone());
        assert!(!app.chain.verified);
        assert_eq!(app.audit.len(), 4);
        app.accept_alpha_records(rows[2..6].to_vec(), true);
        assert!(app.chain.verified);
        assert_eq!(app.audit.len(), 6);
        app.accept_alpha_records(rows[7..].to_vec(), true);
        assert_eq!(app.audit.len(), 1);
        assert!(app.chain.verified && app.chain.detail.contains("#8"));
        app.accept_alpha_records(rows[..3].to_vec(), true);
        assert_eq!(app.audit[0].record, rows[7]);
        assert!(app.feed.is_empty());
    }

    #[test]
    fn validated_window_stays_bounded_and_orders_live_records() {
        let mut app = App::unpaired();
        let key = SigningKey::from_bytes(&SAMPLE_HOST_KEY);
        app.audit_key = Some(key.verifying_key());
        let first = sample_audit().remove(0);
        let mut all = vec![first];
        for n in 1..=ALPHA_HISTORY_RECORDS {
            let prev = all.last().unwrap();
            let mut req = prev.request.clone();
            req.id = format!("test-{n}");
            let mut decision = prev.decision.clone();
            decision.request_id.clone_from(&req.id);
            all.push(sign_audit_record(&key, n as u64 + 1, &prev.hash, req, decision, None, None).unwrap());
        }
        app.accept_alpha_records(all.clone(), true);
        assert!(app.audit.is_empty() && !app.chain.verified);
        app.accept_alpha_records(all[..ALPHA_HISTORY_RECORDS].to_vec(), true);
        app.accept_audit(all.last().unwrap().clone());
        assert!(app.chain.verified);
        assert_eq!(app.audit.len(), ALPHA_HISTORY_RECORDS);
        assert_eq!(app.audit.last().unwrap().record.seq, 2);
        app.accept_audit(all[0].clone());
        assert_eq!(app.audit.last().unwrap().record.seq, 2);
        assert_eq!(app.audit[0].record, *all.last().unwrap());
        assert!(app.chain.verified);
    }

    #[test]
    fn an_invalid_page_cannot_commit_a_prefix_or_remove_a_pending_request() {
        let mut app = App::unpaired();
        app.audit_key = Some(sample_host_verifying_key());
        let rows = sample_audit();
        let mut pending = sample().pending.remove(0);
        pending.request = rows[1].request.clone();
        app.pending.push(pending);
        app.accept_audit(rows[0].clone());
        let mut bad = rows[1..3].to_vec();
        bad[1].decision.reason.push('!');
        app.accept_alpha_records(bad, true);
        assert!(!app.chain.verified);
        assert_eq!(app.audit.len(), 1);
        assert_eq!(app.pending.len(), 1);
        app.accept_alpha_records(vec![rows[0].clone(), rows[2].clone()], true);
        assert!(!app.chain.verified);
        assert_eq!(app.pending.len(), 1);
        let mut other = rows[0].clone();
        other.request.command.push('!');
        app.accept_audit(other);
        assert!(!app.chain.verified);
        assert_eq!(app.audit[0].record, rows[0]);
        app.accept_alpha_records(rows[..3].to_vec(), true);
        assert!(app.chain.verified);
        assert_eq!(app.audit.len(), 3);
        assert!(app.pending.is_empty());
    }
}
