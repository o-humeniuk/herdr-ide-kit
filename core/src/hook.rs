//! The agents' hooks and Claude Code's status line, as hooks/*.py do them: the same files in the same form, so both can
//! run side by side. Python and its shell cost five times the work itself.
use serde_json::{json, Map, Value};
use std::{
    env,
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const KEEP: usize = 200;
const MAX_AGE_MS: i64 = 24 * 60 * 60 * 1000;
// A file created this recently is still shown as new after an edit.
const NEW_MS: i64 = 30 * 60 * 1000;
const SESSIONS: usize = 12;
const SESSION_AGE_MS: i64 = 2 * 86_400_000;
const REST_MS: i64 = 30_000;
const PROMPT: usize = 160;
const FINISHED: [&str; 10] = [
    "completed", "complete", "done", "failed", "error", "killed", "stopped", "cancelled", "canceled", "exited",
];

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

fn home() -> PathBuf {
    PathBuf::from(env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default())
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v[key].as_str().filter(|s| !s.is_empty())
}

fn at(v: &Value) -> i64 {
    v["at"].as_f64().unwrap_or(0.0) as i64
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn terminal() -> Option<String> {
    env::var("HC_TERMINAL_ID").ok().filter(|s| !s.is_empty())
}

fn beside(target: &Path, end: &str) -> PathBuf {
    let mut name = target.as_os_str().to_owned();
    name.push(end);
    name.into()
}

/// Runs change holding <target>.lock, the lock the Python hooks take.
fn locked(target: &Path, change: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
    let lock = beside(target, ".lock");
    let mut held = false;
    for _ in 0..200 {
        match OpenOptions::new().write(true).create_new(true).open(&lock) {
            Ok(_) => {
                held = true;
                break;
            }
            Err(e) if matches!(e.kind(), io::ErrorKind::AlreadyExists | io::ErrorKind::PermissionDenied) => {
                // Left behind by a run that was stopped.
                let old = fs::metadata(&lock).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
                if old.is_some_and(|t| t > Duration::from_secs(5)) && fs::remove_file(&lock).is_ok() {
                    continue;
                }
                thread::sleep(Duration::from_millis(5));
            }
            Err(_) => break,
        }
    }
    // Without the lock after a second, write anyway: an entry that may be lost beats none.
    let done = change();
    if held {
        let _ = fs::remove_file(&lock);
    }
    done
}

/// Replaces target whole, trying again while a reader holds it (Windows refuses then).
fn write_json(target: &Path, data: &Value) -> io::Result<()> {
    let tmp = beside(target, &format!(".{}.tmp", std::process::id()));
    fs::write(&tmp, data.to_string())?;
    let mut done = fs::rename(&tmp, target);
    for _ in 0..24 {
        match &done {
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
                thread::sleep(Duration::from_millis(20));
                done = fs::rename(&tmp, target);
            }
            _ => break,
        }
    }
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done
}

fn read_json(path: &Path) -> Value {
    fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

/// cwd and path joined, without "." and "..".
fn full(cwd: &str, path: &str) -> String {
    let mut out = PathBuf::new();
    for part in Path::new(cwd).join(path).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            _ => out.push(part),
        }
    }
    out.to_string_lossy().into_owned()
}

fn same_name(path: &str) -> String {
    if cfg!(windows) { path.replace('/', "\\").to_lowercase() } else { path.to_string() }
}

/// (path, created) of a Claude Code edit tool. Only a Write that did not overwrite makes a new file.
fn written(event: &Value) -> Vec<(String, bool)> {
    let input = &event["tool_input"];
    let Some(path) = text(input, "file_path").or_else(|| text(input, "notebook_path")) else { return vec![] };
    let write = event["tool_name"].as_str().unwrap_or("Write") == "Write";
    vec![(path.to_string(), write && event["tool_response"]["type"] != "update")]
}

/// (path, created) of a Codex patch, each file once; none when the patch was refused.
fn patched(event: &Value) -> Vec<(String, bool)> {
    let Some(patch) = event["tool_input"]["command"].as_str() else { return vec![] };
    let refused = |r: &str| r.strip_prefix("Exit code: ").is_some_and(|r| !r.is_empty() && !r.starts_with('0'));
    if event["tool_response"].as_str().is_some_and(refused) {
        return vec![];
    }
    let mut found: Vec<(String, bool)> = vec![];
    let mut last = String::new();
    for line in patch.split('\n') {
        let Some((kind, path)) = line.strip_prefix("*** ").and_then(|l| l.split_once(": ")) else { continue };
        let path = path.trim_end();
        if path.is_empty() || !matches!(kind, "Add File" | "Update File" | "Move to") {
            continue;
        }
        if kind == "Move to" {
            found.retain(|(p, _)| *p != last); // renamed: the old name is gone
        }
        let created = kind != "Update File";
        match found.iter_mut().find(|(p, _)| p == path) {
            Some(had) => had.1 = created,
            None => found.push((path.to_string(), created)),
        }
        last = path.to_string();
    }
    found
}

fn edited(event: &Value, began: i64) -> io::Result<()> {
    let files = if event["tool_name"] == "apply_patch" { patched(event) } else { written(event) };
    if files.is_empty() {
        return Ok(());
    }
    let cwd = folder_of(event);
    let folder = home().join(".claude/run/herdr-recent");
    fs::create_dir_all(&folder)?;
    let target = folder.join("recent.json");
    locked(&target, || {
        let mut entries = match read_json(&target) {
            Value::Array(list) => list,
            _ => vec![],
        };
        let now = now();
        for (path, created) in &files {
            let path = full(&cwd, path);
            let same = same_name(&path);
            let (mut time, mut kind) = (began, if *created { "new" } else { "edit" });
            entries.retain(|e| {
                let Some(p) = text(e, "path") else { return false };
                if now - at(e) >= MAX_AGE_MS {
                    return false;
                }
                if same_name(p) != same {
                    return true;
                }
                time = time.max(at(e));
                if e["kind"].as_str().unwrap_or("new") == "new" && now - at(e) < NEW_MS {
                    kind = "new";
                }
                false
            });
            let mut entry = json!({"path": path, "at": time, "kind": kind});
            // The Herdr terminal of the agent that wrote it, so a view can tell agents apart.
            if let Some(t) = terminal() {
                entry["terminal"] = json!(t);
            }
            entries.push(entry);
        }
        let from = entries.len().saturating_sub(KEEP);
        write_json(&target, &Value::Array(entries.split_off(from)))
    })
}

fn folder_of(event: &Value) -> String {
    text(event, "cwd").map(str::to_string).unwrap_or_else(|| env::current_dir().unwrap_or_default().to_string_lossy().into_owned())
}

/// The turn's tasks as {type, what, status}; `running`: those that still run, without the status.
fn tasks(event: &Value, running: bool) -> Value {
    let mut out = vec![];
    for t in event["background_tasks"].as_array().into_iter().flatten().filter(|t| t.is_object()) {
        let status = t["status"].as_str().unwrap_or("");
        if running && FINISHED.contains(&status.to_lowercase().as_str()) {
            continue;
        }
        let what = ["description", "command", "agent_type"].iter().find_map(|k| text(t, k)).unwrap_or("");
        let mut task = json!({"type": text(t, "type").unwrap_or("task"), "what": cut(what, 120)});
        if !running {
            task["status"] = json!(status);
        }
        out.push(task);
    }
    out.truncate(20);
    Value::Array(out)
}

/// What the turn hook hands to its detached part, which stays in Python (`script --snap <job>`).
fn job(event: &Value, name: &str, began: i64) -> Option<Value> {
    // A resumed or compacted session is the one already kept.
    if name == "SessionStart" && !matches!(event["source"].as_str(), Some("startup" | "clear" | "fork")) {
        return None;
    }
    let transcript = text(event, "transcript_path");
    // Codex names its transcripts rollout-…; without one, its turns have an id.
    let codex = match transcript {
        Some(p) => p.replace('\\', "/").rsplit('/').next().is_some_and(|f| f.starts_with("rollout-")),
        None => event.get("turn_id").is_some(),
    };
    let mut job = json!({"event": name, "cwd": folder_of(event), "session": text(event, "session_id").unwrap_or("?"), "at": began,
        "terminal": terminal(), "agent": if codex { "codex" } else { "claude" }, "model": event["model"]});
    if name == "UserPromptSubmit" {
        let words = event["prompt"].as_str().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
        job["prompt"] = json!(cut(&words, PROMPT));
    }
    if name == "Stop" {
        if event.get("background_tasks").is_some() {
            job["tasks"] = tasks(event, true);
            job["background"] = tasks(event, false);
        }
        if let Some(p) = transcript {
            job["transcript"] = json!(p);
        }
    }
    Some(job)
}

fn turn(event: &Value, name: &str, began: i64, script: &str) -> io::Result<()> {
    let Some(job) = job(event, name, began) else { return Ok(()) };
    // Detached: the agent does not wait for it, and it outlives this process, whose own pipes it must not hold open.
    crate::keep_own_handles();
    let mut command = Command::new(if cfg!(windows) { "python" } else { "python3" });
    command.args(["-I", script, "--snap", &job.to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0000_0200 | 0x0800_0000); // CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    }
    command.spawn().map(|_| ())
}

/// `hook <script>`: the script is the Python one this stands in for. It names the hook in the agent's settings, and the
/// turn hook's detached part is run from it. A hook never fails its agent: errors end quietly.
pub fn hook(script: Option<String>) {
    let began = now();
    // A review Review started (reviewer.py) is no agent's work.
    if env::var_os("HERDR_IDE_KIT_REVIEWER").is_some_and(|v| !v.is_empty()) {
        return;
    }
    let mut raw = vec![];
    if io::stdin().read_to_end(&mut raw).is_err() {
        return;
    }
    let Ok(event) = serde_json::from_str::<Value>(&String::from_utf8_lossy(&raw)) else { return };
    let _ = match (event["hook_event_name"].as_str(), script) {
        (Some(name @ ("UserPromptSubmit" | "Stop" | "SessionStart")), Some(script)) => turn(&event, name, began, &script),
        (Some("PostToolUse") | None, _) => edited(&event, began),
        _ => Ok(()),
    };
}

fn timeless(limits: &Value, sessions: &Map<String, Value>) -> Value {
    let bare = |v: &Value| {
        let mut v = v.clone();
        if let Some(m) = v.as_object_mut() {
            m.remove("at");
        }
        v
    };
    json!([limits, sessions.iter().filter(|(_, v)| v.is_object()).map(|(k, v)| (k.clone(), bare(v))).collect::<Map<_, _>>()])
}

fn merge(target: &Path, event: &Value) -> io::Result<()> {
    let old = read_json(target);
    let now = now();
    // A window is absent from an event now and then: the one reported last stays.
    let mut limits = old["rate_limits"].as_object().cloned().unwrap_or_default();
    let mut time = old["at"].clone();
    for name in ["five_hour", "seven_day"] {
        if event["rate_limits"][name].is_object() {
            limits.insert(name.into(), event["rate_limits"][name].clone());
            time = json!(now);
        }
    }
    let told = old["sessions"].as_object().cloned().unwrap_or_default();
    let mut sessions = told.clone();
    let ident = text(event, "session_id");
    if let Some(id) = ident {
        let either = |a: &Value, b: &Value| if a.as_str().is_some_and(|s| !s.is_empty()) { a.clone() } else { b.clone() };
        sessions.insert(id.into(), json!({"at": now, "model": either(&event["model"]["display_name"], &event["model"]["id"]),
            "effort": event["effort"]["level"], "name": event["session_name"], "cwd": either(&event["workspace"]["current_dir"], &event["cwd"]),
            "project": event["workspace"]["project_dir"], "context": event["context_window"]["used_percentage"], "terminal": terminal()}));
    }
    let mut fresh: Vec<_> = sessions.into_iter().filter(|(_, v)| v.is_object() && now - at(v) < SESSION_AGE_MS).collect();
    fresh.sort_by_key(|(_, v)| -at(v));
    fresh.truncate(SESSIONS);
    let (limits, fresh) = (Value::Object(limits), fresh.into_iter().collect::<Map<_, _>>());
    // Each write wakes the views: a report that says nothing new is written every half minute at most.
    let last = ident.and_then(|id| told.get(id)).map_or(0, at);
    if last > 0 && now - last < REST_MS && timeless(&limits, &fresh) == timeless(&old["rate_limits"], &told) {
        return Ok(());
    }
    write_json(target, &json!({"at": time, "rate_limits": limits, "sessions": fresh}))
}

/// `statusline <script> [--then FILE]`: keeps the plan's limits, then runs the person's own status line, named in FILE.
pub fn statusline(args: &[String]) {
    let mut raw = vec![];
    let _ = io::stdin().read_to_end(&mut raw);
    if let Ok(event) = serde_json::from_str::<Value>(&String::from_utf8_lossy(&raw)) {
        let base = env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map_or_else(|| home().join(".claude"), PathBuf::from);
        let folder = base.join("run/herdr-usage");
        if event.is_object() && fs::create_dir_all(&folder).is_ok() {
            let target = folder.join("status.json");
            let _ = locked(&target, || merge(&target, &event));
        }
    }
    let then = args.iter().position(|a| a == "--then").and_then(|i| args.get(i + 1));
    let Some(line) = then.and_then(|f| fs::read_to_string(f).ok()) else { return };
    let line = line.trim();
    if line.is_empty() {
        return;
    }
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new(env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into()));
        // As Python's shell=True hands it over: cmd takes the outer quotes off.
        c.raw_arg(format!("/c \"{line}\"")).creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut c = Command::new("/bin/sh");
        c.args(["-c", line]);
        c
    };
    let Ok(mut child) = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn() else { return };
    if let Some(mut input) = child.stdin.take() {
        thread::spawn(move || input.write_all(&raw));
    }
    if let Ok(out) = child.wait_with_output() {
        let _ = io::stdout().write_all(&out.stdout);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_patch_names_its_files_once() {
        let event = |r: &str| json!({"tool_input": {"command": "*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: b.txt\r\n*** Move to: c.txt\n*** Update File: a.txt\n"}, "tool_response": r});
        assert_eq!(patched(&event("Exit code: 0")), [("a.txt".to_string(), false), ("c.txt".to_string(), true)]);
        assert!(patched(&event("Exit code: 1")).is_empty());
    }

    #[test]
    fn a_prompt_is_cut_by_characters() {
        let job = job(&json!({"prompt": "  план \n x ".repeat(100), "session_id": "s"}), "UserPromptSubmit", 1).unwrap();
        assert_eq!(job["prompt"].as_str().unwrap().chars().count(), PROMPT);
        assert!(super::job(&json!({"source": "resume"}), "SessionStart", 1).is_none());
    }
}
