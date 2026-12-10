use loka_shared::effort::{Effort, EffortCatalog};

use super::EffortDriver;

pub struct Cursor;

impl EffortDriver for Cursor {
    fn cli(&self) -> &'static str {
        "cursor"
    }

    fn available_efforts(&self, _model: &str, _reported: &EffortCatalog) -> Vec<Effort> {
        Vec::new()
    }
}
