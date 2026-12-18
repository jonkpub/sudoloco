//! Render an existing pairing URL from stdin without generating a new pairing.
use std::io::{self, BufRead};

fn main() -> anyhow::Result<()> {
    let mut line = String::new();
    io::stdin().lock().read_line(&mut line)?;
    let payload = line.trim_end();
    anyhow::ensure!(!payload.is_empty(), "Expected a pairing URL on stdin");
    println!("{}", sudoloco_daemon::pairing::card::terminal(payload)?);
    Ok(())
}
