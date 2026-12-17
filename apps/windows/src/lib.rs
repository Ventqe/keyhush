//! keyhush for Windows: a native, private, bring-your-own-key AI chat app.
//!
//! The library is split so the provider, config and key logic can be tested
//! without opening a window or touching real credentials.

pub mod app;
pub mod catalog;
pub mod config;
pub mod error;
pub mod http;
pub mod keys;
pub mod markdown;
pub mod providers;
pub mod theme;
pub mod worker;
