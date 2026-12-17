//! keyhush desktop palette and egui styling.
//!
//! Colours mirror the keyhush website and phone app: dark teal surfaces,
//! bright teal accents, aqua highlights, gold details, cream text and ink.

use egui::{
    Color32, Context, CornerRadius, FontFamily, FontId, Frame, Margin, Shadow, Stroke, TextStyle,
    ThemePreference, Visuals,
};

// Core palette from keyhush.
pub const DARK_TEAL: Color32 = Color32::from_rgb(0x14, 0x3c, 0x3f);
pub const TEAL: Color32 = Color32::from_rgb(0x2b, 0xb3, 0xa3);
pub const AQUA: Color32 = Color32::from_rgb(0x9f, 0xf5, 0xe6);
pub const GOLD: Color32 = Color32::from_rgb(0xe0, 0xb0, 0x4a);
pub const CREAM: Color32 = Color32::from_rgb(0xf7, 0xf1, 0xe3);
pub const INK: Color32 = Color32::from_rgb(0x0c, 0x14, 0x14);

// Supporting surfaces and text.
pub const SURFACE: Color32 = DARK_TEAL;
pub const SURFACE_DEEP: Color32 = Color32::from_rgb(0x0d, 0x27, 0x29);
pub const SURFACE_HIGH: Color32 = Color32::from_rgb(0x17, 0x47, 0x4a);
pub const WATER: Color32 = Color32::from_rgb(0x08, 0x13, 0x14);
pub const TEXT: Color32 = CREAM;
pub const TEXT_SOFT: Color32 = Color32::from_rgb(0xe4, 0xee, 0xe7);
pub const MUTED: Color32 = Color32::from_rgb(0xbf, 0xd8, 0xd1);

// Feedback colours.
pub const ERROR: Color32 = Color32::from_rgb(0xff, 0xb9, 0xac);
pub const ERROR_BG: Color32 = Color32::from_rgba_unmultiplied_const(255, 140, 120, 31);
pub const ERROR_LINE: Color32 = Color32::from_rgba_unmultiplied_const(255, 170, 150, 102);
pub const SUCCESS: Color32 = AQUA;

// Lines and translucent fills.
pub const LINE: Color32 = Color32::from_rgba_unmultiplied_const(159, 245, 230, 46);
pub const LINE_STRONG: Color32 = Color32::from_rgba_unmultiplied_const(159, 245, 230, 92);
pub const AQUA_SOFT: Color32 = Color32::from_rgba_unmultiplied_const(159, 245, 230, 18);
pub const AQUA_HOVER: Color32 = Color32::from_rgba_unmultiplied_const(159, 245, 230, 38);
pub const TEAL_SOFT: Color32 = Color32::from_rgba_unmultiplied_const(43, 179, 163, 31);
pub const TEAL_HOVER: Color32 = Color32::from_rgba_unmultiplied_const(43, 179, 163, 64);
pub const GOLD_SOFT: Color32 = Color32::from_rgba_unmultiplied_const(224, 176, 74, 31);
pub const GOLD_LINE: Color32 = Color32::from_rgba_unmultiplied_const(224, 176, 74, 140);
pub const INK_OVERLAY: Color32 = Color32::from_rgba_unmultiplied_const(12, 20, 20, 224);
pub const TOPBAR_FILL: Color32 = Color32::from_rgba_unmultiplied_const(12, 20, 20, 232);
pub const COMPOSER_FILL: Color32 = Color32::from_rgba_unmultiplied_const(12, 20, 20, 238);
pub const INPUT_FILL: Color32 = Color32::from_rgba_unmultiplied_const(20, 60, 63, 150);
pub const INPUT_FILL_FOCUS: Color32 = Color32::from_rgba_unmultiplied_const(20, 60, 63, 196);

// Message bubbles.
pub const USER_BUBBLE: Color32 = Color32::from_rgb(0x1c, 0x53, 0x55);
pub const USER_BUBBLE_LINE: Color32 = Color32::from_rgba_unmultiplied_const(159, 245, 230, 102);
pub const ASSISTANT_BUBBLE: Color32 = Color32::from_rgb(0x10, 0x31, 0x33);
pub const ASSISTANT_BUBBLE_LINE: Color32 = LINE;

/// Apply the keyhush dark theme to an egui context.
///
/// This is idempotent and can be called once at startup.
pub fn apply_theme(ctx: &Context) {
    ctx.set_theme(ThemePreference::Dark);

    ctx.all_styles_mut(|style| {
        style.visuals = keyhush_visuals();
        style.animation_time = 0.12;
        style.spacing.item_spacing = egui::vec2(10.0, 10.0);
        style.spacing.button_padding = egui::vec2(14.0, 9.0);
        style.spacing.window_margin = Margin::same(18);
        style.spacing.menu_margin = Margin::same(10);
        style.spacing.interact_size = egui::vec2(40.0, 36.0);
        style.spacing.combo_width = 220.0;
        style.spacing.text_edit_width = 280.0;
        style.spacing.indent = 18.0;
        style.spacing.scroll.bar_width = 8.0;
        style.spacing.scroll.floating = true;
        style.spacing.scroll.floating_width = 8.0;
        style.spacing.scroll.dormant_background_opacity = 0.0;
        style.spacing.scroll.foreground_color = false;

        style.text_styles.insert(
            TextStyle::Small,
            FontId::new(12.5, FontFamily::Proportional),
        );
        style.text_styles.insert(
            TextStyle::Body,
            FontId::new(15.5, FontFamily::Proportional),
        );
        style.text_styles.insert(
            TextStyle::Monospace,
            FontId::new(13.5, FontFamily::Monospace),
        );
        style.text_styles.insert(
            TextStyle::Button,
            FontId::new(15.0, FontFamily::Proportional),
        );
        style.text_styles.insert(
            TextStyle::Heading,
            FontId::new(24.0, FontFamily::Proportional),
        );
    });
}

/// Build the keyhush dark [`Visuals`].
pub fn keyhush_visuals() -> Visuals {
    let mut visuals = Visuals::dark();

    visuals.override_text_color = Some(CREAM);
    visuals.weak_text_color = Some(MUTED);
    visuals.weak_text_alpha = 0.85;
    visuals.hyperlink_color = AQUA;
    visuals.warn_fg_color = GOLD;
    visuals.error_fg_color = ERROR;
    visuals.faint_bg_color = SURFACE_DEEP;
    visuals.extreme_bg_color = INK;
    visuals.text_edit_bg_color = Some(Color32::from_rgb(0x0c, 0x20, 0x21));
    visuals.window_fill = SURFACE_HIGH;
    visuals.window_stroke = Stroke::new(1.0, LINE_STRONG);
    visuals.window_corner_radius = CornerRadius::same(18);
    visuals.window_shadow = Shadow {
        offset: [0, 12],
        blur: 32,
        spread: 0,
        color: Color32::from_black_alpha(160),
    };
    visuals.window_highlight_topmost = false;
    visuals.menu_corner_radius = CornerRadius::same(14);
    visuals.panel_fill = INK;
    visuals.popup_shadow = Shadow {
        offset: [0, 8],
        blur: 24,
        spread: 0,
        color: Color32::from_black_alpha(150),
    };
    visuals.selection = egui::style::Selection {
        bg_fill: Color32::from_rgba_unmultiplied(43, 179, 163, 115),
        stroke: Stroke::new(1.0, CREAM),
    };
    visuals.code = egui::style::CodeVisuals {
        bg_color: WATER,
        stroke: Stroke::new(1.0, LINE),
        text_color: Some(CREAM),
        corner_radius: CornerRadius::same(8),
        margin: Margin::symmetric(5, 2),
    };
    visuals.button_frame = true;
    visuals.collapsing_header_frame = false;
    visuals.indent_has_left_vline = false;
    visuals.disabled_alpha = 0.45;

    let radius = CornerRadius::same(12);
    visuals.widgets.noninteractive = egui::style::WidgetVisuals {
        bg_fill: SURFACE_DEEP,
        weak_bg_fill: SURFACE_DEEP,
        bg_stroke: Stroke::new(1.0, LINE),
        fg_stroke: Stroke::new(1.0, CREAM),
        corner_radius: radius,
        expansion: 0.0,
    };
    visuals.widgets.inactive = egui::style::WidgetVisuals {
        bg_fill: SURFACE,
        weak_bg_fill: Color32::from_rgb(0x16, 0x43, 0x45),
        bg_stroke: Stroke::new(1.0, LINE_STRONG),
        fg_stroke: Stroke::new(1.0, CREAM),
        corner_radius: radius,
        expansion: 0.0,
    };
    visuals.widgets.hovered = egui::style::WidgetVisuals {
        bg_fill: Color32::from_rgb(0x1d, 0x55, 0x57),
        weak_bg_fill: AQUA_HOVER,
        bg_stroke: Stroke::new(1.0, TEAL),
        fg_stroke: Stroke::new(1.0, AQUA),
        corner_radius: radius,
        expansion: 0.0,
    };
    visuals.widgets.active = egui::style::WidgetVisuals {
        bg_fill: DARK_TEAL,
        weak_bg_fill: TEAL_HOVER,
        bg_stroke: Stroke::new(1.0, AQUA),
        fg_stroke: Stroke::new(1.0, CREAM),
        corner_radius: radius,
        expansion: 0.0,
    };
    visuals.widgets.open = visuals.widgets.hovered;

    visuals
}

/// A rounded card used for panels, settings sections and empty states.
pub fn card_frame() -> Frame {
    Frame::new()
        .fill(SURFACE_DEEP)
        .stroke(Stroke::new(1.0, LINE))
        .corner_radius(CornerRadius::same(18))
        .inner_margin(Margin::same(18))
}

/// A slightly stronger card for the settings side panel.
pub fn panel_frame() -> Frame {
    Frame::new()
        .fill(Color32::from_rgb(0x0e, 0x2b, 0x2d))
        .stroke(Stroke::new(1.0, LINE_STRONG))
        .corner_radius(CornerRadius::same(18))
        .inner_margin(Margin::same(18))
}

/// A chat bubble. User bubbles are teal and right aligned; assistant bubbles
/// are deep teal and left aligned, matching the phone app.
pub fn bubble_frame(is_user: bool) -> Frame {
    if is_user {
        Frame::new()
            .fill(USER_BUBBLE)
            .stroke(Stroke::new(1.0, USER_BUBBLE_LINE))
            .corner_radius(CornerRadius {
                nw: 20,
                ne: 20,
                sw: 20,
                se: 7,
            })
            .inner_margin(Margin::symmetric(14, 11))
    } else {
        Frame::new()
            .fill(ASSISTANT_BUBBLE)
            .stroke(Stroke::new(1.0, ASSISTANT_BUBBLE_LINE))
            .corner_radius(CornerRadius {
                nw: 7,
                ne: 20,
                sw: 20,
                se: 20,
            })
            .inner_margin(Margin::symmetric(14, 11))
    }
}

/// A code block container.
pub fn code_frame() -> Frame {
    Frame::new()
        .fill(WATER)
        .stroke(Stroke::new(1.0, LINE_STRONG))
        .corner_radius(CornerRadius::same(12))
        .inner_margin(Margin::same(12))
}

/// A neutral notice card (system messages, stopped replies).
pub fn notice_frame() -> Frame {
    Frame::new()
        .fill(Color32::from_rgba_unmultiplied(12, 20, 20, 174))
        .stroke(Stroke::new(1.0, LINE))
        .corner_radius(CornerRadius::same(14))
        .inner_margin(Margin::symmetric(13, 10))
}

/// An error notice card.
pub fn error_frame() -> Frame {
    Frame::new()
        .fill(ERROR_BG)
        .stroke(Stroke::new(1.0, ERROR_LINE))
        .corner_radius(CornerRadius::same(14))
        .inner_margin(Margin::symmetric(13, 10))
}

/// A gold notice card (warnings, setup hints).
pub fn warning_frame() -> Frame {
    Frame::new()
        .fill(GOLD_SOFT)
        .stroke(Stroke::new(1.0, GOLD_LINE))
        .corner_radius(CornerRadius::same(14))
        .inner_margin(Margin::symmetric(13, 10))
}

/// The rounded composer container.
pub fn composer_frame() -> Frame {
    Frame::new()
        .fill(INPUT_FILL)
        .stroke(Stroke::new(1.0, LINE_STRONG))
        .corner_radius(CornerRadius::same(22))
        .inner_margin(Margin::symmetric(14, 10))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_palette_matches_keyhush() {
        assert_eq!(DARK_TEAL.to_srgba_unmultiplied(), [0x14, 0x3c, 0x3f, 255]);
        assert_eq!(TEAL.to_srgba_unmultiplied(), [0x2b, 0xb3, 0xa3, 255]);
        assert_eq!(AQUA.to_srgba_unmultiplied(), [0x9f, 0xf5, 0xe6, 255]);
        assert_eq!(GOLD.to_srgba_unmultiplied(), [0xe0, 0xb0, 0x4a, 255]);
        assert_eq!(CREAM.to_srgba_unmultiplied(), [0xf7, 0xf1, 0xe3, 255]);
        assert_eq!(INK.to_srgba_unmultiplied(), [0x0c, 0x14, 0x14, 255]);
    }

    #[test]
    fn supporting_palette_matches_keyhush() {
        assert_eq!(SURFACE_DEEP.to_srgba_unmultiplied(), [0x0d, 0x27, 0x29, 255]);
        assert_eq!(SURFACE_HIGH.to_srgba_unmultiplied(), [0x17, 0x47, 0x4a, 255]);
        assert_eq!(WATER.to_srgba_unmultiplied(), [0x08, 0x13, 0x14, 255]);
        assert_eq!(TEXT_SOFT.to_srgba_unmultiplied(), [0xe4, 0xee, 0xe7, 255]);
        assert_eq!(MUTED.to_srgba_unmultiplied(), [0xbf, 0xd8, 0xd1, 255]);
        assert_eq!(ERROR.to_srgba_unmultiplied(), [0xff, 0xb9, 0xac, 255]);
    }

    #[test]
    fn translucent_colours_keep_expected_alpha() {
        assert_eq!(LINE.a(), 46);
        assert_eq!(LINE_STRONG.a(), 92);
        assert_eq!(ERROR_BG.a(), 31);
        assert_eq!(ERROR_LINE.a(), 102);
        assert_eq!(GOLD_LINE.a(), 140);
    }

    #[test]
    fn visuals_use_keyhush_surfaces() {
        let visuals = keyhush_visuals();
        assert!(visuals.dark_mode);
        assert_eq!(visuals.panel_fill, INK);
        assert_eq!(visuals.window_fill, SURFACE_HIGH);
        assert_eq!(visuals.override_text_color, Some(CREAM));
        assert_eq!(visuals.widgets.inactive.bg_stroke.color, LINE_STRONG);
        assert_eq!(visuals.widgets.hovered.bg_stroke.color, TEAL);
        assert_eq!(visuals.selection.bg_fill.a(), 115);
    }

    #[test]
    fn frames_are_rounded_and_filled() {
        let user = bubble_frame(true);
        assert_eq!(user.corner_radius.se, 7);
        assert_eq!(user.corner_radius.nw, 20);
        assert_eq!(user.fill, USER_BUBBLE);

        let assistant = bubble_frame(false);
        assert_eq!(assistant.corner_radius.nw, 7);
        assert_eq!(assistant.corner_radius.ne, 20);
        assert_eq!(assistant.fill, ASSISTANT_BUBBLE);

        let code = code_frame();
        assert_eq!(code.fill, WATER);
        assert_eq!(code.corner_radius, CornerRadius::same(12));
    }
}
