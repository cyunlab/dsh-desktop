use super::*;
use std::sync::Arc;

/// 用确定性系统边界模拟原生文件图标应用失败。
struct FakePlatform {
    fail_installed: bool,
}

impl IconPlatform for FakePlatform {
    /// 测试环境支持图标能力。
    fn supported(&self) -> bool {
        true
    }
    /// 输入字节在此测试中已经代表规范化图片。
    fn normalize(&self, bytes: &[u8]) -> Result<NormalizedImage, IconError> {
        if bytes.is_empty() {
            return Err(IconError::invalid());
        }
        Ok(NormalizedImage {
            png: bytes.to_vec(),
            preview: vec![1, 2, 3],
        })
    }
    /// 模拟运行态图标成功。
    fn apply_runtime(&self, _: Option<&[u8]>) -> TargetResult {
        TargetResult::Applied
    }
    /// 独立模拟安装文件图标结果。
    fn apply_installed(&self, _: Option<&[u8]>) -> TargetResult {
        if self.fail_installed {
            TargetResult::failed("File icon could not be changed.")
        } else {
            TargetResult::Applied
        }
    }
}

/// 部分原生失败仍保存用户选择，并能由新进程恢复。
#[test]
fn partial_application_survives_reopening_and_retry() {
    let home = tempfile::tempdir().unwrap();
    let first = IconRuntime::new(
        Some(home.path().to_owned()),
        Arc::new(FakePlatform {
            fail_installed: true,
        }),
        Box::new(|_| {}),
    );
    let result = first.set_image(b"normalized user image").unwrap().result;
    assert_eq!(result.runtime, TargetResult::Applied);
    assert!(matches!(result.installed, TargetResult::Failed { .. }));
    drop(first);
    let second = IconRuntime::new(
        Some(home.path().to_owned()),
        Arc::new(FakePlatform {
            fail_installed: false,
        }),
        Box::new(|_| {}),
    );
    let recovered = second.restore().unwrap().unwrap().result;
    assert_eq!(recovered.selection, result.selection);
    assert_eq!(recovered.installed, TargetResult::Applied);
}

/// 创建使用真实文件存储和确定性系统边界的图标服务。
fn runtime(root: &std::path::Path) -> IconRuntime {
    IconRuntime::new(
        Some(root.to_owned()),
        Arc::new(FakePlatform {
            fail_installed: false,
        }),
        Box::new(|_| {}),
    )
}

/// 无配置时不修改原生图标；明确恢复默认则持久保存并在重开后继续清除。
#[test]
fn reset_is_persisted_and_absent_configuration_does_not_apply() {
    let home = tempfile::tempdir().unwrap();
    let first = runtime(home.path());
    assert!(first.restore().unwrap().is_none());
    first.set_image(b"old icon").unwrap();
    assert_eq!(first.reset().unwrap().result.selection, Selection::Default);
    assert_eq!(
        runtime(home.path())
            .restore()
            .unwrap()
            .unwrap()
            .result
            .selection,
        Selection::Default
    );
    assert_eq!(
        std::fs::read_dir(home.path().join("icons"))
            .unwrap()
            .count(),
        0
    );
}

/// 验证失败和配置提交失败都保留上一份可恢复图片，且不会清理它。
#[test]
fn rejected_image_and_failed_commit_keep_previous_choice() {
    let home = tempfile::tempdir().unwrap();
    let first = runtime(home.path());
    let old = first.set_image(b"previous image").unwrap().result.selection;
    assert_eq!(first.set_image(&[]).unwrap_err().code, "invalid_image");
    assert_eq!(
        first
            .set_image(&vec![0; MAX_INPUT_BYTES + 1])
            .unwrap_err()
            .code,
        "image_too_large"
    );
    // 用目录阻止配置文件替换，避免依赖测试用户的权限或 root 行为。
    let config = home.path().join("app-icon.json");
    let previous = std::fs::read(&config).unwrap();
    std::fs::remove_file(&config).unwrap();
    std::fs::create_dir(&config).unwrap();
    assert_eq!(
        first.set_image(b"new image").unwrap_err().code,
        "storage_failed"
    );
    assert!(
        matches!(first.snapshot().snapshot, IconSnapshot::Available { busy: false, selection: Some(ref choice), .. } if choice == &old)
    );
    std::fs::remove_dir(&config).unwrap();
    std::fs::write(&config, previous).unwrap();
    assert_eq!(
        runtime(home.path())
            .restore()
            .unwrap()
            .unwrap()
            .result
            .selection,
        old
    );
}

/// 损坏配置和缺失图片均成为可恢复诊断，不默默覆盖用户选择。
#[test]
fn unreadable_state_is_reported_and_can_be_reset() {
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("app-icon.json");
    std::fs::write(&config, b"broken JSON").unwrap();
    let first = runtime(home.path());
    assert_eq!(
        first.restore().unwrap_err().code,
        "configuration_unreadable"
    );
    assert!(matches!(
        first.snapshot().snapshot,
        IconSnapshot::Available {
            selection: None,
            problem: Some(IconProblem {
                code: "configuration_unreadable",
                ..
            }),
            ..
        }
    ));
    let choice = first
        .set_image(b"image to remove")
        .unwrap()
        .result
        .selection;
    let Selection::Custom { image_id, .. } = &choice else {
        panic!("Expected custom icon")
    };
    std::fs::remove_file(home.path().join(format!("icons/{image_id}.png"))).unwrap();
    assert_eq!(
        first.retry_apply().unwrap_err().code,
        "configuration_unreadable"
    );
    assert!(matches!(
        first.snapshot().snapshot,
        IconSnapshot::Available {
            problem: Some(IconProblem {
                code: "image_missing",
                ..
            }),
            ..
        }
    ));
    assert_eq!(first.reset().unwrap().result.selection, Selection::Default);
}
