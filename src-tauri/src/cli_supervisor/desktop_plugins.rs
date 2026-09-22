use super::resolve_closure_file;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

const PACKAGES: [&str; 2] = [
    "@cyunlab/dsh-desktop-capabilities",
    "@cyunlab/dsh-desktop-update-client",
];
const ASSETS: [&str; 3] = ["package.json", "lib/index.js", "lib/client.js"];
const OWNER: &[u8] = b"dsh-desktop-client-v1\n";

/// 只在真实父目录下创建普通目录，不跟随用户目录中的链接。
fn directory(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let path = parent.join(name);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => (),
        Ok(_) => return Err("Desktop client directory must be a regular directory".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&path).map_err(|error| error.to_string())?
        }
        Err(error) => return Err(error.to_string()),
    }
    Ok(path)
}

/// 检查目标文件并原子替换 Desktop 自己拥有的缓存文件。
fn save(path: &Path, bytes: &[u8]) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
            if fs::read(path).map_err(|error| error.to_string())? == bytes {
                return Ok(());
            }
        }
        Ok(_) => return Err("Desktop client asset must be a regular file".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.to_string()),
    }
    let mut temporary = tempfile::NamedTempFile::new_in(path.parent().unwrap())
        .map_err(|error| error.to_string())?;
    temporary
        .write_all(bytes)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|error| error.to_string())?;
    temporary.persist(path).map_err(|error| error.to_string())?;
    Ok(())
}

/// 让 profile 的标准包解析器发现内置 Client 包，不改 profile manifest 或发起 npm 安装。
pub(super) fn materialize(runtime_root: &Path, harness_home: &Path) -> Result<(), String> {
    let home = harness_home
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let scope = directory(&directory(&home, "node_modules")?, "@cyunlab")?;
    for package in PACKAGES {
        let sources = ASSETS
            .iter()
            .map(|asset| {
                let source = resolve_closure_file(
                    runtime_root,
                    &Path::new(package).join(asset),
                    "Desktop Client package",
                )?;
                fs::read(source).map_err(|error| error.to_string())
            })
            .collect::<Result<Vec<_>, String>>()?;
        let target = directory(&scope, package.split('/').nth(1).unwrap())?;
        let marker = target.join(".dsh-desktop-owned");
        match fs::symlink_metadata(&marker) {
            Ok(metadata)
                if metadata.is_file()
                    && !metadata.file_type().is_symlink()
                    && fs::read(&marker).map_err(|error| error.to_string())? == OWNER =>
            {
                ()
            }
            Ok(_) => return Err("Desktop client package ownership is invalid".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if fs::read_dir(&target)
                    .map_err(|error| error.to_string())?
                    .next()
                    .is_some()
                {
                    return Err("Desktop will not replace an unmanaged Client package".into());
                }
                save(&marker, OWNER)?;
            }
            Err(error) => return Err(error.to_string()),
        }
        directory(&target, "lib")?;
        for (asset, bytes) in ASSETS.iter().zip(sources) {
            save(&target.join(asset), &bytes)?;
        }
    }
    Ok(())
}
