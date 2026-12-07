mod bridge;

use serde_json::{json, Value};
use std::{fs, path::PathBuf};

fn decode_percent_utf8(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("路径编码格式无效".to_string());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|_| "路径编码格式无效".to_string())?;
            let val = u8::from_str_radix(hex, 16)
                .map_err(|_| "路径编码格式无效".to_string())?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "路径不是有效的 UTF-8 编码".to_string())
}

#[tauri::command]
fn ping() -> Result<Value, String> {
    let installs = bridge::find_wow_installations();
    Ok(json!({
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "maxBodyBytes": bridge::MAX_INSTALL_BODY_BYTES,
        "supportsRawInstallZip": true,
        "platform": std::env::consts::OS,
        "installations": installs
    }))
}

#[tauri::command]
async fn pick_folder() -> Result<Value, String> {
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
            Ok(json!({ "success": true, "path": target_path }))
        }
        _ => Ok(json!({ "success": false, "cancelled": true })),
    }
}

#[tauri::command]
fn scan_addons(path: String) -> Result<Value, String> {
    let p = PathBuf::from(&path);
    if !p.is_dir() {
        return Err("指定目录不存在或无法访问".to_string());
    }
    let addons = bridge::scan_addons_dir(&p);
    Ok(json!({
        "path": path,
        "addons": addons
    }))
}

#[tauri::command]
fn delete_addon(addons_path: String, folder_name: String) -> Result<Value, String> {
    if folder_name.contains("..") || folder_name.contains('/') || folder_name.contains('\\') {
        return Err("非法的插件目录名称".to_string());
    }
    let base = PathBuf::from(&addons_path);
    let target = base.join(&folder_name);
    if !target.is_dir() {
        return Err("插件目录不存在".to_string());
    }
    fs::remove_dir_all(&target).map_err(|e| format!("删除失败: {}", e))?;
    Ok(json!({ "success": true }))
}

#[tauri::command]
async fn install_zip(addons_path: String, zip_bytes: Vec<u8>) -> Result<Value, String> {
    let target_dir = PathBuf::from(&addons_path);
    if !target_dir.is_dir() {
        return Err("目标目录不存在".to_string());
    }
    let file_count = tokio::task::spawn_blocking(move || bridge::extract_zip_bytes(&target_dir, &zip_bytes))
        .await
        .map_err(|e| format!("解压任务执行失败: {}", e))?
        .map_err(|(_, msg)| msg)?;
    Ok(json!({ "success": true, "fileCount": file_count }))
}

fn extract_zip_bytes_from_body(body: &tauri::ipc::InvokeBody) -> Result<Vec<u8>, String> {
    match body {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        tauri::ipc::InvokeBody::Json(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let b = item
                    .as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| "JSON 字节数组包含无效字节".to_string())?;
                out.push(b);
            }
            Ok(out)
        }
        tauri::ipc::InvokeBody::Json(Value::Object(map)) => {
            let mut out = Vec::with_capacity(map.len());
            for idx in 0..map.len() {
                let b = map
                    .get(&idx.to_string())
                    .and_then(|v| v.as_u64())
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| "JSON 字节对象包含无效字节".to_string())?;
                out.push(b);
            }
            Ok(out)
        }
        tauri::ipc::InvokeBody::Json(_) => Err("预期原始二进制 ZIP 数据或字节数组".to_string()),
    }
}

fn is_raw_ipc_degraded_sentinel(body: &tauri::ipc::InvokeBody) -> bool {
    matches!(
        body,
        tauri::ipc::InvokeBody::Json(Value::Object(map))
            if map.get("__rawIpcDegraded").and_then(Value::as_bool) == Some(true)
    )
}

enum RawInstallBody {
    DegradedSentinel,
    ZipBytes(Vec<u8>),
}

fn parse_raw_install_body(body: &tauri::ipc::InvokeBody) -> Result<RawInstallBody, String> {
    if is_raw_ipc_degraded_sentinel(body) {
        Ok(RawInstallBody::DegradedSentinel)
    } else {
        extract_zip_bytes_from_body(body).map(RawInstallBody::ZipBytes)
    }
}

async fn execute_install_zip_raw(
    target_dir: PathBuf,
    parsed_body: RawInstallBody,
    batch_id: Option<String>,
) -> Result<Value, String> {
    match parsed_body {
        RawInstallBody::DegradedSentinel => {
            let cached = tokio::task::spawn_blocking(move || {
                bridge::lookup_completed_batch(batch_id.as_deref())
            })
            .await
            .map_err(|e| format!("查询批次状态失败: {}", e))?;
            if let Some(file_count) = cached {
                return Ok(json!({ "success": true, "fileCount": file_count }));
            }
            Err(
                "RAW_IPC_DEGRADED: Raw IPC 通道已降级为 postMessage，已阻止大包整包 JSON 序列化"
                    .to_string(),
            )
        }
        RawInstallBody::ZipBytes(zip_bytes) => {
            let file_count = tokio::task::spawn_blocking(move || {
                bridge::extract_zip_bytes_dedup(&target_dir, &zip_bytes, batch_id.as_deref())
            })
            .await
            .map_err(|e| format!("解压任务执行失败: {}", e))?
            .map_err(|(_, msg)| msg)?;

            Ok(json!({ "success": true, "fileCount": file_count }))
        }
    }
}

#[tauri::command]
fn probe_raw_ipc(request: tauri::ipc::Request<'_>) -> bool {
    matches!(request.body(), tauri::ipc::InvokeBody::Raw(_))
}

#[tauri::command]
async fn install_zip_raw(request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let encoded_path = request
        .headers()
        .get("x-addons-path-encoded")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .ok_or_else(|| "缺少 x-addons-path-encoded 请求头".to_string())?;

    let addons_path = decode_percent_utf8(&encoded_path)?;
    let target_dir = PathBuf::from(&addons_path);
    if !target_dir.is_dir() {
        return Err("目标目录不存在".to_string());
    }

    let batch_id = request
        .headers()
        .get("x-install-batch-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let parsed_body = parse_raw_install_body(request.body())?;
    drop(request);

    execute_install_zip_raw(target_dir, parsed_body, batch_id).await
}

#[tauri::command]
fn open_folder(path: String) -> Result<Value, String> {
    let _ = open::that(&path);
    Ok(json!({ "success": true }))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Start embedded local bridge server on 127.0.0.1:24642 for web browsers
    bridge::start_bridge_server();

    tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            ping,
            pick_folder,
            scan_addons,
            delete_addon,
            install_zip,
            install_zip_raw,
            probe_raw_ipc,
            open_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    use super::{
        decode_percent_utf8, execute_install_zip_raw, extract_zip_bytes_from_body,
        is_raw_ipc_degraded_sentinel, parse_raw_install_body,
    };
    use serde_json::json;
    use std::{
        fs,
        io::{Cursor, Write},
        time::{SystemTime, UNIX_EPOCH},
    };
    use tauri::ipc::InvokeBody;
    use zip::write::SimpleFileOptions;

    #[test]
    fn decode_percent_utf8_handles_chinese_paths_and_invalid_inputs() {
        let encoded = "C%3A%5CUsers%5C%E7%8E%A9%E5%AE%B6%5Cgames%5C%E7%BD%91%E7%BB%9C%E6%B8%B8%E6%88%8F%5CAddOns";
        assert_eq!(
            decode_percent_utf8(encoded).unwrap(),
            "C:\\Users\\玩家\\games\\网络游戏\\AddOns"
        );
        assert!(decode_percent_utf8("%E4%B8").is_err());
        assert!(decode_percent_utf8("abc%2").is_err());
        assert!(decode_percent_utf8("abc%ZZ").is_err());
    }

    #[test]
    fn extract_zip_bytes_from_body_accepts_raw_and_json_degraded_payloads() {
        let raw = InvokeBody::Raw(vec![80, 75, 3, 4]);
        assert_eq!(extract_zip_bytes_from_body(&raw).unwrap(), vec![80, 75, 3, 4]);

        let json_arr = InvokeBody::Json(json!([80, 75, 5, 6]));
        assert_eq!(extract_zip_bytes_from_body(&json_arr).unwrap(), vec![80, 75, 5, 6]);

        let json_obj = InvokeBody::Json(json!({"0": 1, "1": 255}));
        assert_eq!(extract_zip_bytes_from_body(&json_obj).unwrap(), vec![1, 255]);

        assert!(extract_zip_bytes_from_body(&InvokeBody::Json(json!([256]))).is_err());
        assert!(extract_zip_bytes_from_body(&InvokeBody::Json(json!(["bad"]))).is_err());
        assert!(extract_zip_bytes_from_body(&InvokeBody::Json(json!("hello"))).is_err());
    }

    #[test]
    fn detects_raw_ipc_degraded_sentinel() {
        assert!(is_raw_ipc_degraded_sentinel(&InvokeBody::Json(json!({
            "__rawIpcDegraded": true
        }))));
        assert!(!is_raw_ipc_degraded_sentinel(&InvokeBody::Json(json!({
            "__rawIpcDegraded": false
        }))));
        assert!(!is_raw_ipc_degraded_sentinel(&InvokeBody::Json(json!([1, 2, 3]))));
        assert!(!is_raw_ipc_degraded_sentinel(&InvokeBody::Raw(vec![1, 2, 3])));
    }

    #[tokio::test]
    async fn execute_install_zip_raw_deduplicates_degraded_sentinel_and_rejects_unknown_batch() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "wow-addon-manager-raw-sentinel-{}-{}",
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();

        let mut buf = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(Cursor::new(&mut buf));
            writer
                .start_file("OpenMap/OpenMap.toc", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"v1").unwrap();
            writer.finish().unwrap();
        }

        let batch_id = format!("raw-sentinel-{}-{}", std::process::id(), nanos);
        let parsed_raw = parse_raw_install_body(&InvokeBody::Raw(buf)).unwrap();
        let first = execute_install_zip_raw(dir.clone(), parsed_raw, Some(batch_id.clone()))
            .await
            .unwrap();
        assert_eq!(first["fileCount"], json!(1));

        let toc_path = dir.join("OpenMap").join("OpenMap.toc");
        assert_eq!(fs::read_to_string(&toc_path).unwrap(), "v1");
        fs::write(&toc_path, "sentinel-after-first-write").unwrap();

        // 相同批次 ID 收到 postMessage 降级哨兵时必须直接命中完成缓存，绝不二次写入覆盖磁盘文件
        let parsed_sentinel =
            parse_raw_install_body(&InvokeBody::Json(json!({ "__rawIpcDegraded": true })))
                .unwrap();
        let dedup = execute_install_zip_raw(dir.clone(), parsed_sentinel, Some(batch_id.clone()))
            .await
            .unwrap();
        assert_eq!(dedup["fileCount"], json!(1));
        assert_eq!(
            fs::read_to_string(&toc_path).unwrap(),
            "sentinel-after-first-write"
        );

        // 未知批次 ID 收到降级哨兵时必须返回 RAW_IPC_DEGRADED，以便前端回退至 <= 4 MiB JSON 分批
        let unknown_id = format!("{}-unknown", batch_id);
        let parsed_unknown =
            parse_raw_install_body(&InvokeBody::Json(json!({ "__rawIpcDegraded": true })))
                .unwrap();
        let err = execute_install_zip_raw(dir.clone(), parsed_unknown, Some(unknown_id))
            .await
            .unwrap_err();
        assert!(err.contains("RAW_IPC_DEGRADED"), "unexpected err: {err}");

        let _ = fs::remove_dir_all(&dir);
    }
}
