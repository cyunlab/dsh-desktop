mod storage;
pub mod tauri_adapter;

use base64::Engine;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use storage::{IconStore, SavedChoice};

pub const MAX_INPUT_BYTES: usize = 20 * 1024 * 1024;

/// 对调用者公开的稳定错误，不携带用户路径或原生错误细节。
#[derive(Debug, Clone, Serialize)]
pub struct IconError {
    pub code: &'static str,
    pub message: &'static str,
}

impl IconError {
    /// 创建输入图片错误。
    pub fn invalid() -> Self {
        Self {
            code: "invalid_image",
            message: "Choose a valid PNG or JPEG image.",
        }
    }
    /// 创建存储写入错误。
    pub fn storage() -> Self {
        Self {
            code: "storage_failed",
            message: "The icon choice could not be saved.",
        }
    }
    /// 创建配置或已保存图片无法恢复的错误。
    pub fn unreadable() -> Self {
        Self {
            code: "configuration_unreadable",
            message: "The saved icon choice could not be restored.",
        }
    }
    /// 创建输入大小或解码尺寸超限错误。
    pub fn too_large() -> Self {
        Self {
            code: "image_too_large",
            message: "The image exceeds the supported size.",
        }
    }
}

/// 当前用户保存的默认或自定义图标选择。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Selection {
    Default,
    Custom {
        #[serde(rename = "imageId")]
        image_id: String,
        #[serde(rename = "previewDataUrl", skip_serializing_if = "Option::is_none")]
        preview_data_url: Option<String>,
    },
}

/// 一个原生展示目标最近一次应用的结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TargetResult {
    Applied,
    Failed {
        code: &'static str,
        message: &'static str,
    },
}

impl TargetResult {
    /// 返回不能可靠归因为权限问题的原生失败。
    pub fn failed(message: &'static str) -> Self {
        Self::Failed {
            code: "native_failure",
            message,
        }
    }
}

/// 已保存选择以及两个目标的分项结果。
#[derive(Debug, Clone, Serialize)]
pub struct ApplyResult {
    pub selection: Selection,
    pub runtime: TargetResult,
    pub installed: TargetResult,
}

/// 系统图片解码器输出的规范化 PNG 和小尺寸预览。
pub struct NormalizedImage {
    pub png: Vec<u8>,
    pub preview: Vec<u8>,
}

/// 将图片处理和两个独立原生展示目标限制在系统边界。
pub trait IconPlatform: Send + Sync {
    /// 当前平台是否实现该能力。
    fn supported(&self) -> bool;
    /// 校验并规范化图片，限制解码内存和源像素数量。
    fn normalize(&self, bytes: &[u8]) -> Result<NormalizedImage, IconError>;
    /// 应用或清除当前进程的运行态图标。
    fn apply_runtime(&self, png: Option<&[u8]>) -> TargetResult;
    /// 应用或清除实际运行的应用文件图标。
    fn apply_installed(&self, png: Option<&[u8]>) -> TargetResult;
}

/// 保存用户选择并串行应用原生目标的领域模块。
pub struct IconRuntime {
    store: IconStore,
    platform: Arc<dyn IconPlatform>,
    operation: Mutex<()>,
}

impl IconRuntime {
    /// 初始化图标持久化与串行操作，恢复由启动生命周期单独触发。
    pub fn new(root: Option<PathBuf>, platform: Arc<dyn IconPlatform>) -> Self {
        Self {
            store: IconStore::new(root),
            platform,
            operation: Mutex::new(()),
        }
    }

    /// 统一序列化来自插件和 Desktop 生命周期的原生操作。
    fn run(
        &self,
        action: impl FnOnce() -> Result<Option<ApplyResult>, IconError>,
    ) -> Result<Option<ApplyResult>, IconError> {
        if !self.platform.supported() {
            return Err(IconError {
                code: "unavailable",
                message: "App icons are not supported on this platform.",
            });
        }
        let _guard = self.operation.lock().unwrap_or_else(|e| e.into_inner());
        action()
    }

    /// 保存经过验证的图片，再分别尝试两个原生目标。
    pub fn set_image(&self, bytes: &[u8]) -> Result<ApplyResult, IconError> {
        self.run(|| {
            if bytes.is_empty() {
                return Err(IconError::invalid());
            }
            if bytes.len() > MAX_INPUT_BYTES {
                return Err(IconError::too_large());
            }
            let image = self.platform.normalize(bytes)?;
            let id = self.store.save_image(&image.png)?;
            let choice = Self::custom_selection(id, Some(&image.preview));
            Ok(Some(self.apply(choice, Some(&image.png))))
        })
        .map(|result| result.expect("set_image always produces an application result"))
    }

    /// 保存默认选择，即使移除原生图标失败也能在下次启动重试。
    pub fn reset(&self) -> Result<ApplyResult, IconError> {
        self.run(|| {
            self.store.save_default()?;
            Ok(Some(self.apply(Selection::Default, None)))
        })
        .map(|result| result.expect("reset always produces an application result"))
    }

    /// 启动或安装替换后恢复；没有配置时保持系统现有行为。
    pub fn restore(&self) -> Result<Option<ApplyResult>, IconError> {
        self.run(|| self.apply_saved())
    }

    /// 从可信保存记录恢复，损坏记录不覆盖它。
    fn apply_saved(&self) -> Result<Option<ApplyResult>, IconError> {
        let choice = self.store.load()?;
        match choice {
            None => Ok(None),
            Some(SavedChoice::Default) => Ok(Some(self.apply(Selection::Default, None))),
            Some(SavedChoice::Custom { image }) => {
                let id = IconStore::image_id(&image).ok_or_else(IconError::unreadable)?;
                let loaded = self.store.read_image(&image).and_then(|png| {
                    let normalized = self.platform.normalize(&png)?;
                    Ok((png, normalized.preview))
                });
                match loaded {
                    Ok((png, preview)) => Ok(Some(self.apply(
                        Self::custom_selection(id.to_owned(), Some(&preview)),
                        Some(&png),
                    ))),
                    Err(_) => Err(IconError::unreadable()),
                }
            }
        }
    }

    /// 将已保存选择分别应用于两个目标，并返回分项结果。
    fn apply(&self, choice: Selection, png: Option<&[u8]>) -> ApplyResult {
        let runtime = self.platform.apply_runtime(png);
        let installed = self.platform.apply_installed(png);
        ApplyResult {
            selection: choice,
            runtime,
            installed,
        }
    }

    /// 只公开摘要和小预览，不公开本机保存路径。
    fn custom_selection(image_id: String, preview: Option<&[u8]>) -> Selection {
        Selection::Custom {
            image_id,
            preview_data_url: preview.map(|bytes| {
                format!(
                    "data:image/png;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(bytes)
                )
            }),
        }
    }
}

#[cfg(test)]
mod tests;
