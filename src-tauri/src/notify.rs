//! Notifications natives : seul domicile du toast Windows.
//!
//! Le plugin de notification passe par `notify-rust`, dont le backend Windows
//! ecrit toujours un sous-titre : vide chez nous, il laissait une ligne
//! blanche entre le titre et le message de la banniere. Le toast est donc
//! construit ici, avec un titre et un seul bloc de texte.

/// Choisit l'AUMID du toast : l'identifiant de l'application pour une
/// installation, celui de PowerShell pour un binaire de developpement.
///
/// Windows refuse un AUMID sans raccourci au menu Demarrer : un binaire de
/// `target` doit donc utiliser un identifiant connu du systeme. Le test porte
/// sur le dernier dossier, ce qui couvre aussi `target/<cible>/debug`.
#[cfg(windows)]
fn toast_app_id(exe_dir: &str, identifier: &str) -> String {
    let last = exe_dir.rsplit(['\\', '/']).next().unwrap_or("");
    if last.eq_ignore_ascii_case("debug") || last.eq_ignore_ascii_case("release") {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
    } else {
        identifier.to_string()
    }
}

/// Affiche une notification native.
///
/// Windows : le toast est construit ici, avec un titre et un seul bloc de
/// texte. Les autres systemes gardent le plugin de notification.
#[tauri::command]
pub fn show_toast(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri_winrt_notification::{Duration, Toast};

        // Meme regle que le plugin : l'identifiant de l'application ne sert
        // que pour la version installee, dont le raccourci du menu Demarrer
        // porte cet AUMID. En dev, Windows refuse un identifiant inconnu.
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let dir = exe
            .parent()
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        let app_id = toast_app_id(&dir, &app.config().identifier);

        Toast::new(&app_id)
            .title(&title)
            .text1(&body)
            // Meme rendu qu'avant : banniere courte et sans son.
            .duration(Duration::Short)
            .sound(None)
            .show()
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_notification::NotificationExt;
        app.notification()
            .builder()
            .title(&title)
            .body(&body)
            .show()
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    /// Un binaire de `target` n'a pas de raccourci : il doit garder l'AUMID
    /// de PowerShell, sinon Windows refuse le toast. Une installation garde
    /// l'identifiant de l'application.
    #[cfg(windows)]
    #[test]
    fn toast_app_id_separe_dev_et_installation() {
        use super::toast_app_id;
        let ps = tauri_winrt_notification::Toast::POWERSHELL_APP_ID;
        assert_eq!(toast_app_id(r"D:\repo\src-tauri\target\debug", "com.app"), ps);
        assert_eq!(
            toast_app_id(r"D:\repo\src-tauri\target\x86_64-pc-windows-msvc\debug", "com.app"),
            ps
        );
        assert_eq!(toast_app_id(r"D:\repo\src-tauri\target\release", "com.app"), ps);
        assert_eq!(
            toast_app_id(r"C:\Users\a\AppData\Local\Ratio Spoof Manager", "com.app"),
            "com.app"
        );
    }
}
