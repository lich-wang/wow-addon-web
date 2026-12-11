use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Query, Request},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Json, Response},
    routing::{get, post},
    Router,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Cursor},
    path::{Path, PathBuf},
};
use sysinfo::System;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};

const PORT: u16 = 24642;
pub const MAX_INSTALL_BODY_BYTES: usize = 256 * 1024 * 1024;

/// 同一时间只允许一个 zip 安装任务解压，避免两个请求交错写同一个 AddOns 目录、
/// 留下「半个旧版 + 半个新版」的混合目录。请求体仍会先各自缓冲，
/// 所以这里只保证解压阶段的互斥；锁在 spawn_blocking 内获取，用普通 std 互斥量即可。
static INSTALL_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
static COMPLETED_BATCHES: std::sync::OnceLock<std::sync::Mutex<std::collections::VecDeque<(String, usize)>>> =
    std::sync::OnceLock::new();
const MAX_COMPLETED_BATCHES: usize = 256;

pub fn extract_zip_bytes_dedup(
    target_dir: &Path,
    zip_bytes: &[u8],
    batch_id: Option<&str>,
) -> Result<usize, (StatusCode, String)> {
    let install_lock = INSTALL_LOCK.get_or_init(|| std::sync::Mutex::new(()));
    let _install_guard = install_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let normalized_id = batch_id.map(str::trim).filter(|s| !s.is_empty());
    if let Some(id) = normalized_id {
        let completed = COMPLETED_BATCHES.get_or_init(|| std::sync::Mutex::new(std::collections::VecDeque::new()));
        let guard = completed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((_, cached_count)) = guard.iter().find(|(seen_id, _)| seen_id == id) {
            return Ok(*cached_count);
        }
    }

    let cursor = Cursor::new(zip_bytes);
    let mut zip = zip::ZipArchive::new(cursor)
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("Invalid ZIP archive: {}", e)))?;

    for i in 0..zip.len() {
        let file = zip
            .by_index(i)
            .map_err(|e| (StatusCode::BAD_REQUEST, format!("Failed to read zip entry: {}", e)))?;
        if file.enclosed_name().is_none() {
            return Err((StatusCode::BAD_REQUEST, "Zip contains unsafe relative paths".to_string()));
        }
    }

    let file_count = zip.len();
    zip.extract(target_dir)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Extract error: {}", e)))?;

    if let Some(id) = normalized_id {
        let completed = COMPLETED_BATCHES.get_or_init(|| std::sync::Mutex::new(std::collections::VecDeque::new()));
        let mut guard = completed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.len() >= MAX_COMPLETED_BATCHES {
            guard.pop_front();
        }
        guard.push_back((id.to_string(), file_count));
    }

    Ok(file_count)
}

pub fn lookup_completed_batch(batch_id: Option<&str>) -> Option<usize> {
    let id = batch_id.map(str::trim).filter(|s| !s.is_empty())?;
    let install_lock = INSTALL_LOCK.get_or_init(|| std::sync::Mutex::new(()));
    let _install_guard = install_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let completed =
        COMPLETED_BATCHES.get_or_init(|| std::sync::Mutex::new(std::collections::VecDeque::new()));
    let guard = completed
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard
        .iter()
        .find(|(seen_id, _)| seen_id == id)
        .map(|(_, count)| *count)
}

pub fn extract_zip_bytes(target_dir: &Path, zip_bytes: &[u8]) -> Result<usize, (StatusCode, String)> {
    extract_zip_bytes_dedup(target_dir, zip_bytes, None)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WowInstallation {
    pub name: String,
    pub flavor: String,
    pub addons_path: String,
    pub game_root: String,
    pub is_running: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AddonInfo {
    pub id: String,
    pub name: String,
    pub raw_title: String,
    pub version: String,
    pub author: String,
    pub notes: String,
    pub interface_version: String,
    pub curse_id: Option<String>,
    pub wago_id: Option<String>,
    pub folder_name: String,
    pub dependencies: Vec<String>,
    pub file_count: usize,
    pub total_size: u64,
    pub modified_time: u64,
    pub status: String,
}

#[derive(Deserialize)]
struct AddonsQuery {
    path: Option<String>,
}

#[derive(Deserialize)]
struct InstallZipQuery {
    path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteRequest {
    addons_path: String,
    folder_name: String,
}

#[derive(Deserialize)]
struct OpenFolderRequest {
    path: String,
}

fn clean_wow_string(s: &str) -> String {
    let re_color_block = Regex::new(r"\|c[0-9a-fA-F]{8}(.*?)\|r").unwrap();
    let re_color_tag = Regex::new(r"\|c[0-9a-fA-F]{8}").unwrap();
    let re_texture = Regex::new(r"(?i)\|T.*?\|t").unwrap();

    let step1 = re_color_block.replace_all(s, "$1");
    let step2 = re_color_tag.replace_all(&step1, "");
    let step3 = step2.replace("|r", "");
    let step4 = re_texture.replace_all(&step3, "");
    step4.trim().to_string()
}

fn check_running_wow_exes() -> Vec<String> {
    let mut sys = System::new();
    sys.refresh_processes();
    let mut list = Vec::new();

    for (_pid, p) in sys.processes() {
        let name_str = p.name().to_lowercase();
        if (name_str.starts_with("wow") || name_str.contains("warcraft"))
            && !name_str.contains("agent")
            && !name_str.contains("helper")
        {
            if let Some(exe) = p.exe() {
                list.push(exe.to_string_lossy().to_string());
            } else {
                list.push(name_str);
            }
        }
    }

    list
}

pub fn find_wow_installations() -> Vec<WowInstallation> {
    let mut candidates = Vec::new();

    #[cfg(target_os = "windows")]
    {
        candidates.push(r"C:\Program Files (x86)\World of Warcraft".to_string());
        candidates.push(r"C:\Program Files\World of Warcraft".to_string());
        candidates.push(r"C:\World of Warcraft".to_string());
        candidates.push(r"D:\World of Warcraft".to_string());
        candidates.push(r"E:\World of Warcraft".to_string());
        candidates.push(r"D:\Games\World of Warcraft".to_string());
        candidates.push(r"E:\Games\World of Warcraft".to_string());
        candidates.push(r"F:\World of Warcraft".to_string());
        if let Ok(userprofile) = std::env::var("USERPROFILE") {
            candidates.push(format!(r"{}\games\网络游戏\World of Warcraft", userprofile));
            candidates.push(format!(r"{}\games\World of Warcraft", userprofile));
            candidates.push(format!(r"{}\Games\World of Warcraft", userprofile));
        }
    }

    #[cfg(target_os = "macos")]
    {
        candidates.push("/Applications/World of Warcraft".to_string());
        if let Ok(home) = std::env::var("HOME") {
            candidates.push(format!("{}/Applications/World of Warcraft", home));
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(home) = std::env::var("HOME") {
            candidates.push(format!("{}/.wine/drive_c/Program Files (x86)/World of Warcraft", home));
            candidates.push(format!("{}/Games/world-of-warcraft/drive_c/Program Files (x86)/World of Warcraft", home));
        }
    }

    let flavors = [
        ("_forever_", "无限服 (WoW Forever)"),
        ("_retail_", "正式服 (The War Within)"),
        ("_classic_", "经典怀旧服 (Classic)"),
        ("_classic_era_", "经典旧世 (Era)"),
        ("_classic_titan_", "怀旧泰坦 (Titan)"),
        ("_ptr_", "测试服 (PTR)"),
    ];

    let running_exes = check_running_wow_exes();

    let mut found = Vec::new();
    for root_str in candidates {
        let root = Path::new(&root_str);
        if !root.is_dir() {
            continue;
        }

        for (flavor_dir, label) in flavors {
            let addons_path = root.join(flavor_dir).join("Interface").join("AddOns");
            if addons_path.is_dir() {
                let flavor_name = flavor_dir.trim_matches('_').to_string();
                let lower_flavor = flavor_dir.to_lowercase();

                let is_running = running_exes.iter().any(|exe| {
                    let lower_exe = exe.to_lowercase();
                    lower_exe.contains(&lower_flavor)
                });

                found.push(WowInstallation {
                    name: format!("{} ({})", label, flavor_name),
                    flavor: flavor_name,
                    addons_path: addons_path.to_string_lossy().to_string(),
                    game_root: root.to_string_lossy().to_string(),
                    is_running,
                });
            }
        }
    }

    found.sort_by(|a, b| {
        let a_run = if a.is_running { 1 } else { 0 };
        let b_run = if b.is_running { 1 } else { 0 };
        if a_run != b_run {
            return b_run.cmp(&a_run);
        }
        let a_fav = if a.flavor == "forever" { 1 } else { 0 };
        let b_fav = if b.flavor == "forever" { 1 } else { 0 };
        b_fav.cmp(&a_fav)
    });

    found
}

fn parse_toc_file(path: &Path, folder_name: &str) -> AddonInfo {
    let mut meta = HashMap::new();

    if let Ok(file) = File::open(path) {
        let reader = BufReader::new(file);
        for line in reader.lines().flatten() {
            let trimmed = line.trim();
            if trimmed.starts_with("##") {
                if let Some((k, v)) = trimmed[2..].split_once(':') {
                    meta.insert(k.trim().to_lowercase(), v.trim().to_string());
                }
            }
        }
    }

    let raw_title = meta
        .get("title-zhcn")
        .or_else(|| meta.get("title"))
        .cloned()
        .unwrap_or_else(|| folder_name.to_string());

    let raw_notes = meta
        .get("notes-zhcn")
        .or_else(|| meta.get("notes"))
        .cloned()
        .unwrap_or_default();

    let cleaned_title = clean_wow_string(&raw_title);
    let name = if cleaned_title.is_empty() {
        folder_name.to_string()
    } else {
        cleaned_title
    };

    let deps = meta
        .get("dependencies")
        .or_else(|| meta.get("requireddeps"))
        .map(|d| {
            d.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    AddonInfo {
        id: folder_name.to_string(),
        name,
        raw_title,
        version: meta.get("version").cloned().unwrap_or_else(|| "未知版本".to_string()),
        author: meta.get("author").cloned().unwrap_or_else(|| "未知作者".to_string()),
        notes: clean_wow_string(&raw_notes),
        interface_version: meta.get("interface").cloned().unwrap_or_default(),
        curse_id: meta.get("x-curse-project-id").cloned(),
        wago_id: meta.get("x-wago-id").cloned(),
        folder_name: folder_name.to_string(),
        dependencies: deps,
        file_count: 0,
        total_size: 0,
        modified_time: 0,
        status: "local-only".to_string(),
    }
}

pub fn scan_addons_dir(addons_path: &Path) -> Vec<AddonInfo> {
    let mut addons = Vec::new();
    let entries = match fs::read_dir(addons_path) {
        Ok(e) => e,
        Err(_) => return addons,
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }

        let folder_name = match path.file_name().and_then(|n| n.to_str()) {
            Some(name) => name.to_string(),
            None => continue,
        };

        let exact_toc = path.join(format!("{}.toc", folder_name));
        let mut chosen_toc = if exact_toc.is_file() {
            Some(exact_toc)
        } else {
            None
        };

        if chosen_toc.is_none() {
            if let Ok(sub) = fs::read_dir(&path) {
                for f in sub.flatten() {
                    let fp = f.path();
                    if fp.is_file() {
                        if let Some(ext) = fp.extension() {
                            if ext.eq_ignore_ascii_case("toc") {
                                chosen_toc = Some(fp);
                                break;
                            }
                        }
                    }
                }
            }
        }

        let mut file_count = 0;
        let mut total_size = 0;
        let mut latest_mtime = 0;

        for w in walkdir::WalkDir::new(&path).into_iter().flatten() {
            if w.file_type().is_file() {
                file_count += 1;
                if let Ok(m) = w.metadata() {
                    total_size += m.len();
                    if let Ok(time) = m.modified() {
                        if let Ok(dur) = time.duration_since(std::time::UNIX_EPOCH) {
                            let ms = dur.as_millis() as u64;
                            if ms > latest_mtime {
                                latest_mtime = ms;
                            }
                        }
                    }
                }
            }
        }

        let mut info = if let Some(toc_file) = chosen_toc {
            parse_toc_file(&toc_file, &folder_name)
        } else {
            AddonInfo {
                id: folder_name.clone(),
                name: folder_name.clone(),
                raw_title: folder_name.clone(),
                version: "未知".to_string(),
                author: "未知".to_string(),
                notes: "未找到标准 .toc 文件".to_string(),
                interface_version: "".to_string(),
                curse_id: None,
                wago_id: None,
                folder_name: folder_name.clone(),
                dependencies: Vec::new(),
                file_count: 0,
                total_size: 0,
                modified_time: 0,
                status: "local-only".to_string(),
            }
        };

        info.file_count = file_count;
        info.total_size = total_size;
        info.modified_time = latest_mtime;
        addons.push(info);
    }

    addons.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    addons
}

fn is_valid_loopback_origin(origin: &str, prefix: &str) -> bool {
    if origin == prefix {
        return true;
    }
    if let Some(port) = origin.strip_prefix(&format!("{}:", prefix)) {
        return !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

fn is_allowed_origin(origin: &HeaderValue) -> bool {
    let Ok(raw) = origin.to_str() else {
        return false;
    };
    let origin_str = raw.trim().to_ascii_lowercase();
    if matches!(
        origin_str.as_str(),
        "https://wow.lich.tech"
            | "https://wow-addon-web.pages.dev"
            | "tauri://localhost"
            | "https://tauri.localhost"
            | "http://tauri.localhost"
    ) {
        return true;
    }
    if is_valid_loopback_origin(&origin_str, "http://localhost")
        || is_valid_loopback_origin(&origin_str, "http://127.0.0.1")
    {
        return true;
    }
    if let Some(rest) = origin_str.strip_prefix("https://") {
        if let Some(sub) = rest.strip_suffix(".wow-addon-web.pages.dev") {
            return !sub.is_empty()
                && sub.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        }
    }
    false
}

async fn enforce_allowed_origin(req: Request, next: Next) -> Response {
    if let Some(origin) = req.headers().get(header::ORIGIN) {
        if !is_allowed_origin(origin) {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": "Forbidden origin" })),
            )
                .into_response();
        }
    }
    next.run(req).await
}

pub fn build_bridge_router() -> Router {
    Router::new()
        .route(
            "/api/ping",
            get(|| async move {
                let dynamic_installs = find_wow_installations();
                Json(serde_json::json!({
                    "status": "ok",
                    "version": env!("CARGO_PKG_VERSION"),
                    "mode": "tauri-embedded",
                    "maxBodyBytes": MAX_INSTALL_BODY_BYTES,
                    "platform": std::env::consts::OS,
                    "installations": dynamic_installs
                }))
            }),
        )
        .route(
            "/api/pick-folder",
            post(|| async {
                let res = tokio::task::spawn_blocking(|| {
                    rfd::FileDialog::new()
                        .set_title("请选择魔兽世界 AddOns 目录 (或版本根目录)")
                        .pick_folder()
                })
                .await;

                match res {
                    Ok(Some(folder)) => {
                        let path_str = folder.to_string_lossy().to_string();
                        let target_path = if folder.join("Interface").join("AddOns").is_dir() {
                            folder.join("Interface").join("AddOns").to_string_lossy().to_string()
                        } else {
                            path_str
                        };

                        Json(serde_json::json!({
                            "success": true,
                            "path": target_path
                        }))
                    }
                    _ => Json(serde_json::json!({
                        "success": false,
                        "cancelled": true
                    })),
                }
            }),
        )
        .route(
            "/api/addons",
            get(|Query(q): Query<AddonsQuery>| async move {
                let path_str = match q.path {
                    Some(p) if !p.trim().is_empty() => p,
                    _ => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({ "error": "缺少 path 参数" })),
                        )
                            .into_response()
                    }
                };

                let path = PathBuf::from(&path_str);
                if !path.is_dir() {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": "指定目录不存在或无法访问" })),
                    )
                        .into_response();
                }

                let addons = scan_addons_dir(&path);
                Json(serde_json::json!({
                    "path": path_str,
                    "addons": addons
                }))
                .into_response()
            }),
        )
        .route(
            "/api/delete",
            post(|Json(req): Json<DeleteRequest>| async move {
                if req.folder_name.contains("..") || req.folder_name.contains('/') || req.folder_name.contains('\\') {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": "非法的插件目录名称" })),
                    );
                }
                let base = PathBuf::from(&req.addons_path);
                let target = base.join(&req.folder_name);

                if !target.is_dir() {
                    return (
                        StatusCode::NOT_FOUND,
                        Json(serde_json::json!({ "error": "插件目录不存在" })),
                    );
                }

                match fs::remove_dir_all(&target) {
                    Ok(_) => (StatusCode::OK, Json(serde_json::json!({ "success": true }))),
                    Err(e) => (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": format!("删除失败: {}", e) })),
                    ),
                }
            }),
        )
        .route(
            "/api/install-zip",
            post(|Query(q): Query<InstallZipQuery>, headers: axum::http::HeaderMap, body: Bytes| async move {
                let target_path_str = if let Some(p) = q.path.filter(|s| !s.trim().is_empty()) {
                    p
                } else if let Some(val) = headers.get("x-addons-path") {
                    match val.to_str() {
                        Ok(s) => s.to_string(),
                        Err(_) => match String::from_utf8(val.as_bytes().to_vec()) {
                            Ok(s) => s,
                            Err(_) => return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "Invalid target path header" }))),
                        },
                    }
                } else {
                    return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "Missing path parameter or x-addons-path header" })));
                };

                let target_dir = PathBuf::from(&target_path_str);
                if !target_dir.is_dir() {
                    return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "Target directory does not exist" })));
                }

                // 解压是同步阻塞操作：放进 spawn_blocking，避免长时间占住 Tokio 工作线程；
                // 安装锁也在阻塞任务内获取，保证同一目录不会被两个请求同时解压
                let extract_result = tokio::task::spawn_blocking(move || {
                    extract_zip_bytes(&target_dir, &body)
                })
                .await;

                match extract_result {
                    Ok(Ok(file_count)) => {
                        (StatusCode::OK, Json(serde_json::json!({ "success": true, "fileCount": file_count })))
                    }
                    Ok(Err((status, message))) => (status, Json(serde_json::json!({ "error": message }))),
                    Err(join_error) => (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": format!("Extract task failed: {}", join_error) })),
                    ),
                }
            }),
        )
        .route(
            "/api/open-folder",
            post(|Json(req): Json<OpenFolderRequest>| async move {
                let _ = open::that(&req.path);
                Json(serde_json::json!({ "success": true }))
            }),
        )
        .layer(
            tower::ServiceBuilder::new()
                // OpenMap Forever 压缩包已 198 MB（208,253,793 B），200 MiB 上限只剩 1.4 MB 余量，
                // 抬高到 256 MiB 留出增长空间；请求体是先整块缓冲的，这个值即单请求内存上限。
                .layer(DefaultBodyLimit::max(MAX_INSTALL_BODY_BYTES))
                .layer(middleware::from_fn(enforce_allowed_origin))
                .layer(
                    CorsLayer::new()
                        .allow_origin(AllowOrigin::predicate(
                            |origin: &HeaderValue, _parts: &axum::http::request::Parts| {
                                is_allowed_origin(origin)
                            },
                        ))
                        .allow_methods(Any)
                        .allow_headers(Any)
                        .allow_private_network(true),
                ),
        )
}

pub fn start_bridge_server() {
    std::thread::spawn(|| {
        let rt = match tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
        {
            Ok(rt) => rt,
            Err(e) => {
                eprintln!("[Bridge] Failed to build Tokio runtime: {}", e);
                return;
            }
        };

        rt.block_on(async {
            let app = build_bridge_router();

            match tokio::net::TcpListener::bind(format!("127.0.0.1:{}", PORT)).await {
                Ok(listener) => {
                    println!("[Bridge] Embedded bridge listening on 127.0.0.1:{}", PORT);
                    if let Err(e) = axum::serve(listener, app).await {
                        eprintln!("[Bridge] Axum server error: {}", e);
                    }
                }
                Err(e) => {
                    println!("[Bridge] Port {} unavailable or in use ({}). Reusing existing instance.", PORT, e);
                }
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use zip::write::SimpleFileOptions;

    async fn send_raw_http(addr: std::net::SocketAddr, request: &str) -> String {
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf).to_string()
    }

    fn make_temp_dir(suffix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wow_bridge_test_{}_{}", std::process::id(), suffix));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn pna_preflight_allows_trusted_origin_and_rejects_untrusted_origin() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            axum::serve(listener, build_bridge_router()).await.unwrap();
        });

        let ok_req = format!(
            "OPTIONS /api/install-zip HTTP/1.1\r\n\
             Host: {}\r\n\
             Origin: https://wow.lich.tech\r\n\
             Access-Control-Request-Method: POST\r\n\
             Access-Control-Request-Headers: content-type\r\n\
             Access-Control-Request-Private-Network: true\r\n\
             Connection: close\r\n\r\n",
            addr
        );
        let ok_resp = send_raw_http(addr, &ok_req).await;
        let ok_lower = ok_resp.to_ascii_lowercase();
        assert!(ok_resp.starts_with("HTTP/1.1 200") || ok_resp.starts_with("HTTP/1.1 204"), "unexpected status: {}", ok_resp);
        assert!(ok_lower.contains("access-control-allow-origin: https://wow.lich.tech"), "missing ACAO: {}", ok_resp);
        assert!(ok_lower.contains("access-control-allow-private-network: true"), "missing ACAPN: {}", ok_resp);

        let evil_opt_req = format!(
            "OPTIONS /api/install-zip HTTP/1.1\r\n\
             Host: {}\r\n\
             Origin: https://evil.example\r\n\
             Access-Control-Request-Method: POST\r\n\
             Access-Control-Request-Private-Network: true\r\n\
             Connection: close\r\n\r\n",
            addr
        );
        let evil_opt_resp = send_raw_http(addr, &evil_opt_req).await;
        let evil_opt_lower = evil_opt_resp.to_ascii_lowercase();
        assert!(evil_opt_resp.starts_with("HTTP/1.1 403"), "expected 403: {}", evil_opt_resp);
        assert!(!evil_opt_lower.contains("access-control-allow-origin"), "must not emit ACAO: {}", evil_opt_resp);
        assert!(!evil_opt_lower.contains("access-control-allow-private-network"), "must not emit ACAPN: {}", evil_opt_resp);

        let evil_post_req = format!(
            "POST /api/delete HTTP/1.1\r\n\
             Host: {}\r\n\
             Origin: https://evil.example\r\n\
             Content-Type: application/json\r\n\
             Content-Length: 2\r\n\
             Connection: close\r\n\r\n{{}}",
            addr
        );
        let evil_post_resp = send_raw_http(addr, &evil_post_req).await;
        assert!(evil_post_resp.starts_with("HTTP/1.1 403"), "expected 403 on delete: {}", evil_post_resp);

        let probe_req = format!(
            "POST /api/install-zip HTTP/1.1\r\n\
             Host: {}\r\n\
             Origin: https://wow.lich.tech\r\n\
             Content-Type: application/zip\r\n\
             Content-Length: 0\r\n\
             Connection: close\r\n\r\n",
            addr
        );
        let probe_resp = send_raw_http(addr, &probe_req).await;
        assert!(probe_resp.starts_with("HTTP/1.1 400"), "expected 400 on preflight probe: {}", probe_resp);

        handle.abort();
    }

    #[test]
    fn origin_allowlist_covers_production_previews_tauri_and_loopback() {
        assert!(is_allowed_origin(&HeaderValue::from_static("https://wow.lich.tech")));
        assert!(is_allowed_origin(&HeaderValue::from_static("https://wow-addon-web.pages.dev")));
        assert!(is_allowed_origin(&HeaderValue::from_static("https://pr-309.wow-addon-web.pages.dev")));
        assert!(is_allowed_origin(&HeaderValue::from_static("tauri://localhost")));
        assert!(is_allowed_origin(&HeaderValue::from_static("https://tauri.localhost")));
        assert!(is_allowed_origin(&HeaderValue::from_static("http://localhost:5173")));
        assert!(is_allowed_origin(&HeaderValue::from_static("http://127.0.0.1:4173")));

        assert!(!is_allowed_origin(&HeaderValue::from_static("https://evil.example")));
        assert!(!is_allowed_origin(&HeaderValue::from_static("https://a.b.wow-addon-web.pages.dev")));
        assert!(!is_allowed_origin(&HeaderValue::from_static("https://wow.lich.tech.evil.com")));
        assert!(!is_allowed_origin(&HeaderValue::from_static("http://localhost:")));
    }

    #[test]
    fn extract_zip_bytes_writes_files_and_blocks_zip_slip() {
        let dir = make_temp_dir("extract");
        let mut buf = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(Cursor::new(&mut buf));
            writer.start_file("OpenMap/OpenMap.toc", SimpleFileOptions::default()).unwrap();
            writer.write_all(b"## Version: v0.8.16\n").unwrap();
            writer.finish().unwrap();
        }
        let count = extract_zip_bytes(&dir, &buf).unwrap();
        assert_eq!(count, 1);
        assert_eq!(fs::read_to_string(dir.join("OpenMap").join("OpenMap.toc")).unwrap(), "## Version: v0.8.16\n");

        let mut evil_buf = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(Cursor::new(&mut evil_buf));
            writer.start_file("../escape.txt", SimpleFileOptions::default()).unwrap();
            writer.write_all(b"evil").unwrap();
            writer.finish().unwrap();
        }
        let err = extract_zip_bytes(&dir, &evil_buf).unwrap_err();
        assert_eq!(err.0, StatusCode::BAD_REQUEST);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extract_zip_bytes_dedup_skips_duplicate_batch_resend() {
        let dir = make_temp_dir("dedup");
        let mut buf = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(Cursor::new(&mut buf));
            writer.start_file("OpenMap/OpenMap.toc", SimpleFileOptions::default()).unwrap();
            writer.write_all(b"v1").unwrap();
            writer.finish().unwrap();
        }
        let toc_path = dir.join("OpenMap").join("OpenMap.toc");

        assert_eq!(extract_zip_bytes_dedup(&dir, &buf, Some("batch-dup-1")).unwrap(), 1);
        assert_eq!(fs::read_to_string(&toc_path).unwrap(), "v1");

        // 模拟写入后响应读取失败导致 Tauri 通过 postMessage 重发同一批次
        fs::write(&toc_path, "sentinel").unwrap();
        assert_eq!(extract_zip_bytes_dedup(&dir, &buf, Some("batch-dup-1")).unwrap(), 1);
        assert_eq!(fs::read_to_string(&toc_path).unwrap(), "sentinel");

        // 不同批次 ID 仍正常解压覆盖
        assert_eq!(extract_zip_bytes_dedup(&dir, &buf, Some("batch-dup-2")).unwrap(), 1);
        assert_eq!(fs::read_to_string(&toc_path).unwrap(), "v1");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lookup_completed_batch_returns_cached_count_after_extract() {
        let dir = make_temp_dir("lookup-dedup");
        let mut buf = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(Cursor::new(&mut buf));
            writer.start_file("OpenMap/OpenMap.toc", SimpleFileOptions::default()).unwrap();
            writer.write_all(b"v2").unwrap();
            writer.finish().unwrap();
        }

        let unique_id = format!(
            "batch-lookup-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        assert_eq!(lookup_completed_batch(None), None);
        assert_eq!(lookup_completed_batch(Some("   ")), None);
        assert_eq!(lookup_completed_batch(Some(&unique_id)), None);

        assert_eq!(extract_zip_bytes_dedup(&dir, &buf, Some(&unique_id)).unwrap(), 1);
        assert_eq!(lookup_completed_batch(Some(&unique_id)), Some(1));

        let _ = fs::remove_dir_all(&dir);
    }
}
