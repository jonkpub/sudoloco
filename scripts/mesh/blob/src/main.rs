mod policy;
use anyhow::{Context, Result, ensure};
use iroh::{Endpoint, EndpointAddr, EndpointId, Signature, endpoint::presets};
use iroh_blobs::{
    Hash,
    protocol::{ChunkRanges, ChunkRangesExt, GetRequest, Request},
    provider::{StreamPair, events::EventSender, handle_get},
    store::fs::FsStore,
};
use serde_json::{Value, json};
use std::os::unix::fs::OpenOptionsExt;
use std::{
    fs::File,
    io::{Read, Write},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::io::{AsyncBufReadExt, BufReader};

const LIMIT: u64 = 4 * 1024 * 1024 * 1024;
const WINDOW: u64 = 8 * 1024 * 1024;
fn request_for(hash: Hash, offset: u64, size: u64) -> GetRequest {
    if size <= WINDOW {
        return GetRequest::blob(hash);
    }
    let end = offset + WINDOW;
    let ranges = if end >= size {
        ChunkRanges::bytes(offset..)
    } else {
        ChunkRanges::bytes(offset..end)
    };
    GetRequest::blob_ranges(hash, ranges)
}
fn file_hash(path: &str, size: u64) -> Result<String> {
    ensure!((1..=LIMIT).contains(&size));
    let f = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    ensure!(f.metadata()?.is_file() && f.metadata()?.len() == size);
    let mut hasher = blake3::Hasher::new();
    ensure!(std::io::copy(&mut f.take(size + 1), &mut hasher)? == size);
    Ok(hasher.finalize().to_hex().to_string())
}

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64)
}

fn allowed(request: Request, expected: GetRequest) -> Result<GetRequest> {
    let Request::Get(req) = request else {
        anyhow::bail!("raw GET only")
    };
    ensure!(req == expected, "request outside grant");
    Ok(req)
}

#[tokio::main]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let role = args.next().context("role")?;
    let path = args.next().context("file")?;
    if role == "verify" {
        let proof: Value = serde_json::from_reader(std::io::stdin().lock())?;
        let manifest = proof["manifest"].as_str().context("manifest")?;
        let grant: Value = serde_json::from_str(manifest)?;
        let to: EndpointId = grant["destination"]
            .as_str()
            .context("destination")?
            .parse()?;
        let signature: Signature = serde_json::from_value(proof["signature"].clone())?;
        to.verify(
            format!("sudoloco/blob-received/1\n{manifest}").as_bytes(),
            &signature,
        )?;
        ensure!(grant["blake3"] == file_hash(&path, grant["size"].as_u64().context("size")?)?);
        return Ok(());
    }
    let source = role == "source";
    ensure!(source || role == "destination");
    let ep = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?
        .alpns(vec![iroh_blobs::ALPN.to_vec()])
        .bind()
        .await?;
    let dir = tempfile::tempdir()?;
    let store = FsStore::load(dir.path()).await?;
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let tag = if source {
        let f = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path.as_str())?;
        ensure!(f.metadata()?.is_file());
        let size = f.metadata()?.len();
        ensure!((1..=LIMIT).contains(&size));
        let input = futures_util::stream::try_unfold((f, size), |(mut f, left)| async move {
            if left == 0 {
                return Ok::<_, std::io::Error>(None);
            }
            let n = left.min(256 * 1024);
            let mut buf = vec![0; n as usize];
            f.read_exact(&mut buf)?;
            Ok(Some((bytes::Bytes::from(buf), (f, left - n))))
        });
        let tag = store.blobs().add_stream(input).await.await?;
        println!(
            "{}",
            json!({"id":ep.id().to_string(),"port":ep.bound_sockets()[0].port(),"size":size,"hash":tag.hash.to_hex()})
        );
        Some((tag, size))
    } else {
        println!("{}", json!({"id":ep.id().to_string()}));
        None
    };
    let line = lines.next_line().await?.context("missing grant")?;
    let grant: Value = serde_json::from_str(&line)?;
    let from: EndpointId = grant["source"].as_str().context("source")?.parse()?;
    let to: EndpointId = grant["destination"]
        .as_str()
        .context("destination")?
        .parse()?;
    let hash: Hash = grant["blake3"].as_str().context("hash")?.parse()?;
    let size = grant["size"].as_u64().context("size")?;
    let expires = grant["expires_ms"].as_u64().context("deadline")?;
    let ttl = expires.saturating_sub(now()?);
    ensure!(ttl > 0 && ttl <= 120000 && size > 0 && size <= LIMIT && from != to);
    let receipt = format!("sudoloco/blob-received/1\n{line}");
    tokio::time::timeout(Duration::from_millis(ttl), async {
        if let Some((tag, n)) = tag {
            ensure!(ep.id() == from && tag.hash == hash && n == size);
            let conn = ep.accept().await.context("closed")?.await?;
            ensure!(conn.remote_id() == to, "wrong peer");
            policy::authorize(&role, &grant, ep.id(), conn.remote_id(), hash, n, now()?)?;
            let mut offset = 0;
            while offset < size {
                let mut pair = StreamPair::accept(&conn, EventSender::DEFAULT).await?;
                let req = allowed(pair.read_request().await?, request_for(hash, offset, size))?;
                ensure!(now()? < expires);
                handle_get(pair, store.clone().into(), req).await?;
                offset += WINDOW;
            }
            let sig: Signature =
                serde_json::from_str(&lines.next_line().await?.context("missing receipt")?)?;
            to.verify(receipt.as_bytes(), &sig)?;
            ensure!(now()? < expires);
            println!("verified");
            conn.close(0u32.into(), b"complete");
        } else {
            ensure!(ep.id() == to);
            let port = u16::try_from(grant["port"].as_u64().context("port")?)?;
            let addr = EndpointAddr::new(from).with_ip_addr(([127, 0, 0, 1], port).into());
            let conn = ep.connect(addr, iroh_blobs::ALPN).await?;
            ensure!(conn.remote_id() == from);
            policy::authorize(&role, &grant, ep.id(), conn.remote_id(), hash, size, now()?)?;
            let mut offset = 0;
            while offset < size {
                ensure!(now()? < expires);
                store
                    .remote()
                    .execute_get(conn.clone(), request_for(hash, offset, size))
                    .await?;
                offset = (offset + WINDOW).min(size);
                println!("progress {offset}");
                ensure!(
                    lines.next_line().await?.as_deref() == Some("continue"),
                    "launcher closed"
                );
            }
            let mut reader = store.blobs().reader(hash);
            let mut f = File::create_new(&path)?;
            let mut buf = vec![0u8; 256 * 1024];
            let mut remaining = size;
            while remaining > 0 {
                let n = remaining.min(buf.len() as u64) as usize;
                tokio::io::AsyncReadExt::read_exact(&mut reader, &mut buf[..n]).await?;
                f.write_all(&buf[..n])?;
                remaining -= n as u64;
            }
            f.sync_all()?;
            if grant["target"] == "unkernel" {
                ensure!(size <= WINDOW);
                println!("guest");
                ensure!(
                    lines.next_line().await?.as_deref() == Some("guest-verified"),
                    "guest verification failed"
                );
            }
            ensure!(file_hash(&path, size)? == hash.to_hex());
            ensure!(now()? < expires);
            println!(
                "{}",
                serde_json::to_string(&ep.secret_key().sign(receipt.as_bytes()))?
            );
            conn.closed().await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    store.shutdown().await?;
    ep.close().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh_blobs::protocol::{ChunkRanges, PushRequest};

    #[test]
    fn window_order_is_enforced() {
        let hash = Hash::new(b"example");
        let size = WINDOW * 2 + 1;
        let first = request_for(hash, 0, size);
        let next = request_for(hash, WINDOW, size);
        let last = request_for(hash, WINDOW * 2, size);
        assert!(allowed(Request::Get(first.clone()), next.clone()).is_err());
        assert!(allowed(Request::Get(last.clone()), next.clone()).is_err());
        assert!(allowed(Request::Get(GetRequest::blob(hash)), first).is_err());
        assert!(allowed(Request::Get(next.clone()), next).is_ok());
    }

    #[test]
    fn only_exact_raw_get() {
        let hash = Hash::new(b"approved");
        assert!(allowed(Request::Get(GetRequest::blob(hash)), GetRequest::blob(hash)).is_ok());
        for req in [
            GetRequest::all(hash),
            GetRequest::blob(Hash::new(b"other")),
            GetRequest::blob_ranges(hash, ChunkRanges::empty()),
        ] {
            assert!(allowed(Request::Get(req), GetRequest::blob(hash)).is_err());
        }
        let push = PushRequest::new(hash, GetRequest::blob(hash).ranges);
        assert!(allowed(Request::Push(push), GetRequest::blob(hash)).is_err());
    }
}
