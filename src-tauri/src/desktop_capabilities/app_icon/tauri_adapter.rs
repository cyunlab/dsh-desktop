use super::{IconError, IconMutation, IconRuntime, OrderedIconSnapshot, MAX_INPUT_BYTES};
use std::sync::{mpsc, Arc};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Emitter, Manager, State,
};
use tokio::sync::oneshot;

#[cfg(target_os = "macos")]
mod macos;

/// 以接收顺序串行执行的图标领域意图。
enum Operation {
    Set(Vec<u8>),
    Reset,
    Retry,
    Restore,
}
type Reply = Result<Option<IconMutation>, IconError>;

/// Desktop 自有队列，与 Host、WebView 和提供者插件的生命周期独立。
pub struct IconService {
    runtime: Arc<IconRuntime>,
    sender: mpsc::Sender<(Operation, oneshot::Sender<Reply>)>,
}

impl IconService {
    /// 建立唯一工作线程，启动恢复也在创建时进入同一队列。
    pub fn new(app: &AppHandle) -> Arc<Self> {
        let data = app
            .path()
            .app_data_dir()
            .ok()
            .map(|path| path.join("appearance"));
        let publisher = app.clone();
        let runtime = Arc::new(IconRuntime::new(
            data,
            platform(app),
            Box::new(move |snapshot| {
                let _ = publisher.emit("app-icon:snapshot", snapshot);
            }),
        ));
        let (sender, receiver) = mpsc::channel::<(Operation, oneshot::Sender<Reply>)>();
        let worker = Arc::clone(&runtime);
        std::thread::spawn(move || {
            for (operation, reply) in receiver {
                let result = match operation {
                    Operation::Set(bytes) => worker.set_image(&bytes).map(Some),
                    Operation::Reset => worker.reset().map(Some),
                    Operation::Retry => worker.retry_apply().map(Some),
                    Operation::Restore => worker.restore(),
                };
                let _ = reply.send(result);
            }
        });
        let service = Arc::new(Self { runtime, sender });
        if cfg!(target_os = "macos") {
            let _ = service.submit(Operation::Restore);
        }
        service
    }

    /// 在进入原生工作线程前排队，保持所有调用者与生命周期操作的顺序。
    fn submit(&self, operation: Operation) -> Result<oneshot::Receiver<Reply>, IconError> {
        let (sender, receiver) = oneshot::channel();
        self.sender
            .send((operation, sender))
            .map_err(|_| connection_lost())?;
        Ok(receiver)
    }

    /// 更新器后台线程等待安装后恢复完成；不能从 AppKit 主线程调用。
    #[cfg(target_os = "macos")]
    pub fn restore_after_install(&self) {
        let result = self
            .submit(Operation::Restore)
            .and_then(|reply| reply.blocking_recv().map_err(|_| connection_lost())?);
        if result.is_err() {
            eprintln!("Saved application icon could not be restored after installation.");
        }
    }
}

/// 创建平台实现；不支持的平台仍注册稳定的 unavailable 能力。
fn platform(app: &AppHandle) -> Arc<dyn super::IconPlatform> {
    #[cfg(target_os = "macos")]
    {
        Arc::new(macos::MacIconPlatform::new(app.clone()))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Arc::new(UnsupportedPlatform)
    }
}

/// 非 macOS 平台的明确不可用实现。
#[cfg(not(target_os = "macos"))]
struct UnsupportedPlatform;

#[cfg(not(target_os = "macos"))]
impl super::IconPlatform for UnsupportedPlatform {
    /// 首版只支持 macOS。
    fn supported(&self) -> bool {
        false
    }
    /// 不支持的平台不能导入图片。
    fn normalize(&self, _: &[u8]) -> Result<super::NormalizedImage, IconError> {
        Err(IconError::invalid())
    }
    /// 不支持的平台不会触发原生操作。
    fn apply_runtime(&self, _: Option<&[u8]>) -> super::TargetResult {
        super::TargetResult::failed("Unsupported platform.")
    }
    /// 不支持的平台不会修改文件图标。
    fn apply_installed(&self, _: Option<&[u8]>) -> super::TargetResult {
        super::TargetResult::failed("Unsupported platform.")
    }
}

/// 返回桥接已断开的稳定错误。
fn connection_lost() -> IconError {
    IconError {
        code: "connection_lost",
        message: "The Desktop icon connection was lost. Read the current state before retrying.",
    }
}

/// 暴露只读协议和单项能力版本，不以操作系统字符串推断能力。
#[tauri::command]
pub fn desktop_capabilities_info() -> serde_json::Value {
    serde_json::json!({ "protocolVersion": 1, "appUpdate": 1, "appIcon": if cfg!(target_os = "macos") { Some(1) } else { None } })
}

/// 返回图标的完整有序状态。
#[tauri::command]
pub fn app_icon_snapshot(state: State<'_, Arc<IconService>>) -> OrderedIconSnapshot {
    state.runtime.snapshot()
}

/// 等待排队操作完成，内部恢复操作以外的命令总有应用结果。
async fn complete(reply: oneshot::Receiver<Reply>) -> Result<IconMutation, IconError> {
    reply
        .await
        .map_err(|_| connection_lost())??
        .ok_or_else(connection_lost)
}

/// 只接受二进制图片，不接受插件传入的源路径或目标应用路径。
#[tauri::command]
pub async fn app_icon_set_image(
    state: State<'_, Arc<IconService>>,
    request: Request<'_>,
) -> Result<IconMutation, IconError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(IconError::invalid());
    };
    if bytes.len() > MAX_INPUT_BYTES {
        return Err(IconError::too_large());
    }
    if bytes.is_empty() {
        return Err(IconError::invalid());
    }
    complete(state.submit(Operation::Set(bytes.clone()))?).await
}

/// 原子保存默认选择并独立清除两个原生目标。
#[tauri::command]
pub async fn app_icon_reset(state: State<'_, Arc<IconService>>) -> Result<IconMutation, IconError> {
    complete(state.submit(Operation::Reset)?).await
}

/// 使用 Desktop 已保存的选择重试，插件无需保留图片。
#[tauri::command]
pub async fn app_icon_retry_apply(
    state: State<'_, Arc<IconService>>,
) -> Result<IconMutation, IconError> {
    complete(state.submit(Operation::Retry)?).await
}
