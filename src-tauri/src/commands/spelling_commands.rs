//! The words a user added to the spelling dictionary ("Add to dictionary" in a note), kept in one
//! text file in the app's data folder, one word a line. They're the writer's words, not a vault's,
//! so every vault shares them, and resetting the settings leaves them alone.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::services::fs::atomic_write;

const WORDS_FILE: &str = "spelling-words.txt";

#[tauri::command]
pub fn read_spelling_words(app: AppHandle) -> Result<Vec<String>, String> {
    read_words(&words_path(&app)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn add_spelling_word(app: AppHandle, word: String) -> Result<(), String> {
    add_word(&words_path(&app)?, &word).map_err(|e| e.to_string())
}

fn words_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(WORDS_FILE))
}

fn read_words(path: &Path) -> io::Result<Vec<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(text
            .lines()
            .map(str::trim)
            .filter(|w| !w.is_empty())
            .map(String::from)
            .collect()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

// a word already kept, or one that isn't a single line, changes nothing
fn add_word(path: &Path, word: &str) -> io::Result<()> {
    let word = word.trim();
    if word.is_empty() || word.contains(['\n', '\r']) {
        return Ok(());
    }
    let mut words = read_words(path)?;
    if words.iter().any(|w| w == word) {
        return Ok(());
    }
    words.push(word.to_string());
    atomic_write(path, format!("{}\n", words.join("\n")).as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words_at(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("limestone-spelling-test-{name}"));
        let _ = fs::remove_dir_all(&dir);
        dir.join(WORDS_FILE)
    }

    #[test]
    fn no_file_reads_as_no_words() {
        assert!(read_words(&words_at("missing")).unwrap().is_empty());
    }

    #[test]
    fn adding_keeps_order_and_skips_repeats() {
        let path = words_at("add");
        add_word(&path, "limestone").unwrap();
        add_word(&path, "aragonite").unwrap();
        add_word(&path, "limestone").unwrap();
        assert_eq!(read_words(&path).unwrap(), ["limestone", "aragonite"]);
        assert_eq!(fs::read_to_string(&path).unwrap(), "limestone\naragonite\n");
    }

    #[test]
    fn blank_and_multiline_words_are_not_kept() {
        let path = words_at("odd");
        add_word(&path, "  ").unwrap();
        add_word(&path, "two\nwords").unwrap();
        assert!(read_words(&path).unwrap().is_empty());
    }
}
