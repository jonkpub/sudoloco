//! Local Unix terminal for explicitly interactive Quick Shell sessions.
//! One-shot commands keep their independent stdout and stderr pipes.
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::sync::Arc;
use tokio::io::unix::AsyncFd;
use tokio::process::Command;

pub(super) type Terminal = Arc<AsyncFd<File>>;

fn size(cols: u16, rows: u16) -> libc::winsize {
    libc::winsize {
        ws_col: cols.clamp(1, 512),
        ws_row: rows.clamp(1, 256),
        ws_xpixel: 0,
        ws_ypixel: 0,
    }
}

pub(super) fn attach(cmd: &mut Command, cols: u16, rows: u16) -> io::Result<Terminal> {
    let (mut master, mut slave) = (-1, -1);
    // SAFETY: valid output pointers, default terminal settings and an initialized size.
    let (master, slave) = unsafe {
        if libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size(cols, rows),
        ) < 0
        {
            return Err(io::Error::last_os_error());
        }
        (File::from_raw_fd(master), File::from_raw_fd(slave))
    };
    // SAFETY: descriptors remain open while setting flags. The child receives
    // only its stdio copies of the slave, never a copy of the master.
    unsafe {
        for fd in [master.as_raw_fd(), slave.as_raw_fd()] {
            if libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) < 0 {
                return Err(io::Error::last_os_error());
            }
        }
        if libc::fcntl(master.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    cmd.stdin(slave.try_clone()?)
        .stdout(slave.try_clone()?)
        .stderr(slave);
    // SAFETY: only session setup syscalls between fork and exec. The stdio
    // descriptors have been installed by Command before this closure runs.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    // SAFETY: `master` uniquely owns the open PTY descriptor and moves into
    // the AsyncFd, staying open and referring to the same file description for
    // the AsyncFd's entire lifetime.
    Ok(Arc::new(unsafe { AsyncFd::register(master) }?))
}

pub(super) fn resize(term: &Terminal, cols: u16, rows: u16) -> io::Result<()> {
    // SAFETY: the terminal and the size remain valid for this ioctl.
    if unsafe { libc::ioctl(term.as_raw_fd(), libc::TIOCSWINSZ as _, &size(cols, rows)) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) async fn read(term: &Terminal, bytes: &mut [u8]) -> io::Result<usize> {
    loop {
        let mut ready = term.readable().await?;
        if let Ok(result) = ready.try_io(|fd| fd.get_ref().read(bytes)) {
            return result;
        }
    }
}

pub(super) async fn write(term: &Terminal, mut bytes: &[u8]) -> io::Result<()> {
    while !bytes.is_empty() {
        let mut ready = term.writable().await?;
        if let Ok(n) = ready.try_io(|fd| fd.get_ref().write(bytes)) {
            let n = n?;
            if n == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            bytes = &bytes[n..];
        }
    }
    Ok(())
}
