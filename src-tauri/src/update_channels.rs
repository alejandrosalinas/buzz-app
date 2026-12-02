use crate::update_channel_config::{parse, Config};
use std::time::Duration;
use tauri::{Manager, State};
use tauri_plugin_updater::UpdaterExt;

pub(crate) fn compiled_config() -> Option<Config> {
    if tauri::is_dev() || !cfg!(buzz_updater_enabled) {
        return None;
    }
    parse(
        option_env!("BUZZ_UPDATER_CHANNELS"),
        option_env!("BUZZ_UPDATER_ENDPOINT"),
        option_env!("BUZZ_UPDATER_PUBLIC_KEY").is_some_and(|key| !key.trim().is_empty()),
    )
    .expect("Invalid compiled update channel configuration")
}

#[tauri::command]
pub(crate) fn update_channels(config: State<'_, Option<Config>>) -> Option<Config> {
    config.inner().clone()
}

/// Only compiled feed IDs cross IPC. Download, signature verification and
/// installation remain owned by the updater plugin's resource handles.
#[tauri::command]
pub(crate) async fn update_channel_check<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    config: State<'_, Option<Config>>,
    channel: String,
) -> Result<Option<serde_json::Value>, String> {
    let config = config
        .inner()
        .as_ref()
        .ok_or("Update channels are not available in this build")?;
    let channel = config
        .channels
        .iter()
        .find(|entry| entry.id == channel)
        .ok_or("Unsupported update channel")?;
    let updater = webview
        .updater_builder()
        .endpoints(vec![
            url::Url::parse(&channel.endpoint).map_err(|e| e.to_string())?
        ])
        .map_err(|e| e.to_string())?
        .version_comparator(|current, remote| remote.version > current)
        .header("Cache-Control", "no-cache")
        .map_err(|e| e.to_string())?
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let mut metadata = serde_json::json!({
        "currentVersion": update.current_version,
        "version": update.version,
        "body": update.body,
        "rawJson": update.raw_json,
    });
    metadata["rid"] = webview.resources_table().add(update).into();
    Ok(Some(metadata))
}

#[cfg(test)]
#[path = "update_channels_tests.rs"]
mod tests;
