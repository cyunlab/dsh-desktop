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
    Pending,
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

/// 保存状态中需要消费者呈现的问题。
#[derive(Debug, Clone, Serialize)]
pub struct IconProblem {
    pub code: &'static str,
    pub message: &'static str,
}

/// 不依赖插件生命周期的原生完整状态。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum IconSnapshot {
    Unavailable {
        reason: &'static str,
    },
    Available {
        busy: bool,
        selection: Option<Selection>,
        #[serde(skip_serializing_if = "Option::is_none")]
        problem: Option<IconProblem>,
        runtime: TargetResult,
        installed: TargetResult,
    },
}

/// 供桥接排除过期事件和响应的原生序列。
#[derive(Debug, Clone, Serialize)]
pub struct OrderedIconSnapshot {
    pub sequence: u64,
    pub snapshot: IconSnapshot,
}

/// 已保存选择以及两个目标的分项结果。
#[derive(Debug, Clone, Serialize)]
pub struct ApplyResult {
    pub selection: Selection,
    pub runtime: TargetResult,
    pub installed: TargetResult,
}

/// 修改请求返回它自身的结果及完成时的有序快照。
#[derive(Debug, Clone, Serialize)]
pub struct IconMutation {
    #[serde(flatten)]
    pub state: OrderedIconSnapshot,
    pub result: ApplyResult,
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
    state: Mutex<OrderedIconSnapshot>,
    publish: Box<dyn Fn(&OrderedIconSnapshot) + Send + Sync>,
}

impl IconRuntime {
    /// 初始化共享状态，恢复操作由启动生命周期单独触发。
    pub fn new(
        root: Option<PathBuf>,
        platform: Arc<dyn IconPlatform>,
        publish: Box<dyn Fn(&OrderedIconSnapshot) + Send + Sync>,
    ) -> Self {
        let snapshot = if platform.supported() {
            IconSnapshot::Available {
                busy: false,
                selection: Some(Selection::Default),
                problem: None,
                runtime: TargetResult::Pending,
                installed: TargetResult::Pending,
            }
        } else {
            IconSnapshot::Unavailable {
                reason: "unsupported_platform",
            }
        };
        Self {
            store: IconStore::new(root),
            platform,
            operation: Mutex::new(()),
            state: Mutex::new(OrderedIconSnapshot {
                sequence: 0,
                snapshot,
            }),
            publish,
        }
    }

    /// 读取完整状态，不等待正在进行的图片或文件操作。
    pub fn snapshot(&self) -> OrderedIconSnapshot {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// 发布一次状态变化，事件发出时不持有快照锁。
    fn update(&self, change: impl FnOnce(&mut IconSnapshot)) -> OrderedIconSnapshot {
        let value = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            change(&mut state.snapshot);
            state.sequence += 1;
            state.clone()
        };
        (self.publish)(&value);
        value
    }

    /// 统一序列化原生操作，并保证失败也清除 busy 状态。
    fn run(
        &self,
        action: impl FnOnce() -> Result<Option<ApplyResult>, IconError>,
    ) -> Result<Option<IconMutation>, IconError> {
        if !self.platform.supported() {
            return Err(IconError {
                code: "unavailable",
                message: "App icons are not supported on this platform.",
            });
        }
        let _guard = self.operation.lock().unwrap_or_else(|e| e.into_inner());
        self.update(|state| {
            if let IconSnapshot::Available { busy, .. } = state {
                *busy = true;
            }
        });
        let result = action();
        let state = self.update(|value| {
            if let IconSnapshot::Available { busy, .. } = value {
                *busy = false;
            }
        });
        result.map(|result| result.map(|result| IconMutation { state, result }))
    }

    /// 保存经过验证的图片，再分别尝试两个原生目标。
    pub fn set_image(&self, bytes: &[u8]) -> Result<IconMutation, IconError> {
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
    pub fn reset(&self) -> Result<IconMutation, IconError> {
        self.run(|| {
            self.store.save_default()?;
            Ok(Some(self.apply(Selection::Default, None)))
        })
        .map(|result| result.expect("reset always produces an application result"))
    }

    /// 显式重试当前保存选择；首次无配置时允许重试默认图标。
    pub fn retry_apply(&self) -> Result<IconMutation, IconError> {
        self.run(|| self.apply_saved(true))
            .map(|result| result.expect("explicit retry always applies a choice"))
    }

    /// 启动或安装替换后恢复；没有配置时保持系统现有行为。
    pub fn restore(&self) -> Result<Option<IconMutation>, IconError> {
        self.run(|| self.apply_saved(false))
    }

    /// 从可信保存记录恢复，损坏记录只报告状态而不覆盖它。
    fn apply_saved(&self, explicit: bool) -> Result<Option<ApplyResult>, IconError> {
        let choice = match self.store.load() {
            Ok(choice) => choice,
            Err(error) => {
                self.problem(
                    None,
                    "configuration_unreadable",
                    "The saved icon configuration could not be read.",
                );
                return Err(error);
            }
        };
        match choice {
            None if !explicit => Ok(None),
            None | Some(SavedChoice::Default) => Ok(Some(self.apply(Selection::Default, None))),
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
                    Err(_) => {
                        self.problem(
                            Some(Self::custom_selection(id.to_owned(), None)),
                            "image_missing",
                            "The saved icon image is missing or unreadable.",
                        );
                        Err(IconError::unreadable())
                    }
                }
            }
        }
    }

    /// 将已保存选择和目标应用结果分别发布。
    fn apply(&self, choice: Selection, png: Option<&[u8]>) -> ApplyResult {
        self.update(|state| {
            *state = IconSnapshot::Available {
                busy: true,
                selection: Some(choice.clone()),
                problem: None,
                runtime: TargetResult::Pending,
                installed: TargetResult::Pending,
            };
        });
        let runtime = self.platform.apply_runtime(png);
        let installed = self.platform.apply_installed(png);
        self.update(|state| {
            if let IconSnapshot::Available {
                runtime: current_runtime,
                installed: current_installed,
                ..
            } = state
            {
                *current_runtime = runtime.clone();
                *current_installed = installed.clone();
            }
        });
        ApplyResult {
            selection: choice,
            runtime,
            installed,
        }
    }

    /// 保存恢复问题，允许消费者重新选图或显式恢复默认。
    fn problem(&self, choice: Option<Selection>, code: &'static str, message: &'static str) {
        self.update(|state| {
            *state = IconSnapshot::Available {
                busy: true,
                selection: choice,
                problem: Some(IconProblem { code, message }),
                runtime: TargetResult::Pending,
                installed: TargetResult::Pending,
            };
        });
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
