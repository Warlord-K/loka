use std::time::Duration;

use anyhow::{bail, Result};
use serde::Serialize;

use crate::feeds;

const PAGE_LIMIT: usize = 768 * 1024;
const IMAGE_LIMIT: usize = 3 * 1024 * 1024;
const TITLE_MAX: usize = 200;
const DESCRIPTION_MAX: usize = 300;
const IMAGE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct LinkPreview {
    pub url: String,
    pub site: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub image: Option<String>,
}

async fn read_limited(mut resp: reqwest::Response, limit: usize, truncate: bool) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if body.len() + chunk.len() > limit {
            if truncate {
                body.extend_from_slice(&chunk[..limit - body.len()]);
                break;
            }
            bail!("the file is larger than {} KB", limit / 1024);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn content_type(resp: &reqwest::Response) -> String {
    resp.headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
        .unwrap_or_default()
}

pub async fn preview(url: &str) -> Result<LinkPreview> {
    let resp = feeds::get_public_quick(url, Duration::from_secs(6), "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5").await?;
    let base = resp.url().clone();
    if !content_type(&resp).contains("html") {
        bail!("the page is not HTML");
    }
    let body = read_limited(resp, PAGE_LIMIT, true).await?;
    Ok(parse(&base, &String::from_utf8_lossy(&body)))
}

pub async fn image(url: &str) -> Result<(String, Vec<u8>)> {
    let resp = feeds::get_public_quick(url, Duration::from_secs(8), "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9").await?;
    let mime = content_type(&resp);
    if !IMAGE_TYPES.contains(&mime.as_str()) {
        bail!("the preview image is not a supported picture");
    }
    let body = read_limited(resp, IMAGE_LIMIT, false).await?;
    Ok((mime, body))
}

const ICON_LIMIT: usize = 256 * 1024;
const ICON_TYPES: &[&str] = &["image/x-icon", "image/vnd.microsoft.icon", "image/png", "image/jpeg", "image/webp", "image/gif"];

pub fn icon_host(host: &str) -> Option<String> {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    let valid = !host.is_empty()
        && host.len() <= 253
        && host.contains('.')
        && host.split('.').all(|label| !label.is_empty() && label.len() <= 63 && !label.starts_with('-') && !label.ends_with('-') && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    valid.then_some(host)
}

pub async fn favicon(host: &str) -> Result<(String, Vec<u8>)> {
    let Some(host) = icon_host(host) else { bail!("not a site name") };
    let resp = feeds::get_public_quick(&format!("https://{host}/favicon.ico"), Duration::from_secs(5), "image/x-icon,image/png,image/webp,image/*;q=0.8").await?;
    if !resp.status().is_success() {
        bail!("the site has no icon");
    }
    let mime = match content_type(&resp).as_str() {
        "image/vnd.microsoft.icon" => "image/x-icon".to_string(),
        other => other.to_string(),
    };
    if !ICON_TYPES.contains(&mime.as_str()) {
        bail!("the site icon is not a supported picture");
    }
    let body = read_limited(resp, ICON_LIMIT, false).await?;
    if body.is_empty() {
        bail!("the site icon is empty");
    }
    Ok((mime, body))
}

pub fn parse(base: &reqwest::Url, html: &str) -> LinkPreview {
    let lower = html.to_ascii_lowercase();
    let head_end = lower.find("</head>").unwrap_or(html.len());
    let head = &html[..head_end];
    let metas = tags(head, "meta");
    let meta = |keys: &[&str]| {
        keys.iter().find_map(|key| {
            metas.iter().find_map(|attrs| {
                let named = attr(attrs, "property").or_else(|| attr(attrs, "name"))?;
                if named.eq_ignore_ascii_case(key) { attr(attrs, "content").map(str::to_string) } else { None }
            })
        })
    };
    let title = meta(&["og:title", "twitter:title"]).or_else(|| title_tag(head)).map(|t| clean(&t, TITLE_MAX)).filter(|t| !t.is_empty());
    let description = meta(&["og:description", "twitter:description", "description"]).map(|t| clean(&t, DESCRIPTION_MAX)).filter(|t| !t.is_empty());
    let host = base.host_str().unwrap_or_default().trim_start_matches("www.").to_string();
    let site = meta(&["og:site_name"]).map(|t| clean(&t, 80)).filter(|t| !t.is_empty()).unwrap_or(host);
    let image = meta(&["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"])
        .and_then(|raw| base.join(decode(raw.trim()).as_str()).ok())
        .filter(|u| matches!(u.scheme(), "http" | "https"))
        .map(|u| u.to_string());
    LinkPreview { url: base.to_string(), site, title, description, image }
}

fn title_tag(head: &str) -> Option<String> {
    let lower = head.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open = start + lower[start..].find('>')? + 1;
    let close = open + lower[open..].find("</title")?;
    Some(head[open..close].to_string())
}

fn attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

fn tags(html: &str, name: &str) -> Vec<Vec<(String, String)>> {
    let lower = html.to_ascii_lowercase();
    let needle = format!("<{name}");
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(found) = lower[from..].find(&needle) {
        let start = from + found + needle.len();
        let Some(len) = lower[start..].find('>') else { break };
        let end = start + len;
        if html.is_char_boundary(start) && html.is_char_boundary(end) {
            out.push(attributes(&html[start..end]));
        }
        from = end + 1;
    }
    out
}

fn attributes(raw: &str) -> Vec<(String, String)> {
    let chars: Vec<char> = raw.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && (chars[i].is_whitespace() || chars[i] == '/') {
            i += 1;
        }
        let key_start = i;
        while i < chars.len() && !chars[i].is_whitespace() && chars[i] != '=' && chars[i] != '/' {
            i += 1;
        }
        let key: String = chars[key_start..i].iter().collect::<String>().to_ascii_lowercase();
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if i < chars.len() && chars[i] == '=' {
            i += 1;
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
            if i < chars.len() && (chars[i] == '"' || chars[i] == '\'') {
                let quote = chars[i];
                i += 1;
                let value_start = i;
                while i < chars.len() && chars[i] != quote {
                    i += 1;
                }
                value = chars[value_start..i].iter().collect();
                i += 1;
            } else {
                let value_start = i;
                while i < chars.len() && !chars[i].is_whitespace() {
                    i += 1;
                }
                value = chars[value_start..i].iter().collect();
            }
        }
        if !key.is_empty() {
            out.push((key, value));
        }
    }
    out
}

fn decode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let tail = &rest[amp..];
        let Some(semi) = tail.find(';').filter(|s| *s <= 10) else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let entity = &tail[1..semi];
        let ch = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32),
            _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &tail[semi + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn clean(text: &str, max: usize) -> String {
    let decoded = decode(text);
    let squashed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    if squashed.chars().count() <= max {
        return squashed;
    }
    let cut: String = squashed.chars().take(max - 1).collect();
    format!("{}…", cut.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> reqwest::Url {
        reqwest::Url::parse("https://www.example.com/blog/post").unwrap()
    }

    #[test]
    fn reads_open_graph_tags_first() {
        let html = r#"<html><head><title>Fallback</title>
            <meta property="og:title" content="Shipping the drawer &amp; more">
            <meta name="description" content="Plain description">
            <meta property='og:description' content='The new checkout drawer opens in 260 ms.'>
            <meta property="og:site_name" content="Acme Blog">
            <meta property="og:image" content="/images/drawer.png" />
            </head><body><meta property="og:title" content="Body tag"></body></html>"#;
        let p = parse(&base(), html);
        assert_eq!(p.title.as_deref(), Some("Shipping the drawer & more"));
        assert_eq!(p.description.as_deref(), Some("The new checkout drawer opens in 260 ms."));
        assert_eq!(p.site, "Acme Blog");
        assert_eq!(p.image.as_deref(), Some("https://www.example.com/images/drawer.png"));
    }

    #[test]
    fn falls_back_to_the_title_tag_and_host() {
        let html = "<head><TITLE>  Release   notes  &#8211; v2.4 </TITLE><meta name=description content=Short></head>";
        let p = parse(&base(), html);
        assert_eq!(p.title.as_deref(), Some("Release notes – v2.4"));
        assert_eq!(p.description.as_deref(), Some("Short"));
        assert_eq!(p.site, "example.com");
        assert_eq!(p.image, None);
    }

    #[test]
    fn ignores_images_that_are_not_web_links() {
        let html = r#"<head><meta property="og:image" content="javascript:alert(1)"><meta property="og:title" content="x"></head>"#;
        assert_eq!(parse(&base(), html).image, None);
    }

    #[test]
    fn long_text_is_trimmed() {
        let long = "word ".repeat(200);
        let html = format!("<head><meta property=\"og:description\" content=\"{long}\"></head>");
        let p = parse(&base(), &html);
        let text = p.description.unwrap();
        assert!(text.chars().count() <= DESCRIPTION_MAX);
        assert!(text.ends_with('…'));
    }
}

#[cfg(test)]
mod icon_tests {
    use super::icon_host;

    #[test]
    fn only_plain_site_names_are_fetched() {
        assert_eq!(icon_host("GitHub.com").as_deref(), Some("github.com"));
        assert_eq!(icon_host("docs.rs.").as_deref(), Some("docs.rs"));
        for bad in ["localhost", "", "a..b", "-x.com", "x.com/evil", "user@x.com", "x.com:8080", "10.0.0.1:80", "a b.com"] {
            assert_eq!(icon_host(bad), None, "{bad}");
        }
    }
}
