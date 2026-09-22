use super::{IconError, MAX_INPUT_BYTES};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

/// 存储记录只包含本模块产生的相对图片名称。
#[derive(Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub(super) enum SavedChoice {
    Default,
    Custom { image: String },
}

/// 带显式版本的持久化配置。
#[derive(Serialize, Deserialize)]
struct Configuration {
    #[serde(rename = "schemaVersion")]
    schema_version: u8,
    #[serde(flatten)]
    choice: SavedChoice,
}

/// 独立于安装目录和 Harness Home 的图标仓储。
pub(super) struct IconStore {
    root: Option<PathBuf>,
}

impl IconStore {
    /// 使用 Desktop 用户数据中的 appearance 目录。
    pub fn new(root: Option<PathBuf>) -> Self {
        Self { root }
    }

    /// 要求存在可用的数据目录，拒绝回退到当前工作目录。
    fn root(&self) -> Result<&Path, IconError> {
        self.root.as_deref().ok_or_else(IconError::storage)
    }

    /// 限制只接受内容摘要生成的图片路径。
    pub fn image_id(image: &str) -> Option<&str> {
        let id = image.strip_prefix("icons/")?.strip_suffix(".png")?;
        (id.len() == 64
            && id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
        .then_some(id)
    }

    /// 读取配置并验证 schema 和相对图片名称。
    pub fn load(&self) -> Result<Option<SavedChoice>, IconError> {
        let path = self
            .root()
            .map_err(|_| IconError::unreadable())?
            .join("app-icon.json");
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(IconError::unreadable()),
        };
        let mut bytes = Vec::new();
        file.take(16_385)
            .read_to_end(&mut bytes)
            .map_err(|_| IconError::unreadable())?;
        if bytes.len() > 16_384 {
            return Err(IconError::unreadable());
        }
        let config: Configuration =
            serde_json::from_slice(&bytes).map_err(|_| IconError::unreadable())?;
        if config.schema_version != 1 {
            return Err(IconError::unreadable());
        }
        if let SavedChoice::Custom { image } = &config.choice {
            if Self::image_id(image).is_none() {
                return Err(IconError::unreadable());
            }
        }
        Ok(Some(config.choice))
    }

    /// 有界读取不可变图片，并检查摘要与名称相符。
    pub fn read_image(&self, image: &str) -> Result<Vec<u8>, IconError> {
        let id = Self::image_id(image).ok_or_else(IconError::unreadable)?;
        let mut bytes = Vec::new();
        File::open(self.root()?.join(image))
            .map_err(|_| IconError::unreadable())?
            .take((MAX_INPUT_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| IconError::unreadable())?;
        if bytes.len() > MAX_INPUT_BYTES || format!("{:x}", Sha256::digest(&bytes)) != id {
            return Err(IconError::unreadable());
        }
        Ok(bytes)
    }

    /// 先写不可变图片，再原子替换配置；失败时旧配置仍指向旧图片。
    pub fn save_image(&self, png: &[u8]) -> Result<String, IconError> {
        let id = format!("{:x}", Sha256::digest(png));
        let image = format!("icons/{id}.png");
        let root = self.root()?;
        atomic_write(&root.join(&image), png)?;
        self.save_choice(SavedChoice::Custom { image })?;
        self.collect(Some(&id));
        Ok(id)
    }

    /// 保留明确的默认记录，以便失败的原生清理能够再次执行。
    pub fn save_default(&self) -> Result<(), IconError> {
        self.save_choice(SavedChoice::Default)?;
        self.collect(None);
        Ok(())
    }

    /// 原子提交用户希望使用的选择。
    fn save_choice(&self, choice: SavedChoice) -> Result<(), IconError> {
        let bytes = serde_json::to_vec(&Configuration {
            schema_version: 1,
            choice,
        })
        .map_err(|_| IconError::storage())?;
        atomic_write(&self.root()?.join("app-icon.json"), &bytes)
    }

    /// 提交后尽力清理不再引用的图片，不扩大到仓储外文件。
    fn collect(&self, keep: Option<&str>) {
        let Ok(root) = self.root() else { return };
        let Ok(entries) = fs::read_dir(root.join("icons")) else {
            return;
        };
        for entry in entries.flatten() {
            let relative = format!("icons/{}", entry.file_name().to_string_lossy());
            if let Some(id) = Self::image_id(&relative) {
                if Some(id) != keep {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
}

/// 在目标目录内写临时文件并原子替换，提交前所有错误都保留旧文件。
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), IconError> {
    let parent = path.parent().ok_or_else(IconError::storage)?;
    fs::create_dir_all(parent).map_err(|_| IconError::storage())?;
    let mut temporary =
        tempfile::NamedTempFile::new_in(parent).map_err(|_| IconError::storage())?;
    temporary
        .write_all(bytes)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| IconError::storage())?;
    temporary.persist(path).map_err(|_| IconError::storage())?;
    #[cfg(unix)]
    if let Ok(directory) = File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}
