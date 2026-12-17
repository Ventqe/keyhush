//! The keyhush desktop window: chat, settings, key management and model picker.
//!
//! All network work runs on worker threads (see `worker.rs`). This module only
//! reads events, updates state and paints the egui interface. API keys are
//! never stored in this state: only their status (saved, from an environment
//! variable, missing, ...) is kept.

use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use eframe::egui::{
    self, Align, Align2, Color32, CornerRadius, FontFamily, FontId, Frame, Layout, Margin, Order,
    Response, RichText, ScrollArea, Sense, Stroke, StrokeKind, TextEdit, TextureHandle,
    TextureOptions, Ui, Vec2,
};
use tokio::sync::watch;

use crate::catalog::{
    self, ProviderId, ProviderMeta, LOCAL_PROVIDER_IDS, MORE_CLOUD_PROVIDER_IDS,
    POPULAR_PROVIDER_IDS,
};
use crate::config::{self, Config, ConfigPaths};
use crate::error::{AppError, ErrorKind};
use crate::keys::{self, KeySource, KeyStore, OsKeyStore};
use crate::markdown::{self, Block, Inline};
use crate::providers::{ChatMessage, ChatRole, ChatUsage, ModelInfo};
use crate::theme;
use crate::worker::{self, WorkerEvent};

const MAX_CHAT_WIDTH: f32 = 860.0;
const SETTINGS_WIDTH: f32 = 420.0;
const TOAST_DURATION: Duration = Duration::from_millis(2200);

const SUGGESTION_ONE: &str = "Explain race conditions like I'm five";
const SUGGESTION_TWO: &str = "Write a short poem about privacy";

fn key_store_label() -> &'static str {
    if cfg!(target_os = "windows") {
        "Windows Credential Manager"
    } else {
        "OS keychain"
    }
}

#[derive(Clone, Debug)]
enum KeyStatus {
    NotNeeded,
    Optional,
    Missing,
    Saved,
    FromEnv(String),
    Error(AppError),
}

#[derive(Clone, Debug)]
enum DisplayMessage {
    User {
        text: String,
    },
    Assistant {
        text: String,
        model: String,
        provider: ProviderId,
        streaming: bool,
        usage: Option<ChatUsage>,
    },
    Error {
        error: AppError,
        show_settings: bool,
    },
    Notice {
        title: Option<String>,
        text: String,
        hint: Option<String>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FeedbackKind {
    Ok,
    Error,
}

#[derive(Clone, Debug)]
struct Feedback {
    kind: FeedbackKind,
    text: String,
}

impl Feedback {
    fn ok(text: impl Into<String>) -> Self {
        Self {
            kind: FeedbackKind::Ok,
            text: text.into(),
        }
    }

    fn error(text: impl Into<String>) -> Self {
        Self {
            kind: FeedbackKind::Error,
            text: text.into(),
        }
    }
}

struct ActiveChat {
    id: u64,
    cancel: watch::Sender<bool>,
    user_text: String,
}

struct ActiveModels {
    id: u64,
    cancel: watch::Sender<bool>,
    provider: ProviderId,
}

#[derive(Clone)]
struct Toast {
    text: String,
    at: Instant,
}

/// Main application state.
pub struct KeyhushApp {
    store: Arc<dyn KeyStore>,
    config: Config,
    config_paths: Option<ConfigPaths>,
    config_error: Option<AppError>,
    events_tx: Sender<WorkerEvent>,
    events_rx: Receiver<WorkerEvent>,
    next_id: u64,
    active_chat: Option<ActiveChat>,
    active_models: Option<ActiveModels>,
    history: Vec<ChatMessage>,
    display: Vec<DisplayMessage>,
    input: String,
    focus_input: bool,
    settings_open: bool,
    key_status: HashMap<ProviderId, KeyStatus>,
    key_input: String,
    key_feedback: Option<Feedback>,
    custom_url_input: String,
    custom_feedback: Option<Feedback>,
    model_input: String,
    model_feedback: Option<Feedback>,
    model_filter: String,
    openrouter_free_only: bool,
    models: Vec<ModelInfo>,
    models_loading: bool,
    models_error: Option<AppError>,
    mascot: Option<TextureHandle>,
    toast: Option<Toast>,
}

impl KeyhushApp {
    /// Build the app from an eframe creation context.
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        theme::apply_theme(&cc.egui_ctx);
        let mascot = load_mascot(&cc.egui_ctx);
        Self::build(
            Arc::new(OsKeyStore),
            mascot,
            config::resolve_config_paths(),
        )
    }

    fn build(
        store: Arc<dyn KeyStore>,
        mascot: Option<TextureHandle>,
        paths_result: Result<ConfigPaths, AppError>,
    ) -> Self {
        let mut config = Config::default_config();
        let mut config_paths = None;
        let mut config_error = None;
        let mut first_run = false;

        match paths_result {
            Ok(paths) => {
                match config::load_config(&paths) {
                    Ok(Some(loaded)) => {
                        config = loaded;
                    }
                    Ok(None) => {
                        first_run = true;
                    }
                    Err(error) => {
                        config_error = Some(error);
                        first_run = true;
                    }
                }
                config_paths = Some(paths);
            }
            Err(error) => {
                config_error = Some(error);
                first_run = true;
            }
        }

        let (events_tx, events_rx) = mpsc::channel();
        let provider = config.provider;
        let open_on_start = first_run || config_error.is_some();
        let mut app = Self {
            store,
            config,
            config_paths,
            config_error,
            events_tx,
            events_rx,
            next_id: 1,
            active_chat: None,
            active_models: None,
            history: Vec::new(),
            display: Vec::new(),
            input: String::new(),
            focus_input: false,
            settings_open: open_on_start,
            key_status: HashMap::new(),
            key_input: String::new(),
            key_feedback: None,
            custom_url_input: String::new(),
            custom_feedback: None,
            model_input: String::new(),
            model_feedback: None,
            model_filter: String::new(),
            openrouter_free_only: true,
            models: Vec::new(),
            models_loading: false,
            models_error: None,
            mascot,
            toast: None,
        };

        app.custom_url_input = app.config.custom_base_url.clone().unwrap_or_default();
        app.model_input = app.config.active_model().unwrap_or_default();
        app.refresh_key_status(provider);
        if let Some(error) = app.config_error.clone() {
            app.display.push(DisplayMessage::Error {
                error,
                show_settings: true,
            });
        }
        app.maybe_fetch_models();
        app
    }

    // ------------------------------------------------------------------
    // State changes
    // ------------------------------------------------------------------

    fn next_request_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    fn refresh_key_status(&mut self, provider: ProviderId) {
        let status = match keys::resolve_key_from_process_env(provider, self.store.as_ref()) {
            Ok(Some(resolved)) => match resolved.source {
                KeySource::Env(name) => KeyStatus::FromEnv(name),
                KeySource::Keychain => KeyStatus::Saved,
            },
            Ok(None) => {
                let meta = provider.meta();
                if meta.local {
                    KeyStatus::NotNeeded
                } else if meta.key_optional {
                    KeyStatus::Optional
                } else {
                    KeyStatus::Missing
                }
            }
            Err(error) => KeyStatus::Error(error),
        };
        self.key_status.insert(provider, status);
    }

    fn commit_config(&mut self, next: Config) -> Result<(), AppError> {
        if let Some(error) = &self.config_error {
            return Err(error.clone());
        }
        let Some(paths) = &self.config_paths else {
            return Err(AppError::new(
                ErrorKind::Config,
                "The config folder is not available.",
            )
            .with_hint("Restart keyhush and try again."));
        };
        config::save_config(paths, &next)?;
        self.config = next;
        Ok(())
    }

    fn open_settings(&mut self) {
        self.settings_open = true;
        let provider = self.config.provider;
        self.refresh_key_status(provider);
        self.maybe_fetch_models();
    }

    fn cancel_models(&mut self) {
        if let Some(active) = self.active_models.take() {
            let _ = active.cancel.send(true);
        }
        self.models_loading = false;
    }

    fn models_eligible(&self, provider: ProviderId) -> bool {
        let meta = provider.meta();
        if meta.local {
            return true;
        }
        if provider == ProviderId::Custom {
            return self.config.custom_base_url.is_some();
        }
        if provider == ProviderId::Openrouter {
            return true;
        }
        if meta.requires_key {
            return matches!(
                self.key_status.get(&provider),
                Some(KeyStatus::Saved | KeyStatus::FromEnv(_))
            );
        }
        true
    }

    fn maybe_fetch_models(&mut self) {
        let provider = self.config.provider;
        if self
            .active_models
            .as_ref()
            .map(|active| active.provider == provider)
            .unwrap_or(false)
        {
            return;
        }
        if self.models_eligible(provider) {
            self.fetch_models();
        } else {
            self.cancel_models();
            self.models.clear();
            self.models_error = None;
        }
    }

    fn fetch_models(&mut self) {
        if let Some(active) = self.active_models.take() {
            let _ = active.cancel.send(true);
        }
        let provider = self.config.provider;
        if provider == ProviderId::Custom && self.config.custom_base_url.is_none() {
            self.models_loading = false;
            self.models.clear();
            self.models_error = None;
            return;
        }
        let id = self.next_request_id();
        let base_url = if provider == ProviderId::Custom {
            self.config.custom_base_url.clone()
        } else {
            None
        };
        let cancel = worker::spawn_model_list(
            id,
            provider,
            base_url,
            self.store.clone(),
            self.events_tx.clone(),
        );
        self.active_models = Some(ActiveModels {
            id,
            cancel,
            provider,
        });
        self.models_loading = true;
        self.models_error = None;
        
    }

    fn switch_provider(&mut self, provider: ProviderId) {
        if provider == self.config.provider {
            return;
        }
        if self.active_chat.is_some() {
            self.model_feedback =
                Some(Feedback::error("Stop the current reply before switching provider."));
            return;
        }
        let mut next = self.config.clone();
        next.set_provider(provider);
        match self.commit_config(next) {
            Ok(()) => {
                self.cancel_models();
                self.key_input.clear();
                self.key_feedback = None;
                self.model_feedback = None;
                self.custom_feedback = None;
                self.model_filter.clear();
                self.models.clear();
                self.models_error = None;
                self.model_input = self.config.active_model().unwrap_or_default();
                self.custom_url_input =
                    self.config.custom_base_url.clone().unwrap_or_default();
                self.refresh_key_status(provider);
                self.maybe_fetch_models();
                self.toast = Some(Toast {
                    text: format!(
                        "Switched to {}. History kept.",
                        provider.meta().label
                    ),
                    at: Instant::now(),
                });
            }
            Err(error) => {
                self.model_feedback = Some(Feedback::error(error.detail()));
            }
        }
    }

    fn set_model(&mut self, provider: ProviderId, model: &str) {
        if self.active_chat.is_some() {
            self.model_feedback =
                Some(Feedback::error("Stop the current reply before changing the model."));
            return;
        }
        let mut next = self.config.clone();
        if let Err(error) = next.set_model(provider, model) {
            self.model_feedback = Some(Feedback::error(error.detail()));
            return;
        }
        let chosen = next.model_for(provider).unwrap_or_default();
        match self.commit_config(next) {
            Ok(()) => {
                self.model_input = chosen.clone();
                self.model_feedback = Some(Feedback::ok(format!("Model set to {chosen}.")));
            }
            Err(error) => {
                self.model_feedback = Some(Feedback::error(error.detail()));
            }
        }
    }

    fn save_custom_url(&mut self) {
        if self.config.provider != ProviderId::Custom {
            return;
        }
        if self.active_chat.is_some() {
            self.custom_feedback =
                Some(Feedback::error("Stop the current reply before changing the endpoint."));
            return;
        }
        let mut next = self.config.clone();
        if let Err(error) = next.set_custom_base_url(Some(&self.custom_url_input)) {
            self.custom_feedback = Some(Feedback::error(error.detail()));
            return;
        }
        let normalized = next.custom_base_url.clone().unwrap_or_default();
        match self.commit_config(next) {
            Ok(()) => {
                self.custom_url_input = normalized.clone();
                self.custom_feedback = Some(Feedback::ok(format!(
                    "Endpoint saved: {normalized}"
                )));
                self.cancel_models();
                self.models.clear();
                self.models_error = None;
                self.model_feedback = None;
                self.maybe_fetch_models();
            }
            Err(error) => {
                self.custom_feedback = Some(Feedback::error(error.detail()));
            }
        }
    }

    fn save_key(&mut self) {
        let provider = self.config.provider;
        let meta = provider.meta();
        if !meta.requires_key && !meta.key_optional {
            return;
        }
        match self.store.set(provider, &self.key_input) {
            Ok(()) => {
                self.key_input.clear();
                self.key_feedback = Some(Feedback::ok(format!(
                    "Key saved in {}.",
                    key_store_label()
                )));
                self.refresh_key_status(provider);
                self.model_feedback = None;
                self.models_error = None;
                self.maybe_fetch_models();
            }
            Err(error) => {
                self.key_feedback = Some(Feedback::error(error.detail()));
            }
        }
    }

    fn remove_key(&mut self) {
        let provider = self.config.provider;
        let meta = provider.meta();
        if !meta.requires_key && !meta.key_optional {
            return;
        }
        match self.store.delete(provider) {
            Ok(removed) => {
                self.key_input.clear();
                self.key_feedback = Some(Feedback::ok(if removed {
                    format!("Key removed from {}.", key_store_label())
                } else {
                    format!("No saved key was found in {}.", key_store_label())
                }));
                self.refresh_key_status(provider);
                self.cancel_models();
                self.models.clear();
                self.models_error = None;
                self.model_feedback = None;
                self.maybe_fetch_models();
            }
            Err(error) => {
                self.key_feedback = Some(Feedback::error(error.detail()));
            }
        }
    }

    fn send_message(&mut self) {
        if self.active_chat.is_some() {
            return;
        }
        let prompt = self.input.trim().to_string();
        if prompt.is_empty() {
            return;
        }

        let provider = self.config.provider;
        let meta = provider.meta();

        if provider == ProviderId::Custom && self.config.custom_base_url.is_none() {
            self.display.push(DisplayMessage::Error {
                error: AppError::new(
                    ErrorKind::Config,
                    "No custom endpoint is configured yet.",
                )
                .with_hint("Open Settings and enter a custom base URL, then try again.")
                .with_provider("Custom endpoint"),
                show_settings: true,
            });
            self.open_settings();
            return;
        }

        let mut open_settings = false;
        if meta.requires_key {
            self.refresh_key_status(provider);
            match self.key_status.get(&provider) {
                Some(KeyStatus::Missing) => {
                    self.display.push(DisplayMessage::Error {
                        error: AppError::new(
                            ErrorKind::Auth,
                            format!("No API key found for {}.", meta.message_label),
                        )
                        .with_hint(format!(
                            "Open Settings and save a key for {}, then try again.",
                            meta.label
                        ))
                        .with_provider(meta.message_label),
                        show_settings: true,
                    });
                    open_settings = true;
                }
                Some(KeyStatus::Error(error)) => {
                    self.display.push(DisplayMessage::Error {
                        error: error.clone(),
                        show_settings: true,
                    });
                    open_settings = true;
                }
                _ => {}
            }
        }
        if open_settings {
            self.open_settings();
            return;
        }

        let model = match self.config.active_model() {
            Some(model) => model,
            None => {
                self.display.push(DisplayMessage::Error {
                    error: AppError::new(
                        ErrorKind::Config,
                        format!("No model is selected for {}.", meta.label),
                    )
                    .with_hint("Open Settings and pick a model, then try again.")
                    .with_provider(meta.message_label),
                    show_settings: true,
                });
                self.open_settings();
                return;
            }
        };

        let base_url = if provider == ProviderId::Custom {
            self.config.custom_base_url.clone()
        } else {
            None
        };

        let mut messages = self.history.clone();
        messages.push(ChatMessage {
            role: ChatRole::User,
            content: prompt.clone(),
        });

        let id = self.next_request_id();
        let cancel = worker::spawn_chat(
            id,
            provider,
            model.clone(),
            messages,
            base_url,
            self.store.clone(),
            self.events_tx.clone(),
        );

        self.active_chat = Some(ActiveChat {
            id,
            cancel,
            user_text: prompt.clone(),
        });
        self.display.push(DisplayMessage::User { text: prompt });
        self.display.push(DisplayMessage::Assistant {
            text: String::new(),
            model,
            provider,
            streaming: true,
            usage: None,
        });
        self.input.clear();
        self.focus_input = true;
        self.close_settings();
    }

    fn stop_chat(&mut self) {
        let Some(active) = self.active_chat.take() else {
            return;
        };
        let _ = active.cancel.send(true);
        if matches!(
            self.display.last(),
            Some(DisplayMessage::Assistant {
                streaming: true,
                ..
            })
        ) {
            self.display.pop();
        }
        self.display.push(DisplayMessage::Notice {
            title: Some("Stopped".to_string()),
            text: "Reply stopped. This turn was not added to history.".to_string(),
            hint: None,
        });
        self.focus_input = true;
    }

    fn new_chat(&mut self) {
        if let Some(active) = self.active_chat.take() {
            let _ = active.cancel.send(true);
        }
        self.history.clear();
        self.display.clear();
        self.input.clear();
        self.toast = None;
        self.close_settings();
        self.focus_input = true;
    }

    fn close_settings(&mut self) {
        self.settings_open = false;
        self.key_input.clear();
        self.key_feedback = None;
    }

    // ------------------------------------------------------------------
    // Worker events
    // ------------------------------------------------------------------

    fn poll_events(&mut self) {
        while let Ok(event) = self.events_rx.try_recv() {
            match event {
                WorkerEvent::ChatDelta { id, text } => {
                    if self.active_chat.as_ref().map(|active| active.id) == Some(id) {
                        if let Some(DisplayMessage::Assistant {
                            text: current,
                            streaming: true,
                            ..
                        }) = self.display.last_mut()
                        {
                            current.push_str(&text);
                        }
                    }
                }
                WorkerEvent::ChatDone { id, usage } => {
                    if self.active_chat.as_ref().map(|active| active.id) != Some(id) {
                        continue;
                    }
                    let Some(active) = self.active_chat.take() else {
                        continue;
                    };
                    let reply = match self.display.last_mut() {
                        Some(DisplayMessage::Assistant {
                            text,
                            streaming,
                            usage: shown_usage,
                            ..
                        }) => {
                            *streaming = false;
                            *shown_usage = Some(usage);
                            Some(text.clone())
                        }
                        _ => None,
                    };
                    let reply = reply.unwrap_or_default();
                    if reply.trim().is_empty() {
                        if matches!(self.display.last(), Some(DisplayMessage::Assistant { .. })) {
                            self.display.pop();
                        }
                        self.display.push(DisplayMessage::Error {
                            error: AppError::new(
                                ErrorKind::Empty,
                                "The provider returned an empty reply.",
                            )
                            .with_hint("Try again, or pick another model in Settings."),
                            show_settings: false,
                        });
                        continue;
                    }
                    self.history.push(ChatMessage {
                        role: ChatRole::User,
                        content: active.user_text,
                    });
                    self.history.push(ChatMessage {
                        role: ChatRole::Assistant,
                        content: reply,
                    });
                }
                WorkerEvent::ChatError { id, error } => {
                    if self.active_chat.as_ref().map(|active| active.id) != Some(id) {
                        continue;
                    }
                    let _active = self.active_chat.take();
                    if error.kind == ErrorKind::Aborted {
                        continue;
                    }
                    if matches!(
                        self.display.last(),
                        Some(DisplayMessage::Assistant {
                            streaming: true,
                            ..
                        })
                    ) {
                        self.display.pop();
                    }
                    let show_settings = matches!(
                        error.kind,
                        ErrorKind::Auth | ErrorKind::Config | ErrorKind::KeyStore
                    );
                    self.display.push(DisplayMessage::Error {
                        error,
                        show_settings,
                    });
                }
                WorkerEvent::ModelsLoaded {
                    id,
                    provider,
                    models,
                } => {
                    if self.active_models.as_ref().map(|active| (active.id, active.provider))
                        == Some((id, provider))
                    {
                        self.active_models = None;
                        self.models_loading = false;
                        self.models_error = None;
                        self.models = models;
                    }
                }
                WorkerEvent::ModelsError {
                    id,
                    provider,
                    error,
                } => {
                    if self.active_models.as_ref().map(|active| (active.id, active.provider))
                        == Some((id, provider))
                    {
                        self.active_models = None;
                        self.models_loading = false;
                        if error.kind == ErrorKind::Aborted {
                            continue;
                        }
                        self.models_error = Some(error);
                        self.models.clear();
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Rendering
    // ------------------------------------------------------------------

    fn render(&mut self, ui: &mut Ui) {
        self.poll_events();

        if ui.input(|i| i.modifiers.command && i.key_pressed(egui::Key::N)) {
            self.new_chat();
        }
        if self.settings_open && ui.input(|i| i.key_pressed(egui::Key::Escape)) {
            self.close_settings();
        }

        self.paint_background(ui);
        self.render_topbar(ui);
        self.render_statebar(ui);
        if self.settings_open {
            self.render_settings_panel(ui);
        }
        self.render_composer_panel(ui);
        self.render_messages_panel(ui);
        self.render_toast(ui.ctx());
    }

    fn paint_background(&self, ui: &Ui) {
        let rect = ui.max_rect();
        let painter = ui.painter().clone();
        painter.rect_filled(rect, 0.0, theme::INK);

        // Soft teal and gold glows, built from overlapping translucent circles.
        let center = egui::pos2(rect.center().x, rect.top() + 30.0);
        for step in (0..10).rev() {
            let radius = 130.0 + step as f32 * 82.0;
            let alpha = 3 + (9 - step) as u8 * 2;
            painter.circle_filled(
                center,
                radius,
                Color32::from_rgba_unmultiplied(43, 179, 163, alpha),
            );
        }
        let gold_center = egui::pos2(rect.right() - 110.0, rect.top() + 90.0);
        for step in (0..6).rev() {
            let radius = 70.0 + step as f32 * 64.0;
            let alpha = 2 + (5 - step) as u8 * 2;
            painter.circle_filled(
                gold_center,
                radius,
                Color32::from_rgba_unmultiplied(224, 176, 74, alpha),
            );
        }

        // Faint grid fading into the ink background.
        let grid = Color32::from_rgba_unmultiplied(159, 245, 230, 8);
        let step = 56.0;
        let grid_bottom = rect.top() + 380.0;
        let mut x = rect.left();
        while x < rect.right() {
            painter.line_segment(
                [egui::pos2(x, rect.top()), egui::pos2(x, grid_bottom)],
                Stroke::new(1.0, grid),
            );
            x += step;
        }
        let mut y = rect.top();
        while y < grid_bottom {
            painter.line_segment(
                [egui::pos2(rect.left(), y), egui::pos2(rect.right(), y)],
                Stroke::new(1.0, grid),
            );
            y += step;
        }
    }

    fn render_topbar(&mut self, ui: &mut Ui) {
        let mut toggle_settings = false;
        let mut new_chat = false;
        let settings_open = self.settings_open;

        egui::Panel::top("keyhush_topbar")
            .frame(
                Frame::new()
                    .fill(theme::TOPBAR_FILL)
                    .inner_margin(Margin::symmetric(18, 10)),
            )
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    self.mascot_widget(ui, 30.0, 10);
                    ui.add_space(2.0);
                    ui.label(
                        RichText::new("keyhush")
                            .size(21.0)
                            .color(theme::CREAM)
                            .strong(),
                    );
                    Frame::new()
                        .fill(Color32::from_rgba_unmultiplied(159, 245, 230, 14))
                        .stroke(Stroke::new(1.0, theme::LINE))
                        .corner_radius(CornerRadius::same(255))
                        .inner_margin(Margin::symmetric(9, 3))
                        .show(ui, |ui| {
                            ui.label(
                                RichText::new("NATIVE RUST")
                                    .font(FontId::new(9.5, FontFamily::Monospace))
                                    .color(theme::AQUA),
                            );
                        });

                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if styled_button(
                            ui,
                            "Settings",
                            PillKind::Active,
                            PillKind::Ghost,
                            true,
                            settings_open,
                            13.5,
                            14.0,
                            34.0,
                        )
                        .clicked()
                        {
                            toggle_settings = true;
                        }
                        if styled_button(
                            ui,
                            "New chat",
                            PillKind::Primary,
                            PillKind::Primary,
                            true,
                            false,
                            13.5,
                            14.0,
                            34.0,
                        )
                        .clicked()
                        {
                            new_chat = true;
                        }
                    });
                });
            });

        if new_chat {
            self.new_chat();
        }
        if toggle_settings {
            if self.settings_open {
                self.close_settings();
            } else {
                self.open_settings();
            }
        }
    }

    fn mascot_widget(&self, ui: &mut Ui, size: f32, rounded: u8) {
        Frame::new()
            .fill(theme::CREAM)
            .stroke(Stroke::new(1.5, theme::LINE_STRONG))
            .corner_radius(CornerRadius::same(rounded))
            .inner_margin(Margin::same(2))
            .show(ui, |ui| {
                if let Some(texture) = &self.mascot {
                    let image = egui::Image::from_texture(egui::load::SizedTexture::new(
                        texture.id(),
                        Vec2::splat(size),
                    ))
                    .fit_to_exact_size(Vec2::splat(size))
                    .corner_radius(CornerRadius::same(rounded.saturating_sub(2)));
                    ui.add(image);
                } else {
                    ui.allocate_exact_size(Vec2::splat(size), Sense::hover());
                }
            });
    }

    fn state_dot_color(&self, provider: ProviderId) -> Color32 {
        match self.key_status.get(&provider) {
            Some(KeyStatus::Missing) => theme::GOLD,
            Some(KeyStatus::Error(_)) => theme::ERROR,
            Some(KeyStatus::FromEnv(_)) | Some(KeyStatus::Saved) => theme::AQUA,
            _ => theme::TEAL,
        }
    }

    fn render_statebar(&mut self, ui: &mut Ui) {
        let provider = self.config.provider;
        let meta = catalog::provider(provider);
        let model = self
            .config
            .active_model()
            .unwrap_or_else(|| "no model".to_string());
        let dot_color = self.state_dot_color(provider);
        let provider_label = meta.label.to_string();
        let mut open_settings = false;

        egui::Panel::top("keyhush_statebar")
            .frame(
                Frame::new()
                    .fill(Color32::from_rgba_unmultiplied(20, 60, 63, 130))
                    .inner_margin(Margin::same(0)),
            )
            .show(ui, |ui| {
                let (rect, response) =
                    ui.allocate_exact_size(Vec2::new(ui.available_width(), 36.0), Sense::click());
                let painter = ui.painter();
                let bg = if response.hovered() {
                    Color32::from_rgba_unmultiplied(43, 179, 163, 38)
                } else {
                    Color32::TRANSPARENT
                };
                painter.rect_filled(rect, 0.0, bg);
                painter.line_segment(
                    [rect.left_bottom(), rect.right_bottom()],
                    Stroke::new(1.0, theme::LINE),
                );

                let y = rect.center().y;
                let dot_x = rect.left() + 18.0;
                painter.circle_filled(egui::pos2(dot_x, y), 4.0, dot_color);

                let mono = FontId::new(13.0, FontFamily::Monospace);
                let x = dot_x + 12.0;
                let total_available = (rect.right() - 28.0 - x).max(60.0);
                let provider_text = truncate_text(
                    painter,
                    &provider_label,
                    mono.clone(),
                    (total_available * 0.46).max(56.0),
                    theme::AQUA,
                );
                let provider_galley =
                    painter.layout_no_wrap(provider_text, mono.clone(), theme::AQUA);
                let provider_width = provider_galley.size().x;
                painter.galley(
                    egui::pos2(x, y - provider_galley.size().y / 2.0),
                    provider_galley,
                    theme::AQUA,
                );

                let sep = "·";
                let sep_galley = painter.layout_no_wrap(
                    sep.to_string(),
                    FontId::new(14.0, FontFamily::Proportional),
                    theme::GOLD,
                );
                let sep_x = x + provider_width + 8.0;
                let sep_width = sep_galley.size().x;
                painter.galley(
                    egui::pos2(sep_x, y - sep_galley.size().y / 2.0),
                    sep_galley,
                    theme::GOLD,
                );

                let model_x = sep_x + sep_width + 8.0;
                let model_max = (rect.right() - 28.0 - model_x).max(40.0);
                let model_galley = painter.layout_no_wrap(
                    truncate_text(painter, &model, mono.clone(), model_max, theme::TEXT_SOFT),
                    mono,
                    theme::TEXT_SOFT,
                );
                painter.galley(
                    egui::pos2(model_x, y - model_galley.size().y / 2.0),
                    model_galley,
                    theme::TEXT_SOFT,
                );

                painter.text(
                    egui::pos2(rect.right() - 16.0, y),
                    Align2::RIGHT_CENTER,
                    "›",
                    FontId::new(18.0, FontFamily::Proportional),
                    theme::AQUA,
                );

                if response.clicked() {
                    open_settings = true;
                }
            });

        if open_settings {
            if self.settings_open {
                self.close_settings();
            } else {
                self.open_settings();
            }
        }
    }

    fn render_messages_panel(&mut self, ui: &mut Ui) {
        egui::CentralPanel::default()
            .frame(Frame::new().fill(Color32::TRANSPARENT).inner_margin(Margin::same(0)))
            .show(ui, |ui| {
                self.render_key_banner(ui);
                if self.display.is_empty() {
                    self.render_empty_state(ui);
                } else {
                    self.render_messages(ui);
                }
            });
    }

    fn render_key_banner(&mut self, ui: &mut Ui) {
        let provider = self.config.provider;
        let meta = catalog::provider(provider);
        let mut open_settings = false;

        let content = if provider == ProviderId::Custom && self.config.custom_base_url.is_none()
        {
            Some((
                false,
                "Custom endpoint needs a base URL.".to_string(),
                "Open Settings and enter an HTTPS URL (or HTTP on localhost).".to_string(),
            ))
        } else if meta.requires_key {
            match self.key_status.get(&provider) {
                Some(KeyStatus::Missing) => Some((
                    false,
                    format!("No API key saved for {}.", meta.label),
                    "Open Settings and add a key to start chatting.".to_string(),
                )),
                Some(KeyStatus::Error(error)) => {
                    Some((true, error.message.clone(), error.detail()))
                }
                _ => None,
            }
        } else {
            None
        };

        let Some((is_error, title, detail)) = content else {
            return;
        };
        let avail = ui.available_width();
        let width = (avail - 32.0).min(MAX_CHAT_WIDTH).max(200.0);
        let pad = ((avail - width) / 2.0).max(16.0);
        ui.add_space(8.0);
        ui.horizontal(|ui| {
            ui.add_space(pad);
            ui.vertical(|ui| {
                ui.set_width(width);
                let frame = if is_error {
                    theme::error_frame()
                } else {
                    theme::warning_frame()
                };
                frame.show(ui, |ui| {
                    ui.set_min_width(ui.available_width());
                    ui.horizontal_wrapped(|ui| {
                        let color = if is_error { theme::ERROR } else { theme::GOLD };
                        ui.label(RichText::new(title).size(13.5).color(color).strong());
                        if styled_button(
                            ui,
                            "Open Settings",
                            PillKind::Active,
                            PillKind::Ghost,
                            true,
                            false,
                            12.5,
                            10.0,
                            28.0,
                        )
                        .clicked()
                        {
                            open_settings = true;
                        }
                    });
                    if is_error {
                        ui.add(
                            egui::Label::new(
                                RichText::new(detail).size(12.0).color(theme::MUTED),
                            )
                            .wrap(),
                        );
                    }
                });
            });
        });

        if open_settings {
            self.open_settings();
        }
    }

    fn render_empty_state(&mut self, ui: &mut Ui) {
        let mut suggestion: Option<&'static str> = None;
        let available_height = ui.available_height();
        let available_width = ui.available_width();

        ui.vertical_centered(|ui| {
            ui.add_space((available_height * 0.08).clamp(14.0, 72.0));

            // Mascot with a soft glow.
            Frame::new()
                .fill(theme::CREAM)
                .stroke(Stroke::new(2.0, theme::LINE_STRONG))
                .corner_radius(CornerRadius::same(28))
                .inner_margin(Margin::same(5))
                .shadow(egui::Shadow {
                    offset: [0, 16],
                    blur: 44,
                    spread: 0,
                    color: Color32::from_rgba_unmultiplied(43, 179, 163, 90),
                })
                .show(ui, |ui| {
                    if let Some(texture) = &self.mascot {
                        let image = egui::Image::from_texture(egui::load::SizedTexture::new(
                            texture.id(),
                            Vec2::splat(106.0),
                        ))
                        .fit_to_exact_size(Vec2::splat(106.0))
                        .corner_radius(CornerRadius::same(23));
                        ui.add(image);
                    } else {
                        ui.allocate_exact_size(Vec2::splat(106.0), Sense::hover());
                    }
                });

            ui.add_space(16.0);
            ui.label(
                RichText::new("Ask anything.")
                    .size(27.0)
                    .color(theme::CREAM)
                    .strong(),
            );
            ui.add_space(4.0);
            ui.add(
                egui::Label::new(
                    RichText::new(
                        "Your key stays on this PC. Replies stream from the provider you chose.",
                    )
                    .size(14.5)
                    .color(theme::MUTED),
                )
                .wrap(),
            );

            ui.add_space(16.0);
            let max_chip = (available_width - 48.0).min(360.0).max(180.0);
            ui.allocate_ui_with_layout(
                Vec2::new(max_chip, 0.0),
                Layout::top_down(Align::Center),
                |ui| {
                    if styled_button(
                        ui,
                        SUGGESTION_ONE,
                        PillKind::Chip,
                        PillKind::Chip,
                        true,
                        false,
                        13.0,
                        16.0,
                        36.0,
                    )
                    .clicked()
                    {
                        suggestion = Some(SUGGESTION_ONE);
                    }
                    ui.add_space(2.0);
                    if styled_button(
                        ui,
                        SUGGESTION_TWO,
                        PillKind::Chip,
                        PillKind::Chip,
                        true,
                        false,
                        13.0,
                        16.0,
                        36.0,
                    )
                    .clicked()
                    {
                        suggestion = Some(SUGGESTION_TWO);
                    }
                },
            );

            ui.add_space(22.0);
            ui.label(
                RichText::new("Free and open source · No account · No telemetry")
                    .font(FontId::new(11.0, FontFamily::Monospace))
                    .color(theme::MUTED),
            );
            ui.add_space(2.0);
            ui.add(
                egui::Label::new(
                    RichText::new(format!(
                        "Keys stay in {}. Messages go only to the provider you pick.",
                        key_store_label()
                    ))
                    .size(11.5)
                    .color(theme::MUTED),
                )
                .wrap(),
            );
        });

        if let Some(text) = suggestion {
            self.input = text.to_string();
            self.focus_input = true;
        }
    }

    fn render_messages(&mut self, ui: &mut Ui) {
        let available_width = ui.available_width();
        let content_width = (available_width - 32.0).min(MAX_CHAT_WIDTH).max(220.0);
        let left_pad = ((available_width - content_width) / 2.0).max(16.0);
        let mut open_settings = false;

        ScrollArea::vertical()
            .id_salt("messages_scroll")
            .auto_shrink([false, false])
            .stick_to_bottom(true)
            .show(ui, |ui| {
                ui.add_space(12.0);
                ui.horizontal(|ui| {
                    ui.add_space(left_pad);
                    ui.vertical(|ui| {
                        ui.set_width(content_width);
                        let mut copy_code: Option<String> = None;
                        let count = self.display.len();
                        for index in 0..count {
                            let message = self.display[index].clone();
                            let is_last = index + 1 == count;
                            render_display_message(
                                ui,
                                &message,
                                content_width,
                                is_last,
                                &mut copy_code,
                                &mut open_settings,
                            );
                            ui.add_space(12.0);
                        }
                        if let Some(code) = copy_code {
                            ui.ctx().copy_text(code);
                            self.toast = Some(Toast {
                                text: "Copied code to clipboard.".to_string(),
                                at: Instant::now(),
                            });
                        }
                    });
                });
                ui.add_space(6.0);
            });

        if open_settings {
            self.open_settings();
        }
    }

    fn render_composer_panel(&mut self, ui: &mut Ui) {
        let mut send_requested = false;
        let mut stop_requested = false;
        let available_width = ui.available_width();
        let content_width = (available_width - 32.0).min(MAX_CHAT_WIDTH).max(220.0);
        let left_pad = ((available_width - content_width) / 2.0).max(16.0);
        let active = self.active_chat.is_some();

        egui::Panel::bottom("keyhush_composer")
            .frame(
                Frame::new()
                    .fill(theme::COMPOSER_FILL)
                    .stroke(Stroke::new(1.0, theme::LINE))
                    .inner_margin(Margin::symmetric(0, 10)),
            )
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.add_space(left_pad);
                    ui.vertical(|ui| {
                        ui.set_width(content_width);
                        theme::composer_frame().show(ui, |ui| {
                            ui.with_layout(Layout::left_to_right(Align::BOTTOM), |ui| {
                                let button_size = 42.0;
                                let input_width =
                                    (ui.available_width() - button_size - 10.0).max(90.0);
                                let input_id = egui::Id::unique("keyhush_composer_input");
                                let response = ui.add(
                                    TextEdit::multiline(&mut self.input)
                                        .id(input_id)
                                        .frame(egui::Frame::NONE)
                                        .desired_rows(1)
                                        .desired_width(input_width)
                                        .font(FontId::new(15.5, FontFamily::Proportional))
                                        .text_color(theme::CREAM)
                                        .hint_text(
                                            RichText::new("Message keyhush…")
                                                .size(15.5)
                                                .color(Color32::from_rgba_unmultiplied(
                                                    191, 216, 209, 170,
                                                )),
                                        ),
                                );
                                if self.focus_input {
                                    response.request_focus();
                                    self.focus_input = false;
                                }

                                let enter_pressed = response.has_focus()
                                    && ui.input(|i| {
                                        i.key_pressed(egui::Key::Enter) && !i.modifiers.shift
                                    });
                                if enter_pressed && !active {
                                    if self.input.ends_with('\n') {
                                        self.input.pop();
                                    }
                                    send_requested = true;
                                }

                                let enabled = active || !self.input.trim().is_empty();
                                let (rect, button_response) = ui.allocate_exact_size(
                                    Vec2::splat(button_size),
                                    if enabled {
                                        Sense::click()
                                    } else {
                                        Sense::hover()
                                    },
                                );
                                let hovered = enabled && button_response.hovered();
                                let fill = if active {
                                    if hovered {
                                        theme::CREAM
                                    } else {
                                        theme::GOLD
                                    }
                                } else if !enabled {
                                    Color32::from_rgba_unmultiplied(43, 179, 163, 80)
                                } else if hovered {
                                    theme::AQUA
                                } else {
                                    theme::TEAL
                                };
                                let icon_color = if enabled {
                                    theme::INK
                                } else {
                                    Color32::from_rgba_unmultiplied(12, 20, 20, 130)
                                };
                                let center = rect.center();
                                let painter = ui.painter();
                                painter.circle_filled(center, button_size / 2.0, fill);
                                if active {
                                    painter.rect_filled(
                                        egui::Rect::from_center_size(
                                            center,
                                            Vec2::new(11.0, 11.0),
                                        ),
                                        CornerRadius::same(2),
                                        icon_color,
                                    );
                                } else {
                                    let stroke = Stroke::new(2.2, icon_color);
                                    painter.line_segment(
                                        [center + Vec2::new(0.0, 8.0), center + Vec2::new(0.0, -8.0)],
                                        stroke,
                                    );
                                    painter.line_segment(
                                        [
                                            center + Vec2::new(0.0, -8.0),
                                            center + Vec2::new(-6.0, -2.0),
                                        ],
                                        stroke,
                                    );
                                    painter.line_segment(
                                        [
                                            center + Vec2::new(0.0, -8.0),
                                            center + Vec2::new(6.0, -2.0),
                                        ],
                                        stroke,
                                    );
                                }
                                let button_response = button_response.on_hover_text(if active {
                                    "Stop reply"
                                } else {
                                    "Send (Enter)"
                                });
                                if enabled && button_response.clicked() {
                                    if active {
                                        stop_requested = true;
                                    } else {
                                        send_requested = true;
                                    }
                                }
                            });
                        });

                        ui.add_space(4.0);
                        ui.horizontal(|ui| {
                            ui.label(
                                RichText::new(format!(
                                    "Enter sends · Shift+Enter adds a line · Keys stay in {}",
                                    key_store_label()
                                ))
                                .size(11.0)
                                .color(theme::MUTED),
                            );
                            if active {
                                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                    ui.spinner();
                                    ui.label(
                                        RichText::new("Streaming…")
                                            .size(11.0)
                                            .color(theme::AQUA),
                                    );
                                });
                            }
                        });
                    });
                });
            });

        if stop_requested {
            self.stop_chat();
        } else if send_requested {
            self.send_message();
        }
    }

    fn render_settings_panel(&mut self, ui: &mut Ui) {
        egui::Panel::right("keyhush_settings")
            .resizable(false)
            .exact_size(SETTINGS_WIDTH)
            .frame(
                Frame::new()
                    .fill(Color32::from_rgb(0x0e, 0x2b, 0x2d))
                    .stroke(Stroke::new(1.0, theme::LINE_STRONG))
                    .inner_margin(Margin::symmetric(18, 16)),
            )
            .show(ui, |ui| {
                self.render_settings_contents(ui);
            });
    }

    fn render_settings_contents(&mut self, ui: &mut Ui) {
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("Provider & model")
                    .size(21.0)
                    .color(theme::CREAM)
                    .strong(),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if styled_button(
                    ui,
                    "Done",
                    PillKind::Active,
                    PillKind::Ghost,
                    true,
                    false,
                    13.0,
                    12.0,
                    30.0,
                )
                .clicked()
                {
                    self.close_settings();
                }
            });
        });
        ui.add_space(2.0);
        ui.add(
            egui::Label::new(
                RichText::new(
                    "Changes save on this PC and are shared with the keyhush CLI. History is kept when you switch.",
                )
                .size(12.0)
                .color(theme::MUTED),
            )
            .wrap(),
        );

        let config_error = self.config_error.clone();
        if let Some(error) = &config_error {
            ui.add_space(8.0);
            theme::error_frame().show(ui, |ui| {
                ui.set_min_width(ui.available_width());
                ui.label(
                    RichText::new(error.title())
                        .size(13.0)
                        .color(theme::ERROR)
                        .strong(),
                );
                ui.add(
                    egui::Label::new(
                        RichText::new(error.detail()).size(12.0).color(theme::CREAM),
                    )
                    .wrap(),
                );
                ui.add(
                    egui::Label::new(
                        RichText::new("Settings changes are disabled until this is fixed and keyhush is restarted.")
                            .size(11.5)
                            .color(theme::MUTED),
                    )
                    .wrap(),
                );
            });
        }

        ui.add_space(10.0);
        ScrollArea::vertical()
            .id_salt("keyhush_settings_scroll")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                self.render_settings_body(ui);
            });
    }

    fn render_settings_body(&mut self, ui: &mut Ui) {
        // ---- Provider picker -----------------------------------------
        field_label(ui, "PROVIDER");
        let provider = self.config.provider;
        let meta: &'static ProviderMeta = catalog::provider(provider);
        let mut selected = provider;

        egui::ComboBox::from_id_salt("keyhush_provider_picker")
            .width(ui.available_width())
            .height(340.0)
            .selected_text(
                RichText::new(format!("{}  —  {}", meta.label, meta.access))
                    .size(13.0)
                    .color(theme::CREAM),
            )
            .show_ui(ui, |ui| {
                provider_group(ui, &mut selected, "Popular cloud", &POPULAR_PROVIDER_IDS);
                provider_group(ui, &mut selected, "More cloud providers", &MORE_CLOUD_PROVIDER_IDS);
                provider_group(ui, &mut selected, "Local models (no key)", &LOCAL_PROVIDER_IDS);
                ui.separator();
                let custom_meta = catalog::provider(ProviderId::Custom);
                ui.selectable_value(
                    &mut selected,
                    ProviderId::Custom,
                    format!("{}  —  {}", custom_meta.label, custom_meta.access),
                );
            });

        if selected != provider {
            self.switch_provider(selected);
        }

        let provider = self.config.provider;
        let meta = catalog::provider(provider);
        ui.add_space(6.0);
        ui.add(
            egui::Label::new(
                RichText::new(meta.description)
                    .size(12.0)
                    .color(theme::MUTED),
            )
            .wrap(),
        );
        ui.add_space(4.0);
        ui.horizontal_wrapped(|ui| {
            ui.label(
                RichText::new("Docs:")
                    .font(FontId::new(11.0, FontFamily::Monospace))
                    .color(theme::MUTED),
            );
            ui.hyperlink_to(
                RichText::new("provider docs").size(12.0).color(theme::AQUA),
                meta.docs_url,
            );
            if let Some(keys_url) = meta.keys_url {
                ui.label(RichText::new("·").size(12.0).color(theme::GOLD));
                ui.hyperlink_to(
                    RichText::new("get an API key").size(12.0).color(theme::AQUA),
                    keys_url,
                );
            }
        });

        let endpoint = if provider == ProviderId::Custom {
            self.config
                .custom_base_url
                .clone()
                .unwrap_or_else(|| "not set".to_string())
        } else {
            meta.base_url.unwrap_or("local server").to_string()
        };
        ui.add(
            egui::Label::new(
                RichText::new(format!("Endpoint: {endpoint}"))
                    .font(FontId::new(11.0, FontFamily::Monospace))
                    .color(theme::MUTED),
            )
            .wrap(),
        );

        // ---- Custom base URL -----------------------------------------
        if provider == ProviderId::Custom {
            ui.add_space(12.0);
            section_divider(ui);
            field_label(ui, "CUSTOM BASE URL");
            let mut save_url = false;
            let response = ui.add(
                TextEdit::singleline(&mut self.custom_url_input)
                    .hint_text("https://api.example.com/v1")
                    .desired_width(f32::INFINITY),
            );
            if response.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
                save_url = true;
            }
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                if styled_button(
                    ui,
                    "Save URL",
                    PillKind::Primary,
                    PillKind::Primary,
                    self.active_chat.is_none(),
                    false,
                    12.5,
                    12.0,
                    30.0,
                )
                .clicked()
                {
                    save_url = true;
                }
                ui.label(
                    RichText::new("HTTPS required, or HTTP on localhost")
                        .size(11.0)
                        .color(theme::MUTED),
                );
            });
            if let Some(feedback) = &self.custom_feedback {
                render_feedback(ui, feedback);
            }
            if save_url {
                self.save_custom_url();
            }
        }

        // ---- API key --------------------------------------------------
        if !meta.local {
            ui.add_space(12.0);
            section_divider(ui);
            field_label(ui, "API KEY");
            let status = self
                .key_status
                .get(&provider)
                .cloned()
                .unwrap_or(KeyStatus::Missing);
            render_key_status(ui, &status);

            let mut save_key = false;
            let mut remove_key = false;
            let key_response = ui.add(
                TextEdit::singleline(&mut self.key_input)
                    .password(true)
                    .hint_text("Paste API key (hidden)")
                    .desired_width(f32::INFINITY),
            );
            if key_response.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
                save_key = true;
            }
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                if styled_button(
                    ui,
                    "Save key",
                    PillKind::Primary,
                    PillKind::Primary,
                    !self.key_input.trim().is_empty(),
                    false,
                    12.5,
                    12.0,
                    30.0,
                )
                .clicked()
                {
                    save_key = true;
                }
                let can_remove = matches!(
                    status,
                    KeyStatus::Saved | KeyStatus::FromEnv(_) | KeyStatus::Error(_)
                );
                if styled_button(
                    ui,
                    "Remove key",
                    PillKind::Danger,
                    PillKind::Danger,
                    can_remove,
                    false,
                    12.5,
                    12.0,
                    30.0,
                )
                .clicked()
                {
                    remove_key = true;
                }
            });
            if let Some(feedback) = &self.key_feedback {
                render_feedback(ui, feedback);
            }
            ui.add_space(4.0);
            ui.add(
                egui::Label::new(
                    RichText::new(format!(
                        "Stored in {}, never in config files or logs. Keys go only to {}. Environment variables win over saved keys.",
                        key_store_label(),
                        meta.message_label
                    ))
                    .size(11.0)
                    .color(theme::MUTED),
                )
                .wrap(),
            );

            if save_key {
                self.save_key();
            } else if remove_key {
                self.remove_key();
            }
        }

        // ---- Models ---------------------------------------------------
        ui.add_space(12.0);
        section_divider(ui);
        field_label(ui, "MODEL");
        let provider = self.config.provider;
        let meta = catalog::provider(provider);
        let current_model = self.config.active_model().unwrap_or_default();
        let mut set_model_from_picker: Option<String> = None;
        let mut refresh_models = false;
        let mut set_model_from_input = false;
        let mut use_default_model = false;

        ui.horizontal(|ui| {
            ui.label(
                RichText::new("Current:")
                    .font(FontId::new(11.0, FontFamily::Monospace))
                    .color(theme::MUTED),
            );
            ui.add(
                egui::Label::new(
                    RichText::new(if current_model.is_empty() {
                        "No model selected"
                    } else {
                        current_model.as_str()
                    })
                    .font(FontId::new(12.5, FontFamily::Monospace))
                    .color(theme::AQUA),
                )
                .wrap(),
            );
        });

        ui.add_space(4.0);
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("Available models")
                    .size(12.5)
                    .color(theme::TEXT_SOFT),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if styled_button(
                    ui,
                    if self.models_loading {
                        "Loading…"
                    } else {
                        "Refresh list"
                    },
                    PillKind::Ghost,
                    PillKind::Ghost,
                    !self.models_loading,
                    false,
                    11.5,
                    10.0,
                    26.0,
                )
                .clicked()
                {
                    refresh_models = true;
                }
            });
        });

        if self.models_loading {
            ui.horizontal(|ui| {
                ui.spinner();
                ui.label(
                    RichText::new(format!("Loading models from {}…", meta.label))
                        .size(12.0)
                        .color(theme::AQUA),
                );
            });
        } else if let Some(error) = self.models_error.clone() {
            theme::error_frame().show(ui, |ui| {
                ui.set_min_width(ui.available_width());
                ui.label(
                    RichText::new(error.title())
                        .size(12.5)
                        .color(theme::ERROR)
                        .strong(),
                );
                ui.add(
                    egui::Label::new(
                        RichText::new(error.detail()).size(11.5).color(theme::CREAM),
                    )
                    .wrap(),
                );
            });
        } else if self.models.is_empty() {
            let note = if provider == ProviderId::Custom && self.config.custom_base_url.is_none()
            {
                "Save a base URL above to load models."
            } else if meta.requires_key
                && !matches!(
                    self.key_status.get(&provider),
                    Some(KeyStatus::Saved | KeyStatus::FromEnv(_))
                )
            {
                "Add a key above to load models, or type a model ID below."
            } else {
                "No models were returned. Refresh, or type a model ID below."
            };
            ui.add(
                egui::Label::new(RichText::new(note).size(11.5).color(theme::MUTED)).wrap(),
            );
        } else {
            if provider == ProviderId::Openrouter {
                ui.horizontal(|ui| {
                    ui.checkbox(
                        &mut self.openrouter_free_only,
                        RichText::new("Free models only").size(12.0).color(theme::AQUA),
                    );
                    let free_count = self
                        .models
                        .iter()
                        .filter(|model| model.free == Some(true))
                        .count();
                    ui.label(
                        RichText::new(format!(
                            "{} free · {} total",
                            free_count,
                            self.models.len()
                        ))
                        .size(11.0)
                        .color(theme::MUTED),
                    );
                });
            }

            ui.add(
                TextEdit::singleline(&mut self.model_filter)
                    .hint_text("Filter models")
                    .desired_width(f32::INFINITY),
            );
            ui.add_space(4.0);

            let needle = self.model_filter.trim().to_lowercase();
            let filtered: Vec<ModelInfo> = self
                .models
                .iter()
                .filter(|model| {
                    if provider == ProviderId::Openrouter && self.openrouter_free_only {
                        if model.free != Some(true) {
                            return false;
                        }
                    }
                    if needle.is_empty() {
                        return true;
                    }
                    model.id.to_lowercase().contains(&needle)
                        || model
                            .label
                            .as_deref()
                            .map(|label| label.to_lowercase().contains(&needle))
                            .unwrap_or(false)
                })
                .cloned()
                .collect();

            if filtered.is_empty() {
                ui.add(
                    egui::Label::new(
                        RichText::new("No models match your filter.")
                            .size(11.5)
                            .color(theme::MUTED),
                    )
                    .wrap(),
                );
            } else {
                let selected_text = if current_model.is_empty() {
                    "Pick a model…".to_string()
                } else {
                    current_model.clone()
                };
                let picked = egui::ComboBox::from_id_salt("keyhush_model_picker")
                    .width(ui.available_width())
                    .height(280.0)
                    .selected_text(
                        RichText::new(selected_text).size(12.5).color(theme::CREAM),
                    )
                    .show_ui(ui, |ui| {
                        let mut picked: Option<String> = None;
                        for model in &filtered {
                            let is_free = model.free == Some(true);
                            let mut text = model.id.clone();
                            if is_free {
                                text.push_str("  ·  FREE");
                            } else if let Some(label) = &model.label {
                                if label != &model.id {
                                    text.push_str(&format!("  ({label})"));
                                }
                            }
                            let color = if is_free { theme::AQUA } else { theme::CREAM };
                            if ui
                                .selectable_label(
                                    model.id == current_model,
                                    RichText::new(text).size(12.5).color(color),
                                )
                                .clicked()
                            {
                                picked = Some(model.id.clone());
                            }
                        }
                        picked
                    })
                    .inner
                    .flatten();
                if let Some(picked) = picked {
                    set_model_from_picker = Some(picked);
                }
                ui.add_space(2.0);
                ui.label(
                    RichText::new(format!(
                        "Showing {} of {} models.",
                        filtered.len(),
                        self.models.len()
                    ))
                    .size(11.0)
                    .color(theme::MUTED),
                );
            }
        }

        if refresh_models {
            self.fetch_models();
        }
        if let Some(model) = set_model_from_picker {
            self.set_model(provider, &model);
        }

        ui.add_space(8.0);
        field_label(ui, "MODEL ID");
        let model_response = ui.add(
            TextEdit::singleline(&mut self.model_input)
                .hint_text("Type a model ID")
                .desired_width(f32::INFINITY),
        );
        if model_response.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
            set_model_from_input = true;
        }
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            if styled_button(
                ui,
                "Set model",
                PillKind::Primary,
                PillKind::Primary,
                !self.model_input.trim().is_empty() && self.active_chat.is_none(),
                false,
                12.5,
                12.0,
                30.0,
            )
            .clicked()
            {
                set_model_from_input = true;
            }
            let has_default = meta.default_model.is_some();
            if styled_button(
                ui,
                "Use default",
                PillKind::Ghost,
                PillKind::Ghost,
                has_default && self.active_chat.is_none(),
                false,
                12.5,
                12.0,
                30.0,
            )
            .clicked()
            {
                use_default_model = true;
            }
        });
        if let Some(feedback) = &self.model_feedback {
            render_feedback(ui, feedback);
        }
        if self.active_chat.is_some() {
            ui.add(
                egui::Label::new(
                    RichText::new("Stop the current reply to change provider or model.")
                        .size(11.0)
                        .color(theme::GOLD),
                )
                .wrap(),
            );
        }

        if use_default_model {
            if let Some(default_model) = meta.default_model {
                self.model_input = default_model.to_string();
                self.set_model(provider, default_model);
            }
        } else if set_model_from_input {
            let model = self.model_input.clone();
            self.set_model(provider, &model);
        }

        // ---- Footer ---------------------------------------------------
        ui.add_space(14.0);
        section_divider(ui);
        ui.add(
            egui::Label::new(
                RichText::new(
                    "Privacy: no account, no telemetry, no keyhush server. Conversations stay in memory. Keys go only to the provider you pick.",
                )
                .size(11.0)
                .color(theme::MUTED),
            )
            .wrap(),
        );
        ui.add_space(4.0);
        ui.label(
            RichText::new(format!("keyhush desktop v{} · MIT", env!("CARGO_PKG_VERSION")))
                .font(FontId::new(10.5, FontFamily::Monospace))
                .color(theme::MUTED),
        );
    }

    fn render_toast(&mut self, ctx: &egui::Context) {
        let Some(toast) = self.toast.clone() else {
            return;
        };
        if toast.at.elapsed() >= TOAST_DURATION {
            self.toast = None;
            return;
        }
        egui::Area::new(egui::Id::unique("keyhush_toast"))
            .order(Order::Foreground)
            .anchor(Align2::CENTER_BOTTOM, [0.0, -92.0])
            .interactable(false)
            .show(ctx, |ui| {
                Frame::new()
                    .fill(theme::SURFACE_HIGH)
                    .stroke(Stroke::new(1.0, theme::LINE_STRONG))
                    .corner_radius(CornerRadius::same(14))
                    .inner_margin(Margin::symmetric(14, 9))
                    .shadow(egui::Shadow {
                        offset: [0, 8],
                        blur: 24,
                        spread: 0,
                        color: Color32::from_black_alpha(150),
                    })
                    .show(ui, |ui| {
                        ui.label(
                            RichText::new(&toast.text)
                                .size(12.5)
                                .color(theme::AQUA),
                        );
                    });
            });
    }
}

impl eframe::App for KeyhushApp {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        self.render(ui);
        if self.active_chat.is_some() || self.active_models.is_some() {
            ui.ctx().request_repaint_after(Duration::from_millis(16));
        } else if self.toast.is_some() {
            ui.ctx().request_repaint_after(Duration::from_millis(80));
        }
    }
}

// ----------------------------------------------------------------------
// Rendering helpers
// ----------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum PillKind {
    Primary,
    Ghost,
    Active,
    Danger,
    Chip,
}

#[allow(clippy::too_many_arguments)]
fn styled_button(
    ui: &mut Ui,
    label: &str,
    idle_kind: PillKind,
    hover_kind: PillKind,
    enabled: bool,
    active: bool,
    font_size: f32,
    pad_x: f32,
    height: f32,
) -> Response {
    let font = FontId::new(font_size, FontFamily::Proportional);
    let text_width = ui
        .painter()
        .layout_no_wrap(label.to_string(), font.clone(), Color32::WHITE)
        .size()
        .x;
    let width = (text_width + pad_x * 2.0 + 2.0).ceil();
    let (rect, response) = ui.allocate_exact_size(
        Vec2::new(width, height),
        if enabled { Sense::click() } else { Sense::hover() },
    );
    let hovered = enabled && response.hovered();
    let kind = if active {
        PillKind::Active
    } else if hovered {
        hover_kind
    } else {
        idle_kind
    };
    let (fill, stroke, text_color) = pill_colors(kind);
    let fill = if enabled {
        fill
    } else {
        Color32::from_rgba_unmultiplied(fill.r(), fill.g(), fill.b(), fill.a() / 2)
    };
    let text_color = if enabled {
        text_color
    } else {
        text_color.gamma_multiply(0.42)
    };
    let painter = ui.painter();
    let radius = CornerRadius::same((height / 2.0).min(255.0) as u8);
    painter.rect_filled(rect, radius, fill);
    painter.rect_stroke(
        rect,
        radius,
        Stroke::new(1.0, if enabled { stroke } else { theme::LINE }),
        StrokeKind::Inside,
    );
    painter.text(rect.center(), Align2::CENTER_CENTER, label, font, text_color);
    response
}

fn pill_colors(kind: PillKind) -> (Color32, Color32, Color32) {
    match kind {
        PillKind::Primary => (
            theme::TEAL,
            theme::AQUA,
            theme::INK,
        ),
        PillKind::Ghost => (
            Color32::from_rgba_unmultiplied(159, 245, 230, 15),
            theme::LINE_STRONG,
            theme::CREAM,
        ),
        PillKind::Active => (theme::TEAL_SOFT, theme::TEAL, theme::AQUA),
        PillKind::Danger => (theme::ERROR_BG, theme::ERROR_LINE, theme::ERROR),
        PillKind::Chip => (theme::TEAL_SOFT, theme::LINE_STRONG, theme::AQUA),
    }
}

fn field_label(ui: &mut Ui, text: &str) {
    ui.label(
        RichText::new(text)
            .font(FontId::new(10.5, FontFamily::Monospace))
            .color(theme::AQUA)
            .strong(),
    );
}

fn section_divider(ui: &mut Ui) {
    let (rect, _) = ui.allocate_exact_size(
        Vec2::new(ui.available_width(), 1.0),
        Sense::hover(),
    );
    ui.painter().rect_filled(rect, 0.0, theme::LINE);
    ui.add_space(6.0);
}

fn render_feedback(ui: &mut Ui, feedback: &Feedback) {
    let color = match feedback.kind {
        FeedbackKind::Ok => theme::AQUA,
        FeedbackKind::Error => theme::ERROR,
    };
    ui.add_space(4.0);
    ui.add(
        egui::Label::new(RichText::new(&feedback.text).size(12.0).color(color)).wrap(),
    );
}

fn provider_group(
    ui: &mut Ui,
    selected: &mut ProviderId,
    heading: &str,
    ids: &[ProviderId],
) {
    ui.label(
        RichText::new(heading)
            .font(FontId::new(10.0, FontFamily::Monospace))
            .color(theme::GOLD),
    );
    for id in ids {
        let meta = catalog::provider(*id);
        ui.selectable_value(
            selected,
            *id,
            format!("{}  —  {}", meta.label, meta.access),
        );
    }
    ui.separator();
}

fn render_key_status(ui: &mut Ui, status: &KeyStatus) {
    match status {
        KeyStatus::NotNeeded => {
            status_line(ui, theme::TEAL, "No key needed for this provider.");
        }
        KeyStatus::Optional => {
            status_line(
                ui,
                theme::MUTED,
                "No key saved. A key is optional for this endpoint.",
            );
        }
        KeyStatus::Missing => {
            status_line(ui, theme::GOLD, "No key saved yet. This provider needs a key.");
        }
        KeyStatus::Saved => {
            status_line(
                ui,
                theme::AQUA,
                &format!("Saved in {}.", key_store_label()),
            );
        }
        KeyStatus::FromEnv(name) => {
            status_line(
                ui,
                theme::GOLD,
                &format!("Using {name} from the environment. It overrides a saved key."),
            );
        }
        KeyStatus::Error(error) => {
            theme::error_frame().show(ui, |ui| {
                ui.set_min_width(ui.available_width());
                ui.label(
                    RichText::new(error.title())
                        .size(12.5)
                        .color(theme::ERROR)
                        .strong(),
                );
                ui.add(
                    egui::Label::new(
                        RichText::new(error.detail()).size(11.5).color(theme::CREAM),
                    )
                    .wrap(),
                );
            });
        }
    }
}

fn status_line(ui: &mut Ui, color: Color32, text: &str) {
    ui.horizontal_wrapped(|ui| {
        let (rect, _) = ui.allocate_exact_size(Vec2::splat(8.0), Sense::hover());
        ui.painter().circle_filled(rect.center(), 3.5, color);
        ui.add(egui::Label::new(RichText::new(text).size(12.0).color(color)).wrap());
    });
}

fn truncate_text(
    painter: &egui::Painter,
    text: &str,
    font: FontId,
    max_width: f32,
    color: Color32,
) -> String {
    let full_width = painter
        .layout_no_wrap(text.to_string(), font.clone(), color)
        .size()
        .x;
    if full_width <= max_width {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let mut low = 0usize;
    let mut high = chars.len();
    while low < high {
        let mid = (low + high + 1) / 2;
        let mut candidate: String = chars[..mid].iter().collect();
        candidate.push('…');
        let width = painter
            .layout_no_wrap(candidate, font.clone(), color)
            .size()
            .x;
        if width <= max_width {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    if low == 0 {
        "…".to_string()
    } else {
        let mut out: String = chars[..low].iter().collect();
        out.push('…');
        out
    }
}

fn render_display_message(
    ui: &mut Ui,
    message: &DisplayMessage,
    content_width: f32,
    is_last: bool,
    copy_code: &mut Option<String>,
    open_settings: &mut bool,
) {
    match message {
        DisplayMessage::User { text } => {
            let max_width = (content_width * 0.82).max(200.0);
            ui.with_layout(Layout::right_to_left(Align::TOP), |ui| {
                ui.vertical(|ui| {
                    ui.set_max_width(max_width);
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        ui.label(
                            RichText::new("you")
                                .font(FontId::new(10.5, FontFamily::Monospace))
                                .color(theme::MUTED),
                        );
                    });
                    theme::bubble_frame(true).show(ui, |ui| {
                        ui.set_max_width((max_width - 28.0).max(120.0));
                        ui.add(
                            egui::Label::new(
                                RichText::new(text).size(15.0).color(theme::CREAM),
                            )
                            .wrap(),
                        );
                    });
                });
            });
        }
        DisplayMessage::Assistant {
            text,
            model,
            provider,
            streaming,
            usage,
        } => {
            let max_width = (content_width * 0.94).max(230.0);
            ui.vertical(|ui| {
                ui.set_max_width(max_width);
                let provider_label = catalog::provider(*provider).label;
                let mut meta = format!("assistant · {provider_label} · {model}");
                if !*streaming {
                    if let Some(total) = usage
                        .as_ref()
                        .and_then(|usage| usage.total_tokens)
                    {
                        meta.push_str(&format!(" · {total} tokens"));
                    }
                }
                ui.label(
                    RichText::new(meta)
                        .font(FontId::new(10.5, FontFamily::Monospace))
                        .color(theme::MUTED),
                );
                theme::bubble_frame(false).show(ui, |ui| {
                    ui.set_max_width((max_width - 28.0).max(140.0));
                    if text.is_empty() && *streaming {
                        ui.horizontal(|ui| {
                            ui.spinner();
                            ui.label(
                                RichText::new("Thinking…")
                                    .size(14.5)
                                    .color(theme::AQUA),
                            );
                        });
                    } else {
                        render_markdown(ui, text, *streaming && is_last, copy_code);
                    }
                });
            });
        }
        DisplayMessage::Error {
            error,
            show_settings,
        } => {
            ui.scope(|ui| {
                ui.set_width(content_width);
                theme::error_frame().show(ui, |ui| {
                    ui.set_min_width(ui.available_width());
                    ui.label(
                        RichText::new(error.title())
                            .size(14.0)
                            .color(theme::ERROR)
                            .strong(),
                    );
                    ui.add_space(2.0);
                    ui.add(
                        egui::Label::new(
                            RichText::new(&error.message).size(13.5).color(theme::CREAM),
                        )
                        .wrap(),
                    );
                    if let Some(hint) = &error.hint {
                        ui.add_space(2.0);
                        ui.add(
                            egui::Label::new(
                                RichText::new(hint).size(12.5).color(theme::MUTED),
                            )
                            .wrap(),
                        );
                    }
                    if *show_settings {
                        ui.add_space(6.0);
                        if styled_button(
                            ui,
                            "Open Settings",
                            PillKind::Active,
                            PillKind::Ghost,
                            true,
                            false,
                            12.5,
                            12.0,
                            30.0,
                        )
                        .clicked()
                        {
                            *open_settings = true;
                        }
                    }
                });
            });
        }
        DisplayMessage::Notice { title, text, hint } => {
            ui.scope(|ui| {
                ui.set_width(content_width);
                theme::notice_frame().show(ui, |ui| {
                    ui.set_min_width(ui.available_width());
                    if let Some(title) = title {
                        ui.label(
                            RichText::new(title)
                                .size(12.5)
                                .color(theme::AQUA)
                                .strong(),
                        );
                    }
                    ui.add(
                        egui::Label::new(
                            RichText::new(text).size(13.0).color(theme::TEXT_SOFT),
                        )
                        .wrap(),
                    );
                    if let Some(hint) = hint {
                        ui.add_space(2.0);
                        ui.add(
                            egui::Label::new(
                                RichText::new(hint).size(12.0).color(theme::MUTED),
                            )
                            .wrap(),
                        );
                    }
                });
            });
        }
    }
}

fn render_markdown(
    ui: &mut Ui,
    text: &str,
    streaming_cursor: bool,
    copy_code: &mut Option<String>,
) {
    let blocks = markdown::parse_markdown(text);
    for block in blocks {
        match block {
            Block::Paragraph(inlines) => {
                render_inlines(ui, &inlines, 15.0, theme::TEXT_SOFT, None);
                ui.add_space(5.0);
            }
            Block::Heading { level, inlines } => {
                let size = match level {
                    1 => 20.5,
                    2 => 18.5,
                    3 => 17.0,
                    4 => 16.0,
                    _ => 15.5,
                };
                render_inlines(ui, &inlines, size, theme::CREAM, None);
                ui.add_space(6.0);
            }
            Block::CodeBlock { lang, code } => {
                ui.add_space(2.0);
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new(
                            lang.as_deref()
                                .unwrap_or("code")
                                .to_uppercase(),
                        )
                        .font(FontId::new(10.0, FontFamily::Monospace))
                        .color(theme::GOLD),
                    );
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if styled_button(
                            ui,
                            "Copy",
                            PillKind::Ghost,
                            PillKind::Active,
                            true,
                            false,
                            11.0,
                            9.0,
                            24.0,
                        )
                        .clicked()
                        {
                            *copy_code = Some(code.clone());
                        }
                    });
                });
                ui.add_space(2.0);
                let salt = code_salt(&code);
                theme::code_frame().show(ui, |ui| {
                    ui.set_min_width(ui.available_width());
                    ScrollArea::horizontal()
                        .id_salt(salt)
                        .auto_shrink([false, true])
                        .show(ui, |ui| {
                            ui.add(
                                egui::Label::new(
                                    RichText::new(code.clone())
                                        .font(FontId::new(12.5, FontFamily::Monospace))
                                        .color(theme::CREAM),
                                )
                                .wrap_mode(egui::TextWrapMode::Extend)
                                .selectable(true),
                            );
                        });
                });
                ui.add_space(8.0);
            }
            Block::List { ordered, items } => {
                for (index, item) in items.iter().enumerate() {
                    let bullet = if ordered {
                        format!("{}. ", index + 1)
                    } else {
                        "• ".to_string()
                    };
                    let prefix = (bullet.as_str(), theme::GOLD);
                    render_inlines(ui, item, 15.0, theme::TEXT_SOFT, Some(prefix));
                    ui.add_space(2.0);
                }
                ui.add_space(4.0);
            }
            Block::Quote(inlines) => {
                ui.horizontal(|ui| {
                    ui.add_space(8.0);
                    ui.vertical(|ui| {
                        render_inlines(ui, &inlines, 14.5, theme::MUTED, None);
                    });
                });
                ui.add_space(5.0);
            }
            Block::Rule => {
                let (rect, _) = ui.allocate_exact_size(
                    Vec2::new(ui.available_width(), 1.0),
                    Sense::hover(),
                );
                ui.painter().rect_filled(rect, 0.0, theme::LINE_STRONG);
                ui.add_space(6.0);
            }
        }
    }

    if streaming_cursor {
        let time = ui.input(|i| i.time);
        let visible = ((time * 2.0) as i64) % 2 == 0;
        if visible {
            ui.label(
                RichText::new("▍")
                    .size(15.0)
                    .color(theme::AQUA),
            );
        }
    }
}

fn code_salt(code: &str) -> egui::Id {
    let hash = code.bytes().fold(1469598103934665603u64, |acc, byte| {
        (acc ^ u64::from(byte)).wrapping_mul(1099511628211)
    });
    egui::Id::unique(("keyhush_code_block", code.len(), hash))
}

fn render_inlines(
    ui: &mut Ui,
    inlines: &[Inline],
    size: f32,
    base_color: Color32,
    prefix: Option<(&str, Color32)>,
) {
    let mut job = egui::text::LayoutJob::default();
    job.wrap.max_width = ui.available_width().max(80.0);
    let prop = FontId::new(size, FontFamily::Proportional);
    let mono = FontId::new((size - 1.0).max(10.0), FontFamily::Monospace);

    if let Some((prefix_text, prefix_color)) = prefix {
        job.append(
            prefix_text,
            0.0,
            egui::TextFormat {
                font_id: prop.clone(),
                color: prefix_color,
                ..Default::default()
            },
        );
    }

    for inline in inlines {
        match inline {
            Inline::Text(text) => job.append(
                text,
                0.0,
                egui::TextFormat {
                    font_id: prop.clone(),
                    color: base_color,
                    ..Default::default()
                },
            ),
            Inline::Code(code) => job.append(
                code,
                0.0,
                egui::TextFormat {
                    font_id: mono.clone(),
                    color: theme::AQUA,
                    background: theme::WATER,
                    background_margin: Margin::symmetric(3, 1),
                    background_corner_radius: CornerRadius::same(4),
                    background_stroke: Stroke::new(1.0, theme::LINE),
                    ..Default::default()
                },
            ),
            Inline::Bold(text) => job.append(
                text,
                0.0,
                egui::TextFormat {
                    font_id: prop.clone(),
                    color: theme::CREAM,
                    ..Default::default()
                },
            ),
            Inline::Italic(text) => job.append(
                text,
                0.0,
                egui::TextFormat {
                    font_id: prop.clone(),
                    color: base_color,
                    italics: true,
                    ..Default::default()
                },
            ),
            Inline::Link { label, .. } => job.append(
                label,
                0.0,
                egui::TextFormat {
                    font_id: prop.clone(),
                    color: theme::AQUA,
                    underline: Stroke::new(1.0, theme::AQUA),
                    ..Default::default()
                },
            ),
        }
    }

    if job.sections.is_empty() {
        return;
    }
    ui.add(egui::Label::new(job).wrap_mode(egui::TextWrapMode::Wrap));
}

// ----------------------------------------------------------------------
// Image loading
// ----------------------------------------------------------------------

fn hush_rgba() -> Option<(u32, u32, Vec<u8>)> {
    let image = image::load_from_memory(include_bytes!("../assets/hush.png"))
        .ok()?
        .to_rgba8();
    let (width, height) = image.dimensions();
    Some((width, height, image.into_raw()))
}

fn load_mascot(ctx: &egui::Context) -> Option<TextureHandle> {
    let (width, height, rgba) = hush_rgba()?;
    let color_image =
        egui::ColorImage::from_rgba_unmultiplied([width as usize, height as usize], &rgba);
    Some(ctx.load_texture("keyhush_mascot", color_image, TextureOptions::LINEAR))
}

/// Window icon built from the hush mascot PNG.
pub fn window_icon() -> Option<Arc<egui::IconData>> {
    let (width, height, rgba) = hush_rgba()?;
    Some(Arc::new(egui::IconData {
        rgba,
        width,
        height,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::paths_for_dir;
    use crate::keys::MemoryKeyStore;

    fn test_app(store: Arc<dyn KeyStore>, dir: &std::path::Path) -> KeyhushApp {
        KeyhushApp::build(store, None, Ok(paths_for_dir(dir.to_path_buf())))
    }

    #[test]
    fn first_run_opens_settings_and_writes_no_files_until_changed() {
        let dir = tempfile::tempdir().unwrap();
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let app = test_app(store, dir.path());
        assert!(app.settings_open);
        assert!(app.config_paths.is_some());
        assert!(app.config_error.is_none());
        assert!(!dir.path().join("config.json").exists());
        assert_eq!(app.config.provider, ProviderId::Openai);
        assert_eq!(app.config.active_model().as_deref(), Some("gpt-6-luna"));
        assert!(matches!(
            app.key_status.get(&ProviderId::Openai),
            Some(KeyStatus::Missing)
        ));
    }

    #[test]
    fn switching_provider_persists_config_and_keeps_history() {
        let dir = tempfile::tempdir().unwrap();
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::with_key(
            ProviderId::Groq,
            "test-key-12345678",
        ));
        let mut app = test_app(store, dir.path());
        app.history.push(ChatMessage {
            role: ChatRole::User,
            content: "hello".to_string(),
        });
        app.switch_provider(ProviderId::Groq);
        assert_eq!(app.config.provider, ProviderId::Groq);
        assert_eq!(app.history.len(), 1);
        let saved = config::load_config(&paths_for_dir(dir.path().to_path_buf()))
            .unwrap()
            .unwrap();
        assert_eq!(saved.provider, ProviderId::Groq);
        assert_eq!(saved.model_for(ProviderId::Groq).as_deref(), Some("openai/gpt-oss-120b"));
        assert!(saved.extra.contains_key("accessible"));
        // No key may appear in the config file.
        let text = std::fs::read_to_string(dir.path().join("config.json")).unwrap();
        assert!(!text.contains("test-key-12345678"));
    }

    #[test]
    fn saving_and_removing_key_updates_status_without_config_writes() {
        let dir = tempfile::tempdir().unwrap();
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let mut app = test_app(store.clone(), dir.path());
        app.switch_provider(ProviderId::Groq);
        app.key_input = "gsk_test_key_1234567890".to_string();
        app.save_key();
        assert!(app.key_input.is_empty());
        assert!(matches!(
            app.key_status.get(&ProviderId::Groq),
            Some(KeyStatus::Saved)
        ));
        assert_eq!(
            store.get(ProviderId::Groq).unwrap().as_deref(),
            Some("gsk_test_key_1234567890")
        );
        app.remove_key();
        assert!(matches!(
            app.key_status.get(&ProviderId::Groq),
            Some(KeyStatus::Missing)
        ));
        assert!(store.get(ProviderId::Groq).unwrap().is_none());
    }

    #[test]
    fn stop_discards_partial_assistant_turn() {
        let dir = tempfile::tempdir().unwrap();
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let mut app = test_app(store, dir.path());
        let (cancel, _rx) = watch::channel(false);
        app.active_chat = Some(ActiveChat {
            id: 1,
            cancel,
            user_text: "hi".to_string(),
        });
        app.display.push(DisplayMessage::User {
            text: "hi".to_string(),
        });
        app.display.push(DisplayMessage::Assistant {
            text: "partial".to_string(),
            model: "gpt-6-luna".to_string(),
            provider: ProviderId::Openai,
            streaming: true,
            usage: None,
        });
        app.stop_chat();
        assert!(app.active_chat.is_none());
        assert!(app.history.is_empty());
        assert!(matches!(app.display.last(), Some(DisplayMessage::Notice { .. })));
        assert!(!app.display.iter().any(|message| matches!(
            message,
            DisplayMessage::Assistant { .. }
        )));
    }

    #[test]
    fn done_event_commits_completed_turn_to_history() {
        let dir = tempfile::tempdir().unwrap();
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let mut app = test_app(store, dir.path());
        let (cancel, _rx) = watch::channel(false);
        app.active_chat = Some(ActiveChat {
            id: 5,
            cancel,
            user_text: "hi".to_string(),
        });
        app.display.push(DisplayMessage::User {
            text: "hi".to_string(),
        });
        app.display.push(DisplayMessage::Assistant {
            text: "hello".to_string(),
            model: "gpt-6-luna".to_string(),
            provider: ProviderId::Openai,
            streaming: true,
            usage: None,
        });
        app.events_tx
            .send(WorkerEvent::ChatDone {
                id: 5,
                usage: ChatUsage {
                    prompt_tokens: Some(2),
                    completion_tokens: Some(1),
                    total_tokens: Some(3),
                },
            })
            .unwrap();
        app.poll_events();
        assert!(app.active_chat.is_none());
        assert_eq!(app.history.len(), 2);
        assert_eq!(app.history[0].role, ChatRole::User);
        assert_eq!(app.history[1].role, ChatRole::Assistant);
        assert_eq!(app.history[1].content, "hello");
        match app.display.last() {
            Some(DisplayMessage::Assistant { streaming, usage, .. }) => {
                assert!(!streaming);
                assert_eq!(usage.as_ref().and_then(|u| u.total_tokens), Some(3));
            }
            _ => panic!("expected assistant bubble"),
        }
    }

    #[test]
    fn error_event_discards_turn_and_shows_error_notice() {
        let dir = tempfile::tempdir().unwrap();
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let mut app = test_app(store, dir.path());
        let (cancel, _rx) = watch::channel(false);
        app.active_chat = Some(ActiveChat {
            id: 8,
            cancel,
            user_text: "hi".to_string(),
        });
        app.display.push(DisplayMessage::User {
            text: "hi".to_string(),
        });
        app.display.push(DisplayMessage::Assistant {
            text: "partial".to_string(),
            model: "openai/gpt-oss-120b".to_string(),
            provider: ProviderId::Groq,
            streaming: true,
            usage: None,
        });
        app.events_tx
            .send(WorkerEvent::ChatError {
                id: 8,
                error: AppError::new(ErrorKind::RateLimit, "Groq returned HTTP 429.")
                    .with_hint("Wait a moment and try again."),
            })
            .unwrap();
        app.poll_events();
        assert!(app.active_chat.is_none());
        assert!(app.history.is_empty());
        match app.display.last() {
            Some(DisplayMessage::Error { error, .. }) => {
                assert_eq!(error.kind, ErrorKind::RateLimit);
                assert_eq!(error.title(), "Rate limited");
            }
            _ => panic!("expected error notice"),
        }
    }

    #[test]
    fn new_chat_cancels_and_clears_history_and_display() {
        let dir = tempfile::tempdir().unwrap();
        let store: Arc<dyn KeyStore> = Arc::new(MemoryKeyStore::new());
        let mut app = test_app(store, dir.path());
        let (cancel, mut rx) = watch::channel(false);
        app.active_chat = Some(ActiveChat {
            id: 2,
            cancel,
            user_text: "hi".to_string(),
        });
        app.display.push(DisplayMessage::User {
            text: "hi".to_string(),
        });
        app.history.push(ChatMessage {
            role: ChatRole::User,
            content: "hi".to_string(),
        });
        app.new_chat();
        assert!(app.active_chat.is_none());
        assert!(app.display.is_empty());
        assert!(app.history.is_empty());
        assert!(*rx.borrow_and_update());
    }
}
