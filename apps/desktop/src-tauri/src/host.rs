use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRecordFile {
    pub pid: u32,
    pub port: u16,
    pub host: String,
    pub token: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostConnectionInfo {
    pub base_url: String,
    pub token: String,
    pub pid: u32,
    pub port: u16,
    pub version: String,
    pub managed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostHealthPayload {
    pub ok: bool,
    pub version: Option<String>,
    pub pid: Option<u32>,
    pub port: Option<u16>,
    pub project_root: Option<String>,
}

pub struct ManagedHost {
    pub info: HostConnectionInfo,
    pub child: Option<Child>,
}

pub fn home_state_dir() -> PathBuf {
    if let Ok(override_dir) = env::var("HC_HOME_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let home = env::var("USERPROFILE")
        .or_else(|_| env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".headless-cinema")
}

pub fn read_host_record() -> Option<HostRecordFile> {
    let path = home_state_dir().join("host.json");
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<HostRecordFile>(&raw).ok()
}

fn decode_chunked_body(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some((size_line, after_size)) = rest.split_once("\r\n") {
        let hex = size_line.split(';').next().unwrap_or("").trim();
        let Ok(len) = usize::from_str_radix(hex, 16) else {
            return raw.to_string();
        };
        if len == 0 {
            break;
        }
        if after_size.len() < len {
            out.push_str(after_size);
            break;
        }
        out.push_str(&after_size[..len]);
        rest = after_size[len..].strip_prefix("\r\n").unwrap_or(&after_size[len..]);
    }
    out
}

fn loopback_http(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    bearer: Option<&str>,
) -> Option<(u16, String)> {
    let ip = if host == "localhost" || host.is_empty() {
        "127.0.0.1"
    } else {
        host
    };
    let addr: SocketAddr = format!("{ip}:{port}").parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(1200)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1200)));

    let auth_line = match bearer {
        Some(t) if !t.is_empty() => format!("Authorization: Bearer {t}\r\n"),
        _ => String::new(),
    };
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {ip}:{port}\r\n{auth_line}Content-Length: 0\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;

    let mut buf = Vec::new();
    let _ = stream.read_to_end(&mut buf);
    let raw = String::from_utf8_lossy(&buf);
    let (headers, raw_body) = raw.split_once("\r\n\r\n")?;
    let status_code = headers
        .lines()
        .next()?
        .split_whitespace()
        .nth(1)?
        .parse::<u16>()
        .ok()?;
    let is_chunked = headers
        .lines()
        .any(|l| l.to_ascii_lowercase().contains("transfer-encoding") && l.to_ascii_lowercase().contains("chunked"));
    let body = if is_chunked {
        decode_chunked_body(raw_body)
    } else {
        raw_body.to_string()
    };
    Some((status_code, body))
}

pub fn probe_health(host: &str, port: u16) -> Option<HostHealthPayload> {
    let (status, body) = loopback_http(host, port, "GET", "/api/health", None)?;
    if status != 200 {
        return None;
    }
    let parsed = serde_json::from_str::<HostHealthPayload>(&body).ok()?;
    if parsed.ok {
        Some(parsed)
    } else {
        None
    }
}

fn node_major_version(node_exe: &Path) -> Option<u32> {
    let mut cmd = Command::new(node_exe);
    cmd.arg("-v").stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let txt = String::from_utf8_lossy(&out.stdout);
    let clean = txt.trim().trim_start_matches('v');
    clean.split('.').next()?.parse::<u32>().ok()
}

fn find_node_binary(app: &AppHandle) -> Result<PathBuf, String> {
    let bin_name = if cfg!(windows) { "node.exe" } else { "node" };

    // 1. Bundled runtime inside Tauri resource_dir/node/node(.exe)
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("node").join(bin_name);
        if bundled.exists() {
            return Ok(bundled);
        }
    }

    // 2. Staged dev runtime in apps/desktop/src-tauri/resources/node/
    let staged = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("node")
        .join(bin_name);
    if staged.exists() {
        return Ok(staged);
    }

    // 3. System PATH `node` (>= 22 required for built-in node:sqlite)
    let sys_node = PathBuf::from(bin_name);
    if let Some(major) = node_major_version(&sys_node) {
        if major >= 22 {
            return Ok(sys_node);
        }
        return Err(format!(
            "检测到系统 Node v{major}，但 hc-host 需要 Node >= 22（内置 node:sqlite）。请安装 Node 22+ 或随包构建 Node 运行时。"
        ));
    }

    Err("未找到随包或系统 PATH 中的 Node >= 22 运行时，无法启动 hc-host。".to_string())
}

fn find_harness_entry(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(explicit) = env::var("HC_HARNESS_ENTRY") {
        let p = PathBuf::from(explicit.trim());
        if p.exists() {
            return Ok(p);
        }
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("harness").join("dist").join("cli.js");
        if bundled.exists() {
            return Ok(bundled);
        }
    }

    if let Ok(exe) = env::current_exe() {
        for anc in exe.ancestors().take(7) {
            let candidate = anc.join("packages").join("harness").join("dist").join("cli.js");
            if candidate.exists() {
                return Ok(candidate);
            }
        }
    }

    let dev_candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
        .join("packages")
        .join("harness")
        .join("dist")
        .join("cli.js");
    if dev_candidate.exists() {
        return Ok(dev_candidate);
    }

    Err("未找到 packages/harness/dist/cli.js，请先执行 npm run build:harness。".to_string())
}

fn find_resources_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(explicit) = env::var("HC_RESOURCES_DIR") {
        let p = PathBuf::from(explicit.trim());
        if p.exists() {
            return Some(p);
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        if res_dir.join("packs").exists() {
            return Some(res_dir);
        }
    }
    let dev_res = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
        .join("resources");
    if dev_res.join("packs").exists() {
        return Some(dev_res);
    }
    None
}

/// dsh-Go style host bootstrap:
/// 1. Reuse healthy `hc-host` discovered in `~/.headless-cinema/host.json`.
/// 2. Otherwise spawn `node <cli.js> daemon --port 3777` and wait for `/api/health`.
pub fn ensure_host_running(app: &AppHandle) -> Result<ManagedHost, String> {
    if let Some(rec) = read_host_record() {
        if let Some(health) = probe_health(&rec.host, rec.port) {
            if health.pid.is_none() || health.pid == Some(rec.pid) {
                return Ok(ManagedHost {
                    info: HostConnectionInfo {
                        base_url: format!("http://{}:{}", rec.host, rec.port),
                        token: rec.token,
                        pid: rec.pid,
                        port: rec.port,
                        version: rec.version,
                        managed: false,
                    },
                    child: None,
                });
            }
        }
    }

    let node_bin = find_node_binary(app)?;
    let cli_entry = find_harness_entry(app)?;
    let home_dir = home_state_dir();
    let _ = fs::create_dir_all(&home_dir);
    let log_path = home_dir.join("desktop-host.log");

    let mut cmd = Command::new(&node_bin);
    cmd.arg(&cli_entry)
        .arg("daemon")
        .arg("--port")
        .arg("3777")
        .current_dir(&home_dir)
        .stdin(Stdio::null());

    if let Ok(log_file) = fs::File::create(&log_path) {
        if let Ok(err_file) = log_file.try_clone() {
            cmd.stdout(Stdio::from(log_file)).stderr(Stdio::from(err_file));
        } else {
            cmd.stdout(Stdio::null()).stderr(Stdio::from(log_file));
        }
    } else {
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
    }

    if let Some(res_dir) = find_resources_dir(app) {
        cmd.env("HC_RESOURCES_DIR", res_dir);
    }

    // macOS GUI apps launched from Finder inherit a minimal PATH without Homebrew or Blender.app.
    #[cfg(target_os = "macos")]
    {
        let existing_path = env::var("PATH").unwrap_or_default();
        let extra = "/opt/homebrew/bin:/usr/local/bin:/Applications/Blender.app/Contents/MacOS";
        let merged = if existing_path.is_empty() {
            extra.to_string()
        } else {
            format!("{extra}:{existing_path}")
        };
        cmd.env("PATH", merged);
    }

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 hc-host 失败 ({}): {e}", node_bin.display()))?;
    let spawned_pid = child.id();

    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if let Some(rec) = read_host_record() {
            if rec.pid == spawned_pid {
                if let Some(health) = probe_health(&rec.host, rec.port) {
                    if health.pid.is_none() || health.pid == Some(spawned_pid) {
                        return Ok(ManagedHost {
                            info: HostConnectionInfo {
                                base_url: format!("http://{}:{}", rec.host, rec.port),
                                token: rec.token,
                                pid: rec.pid,
                                port: rec.port,
                                version: rec.version,
                                managed: true,
                            },
                            child: Some(child),
                        });
                    }
                }
            }
        }
        if let Ok(Some(exit_status)) = child.try_wait() {
            // Exit code 3 means another healthy host won the single-instance race -> re-read host.json
            if exit_status.code() == Some(3) {
                if let Some(rec) = read_host_record() {
                    if let Some(health) = probe_health(&rec.host, rec.port) {
                        if health.pid.is_none() || health.pid == Some(rec.pid) {
                            return Ok(ManagedHost {
                                info: HostConnectionInfo {
                                    base_url: format!("http://{}:{}", rec.host, rec.port),
                                    token: rec.token,
                                    pid: rec.pid,
                                    port: rec.port,
                                    version: rec.version,
                                    managed: false,
                                },
                                child: None,
                            });
                        }
                    }
                }
            }
            return Err(format!("hc-host 启动期间提前退出（exit={exit_status}）"));
        }
        thread::sleep(Duration::from_millis(120));
    }

    let _ = child.kill();
    Err("等待 hc-host /api/health 就绪超时（15 秒）。".to_string())
}

pub fn stop_managed_host(managed: &mut Option<ManagedHost>) {
    let Some(mut host) = managed.take() else {
        return;
    };

    // Always try graceful authenticated /api/shutdown first
    if host.info.managed {
        let _ = loopback_http(
            "127.0.0.1",
            host.info.port,
            "POST",
            "/api/shutdown",
            Some(&host.info.token),
        );
        if let Some(ref mut child) = host.child {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                thread::sleep(Duration::from_millis(80));
            }
            let _ = child.kill();
        }
    }
}
