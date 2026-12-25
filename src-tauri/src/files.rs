use crate::config::{read_config, write_config, PROJECT_FILE_NAME};
use crate::model::{uid, Data, LoadedProject, SaveRequest, SaveResult, SavedFile, Snapshot, Source};
use crate::yaml::parse_source;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Workspace {
    pub root: PathBuf,
    pub token: String,
    pub baseline: Vec<SavedFile>,
    pub config_text: String,
    pub folders: Vec<String>,
    pub display: bool,
}

pub fn digest(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub fn safe_name(name: &str) -> bool {
    if name.is_empty()
        || Path::new(name).is_absolute()
        || name.starts_with('/')
        || name.starts_with('\\')
    {
        return false;
    }
    name.split('/').all(|p| {
        !p.is_empty()
            && p != "."
            && p != ".."
            && !p
                .chars()
                .any(|c| c == ':' || c == '\\' || (c as u32) <= 0x1f)
    })
}

pub fn safe_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if !safe_name(relative) {
        return Err("Project外のパスは使用できません。".to_string());
    }
    let mut current = root.to_path_buf();
    for part in relative.split('/') {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err("シンボリックリンクは変更しません。".to_string());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(current)
}

pub(crate) fn atomic_write(file: &Path, bytes: &[u8]) -> Result<(), String> {
    let temp = file.with_file_name(format!(".{}.tmp", uid()));
    let mut writer = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(|e| e.to_string())?;
    let written = writer.write_all(bytes);
    drop(writer);
    written
        .and_then(|_| fs::rename(&temp, file))
        .map_err(|err| {
            let _ = fs::remove_file(&temp);
            err.to_string()
        })
}

// One unreadable text file stops the whole project from loading. State the
// reason in the user's language; the loader adds which file it was.
fn read_error(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::InvalidData {
        "UTF-8として読み込めません。UTF-8で保存し直してください。".to_string()
    } else {
        error.to_string()
    }
}

pub fn optional_read(file: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(file) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(read_error(e)),
    }
}

pub fn optional_read_bytes(file: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(file) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn load_workspace(input: &Path) -> Result<(Workspace, LoadedProject), String> {
    let open_inner = || -> Result<(PathBuf, String, crate::model::Config), String> {
        if input.file_name() != Some(std::ffi::OsStr::new(PROJECT_FILE_NAME)) {
            return Err(format!("設定ファイル名は {PROJECT_FILE_NAME} です。"));
        }
        let metadata = fs::symlink_metadata(input).map_err(|e| e.to_string())?;
        if !metadata.is_file() {
            return Err(format!("{PROJECT_FILE_NAME} は通常のファイルである必要があります。"));
        }
        let parent = input.parent().ok_or("プロジェクトフォルダが見つかりません。")?;
        let root = fs::canonicalize(parent).map_err(|e| e.to_string())?;
        let config_path = safe_path(&root, PROJECT_FILE_NAME)?;
        let config_text = fs::read_to_string(&config_path).map_err(read_error)?;
        let config = read_config(&config_text)?;
        Ok((root, config_text, config))
    };

    let (root, config_text, config) = open_inner()
        .map_err(|err| format!("プロジェクトを開けません: {}\n{}", input.display(), err))?;

    let mut sources: Vec<Source> = Vec::new();
    let mut saved: Vec<SavedFile> = Vec::new();
    let mut folders: Vec<String> = Vec::new();

    fn walk_sources(
        root: &Path,
        relative: &str,
        sources: &mut Vec<Source>,
        saved: &mut Vec<SavedFile>,
        folders: &mut Vec<String>,
    ) -> Result<(), String> {
        let dir = if relative.is_empty() {
            root.join("sources")
        } else {
            root.join("sources").join(relative)
        };
        let entries = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.to_string()),
        };
        for entry_res in entries {
            let entry = entry_res.map_err(|e| e.to_string())?;
            let ft = entry.file_type().map_err(|e| e.to_string())?;
            let entry_name = entry.file_name().to_string_lossy().to_string();
            if ft.is_symlink() || entry_name.starts_with('.') {
                continue;
            }
            let rel_name = if relative.is_empty() {
                entry_name.clone()
            } else {
                format!("{relative}/{entry_name}")
            };
            if ft.is_dir() {
                folders.push(rel_name.clone());
                walk_sources(root, &rel_name, sources, saved, folders)?;
            } else if ft.is_file() {
                let lower = entry_name.to_ascii_lowercase();
                if lower.ends_with(".yaml") || lower.ends_with(".yml") {
                    let text = fs::read_to_string(entry.path())
                        .map_err(|e| format!("sources/{rel_name}: {}", read_error(e)))?;
                    let source = parse_source(&rel_name, &text, None);
                    saved.push(SavedFile {
                        id: source.id.clone(),
                        path: rel_name,
                        text,
                    });
                    sources.push(source);
                }
            }
        }
        Ok(())
    }

    walk_sources(&root, "", &mut sources, &mut saved, &mut folders)?;
    sources.sort_by(|a, b| a.path.cmp(&b.path));
    saved.sort_by(|a, b| a.path.cmp(&b.path));
    folders.sort();

    let token = uid();
    let root_str = root.to_string_lossy().to_string();
    let workspace = Workspace {
        root,
        token: token.clone(),
        baseline: saved.clone(),
        config_text: config_text.clone(),
        folders: folders.clone(),
        display: false,
    };
    let project = LoadedProject {
        root: root_str,
        token,
        snapshot: Snapshot {
            config,
            sources,
            folders,
        },
        saved,
        config_text,
    };
    Ok((workspace, project))
}

// The editor parses each view with its shared YAML parser. The native CLI and
// Build operate on canonical sources only, even if a display script is invalid.
pub fn load_workspace_gui(input: &Path) -> Result<(Workspace, LoadedProject), String> {
    let (mut workspace, mut project) = load_workspace(input)?;
    workspace.display = true;
    for source in &project.snapshot.sources {
        if source.data.get("kind").and_then(Data::as_str) != Some("schema") {
            continue;
        }
        let path = format!("{}.view", source.path);
        let file = safe_path(&workspace.root, &format!("sources/{path}"))?;
        if let Some(text) = optional_read(&file).map_err(|e| format!("sources/{path}: {e}"))? {
            project.saved.push(SavedFile { id: format!("display:{}", source.id), path, text });
        }
    }
    workspace.baseline = project.saved.clone();
    Ok((workspace, project))
}

#[derive(Debug, Clone)]
struct FileChange {
    file: PathBuf,
    before: Option<String>,
    after: Option<String>,
}

// On case-insensitive volumes both spellings open the same file. Check
// the directory entry so preflight and postflight see the actual spelling.
fn read_spelling(file: &Path, aliases: &HashSet<PathBuf>) -> Result<Option<String>, String> {
    if aliases.contains(file) {
        let entries = fs::read_dir(file.parent().unwrap()).map_err(|e| e.to_string())?;
        for entry in entries {
            if entry.map_err(|e| e.to_string())?.path() == file {
                return optional_read(file);
            }
        }
        return Ok(None);
    }
    optional_read(file)
}

pub fn save_workspace(
    workspace: &mut Workspace,
    request: &SaveRequest,
) -> Result<SaveResult, String> {
    let mut folded = HashSet::new();
    for name in request
        .files
        .iter()
        .map(|f| &f.path)
        .chain(request.folders.iter())
    {
        if !folded.insert(name.to_lowercase()) {
            return Err(format!("保存先のパスが重複しています: {name}"));
        }
        if name.split('/').any(|part| part.starts_with('.')) {
            return Err("dotで始まる名前は読込対象外のため使用できません。".to_string());
        }
    }
    let mut desired: HashMap<String, &SavedFile> = HashMap::new();
    let mut ids: HashSet<&str> = HashSet::new();
    for f in &request.files {
        desired.insert(f.path.clone(), f);
        ids.insert(&f.id);
    }
    if desired.len() != request.files.len() || ids.len() != request.files.len() {
        return Err("保存先のパスが重複しています。".to_string());
    }

    let old: HashMap<String, &SavedFile> = workspace
        .baseline
        .iter()
        .map(|f| (f.path.clone(), f))
        .collect();

    let mut names: BTreeSet<String> = BTreeSet::new();
    for k in old.keys() {
        names.insert(k.clone());
    }
    for k in desired.keys() {
        names.insert(k.clone());
    }

    let mut aliases = HashSet::new();
    let mut listings = HashMap::new();
    for name in desired.keys().filter(|name| !old.contains_key(*name)) {
        let file = safe_path(&workspace.root, &format!("sources/{name}"))?;
        let parent = file.parent().unwrap();
        if !listings.contains_key(parent) {
            let entries = match fs::read_dir(parent) {
                Ok(entries) => entries,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.to_string()),
            };
            let mut names = HashMap::<String, Vec<PathBuf>>::new();
            for entry in entries {
                let entry = entry.map_err(|e| e.to_string())?;
                names
                    .entry(entry.file_name().to_string_lossy().to_lowercase())
                    .or_default()
                    .push(entry.path());
            }
            listings.insert(parent.to_path_buf(), names);
        }
        let key = file.file_name().unwrap().to_string_lossy().to_lowercase();
        if let Some(existing) = listings[parent].get(&key) {
            let original = &existing[0];
            let previous = original
                .strip_prefix(workspace.root.join("sources"))
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if existing.len() != 1
                || !old.contains_key(&previous)
                || desired.contains_key(&previous)
            {
                return Err(format!(
                    "外部で変更されています。保存先のパスが重複しています: {name}"
                ));
            }
            if file.try_exists().map_err(|e| e.to_string())? {
                aliases.insert(original.clone());
                aliases.insert(file);
            }
        }
    }

    let mut guards = Vec::new();
    if workspace.display {
        let mut paths = BTreeSet::new();
        for name in &names {
            if old.get(name).map(|f| &f.text) == desired.get(name).map(|f| &f.text) { continue; }
            let owner = name.strip_suffix(".view").unwrap_or(name);
            let lower = owner.to_ascii_lowercase();
            if lower.ends_with(".yaml") || lower.ends_with(".yml") {
                let view = format!("{owner}.view");
                if old.contains_key(owner) && desired.contains_key(owner)
                    && !old.contains_key(&view) && !desired.contains_key(&view) {
                    continue;
                }
                paths.insert(owner.to_string());
                paths.insert(view);
            }
        }
        for name in paths {
            guards.push(FileChange {
                file: safe_path(&workspace.root, &format!("sources/{name}"))?,
                before: old.get(&name).map(|f| f.text.clone()),
                after: desired.get(&name).map(|f| f.text.clone()),
            });
        }
    }
    let verify_guards = |after: bool| -> Result<(), String> {
        for guard in &guards {
            let expected = if after { &guard.after } else { &guard.before };
            if read_spelling(&guard.file, &aliases)?.as_ref() != expected.as_ref() {
                return Err(format!("外部で変更されています: {}。入力は保持しています。", guard.file.display()));
            }
        }
        Ok(())
    };
    verify_guards(false)?;

    let mut changes: Vec<FileChange> = Vec::new();
    for name in names {
        let file = safe_path(&workspace.root, &format!("sources/{name}"))?;
        let before = old.get(&name).map(|f| f.text.clone());
        let after = desired.get(&name).map(|f| f.text.clone());
        if before == after {
            continue;
        }
        let current = read_spelling(&file, &aliases)?;
        if current != before {
            return Err(format!(
                "外部で変更されています: {name}。保存を中止しました。現在の入力は保持しています。"
            ));
        }
        changes.push(FileChange {
            file,
            before,
            after,
        });
    }

    let config_text = write_config(&request.config, Some(&workspace.config_text))?;
    let config_file = safe_path(&workspace.root, PROJECT_FILE_NAME)?;
    if config_text != workspace.config_text {
        if optional_read(&config_file)?.as_deref() != Some(workspace.config_text.as_str()) {
            return Err("プロジェクト設定が外部で変更されています。".to_string());
        }
        changes.push(FileChange {
            file: config_file,
            before: Some(workspace.config_text.clone()),
            after: Some(config_text.clone()),
        });
    }

    // Preserve the original until its replacement exists. Case-only aliases
    // need to vacate the directory entry first and are moved into the journal.
    changes.sort_by_key(|c| {
        if c.after.is_some() {
            1
        } else if aliases.contains(&c.file) {
            0
        } else {
            2
        }
    });
    let mut directories = Vec::new();
    for f in &request.folders {
        directories.push(safe_path(&workspace.root, &format!("sources/{f}"))?);
    }

    let mut removed_folders = Vec::new();
    for name in &workspace.folders {
        let prefix = format!("{name}/");
        if request
            .folders
            .iter()
            .any(|p| p == name || p.starts_with(&prefix))
            || request.files.iter().any(|f| f.path.starts_with(&prefix))
        {
            continue;
        }
        removed_folders.push(safe_path(&workspace.root, &format!("sources/{name}"))?);
    }
    removed_folders.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    let removals: HashSet<_> = changes
        .iter()
        .filter(|c| c.after.is_none())
        .map(|c| c.file.clone())
        .chain(removed_folders.iter().cloned())
        .collect();
    // Refuse unknown children before changing any file. Nonrecursive deletion
    // below checks again, so a concurrent writer cannot turn this into data loss.
    let mut finder_metadata = Vec::new();
    for dir in &removed_folders {
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        };
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.file_name() == ".DS_Store"
                && entry.file_type().map_err(|e| e.to_string())?.is_file()
            {
                let mut header = [0; 8];
                let mut file = fs::File::open(entry.path()).map_err(|e| e.to_string())?;
                if std::io::Read::read_exact(&mut file, &mut header).is_ok()
                    && &header == b"\0\0\0\x01Bud1"
                {
                    finder_metadata.push(entry.path());
                    continue;
                }
            }
            if !removals.contains(&entry.path())
                || entry.file_type().map_err(|e| e.to_string())?.is_symlink()
            {
                return Err(format!(
                    "保存対象外の項目があるためfolderを削除できません: {}",
                    entry.path().display()
                ));
            }
        }
    }

    let transaction = safe_path(
        &workspace.root,
        &format!(".masterdata/transactions/{}", uid()),
    )?;
    fs::create_dir_all(&transaction).map_err(|e| e.to_string())?;

    let manifest_entries: Vec<serde_json::Value> = changes
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let rel = c
                .file
                .strip_prefix(&workspace.root)
                .unwrap_or(&c.file)
                .to_string_lossy()
                .to_string();
            json!({
                "path": rel,
                "before": c.before.as_ref().map(|_| format!("{i}.before")),
                "after": c.after.as_ref().map(|_| format!("{i}.after")),
            })
        })
        .collect();
    fs::write(
        transaction.join("manifest.json"),
        serde_json::to_string_pretty(&manifest_entries).unwrap_or_default(),
    )
    .map_err(|e| e.to_string())?;

    for (i, change) in changes.iter().enumerate() {
        if let Some(before) = &change.before {
            fs::write(transaction.join(format!("{i}.before")), before)
                .map_err(|e| e.to_string())?;
        }
        if let Some(after) = &change.after {
            fs::write(transaction.join(format!("{i}.after")), after).map_err(|e| e.to_string())?;
        }
    }
    fs::write(
        transaction.join("removed-folders.json"),
        serde_json::to_vec(&removed_folders).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    fs::write(
        transaction.join("finder.json"),
        serde_json::to_vec(&finder_metadata).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let mut parked = Vec::new();
    let mut applied: Vec<FileChange> = Vec::new();
    let mut removed = Vec::new();
    let apply_res = (|| -> Result<(), String> {
        verify_guards(false)?;
        for dir in &directories {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        for change in &changes {
            if optional_read(&change.file)? != change.before {
                return Err(format!(
                    "保存中に外部変更を検出しました: {}",
                    change.file.display()
                ));
            }
            if let Some(parent) = change.file.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            match &change.after {
                None => {
                    if aliases.contains(&change.file) {
                        fs::rename(
                            &change.file,
                            transaction.join(format!("{}.original", applied.len())),
                        )
                        .map_err(|e| e.to_string())?;
                    } else {
                        fs::remove_file(&change.file).map_err(|e| e.to_string())?;
                    }
                }
                Some(after_text) => {
                    atomic_write(&change.file, after_text.as_bytes())?;
                }
            }
            applied.push(change.clone());
        }
        for (i, file) in finder_metadata.iter().enumerate() {
            let backup = transaction.join(format!("{i}.DS_Store"));
            fs::rename(file, &backup).map_err(|e| e.to_string())?;
            parked.push((file, backup));
        }
        for dir in &removed_folders {
            match fs::remove_dir(dir) {
                Ok(()) => removed.push(dir.clone()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("folderを削除できません: {}: {e}", dir.display())),
            }
        }
        verify_guards(true)?;
        Ok(())
    })();

    if let Err(err) = apply_res {
        let mut recovery_failed = false;
        for dir in removed.iter().rev() {
            if fs::create_dir_all(dir).is_err() {
                recovery_failed = true;
            }
        }
        for (file, backup) in parked {
            if file.try_exists().unwrap_or(true) || fs::rename(backup, file).is_err() {
                recovery_failed = true;
            }
        }
        for change in applied.into_iter().rev() {
            match optional_read(&change.file) {
                Ok(cur) if cur == change.after => {
                    let res = match &change.before {
                        None => fs::remove_file(&change.file),
                        Some(b) => fs::write(&change.file, b),
                    };
                    if res.is_err() {
                        recovery_failed = true;
                    }
                }
                _ => {
                    recovery_failed = true;
                }
            }
        }
        return Err(format!(
            "{err}{}",
            if recovery_failed {
                format!("\n復旧情報を保持しました: {}", transaction.display())
            } else {
                "\n今回の書込みは元に戻しました。".to_string()
            }
        ));
    }

    let _ = fs::write(transaction.join("complete"), "ok");
    workspace.baseline = request.files.clone();
    workspace.config_text = config_text.clone();
    workspace.folders = request.folders.clone();

    Ok(SaveResult {
        files: request.files.clone(),
        config_text,
    })
}

pub fn compute_workspace_digest(project: &LoadedProject) -> String {
    let mut sorted = project.saved.clone();
    sorted.sort_by(|a, b| a.path.cmp(&b.path));
    let mut parts = Vec::with_capacity(sorted.len() + 1);
    parts.push(format!("config:{}", digest(&project.config_text)));
    for f in sorted {
        parts.push(format!("source:{}:{}", f.path, digest(&f.text)));
    }
    digest(&parts.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn workspace() -> (Temp, Workspace, LoadedProject) {
        let root = std::env::temp_dir().join(format!("masterdata-save-{}", uid()));
        fs::create_dir_all(root.join("sources/types/child")).unwrap();
        fs::write(root.join(PROJECT_FILE_NAME), "name = \"Safety\"\n").unwrap();
        fs::write(
            root.join("sources/types/child/type.yaml"),
            "kind: type\nname: Stats\ncustom: {fields: []}\n",
        )
        .unwrap();
        let (workspace, project) = load_workspace(&root.join(PROJECT_FILE_NAME)).unwrap();
        (Temp(root), workspace, project)
    }
    #[test]
    fn every_path_segment_rejects_windows_prefixes_and_separators() {
        let (root, _, _) = workspace();
        for name in [
            "sources/C:/escape",
            "sources/C:escape",
            "sources/a/C:/escape",
            "sources/a\\..\\escape",
            "C:/escape",
            "//server/share",
            "sources/../escape",
        ] {
            assert!(!safe_name(name), "{name}");
            assert!(safe_path(&root.0, name).is_err(), "{name}");
        }
        assert_eq!(
            safe_path(&root.0, "sources/types/new.yaml").unwrap(),
            root.0.join("sources/types/new.yaml")
        );
    }
    #[test]
    fn hidden_source_destinations_fail_before_any_writes() {
        let (root, mut workspace, project) = workspace();
        for name in [".hidden.yaml", "types/.hidden/type.yaml"] {
            let mut files = project.saved.clone();
            files[0].path = name.to_string();
            let request = SaveRequest {
                token: project.token.clone(),
                files,
                folders: project.snapshot.folders.clone(),
                config: project.snapshot.config.clone(),
            };
            assert!(save_workspace(&mut workspace, &request)
                .unwrap_err()
                .contains("dot"));
            assert_eq!(workspace.baseline, project.saved);
            assert!(root.0.join("sources/types/child/type.yaml").exists());
        }
        let request = SaveRequest {
            token: project.token.clone(),
            files: project.saved.clone(),
            folders: vec![".hidden".to_string()],
            config: project.snapshot.config.clone(),
        };
        assert!(save_workspace(&mut workspace, &request).is_err());
        assert!(!root.0.join(".masterdata").exists());
    }
    #[test]
    fn folder_delete_preflights_unknown_children_then_can_retry() {
        let (root, mut workspace, project) = workspace();
        let original = project.saved.clone();
        let request = SaveRequest {
            token: project.token.clone(),
            files: vec![],
            folders: vec![],
            config: project.snapshot.config.clone(),
        };
        for unknown in [
            "types/notes.txt",
            "types/.hidden.yaml",
            "types/child/foreign.yaml",
        ] {
            let path = root.0.join("sources").join(unknown);
            fs::write(&path, "do not change").unwrap();
            assert!(save_workspace(&mut workspace, &request)
                .unwrap_err()
                .contains("保存対象外"));
            assert_eq!(workspace.baseline, original);
            assert_eq!(fs::read_to_string(&path).unwrap(), "do not change");
            assert_eq!(
                fs::read_to_string(root.0.join("sources/types/child/type.yaml")).unwrap(),
                original[0].text
            );
            fs::remove_file(path).unwrap();
        }
        save_workspace(&mut workspace, &request).unwrap();
        assert!(!root.0.join("sources/types").exists());
        assert!(workspace.baseline.is_empty());
        assert!(load_workspace(&root.0.join(PROJECT_FILE_NAME))
            .unwrap()
            .1
            .snapshot
            .folders
            .is_empty());
    }
}

#[cfg(all(test, unix))]
mod unix_save_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    #[test]
    fn removal_failure_restores_deleted_children_and_baseline() {
        let root = std::env::temp_dir().join(format!("masterdata-rollback-{}", uid()));
        fs::create_dir_all(root.join("sources/types/child")).unwrap();
        fs::write(root.join(PROJECT_FILE_NAME), "name = \"Rollback\"\n").unwrap();
        let file = root.join("sources/types/child/type.yaml");
        fs::write(&file, "kind: type\nname: Stats\ncustom: {fields: []}\n").unwrap();
        let (mut workspace, project) = load_workspace(&root.join(PROJECT_FILE_NAME)).unwrap();
        fs::set_permissions(root.join("sources"), fs::Permissions::from_mode(0o555)).unwrap();
        let request = SaveRequest {
            token: project.token.clone(),
            files: vec![],
            folders: vec![],
            config: project.snapshot.config.clone(),
        };
        let result = save_workspace(&mut workspace, &request);
        fs::set_permissions(root.join("sources"), fs::Permissions::from_mode(0o755)).unwrap();
        // A privileged test runner bypasses POSIX permissions.
        if result.is_err() {
            assert!(result.unwrap_err().contains("元に戻しました"));
            assert_eq!(fs::read_to_string(file).unwrap(), project.saved[0].text);
            assert_eq!(workspace.baseline, project.saved);
            assert_eq!(workspace.folders, project.snapshot.folders);
            save_workspace(&mut workspace, &request).unwrap();
        }
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod display_tests {
    use super::*;
    use crate::model::default_config;

    fn fixture() -> (tempfile::TempDir, String, String) {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sources/arbitrary")).unwrap();
        fs::write(dir.path().join(PROJECT_FILE_NAME), "name = \"任意の名前\"\n").unwrap();
        let schema = "# exact\r\nkind: schema\r\ntable: Item\r\nfields: [{key: 0, name: id, type: ulong}]\r\n".to_string();
        let view = "# view\r\nfunctionColumns:\r\n  - name: Rate\r\n    script: |\r\n      return { text: String(row.id) };\r\nunknown: [1, 2]\r\n".to_string();
        fs::write(dir.path().join("sources/arbitrary/schema.yaml"), &schema).unwrap();
        fs::write(dir.path().join("sources/arbitrary/schema.yaml.view"), &view).unwrap();
        (dir, schema, view)
    }

    fn request(ws: &Workspace) -> SaveRequest {
        SaveRequest { token: ws.token.clone(), files: ws.baseline.clone(),
            folders: ws.folders.clone(), config: default_config("任意の名前") }
    }

    #[test]
    fn gui_load_attaches_view_and_cli_discovery_remains_unchanged() {
        let (dir, _, view) = fixture();
        let path = dir.path().join(PROJECT_FILE_NAME);
        let (cli_ws, cli) = load_workspace(&path).unwrap();
        assert_eq!(cli.snapshot.sources.len(), 1);
        assert_eq!(cli.saved.len(), 1);
        assert!(!cli_ws.display);
        let (ws, project) = load_workspace_gui(&path).unwrap();
        assert!(ws.display);
        assert_eq!(ws.baseline.len(), 2);
        assert_eq!(project.snapshot.sources.len(), 1);
        let source = &project.snapshot.sources[0];
        let display = project.saved.iter().find(|file| file.id == format!("display:{}", source.id)).unwrap();
        assert_eq!(display.path, "arbitrary/schema.yaml.view");
        assert_eq!(display.text, view);
        assert_eq!(source.data.get("functionColumns"), None);
    }

    #[test]
    fn gui_view_save_preserves_canonical_bytes_and_paired_move_delete() {
        let (dir, schema, _) = fixture();
        let (mut ws, _) = load_workspace_gui(&dir.path().join(PROJECT_FILE_NAME)).unwrap();
        let mut req = request(&ws);
        let new_view = "functionColumns: [{name: Next, script: 'return {'}]\n";
        req.files.iter_mut().find(|f| f.path.ends_with(".view")).unwrap().text = new_view.to_string();
        save_workspace(&mut ws, &req).unwrap();
        assert_eq!(fs::read(dir.path().join("sources/arbitrary/schema.yaml")).unwrap(), schema.as_bytes());
        for file in &mut req.files {
            file.path = file.path.replace("arbitrary/schema.yaml", "moved/renamed.yml");
        }
        req.folders = vec![];
        save_workspace(&mut ws, &req).unwrap();
        assert_eq!(fs::read_to_string(dir.path().join("sources/moved/renamed.yml.view")).unwrap(), new_view);
        assert!(!dir.path().join("sources/arbitrary/schema.yaml.view").exists());
        req.files.clear();
        save_workspace(&mut ws, &req).unwrap();
        assert!(!dir.path().join("sources/moved/renamed.yml.view").exists());
    }

    #[test]
    fn gui_save_protects_companion_conflicts_missing_files_and_orphan_destinations() {
        for kind in ["schema", "view", "deleted", "orphan"] {
            let (dir, _, _) = fixture();
            let (mut ws, _) = load_workspace_gui(&dir.path().join(PROJECT_FILE_NAME)).unwrap();
            let mut req = request(&ws);
            let canonical = dir.path().join("sources/arbitrary/schema.yaml");
            let view = dir.path().join("sources/arbitrary/schema.yaml.view");
            if kind == "orphan" {
                for file in &mut req.files { file.path = file.path.replace("arbitrary/schema.yaml", "new.yaml"); }
                fs::write(dir.path().join("sources/new.yaml.view"), "orphan").unwrap();
            } else {
                req.files.iter_mut().find(|f| f.path.ends_with(".view")).unwrap().text = "functionColumns: []\n".to_string();
                match kind {
                    "schema" => fs::write(canonical, "external schema").unwrap(),
                    "view" => fs::write(view, "external view").unwrap(),
                    _ => fs::remove_file(view).unwrap(),
                }
            }
            let before = ws.baseline.clone();
            assert!(save_workspace(&mut ws, &req).unwrap_err().contains("外部"), "{kind}");
            assert_eq!(ws.baseline, before);
            assert!(!dir.path().join(".masterdata").exists());
        }
    }

    #[test]
    fn malformed_unknown_version_and_orphan_view_content_is_not_rewritten() {
        for raw in ["functionColumns: [broken", "version: 999\nfunctionColumns: []\n", "null\n"] {
            let (dir, _, _) = fixture();
            let file = dir.path().join("sources/arbitrary/schema.yaml.view");
            fs::write(&file, raw).unwrap();
            fs::write(dir.path().join("sources/orphan.yaml.view"), "keep").unwrap();
            let (mut ws, _) = load_workspace_gui(&dir.path().join(PROJECT_FILE_NAME)).unwrap();
            let mut req = request(&ws);
            req.files.iter_mut().find(|f| !f.path.ends_with(".view")).unwrap().text.push_str("# canonical edit\n");
            save_workspace(&mut ws, &req).unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), raw);
            assert_eq!(fs::read_to_string(dir.path().join("sources/orphan.yaml.view")).unwrap(), "keep");
        }
    }

    #[test]
    fn unreadable_view_aborts_gui_load_but_cli_never_reads_it() {
        let (dir, _, _) = fixture();
        fs::write(dir.path().join("sources/arbitrary/schema.yaml.view"), [0xff, 0xfe]).unwrap();
        let error = load_workspace_gui(&dir.path().join(PROJECT_FILE_NAME)).unwrap_err();
        assert!(error.contains("sources/arbitrary/schema.yaml.view"), "{error}");
        assert!(error.contains("UTF-8"), "{error}");
        assert!(load_workspace(&dir.path().join(PROJECT_FILE_NAME)).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn sidecar_symlink_is_never_followed_by_gui_loader() {
        let (dir, _, _) = fixture();
        let view = dir.path().join("sources/arbitrary/schema.yaml.view");
        fs::remove_file(&view).unwrap();
        std::os::unix::fs::symlink(dir.path().join(PROJECT_FILE_NAME), &view).unwrap();
        assert!(load_workspace_gui(&dir.path().join(PROJECT_FILE_NAME)).unwrap_err().contains("シンボリック"));
        assert!(load_workspace(&dir.path().join(PROJECT_FILE_NAME)).is_ok());
    }
}

#[cfg(test)]
mod save_regressions {
    use super::*;

    #[test]
    fn failed_replacement_leaves_no_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("existing");
        fs::create_dir(&target).unwrap();
        assert!(atomic_write(&target, b"data").is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn finder_metadata_is_journaled_but_unknown_content_is_protected() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join(PROJECT_FILE_NAME), "name = 'Test'\n").unwrap();
        fs::create_dir_all(root.join("sources/obsolete")).unwrap();
        let meta = root.join("sources/obsolete/.DS_Store");
        fs::write(&meta, "unknown").unwrap();
        let (mut ws, project) = load_workspace(&root.join(PROJECT_FILE_NAME)).unwrap();
        let request = SaveRequest {
            token: ws.token.clone(),
            files: vec![],
            folders: vec![],
            config: project.snapshot.config,
        };
        assert!(save_workspace(&mut ws, &request)
            .unwrap_err()
            .contains("保存対象外"));
        let bytes = b"\0\0\0\x01Bud1\xff";
        fs::write(&meta, bytes).unwrap();
        save_workspace(&mut ws, &request).unwrap();
        assert!(!root.join("sources/obsolete").exists());
        let tx = fs::read_dir(root.join(".masterdata/transactions"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(fs::read(tx.join("0.DS_Store")).unwrap(), bytes);
    }
}

#[cfg(test)]
mod case_tests {
    use super::*;

    #[test]
    fn folded_collisions_rejected_and_case_only_rename_supported() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sources = root.join("sources");
        fs::create_dir(&sources).unwrap();
        fs::write(root.join(PROJECT_FILE_NAME), "name = 'Test'\n").unwrap();
        fs::write(sources.join("Item.yaml"), "kind: schema\n").unwrap();
        let (mut ws, project) = load_workspace(&root.join(PROJECT_FILE_NAME)).unwrap();
        let mut request = SaveRequest {
            token: ws.token.clone(),
            files: project.saved,
            folders: vec![],
            config: project.snapshot.config,
        };
        request.files.push(SavedFile {
            id: "new".into(),
            path: "item.yaml".into(),
            text: "other".into(),
        });
        assert!(save_workspace(&mut ws, &request)
            .unwrap_err()
            .contains("重複"));
        request.files.pop();
        request.files[0].path = "item.yaml".into();
        request.files[0].text = "updated".into();
        save_workspace(&mut ws, &request).unwrap();
        let names = fs::read_dir(&sources)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect::<Vec<_>>();
        assert_eq!(names, ["item.yaml"]);
        assert_eq!(
            fs::read_to_string(sources.join("item.yaml")).unwrap(),
            "updated"
        );
    }
}

#[cfg(test)]
mod encoding_tests {
    use super::*;

    #[test]
    fn non_utf8_source_or_config_stops_loading_and_names_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join(PROJECT_FILE_NAME);
        fs::create_dir_all(dir.path().join("sources/items")).unwrap();
        fs::write(&project, "name = 'Test'\n").unwrap();
        fs::write(dir.path().join("sources/ok.yaml"), "kind: type\nname: Ok\ncustom: {fields: []}\n").unwrap();
        // "日本語" in Shift_JIS inside an otherwise valid definition.
        let legacy = b"kind: type\nname: Legacy\n# \x93\xfa\x96\x7b\x8c\xea\ncustom: {fields: []}\n";
        let source = dir.path().join("sources/items/legacy.yaml");
        fs::write(&source, legacy).unwrap();
        for load in [load_workspace, load_workspace_gui] {
            let error = load(&project).unwrap_err();
            assert!(error.contains("sources/items/legacy.yaml"), "{error}");
            assert!(error.contains("UTF-8"), "{error}");
        }
        assert_eq!(fs::read(&source).unwrap(), legacy);
        assert!(!dir.path().join(".masterdata").exists());

        fs::remove_file(&source).unwrap();
        assert_eq!(load_workspace(&project).unwrap().1.snapshot.sources.len(), 1);
        fs::write(&project, [0xff, 0xfe]).unwrap();
        let error = load_workspace(&project).unwrap_err();
        assert!(error.contains(PROJECT_FILE_NAME) && error.contains("UTF-8"), "{error}");
    }
}
