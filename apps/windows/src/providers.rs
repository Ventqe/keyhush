//! Provider adapters for the keyhush desktop app.
//!
//! This mirrors the v0.6.1 TypeScript adapters in `src/providers/`:
//! OpenAI-compatible providers, Anthropic Messages, Google Gemini,
//! Cohere v2 Chat, and Ollama. All streaming reads select on the cancel
//! receiver so the Stop button aborts a request immediately.

use crate::catalog::{join_url, provider, ModelsParse, ProviderId, ProviderKind, ProviderMeta};
use crate::error::{redact_secret, AppError, ErrorKind};
use crate::http::{
    http_error_from_response, read_text_limited, send_request, wait_cancel, LineParser, SseEvent,
    SseParser,
};
use futures_util::StreamExt;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::OnceLock;
use tokio::sync::watch;

pub const ANTHROPIC_VERSION: &str = "2026-10-21";
pub const ANTHROPIC_MAX_TOKENS: u32 = 4096;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelInfo {
    pub id: String,
    pub label: Option<String>,
    /// Set for OpenRouter models: true only when prompt, completion and request prices are all zero.
    pub free: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct ChatUsage {
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}

impl ChatUsage {
    /// Merge a later usage event into this one. Later values win for fields they set.
    /// If the total is still unknown once prompt and completion are both known, sum them.
    pub fn merge(&mut self, other: ChatUsage) {
        if other.prompt_tokens.is_some() {
            self.prompt_tokens = other.prompt_tokens;
        }
        if other.completion_tokens.is_some() {
            self.completion_tokens = other.completion_tokens;
        }
        if other.total_tokens.is_some() {
            self.total_tokens = other.total_tokens;
        }
        if self.total_tokens.is_none() {
            if let (Some(prompt), Some(completion)) = (self.prompt_tokens, self.completion_tokens) {
                self.total_tokens = Some(prompt.saturating_add(completion));
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatRole {
    User,
    Assistant,
}

impl ChatRole {
    pub fn as_api_role(self) -> &'static str {
        match self {
            ChatRole::User => "user",
            ChatRole::Assistant => "assistant",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatRequest {
    pub provider: ProviderId,
    pub model: String,
    pub messages: Vec<ChatMessage>,
    /// Effective base URL override. The app sets this only for Custom endpoints;
    /// tests use it to point built-in adapters at a local mock server.
    pub base_url: Option<String>,
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/// Stream one chat reply, calling `on_delta` as text arrives.
pub async fn chat_stream(
    client: &reqwest::Client,
    request: &ChatRequest,
    api_key: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<ChatUsage, AppError> {
    let meta = provider(request.provider);
    match &meta.kind {
        ProviderKind::OpenAiCompatible => {
            openai_compatible_chat(client, meta, request, api_key, cancel, on_delta).await
        }
        ProviderKind::Anthropic => {
            anthropic_chat(client, meta, request, api_key, cancel, on_delta).await
        }
        ProviderKind::Gemini => gemini_chat(client, meta, request, api_key, cancel, on_delta).await,
        ProviderKind::Cohere => cohere_chat(client, meta, request, api_key, cancel, on_delta).await,
        ProviderKind::Ollama => ollama_chat(client, meta, request, cancel, on_delta).await,
    }
}

/// List models for a provider. Local providers need no key; OpenRouter's catalog is public;
/// Custom endpoints accept an optional key.
pub async fn list_models(
    client: &reqwest::Client,
    provider_id: ProviderId,
    api_key: Option<&str>,
    base_url: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<ModelInfo>, AppError> {
    let meta = provider(provider_id);
    match &meta.kind {
        ProviderKind::OpenAiCompatible => {
            openai_compatible_list_models(client, meta, api_key, base_url, cancel).await
        }
        ProviderKind::Anthropic => {
            anthropic_list_models(client, meta, api_key, base_url, cancel).await
        }
        ProviderKind::Gemini => gemini_list_models(client, meta, api_key, base_url, cancel).await,
        ProviderKind::Cohere => cohere_list_models(client, meta, api_key, base_url, cancel).await,
        ProviderKind::Ollama => ollama_list_models(client, meta, base_url, cancel).await,
    }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

fn is_custom(meta: &ProviderMeta) -> bool {
    !meta.local && !meta.requires_key && meta.key_optional
}

fn missing_key_error(meta: &ProviderMeta) -> AppError {
    let label = meta.message_label;
    AppError::new(ErrorKind::Auth, format!("No API key found for {label}."))
        .with_hint(format!(
            "Open Settings and save a key for {label}, then try again."
        ))
        .with_provider(label)
}

fn require_present_key<'a>(
    meta: &ProviderMeta,
    api_key: Option<&'a str>,
) -> Result<&'a str, AppError> {
    match api_key {
        Some(key) if !key.trim().is_empty() => Ok(key),
        _ => Err(missing_key_error(meta)),
    }
}

fn custom_no_base_error() -> AppError {
    AppError::new(
        ErrorKind::BadRequest,
        "No base URL is configured for the custom endpoint.",
    )
    .with_hint("Open Settings and enter a custom base URL, then try again.")
    .with_provider("Custom endpoint")
}

fn provider_no_base_error(meta: &ProviderMeta) -> AppError {
    AppError::new(
        ErrorKind::BadRequest,
        format!("No base URL is configured for {}.", meta.message_label),
    )
    .with_hint("Open Settings and check the provider, then try again.")
    .with_provider(meta.message_label)
}

fn effective_base(meta: &ProviderMeta, override_url: Option<&str>) -> Result<String, AppError> {
    if let Some(url) = override_url.map(str::trim).filter(|url| !url.is_empty()) {
        return Ok(url.to_string());
    }
    if let Some(url) = meta.base_url {
        return Ok(url.to_string());
    }
    if is_custom(meta) {
        Err(custom_no_base_error())
    } else {
        Err(provider_no_base_error(meta))
    }
}

fn local_not_running(meta: &ProviderMeta, base: &str) -> AppError {
    match &meta.kind {
        ProviderKind::Ollama => AppError::new(
            ErrorKind::NotRunning,
            "Ollama is not running at http://localhost:11434.",
        )
        .with_hint("Install it from https://ollama.com/download if needed, start it with `ollama serve`, then try again.")
        .with_provider("Ollama"),
        _ => {
            if meta.label.contains("LM Studio") {
                AppError::new(
                    ErrorKind::NotRunning,
                    format!("LM Studio is not running at {base}."),
                )
                .with_hint("Start the LM Studio server: open LM Studio, go to the Developer tab, and start the server at http://localhost:1234/v1.")
                .with_provider("LM Studio")
            } else if meta.label.contains("llama.cpp") {
                AppError::new(
                    ErrorKind::NotRunning,
                    format!("llama.cpp is not running at {base}."),
                )
                .with_hint("Start llama-server with `--port 8080`, or use Custom endpoint with the URL it prints. Recent llama.cpp builds listen on http://localhost:9931/v1 by default.")
                .with_provider("llama.cpp")
            } else {
                AppError::new(
                    ErrorKind::NotRunning,
                    format!("{} is not running at {base}.", meta.message_label),
                )
                .with_hint("Start the local server, then try again.")
                .with_provider(meta.message_label)
            }
        }
    }
}

fn map_local_send_error(meta: &ProviderMeta, base: &str, error: AppError) -> AppError {
    if meta.local && matches!(error.kind, ErrorKind::Network | ErrorKind::Timeout) {
        local_not_running(meta, base)
    } else {
        error
    }
}

fn interrupted(label: &str) -> AppError {
    AppError::new(
        ErrorKind::Network,
        format!("{label} connection was interrupted while streaming."),
    )
    .with_hint("Check your connection and try again.")
    .with_provider(label)
}

fn interrupted_models_message(label: &str) -> String {
    format!("{label} connection was interrupted while listing models.")
}

fn header_value(key: &str) -> Result<reqwest::header::HeaderValue, AppError> {
    reqwest::header::HeaderValue::from_str(key).map_err(|_| {
        AppError::new(
            ErrorKind::Auth,
            "That API key cannot be sent in an HTTP request.",
        )
        .with_hint("Paste a new key in Settings and try again.")
    })
}

fn bearer_value(key: &str) -> Result<reqwest::header::HeaderValue, AppError> {
    reqwest::header::HeaderValue::from_str(&format!("Bearer {key}")).map_err(|_| {
        AppError::new(
            ErrorKind::Auth,
            "That API key cannot be sent in an HTTP request.",
        )
        .with_hint("Paste a new key in Settings and try again.")
    })
}

fn truncate_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        text.to_string()
    } else {
        let mut shortened: String = text.chars().take(limit).collect();
        shortened.push('…');
        shortened
    }
}

fn reported_error(label: &str, message: &str, secret: Option<&str>) -> AppError {
    let safe = redact_secret(message, secret);
    let safe = truncate_chars(safe.trim(), 300);
    let safe = if safe.is_empty() {
        "Unknown error".to_string()
    } else {
        safe
    };
    AppError::new(
        ErrorKind::Stream,
        format!("{label} reported an error: {safe}"),
    )
    .with_provider(label)
}

fn parse_json_response(label: &str, text: &str) -> Result<Value, AppError> {
    serde_json::from_str::<Value>(text).map_err(|_| {
        AppError::new(
            ErrorKind::Stream,
            format!("{label} returned a response keyhush could not read."),
        )
        .with_hint("Try again. If it keeps happening, check that the endpoint is OpenAI-compatible.")
        .with_provider(label)
    })
}

async fn read_json_response(
    response: reqwest::Response,
    label: &str,
    cancel: &mut watch::Receiver<bool>,
    interrupted_message: &str,
) -> Result<Value, AppError> {
    let text = tokio::select! {
        biased;
        _ = wait_cancel(cancel) => return Err(AppError::aborted()),
        result = read_text_limited(response, 8_000_000) => result.map_err(|_| {
            AppError::new(ErrorKind::Network, interrupted_message.to_string())
                .with_hint("Check your connection and try again.")
                .with_provider(label)
        })?,
    };
    parse_json_response(label, &text)
}

/// Read SSE events, selecting on cancel for every network read.
async fn for_each_sse<F>(
    response: reqwest::Response,
    label: &str,
    cancel: &mut watch::Receiver<bool>,
    mut on_event: F,
) -> Result<(), AppError>
where
    F: FnMut(SseEvent) -> Result<bool, AppError>,
{
    let mut stream = response.bytes_stream();
    let mut parser = SseParser::new();
    loop {
        let next = tokio::select! {
            biased;
            _ = wait_cancel(cancel) => return Err(AppError::aborted()),
            next = stream.next() => next,
        };
        match next {
            Some(Ok(chunk)) => {
                for event in parser.push(chunk.as_ref()) {
                    if !on_event(event)? {
                        return Ok(());
                    }
                }
            }
            Some(Err(_)) => {
                return Err(if *cancel.borrow() {
                    AppError::aborted()
                } else {
                    interrupted(label)
                });
            }
            None => break,
        }
    }
    for event in parser.finish() {
        if !on_event(event)? {
            return Ok(());
        }
    }
    Ok(())
}

/// Read newline-delimited events (Ollama NDJSON), selecting on cancel for every network read.
async fn for_each_line<F>(
    response: reqwest::Response,
    label: &str,
    cancel: &mut watch::Receiver<bool>,
    mut on_line: F,
) -> Result<(), AppError>
where
    F: FnMut(String) -> Result<bool, AppError>,
{
    let mut stream = response.bytes_stream();
    let mut parser = LineParser::new();
    loop {
        let next = tokio::select! {
            biased;
            _ = wait_cancel(cancel) => return Err(AppError::aborted()),
            next = stream.next() => next,
        };
        match next {
            Some(Ok(chunk)) => {
                for line in parser.push(chunk.as_ref()) {
                    if !on_line(line)? {
                        return Ok(());
                    }
                }
            }
            Some(Err(_)) => {
                return Err(if *cancel.borrow() {
                    AppError::aborted()
                } else {
                    interrupted(label)
                });
            }
            None => break,
        }
    }
    for line in parser.finish() {
        if !on_line(line)? {
            return Ok(());
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// JSON value helpers
// ---------------------------------------------------------------------------

fn nonneg_u64(value: Option<&Value>) -> Option<u64> {
    let value = value?;
    if let Some(number) = value.as_u64() {
        return Some(number);
    }
    value
        .as_f64()
        .filter(|number| number.is_finite() && *number >= 0.0)
        .map(|number| number as u64)
}

fn number_f64(value: &Value) -> Option<f64> {
    if let Some(number) = value.as_f64() {
        return if number.is_finite() { Some(number) } else { None };
    }
    value
        .as_str()
        .and_then(|text| text.trim().parse::<f64>().ok())
        .filter(|number| number.is_finite())
}

fn trimmed_string(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn first_label_in_map(
    entry: &serde_json::Map<String, Value>,
    fields: &[&str],
) -> Option<String> {
    for field in fields {
        if let Some(label) = trimmed_string(entry.get(*field)) {
            return Some(label);
        }
    }
    None
}

fn event_error(data: &Value) -> Option<String> {
    match data.get("error") {
        Some(Value::String(message)) if !message.is_empty() => Some(message.clone()),
        Some(Value::Object(object)) => object
            .get("message")
            .and_then(Value::as_str)
            .filter(|message| !message.is_empty())
            .map(str::to_string),
        _ => None,
    }
}

fn openai_non_stream_content(data: &Value) -> Option<&str> {
    data.get("choices")?
        .as_array()?
        .first()?
        .get("message")?
        .get("content")?
        .as_str()
}

fn usage_from_openai(data: &Value) -> Option<ChatUsage> {
    let raw = data.get("usage")?.as_object()?;
    let mut usage = ChatUsage::default();
    usage.prompt_tokens = nonneg_u64(raw.get("prompt_tokens"));
    usage.completion_tokens = nonneg_u64(raw.get("completion_tokens"));
    usage.total_tokens = nonneg_u64(raw.get("total_tokens"));
    if usage.prompt_tokens.is_none()
        && usage.completion_tokens.is_none()
        && usage.total_tokens.is_none()
    {
        None
    } else {
        Some(usage)
    }
}

fn cohere_usage_from(raw: &Value) -> Option<ChatUsage> {
    let object = raw.as_object()?;
    let token_source = match object.get("tokens") {
        Some(value) if value.is_object() => value,
        _ => match object.get("billed_units") {
            Some(value) if value.is_object() => value,
            _ => raw,
        },
    };
    let mut usage = ChatUsage::default();
    usage.prompt_tokens = nonneg_u64(token_source.get("input_tokens"));
    usage.completion_tokens = nonneg_u64(token_source.get("output_tokens"));
    if let (Some(prompt), Some(completion)) = (usage.prompt_tokens, usage.completion_tokens) {
        usage.total_tokens = Some(prompt.saturating_add(completion));
    }
    if usage.prompt_tokens.is_none() && usage.completion_tokens.is_none() {
        None
    } else {
        Some(usage)
    }
}

fn cohere_error_message(data: &Value) -> Option<String> {
    if let Some(message) = data.get("message").and_then(Value::as_str).filter(|m| !m.is_empty()) {
        return Some(message.to_string());
    }
    if let Some(message) = data.get("error").and_then(Value::as_str).filter(|m| !m.is_empty()) {
        return Some(message.to_string());
    }
    data.get("error")
        .and_then(|error| error.get("message"))
        .and_then(Value::as_str)
        .filter(|m| !m.is_empty())
        .map(str::to_string)
}

fn cohere_non_stream_content(data: &Value) -> String {
    let mut text = String::new();
    if let Some(parts) = data
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(Value::as_array)
    {
        for part in parts {
            if let Some(chunk) = part.get("text").and_then(Value::as_str) {
                text.push_str(chunk);
            }
        }
    }
    text
}

fn ollama_usage_from(data: &Value) -> Option<ChatUsage> {
    let prompt = nonneg_u64(data.get("prompt_eval_count"));
    let completion = nonneg_u64(data.get("eval_count"));
    if prompt.is_none() && completion.is_none() {
        return None;
    }
    Some(ChatUsage {
        prompt_tokens: prompt,
        completion_tokens: completion,
        total_tokens: Some(prompt.unwrap_or(0).saturating_add(completion.unwrap_or(0))),
    })
}

fn is_ollama_model_missing(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("try pulling")
        || (lower.contains("model") && lower.contains("not found"))
}

fn missing_ollama_model(model: &str) -> AppError {
    AppError::new(
        ErrorKind::MissingModel,
        format!("Ollama does not have the model \"{model}\"."),
    )
    .with_hint(format!("Install it first: ollama pull {model}"))
    .with_provider("Ollama")
}

// ---------------------------------------------------------------------------
// OpenAI-compatible adapters
// ---------------------------------------------------------------------------

async fn openai_compatible_chat(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    request: &ChatRequest,
    api_key: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<ChatUsage, AppError> {
    let label = meta.message_label;
    let effective_key: Option<&str> = if meta.local {
        None
    } else if meta.requires_key {
        Some(require_present_key(meta, api_key)?)
    } else {
        api_key.filter(|key| !key.trim().is_empty())
    };

    let base = effective_base(meta, request.base_url.as_deref())?;
    let url = join_url(&base, "chat/completions");

    let messages: Vec<Value> = request
        .messages
        .iter()
        .map(|message| json!({ "role": message.role.as_api_role(), "content": &message.content }))
        .collect();
    let mut body = json!({
        "model": &request.model,
        "messages": messages,
        "stream": true,
    });
    if meta.include_stream_options && !is_custom(meta) {
        if let Some(object) = body.as_object_mut() {
            object.insert("stream_options".to_string(), json!({ "include_usage": true }));
        }
    }

    let mut builder = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "text/event-stream")
        .body(body.to_string());
    if let Some(key) = effective_key {
        builder = builder.header(reqwest::header::AUTHORIZATION, bearer_value(key)?);
    }

    let response = match send_request(client, label, &url, builder, cancel).await {
        Ok(response) => response,
        Err(error) => return Err(map_local_send_error(meta, &base, error)),
    };

    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, effective_key).await);
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();

    if content_type.contains("application/json") && !content_type.contains("text/event-stream") {
        let data = read_json_response(
            response,
            label,
            cancel,
            &format!("{label} connection was interrupted while reading the response."),
        )
        .await?;
        if let Some(message) = event_error(&data) {
            return Err(reported_error(label, &message, effective_key));
        }
        if let Some(content) = openai_non_stream_content(&data) {
            if !content.is_empty() {
                on_delta(content);
            }
        }
        return Ok(usage_from_openai(&data).unwrap_or_default());
    }

    let mut usage = ChatUsage::default();
    for_each_sse(response, label, cancel, |event| {
        let data = event.data.trim();
        if data.is_empty() {
            return Ok(true);
        }
        if data == "[DONE]" {
            return Ok(false);
        }

        let parsed: Value = serde_json::from_str(data).map_err(|_| {
            AppError::new(
                ErrorKind::Stream,
                format!("{label} sent a streamed event keyhush could not read."),
            )
            .with_provider(label)
        })?;

        if let Some(message) = event_error(&parsed) {
            return Err(reported_error(label, &message, effective_key));
        }
        if let Some(next_usage) = usage_from_openai(&parsed) {
            usage.merge(next_usage);
        }

        let choices = parsed
            .get("choices")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let Some(first) = choices.first() else {
            return Ok(true);
        };

        if let Some(message) = first
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(Value::as_str)
            .filter(|message| !message.is_empty())
        {
            return Err(reported_error(label, message, effective_key));
        }

        if let Some(text) = first
            .get("delta")
            .and_then(|delta| delta.get("content"))
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
        {
            on_delta(text);
        }
        Ok(true)
    })
    .await?;

    Ok(usage)
}

async fn openai_compatible_list_models(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    api_key: Option<&str>,
    base_url: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<ModelInfo>, AppError> {
    let label = meta.message_label;
    let public_catalog = matches!(&meta.models_parse, ModelsParse::OpenRouter);

    let listing_key: Option<&str> = if public_catalog || meta.local {
        None
    } else if meta.requires_key {
        Some(require_present_key(meta, api_key)?)
    } else {
        api_key.filter(|key| !key.trim().is_empty())
    };

    let base = effective_base(meta, base_url)?;
    let url = if public_catalog {
        join_url(&base, "models?endpoints=/api/v1/chat/completions")
    } else {
        match meta.models_url {
            Some(path) if path.starts_with("http://") || path.starts_with("https://") => {
                path.to_string()
            }
            Some(path) => join_url(&base, path),
            None => join_url(&base, "models"),
        }
    };

    let mut builder = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/json");
    if let Some(key) = listing_key {
        builder = builder.header(reqwest::header::AUTHORIZATION, bearer_value(key)?);
    }

    let response = match send_request(client, label, &url, builder, cancel).await {
        Ok(response) => response,
        Err(error) => return Err(map_local_send_error(meta, &base, error)),
    };

    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, listing_key).await);
    }

    let data = read_json_response(response, label, cancel, &interrupted_models_message(label)).await?;
    if matches!(&meta.models_parse, ModelsParse::OpenRouter) {
        parse_openrouter_models(&data)
    } else if matches!(&meta.models_parse, ModelsParse::Fireworks) {
        parse_fireworks_models(&data)
    } else if matches!(&meta.models_parse, ModelsParse::Qwen) {
        parse_qwen_models(&data)
    } else {
        parse_openai_style_models(&data, meta.allow_array, meta.filter_non_chat)
    }
}

// ---------------------------------------------------------------------------
// Anthropic
// ---------------------------------------------------------------------------

async fn anthropic_chat(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    request: &ChatRequest,
    api_key: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<ChatUsage, AppError> {
    let label = meta.message_label;
    let key = require_present_key(meta, api_key)?;
    let base = effective_base(meta, request.base_url.as_deref())?;
    let url = join_url(&base, "/v1/messages");

    let messages: Vec<Value> = request
        .messages
        .iter()
        .map(|message| json!({ "role": message.role.as_api_role(), "content": &message.content }))
        .collect();
    let body = json!({
        "model": &request.model,
        "max_tokens": ANTHROPIC_MAX_TOKENS,
        "messages": messages,
        "stream": true,
    });

    let builder = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header("x-api-key", header_value(key)?)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .header(reqwest::header::ACCEPT, "text/event-stream")
        .body(body.to_string());

    let response = send_request(client, label, &url, builder, cancel).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, Some(key)).await);
    }

    let mut usage = ChatUsage::default();
    for_each_sse(response, label, cancel, |event| {
        let data = event.data.trim();
        if data.is_empty() {
            return Ok(true);
        }
        let parsed: Value = serde_json::from_str(data).map_err(|_| {
            AppError::new(
                ErrorKind::Stream,
                "Anthropic sent a streamed event keyhush could not read.",
            )
            .with_provider(label)
        })?;

        let event_type = parsed.get("type").and_then(Value::as_str).unwrap_or("");
        if event_type == "error" || parsed.get("error").map(|e| !e.is_null()).unwrap_or(false) {
            let message = parsed
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(Value::as_str)
                .or_else(|| parsed.get("message").and_then(Value::as_str))
                .unwrap_or("Unknown error");
            return Err(reported_error(label, message, Some(key)));
        }

        if event_type == "message_start" {
            let input = parsed
                .pointer("/message/usage/input_tokens")
                .and_then(|value| nonneg_u64(Some(value)));
            if let Some(input) = input {
                usage.merge(ChatUsage {
                    prompt_tokens: Some(input),
                    ..ChatUsage::default()
                });
            }
        }

        if event_type == "message_delta" {
            let output = parsed
                .pointer("/usage/output_tokens")
                .and_then(|value| nonneg_u64(Some(value)));
            if let Some(output) = output {
                usage.merge(ChatUsage {
                    completion_tokens: Some(output),
                    ..ChatUsage::default()
                });
            }
        }

        if event_type == "content_block_delta" {
            let is_text_delta = parsed
                .get("delta")
                .and_then(|delta| delta.get("type"))
                .and_then(Value::as_str)
                == Some("text_delta");
            if is_text_delta {
                if let Some(text) = parsed
                    .get("delta")
                    .and_then(|delta| delta.get("text"))
                    .and_then(Value::as_str)
                    .filter(|text| !text.is_empty())
                {
                    on_delta(text);
                }
            }
        }

        if event_type == "message_stop" {
            return Ok(false);
        }
        Ok(true)
    })
    .await?;

    Ok(usage)
}

async fn anthropic_list_models(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    api_key: Option<&str>,
    base_url: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<ModelInfo>, AppError> {
    let label = meta.message_label;
    let key = require_present_key(meta, api_key)?;
    let base = effective_base(meta, base_url)?;
    let url = join_url(&base, "/v1/models?limit=1000");
    let builder = client
        .get(&url)
        .header("x-api-key", header_value(key)?)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .header(reqwest::header::ACCEPT, "application/json");

    let response = send_request(client, label, &url, builder, cancel).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, Some(key)).await);
    }
    let data = read_json_response(response, label, cancel, &interrupted_models_message(label)).await?;
    parse_anthropic_models(&data)
}

// ---------------------------------------------------------------------------
// Google Gemini
// ---------------------------------------------------------------------------

const GEMINI_PATH_SEGMENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

async fn gemini_chat(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    request: &ChatRequest,
    api_key: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<ChatUsage, AppError> {
    let label = meta.message_label;
    let key = require_present_key(meta, api_key)?;
    let base = effective_base(meta, request.base_url.as_deref())?;
    let model_id = request.model.trim().trim_start_matches("models/");
    let encoded_model: String =
        percent_encoding::utf8_percent_encode(model_id, GEMINI_PATH_SEGMENT).to_string();
    let url = format!(
        "{}?alt=sse",
        join_url(
            &base,
            &format!("models/{encoded_model}:streamGenerateContent")
        )
    );

    let contents: Vec<Value> = request
        .messages
        .iter()
        .map(|message| {
            let role = match message.role {
                ChatRole::Assistant => "model",
                ChatRole::User => "user",
            };
            json!({
                "role": role,
                "parts": [{ "text": &message.content }],
            })
        })
        .collect();
    let body = json!({ "contents": contents });

    let builder = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "text/event-stream")
        .header("x-goog-api-key", header_value(key)?)
        .body(body.to_string());

    let response = send_request(client, label, &url, builder, cancel).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, Some(key)).await);
    }

    let mut usage = ChatUsage::default();
    for_each_sse(response, label, cancel, |event| {
        let data = event.data.trim();
        if data.is_empty() {
            return Ok(true);
        }
        if data == "[DONE]" {
            return Ok(false);
        }
        let parsed: Value = serde_json::from_str(data).map_err(|_| {
            AppError::new(
                ErrorKind::Stream,
                "Gemini sent a streamed event keyhush could not read.",
            )
            .with_provider(label)
        })?;

        let error_message = parsed
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(Value::as_str)
            .or_else(|| parsed.get("error").and_then(Value::as_str))
            .filter(|message| !message.is_empty());
        if let Some(message) = error_message {
            return Err(reported_error(label, message, Some(key)));
        }

        if let Some(meta_usage) = parsed.get("usageMetadata") {
            let next = ChatUsage {
                prompt_tokens: nonneg_u64(meta_usage.get("promptTokenCount")),
                completion_tokens: nonneg_u64(meta_usage.get("candidatesTokenCount")),
                total_tokens: nonneg_u64(meta_usage.get("totalTokenCount")),
            };
            if next.prompt_tokens.is_some()
                || next.completion_tokens.is_some()
                || next.total_tokens.is_some()
            {
                usage.merge(next);
            }
        }

        if let Some(reason) = parsed
            .pointer("/promptFeedback/blockReason")
            .and_then(Value::as_str)
        {
            return Err(AppError::new(
                ErrorKind::BadRequest,
                format!("Gemini blocked the prompt ({reason})."),
            )
            .with_hint("Try rephrasing your message.")
            .with_provider(label));
        }

        if let Some(parts) = parsed
            .get("candidates")
            .and_then(Value::as_array)
            .and_then(|candidates| candidates.first())
            .and_then(|candidate| candidate.get("content"))
            .and_then(|content| content.get("parts"))
            .and_then(Value::as_array)
        {
            for part in parts {
                if part.get("thought").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        on_delta(text);
                    }
                }
            }
        }
        Ok(true)
    })
    .await?;

    Ok(usage)
}

async fn gemini_list_models(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    api_key: Option<&str>,
    base_url: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<ModelInfo>, AppError> {
    let label = meta.message_label;
    let key = require_present_key(meta, api_key)?;
    let base = effective_base(meta, base_url)?;
    let url = join_url(&base, "models?pageSize=1000");
    let builder = client
        .get(&url)
        .header("x-goog-api-key", header_value(key)?)
        .header(reqwest::header::ACCEPT, "application/json");

    let response = send_request(client, label, &url, builder, cancel).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, Some(key)).await);
    }
    let data = read_json_response(response, label, cancel, &interrupted_models_message(label)).await?;
    parse_gemini_models(&data)
}

// ---------------------------------------------------------------------------
// Cohere
// ---------------------------------------------------------------------------

async fn cohere_chat(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    request: &ChatRequest,
    api_key: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<ChatUsage, AppError> {
    let label = meta.message_label;
    let key = require_present_key(meta, api_key)?;
    let base = effective_base(meta, request.base_url.as_deref())?;
    let url = join_url(&base, "v2/chat");

    let messages: Vec<Value> = request
        .messages
        .iter()
        .map(|message| json!({ "role": message.role.as_api_role(), "content": &message.content }))
        .collect();
    let body = json!({
        "model": &request.model,
        "messages": messages,
        "stream": true,
    });

    let builder = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "text/event-stream")
        .header(reqwest::header::AUTHORIZATION, bearer_value(key)?)
        .body(body.to_string());

    let response = send_request(client, label, &url, builder, cancel).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, Some(key)).await);
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();

    if content_type.contains("application/json") && !content_type.contains("text/event-stream") {
        let data = read_json_response(
            response,
            label,
            cancel,
            &format!("{label} connection was interrupted while reading the response."),
        )
        .await?;
        if let Some(message) = cohere_error_message(&data) {
            return Err(reported_error(label, &message, Some(key)));
        }
        let content = cohere_non_stream_content(&data);
        if !content.is_empty() {
            on_delta(&content);
        }
        return Ok(data
            .get("usage")
            .and_then(cohere_usage_from)
            .unwrap_or_default());
    }

    let mut usage = ChatUsage::default();
    for_each_sse(response, label, cancel, |event| {
        let data = event.data.trim();
        if data.is_empty() {
            return Ok(true);
        }
        if data == "[DONE]" {
            return Ok(false);
        }
        let parsed: Value = serde_json::from_str(data).map_err(|_| {
            AppError::new(
                ErrorKind::Stream,
                "Cohere sent a streamed event keyhush could not read.",
            )
            .with_provider(label)
        })?;

        let event_type = parsed
            .get("type")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .unwrap_or(event.event.as_str());
        if event_type == "error" || parsed.get("error").map(|e| !e.is_null()).unwrap_or(false) {
            let message = cohere_error_message(&parsed).unwrap_or_else(|| "Unknown error".to_string());
            return Err(reported_error(label, &message, Some(key)));
        }

        if event_type == "content-delta" {
            if let Some(text) = parsed
                .pointer("/delta/message/content/text")
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
            {
                on_delta(text);
            }
        }

        if event_type == "message-end" {
            if let Some(next_usage) = parsed.get("delta").and_then(|delta| delta.get("usage")).and_then(cohere_usage_from) {
                usage.merge(next_usage);
            }
            return Ok(false);
        }
        Ok(true)
    })
    .await?;

    Ok(usage)
}

async fn cohere_list_models(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    api_key: Option<&str>,
    base_url: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<ModelInfo>, AppError> {
    let label = meta.message_label;
    let key = require_present_key(meta, api_key)?;
    let base = effective_base(meta, base_url)?;
    let url = join_url(&base, "v1/models?page_size=100&endpoint=chat");
    let builder = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::AUTHORIZATION, bearer_value(key)?);

    let response = send_request(client, label, &url, builder, cancel).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, Some(key)).await);
    }
    let data = read_json_response(response, label, cancel, &interrupted_models_message(label)).await?;
    parse_cohere_models(&data)
}

// ---------------------------------------------------------------------------
// Ollama
// ---------------------------------------------------------------------------

async fn ollama_chat(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    request: &ChatRequest,
    cancel: &mut watch::Receiver<bool>,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<ChatUsage, AppError> {
    let label = meta.message_label;
    let base = effective_base(meta, request.base_url.as_deref())?;
    let url = join_url(&base, "/api/chat");

    let messages: Vec<Value> = request
        .messages
        .iter()
        .map(|message| json!({ "role": message.role.as_api_role(), "content": &message.content }))
        .collect();
    let body = json!({
        "model": &request.model,
        "messages": messages,
        "stream": true,
    });

    // No Authorization header is ever sent to Ollama.
    let builder = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "application/x-ndjson")
        .body(body.to_string());

    let response = match send_request(client, label, &url, builder, cancel).await {
        Ok(response) => response,
        Err(error) => return Err(map_local_send_error(meta, &base, error)),
    };

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let error = http_error_from_response(label, status, response, None).await;
        if status == 404
            || error.message.to_ascii_lowercase().contains("try pulling")
            || (error.message.to_ascii_lowercase().contains("model")
                && error.message.to_ascii_lowercase().contains("not found"))
        {
            return Err(missing_ollama_model(&request.model));
        }
        return Err(error);
    }

    let model = request.model.clone();
    let mut usage = ChatUsage::default();
    for_each_line(response, label, cancel, |line| {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Ok(true);
        }
        let parsed: Value = serde_json::from_str(trimmed).map_err(|_| {
            AppError::new(
                ErrorKind::Stream,
                "Ollama sent a streamed line keyhush could not read.",
            )
            .with_provider(label)
        })?;

        if let Some(error_text) = parsed.get("error").and_then(Value::as_str).filter(|text| !text.is_empty()) {
            if is_ollama_model_missing(error_text) {
                return Err(missing_ollama_model(&model));
            }
            return Err(reported_error(label, error_text, None));
        }

        if let Some(text) = parsed
            .pointer("/message/content")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
        {
            on_delta(text);
        }

        if parsed.get("done").and_then(Value::as_bool) == Some(true) {
            if let Some(next_usage) = ollama_usage_from(&parsed) {
                usage.merge(next_usage);
            }
            return Ok(false);
        }
        Ok(true)
    })
    .await?;

    Ok(usage)
}

async fn ollama_list_models(
    client: &reqwest::Client,
    meta: &ProviderMeta,
    base_url: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<ModelInfo>, AppError> {
    let label = meta.message_label;
    let base = effective_base(meta, base_url)?;
    let url = join_url(&base, "/api/tags");
    let builder = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/json");

    let response = match send_request(client, label, &url, builder, cancel).await {
        Ok(response) => response,
        Err(error) => return Err(map_local_send_error(meta, &base, error)),
    };
    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(http_error_from_response(label, status, response, None).await);
    }
    let data = read_json_response(response, label, cancel, &interrupted_models_message(label)).await?;
    parse_ollama_tags(&data)
}

// ---------------------------------------------------------------------------
// Model list parsers (mirroring src/providers/*.ts)
// ---------------------------------------------------------------------------

fn non_chat_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[/_.-])(?:embed(?:ding|dings|qa)?|rerank(?:er)?|moderation|whisper|tts|transcribe|transcription|speech|audio|image|images|imagine|video|voice|dall-e|flux|sdxl|stable-diffusion|clip|bge|ocr|guard|safety)(?:$|[/_.-])")
            .expect("valid non-chat model regex")
    })
}

fn gemini_non_chat_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:embedding|aqa|imagen|veo|lyria|tts|native-audio|live|robotics|-image(?:-|$)|image-preview)")
            .expect("valid Gemini non-chat regex")
    })
}

fn model_list_format_error(label: &str) -> AppError {
    AppError::new(
        ErrorKind::Stream,
        format!("{label} returned a model list in an unexpected format."),
    )
    .with_provider(label)
}

fn add_model(models: &mut Vec<ModelInfo>, seen: &mut HashSet<String>, model: ModelInfo) -> bool {
    if seen.insert(model.id.clone()) {
        models.push(model);
        true
    } else {
        false
    }
}

/// Parse `{ data: [{ id }] }` (or a bare array when `allow_array` is true).
pub fn parse_openai_style_models(
    json: &Value,
    allow_array: bool,
    filter_non_chat: bool,
) -> Result<Vec<ModelInfo>, AppError> {
    let list = if let Some(list) = json.get("data").and_then(Value::as_array) {
        Some(list)
    } else if allow_array && json.is_array() {
        json.as_array()
    } else {
        None
    };
    let Some(list) = list else {
        return Err(AppError::new(
            ErrorKind::Stream,
            "The endpoint returned a model list in an unexpected format.",
        ));
    };

    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let Some(id) = trimmed_string(entry.get("id")) else {
            continue;
        };
        if filter_non_chat && non_chat_regex().is_match(&id) {
            continue;
        }
        if entry
            .get("capabilities")
            .and_then(|capabilities| capabilities.get("completion_chat"))
            .and_then(Value::as_bool)
            == Some(false)
        {
            continue;
        }
        let label = first_label_in_map(entry, &["name", "display_name", "title"]);
        add_model(
            &mut models,
            &mut seen,
            ModelInfo {
                id,
                label,
                free: None,
            },
        );
    }
    Ok(models)
}

/// Parse OpenRouter's public model catalog.
pub fn parse_openrouter_models(json: &Value) -> Result<Vec<ModelInfo>, AppError> {
    let Some(list) = json.get("data").and_then(Value::as_array) else {
        return Err(model_list_format_error("OpenRouter"));
    };
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let Some(id) = trimmed_string(entry.get("id")) else {
            continue;
        };
        if seen.contains(&id) {
            continue;
        }
        seen.insert(id.clone());

        let mut free = id.ends_with(":free");
        if let Some(pricing) = entry.get("pricing").and_then(Value::as_object) {
            let prompt = pricing.get("prompt").and_then(number_f64);
            let completion = pricing.get("completion").and_then(number_f64);
            let request = match pricing.get("request") {
                None | Some(Value::Null) => Some(0.0),
                Some(value) => number_f64(value),
            };
            free = matches!((prompt, completion, request), (Some(p), Some(c), Some(r)) if p == 0.0 && c == 0.0 && r == 0.0);
        }
        let label = trimmed_string(entry.get("name"));
        models.push(ModelInfo {
            id,
            label,
            free: Some(free),
        });
    }
    Ok(models)
}

/// Parse Fireworks AI's Gateway model list (`models[]` or `data[]`).
pub fn parse_fireworks_models(json: &Value) -> Result<Vec<ModelInfo>, AppError> {
    let list = json
        .get("models")
        .and_then(Value::as_array)
        .or_else(|| json.get("data").and_then(Value::as_array));
    let Some(list) = list else {
        return Err(model_list_format_error("Fireworks AI"));
    };
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        if entry.get("supportsServerless").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        let raw_id = trimmed_string(entry.get("name")).or_else(|| trimmed_string(entry.get("id")));
        let Some(id) = raw_id else {
            continue;
        };
        if seen.contains(&id) || non_chat_regex().is_match(&id) {
            continue;
        }
        seen.insert(id.clone());
        let label = trimmed_string(entry.get("displayName"));
        models.push(ModelInfo {
            id,
            label,
            free: None,
        });
    }
    Ok(models)
}

/// Parse Alibaba Qwen / DashScope's model list (`output.models[]` or `data[]`).
pub fn parse_qwen_models(json: &Value) -> Result<Vec<ModelInfo>, AppError> {
    if !json.is_object() {
        return Err(model_list_format_error("Alibaba Qwen"));
    }
    let list = json
        .pointer("/output/models")
        .and_then(Value::as_array)
        .or_else(|| json.get("data").and_then(Value::as_array));
    let Some(list) = list else {
        return Err(model_list_format_error("Alibaba Qwen"));
    };
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let raw_id = trimmed_string(entry.get("model")).or_else(|| trimmed_string(entry.get("id")));
        let Some(id) = raw_id else {
            continue;
        };
        if seen.contains(&id) || non_chat_regex().is_match(&id) {
            continue;
        }
        if let Some(modalities) = entry
            .get("inference_metadata")
            .and_then(|metadata| metadata.get("response_modality"))
            .and_then(Value::as_array)
        {
            if !modalities.is_empty()
                && !modalities
                    .iter()
                    .any(|item| item.as_str().map(|s| s.eq_ignore_ascii_case("text")).unwrap_or(false))
            {
                continue;
            }
        }
        seen.insert(id.clone());
        let label = first_label_in_map(entry, &["name", "display_name"]);
        models.push(ModelInfo {
            id,
            label,
            free: None,
        });
    }
    Ok(models)
}

/// Parse Anthropic's `GET /v1/models` list.
pub fn parse_anthropic_models(json: &Value) -> Result<Vec<ModelInfo>, AppError> {
    let Some(list) = json.get("data").and_then(Value::as_array) else {
        return Err(model_list_format_error("Anthropic"));
    };
    let mut models = Vec::new();
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        if entry.get("lifecycle").and_then(Value::as_str) == Some("retired") {
            continue;
        }
        let Some(id) = trimmed_string(entry.get("id")) else {
            continue;
        };
        let label = trimmed_string(entry.get("display_name"));
        models.push(ModelInfo {
            id,
            label,
            free: None,
        });
    }
    Ok(models)
}

/// Parse Gemini's `models[]` list, keeping chat-capable models.
pub fn parse_gemini_models(json: &Value) -> Result<Vec<ModelInfo>, AppError> {
    let Some(list) = json.get("models").and_then(Value::as_array) else {
        return Err(model_list_format_error("Gemini"));
    };
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let Some(name) = entry.get("name").and_then(Value::as_str) else {
            continue;
        };
        if let Some(methods) = entry.get("supportedGenerationMethods").and_then(Value::as_array) {
            if !methods
                .iter()
                .any(|method| method.as_str() == Some("generateContent"))
            {
                continue;
            }
        }
        let id = name.trim().strip_prefix("models/").unwrap_or(name.trim()).to_string();
        if id.is_empty() || gemini_non_chat_regex().is_match(&id) || seen.contains(&id) {
            continue;
        }
        seen.insert(id.clone());
        let label = trimmed_string(entry.get("displayName"));
        models.push(ModelInfo {
            id,
            label,
            free: None,
        });
    }
    Ok(models)
}

/// Parse Cohere's `GET /v1/models?endpoint=chat` list.
pub fn parse_cohere_models(json: &Value) -> Result<Vec<ModelInfo>, AppError> {
    let Some(list) = json.get("models").and_then(Value::as_array) else {
        return Err(model_list_format_error("Cohere"));
    };
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        if entry.get("is_deprecated").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let endpoints: Vec<&str> = entry
            .get("endpoints")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        let default_endpoints: Vec<&str> = entry
            .get("default_endpoints")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        let has_endpoint_info = !endpoints.is_empty() || !default_endpoints.is_empty();
        let chat_capable = endpoints.contains(&"chat")
            || default_endpoints.contains(&"chat")
            || endpoints.is_empty();
        if has_endpoint_info && !chat_capable {
            continue;
        }
        let Some(id) = trimmed_string(entry.get("name")) else {
            continue;
        };
        if seen.contains(&id) {
            continue;
        }
        seen.insert(id.clone());
        models.push(ModelInfo {
            id,
            label: None,
            free: None,
        });
    }
    Ok(models)
}

/// Parse Ollama's `GET /api/tags` list.
pub fn parse_ollama_tags(json: &Value) -> Result<Vec<ModelInfo>, AppError> {
    let Some(list) = json.get("models").and_then(Value::as_array) else {
        return Err(model_list_format_error("Ollama"));
    };
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let Some(id) = trimmed_string(entry.get("name")).or_else(|| trimmed_string(entry.get("model"))) else {
            continue;
        };
        if seen.contains(&id) {
            continue;
        }
        seen.insert(id.clone());
        models.push(ModelInfo {
            id,
            label: None,
            free: None,
        });
    }
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use wiremock::matchers::{header, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn pid(name: &str) -> ProviderId {
        ProviderId::parse(name).expect("known provider id")
    }

    fn client() -> reqwest::Client {
        crate::http::build_client().expect("test http client")
    }

    fn cancel_channel() -> (watch::Sender<bool>, watch::Receiver<bool>) {
        watch::channel(false)
    }

    fn unused_local_url() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind unused port");
        let addr = listener.local_addr().expect("local addr");
        drop(listener);
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn openai_compatible_streams_sse_with_bearer_and_usage() {
        let server = MockServer::start().await;
        let sse = concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\" world\"}}],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":4,\"total_tokens\":7}}\n\n",
            "data: [DONE]\n\n"
        );
        Mock::given(method("POST"))
            .and(path("/chat/completions"))
            .and(header("authorization", "Bearer sk-test-12345678"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(sse, "text/event-stream"),
            )
            .expect(1)
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("custom"),
            model: "my-model".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(server.uri()),
        };
        let (tx, mut rx) = cancel_channel();
        let mut output = String::new();
        let mut on_delta = |text: &str| output.push_str(text);
        let usage = chat_stream(&client(), &req, Some("sk-test-12345678"), &mut rx, &mut on_delta)
            .await
            .expect("chat stream");
        drop(tx);

        assert_eq!(output, "Hello world");
        assert_eq!(usage.prompt_tokens, Some(3));
        assert_eq!(usage.completion_tokens, Some(4));
        assert_eq!(usage.total_tokens, Some(7));

        let requests = server.received_requests().await.expect("received");
        let body: Value = serde_json::from_slice(&requests[0].body).expect("json body");
        assert_eq!(body["model"], "my-model");
        assert_eq!(body["stream"].as_bool(), Some(true));
        assert!(body.get("stream_options").is_none());
    }

    #[tokio::test]
    async fn openai_compatible_accepts_non_stream_json() {
        let server = MockServer::start().await;
        let body = r#"{"choices":[{"message":{"content":"Hi there"}}],"usage":{"prompt_tokens":2,"completion_tokens":2,"total_tokens":4}}"#;
        Mock::given(method("POST"))
            .and(path("/chat/completions"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(body, "application/json"),
            )
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("custom"),
            model: "my-model".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(server.uri()),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut output = String::new();
        let mut on_delta = |text: &str| output.push_str(text);
        let usage = chat_stream(&client(), &req, None, &mut rx, &mut on_delta)
            .await
            .expect("chat stream");
        assert_eq!(output, "Hi there");
        assert_eq!(usage.total_tokens, Some(4));

        let requests = server.received_requests().await.expect("received");
        assert!(requests[0].headers.get("authorization").is_none());
    }

    #[tokio::test]
    async fn local_provider_never_sends_authorization() {
        let server = MockServer::start().await;
        let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"Local\"}}]}\n\ndata: [DONE]\n\n";
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(sse, "text/event-stream"),
            )
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("lmstudio"),
            model: "local-model".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(format!("{}/v1", server.uri())),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut output = String::new();
        let mut on_delta = |text: &str| output.push_str(text);
        chat_stream(&client(), &req, Some("should-not-be-sent"), &mut rx, &mut on_delta)
            .await
            .expect("chat stream");
        assert_eq!(output, "Local");

        let requests = server.received_requests().await.expect("received");
        assert!(requests[0].headers.get("authorization").is_none());
    }

    #[tokio::test]
    async fn server_errors_map_to_auth_and_rate_limit() {
        let client = client();
        for (status, body, expected) in [
            (401u16, r#"{"error":{"message":"Incorrect API key provided"}}"#, ErrorKind::Auth),
            (429u16, r#"{"error":{"message":"Rate limit reached"}}"#, ErrorKind::RateLimit),
            (500u16, r#"{"error":{"message":"Server broke"}}"#, ErrorKind::Server),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/chat/completions"))
                .respond_with(
                    ResponseTemplate::new(status)
                        .set_body_raw(body, "application/json"),
                )
                .mount(&server)
                .await;
            let req = ChatRequest {
                provider: pid("custom"),
                model: "my-model".to_string(),
                messages: vec![ChatMessage {
                    role: ChatRole::User,
                    content: "Hi".to_string(),
                }],
                base_url: Some(server.uri()),
            };
            let (_tx, mut rx) = cancel_channel();
            let mut on_delta = |_: &str| {};
            let error = chat_stream(&client, &req, Some("sk-test-12345678"), &mut rx, &mut on_delta)
                .await
                .expect_err("should fail");
            assert_eq!(error.kind, expected, "status {status}: {}", error.message);
        }
    }

    #[tokio::test]
    async fn stop_cancels_request_while_waiting_for_headers() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/chat/completions"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw("data: [DONE]\n\n", "text/event-stream")
                    .set_delay(Duration::from_secs(3)),
            )
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("custom"),
            model: "my-model".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(server.uri()),
        };
        let (tx, mut rx) = cancel_channel();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let _ = tx.send(true);
        });
        let mut on_delta = |_: &str| {};
        let error = chat_stream(&client(), &req, None, &mut rx, &mut on_delta)
            .await
            .expect_err("should be cancelled");
        assert_eq!(error.kind, ErrorKind::Aborted);
    }

    #[tokio::test]
    async fn missing_key_fails_before_any_request() {
        let req = ChatRequest {
            provider: pid("groq"),
            model: "openai/gpt-oss-120b".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: None,
        };
        let (_tx, mut rx) = cancel_channel();
        let mut on_delta = |_: &str| {};
        let error = chat_stream(&client(), &req, None, &mut rx, &mut on_delta)
            .await
            .expect_err("missing key");
        assert_eq!(error.kind, ErrorKind::Auth);
        assert!(error.message.contains("No API key found for Groq."));
    }

    #[tokio::test]
    async fn custom_without_base_url_is_bad_request() {
        let req = ChatRequest {
            provider: pid("custom"),
            model: "my-model".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: None,
        };
        let (_tx, mut rx) = cancel_channel();
        let mut on_delta = |_: &str| {};
        let error = chat_stream(&client(), &req, None, &mut rx, &mut on_delta)
            .await
            .expect_err("missing base");
        assert_eq!(error.kind, ErrorKind::BadRequest);
    }

    #[tokio::test]
    async fn anthropic_streams_text_deltas_and_sends_headers() {
        let server = MockServer::start().await;
        let sse = concat!(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":5}}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Hi\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"!\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":3}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        );
        Mock::given(method("POST"))
            .and(path("/v1/messages"))
            .and(header("x-api-key", "sk-ant-test-12345678"))
            .and(header("anthropic-version", ANTHROPIC_VERSION))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(sse, "text/event-stream"),
            )
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("anthropic"),
            model: "claude-haiku-5-5".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(server.uri()),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut output = String::new();
        let mut on_delta = |text: &str| output.push_str(text);
        let usage = chat_stream(&client(), &req, Some("sk-ant-test-12345678"), &mut rx, &mut on_delta)
            .await
            .expect("anthropic");
        assert_eq!(output, "Hi!");
        assert_eq!(usage.prompt_tokens, Some(5));
        assert_eq!(usage.completion_tokens, Some(3));
        assert_eq!(usage.total_tokens, Some(8));
    }

    #[tokio::test]
    async fn gemini_streams_text_and_skips_thought_parts() {
        let server = MockServer::start().await;
        let sse = concat!(
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"thinking\",\"thought\":true},{\"text\":\"Hello\"}]}}]}\n\n",
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\" Gemini\"}]}}],\"usageMetadata\":{\"promptTokenCount\":4,\"candidatesTokenCount\":2,\"totalTokenCount\":6}}\n\n"
        );
        Mock::given(method("POST"))
            .and(path("/models/gemini-3.5-flash-lite:streamGenerateContent"))
            .and(query_param("alt", "sse"))
            .and(header("x-goog-api-key", "AIza-test-1234567890"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(sse, "text/event-stream"),
            )
            .expect(1)
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("gemini"),
            model: "models/gemini-3.5-flash-lite".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(server.uri()),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut output = String::new();
        let mut on_delta = |text: &str| output.push_str(text);
        let usage = chat_stream(&client(), &req, Some("AIza-test-1234567890"), &mut rx, &mut on_delta)
            .await
            .expect("gemini");
        assert_eq!(output, "Hello Gemini");
        assert_eq!(usage.total_tokens, Some(6));

        let requests = server.received_requests().await.expect("received");
        let body: Value = serde_json::from_slice(&requests[0].body).expect("json body");
        assert_eq!(body["contents"][0]["role"].as_str(), Some("user"));
        assert!(requests[0].url.query().unwrap_or("").contains("alt=sse"));
    }

    #[tokio::test]
    async fn cohere_streams_content_deltas_and_usage() {
        let server = MockServer::start().await;
        let sse = concat!(
            "data: {\"type\":\"content-delta\",\"delta\":{\"message\":{\"content\":{\"text\":\"Hey\"}}}}\n\n",
            "data: {\"type\":\"content-delta\",\"delta\":{\"message\":{\"content\":{\"text\":\" there\"}}}}\n\n",
            "data: {\"type\":\"message-end\",\"delta\":{\"usage\":{\"tokens\":{\"input_tokens\":6,\"output_tokens\":2}}}}\n\n"
        );
        Mock::given(method("POST"))
            .and(path("/v2/chat"))
            .and(header("authorization", "Bearer co-test-12345678"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(sse, "text/event-stream"),
            )
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("cohere"),
            model: "command-a-plus-05-2026".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(server.uri()),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut output = String::new();
        let mut on_delta = |text: &str| output.push_str(text);
        let usage = chat_stream(&client(), &req, Some("co-test-12345678"), &mut rx, &mut on_delta)
            .await
            .expect("cohere");
        assert_eq!(output, "Hey there");
        assert_eq!(usage.total_tokens, Some(8));
    }

    #[tokio::test]
    async fn ollama_streams_ndjson_without_authorization() {
        let server = MockServer::start().await;
        let ndjson = concat!(
            "{\"message\":{\"role\":\"assistant\",\"content\":\"Local \"},\"done\":false}\n",
            "{\"message\":{\"role\":\"assistant\",\"content\":\"reply\"},\"done\":false}\n",
            "{\"done\":true,\"prompt_eval_count\":2,\"eval_count\":3}\n"
        );
        Mock::given(method("POST"))
            .and(path("/api/chat"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(ndjson, "application/x-ndjson"),
            )
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("ollama"),
            model: "gemma4".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(server.uri()),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut output = String::new();
        let mut on_delta = |text: &str| output.push_str(text);
        let usage = chat_stream(&client(), &req, Some("ignored"), &mut rx, &mut on_delta)
            .await
            .expect("ollama");
        assert_eq!(output, "Local reply");
        assert_eq!(usage.total_tokens, Some(5));

        let requests = server.received_requests().await.expect("received");
        assert!(requests[0].headers.get("authorization").is_none());
    }

    #[tokio::test]
    async fn ollama_offline_maps_to_not_running() {
        let base = unused_local_url();
        let req = ChatRequest {
            provider: pid("ollama"),
            model: "gemma4".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(base),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut on_delta = |_: &str| {};
        let error = chat_stream(&client(), &req, None, &mut rx, &mut on_delta)
            .await
            .expect_err("offline");
        assert_eq!(error.kind, ErrorKind::NotRunning);
        assert!(error.message.contains("Ollama is not running"));
    }

    #[tokio::test]
    async fn ollama_404_maps_to_missing_model() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/chat"))
            .respond_with(
                ResponseTemplate::new(404)
                    .set_body_raw(r#"{"error":"model 'nope' not found, try pulling it first"}"#, "application/json"),
            )
            .mount(&server)
            .await;

        let req = ChatRequest {
            provider: pid("ollama"),
            model: "nope".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(server.uri()),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut on_delta = |_: &str| {};
        let error = chat_stream(&client(), &req, None, &mut rx, &mut on_delta)
            .await
            .expect_err("missing model");
        assert_eq!(error.kind, ErrorKind::MissingModel);
        assert!(error.message.contains("nope"));
        assert!(error.hint.unwrap_or_default().contains("ollama pull nope"));
    }

    #[tokio::test]
    async fn lmstudio_offline_maps_to_not_running() {
        let base = format!("{}/v1", unused_local_url());
        let req = ChatRequest {
            provider: pid("lmstudio"),
            model: "local".to_string(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Hi".to_string(),
            }],
            base_url: Some(base),
        };
        let (_tx, mut rx) = cancel_channel();
        let mut on_delta = |_: &str| {};
        let error = chat_stream(&client(), &req, None, &mut rx, &mut on_delta)
            .await
            .expect_err("offline");
        assert_eq!(error.kind, ErrorKind::NotRunning);
        assert!(error.message.contains("LM Studio is not running"));
    }

    #[tokio::test]
    async fn openrouter_catalog_is_public_and_marks_free_models() {
        let server = MockServer::start().await;
        let body = r#"{
            "data": [
                {"id":"z-ai/glm-5.3:free","name":"GLM Free","pricing":{"prompt":"0","completion":"0"}},
                {"id":"paid/model","name":"Paid","pricing":{"prompt":"0.000001","completion":"0.000002","request":"0"}},
                {"id":"zero/router","pricing":{"prompt":0,"completion":0,"request":0}}
            ]
        }"#;
        Mock::given(method("GET"))
            .and(path("/models"))
            .and(query_param("endpoints", "/api/v1/chat/completions"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(body, "application/json"),
            )
            .mount(&server)
            .await;

        let (_tx, mut rx) = cancel_channel();
        let models = list_models(
            &client(),
            pid("openrouter"),
            Some("sk-or-secret-12345678"),
            Some(&server.uri()),
            &mut rx,
        )
        .await
        .expect("openrouter models");
        assert_eq!(models.len(), 3);
        assert_eq!(models[0].free, Some(true));
        assert_eq!(models[1].free, Some(false));
        assert_eq!(models[2].free, Some(true));
        assert_eq!(models[0].label.as_deref(), Some("GLM Free"));

        let requests = server.received_requests().await.expect("received");
        assert!(requests[0].headers.get("authorization").is_none());
    }

    #[tokio::test]
    async fn custom_model_list_sends_optional_bearer_and_uses_models_path() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/models"))
            .and(header("authorization", "Bearer custom-key-12345678"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(r#"{"data":[{"id":"model-a"},{"id":"model-b","name":"Model B"}]}"#, "application/json"),
            )
            .mount(&server)
            .await;

        let (_tx, mut rx) = cancel_channel();
        let base = format!("{}/v1", server.uri());
        let models = list_models(
            &client(),
            pid("custom"),
            Some("custom-key-12345678"),
            Some(&base),
            &mut rx,
        )
        .await
        .expect("custom models");
        assert_eq!(models.len(), 2);
        assert_eq!(models[1].label.as_deref(), Some("Model B"));
    }

    #[tokio::test]
    async fn anthropic_lists_models_and_skips_retired() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/models"))
            .and(header("x-api-key", "sk-ant-test-12345678"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(
                        r#"{"data":[{"id":"claude-a","display_name":"Claude A"},{"id":"claude-old","lifecycle":"retired"}]}"#,
                        "application/json",
                    ),
            )
            .mount(&server)
            .await;
        let (_tx, mut rx) = cancel_channel();
        let models = list_models(
            &client(),
            pid("anthropic"),
            Some("sk-ant-test-12345678"),
            Some(&server.uri()),
            &mut rx,
        )
        .await
        .expect("anthropic models");
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "claude-a");
        assert_eq!(models[0].label.as_deref(), Some("Claude A"));
    }

    #[tokio::test]
    async fn gemini_lists_models_and_filters_non_chat() {
        let server = MockServer::start().await;
        let body = r#"{"models":[
            {"name":"models/gemini-3.5-flash","displayName":"Gemini Flash","supportedGenerationMethods":["generateContent"]},
            {"name":"models/text-embedding-004","supportedGenerationMethods":["embedContent"]},
            {"name":"models/imagen-4","supportedGenerationMethods":["generateContent"]},
            {"name":"models/gemini-no-method"}
        ]}"#;
        Mock::given(method("GET"))
            .and(path("/models"))
            .and(header("x-goog-api-key", "AIza-test-1234567890"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(body, "application/json"),
            )
            .mount(&server)
            .await;
        let (_tx, mut rx) = cancel_channel();
        let models = list_models(
            &client(),
            pid("gemini"),
            Some("AIza-test-1234567890"),
            Some(&server.uri()),
            &mut rx,
        )
        .await
        .expect("gemini models");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["gemini-3.5-flash", "gemini-no-method"]);
    }

    #[tokio::test]
    async fn ollama_lists_tags() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/tags"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(r#"{"models":[{"name":"gemma4:latest"},{"model":"qwen4:latest"}]}"#, "application/json"),
            )
            .mount(&server)
            .await;
        let (_tx, mut rx) = cancel_channel();
        let models = list_models(&client(), pid("ollama"), None, Some(&server.uri()), &mut rx)
            .await
            .expect("ollama tags");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["gemma4:latest", "qwen4:latest"]);
    }

    #[tokio::test]
    async fn ollama_offline_list_maps_to_not_running() {
        let base = unused_local_url();
        let (_tx, mut rx) = cancel_channel();
        let error = list_models(&client(), pid("ollama"), None, Some(&base), &mut rx)
            .await
            .expect_err("offline");
        assert_eq!(error.kind, ErrorKind::NotRunning);
    }

    #[test]
    fn openai_style_parser_filters_non_chat_dedupes_and_requires_data() {
        let json = serde_json::json!({
            "data": [
                {"id": "chat-model", "name": "Chat Model"},
                {"id": "chat-model", "name": "Duplicate"},
                {"id": "text-embedding-3-small"},
                {"id": "no-chat", "capabilities": {"completion_chat": false}},
                {"id": "  spaced-id  "},
                {"id": 42}
            ]
        });
        let models = parse_openai_style_models(&json, false, true).expect("parsed");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["chat-model", "spaced-id"]);
        assert_eq!(models[0].label.as_deref(), Some("Chat Model"));

        assert!(parse_openai_style_models(&serde_json::json!({"unexpected": []}), false, false).is_err());
        let array = serde_json::json!([{"id": "bare-array-model"}]);
        assert!(parse_openai_style_models(&array, false, false).is_err());
        let models = parse_openai_style_models(&array, true, false).expect("bare array");
        assert_eq!(models[0].id, "bare-array-model");
    }

    #[test]
    fn openrouter_free_requires_zero_prompt_completion_and_request() {
        let json = serde_json::json!({
            "data": [
                {"id": "a:free", "pricing": {"prompt": "0.0001", "completion": "0"}},
                {"id": "b", "pricing": {"prompt": "-1", "completion": "0"}},
                {"id": "c:free", "pricing": {"prompt": "0", "completion": "0", "request": "0.01"}},
                {"id": "d", "pricing": {"prompt": 0, "completion": 0}},
                {"id": "e:free"}
            ]
        });
        let models = parse_openrouter_models(&json).expect("parsed");
        let free: Vec<Option<bool>> = models.iter().map(|m| m.free).collect();
        assert_eq!(free, vec![Some(false), Some(false), Some(false), Some(true), Some(true)]);
    }

    #[test]
    fn fireworks_parser_filters_serverless_and_non_chat() {
        let json = serde_json::json!({
            "models": [
                {"name": "accounts/fireworks/models/glm-5p3-flash", "displayName": "GLM Flash", "supportsServerless": true},
                {"name": "accounts/fireworks/models/embed-model", "supportsServerless": true},
                {"name": "accounts/fireworks/models/private", "supportsServerless": false}
            ]
        });
        let models = parse_fireworks_models(&json).expect("parsed");
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "accounts/fireworks/models/glm-5p3-flash");
        assert_eq!(models[0].label.as_deref(), Some("GLM Flash"));
    }

    #[test]
    fn qwen_parser_reads_output_models_and_filters_non_text() {
        let json = serde_json::json!({
            "output": {"models": [
                {"model": "qwen4-max", "name": "Qwen Max"},
                {"model": "wan-video", "inference_metadata": {"response_modality": ["video"]}},
                {"model": "qwen-omni", "inference_metadata": {"response_modality": ["text", "image"]}},
                {"model": "text-embedding-v4"}
            ]}
        });
        let models = parse_qwen_models(&json).expect("parsed");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["qwen4-max", "qwen-omni"]);
        assert_eq!(models[0].label.as_deref(), Some("Qwen Max"));
    }

    #[test]
    fn cohere_parser_honours_endpoint_and_deprecation_rules() {
        let json = serde_json::json!({
            "models": [
                {"name": "command-a", "endpoints": ["chat", "embed"]},
                {"name": "embed-only", "endpoints": ["embed"]},
                {"name": "old", "is_deprecated": true, "endpoints": ["chat"]},
                {"name": "default-chat", "default_endpoints": ["chat"]},
                {"name": "no-endpoint-info"}
            ]
        });
        let models = parse_cohere_models(&json).expect("parsed");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["command-a", "default-chat", "no-endpoint-info"]);
    }

    #[test]
    fn gemini_parser_keeps_only_text_chat_models() {
        let json = serde_json::json!({
            "models": [
                {"name": "models/gemini-3.5-flash-lite", "displayName": "Flash Lite", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/text-embedding-004", "supportedGenerationMethods": ["embedContent"]},
                {"name": "models/embedding-001", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/imagen-4", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/gemini-3.5-flash"}
            ]
        });
        let models = parse_gemini_models(&json).expect("parsed");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["gemini-3.5-flash-lite", "gemini-3.5-flash"]);
    }

    #[test]
    fn ollama_parser_accepts_name_or_model_and_dedupes() {
        let json = serde_json::json!({
            "models": [
                {"name": "gemma4:latest"},
                {"model": "gemma4:latest"},
                {"name": "  qwen4:latest  "},
                {}
            ]
        });
        let models = parse_ollama_tags(&json).expect("parsed");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["gemma4:latest", "qwen4:latest"]);
    }
}
