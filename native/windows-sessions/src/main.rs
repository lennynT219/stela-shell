#[cfg(windows)]
mod bridge;
mod framing;
#[cfg(windows)]
mod pipes;
#[cfg(windows)]
mod security;
#[cfg(windows)]
mod state;
#[cfg(windows)]
mod write_rules;
fn main() {
    #[cfg(windows)]
    if std::env::args_os().len() == 2
        && std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--write-rules-v1"))
    {
        if write_rules::run().is_ok() {
            return;
        }
        eprintln!("stela-sessions: Windows write rules unavailable");
        std::process::exit(125);
    }
    #[cfg(windows)]
    if bridge::run().is_err() {
        // Never echo a frame, profile, capability, message or command argument.
        eprintln!("stela-sessions: native bridge failed");
        std::process::exit(125);
    }
    #[cfg(not(windows))]
    {
        eprintln!("stela-sessions is Windows-only");
        std::process::exit(125);
    }
}
