use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use loka_shared::kit_catalog::CatalogCategory;
use loka_shared::kits::KitError;
use loka_shared::marketplace::{MarketplaceKindFilter, MarketplaceQuery, MarketplaceSort, MarketplaceSourceFilter};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::routes::kits::{map_error, refuse, ApiError};
use crate::AppState;

#[derive(Debug, Deserialize, Default)]
pub struct PublicMarketplaceQuery {
    pub q: Option<String>,
    pub kind: Option<String>,
    pub category: Option<String>,
    pub source: Option<String>,
    pub sort: Option<String>,
}

pub async fn list_public(
    State(state): State<AppState>,
    Query(params): Query<PublicMarketplaceQuery>,
) -> Result<Json<Value>, ApiError> {
    let kind = match params.kind.as_deref() {
        Some(raw) if !raw.trim().is_empty() => Some(
            MarketplaceKindFilter::parse(raw)
                .ok_or_else(|| refuse(StatusCode::BAD_REQUEST, "Unknown kind filter."))?,
        ),
        _ => None,
    };
    let category = match params.category.as_deref() {
        Some(raw) if !raw.trim().is_empty() && !raw.trim().eq_ignore_ascii_case("all") => Some(
            CatalogCategory::parse(raw)
                .ok_or_else(|| refuse(StatusCode::BAD_REQUEST, "Unknown category filter."))?,
        ),
        _ => None,
    };
    let source = match params.source.as_deref() {
        Some(raw) if !raw.trim().is_empty() => Some(
            MarketplaceSourceFilter::parse(raw)
                .ok_or_else(|| refuse(StatusCode::BAD_REQUEST, "Unknown source filter."))?,
        ),
        _ => None,
    };
    let sort = match params.sort.as_deref() {
        Some(raw) if !raw.trim().is_empty() => Some(
            MarketplaceSort::parse(raw)
                .ok_or_else(|| refuse(StatusCode::BAD_REQUEST, "Unknown sort order."))?,
        ),
        _ => None,
    };

    let items = state
        .world
        .list_marketplace(&MarketplaceQuery {
            q: params.q,
            kind,
            category,
            source,
            sort,
        })
        .await
        .map_err(|e| map_error(KitError::Internal(e)))?;

    Ok(Json(json!({ "items": items })))
}

pub async fn get_public(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let detail = state
        .world
        .get_marketplace_item(&id)
        .await
        .map_err(|e| map_error(KitError::Internal(e)))?
        .ok_or_else(|| refuse(StatusCode::NOT_FOUND, "Marketplace item not found."))?;
    Ok(Json(json!(detail)))
}

#[cfg(test)]
mod tests {
    use loka_shared::marketplace::MarketplaceDecision;

    #[test]
    fn marketplace_decision_parses_known_actions_only() {
        assert_eq!(MarketplaceDecision::parse("approve"), Some(MarketplaceDecision::Approve));
        assert_eq!(MarketplaceDecision::parse("reject"), Some(MarketplaceDecision::Reject));
        assert_eq!(MarketplaceDecision::parse("feature"), Some(MarketplaceDecision::Feature));
        assert_eq!(MarketplaceDecision::parse("unfeature"), Some(MarketplaceDecision::Unfeature));
        assert_eq!(MarketplaceDecision::parse("unlist"), Some(MarketplaceDecision::Unlist));
        assert_eq!(MarketplaceDecision::parse("self_approve"), None);
    }
}
