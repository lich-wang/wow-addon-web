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
    time::Duration,
};
use sysinfo::System;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};

const PORT: u16 = 24642;
const WEB_URL: &str = "https://wow.lich.tech";
const MAX_INSTALL_BODY_BYTES: usize = 256 * 1024 * 1024;

/// 同一时间只允许一个 zip 安装任务解压，避免两个请求交错写同一个 AddOns 目录、
/// 留下「半个旧版 + 半个新版」的混合目录；锁在 spawn_blocking 内获取。
static INSTALL_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct WowInstallation {
    name: String,
    flavor: String,
    addons_path: String,
    game_root: String,
    is_running: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct AddonInfo {
    id: String,
    name: String,
    raw_title: String,
    version: String,
    author: String,
    notes: String,
    interface_version: String,
    curse_id: Option<String>,
    wago_id: Option<String>,
    folder_name: String,
    dependencies: Vec<String>,
    file_count: usize,
    total_size: u64,
    modified_time: u64,
    status: String,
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
        // Match Wow.exe, WowClassic.exe, World of Warcraft, etc.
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

fn find_wow_installations() -> Vec<WowInstallation> {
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

                // Check if this flavor matches any running process path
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

    // Sort running versions first, then forever first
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

fn scan_addons_dir(addons_path: &Path) -> Vec<AddonInfo> {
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

        // Find .toc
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

        // Fast metadata count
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

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let no_browser = args.iter().any(|arg| arg == "--no-browser");

    println!("============================================================");
    println!("  魔兽世界网页插件管理器 - 本地极速助手 (v1.0.0)");
    println!("  监听本地端口: http://127.0.0.1:{}", PORT);
    println!("  解决浏览器系统盘 (C:\\Program Files) 权限拦截与 Safari 兼容");
    println!("============================================================");

    let installs = find_wow_installations();
    if !installs.is_empty() {
        println!("\n[✓] 自动发现本机魔兽世界版本 (共 {} 个):", installs.len());
        for (i, inst) in installs.iter().enumerate() {
            let status_tag = if inst.is_running { " [🟢 正在运行中]" } else { "" };
            println!("    {}. {}{}", i + 1, inst.name, status_tag);
            println!("       -> {}", inst.addons_path);
        }
    } else {
        println!("\n[!] 未在默认路径发现魔兽客户端，请在网页中点击选择路径");
    }

    if !no_browser {
        tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(600)).await;
            println!("\n[→] 正在打开网页端: {}", WEB_URL);

            #[cfg(target_os = "macos")]
            {
                // On macOS, prefer Chrome or Edge so it works even if Safari is system default browser
                let opened = std::process::Command::new("open")
                    .args(["-a", "Google Chrome", WEB_URL])
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false)
                    || std::process::Command::new("open")
                        .args(["-a", "Microsoft Edge", WEB_URL])
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);
                if !opened {
                    let _ = open::that(WEB_URL);
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = open::that(WEB_URL);
            }
        });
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

fn build_agent_router() -> Router {
    Router::new()
        .route(
            "/api/ping",
            get(|| async move {
                // Real-time dynamic scan so running process changes are immediately reflected
                let dynamic_installs = find_wow_installations();
                Json(serde_json::json!({
                    "status": "ok",
                    "version": env!("CARGO_PKG_VERSION"),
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
                        // Check if selected directory has Interface/AddOns subfolder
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
                let extract_result = tokio::task::spawn_blocking(move || -> Result<usize, (StatusCode, String)> {
                    let install_lock = INSTALL_LOCK.get_or_init(|| std::sync::Mutex::new(()));
                    let _install_guard = install_lock
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());

                    let cursor = Cursor::new(body);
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
                    zip.extract(&target_dir)
                        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Extract error: {}", e)))?;
                    Ok(file_count)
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
        // Add Private Network Access & CORS headers middleware (strict origin allowlist)
        .layer(
            tower::ServiceBuilder::new()
                // OpenMap 的 Forever 包含整套地图贴图，压缩包已达 198 MB（208,253,793 B）。
                // 原来的 200 MiB 上限只剩 1.4 MB 余量，抬高到 256 MiB 留出增长空间；
                // 注意请求体是先整块缓冲再交给处理函数的，所以这个值同时也是单请求的内存上限。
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

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let no_browser = args.iter().any(|arg| arg == "--no-browser");

    println!("============================================================");
    println!("  魔兽世界网页插件管理器 - 本地极速助手 (v1.0.0)");
    println!("  监听本地端口: http://127.0.0.1:{}", PORT);
    println!("  解决浏览器系统盘 (C:\\Program Files) 权限拦截与 Safari 兼容");
    println!("============================================================");

    let installs = find_wow_installations();
    if !installs.is_empty() {
        println!("\n[✓] 自动发现本机魔兽世界版本 (共 {} 个):", installs.len());
        for (i, inst) in installs.iter().enumerate() {
            let status_tag = if inst.is_running { " [🟢 正在运行中]" } else { "" };
            println!("    {}. {}{}", i + 1, inst.name, status_tag);
            println!("       -> {}", inst.addons_path);
        }
    } else {
        println!("\n[!] 未在默认路径发现魔兽客户端，请在网页中点击选择路径");
    }

    if !no_browser {
        tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(600)).await;
            println!("\n[→] 正在打开网页端: {}", WEB_URL);

            #[cfg(target_os = "macos")]
            {
                // On macOS, prefer Chrome or Edge so it works even if Safari is system default browser
                let opened = std::process::Command::new("open")
                    .args(["-a", "Google Chrome", WEB_URL])
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false)
                    || std::process::Command::new("open")
                        .args(["-a", "Microsoft Edge", WEB_URL])
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);
                if !opened {
                    let _ = open::that(WEB_URL);
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = open::that(WEB_URL);
            }
        });
    }

    // Build Axum Router
    let app = build_agent_router();

    let listener = tokio::net::TcpListener::bind(format!("127.0.0.1:{}", PORT))
        .await
        .expect("无法绑定端口 24642，可能助手已在运行");

    println!("\n助手运行中... 请保持本窗口运行。按 Ctrl+C 可退出。");
    axum::serve(listener, app).await.unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn send_raw_http(addr: std::net::SocketAddr, request: &str) -> String {
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf).to_string()
    }

    #[tokio::test]
    async fn agent_pna_preflight_allows_trusted_origin_and_blocks_evil_origin() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            axum::serve(listener, build_agent_router()).await.unwrap();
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
        assert!(ok_resp.starts_with("HTTP/1.1 200") || ok_resp.starts_with("HTTP/1.1 204"));
        assert!(ok_lower.contains("access-control-allow-origin: https://wow.lich.tech"));
        assert!(ok_lower.contains("access-control-allow-private-network: true"));

        let evil_req = format!(
            "POST /api/delete HTTP/1.1\r\n\
             Host: {}\r\n\
             Origin: https://evil.example\r\n\
             Content-Type: application/json\r\n\
             Content-Length: 2\r\n\
             Connection: close\r\n\r\n{{}}",
            addr
        );
        let evil_resp = send_raw_http(addr, &evil_req).await;
        assert!(evil_resp.starts_with("HTTP/1.1 403"));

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
        assert!(probe_resp.starts_with("HTTP/1.1 400"));

        handle.abort();
    }
}
