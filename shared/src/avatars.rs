use anyhow::Result;
use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::world::WorldStore;

pub const MAX_AVATAR_BYTES: usize = 512 * 1024;
pub const AVATAR_TYPES: &[&str] = &["image/png", "image/jpeg", "image/webp", "image/gif"];

pub fn avatar_url(user: Uuid, at: Option<DateTime<Utc>>) -> Option<String> {
    at.map(|at| format!("/api/world/people/{user}/avatar?v={}", at.timestamp_millis()))
}

impl WorldStore {
    pub async fn set_avatar(&self, user: Uuid, mime: &str, bytes: &[u8]) -> Result<DateTime<Utc>> {
        Ok(sqlx::query_scalar(
            "INSERT INTO user_avatars (user_id, mime, bytes, updated_at) VALUES ($1, $2, $3, now())
             ON CONFLICT (user_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, updated_at = now()
             RETURNING updated_at",
        )
        .bind(user)
        .bind(mime)
        .bind(bytes)
        .fetch_one(self.pool())
        .await?)
    }

    pub async fn clear_avatar(&self, user: Uuid) -> Result<()> {
        sqlx::query("DELETE FROM user_avatars WHERE user_id = $1").bind(user).execute(self.pool()).await?;
        Ok(())
    }

    pub async fn avatar_at(&self, user: Uuid) -> Result<Option<DateTime<Utc>>> {
        Ok(sqlx::query_scalar("SELECT updated_at FROM user_avatars WHERE user_id = $1").bind(user).fetch_optional(self.pool()).await?)
    }

    pub async fn avatar_for_viewer(&self, user: Uuid, viewer: Uuid) -> Result<Option<(String, Vec<u8>)>> {
        Ok(sqlx::query_as(
            "SELECT a.mime, a.bytes FROM user_avatars a
             WHERE a.user_id = $1
               AND ($1 = $2 OR EXISTS (
                 SELECT 1 FROM org_members mine JOIN org_members theirs ON theirs.org_id = mine.org_id
                 WHERE mine.user_id = $2 AND theirs.user_id = $1
               ))",
        )
        .bind(user)
        .bind(viewer)
        .fetch_optional(self.pool())
        .await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_changes_with_the_upload_time() {
        let user = Uuid::nil();
        assert_eq!(avatar_url(user, None), None);
        let at = DateTime::from_timestamp_millis(1_700_000_000_123).unwrap();
        assert_eq!(avatar_url(user, Some(at)).unwrap(), format!("/api/world/people/{user}/avatar?v=1700000000123"));
    }
}
