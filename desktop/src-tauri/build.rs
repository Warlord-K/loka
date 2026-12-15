const DEBUG_SIDECAR_STUB: &[u8] = b"LOKA_DEBUG_SIDECAR_STUB\n";

fn ensure_sidecar_for_profile() {
    for name in ["loka-agent", "loka-api"] {
        ensure_sidecar(name);
    }
}

fn ensure_sidecar(name: &str) {
    let target = std::env::var("TARGET").expect("TARGET not set by cargo");
    let profile = std::env::var("PROFILE").unwrap_or_default();
    let sidecar = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(format!("{name}-{target}"));
    println!("cargo:rerun-if-changed={}", sidecar.display());
    if profile == "debug" {
        if !sidecar.exists() {
            if let Some(parent) = sidecar.parent() {
                std::fs::create_dir_all(parent).expect("failed to create desktop binaries directory");
            }
            std::fs::write(&sidecar, DEBUG_SIDECAR_STUB).expect("failed to write debug sidecar stub");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&sidecar, std::fs::Permissions::from_mode(0o755));
            }
        }
    } else if std::fs::read(&sidecar).ok().as_deref() == Some(DEBUG_SIDECAR_STUB) {
        panic!(
            "Sidecar {} is a debug stub. Run desktop/src-tauri/scripts/prepare-sidecar.sh before release builds.",
            sidecar.display()
        );
    }
}

fn main() {
    ensure_sidecar_for_profile();
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "browser_open",
                "browser_place",
                "browser_hide",
                "browser_go",
                "browser_step",
                "browser_close",
                "browser_page",
                "browser_grants",
                "browser_grant",
                "desktop_status",
                "terminal_fonts",
                "pair_device",
                "close_window",
                "pause_runner",
                "resume_runner",
                "disconnect_device",
                "factory_reset_local",
                "choose_repository",
                "open_runner_logs",
                "set_start_at_login",
                "set_slack_capture",
                "wb_open",
                "wb_list",
                "wb_files",
                "wb_read",
                "wb_write",
                "wb_create",
                "wb_rename",
                "wb_delete",
                "wb_changes",
                "wb_base",
                "wb_find",
                "wb_watch",
                "wb_unwatch",
                "term_open",
                "home_term_open",
                "term_list",
                "term_write",
                "term_resize",
                "term_close",
                "folders_list",
                "folder_add",
                "folder_remove",
                "folder_for_path",
                "reveal_path",
                "update_status",
                "update_check",
                "update_install",
                "update_when_idle",
                "update_stop_waiting",
                "update_parts_apply",
                "update_parts_auto",
                "update_auto",
                "upgrade_start",
                "upgrade_status",
                "upgrade_cancel",
                "upgrade_retry",
            ]),
        ),
    )
    .expect("failed to build Loka")
}
