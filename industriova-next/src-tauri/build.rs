use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        tauri_build::build();
        return;
    }

    println!("cargo:rerun-if-changed=windows-app.manifest");
    let windows = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("windows-app.manifest"));
    if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu") {
        configure_gnu_manifest();
    }
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("Tauri build failed");
}

fn configure_gnu_manifest() {
    let linker = env::var_os("RUSTC_LINKER").unwrap_or_else(|| "gcc".into());
    let Ok(output) = Command::new(linker).arg("-dumpspecs").output() else {
        return;
    };
    if !output.status.success() {
        return;
    }
    let specs = String::from_utf8_lossy(&output.stdout);
    let mut lines = specs.lines();
    let Some(endfile) = lines.find(|line| *line == "*endfile:").and_then(|_| lines.next()) else {
        return;
    };
    // Tauri supplies the only application manifest; retain GCC's other end files.
    let without_manifest = endfile.replace("%{!shared:%:if-exists(default-manifest.o%s)}", "");
    if without_manifest == endfile {
        return;
    }
    let path = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo output directory"))
        .join("app-manifest.specs");
    fs::write(&path, format!("*endfile:\n{without_manifest}\n"))
        .expect("write application linker specs");
    println!("cargo:rustc-link-arg-bin=industriova-next=-specs={}", path.display());
}
