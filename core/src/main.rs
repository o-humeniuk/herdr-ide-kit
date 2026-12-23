//! Optional local worker. The endpoint lives beside the executable while running.
mod hook;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::net::{TcpListener, TcpStream};
use std::{
    collections::HashMap,
    env, fs,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;

const MAX: usize = 8 * 1024 * 1024;
const LIMIT: usize = 600;

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

// The worker outlives its launcher. Handed the launcher's own stdout, it would keep a caller that reads that pipe to
// its end waiting until the worker exits.
#[cfg(windows)]
fn keep_own_handles() {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetStdHandle(which: u32) -> *mut c_void;
        fn SetHandleInformation(handle: *mut c_void, mask: u32, flags: u32) -> i32;
    }
    const HANDLE_FLAG_INHERIT: u32 = 1;
    // STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE
    for which in [-10_i32, -11, -12] {
        // SAFETY: plain Win32 calls on this process's own standard handles; a missing one is skipped.
        unsafe {
            let handle = GetStdHandle(which as u32);
            if !handle.is_null() && handle as isize != -1 {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }
}
#[cfg(not(windows))]
fn keep_own_handles() {}

// Read while Git runs. A noisy grep stops at the mod's result cap.
// `input`: what it reads. `grep`: 1 is "nothing found", not a failure.
fn git(dir: &str, args: &[&str], input: Option<String>, grep: bool) -> Option<String> {
    let mut child = hidden(&mut Command::new("git"))
        .current_dir(dir)
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.quotepath=false",
        ])
        .args(args)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    if let (Some(text), Some(mut pipe)) = (input, child.stdin.take()) {
        thread::spawn(move || pipe.write_all(text.as_bytes()));
    }
    let limit = if args.contains(&"check-ignore") { usize::MAX } else { LIMIT };
    let stdout = child.stdout.take()?;
    let reader = thread::spawn(move || -> io::Result<_> {
        let mut input = BufReader::new(stdout.take(MAX as u64 + 1));
        let mut out = Vec::new();
        let mut capped = false;
        if grep {
            for i in 1..=limit {
                if input.read_until(b'\n', &mut out)? == 0 {
                    break;
                }
                capped = i == limit && out.ends_with(b"\n");
            }
        } else {
            input.read_to_end(&mut out)?;
        }
        Ok((out, capped))
    });
    let Ok(Some(status)) = child.wait_timeout(Duration::from_secs(20)) else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let (out, capped) = reader.join().ok()?.ok()?;
    if out.len() > MAX || !(status.success() || capped || (grep && status.code() == Some(1))) {
        return None;
    }
    String::from_utf8(out).ok()
}

struct Index {
    paths: String,
    lower: Vec<String>,
    id: u64,
}
static REQUESTS: AtomicU64 = AtomicU64::new(0);

impl Index {
    fn new(paths: String) -> Self {
        let lower = paths
            .split_terminator('\0')
            .map(str::to_ascii_lowercase)
            .collect();
        // Cached dialogs can outlive the worker. Only reuse their offsets for identical lists.
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        paths.hash(&mut hasher);
        Self {
            paths,
            lower,
            id: hasher.finish() & ((1 << 53) - 1),
        }
    }

    // A superset of the JS scorer's matches. Keep Unicode and prefix-sensitive
    // cases for its exact word-boundary, initials and highlight rules.
    fn candidates(&self, words: &[Value]) -> Option<Value> {
        let words = words
            .iter()
            .map(Value::as_str)
            .collect::<Option<Vec<_>>>()?;
        if words.is_empty() || words.iter().any(|s| !s.is_ascii() || s.len() > 256) {
            return None;
        }
        let mut hits = Vec::new();
        for (i, path) in self.lower.iter().enumerate() {
            let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
            if !path.is_ascii()
                || words.iter().all(|word| {
                    let mut chars = name.bytes();
                    folder.contains(word) || word.bytes().all(|b| chars.any(|c| c == b))
                })
            {
                hits.push(i);
            }
        }
        Some(json!(hits))
    }
}

#[derive(Default)]
struct Repo {
    generation: Arc<AtomicU64>,
    watch: Option<RecommendedWatcher>,
    index: Option<(u64, Instant, Index)>,
    status: Option<(u64, Instant, String)>,
}

impl Repo {
    fn open(dir: &str) -> Self {
        let mut repo = Self::default();
        let generation = repo.generation.clone();
        // Linked worktrees have a separate index outside the watched folder.
        if Path::new(dir).join(".git").is_dir() {
            if let Ok(mut watcher) = notify::recommended_watcher(move |_event| {
                generation.fetch_add(1, Ordering::Relaxed);
            }) {
                if watcher
                    .watch(Path::new(dir), RecursiveMode::Recursive)
                    .is_ok()
                {
                    repo.watch = Some(watcher);
                }
            }
        }
        repo
    }

    fn read(&mut self, dir: &str, req: &Value) -> Option<Value> {
        let generation = self.generation.load(Ordering::Relaxed);
        let valid = |v: u64, time: Instant, secs| {
            self.watch.is_some() && v == generation && time.elapsed() < Duration::from_secs(secs)
        };
        match req["op"].as_str()? {
            "status" => {
                if req["fresh"] != true {
                    if let Some((v, at, text)) = &self.status {
                        if valid(*v, *at, 2) {
                            return Some(json!(text));
                        }
                    }
                }
                let status = git(
                    dir,
                    &[
                        "status",
                        "--porcelain=v1",
                        "-z",
                        "--no-renames",
                        "--untracked-files=all",
                    ],
                    None,
                    false,
                )?;
                self.status = Some((generation, Instant::now(), status));
                Some(json!(self.status.as_ref()?.2))
            }
            "index" => {
                if !self
                    .index
                    .as_ref()
                    .is_some_and(|(v, time, _)| valid(*v, *time, 30))
                {
                    let paths = git(dir, &["ls-files", "-z", "--cached"], None, false)?;
                    self.index = Some((generation, Instant::now(), Index::new(paths)));
                }
                let index = &self.index.as_ref()?.2;
                Some(json!({"id":index.id, "paths":index.paths}))
            }
            "candidates" => {
                let (_, _, index) = self.index.as_ref()?;
                if req["id"].as_u64()? != index.id {
                    return None;
                }
                index.candidates(req["words"].as_array()?)
            }
            _ => None,
        }
    }
}

type Repos = Mutex<HashMap<String, Arc<Mutex<Repo>>>>;

// The end of a file that grows: from byte `from`, or its last `lines`. {size: where it was read to, text, all: its size}.
// A character or, with `from`, nothing else is cut in two: what is left out is read the next time.
fn tail(path: &str, req: &Value) -> Option<Value> {
    let mut file = fs::File::open(path).ok()?;
    let all = file.metadata().ok()?.len();
    let from = match req["from"].as_u64() {
        Some(from) if from > all => return Some(json!({"size": all, "text": "", "all": all, "shorter": true})),
        Some(from) => from,
        None => all.saturating_sub(MAX as u64 / 2),
    };
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut data = Vec::new();
    file.take(MAX as u64 / 2).read_to_end(&mut data).ok()?;
    if let Err(e) = std::str::from_utf8(&data) {
        if e.error_len().is_none() {
            data.truncate(e.valid_up_to());
        }
    }
    let size = from + data.len() as u64;
    let mut text = &data[..];
    if req["from"].is_null() {
        let lines = req["lines"].as_u64().unwrap_or(1000) as usize;
        let body = text.strip_suffix(b"\n").unwrap_or(text);
        if let Some((i, _)) = body.iter().enumerate().rev().filter(|(_, b)| **b == b'\n').nth(lines.saturating_sub(1)) {
            text = &text[i + 1..];
        }
    }
    Some(json!({"size": size, "text": String::from_utf8_lossy(text), "all": all}))
}

fn execute(repos: &Repos, req: &Value) -> Option<Value> {
    let dir = req["dir"].as_str()?;
    if !Path::new(dir).is_absolute() {
        return None;
    }
    match req["op"].as_str()? {
        "tail" => tail(dir, req),
        "list" => {
            let mut entries = Vec::new();
            let mut git = false;
            for entry in fs::read_dir(dir).ok()? {
                let entry = entry.ok()?;
                let name = entry.file_name().into_string().ok()?;
                if name == ".git" {
                    git = true;
                    continue;
                }
                let kind = entry.file_type().ok()?;
                let folder = kind.is_dir() || (kind.is_symlink() && entry.path().is_dir());
                entries.push((name, folder));
                if entries.len() > 20000 {
                    return None;
                }
            }
            Some(json!({"entries": entries, "git": git}))
        }
        "grep" => {
            let mut args = vec![
                "--literal-pathspecs",
                "grep",
                "-n",
                "--column",
                "-I",
                "-z",
                "--no-color",
                "--max-count=20",
            ];
            args.push(if req["regex"] == true { "-E" } else { "-F" });
            if req["ignoreCase"] == true {
                args.push("-i");
            }
            if req["word"] == true {
                args.push("-w");
            }
            args.push(if req["cached"] == true {
                "--cached"
            } else {
                "--untracked"
            });
            args.extend(["-e", req["query"].as_str()?]);
            if let Some(paths) = req["paths"].as_array() {
                args.push("--");
                for p in paths {
                    args.push(p.as_str()?);
                }
            }
            git(dir, &args, None, true).map(Value::String)
        }
        "status" | "index" | "candidates" => {
            // Fresh reads need no watcher or repository cache. In particular,
            // opening a recursive Windows watch can delay the first status.
            if req["op"] == "status" && req["fresh"] == true {
                return git(
                    dir,
                    &[
                        "status",
                        "--porcelain=v1",
                        "-z",
                        "--no-renames",
                        "--untracked-files=all",
                    ],
                    None,
                    false,
                )
                .map(Value::String);
            }
            let repo = {
                let mut table = repos.lock().ok()?;
                if table.len() >= 8 && !table.contains_key(dir) {
                    let key = table.keys().next()?.clone();
                    table.remove(&key);
                }
                table
                    .entry(dir.to_string())
                    .or_insert_with(|| Arc::new(Mutex::new(Repo::open(dir))))
                    .clone()
            };
            let result = repo.lock().ok()?.read(dir, req);
            result
        }
        _ => None,
    }
}

// Send headers and body together with Nagle disabled. Small responses otherwise
// incur a delayed ACK on Windows loopback.
fn serve(mut stream: TcpStream, token: &str, repos: &Repos, stop: &mpsc::Sender<()>) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut stopping = false;
    let result = (|| -> io::Result<()> {
        let mut reader = BufReader::new(stream.try_clone()?);
        let mut header = Vec::new();
        loop {
            let mut line = Vec::new();
            let n = reader.by_ref().take(8193).read_until(b'\n', &mut line)?;
            if n == 0 || header.len() + n > 8192 {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "header"));
            }
            header.extend_from_slice(&line);
            if line == b"\r\n" {
                break;
            }
        }
        let header = std::str::from_utf8(&header)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "header"))?;
        let mut lines = header.split("\r\n");
        let mut allowed = lines.next().is_some_and(|s| s == "POST /v1 HTTP/1.1");
        let mut length = None;
        let mut authenticated = false;
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                let value = value.trim();
                if name.eq_ignore_ascii_case("origin")
                    || name.eq_ignore_ascii_case("transfer-encoding")
                {
                    allowed = false;
                }
                if name.eq_ignore_ascii_case("x-herdr-kit") {
                    authenticated = value == token;
                }
                if name.eq_ignore_ascii_case("content-length") {
                    length = value.parse::<usize>().ok();
                }
            }
        }
        // Read the body before a refusal too: Windows resets a connection closed with unread data, and the answer is lost.
        let length = length.filter(|n| *n <= 256 * 1024);
        let mut body = vec![0; length.unwrap_or(0)];
        reader.read_exact(&mut body)?;
        let answer = if allowed && authenticated && length.is_some() {
            serde_json::from_slice::<Value>(&body).ok().and_then(|req| {
                // An installer cannot replace a running .exe on Windows: it asks the worker to go first.
                if req["op"] == "stop" {
                    stopping = true;
                    return Some(json!(true));
                }
                if req["op"] == "stats" {
                    return Some(json!({"requests": REQUESTS.load(Ordering::Relaxed)}));
                }
                let value = execute(repos, &req)?;
                REQUESTS.fetch_add(1, Ordering::Relaxed);
                Some(value)
            })
        } else {
            stream.write_all(
                b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )?;
            return Ok(());
        };
        let body = json!(answer).to_string();
        let response = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
        stream.write_all(response.as_bytes())
    })();
    let _ = result;
    if stopping {
        let _ = stop.send(());
    }
}

fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    match env::args().nth(1).as_deref() {
        Some("hook") => hook::hook(env::args().nth(2)),
        Some("statusline") => hook::statusline(&env::args().collect::<Vec<_>>()),
        Some("version") => println!("{}", env!("CARGO_PKG_VERSION")),
        Some("start") => {
            // Pass the ephemeral endpoint to Herdr once, then close the launcher's pipes.
            keep_own_handles();
            let mut child = hidden(&mut Command::new(env::current_exe()?))
                .arg("shared")
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .stdout(Stdio::piped())
                .spawn()?;
            let mut line = String::new();
            BufReader::new(child.stdout.take().unwrap()).read_line(&mut line)?;
            if line.is_empty() {
                return Err("worker did not start".into());
            }
            print!("{line}");
        }
        Some(mode @ ("serve" | "shared")) => {
            let file = env::current_exe()?.with_extension("endpoint");
            let mut owner = None;
            if mode == "shared" {
                // Different mod VMs can race on first use. The lock dies with the worker.
                let lock = fs::OpenOptions::new()
                    .create(true)
                    .truncate(false)
                    .write(true)
                    .open(file.with_extension("lock"))?;
                if lock.try_lock().is_err() {
                    for _ in 0..30 {
                        if let Ok(line) = fs::read_to_string(&file) {
                            if serde_json::from_str::<Value>(&line).is_ok() {
                                println!("{line}");
                                return Ok(());
                            }
                        }
                        thread::sleep(Duration::from_millis(20));
                    }
                    return Err("worker is busy".into());
                }
                owner = Some(lock);
            }
            let server = Arc::new(TcpListener::bind("127.0.0.1:0")?);
            let port = server.local_addr()?.port();
            let mut bytes = [0_u8; 32];
            getrandom::fill(&mut bytes).map_err(|_| "no randomness")?;
            let token = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
            let endpoint = json!({"port":port, "token":token}).to_string();
            if owner.is_some() {
                fs::write(&file, &endpoint)?;
            }
            println!("{endpoint}");
            io::stdout().flush()?;
            let repos = Arc::new(Repos::default());
            let last = Arc::new(Mutex::new(Instant::now()));
            let (stop, stopped) = mpsc::channel();
            for _ in 0..6 {
                let (server, repos, token, last, stop) = (
                    server.clone(),
                    repos.clone(),
                    token.clone(),
                    last.clone(),
                    stop.clone(),
                );
                thread::spawn(move || {
                    while let Ok((stream, _)) = server.accept() {
                        *last.lock().unwrap() = Instant::now();
                        serve(stream, &token, &repos, &stop);
                    }
                });
            }
            loop {
                if stopped.recv_timeout(Duration::from_secs(15)).is_ok() {
                    break;
                }
                if last.lock().unwrap().elapsed() > Duration::from_secs(300) {
                    break;
                }
            }
            if owner.is_some() {
                let _ = fs::remove_file(file);
            }
        }
        _ => return Err("expected start, serve, hook, statusline or version".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidates_keep_initials_folders_and_unicode() {
        let index = Index::new("src/FileTransferObject.js\0other/foo.js\0src/план.txt\0".into());
        assert_eq!(
            index.candidates(&[json!("fto"), json!("src")]),
            Some(json!([0, 2]))
        );
        assert_eq!(index.candidates(&[json!("п")]), None);
    }

    #[test]
    fn no_general_command_endpoint() {
        assert_eq!(
            execute(
                &Repos::default(),
                &json!({"op":"exec", "dir":env::current_dir().unwrap()})
            ),
            None
        );
    }
}
