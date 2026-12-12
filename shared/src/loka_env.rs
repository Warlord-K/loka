use std::path::Path;

pub const RESERVED_PREFIXES: [&str; 3] = ["WORLD_", "LOKA_", "KARNA_"];

const CONFIG_PATH: &str = "/etc/loka/config.yaml";
const LEGACY_CONFIG_PATH: &str = "/etc/karna/config.yaml";

pub fn var(suffix: &str) -> Option<String> {
    std::env::var(format!("LOKA_{suffix}"))
        .or_else(|_| std::env::var(format!("KARNA_{suffix}")))
        .ok()
}

pub fn flag(suffix: &str) -> bool {
    var(suffix).is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
}

pub fn reserved(name: &str) -> bool {
    RESERVED_PREFIXES.iter().any(|prefix| name.starts_with(prefix))
}

pub fn config_path() -> String {
    if let Ok(path) = std::env::var("CONFIG_PATH") {
        return path;
    }
    if !Path::new(CONFIG_PATH).exists() && Path::new(LEGACY_CONFIG_PATH).exists() {
        return LEGACY_CONFIG_PATH.to_string();
    }
    CONFIG_PATH.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_names_win_over_old_ones() {
        std::env::set_var("KARNA_LOKA_ENV_TEST", "old");
        assert_eq!(var("LOKA_ENV_TEST").as_deref(), Some("old"));
        std::env::set_var("LOKA_LOKA_ENV_TEST", "new");
        assert_eq!(var("LOKA_ENV_TEST").as_deref(), Some("new"));
        std::env::set_var("KARNA_LOKA_ENV_FLAG", "on");
        assert!(flag("LOKA_ENV_FLAG"));
        assert!(!flag("LOKA_ENV_MISSING"));
        assert!(reserved("LOKA_MODE") && reserved("KARNA_MODE") && reserved("WORLD_X") && !reserved("GITHUB_TOKEN"));
    }

    fn strip_cfg_test_blocks(source: &str) -> String {
        let lines: Vec<&str> = source.lines().collect();
        let mut out = Vec::with_capacity(lines.len());
        let mut i = 0;
        while i < lines.len() {
            if lines[i].trim() == "#[cfg(test)]" {
                i += 1;
                let mut depth: i32 = 0;
                let mut seen_brace = false;
                while i < lines.len() {
                    let line = lines[i];
                    if line.contains('{') {
                        seen_brace = true;
                    }
                    depth += line.matches('{').count() as i32;
                    depth -= line.matches('}').count() as i32;
                    i += 1;
                    if seen_brace && depth <= 0 {
                        break;
                    }
                }
                continue;
            }
            out.push(lines[i]);
            i += 1;
        }
        out.join("\n")
    }

    fn collect_rs_files(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                collect_rs_files(&path, out);
            } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }

    #[test]
    fn production_rust_reads_karna_env_vars_only_through_loka_env() {
        let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).parent().expect("workspace root");
        let mut files = Vec::new();
        for crate_src in ["shared/src", "api/src", "agent/src"] {
            collect_rs_files(&workspace.join(crate_src), &mut files);
        }
        assert!(files.len() > 100, "expected >100 Rust source files, got {}", files.len());
        let loka_env_file = workspace.join("shared/src/loka_env.rs");
        let mut violations = Vec::new();
        for path in files {
            if path == loka_env_file {
                continue;
            }
            let source = std::fs::read_to_string(&path).expect("read rust source");
            let prod = strip_cfg_test_blocks(&source);
            for (idx, line) in prod.lines().enumerate() {
                if line.contains("env::var(\"KARNA_") || line.contains("env::var_os(\"KARNA_") {
                    let rel = path.strip_prefix(workspace).unwrap_or(&path);
                    violations.push(format!("{}:{} {}", rel.display(), idx + 1, line.trim()));
                }
            }
        }
        assert!(
            violations.is_empty(),
            "Read KARNA_* env vars via loka_env::var instead of raw env::var:\n{}",
            violations.join("\n")
        );
    }
}
