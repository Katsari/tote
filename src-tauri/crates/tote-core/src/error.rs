use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum ToteError {
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("clipboard error: {0}")]
    Clipboard(String),
    #[error("window error: {0}")]
    Window(String),
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("unsupported: {0}")]
    Unsupported(String),
    #[error("updater error: {0}")]
    Updater(String),
    #[error("internal state lock poisoned")]
    LockPoisoned,
}

impl Serialize for ToteError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type ToteResult<T> = Result<T, ToteError>;
