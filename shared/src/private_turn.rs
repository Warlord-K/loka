use anyhow::Result;
use serde_json::Value;
use uuid::Uuid;

use crate::world::WorldStore;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TurnItem {
    pub kind: String,
    pub from_owner: bool,
    pub trusted: bool,
    pub channel_kind: Option<String>,
    pub channel_others: Option<i64>,
    pub quest_by_owner: Option<bool>,
}

const PRIVATE_HOUSEKEEPING: &[&str] = &["tick", "timer.done", "context.compact", "context.reset", "onboarding.finished"];
const OWNER_SPOKEN: &[&str] = &["message", "voice.call"];

fn quest_kind(kind: &str) -> bool {
    kind.starts_with("task.") || kind.starts_with("review.") || kind == "quest.parts"
}

fn item_is_private(item: &TurnItem) -> bool {
    if item.trusted {
        return false;
    }
    let kind = item.kind.as_str();
    match kind {
        _ if OWNER_SPOKEN.contains(&kind) => item.from_owner,
        "channel.mention" | "channel.message" => {
            item.from_owner && item.channel_kind.as_deref() == Some("dm") && item.channel_others == Some(0)
        }
        _ if quest_kind(kind) => item.quest_by_owner == Some(true),
        _ => PRIVATE_HOUSEKEEPING.contains(&kind),
    }
}

pub fn private_reply(items: &[TurnItem]) -> bool {
    !items.is_empty() && items.iter().all(item_is_private)
}

pub fn owner_asked_aside(asked_by: Option<&Value>, owner: Option<Uuid>) -> bool {
    let Some(asked_by) = asked_by else { return false };
    let Some(owner) = owner else { return false };
    asked_by.get("kind").and_then(Value::as_str) == Some("user")
        && asked_by.get("user_id").and_then(Value::as_str).and_then(|id| id.parse::<Uuid>().ok()) == Some(owner)
}

impl WorldStore {
    pub async fn turn_items(&self, agent_id: Uuid) -> Result<Vec<TurnItem>> {
        let rows = sqlx::query_as::<_, (String, bool, bool, Option<String>, Option<i64>, Option<bool>)>(
            "SELECT i.kind,
                    COALESCE(i.payload->>'from_owner', '') = 'true' AND COALESCE(i.payload->>'shell_share', 'false') <> 'true',
                    COALESCE(i.payload->>'trusted', '') = 'true' OR i.guest,
                    c.kind,
                    CASE WHEN c.id IS NULL THEN NULL ELSE (
                      SELECT COUNT(*) FROM channel_members m
                      WHERE m.channel_id = c.id
                        AND NOT (m.member_kind = 'user' AND m.member_id = a.owner_user_id)
                        AND NOT (m.member_kind = 'agent' AND m.member_id = a.id)) END,
                    CASE WHEN t.id IS NULL THEN NULL ELSE t.user_id = a.owner_user_id AND t.assigned_agent_id = a.id END
             FROM agent_inbox i
             JOIN agent_profiles a ON a.id = i.agent_id
             LEFT JOIN channels c ON c.id = CASE WHEN i.payload->>'channel_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (i.payload->>'channel_id')::uuid END
             LEFT JOIN agent_tasks t ON t.id = CASE WHEN i.payload->>'task_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (i.payload->>'task_id')::uuid END
             WHERE i.agent_id = $1 AND i.status = 'processing'",
        )
        .bind(agent_id)
        .fetch_all(self.pool())
        .await?;
        Ok(rows
            .into_iter()
            .map(|(kind, from_owner, trusted, channel_kind, channel_others, quest_by_owner)| TurnItem {
                kind,
                from_owner,
                trusted,
                channel_kind,
                channel_others,
                quest_by_owner,
            })
            .collect())
    }

    pub async fn reply_is_private(&self, agent_id: Uuid) -> Result<bool> {
        Ok(private_reply(&self.turn_items(agent_id).await?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(kind: &str) -> TurnItem {
        TurnItem { kind: kind.into(), from_owner: true, ..TurnItem::default() }
    }

    fn channel(kind: &str, others: i64) -> TurnItem {
        TurnItem { channel_kind: Some(kind.into()), channel_others: Some(others), ..turn("channel.mention") }
    }

    #[test]
    fn only_owner_only_turns_are_private() {
        assert!(private_reply(&[turn("message")]));
        assert!(private_reply(&[turn("message"), turn("tick")]));
        assert!(private_reply(&[channel("dm", 0)]));
        assert!(!private_reply(&[]));
        assert!(!private_reply(&[channel("dm", 1)]));
        assert!(!private_reply(&[channel("public", 0)]));
        assert!(!private_reply(&[TurnItem { from_owner: false, ..turn("message") }]));
        assert!(!private_reply(&[TurnItem { trusted: true, ..turn("message") }]));
        assert!(private_reply(&[TurnItem { quest_by_owner: Some(true), ..turn("task.done") }]));
        assert!(!private_reply(&[TurnItem { quest_by_owner: Some(false), ..turn("task.done") }]));
    }

    #[test]
    fn aside_counts_only_when_the_owner_asked() {
        let owner = Uuid::new_v4();
        let asked = serde_json::json!({ "kind": "user", "user_id": owner.to_string() });
        assert!(owner_asked_aside(Some(&asked), Some(owner)));
        assert!(!owner_asked_aside(Some(&asked), Some(Uuid::new_v4())));
        assert!(!owner_asked_aside(None, Some(owner)));
        assert!(!owner_asked_aside(Some(&serde_json::json!({ "kind": "agent" })), Some(owner)));
    }
}
