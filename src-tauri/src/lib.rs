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

    let zip_bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(_) => return Err("预期原始二进制 ZIP 数据".to_string()),
    };
    drop(request);

    let file_count = tokio::task::spawn_blocking(move || bridge::extract_zip_bytes(&target_dir, &zip_bytes))
        .await
        .map_err(|e| format!("解压任务执行失败: {}", e))?
        .map_err(|(_, msg)| msg)?;

    Ok(json!({ "success": true, "fileCount": file_count }))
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
            open_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    use super::decode_percent_utf8;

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
}
