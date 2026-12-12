use std::collections::BTreeMap;

pub async fn tool_delivery(
    cli: &str,
    model: &str,
    granted: &BTreeMap<String, String>,
) -> super::tool_catalog::Delivery {
    match crate::cli::registry().for_cli(cli) {
        Some(adapter) => adapter.tool_delivery(model, granted).await,
        None => super::tool_catalog::delivery_for(cli, model, &Default::default()),
    }
}
