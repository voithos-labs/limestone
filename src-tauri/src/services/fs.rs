use atomicwrites::{AtomicFile, OverwriteBehavior::AllowOverwrite};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use uuid::Uuid;

fn invalid(what: &str, value: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        format!("invalid {what}: {value}"),
    )
}

fn is_contained(rel: &str) -> bool {
    !rel.is_empty()
        && !rel.contains('\\')
        && Path::new(rel)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

pub fn validate_file_name(name: &str) -> io::Result<()> {
    if !is_contained(name) || name.contains('/') {
        return Err(invalid("file name", name));
    }
    Ok(())
}

pub fn resolve_in_source(root: &Path, rel: &str) -> io::Result<PathBuf> {
    if !is_contained(rel) {
        return Err(invalid("path", rel));
    }
    Ok(root.join(rel))
}

pub fn clean_location(raw: &str) -> io::Result<String> {
    let cleaned = raw.trim().trim_matches(['/', '\\']).to_string();
    if !cleaned.is_empty() && !is_contained(&cleaned) {
        return Err(invalid("folder path", raw));
    }
    Ok(cleaned)
}

pub const META_FILE: &str = "meta.json";
pub const TEXT_FILE: &str = "text.json";

pub fn docs_root(source_path: &Path) -> PathBuf {
    source_path.join(".limestone").join("docs")
}

pub fn doc_dir(source_path: &Path, doc_id: &str) -> PathBuf {
    docs_root(source_path).join(doc_id)
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Default)]
pub struct DocMeta {
    pub rel_path: String,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtime: Option<i64>,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub fields: Value,
    // sync state object
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub sync: Value,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub theirs: Vec<String>,
}

pub fn read_meta(dir: &Path) -> Option<DocMeta> {
    serde_json::from_slice(&fs::read(dir.join(META_FILE)).ok()?).ok()
}

pub fn write_meta(dir: &Path, meta: &DocMeta) -> io::Result<()> {
    atomic_write(&dir.join(META_FILE), &serde_json::to_vec(meta)?)
}

static META_LOCK: Mutex<()> = Mutex::new(());

fn lock_meta() -> MutexGuard<'static, ()> {
    META_LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn set_meta_sync(dir: &Path, seed: Option<DocMeta>, sync: Value) -> io::Result<()> {
    let _guard = lock_meta();
    let Some(mut meta) = read_meta(dir).or(seed) else {
        return Err(io::Error::new(io::ErrorKind::NotFound, "no document meta"));
    };
    meta.sync = sync;
    write_meta(dir, &meta)
}

pub fn set_meta_theirs(dir: &Path, seed: DocMeta, theirs: Vec<String>) -> io::Result<()> {
    let _guard = lock_meta();
    let meta = read_meta(dir).unwrap_or(seed);
    write_meta(dir, &DocMeta { theirs, ..meta })
}

pub fn has_history(dir: &Path) -> bool {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| e.file_name() != META_FILE && e.file_name() != TEXT_FILE)
}

pub fn outlives_file(dir: &Path) -> bool {
    has_history(dir) || read_meta(dir).is_some_and(|m| !m.sync.is_null())
}

#[derive(Serialize, Deserialize)]
struct DocText {
    size: u64,
    mtime: i64,
    pages: Vec<String>,
}

pub fn read_text(source_path: &Path, doc_id: &str, rel_path: &str) -> Option<Vec<String>> {
    let bytes = fs::read(doc_dir(source_path, doc_id).join(TEXT_FILE)).ok()?;
    let text: DocText = serde_json::from_slice(&bytes).ok()?;
    let file = source_path.join(rel_path);
    let current = fs::metadata(&file).ok()?.len() == text.size && mtime_ms(&file)? == text.mtime;
    current.then_some(text.pages)
}

pub fn write_text(
    source_path: &Path,
    doc_id: &str,
    rel_path: &str,
    pages: Vec<String>,
) -> io::Result<()> {
    let file = source_path.join(rel_path);
    let text = DocText {
        size: fs::metadata(&file)?.len(),
        mtime: mtime_ms(&file).unwrap_or(0),
        pages,
    };
    ensure_writable(source_path)?;
    atomic_write(
        &doc_dir(source_path, doc_id).join(TEXT_FILE),
        &serde_json::to_vec(&text)?,
    )
}

pub fn newest_change_ms(dir: &Path) -> i64 {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.metadata().ok()?.modified().ok())
        .filter_map(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .max()
        .unwrap_or(0)
}

pub fn repath_meta(source_path: &Path, doc_id: &str, rel_path: &str) -> io::Result<()> {
    let dir = doc_dir(source_path, doc_id);
    let _guard = lock_meta();
    match read_meta(&dir) {
        Some(meta) if meta.rel_path != rel_path => write_meta(
            &dir,
            &DocMeta {
                rel_path: rel_path.to_string(),
                ..meta
            },
        ),
        _ => Ok(()),
    }
}

const GITIGNORE: &[u8] = b"docs/\nshare.json\n";

pub fn ensure_writable(source_path: &Path) -> io::Result<()> {
    let ignore = source_path.join(".limestone").join(".gitignore");
    let written = || fs::read(&ignore).is_ok_and(|current| current == GITIGNORE);
    if written() {
        return Ok(());
    }
    match atomic_write(&ignore, GITIGNORE) {
        Err(_) if written() => Ok(()),
        result => result,
    }
}

pub fn rewrite_meta(
    source_path: &Path,
    doc_id: &str,
    rel_path: &str,
    mutate: impl FnOnce(&mut Value),
) -> io::Result<()> {
    let dir = doc_dir(source_path, doc_id);
    let _guard = lock_meta();
    let existing = read_meta(&dir);
    let mut fields = match existing.as_ref().map(|m| &m.fields) {
        Some(Value::Object(map)) => Value::Object(map.clone()),
        _ => Value::Object(Map::new()),
    };
    mutate(&mut fields);
    let empty = fields.as_object().is_none_or(Map::is_empty);
    if existing.is_none() && empty {
        return Ok(());
    }
    let file = source_path.join(rel_path);
    let next = DocMeta {
        rel_path: rel_path.to_string(),
        created_at: existing.as_ref().map_or_else(
            || birth_ms(&file).or_else(|| mtime_ms(&file)).unwrap_or(0),
            |m| m.created_at,
        ),
        size: fs::metadata(&file).ok().map(|m| m.len()),
        mtime: mtime_ms(&file),
        fields: if empty { Value::Null } else { fields },
        sync: existing.as_ref().map_or(Value::Null, |m| m.sync.clone()),
        theirs: existing.as_ref().map_or(Vec::new(), |m| m.theirs.clone()),
    };
    if existing.as_ref() == Some(&next) {
        return Ok(());
    }
    if existing.is_none() {
        ensure_writable(source_path)?;
    }
    write_meta(&dir, &next)
}

pub fn touch_meta(source_path: &Path, doc_id: &str) -> io::Result<()> {
    let path = doc_dir(source_path, doc_id).join(META_FILE);
    match fs::read(&path) {
        Ok(bytes) => atomic_write(&path, &bytes),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

pub fn birth_ms(path: &Path) -> Option<i64> {
    let created = fs::metadata(path).ok()?.created().ok()?;
    let since = created.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(since.as_millis() as i64)
}

pub fn move_dir(from: &Path, to: &Path) -> io::Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        if entry.file_type()?.is_file() {
            fs::copy(entry.path(), to.join(entry.file_name()))?;
        }
    }
    fs::remove_dir_all(from)
}

fn slashed(rel: &Path) -> String {
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn same_bytes(a: &Path, b: &Path) -> bool {
    let sizes = (
        fs::metadata(a).map(|m| m.len()),
        fs::metadata(b).map(|m| m.len()),
    );
    matches!(sizes, (Ok(x), Ok(y)) if x == y)
        && matches!((fs::read(a), fs::read(b)), (Ok(x), Ok(y)) if x == y)
}

fn replace_file(from: &Path, to: &Path) -> io::Result<()> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to)?;
    if let Ok(time) = fs::metadata(from).and_then(|m| m.modified()) {
        let _ = fs::File::options()
            .write(true)
            .open(to)
            .and_then(|f| f.set_modified(time));
    }
    fs::remove_file(from)
}

fn prune(dir: &Path) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            prune(&entry.path())?;
        }
    }
    fs::remove_dir(dir)
}

struct Merge<'a> {
    from: &'a Path,
    to: &'a Path,
    guest: bool,
    held: HashMap<String, PathBuf>,
}

impl Merge<'_> {
    fn free(&self, rel: &Path) -> PathBuf {
        let stem = rel.file_stem().unwrap_or_default().to_string_lossy();
        let ext = rel.extension().map(|e| e.to_string_lossy());
        let mut n = 2;
        loop {
            let name = match &ext {
                Some(ext) => format!("{stem} ({n}).{ext}"),
                None => format!("{stem} ({n})"),
            };
            let candidate = rel.with_file_name(name);
            if !self.to.join(&candidate).exists() && !self.from.join(&candidate).exists() {
                return candidate;
            }
            n += 1;
        }
    }

    fn repath(&self, rel: &Path, free: &Path) -> io::Result<()> {
        let Some(dir) = self.held.get(&slashed(rel).to_lowercase()) else {
            return Ok(());
        };
        match read_meta(dir) {
            Some(meta) => write_meta(
                dir,
                &DocMeta {
                    rel_path: slashed(free),
                    ..meta
                },
            ),
            None => Ok(()),
        }
    }

    fn set_aside(&self, rel: &Path) -> io::Result<()> {
        let free = self.free(rel);
        fs::rename(self.to.join(rel), self.to.join(&free))?;
        self.repath(rel, &free)
    }

    fn carry(&self, dir: &Path) -> io::Result<()> {
        let mut entries = fs::read_dir(dir)?.collect::<io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name() != ".limestone");
        for entry in entries {
            let path = entry.path();
            let rel = path.strip_prefix(self.from).unwrap_or(&path);
            let mut dest = self.to.join(rel);
            let internal = rel.starts_with(".limestone");
            if entry.file_type()?.is_dir() {
                if dest.is_file() {
                    self.set_aside(rel)?;
                }
                if !dest.exists() && fs::rename(&path, &dest).is_ok() {
                    continue;
                }
                fs::create_dir_all(&dest)?;
                self.carry(&path)?;
                continue;
            }
            if internal
                && dest.exists()
                && KEPT_STATE
                    .iter()
                    .any(|k| rel == Path::new(".limestone").join(k))
            {
                fs::remove_file(&path)?;
                continue;
            }
            if !internal && dest.exists() {
                if dest.is_file() && same_bytes(&path, &dest) {
                    if self.guest {
                        fs::remove_file(&path)?;
                        continue;
                    }
                } else if self.guest {
                    let free = self.free(rel);
                    self.repath(rel, &free)?;
                    dest = self.to.join(free);
                } else {
                    self.set_aside(rel)?;
                }
            }
            replace_file(&path, &dest)?;
        }
        Ok(())
    }
}

const KEPT_STATE: [&str; 2] = ["config.json", ".gitignore"];

fn yield_state(side: &Path, keeper: &Path, lands: &Path) -> io::Result<HashMap<String, PathBuf>> {
    let mut held = HashMap::new();
    for entry in fs::read_dir(docs_root(side))
        .into_iter()
        .flatten()
        .flatten()
    {
        let dir = entry.path();
        if docs_root(keeper).join(entry.file_name()).exists() {
            if side != lands {
                fs::remove_dir_all(&dir)?;
            }
            continue;
        }
        let Some(meta) = read_meta(&dir) else {
            continue;
        };
        if !meta.sync.is_null() {
            set_meta_sync(&dir, None, Value::Null)?;
        }
        held.insert(
            meta.rel_path.to_lowercase(),
            docs_root(lands).join(entry.file_name()),
        );
    }
    for entry in fs::read_dir(side.join(".limestone"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let kept = KEPT_STATE.iter().any(|k| entry.file_name() == *k);
        if !kept && entry.file_type().is_ok_and(|t| t.is_file()) {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(held)
}

pub fn merge_source(from: &Path, to: &Path, id: &str, guest: bool) -> io::Result<()> {
    let empty = match fs::read_dir(to) {
        Ok(mut entries) => entries.next().is_none(),
        Err(_) => true,
    };
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    if empty && !guest {
        let _ = fs::remove_dir(to);
        if fs::rename(from, to).is_ok() {
            return Ok(());
        }
    }
    fs::create_dir_all(to)?;
    let marker = to.join(".limestone").join("synced");
    let ours = fs::read_to_string(marker).is_ok_and(|text| text.trim() == id);
    let held = if guest {
        yield_state(from, to, to)?
    } else if ours {
        HashMap::new()
    } else {
        yield_state(to, from, to)?
    };
    Merge {
        from,
        to,
        guest,
        held,
    }
    .carry(from)?;
    prune(from)
}

pub fn mtime_ms(path: &Path) -> Option<i64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let since = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(since.as_millis() as i64)
}

pub fn atomic_write(path: &Path, content: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    AtomicFile::new(path, AllowOverwrite).write(|f| f.write_all(content))?;
    Ok(())
}

/// fast write, basically atomic to the cache not the drive, does not wait for final confirmation (no fsync)
pub fn fast_write(path: &Path, content: &[u8]) -> io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    // Temp lives in the destination directory so the rename stays on one filesystem for similar atomic trait
    let tmp = parent.join(format!(".{}.lstmp", Uuid::new_v4()));
    fs::write(&tmp, content)?;
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

pub fn is_taken(src: &Path, dest: &Path) -> bool {
    dest.exists() && fs::canonicalize(src).ok() != fs::canonicalize(dest).ok()
}

pub fn move_file(src: &Path, dest: &Path) -> io::Result<()> {
    if is_taken(src, dest) {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "destination exists",
        ));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::rename(src, dest) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(src, dest)?;
            fs::remove_file(src)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_synced_note_outlives_its_file_without_history() {
        let dir = std::env::temp_dir().join(format!("ls-outlives-{}", std::process::id()));
        let mut meta = DocMeta {
            rel_path: "empty.md".into(),
            ..Default::default()
        };
        write_meta(&dir, &meta).unwrap();
        assert!(!outlives_file(&dir));

        meta.sync = serde_json::json!({ "rev": 1 });
        write_meta(&dir, &meta).unwrap();
        assert!(!has_history(&dir));
        assert!(outlives_file(&dir));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn move_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("ls-move-{}", std::process::id()));
        fs::create_dir_all(dir.join("a")).unwrap();
        fs::create_dir_all(dir.join("b")).unwrap();
        let moving = dir.join("a/ideas.md");
        let resident = dir.join("b/ideas.md");
        fs::write(&moving, "moving").unwrap();
        fs::write(&resident, "resident").unwrap();

        let err = move_file(&moving, &resident).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(&moving).unwrap(), "moving");
        assert_eq!(fs::read_to_string(&resident).unwrap(), "resident");

        let free = dir.join("b/new/ideas 2.md");
        move_file(&moving, &free).unwrap();
        assert!(!moving.exists());
        assert_eq!(fs::read_to_string(&free).unwrap(), "moving");
        assert_eq!(fs::read_to_string(&resident).unwrap(), "resident");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn meta_round_trips_and_is_absent_until_written() {
        let dir = std::env::temp_dir().join(format!("ls-meta-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(read_meta(&dir), None);
        let meta = DocMeta {
            rel_path: "notes/a.md".into(),
            created_at: 1700000000000,
            ..Default::default()
        };
        write_meta(&dir, &meta).unwrap();
        assert_eq!(read_meta(&dir), Some(meta));

        let root = dir.join("root");
        let keyed = doc_dir(&root, "doc-1");
        repath_meta(&root, "doc-1", "b.md").unwrap();
        assert_eq!(read_meta(&keyed), None);
        write_meta(
            &keyed,
            &DocMeta {
                rel_path: "a.md".into(),
                created_at: 5,
                ..Default::default()
            },
        )
        .unwrap();
        repath_meta(&root, "doc-1", "b.md").unwrap();
        assert_eq!(
            read_meta(&keyed),
            Some(DocMeta {
                rel_path: "b.md".into(),
                created_at: 5,
                ..Default::default()
            })
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn meta_sync_survives_repath_and_field_rewrites() {
        let root = std::env::temp_dir().join(format!("ls-meta-sync-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.pdf"), b"%PDF-1.7").unwrap();
        let sync = serde_json::json!({ "rev": 3, "cursor": 41 });
        let meta = DocMeta {
            rel_path: "a.pdf".into(),
            created_at: 5,
            sync: sync.clone(),
            ..Default::default()
        };
        write_meta(&doc_dir(&root, "doc-1"), &meta).unwrap();
        repath_meta(&root, "doc-1", "b.pdf").unwrap();
        fs::rename(root.join("a.pdf"), root.join("b.pdf")).unwrap();
        rewrite_meta(&root, "doc-1", "b.pdf", |f| {
            f["tags"] = serde_json::json!(["x"])
        })
        .unwrap();
        let after = read_meta(&doc_dir(&root, "doc-1")).unwrap();
        assert_eq!(after.rel_path, "b.pdf");
        assert_eq!(after.fields["tags"][0], "x");
        assert_eq!(after.sync, sync);
        let next = serde_json::json!({ "rev": 4, "cursor": 50 });
        set_meta_sync(&doc_dir(&root, "doc-1"), None, next.clone()).unwrap();
        let saved = read_meta(&doc_dir(&root, "doc-1")).unwrap();
        assert_eq!(saved.sync, next);
        assert_eq!(saved.fields, after.fields);
        assert_eq!(saved.rel_path, "b.pdf");
        assert!(set_meta_sync(&doc_dir(&root, "doc-2"), None, next.clone()).is_err());
        let seed = DocMeta {
            rel_path: "c.md".into(),
            created_at: 9,
            ..Default::default()
        };
        set_meta_sync(&doc_dir(&root, "doc-2"), Some(seed), next.clone()).unwrap();
        let seeded = read_meta(&doc_dir(&root, "doc-2")).unwrap();
        assert_eq!((seeded.rel_path.as_str(), seeded.sync), ("c.md", next));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn meta_theirs_survives_a_reset_and_every_rewrite() {
        let root = std::env::temp_dir().join(format!("limestone_theirs_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let dir = doc_dir(&root, "doc-1");
        let seed = || DocMeta {
            rel_path: "a.md".into(),
            created_at: 7,
            ..Default::default()
        };
        let theirs = vec!["assets/x.png".to_string()];

        set_meta_theirs(&dir, seed(), theirs.clone()).unwrap();
        set_meta_sync(&dir, None, serde_json::json!({ "rev": 1 })).unwrap();
        repath_meta(&root, "doc-1", "b.md").unwrap();
        rewrite_meta(&root, "doc-1", "b.md", |f| f["k"] = 1.into()).unwrap();
        set_meta_sync(&dir, None, Value::Null).unwrap();

        let meta = read_meta(&dir).unwrap();
        assert_eq!((meta.rel_path.as_str(), meta.created_at), ("b.md", 7));
        assert_eq!(meta.theirs, theirs);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn meta_fields_are_lazy_and_record_the_file_they_describe() {
        let root = std::env::temp_dir().join(format!("ls-meta-fm-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("a")).unwrap();
        fs::write(root.join("a/doc.pdf"), b"%PDF-1.7").unwrap();
        rewrite_meta(&root, "doc-1", "a/doc.pdf", |_| {}).unwrap();
        assert_eq!(read_meta(&doc_dir(&root, "doc-1")), None);
        rewrite_meta(&root, "doc-1", "a/doc.pdf", |fm| {
            fm.as_object_mut()
                .unwrap()
                .insert("tags".into(), serde_json::json!(["exam"]));
        })
        .unwrap();
        let meta = read_meta(&doc_dir(&root, "doc-1")).unwrap();
        assert_eq!(meta.rel_path, "a/doc.pdf");
        assert_eq!(meta.size, Some(8));
        assert_eq!(meta.mtime, mtime_ms(&root.join("a/doc.pdf")));
        assert_eq!(meta.fields, serde_json::json!({ "tags": ["exam"] }));
        rewrite_meta(&root, "doc-1", "a/doc.pdf", |fm| {
            fm.as_object_mut().unwrap().clear();
        })
        .unwrap();
        let meta = read_meta(&doc_dir(&root, "doc-1")).unwrap();
        assert_eq!(meta.fields, Value::Null);
        let _ = fs::remove_dir_all(&root);
    }

    fn merge_tmp(name: &str) -> PathBuf {
        let tmp = std::env::temp_dir().join(format!("ls-merge-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        tmp
    }

    fn put(path: PathBuf, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn meta_at(rel_path: &str, sync: Value) -> String {
        serde_json::json!({ "rel_path": rel_path, "created_at": 1, "sync": sync }).to_string()
    }

    #[test]
    fn merge_source_into_an_empty_folder_moves_everything() {
        let tmp = merge_tmp("empty");
        let (from, to) = (tmp.join("from"), tmp.join("deep/to"));
        put(from.join("a.md"), "a");
        put(from.join("sub/b.md"), "b");
        put(from.join(".limestone/synced"), "S");
        put(
            from.join(".limestone/docs/d1/meta.json"),
            &meta_at("a.md", serde_json::json!({ "rev": 3 })),
        );
        fs::create_dir_all(&to).unwrap();

        merge_source(&from, &to, "S", false).unwrap();

        assert!(!from.exists());
        assert_eq!(fs::read_to_string(to.join("a.md")).unwrap(), "a");
        assert_eq!(fs::read_to_string(to.join("sub/b.md")).unwrap(), "b");
        assert_eq!(
            fs::read_to_string(to.join(".limestone/synced")).unwrap(),
            "S"
        );
        let meta = read_meta(&doc_dir(&to, "d1")).unwrap();
        assert_eq!(meta.sync, serde_json::json!({ "rev": 3 }));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn merge_source_joins_a_folder_without_losing_either_side() {
        let tmp = merge_tmp("join");
        let (from, to) = (tmp.join("from"), tmp.join("to"));
        put(from.join("todo.md"), "mine");
        put(from.join("same.md"), "equal");
        put(from.join("sub/new.md"), "new");
        put(from.join(".limestone/synced"), "S");
        put(from.join(".limestone/assets.json"), "{\"mine\":1}");
        put(from.join(".limestone/config.json"), "{\"mine\":true}");
        put(
            from.join(".limestone/docs/d1/meta.json"),
            &meta_at("todo.md", serde_json::json!({ "rev": 3 })),
        );
        put(from.join(".limestone/docs/d1/chunk"), "h");
        put(to.join("todo.md"), "theirs");
        put(to.join("same.md"), "equal");
        put(to.join("sub/old.md"), "old");
        put(to.join("todo (2).md"), "taken");
        put(to.join(".limestone/assets.json"), "{\"theirs\":1}");
        put(to.join(".limestone/folders.json"), "{}");
        put(to.join(".limestone/config.json"), "{\"theirs\":true}");
        put(
            to.join(".limestone/docs/d2/meta.json"),
            &meta_at("todo.md", serde_json::json!({ "rev": 9 })),
        );
        put(
            to.join(".limestone/docs/d3/meta.json"),
            &meta_at("sub/old.md", Value::Null),
        );

        merge_source(&from, &to, "S", false).unwrap();

        assert!(!from.exists());
        assert_eq!(fs::read_to_string(to.join("todo.md")).unwrap(), "mine");
        assert_eq!(
            fs::read_to_string(to.join("todo (3).md")).unwrap(),
            "theirs"
        );
        assert_eq!(fs::read_to_string(to.join("todo (2).md")).unwrap(), "taken");
        assert_eq!(fs::read_to_string(to.join("same.md")).unwrap(), "equal");
        assert!(!to.join("same (2).md").exists());
        assert_eq!(fs::read_to_string(to.join("sub/new.md")).unwrap(), "new");
        assert_eq!(fs::read_to_string(to.join("sub/old.md")).unwrap(), "old");
        assert_eq!(
            fs::read_to_string(to.join(".limestone/synced")).unwrap(),
            "S"
        );
        assert_eq!(
            fs::read_to_string(to.join(".limestone/assets.json")).unwrap(),
            "{\"mine\":1}"
        );
        assert!(!to.join(".limestone/folders.json").exists());
        assert_eq!(
            fs::read_to_string(to.join(".limestone/config.json")).unwrap(),
            "{\"theirs\":true}"
        );
        let mine = read_meta(&doc_dir(&to, "d1")).unwrap();
        assert_eq!(
            (mine.rel_path.as_str(), &mine.sync),
            ("todo.md", &serde_json::json!({ "rev": 3 }))
        );
        assert!(doc_dir(&to, "d1").join("chunk").exists());
        let theirs = read_meta(&doc_dir(&to, "d2")).unwrap();
        assert_eq!(
            (theirs.rel_path.as_str(), &theirs.sync),
            ("todo (3).md", &Value::Null)
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn merge_source_resumed_keeps_its_own_sync_state() {
        let tmp = merge_tmp("resume");
        let (from, to) = (tmp.join("from"), tmp.join("to"));
        put(from.join("b.md"), "b");
        put(to.join("a.md"), "a");
        put(to.join(".limestone/synced"), "S");
        put(to.join(".limestone/assets.json"), "{\"mine\":1}");
        put(
            to.join(".limestone/docs/d1/meta.json"),
            &meta_at("a.md", serde_json::json!({ "rev": 3 })),
        );

        merge_source(&from, &to, "S", false).unwrap();

        assert_eq!(fs::read_to_string(to.join("b.md")).unwrap(), "b");
        assert_eq!(
            fs::read_to_string(to.join(".limestone/assets.json")).unwrap(),
            "{\"mine\":1}"
        );
        assert_eq!(
            read_meta(&doc_dir(&to, "d1")).unwrap().sync,
            serde_json::json!({ "rev": 3 })
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn merge_source_as_a_guest_leaves_the_synced_side_alone() {
        let tmp = merge_tmp("guest");
        let (from, to) = (tmp.join("from"), tmp.join("to"));
        put(from.join("todo.md"), "guest");
        put(from.join("same.md"), "equal");
        put(from.join("new.md"), "new");
        put(from.join(".limestone/assets.json"), "{\"guest\":1}");
        put(
            from.join(".limestone/docs/g1/meta.json"),
            &meta_at("todo.md", serde_json::json!({ "rev": 9 })),
        );
        put(to.join("todo.md"), "synced");
        put(to.join("same.md"), "equal");
        put(to.join(".limestone/synced"), "L");
        put(to.join(".limestone/assets.json"), "{\"synced\":1}");
        put(
            to.join(".limestone/docs/d1/meta.json"),
            &meta_at("todo.md", serde_json::json!({ "rev": 3 })),
        );

        merge_source(&from, &to, "S", true).unwrap();

        assert!(!from.exists());
        assert_eq!(fs::read_to_string(to.join("todo.md")).unwrap(), "synced");
        assert_eq!(fs::read_to_string(to.join("todo (2).md")).unwrap(), "guest");
        assert!(!to.join("same (2).md").exists());
        assert_eq!(fs::read_to_string(to.join("new.md")).unwrap(), "new");
        assert_eq!(
            fs::read_to_string(to.join(".limestone/synced")).unwrap(),
            "L"
        );
        assert_eq!(
            fs::read_to_string(to.join(".limestone/assets.json")).unwrap(),
            "{\"synced\":1}"
        );
        let kept = read_meta(&doc_dir(&to, "d1")).unwrap();
        assert_eq!(kept.sync, serde_json::json!({ "rev": 3 }));
        let guest = read_meta(&doc_dir(&to, "g1")).unwrap();
        assert_eq!(
            (guest.rel_path.as_str(), &guest.sync),
            ("todo (2).md", &Value::Null)
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn move_dir_carries_every_file_and_removes_the_old_dir() {
        let tmp = std::env::temp_dir().join(format!("ls-movedir-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let from = tmp.join("a/.limestone/docs/doc");
        let to = tmp.join("b/.limestone/docs/doc");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("h1"), b"one").unwrap();
        fs::write(from.join("h2"), b"two").unwrap();

        move_dir(&from, &to).unwrap();

        assert!(!from.exists());
        assert_eq!(fs::read(to.join("h1")).unwrap(), b"one");
        assert_eq!(fs::read(to.join("h2")).unwrap(), b"two");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn accepts_plain_names() {
        for name in ["note.md", "a b.md", ".hidden.md", "..leading.md", "n..md"] {
            assert!(validate_file_name(name).is_ok(), "{name}");
        }
    }

    #[test]
    fn rejects_traversal_and_separators() {
        for name in [
            "",
            ".",
            "..",
            "../evil.md",
            "..",
            "a/b.md",
            "a\\b.md",
            "/etc/passwd",
            "\\\\server\\share\\x.md",
            "./x.md",
            "sub/../../x.md",
        ] {
            assert!(validate_file_name(name).is_err(), "{name:?}");
        }
    }

    #[test]
    fn rejects_absolute_windows_path() {
        assert!(validate_file_name("C:/Windows/x.md").is_err());
        assert!(validate_file_name("C:\\Windows\\x.md").is_err());
    }

    #[test]
    fn resolve_joins_nested_paths() {
        let root = Path::new("/vault");
        assert_eq!(
            resolve_in_source(root, "a/b/c.md").unwrap(),
            Path::new("/vault/a/b/c.md")
        );
        assert_eq!(
            resolve_in_source(root, "note.md").unwrap(),
            Path::new("/vault/note.md")
        );
        assert_eq!(
            resolve_in_source(root, "a/./b.md").unwrap(),
            Path::new("/vault/a/b.md")
        );
    }

    #[test]
    fn resolve_rejects_escapes() {
        let root = Path::new("/vault");
        for rel in [
            "",
            "..",
            "../out.md",
            "a/../../out.md",
            "/etc/passwd",
            "./x.md",
            "..\\out.md",
            "a\\b.md",
        ] {
            assert!(resolve_in_source(root, rel).is_err(), "{rel:?}");
        }
    }

    #[test]
    fn containment_check_still_allows_existing_odd_names() {
        assert!(resolve_in_source(Path::new("/vault"), "notes/a:b.md").is_ok());
    }

    #[test]
    fn clean_location_normalizes_and_allows_root() {
        assert_eq!(clean_location("").unwrap(), "");
        assert_eq!(clean_location("   ").unwrap(), "");
        assert_eq!(clean_location("assets").unwrap(), "assets");
        assert_eq!(clean_location("/assets/").unwrap(), "assets");
        assert_eq!(clean_location("notes/daily").unwrap(), "notes/daily");
    }

    #[test]
    fn clean_location_rejects_escapes() {
        for raw in ["..", "../out", "a/../../out", "a\\b", "note/../.."] {
            assert!(clean_location(raw).is_err(), "{raw:?}");
        }
    }

    #[test]
    fn resolve_never_escapes_root() {
        let root = Path::new("/vault");
        for rel in [
            "..",
            "../out.md",
            "a/../../out.md",
            "/etc/passwd",
            "C:/Windows/x.md",
            "C:\\Windows\\x.md",
            "\\\\server\\share\\x.md",
            "a/./b.md",
            "....//420/....//out.md",
        ] {
            if let Ok(p) = resolve_in_source(root, rel) {
                assert!(p.starts_with(root), "{rel:?} -> {p:?}");
                assert!(
                    !p.components().any(|c| matches!(c, Component::ParentDir)),
                    "{rel:?} -> {p:?}"
                );
            }
        }
    }
}
