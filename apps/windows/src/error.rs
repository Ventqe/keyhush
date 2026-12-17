//! User-facing errors, HTTP error classification and secret redaction.
//!
//! Error text is always safe to show: API keys are masked before a message is
//! stored, and provider error bodies are redacted before they are shortened.

use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

use crate::keys::mask_key;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ErrorKind {
    Aborted,
    Auth,
    BadRequest,
    Empty,
    Http,
    MissingModel,
    Network,
    NotFound,
    NotRunning,
    RateLimit,
    Redirect,
    Server,
    Stream,
    Timeout,
    Config,
    KeyStore,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppError {
    pub kind: ErrorKind,
    pub message: String,
    pub hint: Option<String>,
    pub status: Option<u16>,
    pub provider: Option<String>,
    pub model: Option<String>,
}

impl AppError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: redact_text(&message.into()),
            hint: None,
            status: None,
            provider: None,
            model: None,
        }
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(redact_text(&hint.into()));
        self
    }

    pub fn with_provider(mut self, provider: impl Into<String>) -> Self {
        self.provider = Some(provider.into());
        self
    }

    pub fn with_status(mut self, status: u16) -> Self {
        self.status = Some(status);
        self
    }

    pub fn aborted() -> Self {
        Self::new(ErrorKind::Aborted, "Request stopped.")
    }

    /// Short heading for an error notice in the UI.
    pub fn title(&self) -> &'static str {
        match self.kind {
            ErrorKind::Aborted => "Stopped",
            ErrorKind::Auth => "API key problem",
            ErrorKind::BadRequest => "Request problem",
            ErrorKind::Empty => "Empty reply",
            ErrorKind::Http => "Provider error",
            ErrorKind::MissingModel => "Model not found",
            ErrorKind::Network | ErrorKind::Timeout => "Cannot reach provider",
            ErrorKind::NotFound => "Not found",
            ErrorKind::NotRunning => "Local server offline",
            ErrorKind::RateLimit => "Rate limited",
            ErrorKind::Redirect => "Redirect blocked",
            ErrorKind::Server => "Provider error",
            ErrorKind::Stream => "Stream error",
            ErrorKind::Config => "Config error",
            ErrorKind::KeyStore => "Key storage error",
        }
    }

    /// Message and next-step hint as one block of text.
    pub fn detail(&self) -> String {
        match &self.hint {
            Some(hint) if !hint.is_empty() => format!("{}\n{}", self.message, hint),
            _ => self.message.clone(),
        }
    }

    pub fn from_http(provider_label: &str, status: u16, detail: &str) -> Self {
        build_http_error(provider_label, status, detail, None)
    }
}

static RE_SK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\bsk-(?:ant-|proj-|svcacct-|admin-|or-v1-|or-)?[A-Za-z0-9_-]{16,}").unwrap()
});
static RE_GSK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bgsk_[A-Za-z0-9]{20,}").unwrap());
static RE_AIZA: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bAIza[0-9A-Za-z_-]{30,}").unwrap());
static RE_GITHUB: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b").unwrap()
});
static RE_BEARER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(\bBearer\s+)([A-Za-z0-9._~+/-]{12,}=*)").unwrap()
});
static RE_API_KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)\b(api[_-]?key|apikey|secret|access[_-]?token|auth[_-]?token|x-api-key|x-goog-api-key)(\s*[:=]\s*["']?)([A-Za-z0-9._~+/-]{12,})"#,
    )
    .unwrap()
});
static RE_QUERY_KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)([?&](?:key|api_key|api-key|access_token)=)([^&\s"'<>]{8,})"#).unwrap()
});
static RE_HTML_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").unwrap());

/// Mask common API key shapes in text that was never registered as a secret.
pub fn redact_text(input: &str) -> String {
    let mut text = input.to_string();

    text = RE_SK
        .replace_all(&text, |caps: &regex::Captures<'_>| mask_key(&caps[0]))
        .into_owned();
    text = RE_GSK
        .replace_all(&text, |caps: &regex::Captures<'_>| mask_key(&caps[0]))
        .into_owned();
    text = RE_AIZA
        .replace_all(&text, |caps: &regex::Captures<'_>| mask_key(&caps[0]))
        .into_owned();
    text = RE_GITHUB
        .replace_all(&text, |caps: &regex::Captures<'_>| mask_key(&caps[0]))
        .into_owned();
    text = RE_BEARER
        .replace_all(&text, |caps: &regex::Captures<'_>| {
            format!("{}{}", &caps[1], mask_key(&caps[2]))
        })
        .into_owned();
    text = RE_API_KEY
        .replace_all(&text, |caps: &regex::Captures<'_>| {
            let token = &caps[3];
            if token.contains("...") || token.contains("****") {
                caps[0].to_string()
            } else {
                format!("{}{}{}", &caps[1], &caps[2], mask_key(token))
            }
        })
        .into_owned();
    text = RE_QUERY_KEY
        .replace_all(&text, |caps: &regex::Captures<'_>| {
            let token = &caps[2];
            if token.contains("...") || token.contains("****") {
                caps[0].to_string()
            } else {
                format!("{}{}", &caps[1], mask_key(token))
            }
        })
        .into_owned();

    text
}

fn percent_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let unreserved = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if unreserved {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn base64_encode(input: &str) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Replace a known secret (and its URL-encoded and base64 forms) before
/// applying the generic key-shape redaction.
pub fn redact_secret(input: &str, secret: Option<&str>) -> String {
    let mut text = input.to_string();
    if let Some(secret) = secret {
        if secret.chars().count() >= 8 {
            let masked = mask_key(secret);
            let encoded = percent_encode_component(secret);
            let base64 = base64_encode(secret);
            let mut variants = vec![secret.to_string()];
            if encoded != secret {
                variants.push(encoded);
            }
            if base64.len() >= 12 {
                variants.push(base64);
            }
            // Longest first so a shorter variant cannot split a longer one.
            variants.sort_by_key(|v| std::cmp::Reverse(v.len()));
            for variant in variants {
                if !variant.is_empty() {
                    text = text.replace(&variant, &masked);
                }
            }
        }
    }
    redact_text(&text)
}

fn pick_error_detail(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        return Some(text.to_string());
    }
    let object = value.as_object()?;
    if let Some(error) = object.get("error") {
        if let Some(text) = error.as_str() {
            return Some(text.to_string());
        }
        if let Some(error_object) = error.as_object() {
            if let Some(text) = error_object.get("message").and_then(Value::as_str) {
                return Some(text.to_string());
            }
            if let Some(text) = error_object.get("error").and_then(Value::as_str) {
                return Some(text.to_string());
            }
        }
    }
    for key in ["message", "detail"] {
        if let Some(text) = object.get(key).and_then(Value::as_str) {
            return Some(text.to_string());
        }
    }
    None
}

fn truncate_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        text.to_string()
    } else {
        let mut out: String = text.chars().take(limit).collect();
        out.push('…');
        out
    }
}

/// Extract a short, key-safe error message from a provider error body.
pub fn extract_error_detail(raw: &str, secret: Option<&str>) -> String {
    let detail = match serde_json::from_str::<Value>(raw) {
        Ok(parsed) => pick_error_detail(&parsed).unwrap_or_default(),
        Err(_) => RE_HTML_TAG.replace_all(raw, " ").into_owned(),
    };
    // Redact BEFORE shortening, so a key near the cut cannot slip through.
    let redacted = redact_secret(&detail, secret);
    let collapsed = redacted.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_chars(&collapsed, 300)
}

static RE_KEY_PROBLEM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)api[\s_-]?key|unauthori[sz]ed|authentication|invalid.*key|incorrect.*key")
        .unwrap()
});
static RE_MODEL_PROBLEM_1: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)model_not_found|unknown model|no such model|invalid model|does not have the model")
        .unwrap()
});
static RE_MODEL_PROBLEM_2: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\bmodel\b.{0,80}\b(?:not found|does not exist|doesn't exist|is not available|not available|is invalid|not supported|unknown|invalid)\b",
    )
    .unwrap()
});

/// Classify an HTTP status and error detail into a user-facing error kind and hint.
pub fn classify_http_error(status: u16, detail: &str) -> (ErrorKind, Option<String>) {
    let looks_like_key_problem = RE_KEY_PROBLEM.is_match(detail);
    let looks_like_model_problem =
        RE_MODEL_PROBLEM_1.is_match(detail) || RE_MODEL_PROBLEM_2.is_match(detail);

    if (status == 400 || status == 401 || status == 403) && looks_like_key_problem {
        return (
            ErrorKind::Auth,
            Some("Open Settings and paste a new API key, then try again.".to_string()),
        );
    }
    if status == 401 || status == 403 {
        return (
            ErrorKind::Auth,
            Some("Open Settings and paste a new API key, then try again.".to_string()),
        );
    }
    if (status == 400 || status == 404 || status == 422) && looks_like_model_problem {
        return (
            ErrorKind::MissingModel,
            Some("Pick another model in Settings, or check the model ID.".to_string()),
        );
    }
    if status == 404 {
        return (
            ErrorKind::NotFound,
            Some("Check the model ID in Settings, then try again.".to_string()),
        );
    }
    if status == 429 {
        return (
            ErrorKind::RateLimit,
            Some("Wait a moment and try again, or pick another model.".to_string()),
        );
    }
    if status == 400 || status == 422 {
        return (
            ErrorKind::BadRequest,
            Some("Check the model ID. If the chat is long, start a new chat.".to_string()),
        );
    }
    if status >= 500 {
        return (
            ErrorKind::Server,
            Some("The provider had a server problem. Try again soon.".to_string()),
        );
    }
    (ErrorKind::Http, None)
}

static RE_MODEL_AFTER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\bmodel\s*[:=]\s*([A-Za-z0-9][A-Za-z0-9_.:/@-]{0,120})").unwrap()
});
static RE_MODEL_QUOTED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)model\s+["'`]([^"'`\s]{1,120})["'`]"#).unwrap()
});
static RE_MODEL_PLAIN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)model\s+([A-Za-z0-9][A-Za-z0-9_.:/@-]{0,120})\s+(?:was\s+|is\s+)?(?:not found|does not exist|doesn't exist|is not available|not available|is invalid|not supported)",
    )
    .unwrap()
});
static RE_MODEL_REVERSE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)["'`]([^"'`\s]{1,120})["'`]\s+(?:model\s+)?(?:was\s+)?(?:not found|does not exist|doesn't exist)"#,
    )
    .unwrap()
});

fn model_from_detail(detail: &str) -> Option<String> {
    for re in [
        &*RE_MODEL_AFTER,
        &*RE_MODEL_QUOTED,
        &*RE_MODEL_PLAIN,
        &*RE_MODEL_REVERSE,
    ] {
        if let Some(caps) = re.captures(detail) {
            if let Some(model) = caps.get(1) {
                return Some(model.as_str().to_string());
            }
        }
    }
    None
}

/// Build a safe provider error from an HTTP status and an already extracted detail.
pub fn build_http_error(
    provider_label: &str,
    status: u16,
    detail: &str,
    secret: Option<&str>,
) -> AppError {
    let detail = redact_secret(detail, secret);
    let (kind, hint) = classify_http_error(status, &detail);
    let suffix = if detail.is_empty() {
        String::new()
    } else {
        format!(": {detail}")
    };
    let mut error = AppError::new(
        kind,
        format!("{provider_label} returned HTTP {status}{suffix}"),
    )
    .with_status(status)
    .with_provider(provider_label);
    if let Some(hint) = hint {
        error = error.with_hint(hint);
    }
    if kind == ErrorKind::MissingModel {
        if let Some(model) = model_from_detail(&detail) {
            error.model = Some(model);
        }
    }
    error
}

/// Map a connection failure to a plain-language error. Never includes raw network text.
pub fn network_error(provider_label: &str, host: &str, timed_out: bool) -> AppError {
    if timed_out {
        AppError::new(
            ErrorKind::Timeout,
            format!("{provider_label} did not respond within 30 seconds."),
        )
        .with_hint("Check your connection and the endpoint, then try again.")
        .with_provider(provider_label)
    } else {
        AppError::new(
            ErrorKind::Network,
            format!("Cannot reach {provider_label} at {host}."),
        )
        .with_hint("Check your internet connection and the endpoint, then try again.")
        .with_provider(provider_label)
    }
}

/// Map an interrupted stream to a safe network error.
pub fn stream_error(provider_label: &str) -> AppError {
    AppError::new(
        ErrorKind::Network,
        format!("{provider_label} connection was interrupted while streaming."),
    )
    .with_hint("Check your connection and try again.")
    .with_provider(provider_label)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_key(prefix: &str, body: &str) -> String {
        format!("{prefix}{body}")
    }

    #[test]
    fn mask_key_matches_cli_examples() {
        let sk = fake_key("sk-", "1234567890abcdef4f2a");
        assert_eq!(mask_key(&sk), "sk-...4f2a");
        let gsk = fake_key("gsk_", "1234567890abcdef4f2a");
        assert_eq!(mask_key(&gsk), "gsk_...4f2a");
        let aiza = fake_key("AIza", "1234567890abcdef1234567890abcdef1234");
        assert_eq!(mask_key(&aiza), "AIza...1234");
        assert_eq!(mask_key("a-custom-token-1234"), "...1234");
        assert_eq!(mask_key("short"), "****");
        assert_eq!(mask_key(""), "****");
    }

    #[test]
    fn redact_text_masks_common_key_shapes() {
        let sk = fake_key("sk-", "1234567890abcdef4f2a");
        let gsk = fake_key("gsk_", "1234567890abcdef4f2a");
        let aiza = fake_key("AIza", "1234567890abcdef1234567890abcdef1234");
        let text = format!(
            "bad key {sk} and {gsk} and {aiza} Authorization: Bearer abcdefghijklmnop api_key=abcdefghijklmnop"
        );
        let redacted = redact_text(&text);
        assert!(!redacted.contains(&sk));
        assert!(!redacted.contains(&gsk));
        assert!(!redacted.contains(&aiza));
        assert!(!redacted.contains("abcdefghijklmnop"));
        assert!(redacted.contains("sk-...4f2a"));
        assert!(redacted.contains("gsk_...4f2a"));
        assert!(redacted.contains("AIza...1234"));
        assert!(redacted.contains("Bearer sk-...mnop") || redacted.contains("Bearer ...mnop"));
    }

    #[test]
    fn redact_secret_masks_exact_encoded_and_base64_forms() {
        let secret = fake_key("custom-", "secret-value-1234567890");
        let encoded = percent_encode_component(&secret);
        let b64 = base64_encode(&secret);
        let text = format!("raw={secret} enc={encoded} b64={b64}");
        let redacted = redact_secret(&text, Some(&secret));
        assert!(!redacted.contains(&secret));
        assert!(!redacted.contains(&encoded));
        assert!(!redacted.contains(&b64));
        assert!(redacted.contains("...7890"));
    }

    #[test]
    fn extract_error_detail_reads_json_shapes() {
        assert_eq!(
            extract_error_detail(r#"{"error":{"message":"Invalid API key"}}"#, None),
            "Invalid API key"
        );
        assert_eq!(
            extract_error_detail(r#"{"error":"rate limited"}"#, None),
            "rate limited"
        );
        assert_eq!(
            extract_error_detail(r#"{"message":"model not found"}"#, None),
            "model not found"
        );
        assert_eq!(
            extract_error_detail(r#"{"detail":"bad request"}"#, None),
            "bad request"
        );
        assert_eq!(
            extract_error_detail("<html><body>Bad gateway</body></html>", None),
            "Bad gateway"
        );
        assert_eq!(extract_error_detail("", None), "");
    }

    #[test]
    fn extract_error_detail_redacts_before_truncating() {
        let secret = fake_key("sk-", "1234567890abcdefghijklmnopqrstuvwxyz");
        let raw = format!("prefix {} suffix", "x".repeat(320));
        let detail = extract_error_detail(&raw, Some(&secret));
        assert!(detail.chars().count() <= 301);
        assert!(detail.ends_with('…'));

        let raw = format!(r#"{{"error":"bad key {secret}"}}"#);
        let detail = extract_error_detail(&raw, Some(&secret));
        assert!(!detail.contains(&secret));
        assert!(detail.contains("sk-...wxyz"));
    }

    #[test]
    fn classify_http_error_covers_common_statuses() {
        assert_eq!(
            classify_http_error(400, "invalid api key").0,
            ErrorKind::Auth
        );
        assert_eq!(classify_http_error(401, "nope").0, ErrorKind::Auth);
        assert_eq!(classify_http_error(403, "forbidden").0, ErrorKind::Auth);
        assert_eq!(
            classify_http_error(404, "model_not_found").0,
            ErrorKind::MissingModel
        );
        assert_eq!(
            classify_http_error(400, "The model foo does not exist").0,
            ErrorKind::MissingModel
        );
        assert_eq!(classify_http_error(404, "not here").0, ErrorKind::NotFound);
        assert_eq!(classify_http_error(429, "slow down").0, ErrorKind::RateLimit);
        assert_eq!(
            classify_http_error(400, "bad input").0,
            ErrorKind::BadRequest
        );
        assert_eq!(
            classify_http_error(503, "unavailable").0,
            ErrorKind::Server
        );
        assert_eq!(classify_http_error(418, "teapot").0, ErrorKind::Http);
        assert!(classify_http_error(429, "slow down").1.is_some());
    }

    #[test]
    fn build_http_error_sets_fields_and_extracts_model() {
        let err = build_http_error("Groq", 404, "model_not_found: model `llama-x` not found", None);
        assert_eq!(err.kind, ErrorKind::MissingModel);
        assert_eq!(err.status, Some(404));
        assert_eq!(err.provider.as_deref(), Some("Groq"));
        assert_eq!(err.model.as_deref(), Some("llama-x"));
        assert!(err.message.starts_with("Groq returned HTTP 404: "));
        assert!(err.hint.is_some());

        let err = build_http_error("OpenAI", 500, "", None);
        assert_eq!(err.message, "OpenAI returned HTTP 500");
        assert_eq!(err.kind, ErrorKind::Server);
    }

    #[test]
    fn build_http_error_redacts_secret_in_detail() {
        let secret = fake_key("sk-", "1234567890abcdef4f2a");
        let err = build_http_error("OpenAI", 401, &format!("bad key {secret}"), Some(&secret));
        assert!(!err.message.contains(&secret));
        assert!(err.message.contains("sk-...4f2a"));
    }

    #[test]
    fn network_and_stream_errors_are_plain_language() {
        let timeout = network_error("Groq", "api.groq.com", true);
        assert_eq!(timeout.kind, ErrorKind::Timeout);
        assert_eq!(timeout.message, "Groq did not respond within 30 seconds.");
        assert_eq!(timeout.provider.as_deref(), Some("Groq"));

        let offline = network_error("Ollama", "localhost:11434", false);
        assert_eq!(offline.kind, ErrorKind::Network);
        assert_eq!(offline.message, "Cannot reach Ollama at localhost:11434.");

        let stream = stream_error("OpenAI");
        assert_eq!(stream.kind, ErrorKind::Network);
        assert_eq!(
            stream.message,
            "OpenAI connection was interrupted while streaming."
        );
    }

    #[test]
    fn titles_and_detail_formatting() {
        let err = AppError::new(ErrorKind::Auth, "Groq refused the API key.")
            .with_hint("Open Settings and paste a new API key, then try again.");
        assert_eq!(err.title(), "API key problem");
        assert_eq!(
            err.detail(),
            "Groq refused the API key.\nOpen Settings and paste a new API key, then try again."
        );
        assert_eq!(AppError::aborted().title(), "Stopped");
        assert_eq!(AppError::aborted().detail(), "Request stopped.");
        assert_eq!(
            AppError::new(ErrorKind::RateLimit, "slow down").title(),
            "Rate limited"
        );
        assert_eq!(
            AppError::new(ErrorKind::NotRunning, "offline").title(),
            "Local server offline"
        );
        assert_eq!(
            AppError::new(ErrorKind::Network, "offline").title(),
            "Cannot reach provider"
        );
        assert_eq!(
            AppError::new(ErrorKind::KeyStore, "locked").title(),
            "Key storage error"
        );
    }
}
