//! Shared identifiers, paths, defaults, and setting keys.

pub const BUNDLE_ID: &str = "dev.tote.desktop";
pub const DB_FILENAME: &str = "tote.db";
pub const IMAGES_DIRNAME: &str = "images";
pub const LOGS_DIRNAME: &str = "logs";

pub const DEFAULT_SHORTCUT: &str = "Super+Alt+V";
pub const DEFAULT_HISTORY_LIMIT: usize = 1000;
pub const DEFAULT_AI_EFFORT_QUICK: &str = "low";
pub const DEFAULT_AI_EFFORT_COMPLEX: &str = "medium";
pub const DEFAULT_AI_TRANSLATE_TARGET: &str = "Spanish";
pub const MCP_AGENT_SOURCE_APP: &str = "MCP Agent";
pub const CONTEXT_BUNDLE_SOURCE_APP: &str = "Context Bundle";
pub const DEFAULT_COLLECTIONS: &[&str] = &["Work", "Notes", "Commands", "Prompts", "Read later"];

pub const DEFAULT_IGNORED_APPS: &[&str] = &[
    "1password",
    "bitwarden",
    "keepassxc",
    "keepass",
    "org.gnome.world.secrets",
    "secrets",
    "seahorse",
    "kwallet",
    "protonpass",
    "proton pass",
    "enpass",
    "dashlane",
    "lastpass",
    "nordpass",
    "roboform",
    "vaultwarden",
    "ente auth",
    "enteauth",
    "keychain access",
    "pinentry",
    "gcr-prompter",
    "polkit",
];

pub mod setting_keys {
    pub const IGNORED_APPS: &str = "ignored_apps";
    pub const HISTORY_LIMIT: &str = "history_limit";
    pub const GLOBAL_SHORTCUT: &str = "global_shortcut";
    pub const WINDOW_MODE: &str = "window_mode";
    pub const WINDOW_SIZE: &str = "window_size";
    pub const CLICK_TO_COPY: &str = "click_to_copy";
    pub const CLIP_SORT_ORDER: &str = "clip_sort_order";
    pub const SHOW_SHORTCUT_BAR: &str = "show_shortcut_bar";
    pub const AUTOSTART: &str = "autostart";
    pub const OPEN_AT_CURSOR: &str = "open_at_cursor";
    pub const MCP_ALLOW_READ_LATEST: &str = "mcp_allow_read_latest";
    pub const MCP_PENDING_COPY: &str = "mcp_pending_copy";
    pub const MCP_LAST_UPDATED_MS: &str = "mcp_last_updated_ms";
    pub const ACTIVE_BUNDLE: &str = "active_bundle";
    pub const COLLECTION_ORDER: &str = "collection_order";
    pub const COLLECTIONS_SEEDED: &str = "collections_seeded";
    pub const AI_PROVIDER: &str = "ai_provider";
    pub const AI_API_KEY: &str = "ai_api_key";
    pub const AI_BASE_URL: &str = "ai_base_url";
    pub const AI_MODEL: &str = "ai_model";
    pub const AI_MODEL_QUICK: &str = "ai_model_quick";
    pub const AI_MODEL_COMPLEX: &str = "ai_model_complex";
    pub const AI_EFFORT_QUICK: &str = "ai_effort_quick";
    pub const AI_EFFORT_COMPLEX: &str = "ai_effort_complex";
    pub const AI_TRANSLATE_TARGET: &str = "ai_translate_target";
    pub const AI_VISION_ENABLED: &str = "ai_vision_enabled";
    pub const AI_CUSTOM_ACTIONS: &str = "ai_custom_actions";
}
