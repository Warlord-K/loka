use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::hash::{Hash, Hasher};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Router;
use base64::engine::general_purpose::{STANDARD as BASE64_STANDARD, URL_SAFE_NO_PAD as BASE64_URL};
use base64::Engine;
use futures_util::StreamExt;
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{RsaKeyPair, RSA_PKCS1_SHA256};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use tracing::warn;

const MAX_BODY: usize = 64 * 1024 * 1024;
const MAX_ERROR_BODY: usize = 64 * 1024;
const DEFAULT_OAUTH_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const CLOUD_PLATFORM_SCOPE: &str = "https://www.googleapis.com/auth/cloud-platform";
const JWT_BEARER_GRANT: &str = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const TOKEN_REFRESH_SKEW: Duration = Duration::from_secs(60);
const PROXY_TOKEN_PREFIX: &str = "loka-vtx-";

const HOP_BY_HOP: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
];

const BLOCKED_RESPONSE_HEADERS: &[&str] = &[
    "authorization",
    "x-goog-api-key",
    "set-cookie",
    "www-authenticate",
    "proxy-authenticate",
];

const ALLOWED_REQUEST_HEADERS: &[&str] = &[
    "accept",
    "x-vertex-ai-llm-shared-request-type",
    "user-agent",
];

#[derive(Debug, Clone)]
pub struct VertexBrokerConfig {
    pub credentials_path: PathBuf,
    pub project: String,
    pub location: String,
    pub allowed_models: BTreeSet<String>,
    pub upstream_base: Option<String>,
    pub oauth_token_url: Option<String>,
}

#[derive(Clone)]
enum AdcCredentials {
    AuthorizedUser {
        client_id: String,
        client_secret: String,
        refresh_token: String,
    },
    ServiceAccount {
        client_email: String,
        private_key_der: Vec<u8>,
        private_key_id: Option<String>,
    },
    ExternalAccountAuthorizedUser {
        client_id: String,
        client_secret: String,
        refresh_token: String,
        token_url: String,
    },
    ImpersonatedServiceAccount {
        source: Box<AdcCredentials>,
        impersonation_url: String,
        delegates: Vec<String>,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum RawAdc {
    #[serde(rename = "authorized_user")]
    AuthorizedUser {
        client_id: String,
        client_secret: String,
        refresh_token: String,
    },
    #[serde(rename = "service_account")]
    ServiceAccount {
        client_email: String,
        private_key: String,
        #[serde(default)]
        private_key_id: Option<String>,
    },
    #[serde(rename = "external_account_authorized_user")]
    ExternalAccountAuthorizedUser {
        client_id: String,
        client_secret: String,
        refresh_token: String,
        token_url: String,
    },
    #[serde(rename = "impersonated_service_account")]
    ImpersonatedServiceAccount {
        source_credentials: Box<RawAdc>,
        service_account_impersonation_url: String,
        #[serde(default)]
        delegates: Vec<String>,
    },
}

#[derive(Deserialize)]
struct OAuthTokenResponse {
    access_token: String,
    #[serde(default)]
    expires_in: Option<u64>,
    #[serde(default)]
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct ImpersonationTokenResponse {
    #[serde(rename = "accessToken")]
    access_token: String,
    #[serde(rename = "expireTime")]
    expire_time: String,
}

#[derive(Clone)]
struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

struct BrokerState {
    route_id: String,
    proxy_token: String,
    project: String,
    location: String,
    allowed_models: BTreeSet<String>,
    upstream_base: String,
    oauth_token_url: String,
    credentials: AdcCredentials,
    rotated_refresh: Mutex<Option<String>>,
    token_cache: AsyncMutex<Option<CachedToken>>,
    static_secrets: Vec<String>,
    live_access_token: Mutex<Option<String>>,
}

pub struct VertexBroker {
    addr: SocketAddr,
    state: Arc<BrokerState>,
    credentials_path: PathBuf,
    #[cfg(test)]
    fingerprint: u64,
    shutdown: Mutex<Option<oneshot::Sender<()>>>,
}

pub struct VertexBrokerPlan {
    config: VertexBrokerConfig,
    static_secrets: Vec<String>,
    fingerprint: u64,
    used: Mutex<Option<Arc<VertexBroker>>>,
}

#[derive(Clone)]
enum ScopedBroker {
    #[cfg(test)]
    Running(Arc<VertexBroker>),
    Plan(Arc<VertexBrokerPlan>),
}

tokio::task_local! {
    static ACTIVE_BROKER: ScopedBroker;
}

#[cfg(test)]
pub async fn scope<F: Future>(broker: Arc<VertexBroker>, future: F) -> F::Output {
    ACTIVE_BROKER.scope(ScopedBroker::Running(broker), future).await
}

pub async fn scope_plan<F: Future>(plan: Arc<VertexBrokerPlan>, future: F) -> F::Output {
    ACTIVE_BROKER.scope(ScopedBroker::Plan(plan), future).await
}

pub async fn acquire() -> Result<Option<Arc<VertexBroker>>> {
    let Ok(scoped) = ACTIVE_BROKER.try_with(Clone::clone) else {
        return Ok(None);
    };
    match scoped {
        #[cfg(test)]
        ScopedBroker::Running(broker) => Ok(Some(broker)),
        ScopedBroker::Plan(plan) => plan.start().await.map(Some),
    }
}

pub fn record_reused(broker: Option<Arc<VertexBroker>>) {
    let Some(broker) = broker else {
        return;
    };
    let _ = ACTIVE_BROKER.try_with(|scoped| match scoped {
        #[cfg(test)]
        ScopedBroker::Running(_) => {}
        ScopedBroker::Plan(plan) => plan.record_broker(broker),
    });
}

pub fn active_fingerprint() -> Option<u64> {
    ACTIVE_BROKER
        .try_with(|scoped| match scoped {
            #[cfg(test)]
            ScopedBroker::Running(broker) => broker.fingerprint,
            ScopedBroker::Plan(plan) => plan.fingerprint,
        })
        .ok()
}
pub fn is_valid_project(project: &str) -> bool {
    !project.is_empty()
        && project.len() <= 128
        && project
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b':'))
}

pub fn is_valid_location(location: &str) -> bool {
    if matches!(location, "global" | "us" | "eu") {
        return true;
    }
    let bytes = location.as_bytes();
    bytes.len() >= 4
        && bytes.len() <= 32
        && bytes[0].is_ascii_lowercase()
        && bytes[bytes.len() - 1].is_ascii_alphanumeric()
        && bytes.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
        && location.contains('-')
}

pub fn is_valid_model_id(model_id: &str) -> bool {
    model_id.starts_with("gemini-")
        && model_id.len() <= 128
        && !model_id.contains("..")
        && model_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
}

pub fn resolve_vertex_upstream_base(location: &str) -> Result<String> {
    if !is_valid_location(location) {
        bail!("invalid Vertex location");
    }
    Ok(match location {
        "global" => "https://aiplatform.googleapis.com".to_string(),
        "us" | "eu" => format!("https://aiplatform.{location}.rep.googleapis.com"),
        other => format!("https://{other}-aiplatform.googleapis.com"),
    })
}

fn random_hex(bytes: usize) -> Result<String> {
    let mut buf = vec![0u8; bytes];
    SystemRandom::new()
        .fill(&mut buf)
        .map_err(|_| anyhow::anyhow!("no system randomness"))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

fn pem_to_pkcs8_der(pem: &str) -> Result<Vec<u8>> {
    let body: String = pem
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("-----"))
        .collect();
    if body.is_empty() {
        bail!("invalid service account private key");
    }
    BASE64_STANDARD
        .decode(body.as_bytes())
        .map_err(|_| anyhow::anyhow!("invalid service account private key"))
}

fn validated_google_token_url(raw: &str, allow_custom: bool) -> Result<String> {
    let parsed = url::Url::parse(raw.trim()).map_err(|_| anyhow::anyhow!("invalid OAuth token URL"))?;
    if allow_custom && matches!(parsed.scheme(), "http" | "https") && parsed.host_str() == Some("127.0.0.1") {
        return Ok(parsed.to_string());
    }
    if parsed.scheme() != "https" || parsed.username() != "" || parsed.password().is_some() {
        bail!("invalid OAuth token URL");
    }
    match parsed.host_str() {
        Some("oauth2.googleapis.com" | "sts.googleapis.com") => Ok(parsed.to_string()),
        _ => bail!("OAuth token URL must target Google OAuth or STS"),
    }
}

fn validated_impersonation_url(raw: &str, allow_custom: bool) -> Result<String> {
    let parsed = url::Url::parse(raw.trim()).map_err(|_| anyhow::anyhow!("invalid impersonation URL"))?;
    if allow_custom && matches!(parsed.scheme(), "http" | "https") && parsed.host_str() == Some("127.0.0.1") {
        return Ok(parsed.to_string());
    }
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("iamcredentials.googleapis.com")
        || parsed.username() != ""
        || parsed.password().is_some()
    {
        bail!("impersonation URL must target iamcredentials.googleapis.com");
    }
    let path = parsed.path();
    let Some(rest) = path.strip_prefix("/v1/projects/-/serviceAccounts/") else {
        bail!("invalid impersonation URL path");
    };
    let Some(principal) = rest.strip_suffix(":generateAccessToken") else {
        bail!("invalid impersonation URL action");
    };
    if principal.is_empty() || principal.contains('/') || principal.contains("..") {
        bail!("invalid impersonation target principal");
    }
    Ok(format!("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/{principal}:generateAccessToken"))
}

fn parse_adc(raw: RawAdc, allow_custom_urls: bool, secrets: &mut Vec<String>) -> Result<AdcCredentials> {
    match raw {
        RawAdc::AuthorizedUser { client_id, client_secret, refresh_token } => {
            if client_id.trim().is_empty() || client_secret.trim().is_empty() || refresh_token.trim().is_empty() {
                bail!("incomplete authorized_user ADC credentials");
            }
            push_secret(secrets, &client_secret);
            push_secret(secrets, &refresh_token);
            Ok(AdcCredentials::AuthorizedUser { client_id, client_secret, refresh_token })
        }
        RawAdc::ServiceAccount { client_email, private_key, private_key_id } => {
            if client_email.trim().is_empty() || private_key.trim().is_empty() {
                bail!("incomplete service_account ADC credentials");
            }
            push_secret(secrets, &private_key);
            for line in private_key.lines().map(str::trim) {
                if line.len() >= 16 && !line.starts_with("-----") {
                    push_secret(secrets, line);
                }
            }
            let private_key_der = pem_to_pkcs8_der(&private_key)?;
            RsaKeyPair::from_pkcs8(&private_key_der).map_err(|_| anyhow::anyhow!("invalid service account private key"))?;
            Ok(AdcCredentials::ServiceAccount { client_email, private_key_der, private_key_id })
        }
        RawAdc::ExternalAccountAuthorizedUser { client_id, client_secret, refresh_token, token_url } => {
            if client_id.trim().is_empty() || client_secret.trim().is_empty() || refresh_token.trim().is_empty() {
                bail!("incomplete external_account_authorized_user ADC credentials");
            }
            let token_url = validated_google_token_url(&token_url, allow_custom_urls)?;
            push_secret(secrets, &client_secret);
            push_secret(secrets, &refresh_token);
            Ok(AdcCredentials::ExternalAccountAuthorizedUser { client_id, client_secret, refresh_token, token_url })
        }
        RawAdc::ImpersonatedServiceAccount { source_credentials, service_account_impersonation_url, delegates } => {
            let source = parse_adc(*source_credentials, allow_custom_urls, secrets)?;
            let impersonation_url = validated_impersonation_url(&service_account_impersonation_url, allow_custom_urls)?;
            Ok(AdcCredentials::ImpersonatedServiceAccount {
                source: Box::new(source),
                impersonation_url,
                delegates,
            })
        }
    }
}

fn push_secret(secrets: &mut Vec<String>, value: &str) {
    let trimmed = value.trim();
    if trimmed.len() >= 6 && !secrets.iter().any(|existing| existing == trimmed) {
        secrets.push(trimmed.to_string());
    }
}

fn load_adc_file(path: &Path, allow_custom_urls: bool) -> Result<(AdcCredentials, Vec<String>)> {
    let raw_bytes = std::fs::read(path).map_err(|_| anyhow::anyhow!("failed to read Vertex credentials file"))?;
    let raw_text = String::from_utf8(raw_bytes).map_err(|_| anyhow::anyhow!("invalid Vertex credentials encoding"))?;
    let parsed: RawAdc = serde_json::from_str(&raw_text).map_err(|_| anyhow::anyhow!("invalid Vertex credentials format"))?;
    let mut secrets = Vec::new();
    let credentials = parse_adc(parsed, allow_custom_urls, &mut secrets)?;
    Ok((credentials, secrets))
}

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("vertex broker client")
});

fn client() -> &'static reqwest::Client {
    &CLIENT
}

fn compute_fingerprint(path: &Path, project: &str, location: &str, allowed_models: &BTreeSet<String>) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut hasher);
    project.hash(&mut hasher);
    location.hash(&mut hasher);
    allowed_models.hash(&mut hasher);
    hasher.finish()
}

impl VertexBrokerPlan {
    pub fn secret_values(&self) -> Vec<String> {
        let mut secrets = self.static_secrets.clone();
        if let Some(broker) = self.used.lock().unwrap().as_ref() {
            for secret in broker.secret_values() {
                push_secret(&mut secrets, &secret);
            }
        }
        secrets
    }

    pub fn record_broker(&self, broker: Arc<VertexBroker>) {
        *self.used.lock().unwrap() = Some(broker);
    }

    pub async fn start(&self) -> Result<Arc<VertexBroker>> {
        let broker = VertexBroker::start(self.config.clone()).await?;
        self.record_broker(Arc::clone(&broker));
        Ok(broker)
    }

    #[cfg(test)]
    pub fn has_broker(&self) -> bool {
        self.used.lock().unwrap().is_some()
    }
}

impl VertexBroker {
    pub fn prepare_for_run(
        credentials_path: PathBuf,
        model: &str,
        environment: &BTreeMap<String, String>,
    ) -> Result<Arc<VertexBrokerPlan>> {
        let Some(model_id) = model.strip_prefix("google-vertex/").filter(|id| is_valid_model_id(id)) else {
            bail!("Vertex broker requires an approved google-vertex gemini model");
        };
        let Some(project) = environment
            .get("GOOGLE_CLOUD_PROJECT")
            .map(|value| value.trim())
            .filter(|project| is_valid_project(project))
        else {
            bail!("Vertex broker requires a valid GOOGLE_CLOUD_PROJECT");
        };
        let Some(location) = environment
            .get("GOOGLE_CLOUD_LOCATION")
            .map(|value| value.trim())
            .filter(|location| is_valid_location(location))
        else {
            bail!("Vertex broker requires a valid GOOGLE_CLOUD_LOCATION");
        };
        let config = VertexBrokerConfig {
            credentials_path,
            project: project.to_string(),
            location: location.to_string(),
            allowed_models: BTreeSet::from([model_id.to_string()]),
            upstream_base: None,
            oauth_token_url: None,
        };
        Self::prepare(config)
    }

    pub fn prepare(config: VertexBrokerConfig) -> Result<Arc<VertexBrokerPlan>> {
        if !is_valid_project(&config.project) {
            bail!("invalid Vertex project");
        }
        if !is_valid_location(&config.location) {
            bail!("invalid Vertex location");
        }
        if config.allowed_models.is_empty() || !config.allowed_models.iter().all(|model| is_valid_model_id(model)) {
            bail!("invalid Vertex allowed models");
        }
        let allow_custom_urls = config.upstream_base.is_some() || config.oauth_token_url.is_some();
        if let Some(base) = config.upstream_base.as_deref() {
            let parsed = url::Url::parse(base.trim()).context("invalid Vertex upstream base")?;
            if !matches!(parsed.scheme(), "http" | "https") {
                bail!("invalid Vertex upstream base scheme");
            }
        } else {
            let _ = resolve_vertex_upstream_base(&config.location)?;
        }
        if let Some(url) = config.oauth_token_url.as_deref() {
            let _ = validated_google_token_url(url, true)?;
        }
        let canonical_credentials = std::fs::canonicalize(&config.credentials_path)
            .unwrap_or_else(|_| config.credentials_path.clone());
        let (_, mut static_secrets) = load_adc_file(&canonical_credentials, allow_custom_urls)?;
        static_secrets.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
        let fingerprint = compute_fingerprint(&canonical_credentials, &config.project, &config.location, &config.allowed_models);
        Ok(Arc::new(VertexBrokerPlan {
            config,
            static_secrets,
            fingerprint,
            used: Mutex::new(None),
        }))
    }
    pub async fn start(config: VertexBrokerConfig) -> Result<Arc<Self>> {
        if !is_valid_project(&config.project) {
            bail!("invalid Vertex project");
        }
        if !is_valid_location(&config.location) {
            bail!("invalid Vertex location");
        }
        if config.allowed_models.is_empty() || !config.allowed_models.iter().all(|model| is_valid_model_id(model)) {
            bail!("invalid Vertex allowed models");
        }
        let allow_custom_urls = config.upstream_base.is_some() || config.oauth_token_url.is_some();
        let upstream_base = match config.upstream_base {
            Some(base) => {
                let parsed = url::Url::parse(base.trim()).context("invalid Vertex upstream base")?;
                if !matches!(parsed.scheme(), "http" | "https") {
                    bail!("invalid Vertex upstream base scheme");
                }
                base.trim().trim_end_matches('/').to_string()
            }
            None => resolve_vertex_upstream_base(&config.location)?,
        };
        let oauth_token_url = match config.oauth_token_url {
            Some(url) => validated_google_token_url(&url, true)?,
            None => DEFAULT_OAUTH_TOKEN_URL.to_string(),
        };
        let canonical_credentials = std::fs::canonicalize(&config.credentials_path)
            .unwrap_or_else(|_| config.credentials_path.clone());
        let (credentials, mut static_secrets) = load_adc_file(&canonical_credentials, allow_custom_urls)?;
        let route_id = random_hex(20)?;
        let proxy_token = format!("{PROXY_TOKEN_PREFIX}{}", random_hex(24)?);
        push_secret(&mut static_secrets, &proxy_token);
        static_secrets.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
        #[cfg(test)]
        let fingerprint = compute_fingerprint(&canonical_credentials, &config.project, &config.location, &config.allowed_models);
        let state = Arc::new(BrokerState {
            route_id,
            proxy_token,
            project: config.project,
            location: config.location,
            allowed_models: config.allowed_models,
            upstream_base,
            oauth_token_url,
            credentials,
            rotated_refresh: Mutex::new(None),
            token_cache: AsyncMutex::new(None),
            static_secrets,
            live_access_token: Mutex::new(None),
        });

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .context("could not bind Vertex broker")?;
        let addr = listener.local_addr()?;
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let app = Router::new().fallback(handle_request).with_state(Arc::clone(&state));
        tokio::spawn(async move {
            let server = axum::serve(listener, app).with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            });
            if let Err(error) = server.await {
                warn!(%error, "vertex broker stopped");
            }
        });

        Ok(Arc::new(Self {
            addr,
            state,
            credentials_path: canonical_credentials,
            #[cfg(test)]
            fingerprint,
            shutdown: Mutex::new(Some(shutdown_tx)),
        }))
    }

    #[cfg(test)]
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    #[cfg(test)]
    pub fn route_prefix(&self) -> String {
        format!("http://{}/v/{}", self.addr, self.state.route_id)
    }

    pub fn base_url(&self) -> String {
        format!(
            "http://{}/v/{}/v1/projects/{}/locations/{}/publishers/google",
            self.addr, self.state.route_id, self.state.project, self.state.location
        )
    }

    #[cfg(test)]
    pub fn proxy_token(&self) -> &str {
        &self.state.proxy_token
    }
    pub fn secret_values(&self) -> Vec<String> {
        let mut secrets = self.state.static_secrets.clone();
        if let Some(token) = self.state.live_access_token.lock().unwrap().as_ref() {
            push_secret(&mut secrets, token);
        }
        secrets
    }

    pub fn hidden_paths(&self) -> Vec<PathBuf> {
        let mut hidden = vec![self.credentials_path.clone()];
        if let Some(parent) = self.credentials_path.parent() {
            if parent.parent().and_then(|grand| grand.file_name()).and_then(|name| name.to_str()) == Some(".config") {
                hidden.push(parent.to_path_buf());
            }
        }
        hidden
    }

    pub fn project_models_yml(&self, text: &str) -> Result<String> {
        let mut config = loka_shared::omp_config::with_vertex_provider(
            Some(text),
            self.state.allowed_models.iter().map(String::as_str),
            &self.state.project,
        )
        .context("Failed to read the agent's omp model configuration")?;
        let provider = config
            .get_mut("providers")
            .and_then(serde_yaml::Value::as_mapping_mut)
            .and_then(|providers| providers.get_mut("google-vertex"))
            .and_then(serde_yaml::Value::as_mapping_mut)
            .context("Vertex broker needs the google-vertex provider in omp models config")?;
        let models = provider
            .get_mut("models")
            .and_then(serde_yaml::Value::as_sequence_mut)
            .context("Vertex broker needs models under google-vertex in omp models config")?;
        models.retain(|entry| {
            entry
                .get("id")
                .and_then(serde_yaml::Value::as_str)
                .is_some_and(|id| self.state.allowed_models.contains(id))
        });
        for model in models.iter_mut() {
            if let Some(model_map) = model.as_mapping_mut() {
                for key in ["api", "apiKey", "baseUrl", "auth", "transport", "headers"] {
                    model_map.remove(key);
                }
                if !model_map.contains_key("input") {
                    model_map.insert(
                        serde_yaml::Value::from("input"),
                        serde_yaml::Value::Sequence(vec![
                            serde_yaml::Value::from("text"),
                            serde_yaml::Value::from("image"),
                        ]),
                    );
                }
            }
        }
        for key in ["api", "apiKey", "baseUrl", "auth", "transport", "headers"] {
            provider.remove(key);
        }
        provider.insert("api".into(), "google-generative-ai".into());
        provider.insert("auth".into(), "apiKey".into());
        provider.insert("apiKey".into(), self.state.proxy_token.clone().into());
        provider.insert("baseUrl".into(), self.base_url().into());
        provider.insert(
            "headers".into(),
            serde_yaml::Value::Mapping(
                [
                    (
                        serde_yaml::Value::from("Authorization"),
                        serde_yaml::Value::from(format!("Bearer {}", self.state.proxy_token)),
                    ),
                    (
                        serde_yaml::Value::from("x-goog-user-project"),
                        serde_yaml::Value::from(self.state.project.clone()),
                    ),
                ]
                .into_iter()
                .collect(),
            ),
        );
        Ok(serde_yaml::to_string(&config)?)
    }
}

impl Drop for VertexBroker {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown.lock().unwrap().take() {
            let _ = tx.send(());
        }
    }
}

fn ct_eq(left: &str, right: &str) -> bool {
    let a = left.as_bytes();
    let b = right.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    std::hint::black_box(diff) == 0
}

fn authenticate_request(headers: &HeaderMap, expected_token: &str) -> bool {
    let bearer = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    let api_key = headers
        .get("x-goog-api-key")
        .and_then(|value| value.to_str().ok());
    if bearer.is_none() && api_key.is_none() {
        return false;
    }
    if let Some(auth) = bearer {
        let Some(token) = auth.strip_prefix("Bearer ") else {
            return false;
        };
        if !ct_eq(token, expected_token) {
            return false;
        }
    }
    if let Some(key) = api_key {
        if !ct_eq(key, expected_token) {
            return false;
        }
    }
    true
}

struct ParsedVertexRoute<'a> {
    version: &'a str,
    model_id: &'a str,
    action: &'a str,
    query_suffix: &'static str,
}

fn has_forbidden_path_encoding(path: &str) -> bool {
    if path.contains("..")
        || path.contains("//")
        || path.contains('\\')
        || path.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return true;
    }
    let lower = path.to_ascii_lowercase();
    lower.contains("%2f") || lower.contains("%2e") || lower.contains("%5c") || lower.contains("%00") || lower.contains("%3a")
}

fn parse_vertex_route<'a>(state: &BrokerState, path: &'a str, query: Option<&str>) -> Option<ParsedVertexRoute<'a>> {
    if has_forbidden_path_encoding(path) {
        return None;
    }
    let rest = path.strip_prefix("/v/")?;
    let (route_id, after_route) = rest.split_once('/')?;
    if !ct_eq(route_id, &state.route_id) {
        return None;
    }
    let segments: Vec<&str> = after_route.split('/').collect();
    if segments.len() != 9 {
        return None;
    }
    let version = segments[0];
    if !matches!(version, "v1" | "v1beta1") {
        return None;
    }
    if segments[1] != "projects"
        || segments[2] != state.project
        || segments[3] != "locations"
        || segments[4] != state.location
        || segments[5] != "publishers"
        || segments[6] != "google"
        || segments[7] != "models"
    {
        return None;
    }
    let (model_id, action) = segments[8].split_once(':')?;
    if model_id.contains(':') || action.contains(':') || !state.allowed_models.contains(model_id) {
        return None;
    }
    let query_suffix = match (action, query) {
        ("streamGenerateContent", None | Some("")) => "",
        ("streamGenerateContent", Some("alt=sse")) => "?alt=sse",
        ("generateContent" | "countTokens", None | Some("")) => "",
        _ => return None,
    };
    Some(ParsedVertexRoute { version, model_id, action, query_suffix })
}

fn default_vertex_safety_settings() -> Value {
    json!([
        { "category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "OFF" },
        { "category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "OFF" },
        { "category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "OFF" },
        { "category": "HARM_CATEGORY_HARASSMENT", "threshold": "OFF" },
    ])
}

fn validate_inline_data(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj.is_empty() {
        return false;
    }
    for (key, val) in obj {
        if !matches!(key.as_str(), "mimeType" | "mime_type" | "data") || !val.is_string() {
            return false;
        }
    }
    true
}

fn validate_function_response_part(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj.is_empty() {
        return false;
    }
    for (key, val) in obj {
        match key.as_str() {
            "inlineData" | "inline_data" => {
                if !validate_inline_data(val) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

fn validate_part(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj.is_empty() {
        return false;
    }
    for (key, val) in obj {
        match key.as_str() {
            "text" | "thought" | "thoughtSignature" | "thought_signature" | "functionCall" | "function_call"
            | "executableCode" | "executable_code" | "codeExecutionResult" | "code_execution_result"
            | "videoMetadata" | "video_metadata" => {}
            "inlineData" | "inline_data" => {
                if !validate_inline_data(val) {
                    return false;
                }
            }
            "functionResponse" | "function_response" => {
                let Some(resp_obj) = val.as_object() else {
                    return false;
                };
                if let Some(parts) = resp_obj.get("parts") {
                    let Some(arr) = parts.as_array() else {
                        return false;
                    };
                    if !arr.iter().all(validate_function_response_part) {
                        return false;
                    }
                }
            }
            _ => return false,
        }
    }
    true
}

fn validate_content(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    for (key, val) in obj {
        match key.as_str() {
            "role" => {
                if !val.is_string() {
                    return false;
                }
            }
            "parts" => {
                let Some(parts) = val.as_array() else {
                    return false;
                };
                if !parts.iter().all(validate_part) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

fn validate_tools(value: &Value) -> bool {
    let Some(tools) = value.as_array() else {
        return false;
    };
    for tool in tools {
        let Some(obj) = tool.as_object() else {
            return false;
        };
        for key in obj.keys() {
            if !matches!(key.as_str(), "functionDeclarations" | "function_declarations") {
                return false;
            }
        }
    }
    true
}

fn validate_tool_config(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    obj.keys()
        .all(|key| matches!(key.as_str(), "functionCallingConfig" | "function_calling_config"))
}

fn validate_generation_config(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    for key in obj.keys() {
        let normalized: String = key.chars().filter(|c| *c != '_').map(|c| c.to_ascii_lowercase()).collect();
        if matches!(
            normalized.as_str(),
            "routingconfig" | "modelselectionconfig" | "filedata" | "fileuri" | "cachedcontent"
        ) {
            return false;
        }
    }
    true
}

fn validate_and_normalize_request_body(action: &str, body: Bytes) -> Result<Bytes, ()> {
    if body.is_empty() {
        return Err(());
    }
    let mut parsed: Value = serde_json::from_slice(&body).map_err(|_| ())?;
    let Some(object) = parsed.as_object_mut() else {
        return Err(());
    };
    for (key, value) in object.iter() {
        match key.as_str() {
            "contents" => {
                let Some(contents) = value.as_array() else {
                    return Err(());
                };
                if !contents.iter().all(validate_content) {
                    return Err(());
                }
            }
            "systemInstruction" | "system_instruction" => {
                let ok = if let Some(arr) = value.as_array() {
                    arr.iter().all(validate_content)
                } else {
                    validate_content(value)
                };
                if !ok {
                    return Err(());
                }
            }
            "tools" => {
                if !validate_tools(value) {
                    return Err(());
                }
            }
            "toolConfig" | "tool_config" => {
                if !matches!(action, "generateContent" | "streamGenerateContent") || !validate_tool_config(value) {
                    return Err(());
                }
            }
            "safetySettings" | "safety_settings" => {
                if !matches!(action, "generateContent" | "streamGenerateContent") || !value.is_array() {
                    return Err(());
                }
            }
            "generationConfig" | "generation_config" => {
                if !validate_generation_config(value) {
                    return Err(());
                }
            }
            "labels" => {
                if !matches!(action, "generateContent" | "streamGenerateContent") || !value.is_object() {
                    return Err(());
                }
            }
            _ => return Err(()),
        }
    }
    if matches!(action, "generateContent" | "streamGenerateContent")
        && !object.contains_key("safetySettings")
        && !object.contains_key("safety_settings")
    {
        object.insert("safetySettings".to_string(), default_vertex_safety_settings());
    }
    serde_json::to_vec(&parsed).map(Bytes::from).map_err(|_| ())
}
impl BrokerState {
    fn all_secrets(&self) -> Vec<String> {
        let mut secrets = self.static_secrets.clone();
        if let Some(token) = self.live_access_token.lock().unwrap().as_ref() {
            push_secret(&mut secrets, token);
        }
        secrets.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
        secrets
    }

    fn scrub_text(&self, text: &str) -> String {
        scrub_with_secrets(text, &self.all_secrets())
    }

    async fn access_token(&self, force_refresh: bool) -> Result<String> {
        let mut guard = self.token_cache.lock().await;
        if !force_refresh {
            if let Some(cached) = guard.as_ref() {
                if Instant::now() + TOKEN_REFRESH_SKEW < cached.expires_at {
                    return Ok(cached.access_token.clone());
                }
            }
        }
        let fresh = self.exchange_credentials(&self.credentials).await?;
        let access_token = fresh.access_token.clone();
        *self.live_access_token.lock().unwrap() = Some(access_token.clone());
        *guard = Some(fresh);
        Ok(access_token)
    }

    fn exchange_credentials<'a>(
        &'a self,
        credentials: &'a AdcCredentials,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<CachedToken>> + Send + 'a>> {
        Box::pin(async move {
            match credentials {
                AdcCredentials::AuthorizedUser { client_id, client_secret, refresh_token } => {
                    let params = [
                        ("client_id", client_id.as_str()),
                        ("client_secret", client_secret.as_str()),
                        ("refresh_token", refresh_token.as_str()),
                        ("grant_type", "refresh_token"),
                    ];
                    let response = client()
                        .post(&self.oauth_token_url)
                        .form(&params)
                        .send()
                        .await
                        .map_err(|_| anyhow::anyhow!("OAuth token request failed"))?;
                    if !response.status().is_success() {
                        bail!("OAuth token exchange rejected");
                    }
                    let token: OAuthTokenResponse = response
                        .json()
                        .await
                        .map_err(|_| anyhow::anyhow!("invalid OAuth token response"))?;
                    Ok(cached_from_oauth(token))
                }
                AdcCredentials::ServiceAccount { client_email, private_key_der, private_key_id } => {
                    let assertion = sign_service_account_jwt(
                        client_email,
                        private_key_der,
                        private_key_id.as_deref(),
                        &self.oauth_token_url,
                    )?;
                    let params = [
                        ("grant_type", JWT_BEARER_GRANT),
                        ("assertion", assertion.as_str()),
                    ];
                    let response = client()
                        .post(&self.oauth_token_url)
                        .form(&params)
                        .send()
                        .await
                        .map_err(|_| anyhow::anyhow!("OAuth JWT exchange failed"))?;
                    if !response.status().is_success() {
                        bail!("OAuth JWT exchange rejected");
                    }
                    let token: OAuthTokenResponse = response
                        .json()
                        .await
                        .map_err(|_| anyhow::anyhow!("invalid OAuth JWT response"))?;
                    Ok(cached_from_oauth(token))
                }
                AdcCredentials::ExternalAccountAuthorizedUser { client_id, client_secret, refresh_token, token_url } => {
                    let active_refresh = self
                        .rotated_refresh
                        .lock()
                        .unwrap()
                        .clone()
                        .unwrap_or_else(|| refresh_token.clone());
                    let basic = BASE64_STANDARD.encode(format!("{client_id}:{client_secret}"));
                    let params = [
                        ("grant_type", "refresh_token"),
                        ("refresh_token", active_refresh.as_str()),
                    ];
                    let response = client()
                        .post(token_url)
                        .header(axum::http::header::AUTHORIZATION, format!("Basic {basic}"))
                        .form(&params)
                        .send()
                        .await
                        .map_err(|_| anyhow::anyhow!("STS token exchange failed"))?;
                    if !response.status().is_success() {
                        bail!("STS token exchange rejected");
                    }
                    let token: OAuthTokenResponse = response
                        .json()
                        .await
                        .map_err(|_| anyhow::anyhow!("invalid STS token response"))?;
                    if let Some(rotated) = token.refresh_token.as_ref().filter(|value| !value.trim().is_empty()) {
                        *self.rotated_refresh.lock().unwrap() = Some(rotated.clone());
                    }
                    Ok(cached_from_oauth(token))
                }
                AdcCredentials::ImpersonatedServiceAccount { source, impersonation_url, delegates } => {
                    let source_token = self.exchange_credentials(source).await?;
                    let response = client()
                        .post(impersonation_url)
                        .header(axum::http::header::AUTHORIZATION, format!("Bearer {}", source_token.access_token))
                        .json(&json!({
                            "delegates": delegates,
                            "scope": [CLOUD_PLATFORM_SCOPE],
                            "lifetime": "3600s",
                        }))
                        .send()
                        .await
                        .map_err(|_| anyhow::anyhow!("impersonation token request failed"))?;
                    if !response.status().is_success() {
                        bail!("impersonation token exchange rejected");
                    }
                    let token: ImpersonationTokenResponse = response
                        .json()
                        .await
                        .map_err(|_| anyhow::anyhow!("invalid impersonation token response"))?;
                    let secs = chrono::DateTime::parse_from_rfc3339(&token.expire_time)
                        .ok()
                        .map(|exp| (exp.timestamp() - chrono::Utc::now().timestamp()).max(60) as u64)
                        .unwrap_or(3000);
                    Ok(CachedToken {
                        access_token: token.access_token,
                        expires_at: Instant::now() + Duration::from_secs(secs),
                    })
                }
            }
        })
    }
}

fn cached_from_oauth(token: OAuthTokenResponse) -> CachedToken {
    let ttl = token.expires_in.unwrap_or(3600).max(60);
    CachedToken {
        access_token: token.access_token,
        expires_at: Instant::now() + Duration::from_secs(ttl),
    }
}

fn sign_service_account_jwt(
    client_email: &str,
    private_key_der: &[u8],
    private_key_id: Option<&str>,
    audience: &str,
) -> Result<String> {
    let key_pair = RsaKeyPair::from_pkcs8(private_key_der)
        .map_err(|_| anyhow::anyhow!("invalid service account private key"))?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let header = match private_key_id {
        Some(kid) if !kid.is_empty() => json!({ "alg": "RS256", "typ": "JWT", "kid": kid }),
        _ => json!({ "alg": "RS256", "typ": "JWT" }),
    };
    let claims = json!({
        "iss": client_email,
        "scope": CLOUD_PLATFORM_SCOPE,
        "aud": audience,
        "iat": now,
        "exp": now + 3600,
    });
    let encoded_header = BASE64_URL.encode(serde_json::to_vec(&header)?);
    let encoded_claims = BASE64_URL.encode(serde_json::to_vec(&claims)?);
    let signing_input = format!("{encoded_header}.{encoded_claims}");
    let mut signature = vec![0u8; key_pair.public().modulus_len()];
    let rng = SystemRandom::new();
    key_pair
        .sign(&RSA_PKCS1_SHA256, &rng, signing_input.as_bytes(), &mut signature)
        .map_err(|_| anyhow::anyhow!("failed to sign service account JWT"))?;
    Ok(format!("{signing_input}.{}", BASE64_URL.encode(&signature)))
}

fn scrub_with_secrets(text: &str, secrets: &[String]) -> String {
    let mut out = text.to_string();
    for secret in secrets {
        if !secret.is_empty() && out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), "[REDACTED]");
        }
    }
    out
}

fn scrub_stream(
    mut upstream: impl futures_util::Stream<Item = reqwest::Result<Bytes>> + Unpin + Send + 'static,
    secrets: Vec<String>,
) -> impl futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static {
    async_stream(move |tx| async move {
        let mut pending = Vec::<u8>::new();
        while let Some(chunk) = upstream.next().await {
            let bytes = match chunk {
                Ok(bytes) => bytes,
                Err(_) => {
                    if !pending.is_empty() {
                        let text = String::from_utf8_lossy(&pending);
                        let _ = tx.send(Ok(Bytes::from(scrub_with_secrets(&text, &secrets)))).await;
                    }
                    let _ = tx.send(Err(std::io::Error::other("upstream stream error"))).await;
                    return;
                }
            };
            pending.extend_from_slice(&bytes);
            if let Some(last_nl) = pending.iter().rposition(|b| *b == b'\n') {
                let complete = pending.drain(..=last_nl).collect::<Vec<u8>>();
                let text = String::from_utf8_lossy(&complete);
                let scrubbed = scrub_with_secrets(&text, &secrets);
                if tx.send(Ok(Bytes::from(scrubbed))).await.is_err() {
                    return;
                }
            } else if pending.len() > 16 * 1024 {
                let complete = std::mem::take(&mut pending);
                let text = String::from_utf8_lossy(&complete);
                let scrubbed = scrub_with_secrets(&text, &secrets);
                if tx.send(Ok(Bytes::from(scrubbed))).await.is_err() {
                    return;
                }
            }
        }
        if !pending.is_empty() {
            let text = String::from_utf8_lossy(&pending);
            let _ = tx.send(Ok(Bytes::from(scrub_with_secrets(&text, &secrets)))).await;
        }
    })
}

fn async_stream<F, Fut>(producer: F) -> impl futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static
where
    F: FnOnce(tokio::sync::mpsc::Sender<Result<Bytes, std::io::Error>>) -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let (tx, mut rx) = tokio::sync::mpsc::channel(16);
    tokio::spawn(producer(tx));
    futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx))
}

fn build_upstream_headers(incoming: &HeaderMap, project: &str, access_token: &str) -> Result<HeaderMap> {
    let mut out = HeaderMap::new();
    for (name, value) in incoming {
        let lower = name.as_str();
        if ALLOWED_REQUEST_HEADERS.contains(&lower) {
            out.append(name.clone(), value.clone());
        }
    }
    out.insert(axum::http::header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    out.insert(
        axum::http::header::AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {access_token}")).context("invalid access token header")?,
    );
    out.insert(
        HeaderName::from_static("x-goog-user-project"),
        HeaderValue::from_str(project).context("invalid project header")?,
    );
    Ok(out)
}

fn copy_response_headers(upstream: &HeaderMap, drop_content_length: bool) -> HeaderMap {
    let mut out = HeaderMap::new();
    for (name, value) in upstream {
        let lower = name.as_str();
        if HOP_BY_HOP.contains(&lower) || BLOCKED_RESPONSE_HEADERS.contains(&lower) {
            continue;
        }
        if drop_content_length && lower == "content-length" {
            continue;
        }
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(name.as_str().as_bytes()),
            HeaderValue::from_bytes(value.as_bytes()),
        ) {
            out.append(name, value);
        }
    }
    out
}

fn forbidden() -> Response {
    (
        StatusCode::FORBIDDEN,
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        r#"{"error":{"code":403,"message":"Forbidden: Vertex broker allows only approved Vertex AI Gemini endpoints"}}"#,
    )
        .into_response()
}

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        r#"{"error":{"code":401,"message":"Unauthorized"}}"#,
    )
        .into_response()
}

async fn handle_request(State(state): State<Arc<BrokerState>>, request: Request) -> Response {
    if !authenticate_request(request.headers(), &state.proxy_token) {
        return unauthorized();
    }
    if request.method() != Method::POST {
        return forbidden();
    }
    if let Some(content_type) = request.headers().get(axum::http::header::CONTENT_TYPE) {
        let ok = content_type
            .to_str()
            .ok()
            .is_some_and(|value| value.trim().to_ascii_lowercase().starts_with("application/json"));
        if !ok {
            return forbidden();
        }
    }
    let path = request.uri().path().to_string();
    let query = request.uri().query().map(str::to_string);
    let Some(route) = parse_vertex_route(&state, &path, query.as_deref()) else {
        return forbidden();
    };
    let target = format!(
        "{}/{}/projects/{}/locations/{}/publishers/google/models/{}:{}{}",
        state.upstream_base, route.version, state.project, state.location, route.model_id, route.action, route.query_suffix
    );
    let (parts, body) = request.into_parts();
    let Ok(body) = axum::body::to_bytes(body, MAX_BODY).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let Ok(body) = validate_and_normalize_request_body(route.action, body) else {
        return forbidden();
    };

    let mut token = match state.access_token(false).await {
        Ok(token) => token,
        Err(_) => {
            warn!("vertex broker OAuth token acquisition failed");
            return (
                StatusCode::BAD_GATEWAY,
                [(axum::http::header::CONTENT_TYPE, "application/json")],
                r#"{"error":{"code":502,"message":"Vertex authentication failed"}}"#,
            )
                .into_response();
        }
    };

    let mut upstream = match send_upstream(&target, &parts.headers, &state.project, &token, body.clone()).await {
        Ok(response) => response,
        Err(_) => {
            warn!("vertex broker upstream request failed");
            return (
                StatusCode::BAD_GATEWAY,
                [(axum::http::header::CONTENT_TYPE, "application/json")],
                r#"{"error":{"code":502,"message":"Vertex upstream request failed"}}"#,
            )
                .into_response();
        }
    };

    if upstream.status() == reqwest::StatusCode::UNAUTHORIZED {
        if let Ok(refreshed) = state.access_token(true).await {
            token = refreshed;
            if let Ok(retried) = send_upstream(&target, &parts.headers, &state.project, &token, body).await {
                upstream = retried;
            }
        }
    }

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        return (
            status,
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            format!(r#"{{"error":{{"code":{},"message":"Vertex upstream authentication failed"}}}}"#, status.as_u16()),
        )
            .into_response();
    }

    let response_headers = copy_response_headers(upstream.headers(), true);
    if !status.is_success() {
        let mut collected = Vec::new();
        let mut stream = upstream.bytes_stream();
        while let Some(Ok(chunk)) = stream.next().await {
            let remaining = MAX_ERROR_BODY.saturating_sub(collected.len());
            if remaining == 0 {
                break;
            }
            collected.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        }
        let scrubbed = state.scrub_text(&String::from_utf8_lossy(&collected));
        let mut response = Response::new(Body::from(scrubbed));
        *response.status_mut() = status;
        *response.headers_mut() = response_headers;
        return response;
    }

    let secrets = state.all_secrets();
    let stream = scrub_stream(upstream.bytes_stream(), secrets);
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = status;
    *response.headers_mut() = response_headers;
    response
}

async fn send_upstream(
    target: &str,
    incoming_headers: &HeaderMap,
    project: &str,
    access_token: &str,
    body: Bytes,
) -> Result<reqwest::Response> {
    let headers = build_upstream_headers(incoming_headers, project, access_token)?;
    Ok(client().post(target).headers(headers).body(body).send().await?)
}
#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::{any, post};

    fn write_synthetic_adc(dir: &Path, client_secret: &str, refresh_token: &str) -> PathBuf {
        let path = dir.join("application_default_credentials.json");
        std::fs::write(
            &path,
            json!({
                "type": "authorized_user",
                "client_id": "synthetic-client-id.apps.googleusercontent.com",
                "client_secret": client_secret,
                "refresh_token": refresh_token,
            })
            .to_string(),
        )
        .unwrap();
        path
    }

    async fn mock_oauth(access_token: &str) -> (String, Arc<Mutex<usize>>) {
        let hits = Arc::new(Mutex::new(0usize));
        let token = access_token.to_string();
        let app = Router::new().route(
            "/token",
            post({
                let hits = Arc::clone(&hits);
                move || {
                    let hits = Arc::clone(&hits);
                    let token = token.clone();
                    async move {
                        *hits.lock().unwrap() += 1;
                        (
                            StatusCode::OK,
                            [(axum::http::header::CONTENT_TYPE, "application/json")],
                            json!({
                                "access_token": token,
                                "expires_in": 3600,
                                "token_type": "Bearer"
                            })
                            .to_string(),
                        )
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}/token"), hits)
    }

    async fn mock_vertex_upstream(echo_leak: bool) -> (String, Arc<Mutex<Vec<(String, String, String, String)>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let app = Router::new().fallback(any({
            let seen = Arc::clone(&seen);
            move |request: Request| {
                let seen = Arc::clone(&seen);
                async move {
                    let uri = request.uri().to_string();
                    let auth = request
                        .headers()
                        .get(axum::http::header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    let user_project = request
                        .headers()
                        .get("x-goog-user-project")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    let bytes = axum::body::to_bytes(request.into_body(), MAX_BODY).await.unwrap();
                    let body_text = String::from_utf8_lossy(&bytes).into_owned();
                    seen.lock().unwrap().push((uri.clone(), auth.clone(), user_project, body_text));
                    if uri.contains("streamGenerateContent") {
                        let chunk1 = json!({
                            "candidates": [{"content": {"role": "model", "parts": [{"text": "hello "}]}}]
                        });
                        let chunk2 = json!({
                            "candidates": [{"content": {"role": "model", "parts": [{"text": "vertex"}]}, "finishReason": "STOP"}],
                            "usageMetadata": {"promptTokenCount": 5, "candidatesTokenCount": 2, "totalTokenCount": 7}
                        });
                        let sse = if echo_leak {
                            format!("data: {chunk1}\n\ndata: {{\"leaked\":\"{auth}\"}}\n\ndata: {chunk2}\n\n")
                        } else {
                            format!("data: {chunk1}\n\ndata: {chunk2}\n\n")
                        };
                        return (
                            StatusCode::OK,
                            [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
                            sse,
                        )
                            .into_response();
                    }
                    if uri.contains("countTokens") {
                        return (
                            StatusCode::OK,
                            [(axum::http::header::CONTENT_TYPE, "application/json")],
                            json!({ "totalTokens": 42 }).to_string(),
                        )
                            .into_response();
                    }
                    if echo_leak {
                        return (
                            StatusCode::BAD_REQUEST,
                            [(axum::http::header::CONTENT_TYPE, "application/json")],
                            format!(r#"{{"error":{{"message":"echo {auth}"}}}}"#),
                        )
                            .into_response();
                    }
                    (
                        StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        json!({
                            "candidates": [{"content": {"role": "model", "parts": [{"text": "ok"}]}, "finishReason": "STOP"}]
                        })
                        .to_string(),
                    )
                        .into_response()
                }
            }
        }));
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}"), seen)
    }

    #[tokio::test]
    async fn approved_vertex_calls_succeed_and_inject_oauth_and_safety_settings() {
        let dir = std::env::temp_dir().join(format!("loka-vtx-ok-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let adc = write_synthetic_adc(&dir, "synthetic-client-secret-999", "1//synthetic-refresh-token-888");
        let (oauth_url, oauth_hits) = mock_oauth("ya29.synthetic-access-token-777").await;
        let (upstream_url, seen) = mock_vertex_upstream(false).await;
        let broker = VertexBroker::start(VertexBrokerConfig {
            credentials_path: adc,
            project: "approved-project".into(),
            location: "global".into(),
            allowed_models: BTreeSet::from(["gemini-4-neon".to_string()]),
            upstream_base: Some(upstream_url),
            oauth_token_url: Some(oauth_url),
        })
        .await
        .unwrap();

        let http = reqwest::Client::new();
        let stream_url = format!("{}/models/gemini-4-neon:streamGenerateContent?alt=sse", broker.base_url());
        let resp = http
            .post(&stream_url)
            .header("Authorization", format!("Bearer {}", broker.proxy_token()))
            .header("x-goog-api-key", broker.proxy_token())
            .header("x-goog-user-project", "spoofed-project")
            .json(&json!({
                "contents": [{"role": "user", "parts": [
                    {"text": "describe image"},
                    {"inlineData": {"mimeType": "image/png", "data": "iVBORw0KGgo="}}
                ]}]
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let sse = resp.text().await.unwrap();
        assert!(sse.contains("hello ") && sse.contains("vertex"), "{sse}");
        assert!(!sse.contains("ya29.synthetic-access-token-777"));

        let gen_url = format!("{}/models/gemini-4-neon:generateContent", broker.base_url());
        let gen_resp = http
            .post(&gen_url)
            .header("Authorization", format!("Bearer {}", broker.proxy_token()))
            .json(&json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}))
            .send()
            .await
            .unwrap();
        assert_eq!(gen_resp.status(), reqwest::StatusCode::OK);
        assert!(gen_resp.text().await.unwrap().contains("\"ok\""));

        let count_url = format!("{}/models/gemini-4-neon:countTokens", broker.base_url());
        let count_resp = http
            .post(&count_url)
            .header("x-goog-api-key", broker.proxy_token())
            .json(&json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}))
            .send()
            .await
            .unwrap();
        assert_eq!(count_resp.status(), reqwest::StatusCode::OK);
        assert!(count_resp.text().await.unwrap().contains("42"));

        assert_eq!(*oauth_hits.lock().unwrap(), 1, "OAuth token must be cached across requests");
        let calls = seen.lock().unwrap().clone();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0].0, "/v1/projects/approved-project/locations/global/publishers/google/models/gemini-4-neon:streamGenerateContent?alt=sse");
        assert_eq!(calls[0].1, "Bearer ya29.synthetic-access-token-777");
        assert_eq!(calls[0].2, "approved-project", "caller cannot spoof x-goog-user-project");
        let first_body: Value = serde_json::from_str(&calls[0].3).unwrap();
        assert_eq!(first_body["safetySettings"].as_array().unwrap().len(), 4);
        assert_eq!(first_body["contents"][0]["parts"][1]["inlineData"]["mimeType"], "image/png");

        drop(broker);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn unapproved_google_apis_projects_models_and_methods_return_403() {
        let dir = std::env::temp_dir().join(format!("loka-vtx-deny-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let adc = write_synthetic_adc(&dir, "synthetic-client-secret-abc", "1//synthetic-refresh-token-def");
        let (oauth_url, oauth_hits) = mock_oauth("ya29.never-used-on-403").await;
        let (upstream_url, seen) = mock_vertex_upstream(false).await;
        let broker = VertexBroker::start(VertexBrokerConfig {
            credentials_path: adc,
            project: "approved-project".into(),
            location: "global".into(),
            allowed_models: BTreeSet::from(["gemini-4-neon".to_string()]),
            upstream_base: Some(upstream_url),
            oauth_token_url: Some(oauth_url),
        })
        .await
        .unwrap();

        let http = reqwest::Client::new();
        let prefix = broker.route_prefix();
        let token = broker.proxy_token();

        let unauth = http
            .post(format!("{}/models/gemini-4-neon:generateContent", broker.base_url()))
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        let wrong_token = http
            .post(format!("{}/models/gemini-4-neon:generateContent", broker.base_url()))
            .header("Authorization", "Bearer wrong-token")
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_token.status(), reqwest::StatusCode::UNAUTHORIZED);

        let forbidden_cases = [
            ("POST", format!("{prefix}/storage/v1/b/my-bucket/o")),
            ("POST", format!("{prefix}/v1/projects/approved-project/secrets/db-pass/versions/latest:access")),
            ("POST", format!("{prefix}/v1/projects/-/serviceAccounts/sa@p.iam.gserviceaccount.com:generateAccessToken")),
            ("POST", format!("{prefix}/computeMetadata/v1/instance/service-accounts/default/token")),
            ("POST", format!("{prefix}/token")),
            ("POST", format!("{prefix}/oauth2/v1/tokeninfo")),
            ("POST", format!("{prefix}/v1/projects/other-project/locations/global/publishers/google/models/gemini-4-neon:generateContent")),
            ("POST", format!("{prefix}/v1/projects/approved-project/locations/us-central1/publishers/google/models/gemini-4-neon:generateContent")),
            ("POST", format!("{prefix}/v1/projects/approved-project/locations/global/publishers/google/models/gemini-2.5-pro:generateContent")),
            ("POST", format!("{prefix}/v1/projects/approved-project/locations/global/publishers/anthropic/models/claude-opus-4:streamRawPredict")),
            ("POST", format!("{prefix}/v1/projects/approved-project/locations/global/publishers/google/models/gemini-4-neon:predict")),
            ("POST", format!("{prefix}/v1/projects/approved-project/locations/global/publishers/google/models/gemini-4-neon:generateContent?key=abc")),
            ("POST", format!("{prefix}/v1/projects/approved-project/locations/global/publishers/google/models/gemini-4-neon:streamGenerateContent?alt=json")),
            ("POST", format!("{prefix}/v1/projects/approved-project/locations/global/publishers/google/models/..%2F..%2Fstorage:generateContent")),
            ("GET", format!("{}/models/gemini-4-neon:generateContent", broker.base_url())),
            ("DELETE", format!("{}/models/gemini-4-neon:generateContent", broker.base_url())),
            ("POST", format!("http://{}/storage/v1/b/secret-bucket/o", broker.addr())),
            ("POST", format!("http://{}/v/wrong-route/v1/projects/approved-project/locations/global/publishers/google/models/gemini-4-neon:generateContent", broker.addr())),
        ];

        for (method, url) in forbidden_cases {
            let req = match method {
                "GET" => http.get(&url),
                "DELETE" => http.delete(&url),
                _ => http.post(&url).json(&json!({})),
            };
            let resp = req
                .header("Authorization", format!("Bearer {token}"))
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status(), reqwest::StatusCode::FORBIDDEN, "{method} {url}");
        }

        assert_eq!(*oauth_hits.lock().unwrap(), 0, "denied calls must never even mint an OAuth token");
        assert!(seen.lock().unwrap().is_empty(), "denied calls must never hit upstream");

        drop(broker);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broker_scrubs_oauth_tokens_and_secrets_from_responses_and_errors() {
        let dir = std::env::temp_dir().join(format!("loka-vtx-scrub-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let adc = write_synthetic_adc(&dir, "synthetic-secret-xyz", "1//synthetic-refresh-xyz");
        let (oauth_url, _) = mock_oauth("ya29.super-secret-bearer-token").await;
        let (upstream_url, _) = mock_vertex_upstream(true).await;
        let broker = VertexBroker::start(VertexBrokerConfig {
            credentials_path: adc,
            project: "approved-project".into(),
            location: "global".into(),
            allowed_models: BTreeSet::from(["gemini-4-neon".to_string()]),
            upstream_base: Some(upstream_url),
            oauth_token_url: Some(oauth_url),
        })
        .await
        .unwrap();

        let http = reqwest::Client::new();
        let err_resp = http
            .post(format!("{}/models/gemini-4-neon:generateContent", broker.base_url()))
            .header("Authorization", format!("Bearer {}", broker.proxy_token()))
            .json(&json!({"contents": []}))
            .send()
            .await
            .unwrap();
        assert_eq!(err_resp.status(), reqwest::StatusCode::BAD_REQUEST);
        let err_body = err_resp.text().await.unwrap();
        assert!(!err_body.contains("ya29.super-secret-bearer-token"), "{err_body}");
        assert!(err_body.contains("[REDACTED]"), "{err_body}");

        let sse_resp = http
            .post(format!("{}/models/gemini-4-neon:streamGenerateContent?alt=sse", broker.base_url()))
            .header("Authorization", format!("Bearer {}", broker.proxy_token()))
            .json(&json!({"contents": []}))
            .send()
            .await
            .unwrap();
        assert_eq!(sse_resp.status(), reqwest::StatusCode::OK);
        let sse_body = sse_resp.text().await.unwrap();
        assert!(!sse_body.contains("ya29.super-secret-bearer-token"), "{sse_body}");
        assert!(sse_body.contains("[REDACTED]"), "{sse_body}");

        let secrets = broker.secret_values();
        assert!(secrets.iter().any(|s| s == "synthetic-secret-xyz"));
        assert!(secrets.iter().any(|s| s == "1//synthetic-refresh-xyz"));
        assert!(secrets.iter().any(|s| s == broker.proxy_token()));
        assert!(secrets.iter().any(|s| s == "ya29.super-secret-bearer-token"));

        drop(broker);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn project_models_yml_rewrites_only_google_vertex_to_broker() {
        let dir = std::env::temp_dir().join(format!("loka-vtx-yml-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let adc = write_synthetic_adc(&dir, "synthetic-secret-yml", "1//synthetic-refresh-yml");
        let (oauth_url, _) = mock_oauth("ya29.yml").await;
        let (upstream_url, _) = mock_vertex_upstream(false).await;
        let broker = VertexBroker::start(VertexBrokerConfig {
            credentials_path: adc,
            project: "approved-project".into(),
            location: "global".into(),
            allowed_models: BTreeSet::from(["gemini-4-neon".to_string()]),
            upstream_base: Some(upstream_url),
            oauth_token_url: Some(oauth_url),
        })
        .await
        .unwrap();

        let source = "\
providers:
  fal:
    baseUrl: https://fal.run/fal-ai
    models:
      - id: kimi-k3
  google-vertex:
    api: google-vertex
    auth: none
    headers:
      x-goog-user-project: approved-project
    models:
      - id: gemini-4-neon
        reasoning: true
        thinking:
          mode: google-level
          efforts: [low, medium, high]
        contextWindow: 1048576
        maxTokens: 65536
      - id: gemini-2.5-pro
        contextWindow: 1048576
";
        let projected = broker.project_models_yml(source).unwrap();
        assert!(!projected.contains("synthetic-secret-yml"));
        assert!(!projected.contains("synthetic-refresh-yml"));
        assert!(!projected.contains("gemini-2.5-pro"), "unapproved model should be stripped: {projected}");
        assert!(projected.contains("fal.run"), "other providers untouched: {projected}");
        let parsed: serde_yaml::Value = serde_yaml::from_str(&projected).unwrap();
        let gv = &parsed["providers"]["google-vertex"];
        assert_eq!(gv["api"].as_str(), Some("google-generative-ai"));
        assert_eq!(gv["auth"].as_str(), Some("apiKey"));
        assert_eq!(gv["apiKey"].as_str(), Some(broker.proxy_token()));
        assert_eq!(gv["baseUrl"].as_str(), Some(broker.base_url().as_str()));
        assert_eq!(gv["headers"]["x-goog-user-project"].as_str(), Some("approved-project"));
        assert_eq!(
            gv["models"][0]["input"],
            serde_yaml::Value::Sequence(vec![serde_yaml::Value::from("text"), serde_yaml::Value::from("image")])
        );

        for source in ["", "providers:\n  fal:\n    baseUrl: https://fal.run/fal-ai\n    models:\n      - id: kimi-k3\n"] {
            let parsed: serde_yaml::Value = serde_yaml::from_str(&broker.project_models_yml(source).unwrap()).unwrap();
            let gv = &parsed["providers"]["google-vertex"];
            assert_eq!(gv["baseUrl"].as_str(), Some(broker.base_url().as_str()));
            assert_eq!(gv["apiKey"].as_str(), Some(broker.proxy_token()));
            assert_eq!(gv["headers"]["x-goog-user-project"].as_str(), Some("approved-project"));
            assert_eq!(gv["models"][0]["id"].as_str(), Some("gemini-4-neon"));
            assert_eq!(gv["models"].as_sequence().map(Vec::len), Some(1));
            assert_eq!(source.is_empty(), parsed["providers"].get("fal").is_none());
        }

        drop(broker);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn upstream_401_triggers_single_token_refresh_retry_and_scrubs_tokens() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let oauth_calls = Arc::new(AtomicUsize::new(0));
        let oauth_calls_srv = Arc::clone(&oauth_calls);
        let oauth_app = Router::new().route(
            "/token",
            axum::routing::post(move || {
                let calls = Arc::clone(&oauth_calls_srv);
                async move {
                    let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
                    let token = if n == 1 { "ya29.stale-synthetic-token" } else { "ya29.fresh-synthetic-token" };
                    axum::Json(json!({ "access_token": token, "expires_in": 3600 }))
                }
            }),
        );
        let oauth_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let oauth_addr = oauth_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(oauth_listener, oauth_app).await;
        });

        let vertex_calls = Arc::new(AtomicUsize::new(0));
        let vertex_calls_srv = Arc::clone(&vertex_calls);
        let vertex_app = Router::new().fallback(move |headers: HeaderMap| {
            let calls = Arc::clone(&vertex_calls_srv);
            async move {
                let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
                let auth = headers
                    .get(axum::http::header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if n == 1 && auth == "Bearer ya29.stale-synthetic-token" {
                    return (
                        StatusCode::UNAUTHORIZED,
                        "token expired: ya29.stale-synthetic-token",
                    )
                        .into_response();
                }
                assert_eq!(auth, "Bearer ya29.fresh-synthetic-token");
                (
                    StatusCode::OK,
                    [(axum::http::header::CONTENT_TYPE, "application/json")],
                    r#"{"candidates":[{"content":{"parts":[{"text":"recovered"}]}}]}"#,
                )
                    .into_response()
            }
        });
        let vertex_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let vertex_addr = vertex_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(vertex_listener, vertex_app).await;
        });

        let dir = std::env::temp_dir().join(format!("loka-vtx-retry-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let adc = write_synthetic_adc(&dir, "synthetic-secret-retry", "1//0gSyntheticRefreshRetry");

        let broker = VertexBroker::start(VertexBrokerConfig {
            credentials_path: adc,
            project: "approved-project".into(),
            location: "global".into(),
            allowed_models: BTreeSet::from(["gemini-4-neon".to_string()]),
            upstream_base: Some(format!("http://{vertex_addr}")),
            oauth_token_url: Some(format!("http://{oauth_addr}/token")),
        })
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let url = format!("{}/models/gemini-4-neon:generateContent", broker.base_url());
        let resp = client
            .post(&url)
            .header("x-goog-api-key", broker.proxy_token())
            .json(&json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.text().await.unwrap();
        assert!(body.contains("recovered"), "{body}");
        assert!(!body.contains("ya29.stale-synthetic-token"));
        assert!(!body.contains("ya29.fresh-synthetic-token"));
        assert_eq!(oauth_calls.load(Ordering::SeqCst), 2);
        assert_eq!(vertex_calls.load(Ordering::SeqCst), 2);
        assert!(broker.secret_values().iter().any(|s| s == "ya29.fresh-synthetic-token"));

        drop(broker);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn service_account_jwt_exchange_succeeds_and_scrubs_private_key() {
        let dir = std::env::temp_dir().join(format!("loka-vtx-sa-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let key_path = dir.join("ephemeral.pem");
        let gen = std::process::Command::new("openssl")
            .args(["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out"])
            .arg(&key_path)
            .output();
        let Ok(out) = gen else {
            let _ = std::fs::remove_dir_all(&dir);
            return;
        };
        if !out.status.success() {
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        let pem = std::fs::read_to_string(&key_path).unwrap();

        let saw_jwt = Arc::new(Mutex::new(false));
        let saw_jwt_srv = Arc::clone(&saw_jwt);
        let oauth_app = Router::new().route(
            "/token",
            axum::routing::post(move |body: Bytes| {
                let saw_jwt = Arc::clone(&saw_jwt_srv);
                async move {
                    let form = String::from_utf8_lossy(&body).to_string();
                    if form.contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer")
                        && form.contains("assertion=")
                    {
                        *saw_jwt.lock().unwrap() = true;
                    }
                    axum::Json(json!({ "access_token": "ya29.sa-synthetic-token", "expires_in": 3600 }))
                }
            }),
        );
        let oauth_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let oauth_addr = oauth_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(oauth_listener, oauth_app).await;
        });

        let vertex_app = Router::new().fallback(|headers: HeaderMap| async move {
            assert_eq!(
                headers.get(axum::http::header::AUTHORIZATION).and_then(|v| v.to_str().ok()),
                Some("Bearer ya29.sa-synthetic-token")
            );
            (
                StatusCode::OK,
                [(axum::http::header::CONTENT_TYPE, "application/json")],
                r#"{"candidates":[{"content":{"parts":[{"text":"sa-ok"}]}}]}"#,
            )
        });
        let vertex_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let vertex_addr = vertex_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(vertex_listener, vertex_app).await;
        });

        let adc = dir.join("application_default_credentials.json");
        std::fs::write(
            &adc,
            serde_json::to_vec(&json!({
                "type": "service_account",
                "client_email": "synthetic@approved-project.iam.gserviceaccount.com",
                "private_key": pem,
                "private_key_id": "synthetic-kid-1",
                "token_uri": format!("http://{oauth_addr}/token")
            }))
            .unwrap(),
        )
        .unwrap();

        let broker = VertexBroker::start(VertexBrokerConfig {
            credentials_path: adc,
            project: "approved-project".into(),
            location: "global".into(),
            allowed_models: BTreeSet::from(["gemini-4-neon".to_string()]),
            upstream_base: Some(format!("http://{vertex_addr}")),
            oauth_token_url: Some(format!("http://{oauth_addr}/token")),
        })
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let url = format!("{}/models/gemini-4-neon:generateContent", broker.base_url());
        let resp = client
            .post(&url)
            .header("x-goog-api-key", broker.proxy_token())
            .json(&json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.text().await.unwrap().contains("sa-ok"));
        assert!(*saw_jwt.lock().unwrap());
        assert!(broker.secret_values().iter().any(|s| s.contains("PRIVATE KEY")));

        drop(broker);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broker_rejects_file_data_cached_content_and_server_side_fetch_fields_with_403() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let oauth_app = Router::new().route(
            "/token",
            post(|| async {
                axum::Json(json!({ "access_token": "ya29.body-filter-token", "expires_in": 3600 }))
            }),
        );
        let oauth_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let oauth_addr = oauth_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(oauth_listener, oauth_app).await;
        });

        let upstream_hits = Arc::new(AtomicUsize::new(0));
        let upstream_hits_srv = Arc::clone(&upstream_hits);
        let vertex_app = Router::new().fallback(move || {
            let hits = Arc::clone(&upstream_hits_srv);
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                (
                    StatusCode::OK,
                    [(axum::http::header::CONTENT_TYPE, "application/json")],
                    r#"{"candidates":[{"content":{"parts":[{"text":"allowed"}]}}]}"#,
                )
            }
        });
        let vertex_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let vertex_addr = vertex_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(vertex_listener, vertex_app).await;
        });

        let dir = std::env::temp_dir().join(format!("loka-vtx-body-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let adc = write_synthetic_adc(&dir, "synthetic-secret-body", "1//0gSyntheticRefreshBody");
        let broker = VertexBroker::start(VertexBrokerConfig {
            credentials_path: adc,
            project: "approved-project".into(),
            location: "global".into(),
            allowed_models: BTreeSet::from(["gemini-4-neon".to_string()]),
            upstream_base: Some(format!("http://{vertex_addr}")),
            oauth_token_url: Some(format!("http://{oauth_addr}/token")),
        })
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let url = format!("{}/models/gemini-4-neon:generateContent", broker.base_url());
        let forbidden_bodies = [
            json!({
                "contents": [{
                    "role": "user",
                    "parts": [{"fileData": {"mimeType": "text/plain", "fileUri": "gs://other-bucket/secret.txt"}}]
                }]
            }),
            json!({
                "contents": [{
                    "role": "user",
                    "parts": [{"file_data": {"mime_type": "text/plain", "file_uri": "gs://other-bucket/secret.txt"}}]
                }]
            }),
            json!({
                "systemInstruction": {
                    "parts": [{"fileData": {"mimeType": "text/plain", "fileUri": "gs://other-bucket/system.txt"}}]
                },
                "contents": [{"role": "user", "parts": [{"text": "hi"}]}]
            }),
            json!({
                "contents": [{
                    "role": "user",
                    "parts": [{
                        "functionResponse": {
                            "name": "read",
                            "response": {"ok": true},
                            "parts": [{"fileData": {"mimeType": "image/png", "fileUri": "gs://other-bucket/a.png"}}]
                        }
                    }]
                }]
            }),
            json!({
                "cachedContent": "projects/other-project/locations/global/cachedContents/123",
                "contents": [{"role": "user", "parts": [{"text": "hi"}]}]
            }),
            json!({
                "cached_content": "projects/approved-project/locations/global/cachedContents/123",
                "contents": [{"role": "user", "parts": [{"text": "hi"}]}]
            }),
            json!({
                "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                "tools": [{"retrieval": {"vertexRagStore": {"ragResources": [{"ragCorpus": "projects/other/locations/us/ragCorpora/1"}]}}}]
            }),
            json!({
                "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                "tools": [{"urlContext": {}}]
            }),
            json!({
                "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                "tools": [{"googleSearch": {}}]
            }),
            json!({
                "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                "toolConfig": {"retrievalConfig": {"latLng": {"latitude": 0.0, "longitude": 0.0}}}
            }),
            json!({
                "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                "generationConfig": {"routingConfig": {"autoMode": {}}}
            }),
        ];

        for body in forbidden_bodies {
            let resp = client
                .post(&url)
                .header("x-goog-api-key", broker.proxy_token())
                .json(&body)
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "expected 403 for {body}");
        }
        let invalid_json = client
            .post(&url)
            .header("x-goog-api-key", broker.proxy_token())
            .header("content-type", "application/json")
            .body("not-json")
            .send()
            .await
            .unwrap();
        assert_eq!(invalid_json.status(), StatusCode::FORBIDDEN);
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 0);

        let allowed_body = json!({
            "systemInstruction": {"parts": [{"text": "you are helpful"}]},
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": "describe this image"},
                        {"inlineData": {"mimeType": "image/png", "data": "iVBORw0KGgo="}}
                    ]
                },
                {
                    "role": "user",
                    "parts": [{
                        "functionResponse": {
                            "name": "screenshot",
                            "response": {"ok": true},
                            "parts": [{"inlineData": {"mimeType": "image/png", "data": "iVBORw0KGgo="}}]
                        }
                    }]
                }
            ],
            "tools": [{
                "functionDeclarations": [{
                    "name": "open_file",
                    "parametersJsonSchema": {"type": "object", "properties": {"fileUri": {"type": "string"}}}
                }]
            }],
            "toolConfig": {"functionCallingConfig": {"mode": "AUTO"}},
            "generationConfig": {"thinkingConfig": {"thinkingLevel": "LOW"}}
        });
        let ok = client
            .post(&url)
            .header("x-goog-api-key", broker.proxy_token())
            .json(&allowed_body)
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);

        drop(broker);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn vertex_broker_plan_defers_bind_until_acquire_and_tracks_reused_broker_secrets() {
        let dir = std::env::temp_dir().join(format!("loka-vtx-plan-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let adc = write_synthetic_adc(&dir, "synthetic-secret-plan", "1//0gSyntheticRefreshPlan");
        let config = VertexBrokerConfig {
            credentials_path: adc,
            project: "approved-project".into(),
            location: "global".into(),
            allowed_models: BTreeSet::from(["gemini-4-neon".to_string()]),
            upstream_base: Some("http://127.0.0.1:9".into()),
            oauth_token_url: Some("http://127.0.0.1:9/token".into()),
        };

        let warm_broker = VertexBroker::start(config.clone()).await.unwrap();
        let warm_token = warm_broker.proxy_token().to_string();
        *warm_broker.state.live_access_token.lock().unwrap() = Some("ya29.warm-process-live-token".into());

        let plan = VertexBroker::prepare(config.clone()).unwrap();
        assert!(!plan.has_broker());
        assert!(plan.secret_values().iter().any(|s| s == "synthetic-secret-plan"));

        let fp = scope_plan(Arc::clone(&plan), async {
            record_reused(Some(Arc::clone(&warm_broker)));
            active_fingerprint()
        })
        .await;
        assert_eq!(fp, Some(warm_broker.fingerprint));
        let secrets = plan.secret_values();
        assert!(secrets.iter().any(|s| s == &warm_token));
        assert!(secrets.iter().any(|s| s == "ya29.warm-process-live-token"));

        let cold_plan = VertexBroker::prepare(config).unwrap();
        assert!(!cold_plan.has_broker());
        let started = scope_plan(Arc::clone(&cold_plan), async { acquire().await.unwrap() }).await.unwrap();
        assert!(cold_plan.has_broker());
        assert!(cold_plan.secret_values().iter().any(|s| s == started.proxy_token()));

        let projected = started.project_models_yml("").unwrap();
        let parsed: serde_yaml::Value = serde_yaml::from_str(&projected).unwrap();
        let neon = &parsed["providers"]["google-vertex"]["models"][0];
        assert_eq!(neon["id"], serde_yaml::Value::from("gemini-4-neon"));
        assert_eq!(neon["reasoning"], serde_yaml::Value::Bool(true));
        assert_eq!(neon["thinking"]["mode"], serde_yaml::Value::from("google-level"));
        assert_eq!(
            neon["thinking"]["efforts"],
            serde_yaml::Value::Sequence(vec![
                serde_yaml::Value::from("low"),
                serde_yaml::Value::from("medium"),
                serde_yaml::Value::from("high"),
            ]),
        );

        drop(started);
        drop(cold_plan);
        drop(plan);
        drop(warm_broker);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
