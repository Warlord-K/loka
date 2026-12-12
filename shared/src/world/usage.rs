#[allow(unused_imports)]
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct AgentUsageRow {
    pub bucket: String,
    pub runs: i64,
    pub cost_usd: f64,
    pub input_tokens: i64,
    pub cached_input_tokens: i64,
    #[serde(default)]
    pub measured_input_tokens: i64,
    #[serde(default)]
    pub measured_cached_input_tokens: i64,
    pub output_tokens: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentUsage {
    pub days: i32,
    pub total: AgentUsageRow,
    pub per_day: Vec<AgentUsageRow>,
    pub per_kind: Vec<AgentUsageRow>,
    pub per_backend: Vec<AgentUsageRow>,
    #[serde(default)]
    pub prefix: Vec<crate::ledgers::PrefixSummaryRow>,
    #[serde(default)]
    pub wakes: Vec<crate::ledgers::WakeSummaryRow>,
    #[serde(default)]
    pub scaffold_ab: Vec<crate::ledgers::ScaffoldComparisonRow>,
}

impl WorldStore {
    pub async fn spend_blocker(&self, agent_id: Uuid) -> Result<Option<String>> {
        let row: Option<(Option<String>, bool)> = sqlx::query_as(
            "SELECT paused_reason, world_agent_over_budget(id) IS NOT NULL FROM agent_profiles WHERE id = $1",
        )
        .bind(agent_id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(match row {
            None => Some("that agent is gone".into()),
            Some((Some(reason), _)) => Some(format!("your main agent is paused: {reason}")),
            Some((None, true)) => Some("your main agent has used its daily budget; try again tomorrow or raise the budget".into()),
            Some((None, false)) => None,
        })
    }

    pub async fn tokens_today(&self, agent_ids: &[Uuid]) -> Result<Vec<(Uuid, i64)>> {
        Ok(sqlx::query_as::<_, (Uuid, i64)>("SELECT id, world_agent_tokens_today(id) FROM agent_profiles WHERE id = ANY($1)")
            .bind(agent_ids)
            .fetch_all(&self.pool)
            .await?)
    }

    pub async fn metered(&self, agent_id: Uuid) -> Result<bool> {
        Ok(sqlx::query_scalar::<_, bool>(
            "SELECT a.daily_budget_usd IS NOT NULL OR a.daily_token_budget IS NOT NULL
                    OR o.daily_budget_usd IS NOT NULL OR o.daily_token_budget IS NOT NULL
             FROM agent_profiles a LEFT JOIN orgs o ON o.id = a.org_id WHERE a.id = $1",
        )
        .bind(agent_id)
        .fetch_optional(&self.pool)
        .await?
        .unwrap_or(false))
    }

    pub async fn budget_pause(&self, agent_id: Uuid) -> Result<Option<String>> {
        let reason: Option<String> = sqlx::query_scalar("SELECT paused_reason FROM agent_profiles WHERE id = $1")
            .bind(agent_id)
            .fetch_optional(&self.pool)
            .await?
            .flatten();
        Ok(reason.filter(|r| crate::withdraw::is_budget_pause(r)))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn record_live_usage(
        &self,
        run_id: Uuid,
        cost_usd: f64,
        input_tokens: i64,
        cached_input_tokens: i64,
        output_tokens: i64,
        cache_write_input_tokens: Option<i64>,
        cache_usage_measured: bool,
    ) -> Result<crate::withdraw::StoppedWork> {
        let agent: Option<Uuid> = sqlx::query_scalar(
            "UPDATE session_runs SET cost_usd = GREATEST(cost_usd, $2),
               cached_input_tokens = GREATEST(cached_input_tokens, $4),
               cache_write_input_tokens = CASE
                   WHEN input_tokens > $3 THEN cache_write_input_tokens
                   WHEN input_tokens = $3 AND ($6::bigint IS NULL OR $6 > $3) THEN cache_write_input_tokens
                   WHEN $6::bigint IS NULL OR $6 > $3 THEN NULL
                   WHEN input_tokens = $3 THEN GREATEST(COALESCE(cache_write_input_tokens, 0), $6)
                   ELSE GREATEST(COALESCE(cache_write_input_tokens, 0), $6) END,
               cache_usage_measured = CASE
                   WHEN cache_usage_measured AND input_tokens >= $3 AND cached_input_tokens >= $4 THEN true
                   WHEN $7 AND $3 >= input_tokens AND $4 >= cached_input_tokens THEN true
                   ELSE false END,
               input_tokens = GREATEST(input_tokens, $3), output_tokens = GREATEST(output_tokens, $5)
             WHERE id = $1 AND status = 'running'
               AND (cost_usd < $2 OR input_tokens < $3 OR cached_input_tokens < $4
                    OR (input_tokens <= $3 AND $6::bigint IS NOT NULL AND $6 <= $3
                        AND COALESCE(cache_write_input_tokens, -1) < $6)
                    OR output_tokens < $5 OR cache_usage_measured IS DISTINCT FROM
                       ((cache_usage_measured AND input_tokens >= $3 AND cached_input_tokens >= $4)
                        OR ($7 AND $3 >= input_tokens AND $4 >= cached_input_tokens)))
             RETURNING agent_id",
        )
        .bind(run_id)
        .bind(cost_usd.max(0.0))
        .bind(input_tokens.max(0))
        .bind(cached_input_tokens.max(0))
        .bind(output_tokens.max(0))
        .bind(cache_write_input_tokens.map(|tokens| tokens.max(0)))
        .bind(cache_usage_measured)
        .fetch_optional(&self.pool)
        .await?;
        let Some(agent) = agent else {
            return Ok(Default::default());
        };
        if self.budget_pause(agent).await?.is_none() {
            return Ok(Default::default());
        }
        crate::withdraw::stop_budget_paused_work(&self.pool, Some(agent)).await
    }

    pub async fn spent_today(&self, agent_ids: &[Uuid]) -> Result<Vec<(Uuid, f64)>> {
        Ok(sqlx::query_as::<_, (Uuid, f64)>("SELECT id, world_agent_spent_today(id) FROM agent_profiles WHERE id = ANY($1)")
            .bind(agent_ids)
            .fetch_all(&self.pool)
            .await?)
    }

    pub async fn agent_cost(&self, agent_id: Uuid) -> Result<(f64, i64, Option<i64>, Option<i64>)> {
        Ok(sqlx::query_as::<_, (f64, i64, Option<i64>, Option<i64>)>(
            "SELECT COALESCE((SELECT cost_usd::float8 FROM agent_usage_totals WHERE agent_id = $1), 0),
                    COALESCE((SELECT tokens FROM agent_usage_totals WHERE agent_id = $1), 0),
                    (SELECT measured_input_tokens FROM agent_usage_totals WHERE agent_id = $1),
                    (SELECT measured_cached_input_tokens FROM agent_usage_totals WHERE agent_id = $1)",
        )
        .bind(agent_id)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn agent_costs(&self, agent_ids: &[Uuid]) -> Result<HashMap<Uuid, (f64, i64, Option<i64>, Option<i64>)>> {
        if agent_ids.is_empty() {
            return Ok(HashMap::new());
        }
        let rows = sqlx::query_as::<_, (Uuid, f64, i64, Option<i64>, Option<i64>)>(
            "SELECT agent_id, cost_usd::float8, tokens, measured_input_tokens, measured_cached_input_tokens FROM agent_usage_totals WHERE agent_id = ANY($1)",
        )
        .bind(agent_ids)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(|(id, cost, tokens, input, cached)| (id, (cost, tokens, input, cached))).collect())
    }

    pub async fn agent_usage(&self, agent_id: Uuid, days: i32) -> Result<AgentUsage> {
        let mut total = sqlx::query_as::<_, AgentUsageRow>(
            "SELECT 'total' AS bucket, COUNT(*)::int8 AS runs, COALESCE(SUM(r.cost_usd), 0)::float8 AS cost_usd,
                    COALESCE(SUM(r.input_tokens), 0)::int8 AS input_tokens,
                    COALESCE(SUM(r.cached_input_tokens), 0)::int8 AS cached_input_tokens,
                    COALESCE(SUM(r.input_tokens) FILTER (WHERE r.cache_usage_measured), 0)::int8 AS measured_input_tokens,
                    COALESCE(SUM(r.cached_input_tokens) FILTER (WHERE r.cache_usage_measured), 0)::int8 AS measured_cached_input_tokens,
                    COALESCE(SUM(r.output_tokens), 0)::int8 AS output_tokens
             FROM session_runs r
             WHERE r.agent_id = $1 AND r.created_at >= NOW() - make_interval(days => $2)",
        )
        .bind(agent_id)
        .bind(days)
        .fetch_one(&self.pool)
        .await?;
        total.bucket = format!("Last {days} days");

        let per_day = sqlx::query_as::<_, AgentUsageRow>(
            "SELECT to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS bucket, COUNT(*)::int8 AS runs,
                    COALESCE(SUM(r.cost_usd), 0)::float8 AS cost_usd,
                    COALESCE(SUM(r.input_tokens), 0)::int8 AS input_tokens,
                    COALESCE(SUM(r.cached_input_tokens), 0)::int8 AS cached_input_tokens,
                    COALESCE(SUM(r.input_tokens) FILTER (WHERE r.cache_usage_measured), 0)::int8 AS measured_input_tokens,
                    COALESCE(SUM(r.cached_input_tokens) FILTER (WHERE r.cache_usage_measured), 0)::int8 AS measured_cached_input_tokens,
                    COALESCE(SUM(r.output_tokens), 0)::int8 AS output_tokens
             FROM session_runs r
             WHERE r.agent_id = $1 AND r.created_at >= NOW() - make_interval(days => $2)
             GROUP BY 1 ORDER BY 1 DESC",
        )
        .bind(agent_id)
        .bind(days)
        .fetch_all(&self.pool)
        .await?;

        let per_kind = sqlx::query_as::<_, AgentUsageRow>(
            "SELECT r.kind AS bucket, COUNT(*)::int8 AS runs, COALESCE(SUM(r.cost_usd), 0)::float8 AS cost_usd,
                    COALESCE(SUM(r.input_tokens), 0)::int8 AS input_tokens,
                    COALESCE(SUM(r.cached_input_tokens), 0)::int8 AS cached_input_tokens,
                    COALESCE(SUM(r.input_tokens) FILTER (WHERE r.cache_usage_measured), 0)::int8 AS measured_input_tokens,
                    COALESCE(SUM(r.cached_input_tokens) FILTER (WHERE r.cache_usage_measured), 0)::int8 AS measured_cached_input_tokens,
                    COALESCE(SUM(r.output_tokens), 0)::int8 AS output_tokens
             FROM session_runs r
             WHERE r.agent_id = $1 AND r.created_at >= NOW() - make_interval(days => $2)
             GROUP BY 1 ORDER BY 3 DESC, 2 DESC",
        )
        .bind(agent_id)
        .bind(days)
        .fetch_all(&self.pool)
        .await?;

        let per_backend = sqlx::query_as::<_, AgentUsageRow>(
            "SELECT s.backend || ' ' || s.model AS bucket, COUNT(*)::int8 AS runs, COALESCE(SUM(r.cost_usd), 0)::float8 AS cost_usd,
                    COALESCE(SUM(r.input_tokens), 0)::int8 AS input_tokens,
                    COALESCE(SUM(r.cached_input_tokens), 0)::int8 AS cached_input_tokens,
                    COALESCE(SUM(r.input_tokens) FILTER (WHERE r.cache_usage_measured), 0)::int8 AS measured_input_tokens,
                    COALESCE(SUM(r.cached_input_tokens) FILTER (WHERE r.cache_usage_measured), 0)::int8 AS measured_cached_input_tokens,
                    COALESCE(SUM(r.output_tokens), 0)::int8 AS output_tokens
             FROM session_runs r
             JOIN agent_sessions s ON s.id = r.session_id
             WHERE r.agent_id = $1 AND r.created_at >= NOW() - make_interval(days => $2)
             GROUP BY 1 ORDER BY 3 DESC, 2 DESC",
        )
        .bind(agent_id)
        .bind(days)
        .fetch_all(&self.pool)
        .await?;
        let (prefix, wakes, scaffold_ab) = tokio::try_join!(
            self.agent_prefix_summary(agent_id, days),
            self.agent_wake_summary(agent_id, days),
            self.agent_scaffold_comparison(agent_id, days),
        )?;

        Ok(AgentUsage { days, total, per_day, per_kind, per_backend, prefix, wakes, scaffold_ab })
    }
}
