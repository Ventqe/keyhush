//! Shared HTTP and stream parsing helpers for provider adapters.
//!
//! All provider requests go through `send_request`: redirects are blocked,
//! proxies are disabled, connection attempts time out, and errors never include
//! request headers or raw network text.

use crate::catalog::host_of;
use crate::error::{
    build_http_error, extract_error_detail, network_error, stream_error, AppError, ErrorKind,
};
use futures_util::StreamExt;
use std::time::Duration;
use tokio::sync::watch;

pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// Build the one HTTP client used for provider requests.
pub fn build_client() -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(CONNECT_TIMEOUT)
        .user_agent(format!("keyhush-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| {
            AppError::new(
                ErrorKind::Network,
                "Could not start the network client.",
            )
            .with_hint("Restart keyhush and try again.")
        })
}

/// Wait until the cancel flag becomes true, or until the sender is dropped.
pub async fn wait_cancel(cancel: &mut watch::Receiver<bool>) {
    if *cancel.borrow() {
        return;
    }
    loop {
        match cancel.changed().await {
            Ok(()) => {
                if *cancel.borrow() {
                    return;
                }
            }
            Err(_) => return,
        }
    }
}

/// Send a request with cancellation, a connection timeout and redirect blocking.
///
/// A 3xx response is turned into a `Redirect` error so an API key can never
/// follow a redirect to another host. Non-2xx responses are returned to the
/// caller, which reads the error body and builds a safe `AppError`.
pub async fn send_request(
    _client: &reqwest::Client,
    label: &str,
    url: &str,
    request: reqwest::RequestBuilder,
    cancel: &mut watch::Receiver<bool>,
) -> Result<reqwest::Response, AppError> {
    if *cancel.borrow() {
        return Err(AppError::aborted());
    }

    let send = request.send();
    tokio::pin!(send);
    let result = tokio::select! {
        biased;
        _ = wait_cancel(cancel) => return Err(AppError::aborted()),
        res = tokio::time::timeout(CONNECT_TIMEOUT, send.as_mut()) => res,
    };

    let response = match result {
        Ok(Ok(response)) => response,
        Ok(Err(error)) => {
            if *cancel.borrow() {
                return Err(AppError::aborted());
            }
            let host = host_of(url);
            if error.is_timeout() {
                return Err(network_error(label, &host, true));
            }
            return Err(network_error(label, &host, false));
        }
        Err(_) => {
            if *cancel.borrow() {
                return Err(AppError::aborted());
            }
            return Err(network_error(label, &host_of(url), true));
        }
    };

    if response.status().is_redirection() {
        // Dropping the response cancels the body. Never follow the Location.
        drop(response);
        return Err(AppError::new(
            ErrorKind::Redirect,
            format!(
                "{label} tried to redirect the request. keyhush blocked it so your key stayed on the selected host."
            ),
        )
        .with_hint("Use the final endpoint URL directly instead.")
        .with_provider(label));
    }

    Ok(response)
}

/// Read at most `limit` bytes of a response body as lossy UTF-8 text.
pub async fn read_text_limited(
    response: reqwest::Response,
    limit: usize,
) -> Result<String, AppError> {
    if limit == 0 {
        return Ok(String::new());
    }
    let mut stream = response.bytes_stream();
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| stream_error("The provider"))?;
        let remaining = limit.saturating_sub(bytes.len());
        if remaining == 0 {
            break;
        }
        let take = remaining.min(chunk.len());
        bytes.extend_from_slice(&chunk[..take]);
        if bytes.len() >= limit {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Read an error response and build a safe `AppError`. Never panics or leaks keys.
pub async fn http_error_from_response(
    label: &str,
    status: u16,
    response: reqwest::Response,
    secret: Option<&str>,
) -> AppError {
    let raw = read_text_limited(response, 64_000).await.unwrap_or_default();
    let detail = extract_error_detail(&raw, secret);
    build_http_error(label, status, &detail, secret)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SseEvent {
    pub event: String,
    pub data: String,
}

/// Incremental Server-Sent Events parser.
///
/// Handles chunks split at any byte (including inside a UTF-8 character),
/// CRLF and LF line endings, multi-line `data:` fields, comments, event names
/// and an optional final blank line.
#[derive(Default)]
pub struct SseParser {
    buffer: Vec<u8>,
    event_name: String,
    data_lines: Vec<String>,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        let mut events = Vec::new();
        self.buffer.extend_from_slice(chunk);
        loop {
            let Some(newline) = self.buffer.iter().position(|&byte| byte == b'\n') else {
                break;
            };
            let line: Vec<u8> = self.buffer.drain(..=newline).collect();
            let raw_line = &line[..line.len().saturating_sub(1)];
            if let Some(event) = self.handle_line(raw_line) {
                events.push(event);
            }
        }
        events
    }

    pub fn finish(&mut self) -> Vec<SseEvent> {
        let mut events = Vec::new();
        if !self.buffer.is_empty() {
            let remaining = std::mem::take(&mut self.buffer);
            for raw_line in remaining.split(|&byte| byte == b'\n') {
                if let Some(event) = self.handle_line(raw_line) {
                    events.push(event);
                }
            }
        }
        if let Some(event) = self.flush() {
            events.push(event);
        }
        events
    }

    fn handle_line(&mut self, raw_line: &[u8]) -> Option<SseEvent> {
        let line = if raw_line.ends_with(b"\r") {
            &raw_line[..raw_line.len() - 1]
        } else {
            raw_line
        };
        if line.is_empty() {
            return self.flush();
        }
        if line.starts_with(b":") {
            return None; // comment / keep-alive
        }

        let text = String::from_utf8_lossy(line);
        let (field, value) = match text.find(':') {
            Some(colon) => (&text[..colon], &text[colon + 1..]),
            None => (&text[..], ""),
        };
        let value = value.strip_prefix(' ').unwrap_or(value);
        if field == "data" {
            self.data_lines.push(value.to_string());
        } else if field == "event" {
            self.event_name = value.to_string();
        }
        None
    }

    fn flush(&mut self) -> Option<SseEvent> {
        if self.data_lines.is_empty() {
            self.event_name.clear();
            return None;
        }
        let event = SseEvent {
            event: if self.event_name.is_empty() {
                "message".to_string()
            } else {
                std::mem::take(&mut self.event_name)
            },
            data: self.data_lines.join("\n"),
        };
        self.data_lines.clear();
        Some(event)
    }
}

/// Incremental newline-delimited text parser (for Ollama NDJSON and plain lines).
#[derive(Default)]
pub struct LineParser {
    buffer: Vec<u8>,
}

impl LineParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        let mut lines = Vec::new();
        self.buffer.extend_from_slice(chunk);
        loop {
            let Some(newline) = self.buffer.iter().position(|&byte| byte == b'\n') else {
                break;
            };
            let mut line: Vec<u8> = self.buffer.drain(..=newline).collect();
            line.pop(); // remove '\n'
            if line.ends_with(b"\r") {
                line.pop();
            }
            lines.push(String::from_utf8_lossy(&line).into_owned());
        }
        lines
    }

    pub fn finish(&mut self) -> Vec<String> {
        if self.buffer.is_empty() {
            return Vec::new();
        }
        let mut line = std::mem::take(&mut self.buffer);
        if line.ends_with(b"\r") {
            line.pop();
        }
        vec![String::from_utf8_lossy(&line).into_owned()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorKind;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn sse_parses_basic_event_and_final_flush() {
        let mut parser = SseParser::new();
        let events = parser.push(b"data: hello\n\n");
        assert_eq!(
            events,
            vec![SseEvent {
                event: "message".to_string(),
                data: "hello".to_string()
            }]
        );
        assert!(parser.finish().is_empty());
    }

    #[test]
    fn sse_handles_split_chunks_utf8_crlf_and_multiline_data() {
        let mut parser = SseParser::new();
        let payload = "event: delta\r\ndata: h\u{e9}llo\r\ndata: world\r\n\r\n";
        let bytes = payload.as_bytes();
        // Split inside the multi-byte UTF-8 character and at awkward boundaries.
        let split_at = payload.find('\u{e9}').unwrap() + 1;
        let mut events = parser.push(&bytes[..split_at]);
        events.extend(parser.push(&bytes[split_at..split_at + 5]));
        events.extend(parser.push(&bytes[split_at + 5..]));
        assert_eq!(
            events,
            vec![SseEvent {
                event: "delta".to_string(),
                data: "h\u{e9}llo\nworld".to_string()
            }]
        );
    }

    #[test]
    fn sse_ignores_comments_and_handles_no_final_blank_line() {
        let mut parser = SseParser::new();
        let mut events = parser.push(b": keep-alive\n\ndata: one\n\ndata: two");
        assert_eq!(
            events,
            vec![SseEvent {
                event: "message".to_string(),
                data: "one".to_string()
            }]
        );
        events.extend(parser.finish());
        assert_eq!(
            events,
            vec![
                SseEvent {
                    event: "message".to_string(),
                    data: "one".to_string()
                },
                SseEvent {
                    event: "message".to_string(),
                    data: "two".to_string()
                }
            ]
        );
    }

    #[test]
    fn sse_handles_field_without_colon_and_leading_space() {
        let mut parser = SseParser::new();
        let events = parser.push(b"event: ping\ndata:  two spaces\ndata\ndata:\n\n");
        assert_eq!(
            events,
            vec![SseEvent {
                event: "ping".to_string(),
                data: " two spaces\n\n".to_string()
            }]
        );
    }

    #[test]
    fn line_parser_handles_split_chunks_crlf_and_trailing_line() {
        let mut parser = LineParser::new();
        let mut lines = parser.push("{\"a\":1}\r\n{\"b\":".as_bytes());
        assert_eq!(lines, vec!["{\"a\":1}".to_string()]);
        lines = parser.push("2}\n{\"c\":3}".as_bytes());
        assert_eq!(lines, vec!["{\"b\":2}".to_string()]);
        lines = parser.finish();
        assert_eq!(lines, vec!["{\"c\":3}".to_string()]);
        assert!(parser.finish().is_empty());
    }

    #[test]
    fn line_parser_handles_multibyte_split() {
        let mut parser = LineParser::new();
        let text = "h\u{e9}llo\n";
        let bytes = text.as_bytes();
        let split = text.find('\u{e9}').unwrap() + 1;
        assert!(parser.push(&bytes[..split]).is_empty());
        assert_eq!(parser.push(&bytes[split..]), vec!["h\u{e9}llo".to_string()]);
    }

    #[tokio::test]
    async fn send_request_blocks_redirects() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/redirect"))
            .respond_with(
                ResponseTemplate::new(302).insert_header("Location", "https://example.com/"),
            )
            .mount(&server)
            .await;
        let client = build_client().unwrap();
        let url = format!("{}/redirect", server.uri());
        let (_tx, mut rx) = watch::channel(false);
        let err = send_request(&client, "Test", &url, client.get(&url), &mut rx)
            .await
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Redirect);
        assert_eq!(err.provider.as_deref(), Some("Test"));
        assert!(err.message.contains("tried to redirect"));
    }

    #[tokio::test]
    async fn send_request_returns_aborted_when_already_cancelled() {
        let client = build_client().unwrap();
        let (_tx, mut rx) = watch::channel(true);
        let err = send_request(
            &client,
            "Test",
            "http://127.0.0.1:1/never",
            client.get("http://127.0.0.1:1/never"),
            &mut rx,
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Aborted);
    }

    #[tokio::test]
    async fn read_text_limited_stops_at_limit() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/text"))
            .respond_with(ResponseTemplate::new(200).set_body_string("hello world"))
            .mount(&server)
            .await;
        let client = build_client().unwrap();
        let url = format!("{}/text", server.uri());
        let (_tx, mut rx) = watch::channel(false);
        let response = send_request(&client, "Test", &url, client.get(&url), &mut rx)
            .await
            .unwrap();
        assert_eq!(read_text_limited(response, 5).await.unwrap(), "hello");
    }

    #[tokio::test]
    async fn http_error_from_response_redacts_and_classifies() {
        let server = MockServer::start().await;
        let secret = format!("{}{}", "sk-", "1234567890abcdef4f2a");
        let body = format!(r#"{{"error":{{"message":"Invalid API key: {secret}"}}}}"#);
        Mock::given(method("GET"))
            .and(path("/bad"))
            .respond_with(
                ResponseTemplate::new(401)
                    .insert_header("content-type", "application/json")
                    .set_body_string(body),
            )
            .mount(&server)
            .await;
        let client = build_client().unwrap();
        let url = format!("{}/bad", server.uri());
        let (_tx, mut rx) = watch::channel(false);
        let response = send_request(&client, "Test", &url, client.get(&url), &mut rx)
            .await
            .unwrap();
        let err = http_error_from_response("Test", 401, response, Some(&secret)).await;
        assert_eq!(err.kind, ErrorKind::Auth);
        assert_eq!(err.status, Some(401));
        assert!(!err.message.contains(&secret));
        assert!(err.message.contains("sk-...4f2a"));
    }
}
