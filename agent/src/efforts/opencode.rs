use loka_shared::effort::{Effort, EffortCatalog};

use super::EffortDriver;

pub struct OpenCode;

impl EffortDriver for OpenCode {
    fn cli(&self) -> &'static str {
        "opencode"
    }

    fn available_efforts(&self, _model: &str, _reported: &EffortCatalog) -> Vec<Effort> {
        Vec::new()
    }
}
