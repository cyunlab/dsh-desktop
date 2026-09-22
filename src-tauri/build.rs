/// 构建 Tauri 资源，并仅在 macOS 编译图标系统边界。
fn main() {
    println!("cargo:rerun-if-env-changed=DSH_UPDATER_ENDPOINT");
    println!("cargo:rerun-if-env-changed=DSH_UPDATER_PUBLIC_KEY");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let source = "src/desktop_capabilities/app_icon/macos.m";
        println!("cargo:rerun-if-changed={source}");
        cc::Build::new()
            .file(source)
            .flag("-fobjc-arc")
            .compile("desktop_app_icon");
        for framework in ["AppKit", "ImageIO", "CoreGraphics"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
