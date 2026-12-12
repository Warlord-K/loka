#[allow(unused_imports)]
use super::*;

pub const INPUT_TAG_TONES: &[&str] = &["ink", "amber", "blue", "green", "rose"];

pub const DEFAULT_INPUT_TAGS: &[(&str, &str, &str)] = &[
    ("decision", "Decision", "amber"),
    ("draft", "Draft review", "blue"),
    ("reply", "Reply", "green"),
    ("action", "Action needed", "rose"),
    ("review", "Review", "ink"),
];

pub fn clean_input_tag_slug(raw: &str) -> Option<String> {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch.is_whitespace()) && !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 32 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    (!trimmed.is_empty()).then_some(trimmed)
}

pub fn clean_input_tag_label(raw: &str) -> Option<String> {
    let cleaned = raw
        .replace(['\u{2014}', '\u{2013}'], "-")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(36).collect())
}

pub fn clean_input_tag_tone(raw: Option<&str>) -> String {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some(tone) if INPUT_TAG_TONES.contains(&tone) => tone.to_string(),
        _ => "amber".to_string(),
    }
}

pub fn format_input_tags_for_prompt(tags: &[InputTag]) -> String {
    if tags.is_empty() {
        return String::new();
    }
    let list = tags
        .iter()
        .map(|t| format!("{} ({})", t.slug, t.label))
        .collect::<Vec<_>>()
        .join(", ");
    format!("Needs-you tags: {list}")
}

impl WorldStore {
    async fn ensure_owner_input_tags(&self, owner_user_id: Uuid, org_id: Option<Uuid>) -> Result<()> {
        let seeded: Option<bool> = sqlx::query_scalar("SELECT input_tags_seeded FROM users WHERE id = $1")
            .bind(owner_user_id)
            .fetch_optional(&self.pool)
            .await?;
        if seeded != Some(false) {
            return Ok(());
        }
        let mut tx = self.pool.begin().await?;
        let locked: Option<bool> =
            sqlx::query_scalar("SELECT input_tags_seeded FROM users WHERE id = $1 FOR UPDATE")
                .bind(owner_user_id)
                .fetch_optional(&mut *tx)
                .await?;
        if locked == Some(false) {
            for (idx, (slug, label, tone)) in DEFAULT_INPUT_TAGS.iter().enumerate() {
                sqlx::query(
                    "INSERT INTO world_input_tags (owner_user_id, org_id, slug, label, tone, position)
                     VALUES ($1, $2, $3, $4, $5, $6)
                     ON CONFLICT (owner_user_id, slug) DO NOTHING",
                )
                .bind(owner_user_id)
                .bind(org_id)
                .bind(slug)
                .bind(label)
                .bind(tone)
                .bind(idx as i32)
                .execute(&mut *tx)
                .await?;
            }
            sqlx::query("UPDATE users SET input_tags_seeded = TRUE WHERE id = $1")
                .bind(owner_user_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn list_input_tags(&self, owner_user_id: Uuid, org_id: Option<Uuid>) -> Result<Vec<InputTag>> {
        self.ensure_owner_input_tags(owner_user_id, org_id).await?;
        Ok(sqlx::query_as::<_, InputTag>(
            "SELECT * FROM world_input_tags WHERE owner_user_id = $1 ORDER BY position ASC, created_at ASC",
        )
        .bind(owner_user_id)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn create_input_tag(
        &self,
        owner_user_id: Uuid,
        org_id: Option<Uuid>,
        label: &str,
        slug: Option<&str>,
        tone: Option<&str>,
    ) -> Result<InputTag> {
        self.ensure_owner_input_tags(owner_user_id, org_id).await?;
        let clean_label = clean_input_tag_label(label)
            .ok_or_else(|| anyhow::anyhow!("tag label is required"))?;
        let clean_slug = slug
            .and_then(clean_input_tag_slug)
            .or_else(|| clean_input_tag_slug(&clean_label))
            .ok_or_else(|| anyhow::anyhow!("tag slug must contain letters or numbers"))?;
        let clean_tone = clean_input_tag_tone(tone);
        let next_pos: i32 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(position) + 1, 0) FROM world_input_tags WHERE owner_user_id = $1",
        )
        .bind(owner_user_id)
        .fetch_one(&self.pool)
        .await?;
        Ok(sqlx::query_as::<_, InputTag>(
            "INSERT INTO world_input_tags (owner_user_id, org_id, slug, label, tone, position)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING *",
        )
        .bind(owner_user_id)
        .bind(org_id)
        .bind(&clean_slug)
        .bind(&clean_label)
        .bind(&clean_tone)
        .bind(next_pos)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn update_input_tag(
        &self,
        owner_user_id: Uuid,
        id: Uuid,
        label: Option<&str>,
        tone: Option<&str>,
        position: Option<i32>,
    ) -> Result<Option<InputTag>> {
        let clean_label = match label {
            Some(raw) => Some(
                clean_input_tag_label(raw)
                    .ok_or_else(|| anyhow::anyhow!("tag label cannot be empty"))?,
            ),
            None => None,
        };
        let clean_tone = match tone {
            Some(raw) => {
                let lowered = raw.trim().to_ascii_lowercase();
                if !INPUT_TAG_TONES.contains(&lowered.as_str()) {
                    anyhow::bail!("tone must be one of: {}", INPUT_TAG_TONES.join(", "));
                }
                Some(lowered)
            }
            None => None,
        };
        Ok(sqlx::query_as::<_, InputTag>(
            "UPDATE world_input_tags
                SET label = COALESCE($3, label),
                    tone = COALESCE($4, tone),
                    position = COALESCE($5, position)
              WHERE id = $1 AND owner_user_id = $2
              RETURNING *",
        )
        .bind(id)
        .bind(owner_user_id)
        .bind(clean_label)
        .bind(clean_tone)
        .bind(position)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn reorder_input_tags(&self, owner_user_id: Uuid, ordered_ids: &[Uuid]) -> Result<Vec<InputTag>> {
        let mut tx = self.pool.begin().await?;
        for (idx, id) in ordered_ids.iter().enumerate() {
            sqlx::query("UPDATE world_input_tags SET position = $3 WHERE id = $1 AND owner_user_id = $2")
                .bind(id)
                .bind(owner_user_id)
                .bind(idx as i32)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.list_input_tags(owner_user_id, None).await
    }

    pub async fn delete_input_tag(&self, owner_user_id: Uuid, id: Uuid) -> Result<bool> {
        let done = sqlx::query("DELETE FROM world_input_tags WHERE id = $1 AND owner_user_id = $2")
            .bind(id)
            .bind(owner_user_id)
            .execute(&self.pool)
            .await?;
        Ok(done.rows_affected() > 0)
    }

    pub async fn resolve_owner_input_tag(
        &self,
        owner_user_id: Uuid,
        org_id: Option<Uuid>,
        requested: Option<&str>,
    ) -> Result<std::result::Result<Option<String>, Vec<String>>> {
        let tags = self.list_input_tags(owner_user_id, org_id).await?;
        let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(Ok(tags.first().map(|t| t.slug.clone())));
        };
        let norm_slug = clean_input_tag_slug(raw);
        let lower = raw.to_ascii_lowercase();
        if let Some(found) = tags.iter().find(|t| {
            norm_slug.as_deref() == Some(t.slug.as_str())
                || t.label.to_ascii_lowercase() == lower
        }) {
            return Ok(Ok(Some(found.slug.clone())));
        }
        Ok(Err(tags.into_iter().map(|t| t.slug).collect()))
    }
}
