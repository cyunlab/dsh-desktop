use super::super::{IconError, IconPlatform, NormalizedImage, TargetResult};
use std::{
    ffi::CString,
    path::{Path, PathBuf},
    sync::mpsc,
};
use tauri::AppHandle;

extern "C" {
    /// 调用系统图片解码与规范化边界。
    fn dsh_icon_normalize(
        bytes: *const u8,
        length: usize,
        png: *mut *mut u8,
        png_length: *mut usize,
        preview: *mut *mut u8,
        preview_length: *mut usize,
    ) -> i32;
    /// 在主线程设置或移除运行态图标。
    fn dsh_icon_apply_runtime(bytes: *const u8, length: usize) -> i32;
    /// 在主线程设置或移除当前应用文件图标。
    fn dsh_icon_apply_installed(
        bytes: *const u8,
        length: usize,
        path: *const std::ffi::c_char,
    ) -> i32;
}

/// 持有 Desktop 进程及其实际安装路径，不使用插件提供的定位信息。
pub struct MacIconPlatform {
    app: AppHandle,
    bundle: Option<PathBuf>,
}

impl MacIconPlatform {
    /// 在启动时记录实际应用包路径，更新替换后仍指向同一安装位置。
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            bundle: std::env::current_exe()
                .ok()
                .and_then(|path| bundle_path(&path)),
        }
    }

    /// 从后台队列调度 AppKit 调用并等待结果，不在主线程解码或写配置。
    fn apply(&self, png: Option<&[u8]>, installed: bool) -> TargetResult {
        let path = if installed {
            let Some(path) = self
                .bundle
                .as_ref()
                .and_then(|path| CString::new(path.as_os_str().as_encoded_bytes()).ok())
            else {
                return TargetResult::failed("The running application bundle is unavailable.");
            };
            Some(path)
        } else {
            None
        };
        let bytes = png.unwrap_or_default().to_vec();
        let (sender, receiver) = mpsc::sync_channel(1);
        if self
            .app
            .run_on_main_thread(move || {
                // 字节与 C 字符串的所有权覆盖整个同步原生调用。
                let result = unsafe {
                    match path {
                        Some(path) => {
                            dsh_icon_apply_installed(bytes.as_ptr(), bytes.len(), path.as_ptr())
                        }
                        None => dsh_icon_apply_runtime(bytes.as_ptr(), bytes.len()),
                    }
                };
                let _ = sender.send(result);
            })
            .is_err()
        {
            return TargetResult::failed("The application icon could not be applied.");
        }
        match receiver.recv() {
            Ok(0) => TargetResult::Applied,
            Ok(2) => TargetResult::Failed {
                code: "not_writable",
                message: "The application file icon is not writable.",
            },
            _ => TargetResult::failed("The application icon could not be applied."),
        }
    }
}

impl IconPlatform for MacIconPlatform {
    /// macOS 提供两个图标目标。
    fn supported(&self) -> bool {
        true
    }
    /// 使用 Image I/O 校验、旋转并转为 sRGB 透明补边 PNG。
    fn normalize(&self, bytes: &[u8]) -> Result<NormalizedImage, IconError> {
        normalize(bytes)
    }
    /// 请求主线程设置运行态图标。
    fn apply_runtime(&self, png: Option<&[u8]>) -> TargetResult {
        self.apply(png, false)
    }
    /// 请求主线程设置实际应用文件图标。
    fn apply_installed(&self, png: Option<&[u8]>) -> TargetResult {
        self.apply(png, true)
    }
}

/// 仅接受直接位于 .app/Contents/MacOS 中的可执行文件，不匹配外层其他应用。
fn bundle_path(executable: &Path) -> Option<PathBuf> {
    let macos = executable.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    (macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && bundle.extension()? == "app")
        .then(|| bundle.to_owned())
}

/// 把受控的原生输出复制成 Rust 所有的字节并释放 C 分配。
fn normalize(bytes: &[u8]) -> Result<NormalizedImage, IconError> {
    let (mut png, mut preview) = (std::ptr::null_mut(), std::ptr::null_mut());
    let (mut png_length, mut preview_length) = (0, 0);
    // 原生函数只在成功时返回两个 malloc 缓冲区；失败时自行清理。
    let code = unsafe {
        dsh_icon_normalize(
            bytes.as_ptr(),
            bytes.len(),
            &mut png,
            &mut png_length,
            &mut preview,
            &mut preview_length,
        )
    };
    if code == 2 {
        return Err(IconError::too_large());
    }
    if code != 0 {
        return Err(IconError::invalid());
    }
    let result = unsafe {
        let result = NormalizedImage {
            png: std::slice::from_raw_parts(png, png_length).to_vec(),
            preview: std::slice::from_raw_parts(preview, preview_length).to_vec(),
        };
        libc::free(png.cast());
        libc::free(preview.cast());
        result
    };
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 真正经过 Image I/O 的 PNG 导入会产生两个规范尺寸并拒绝伪造格式。
    #[test]
    fn normalizes_png_and_rejects_other_bytes() {
        let image = normalize(include_bytes!("../../../../icons/128x128.png")).unwrap();
        assert_eq!(&image.png[16..24], &[0, 0, 4, 0, 0, 0, 4, 0]);
        assert_eq!(&image.preview[16..24], &[0, 0, 0, 96, 0, 0, 0, 96]);
        assert_eq!(
            normalize(b"not an image").err().unwrap().code,
            "invalid_image"
        );
        assert_eq!(
            bundle_path(Path::new("/Applications/DSH.app/Contents/MacOS/dsh")),
            Some(PathBuf::from("/Applications/DSH.app"))
        );
        assert_eq!(bundle_path(Path::new("/tmp/debug/dsh")), None);
    }

    /// 真实解码保留透明度、完整非正方形内容，并在缩放前处理 JPEG 方向。
    #[test]
    fn preserves_alpha_padding_and_jpeg_orientation() {
        for (source, expected_alpha) in [
            (
                include_bytes!("../fixtures/transparent-wide.png").as_slice(),
                128u8,
            ),
            (include_bytes!("../fixtures/rotated.jpg").as_slice(), 255u8),
        ] {
            let normalized = normalize(source).unwrap();
            let decoded = image::load_from_memory(&normalized.png)
                .unwrap()
                .into_rgba8();
            assert_eq!(decoded.dimensions(), (1024, 1024));
            assert_eq!(decoded.get_pixel(512, 20)[3], 0);
            assert!(decoded.get_pixel(20, 512)[3].abs_diff(expected_alpha) <= 1);
            assert!(decoded.get_pixel(512, 512)[0] >= 230);
        }
        assert_eq!(
            normalize(include_bytes!("../fixtures/over-pixel-limit.png"))
                .err()
                .unwrap()
                .code,
            "image_too_large"
        );
    }
}
