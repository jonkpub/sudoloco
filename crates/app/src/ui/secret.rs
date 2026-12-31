//! Face ID-gated Deadbolt secret-release cards and active lease rows.

use rune::{El, Tx, col, row, text};
use rune_kit::{Button, ButtonVariant, ControlSize};

use crate::state::{App, PendingSecretRelease};
use crate::theme;

pub fn pending_cards(s: &App, k: &rune_kit::Kit) -> Vec<El> {
    let mut pending:Vec<_>=s.pending_secrets.iter().collect();
    pending.sort_by_key(|p|s.review_id.as_ref()!=Some(&p.request.id));
    pending.into_iter()
        .map(|pending| approval_card(pending, k))
        .collect()
}

fn approval_card(pending: &PendingSecretRelease, k: &rune_kit::Kit) -> El {
    let request = &pending.request;
    let id = request.id.clone();
    let deny_id = request.id.clone();
    col()
        .key(format!("secret-{}", request.id))
        .w_full()
        .gap(10.0)
        .px(15.0)
        .py(14.0)
        .radius(18.0)
        .fill(k.c.layer_01)
        .border(1.0, theme::c(theme::palette().hairline))
        .child(
            row()
                .w_full()
                .center_y()
                .child(
                    text(format!("Secret release · {}", request.hostname))
                        .font(k.ty.small_medium)
                        .color(k.c.warning.fg),
                )
                .child(rune::el().grow(1.0))
                .child(
                    text(format!("{}s", pending.seconds_left))
                        .font(k.ty.mono)
                        .color(k.c.warning.fg),
                ),
        )
        .child(
            text(request.requester.clone())
                .font(k.ty.ui_medium)
                .color(k.c.text_base)
                .wrap(),
        )
        .child(
            text(
                request
                    .claimed_requester
                    .as_ref()
                    .map(|label| format!("Claimed label · {label}"))
                    .unwrap_or_else(|| "Verified from local peer credentials".into()),
            )
            .font(k.ty.small)
            .color(k.c.text_faint)
            .wrap(),
        )
        .child(
            text(format!("Needed: {}", request.reference))
                .font(k.ty.mono)
                .color(k.c.text_accent)
                .wrap(),
        )
        .child(
            text(format!("Why: {}", request.purpose))
                .font(k.ty.small)
                .color(k.c.text_muted)
                .wrap(),
        )
        .child(
            text(match (&request.exec_command, &request.exec_env) {
                (Some(command), Some(env)) => {
                    format!(
                        "Will run as uid {}: {}={}",
                        request.peer_uid,
                        env,
                        serde_json::to_string(command).unwrap_or_default()
                    )
                }
                (Some(command), None) => {
                    format!(
                        "Will run as uid {}: {}",
                        request.peer_uid,
                        serde_json::to_string(command).unwrap_or_default()
                    )
                }
                _ => format!("Direct delivery to uid {} after approval", request.peer_uid),
            })
            .key(format!("secret-{}-exec", request.id))
            .font(k.ty.mono)
            .color(k.c.text_muted)
            .wrap(),
        )
        .child(
            text(format!(
                "Lease {}s after Face ID approval",
                request.ttl_secs
            ))
            .font(k.ty.small)
            .color(k.c.text_faint),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(
                    Button::new("Deny")
                        .variant(ButtonVariant::Danger)
                        .control_size(ControlSize::Regular)
                        .disabled(pending.sending)
                        .on_press(move |s: &mut App, tx: &mut Tx| {
                            s.respond_secret(&deny_id, false);
                            tx.instant();
                        })
                        .build(k)
                        .h(44.)
                        .radius(14.)
                        .grow(1.)
                        .key(format!("secret-{}-deny", request.id)),
                )
                .child(
                    Button::new("Approve · Face ID")
                        .variant(ButtonVariant::Submit)
                        .control_size(ControlSize::Regular)
                        .disabled(pending.sending)
                        .on_press(move |s: &mut App, tx: &mut Tx| {
                            s.respond_secret(&id, true);
                            tx.instant();
                        })
                        .build(k)
                        .h(44.)
                        .radius(14.)
                        .grow(1.)
                        .key(format!("secret-{}-approve", request.id)),
                ),
        )
}

pub fn lease_list(s: &App, k: &rune_kit::Kit) -> El {
    let mut list = col().key("secret-leases").w_full().gap(8.0);
    if s.secret_leases.is_empty() {
        return list.child(
            text("No active secret leases")
                .font(k.ty.small)
                .color(k.c.text_faint),
        );
    }
    for lease in &s.secret_leases {
        let lease_id = lease.lease_id.clone();
        list = list.child(
            row()
                .key(format!("lease-{}", lease.lease_id))
                .w_full()
                .gap(10.0)
                .center_y()
                .px(12.0)
                .py(10.0)
                .radius(k.radius.md)
                .fill(k.c.layer_01)
                .border(1.0, theme::c(theme::palette().hairline))
                .child(
                    col()
                        .grow(1.0)
                        .shrink()
                        .gap(2.0)
                        .child(
                            text(lease.requester.clone())
                                .font(k.ty.ui)
                                .color(k.c.text_base),
                        )
                        .child(
                            text(lease.reference.clone())
                                .font(k.ty.mono)
                                .color(k.c.text_faint)
                                .truncate_middle(),
                        )
                        .child(
                            text(lease.purpose.clone())
                                .font(k.ty.small)
                                .color(k.c.text_muted)
                                .truncate(),
                        ),
                )
                .child(
                    Button::new("Revoke")
                        .variant(ButtonVariant::Danger)
                        .control_size(ControlSize::Small)
                        .on_press(move |s: &mut App, tx: &mut Tx| {
                            s.revoke_secret_lease(&lease_id);
                            tx.instant();
                        })
                        .build(k)
                        .h(44.)
                        .radius(14.)
                        .key(format!("lease-{}-revoke", lease.lease_id)),
                ),
        );
    }
    list
}
