//! Background workers for streaming chat and model listing.
//!
//! Each job runs on its own short-lived thread with a small Tokio runtime. The
//! UI never blocks on the network: it sends work in, polls [`WorkerEvent`]s from
//! a channel, and stops a job by setting the watch sender to `true` (or by
//! dropping it).

use std::sync::mpsc::Sender;
use std::sync::Arc;

use tokio::sync::watch;

use crate::catalog::ProviderId;
use crate::error::{AppError, ErrorKind};
use crate::http::build_client;
use crate::keys::{resolve_key_from_process_env, KeyStore};
use crate::providers::{self, ChatMessage, ChatRequest, ChatUsage, ModelInfo};

/// Events sent from worker threads back to the UI thread.
#[derive(Clone, Debug)]
pub enum WorkerEvent {
    /// A text fragment arrived for the assistant reply with this request id.
    ChatDelta { id: u64, text: String },
    /// The reply finished. All deltas were sent before this event.
    ChatDone { id: u64, usage: ChatUsage },
    /// The reply failed before finishing.
    ChatError { id: u64, error: AppError },
    /// A model list arrived for the provider with this request id.
    ModelsLoaded {
        id: u64,
        provider: ProviderId,
        models: Vec<ModelInfo>,
    },
    /// Listing models failed.
    ModelsError {
        id: u64,
        provider: ProviderId,
        error: AppError,
    },
}

/// Start one streaming chat request.
///
/// `base_url` is used only for Custom endpoints by the app. Tests use it to
/// point built-in adapters at a local mock server. The returned sender stops
/// the request when set to `true` or dropped.
pub fn spawn_chat(
    id: u64,
    provider: ProviderId,
    model: String,
    messages: Vec<ChatMessage>,
    base_url: Option<String>,
    store: Arc<dyn KeyStore>,
    events: Sender<WorkerEvent>,
) -> watch::Sender<bool> {
    let (cancel_tx, cancel_rx) = watch::channel(false);
    let spawn_events = events.clone();

    let spawned = std::thread::Builder::new()
        .name(format!("keyhush-chat-{id}"))
        .spawn(move || {
            let runtime = match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(runtime) => runtime,
                Err(_) => {
                    let _ = events.send(WorkerEvent::ChatError {
                        id,
                        error: worker_start_error(),
                    });
                    return;
                }
            };

            runtime.block_on(run_chat(
                id,
                provider,
                model,
                messages,
                base_url,
                store,
                events,
                cancel_rx,
            ));
        });

    if spawned.is_err() {
        let _ = spawn_events.send(WorkerEvent::ChatError {
            id,
            error: worker_start_error(),
        });
    }

    cancel_tx
}

fn worker_start_error() -> AppError {
    AppError::new(ErrorKind::Network, "Could not start the network worker.")
        .with_hint("Restart keyhush and try again.")
}

#[allow(clippy::too_many_arguments)]
async fn run_chat(
    id: u64,
    provider: ProviderId,
    model: String,
    messages: Vec<ChatMessage>,
    base_url: Option<String>,
    store: Arc<dyn KeyStore>,
    events: Sender<WorkerEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let client = match build_client() {
        Ok(client) => client,
        Err(error) => {
            let _ = events.send(WorkerEvent::ChatError { id, error });
            return;
        }
    };

    let resolved = match resolve_key_from_process_env(provider, store.as_ref()) {
        Ok(key) => key,
        Err(error) => {
            let _ = events.send(WorkerEvent::ChatError { id, error });
            return;
        }
    };
    let api_key = resolved.as_ref().map(|key| key.value.as_str());

    let request = ChatRequest {
        provider,
        model,
        messages,
        base_url,
    };

    let mut on_delta = |text: &str| {
        let _ = events.send(WorkerEvent::ChatDelta {
            id,
            text: text.to_string(),
        });
    };

    let result = providers::chat_stream(&client, &request, api_key, &mut cancel_rx, &mut on_delta).await;

    match result {
        Ok(usage) => {
            let _ = events.send(WorkerEvent::ChatDone { id, usage });
        }
        Err(error) => {
            let _ = events.send(WorkerEvent::ChatError { id, error });
        }
    }
}

/// Start one model-list request for a provider.
///
/// `base_url` is used only for Custom endpoints by the app; tests use it to
/// point a provider at a local mock server. The returned sender stops the
/// request when set to `true` or dropped.
pub fn spawn_model_list(
    id: u64,
    provider: ProviderId,
    base_url: Option<String>,
    store: Arc<dyn KeyStore>,
    events: Sender<WorkerEvent>,
) -> watch::Sender<bool> {
    let (cancel_tx, cancel_rx) = watch::channel(false);
    let spawn_events = events.clone();

    let spawned = std::thread::Builder::new()
        .name(format!("keyhush-models-{id}"))
        .spawn(move || {
            let runtime = match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(runtime) => runtime,
                Err(_) => {
                    let _ = events.send(WorkerEvent::ModelsError {
                        id,
                        provider,
                        error: worker_start_error(),
                    });
                    return;
                }
            };

            runtime.block_on(run_model_list(
                id,
                provider,
                base_url,
                store,
                events,
                cancel_rx,
            ));
        });

    if spawned.is_err() {
        let _ = spawn_events.send(WorkerEvent::ModelsError {
            id,
            provider,
            error: worker_start_error(),
        });
    }

    cancel_tx
}

async fn run_model_list(
    id: u64,
    provider: ProviderId,
    base_url: Option<String>,
    store: Arc<dyn KeyStore>,
    events: Sender<WorkerEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let client = match build_client() {
        Ok(client) => client,
        Err(error) => {
            let _ = events.send(WorkerEvent::ModelsError {
                id,
                provider,
                error,
            });
            return;
        }
    };

    let resolved = match resolve_key_from_process_env(provider, store.as_ref()) {
        Ok(key) => key,
        Err(error) => {
            let _ = events.send(WorkerEvent::ModelsError {
                id,
                provider,
                error,
            });
            return;
        }
    };
    let api_key = resolved.as_ref().map(|key| key.value.as_str());

    let result = providers::list_models(
        &client,
        provider,
        api_key,
        base_url.as_deref(),
        &mut cancel_rx,
    )
    .await;

    match result {
        Ok(models) => {
            let _ = events.send(WorkerEvent::ModelsLoaded {
                id,
                provider,
                models,
            });
        }
        Err(error) => {
            let _ = events.send(WorkerEvent::ModelsError {
                id,
                provider,
                error,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::MemoryKeyStore;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn wait_for_event(
        rx: &mpsc::Receiver<WorkerEvent>,
        predicate: impl Fn(&WorkerEvent) -> bool,
    ) -> WorkerEvent {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "timed out waiting for worker event");
            if let Ok(event) = rx.recv_timeout(left) {
                if predicate(&event) {
                    return event;
                }
            }
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn chat_worker_streams_deltas_and_done() {
        let server = MockServer::start().await;
        let body = concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":2,\"total_tokens\":5}}\n\n",
            "data: [DONE]\n\n"
        );
        Mock::given(method("POST"))
            .and(path("/chat/completions"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "text/event-stream")
                    .set_body_string(body),
            )
            .mount(&server)
            .await;

        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::with_key(
            ProviderId::Groq,
            "test-key-12345678",
        ));
        let (tx, rx) = mpsc::channel();
        let cancel = spawn_chat(
            7,
            ProviderId::Groq,
            "test-model".to_string(),
            vec![ChatMessage {
                role: providers::ChatRole::User,
                content: "hi".to_string(),
            }],
            Some(server.uri()),
            store,
            tx,
        );

        let mut text = String::new();
        let done = loop {
            match wait_for_event(&rx, |_| true) {
                WorkerEvent::ChatDelta { id, text: delta } => {
                    assert_eq!(id, 7);
                    text.push_str(&delta);
                }
                WorkerEvent::ChatDone { id, usage } => {
                    assert_eq!(id, 7);
                    break usage;
                }
                WorkerEvent::ChatError { error, .. } => panic!("unexpected error: {error:?}"),
                _ => {}
            }
        };
        assert_eq!(text, "Hello");
        assert_eq!(done.total_tokens, Some(5));
        drop(cancel);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn chat_worker_reports_missing_key_without_network() {
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let (tx, rx) = mpsc::channel();
        let _cancel = spawn_chat(
            9,
            ProviderId::Groq,
            "test-model".to_string(),
            vec![ChatMessage {
                role: providers::ChatRole::User,
                content: "hi".to_string(),
            }],
            None,
            store,
            tx,
        );
        let event = wait_for_event(&rx, |event| matches!(event, WorkerEvent::ChatError { .. }));
        match event {
            WorkerEvent::ChatError { error, .. } => assert_eq!(error.kind, ErrorKind::Auth),
            _ => unreachable!(),
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn model_worker_lists_custom_endpoint_models() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/models"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/json")
                    .set_body_string(r#"{"data":[{"id":"model-a"},{"id":"model-b"}]}"#),
            )
            .mount(&server)
            .await;

        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let (tx, rx) = mpsc::channel();
        let _cancel = spawn_model_list(3, ProviderId::Custom, Some(server.uri()), store, tx);
        let event = wait_for_event(&rx, |event| matches!(event, WorkerEvent::ModelsLoaded { .. }));
        match event {
            WorkerEvent::ModelsLoaded { id, provider, models } => {
                assert_eq!(id, 3);
                assert_eq!(provider, ProviderId::Custom);
                assert_eq!(
                    models.into_iter().map(|model| model.id).collect::<Vec<_>>(),
                    vec!["model-a", "model-b"]
                );
            }
            _ => unreachable!(),
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn model_worker_reports_offline_ollama() {
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let (tx, rx) = mpsc::channel();
        let _cancel = spawn_model_list(
            4,
            ProviderId::Ollama,
            Some("http://127.0.0.1:9".to_string()),
            store,
            tx,
        );
        let event = wait_for_event(&rx, |event| matches!(event, WorkerEvent::ModelsError { .. }));
        match event {
            WorkerEvent::ModelsError { error, .. } => {
                assert_eq!(error.kind, ErrorKind::NotRunning);
            }
            _ => unreachable!(),
        }
    }
}
