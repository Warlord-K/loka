use anyhow::{anyhow, Result};
use loro::{ExportMode, Frontiers, LoroDoc, LoroMap, ToJson, UpdateOptions, ValueOrContainer};
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

const SERVER_PEER: u64 = 1;
const COMPACT_AFTER: i32 = 64;
const LINE_DIFF_BYTES: usize = 64 * 1024;
const LIST: &str = "L:";
const PLAIN: &str = "V:";

pub struct Content<'a> {
    pub title: &'a str,
    pub folder: &'a str,
    pub tags: &'a [String],
    pub body: Option<&'a str>,
    pub canvas: Option<&'a Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub title: String,
    pub folder: String,
    pub tags: Vec<String>,
    pub body: String,
    pub canvas: Option<Value>,
}

struct Stored {
    snapshot: Vec<u8>,
    updates: Vec<Vec<u8>>,
    pending: i32,
}

fn open(stored: Option<&Stored>) -> Result<LoroDoc> {
    let doc = LoroDoc::new();
    if let Some(stored) = stored {
        doc.import(&stored.snapshot).map_err(|e| anyhow!("unreadable history: {e}"))?;
        if !stored.updates.is_empty() {
            doc.import_batch(&stored.updates).map_err(|e| anyhow!("unreadable history: {e}"))?;
        }
    }
    doc.set_peer_id(SERVER_PEER).map_err(|e| anyhow!("history peer: {e}"))?;
    Ok(doc)
}

fn same(map: &LoroMap, key: &str, value: &str) -> bool {
    matches!(map.get(key), Some(ValueOrContainer::Value(v)) if v.to_json_value().as_str() == Some(value))
}

fn set(map: &LoroMap, key: &str, value: &str) -> Result<()> {
    if !same(map, key, value) {
        map.insert(key, value).map_err(|e| anyhow!("history write: {e}"))?;
    }
    Ok(())
}

fn drop_missing(map: &LoroMap, keep: &[String]) -> Result<()> {
    for key in map.keys().map(|k| k.to_string()).collect::<Vec<_>>() {
        if !keep.contains(&key) {
            map.delete(&key).map_err(|e| anyhow!("history write: {e}"))?;
        }
    }
    Ok(())
}

fn keyed_rows(value: &Value) -> Option<Vec<(String, &Map<String, Value>)>> {
    let rows = value.as_array()?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let row = row.as_object()?;
        let id = row.get("id")?.as_str()?.to_string();
        if out.iter().any(|(seen, _): &(String, _)| *seen == id) {
            return None;
        }
        out.push((id, row));
    }
    Some(out)
}

fn write_canvas(map: &LoroMap, canvas: &Value) -> Result<()> {
    let empty = Map::new();
    let fields = canvas.as_object().unwrap_or(&empty);
    let mut keep = Vec::new();
    for (key, value) in fields {
        match keyed_rows(value) {
            Some(rows) => {
                let name = format!("{LIST}{key}");
                let list = map.ensure_mergeable_map(&name).map_err(|e| anyhow!("history write: {e}"))?;
                let order: Vec<&str> = rows.iter().map(|(id, _)| id.as_str()).collect();
                set(&list, "order", &serde_json::to_string(&order)?)?;
                let table = list.ensure_mergeable_map("rows").map_err(|e| anyhow!("history write: {e}"))?;
                let ids: Vec<String> = rows.iter().map(|(id, _)| id.clone()).collect();
                drop_missing(&table, &ids)?;
                for (id, row) in rows {
                    let cells = table.ensure_mergeable_map(&id).map_err(|e| anyhow!("history write: {e}"))?;
                    let names: Vec<String> = row.keys().cloned().collect();
                    drop_missing(&cells, &names)?;
                    for (field, cell) in row {
                        set(&cells, field, &serde_json::to_string(cell)?)?;
                    }
                }
                keep.push(name);
            }
            None => {
                let name = format!("{PLAIN}{key}");
                set(map, &name, &serde_json::to_string(value)?)?;
                keep.push(name);
            }
        }
    }
    drop_missing(map, &keep)
}

fn read_canvas(value: &Value) -> Result<Value> {
    let mut out = Map::new();
    for (name, stored) in value.as_object().into_iter().flatten() {
        if let Some(key) = name.strip_prefix(PLAIN) {
            out.insert(key.to_string(), serde_json::from_str(stored.as_str().unwrap_or("null"))?);
        } else if let Some(key) = name.strip_prefix(LIST) {
            let order: Vec<String> = serde_json::from_str(stored.get("order").and_then(Value::as_str).unwrap_or("[]"))?;
            let rows = stored.get("rows").and_then(Value::as_object);
            let mut list = Vec::with_capacity(order.len());
            for id in order {
                let mut row = Map::new();
                for (field, cell) in rows.and_then(|r| r.get(&id)).and_then(Value::as_object).into_iter().flatten() {
                    row.insert(field.clone(), serde_json::from_str(cell.as_str().unwrap_or("null"))?);
                }
                list.push(Value::Object(row));
            }
            out.insert(key.to_string(), Value::Array(list));
        }
    }
    Ok(Value::Object(out))
}

pub fn write(doc: &LoroDoc, content: &Content<'_>) -> Result<()> {
    let meta = doc.get_map("meta");
    set(&meta, "title", content.title)?;
    set(&meta, "folder", content.folder)?;
    set(&meta, "tags", &serde_json::to_string(content.tags)?)?;
    if let Some(body) = content.body {
        let text = doc.get_text("body");
        if text.to_string() != body {
            let done = if body.len() > LINE_DIFF_BYTES {
                text.update_by_line(body, UpdateOptions::default())
            } else {
                text.update(body, UpdateOptions::default())
            };
            if done.is_err() {
                text.delete(0, text.len_unicode()).map_err(|e| anyhow!("history write: {e}"))?;
                text.insert(0, body).map_err(|e| anyhow!("history write: {e}"))?;
            }
        }
    }
    if let Some(canvas) = content.canvas {
        write_canvas(&doc.get_map("canvas"), canvas)?;
    }
    doc.commit();
    Ok(())
}

pub fn read(doc: &LoroDoc) -> Result<Snapshot> {
    let value = doc.get_deep_value().to_json_value();
    let meta = value.get("meta");
    let text = |key: &str| meta.and_then(|m| m.get(key)).and_then(Value::as_str).unwrap_or("").to_string();
    let tags = serde_json::from_str(&text("tags")).unwrap_or_default();
    let canvas = match value.get("canvas") {
        Some(c) if c.as_object().is_some_and(|m| !m.is_empty()) => Some(read_canvas(c)?),
        _ => None,
    };
    Ok(Snapshot {
        title: text("title"),
        folder: text("folder"),
        tags,
        body: value.get("body").and_then(Value::as_str).unwrap_or("").to_string(),
        canvas,
    })
}

pub fn at(doc: &LoroDoc, version: &[u8]) -> Result<Snapshot> {
    let frontiers = Frontiers::decode(version).map_err(|e| anyhow!("unreadable version: {e}"))?;
    read(&doc.fork_at(&frontiers).map_err(|e| anyhow!("missing version: {e}"))?)
}

async fn stored(conn: &mut PgConnection, report: Uuid) -> Result<Option<Stored>> {
    let Some((snapshot, pending)) = sqlx::query_as::<_, (Vec<u8>, i32)>("SELECT snapshot, pending FROM world_report_docs WHERE report_id = $1")
        .bind(report)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Ok(None);
    };
    let updates = sqlx::query_scalar::<_, Vec<u8>>("SELECT bytes FROM world_report_doc_updates WHERE report_id = $1 ORDER BY id")
        .bind(report)
        .fetch_all(&mut *conn)
        .await?;
    Ok(Some(Stored { snapshot, updates, pending }))
}

pub async fn load(conn: &mut PgConnection, report: Uuid) -> Result<Option<LoroDoc>> {
    match stored(conn, report).await? {
        Some(s) => Ok(Some(open(Some(&s))?)),
        None => Ok(None),
    }
}

enum Save {
    Fresh(Vec<u8>),
    Append(Vec<u8>),
    Compact(Vec<u8>),
}

fn change(stored: Option<&Stored>, base: Option<&Content<'_>>, next: &Content<'_>) -> Result<(Save, Vec<u8>)> {
    let doc = open(stored)?;
    if stored.is_none() {
        if let Some(base) = base {
            write(&doc, base)?;
        }
    }
    let before = doc.oplog_vv();
    write(&doc, next)?;
    let version = doc.oplog_frontiers().encode();
    let export = |mode| doc.export(mode).map_err(|e| anyhow!("history export: {e}"));
    let save = match stored {
        None => Save::Fresh(export(ExportMode::Snapshot)?),
        Some(s) if s.pending + 1 >= COMPACT_AFTER => Save::Compact(export(ExportMode::Snapshot)?),
        Some(_) => Save::Append(export(ExportMode::updates(&before))?),
    };
    Ok((save, version))
}

pub async fn record(conn: &mut PgConnection, report: Uuid, base: Option<&Content<'_>>, next: &Content<'_>) -> Result<Vec<u8>> {
    let current = stored(conn, report).await?;
    let (save, version) = change(current.as_ref(), base, next)?;
    match save {
        Save::Fresh(snapshot) => {
            sqlx::query("INSERT INTO world_report_docs (report_id, snapshot) VALUES ($1, $2)").bind(report).bind(snapshot).execute(&mut *conn).await?;
        }
        Save::Append(bytes) => {
            sqlx::query("INSERT INTO world_report_doc_updates (report_id, bytes) VALUES ($1, $2)").bind(report).bind(bytes).execute(&mut *conn).await?;
            sqlx::query("UPDATE world_report_docs SET pending = pending + 1, updated_at = NOW() WHERE report_id = $1").bind(report).execute(&mut *conn).await?;
        }
        Save::Compact(snapshot) => {
            sqlx::query("UPDATE world_report_docs SET snapshot = $2, pending = 0, updated_at = NOW() WHERE report_id = $1")
                .bind(report)
                .bind(snapshot)
                .execute(&mut *conn)
                .await?;
            sqlx::query("DELETE FROM world_report_doc_updates WHERE report_id = $1").bind(report).execute(&mut *conn).await?;
        }
    }
    Ok(version)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn content<'a>(title: &'a str, tags: &'a [String], body: Option<&'a str>, canvas: Option<&'a Value>) -> Content<'a> {
        Content { title, folder: "", tags, body, canvas }
    }

    #[test]
    fn every_version_reads_back_and_history_stays_small() -> Result<()> {
        let tags = vec!["plan".to_string()];
        let mut stored: Option<Stored> = None;
        let mut versions = Vec::new();
        let mut canvases = Vec::new();
        for step in 0..200 {
            let items: Vec<Value> = (0..300)
                .map(|i| json!({ "id": format!("n{i}"), "kind": "note", "x": if i == step % 300 { step as f64 } else { i as f64 }, "y": 0.0, "text": format!("note {i}") }))
                .collect();
            let canvas = json!({ "items": items, "edges": [{ "from": "n1", "to": "n2" }] });
            let next = content("Board", &tags, None, Some(&canvas));
            let (save, version) = change(stored.as_ref(), None, &next)?;
            stored = Some(match (stored.take(), save) {
                (None, Save::Fresh(snapshot)) | (Some(_), Save::Compact(snapshot)) => Stored { snapshot, updates: Vec::new(), pending: 0 },
                (Some(mut s), Save::Append(bytes)) => {
                    s.updates.push(bytes);
                    s.pending += 1;
                    s
                }
                _ => unreachable!(),
            });
            versions.push(version);
            canvases.push(canvas);
        }
        let s = stored.unwrap();
        let size = s.snapshot.len() + s.updates.iter().map(Vec::len).sum::<usize>();
        let full = canvases.iter().map(|c| c.to_string().len()).sum::<usize>();
        assert!(size * 20 < full, "history {size} bytes against {full} in copies");
        let doc = open(Some(&s))?;
        for (version, canvas) in versions.iter().zip(&canvases).step_by(37) {
            assert_eq!(at(&doc, version)?.canvas.as_ref(), Some(canvas));
        }
        assert_eq!(read(&doc)?.canvas.as_ref(), canvases.last());
        Ok(())
    }

    #[test]
    fn text_titles_and_tags_follow_each_version() -> Result<()> {
        let first_tags = vec!["a".to_string()];
        let second_tags: Vec<String> = Vec::new();
        let base = content("Old", &first_tags, Some("one\ntwo\n"), None);
        let next = content("New", &second_tags, Some("one\nthree\n"), None);
        let (save, first) = change(None, None, &base)?;
        let Save::Fresh(snapshot) = save else { unreachable!() };
        let stored = Stored { snapshot, updates: Vec::new(), pending: 0 };
        let (save, second) = change(Some(&stored), None, &next)?;
        let Save::Append(update) = save else { unreachable!() };
        let doc = open(Some(&Stored { updates: vec![update], ..stored }))?;
        assert_eq!(at(&doc, &first)?, Snapshot { title: "Old".into(), folder: String::new(), tags: first_tags, body: "one\ntwo\n".into(), canvas: None });
        assert_eq!(at(&doc, &second)?, Snapshot { title: "New".into(), folder: String::new(), tags: second_tags, body: "one\nthree\n".into(), canvas: None });
        Ok(())
    }
}
