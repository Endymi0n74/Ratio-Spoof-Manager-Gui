//! Analyse du texte échangé avec le moteur : classement des lignes de log,
//! extraction des tailles, pourcentages et vitesses de sa sortie (`printer.go`),
//! et conversion des vitesses saisies (`kbps`/`mbps`).

use anyhow::{anyhow, bail, Result};
use chrono::Local;

use crate::session::{LogEntry, LogLevel};

pub(crate) fn parse_log_line(line: &str) -> LogEntry {
    let line = line.trim();
    let timestamp = Local::now();

    // Le classement garde son ordre : annonce/tracker, puis erreur, puis
    // avertissement, puis information. Une ligne qui contient plusieurs
    // mots-cles tombe donc dans le premier qui la reconnait.
    let (level, source) = if line.contains("announce") || line.contains("tracker") {
        (LogLevel::Tracker, "tracker")
    } else if line.contains("error") || line.contains("Error") || line.contains("FAIL") {
        (LogLevel::Error, "engine")
    } else if line.contains("warn") || line.contains("Warning") {
        (LogLevel::Warn, "engine")
    } else {
        (LogLevel::Info, "engine")
    };

    LogEntry {
        timestamp,
        level,
        source: source.to_string(),
        message: line.to_string(),
    }
}

/// Convertit la saisie utilisateur en **octets par seconde**, la convention du
/// moteur (input.go : « 5mbps » = 5 × 1024 × 1024 o/s ; seuls « kbps » et
/// « mbps » sont acceptés, tout comme par `extractInputByteSpeed`). Une valeur
/// sans unité est refusée : le moteur la rejetterait aussi.
pub(crate) fn parse_speed_config(val: &str) -> Result<f64> {
    let val = val.to_lowercase().replace(',', ".").replace(' ', "");
    if val.len() > 32 {
        bail!("vitesse trop longue : « {} »", val);
    }
    let num_str: &str = match val.strip_suffix("mbps").or_else(|| val.strip_suffix("kbps")) {
        Some(num) => num,
        None => bail!("vitesse sans unité kbps/mbps : « {} »", val),
    };
    let v: f64 = num_str.parse().map_err(|_| anyhow!("vitesse invalide : « {} »", val))?;
    if !v.is_finite() || !(0.0..=1e9).contains(&v) {
        bail!("vitesse hors bornes : « {} »", val);
    }
    let mult = if val.ends_with("mbps") { 1024.0 * 1024.0 } else { 1024.0 };
    Ok(v * mult)
}

/// Analyse « <nombre><unité> » juste après un mot-clé — sans espace entre les
/// deux, au format `humanReadableSize` de printer.go — et renvoie la valeur
/// avec son unité (minuscules, l'appelant passe déjà une chaîne lowercasée).
fn number_and_unit_after<'a>(msg_lower: &'a str, keyword: &str) -> Option<(f64, &'a str)> {
    let idx = msg_lower.find(keyword)?;
    let after = &msg_lower[idx + keyword.len()..];
    let bytes = after.as_bytes();
    let mut i = 0;
    while i < bytes.len() && !bytes[i].is_ascii_digit() && bytes[i] != b'.' {
        i += 1;
    }
    let num_start = i;
    let mut dots = 0;
    while i < bytes.len() && (bytes[i].is_ascii_digit() || (bytes[i] == b'.' && dots == 0)) {
        if bytes[i] == b'.' {
            dots += 1;
        }
        i += 1;
    }
    if num_start == i {
        return None;
    }
    let val: f64 = after[num_start..i].parse().ok()?;
    let rest = &after[i..];
    let unit = &rest[..rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len())];
    if unit.is_empty() {
        return None;
    }
    Some((val, unit))
}

/// Multiplicateur vers octets d'une unité IEC du moteur (B, KiB, MiB, GiB, TiB).
fn iec_multiplier(unit: &str) -> Option<f64> {
    match unit {
        "tib" => Some(1024f64.powi(4)),
        "gib" => Some(1024f64.powi(3)),
        "mib" => Some(1024f64.powi(2)),
        "kib" => Some(1024.0),
        "b" => Some(1.0),
        _ => None,
    }
}

/// Taille qui suit un mot-clé (« downloaded: 800.00MiB »), en octets. Sert
/// aussi aux vitesses (« Upload Speed: 500.00KiB/s ») : le « /s » du format
/// n'a pas besoin d'être consommé, on obtient des octets par seconde.
pub(crate) fn parse_size_after(msg_lower: &str, keyword: &str) -> Option<f64> {
    let (val, unit) = number_and_unit_after(msg_lower, keyword)?;
    Some(val * iec_multiplier(unit)?)
}

/// Pourcentage entre parenthèses qui suit un mot-clé : « downloaded:
/// 800.00MiB(4.00%) » → 4.0.
pub(crate) fn parse_percent_after(msg_lower: &str, keyword: &str) -> Option<f64> {
    let idx = msg_lower.find(keyword)?;
    let after = &msg_lower[idx + keyword.len()..];
    let open = after.find('(')?;
    let inner = &after[open + 1..];
    let end = inner.find(')')?;
    let val: f64 = extract_first_number(&inner[..end])?.parse().ok()?;
    (0.0..=100.0).contains(&val).then_some(val)
}

fn extract_first_number(s: &str) -> Option<&str> {
    // Travaille sur les octets : on ne cherche que des chiffres ASCII, donc
    // les indices d'octets sont toujours des frontières de caractères. La
    // version précédente collectait des `char` mais slicait des octets —
    // tout contenu UTF-8 multi-octets avant le nombre paniquait
    // (« byte index is not a char boundary ») et tuait la tâche de lecture.
    let b = s.as_bytes();
    let mut start = 0;
    while start < b.len() && !b[start].is_ascii_digit() && b[start] != b'.' && b[start] != b'-' {
        start += 1;
    }
    if start >= b.len() { return None; }
    let mut end = start;
    let mut dot_count = 0;
    while end < b.len() {
        let c = b[end];
        if c.is_ascii_digit() {
            end += 1;
        } else if c == b'.' && dot_count == 0 {
            dot_count += 1;
            end += 1;
        } else {
            break;
        }
    }
    if start < end { Some(&s[start..end]) } else { None }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `parse_log_line` ne construit plus qu'un `LogEntry` : il choisit d'abord
    /// un niveau et une source, puis les applique. Le classement doit rester
    /// celui d'avant — annonce/tracker, erreur, avertissement, information —,
    /// une ligne a plusieurs mots-cles restant dans le premier reconnu.
    #[test]
    fn parse_log_line_keeps_the_level_and_source_classification() {
        let tracker = parse_log_line("#1 downloaded: 1.00MiB | announce");
        assert!(matches!(tracker.level, LogLevel::Tracker));
        assert_eq!(tracker.source, "tracker");

        let announce_wins = parse_log_line("announce error: retry failed");
        assert!(
            matches!(announce_wins.level, LogLevel::Tracker),
            "l'annonce prime sur l'erreur"
        );

        let tracker_only = parse_log_line("tracker: got 3 peers");
        assert!(matches!(tracker_only.level, LogLevel::Tracker));
        assert_eq!(tracker_only.source, "tracker");

        let error = parse_log_line("Error: connection reset");
        assert!(matches!(error.level, LogLevel::Error));
        assert_eq!(error.source, "engine");

        let fail = parse_log_line("engine FAIL");
        assert!(matches!(fail.level, LogLevel::Error));

        let lowercase_error = parse_log_line("error: connection reset");
        assert!(matches!(lowercase_error.level, LogLevel::Error));

        let warn = parse_log_line("Warning: disk almost full");
        assert!(matches!(warn.level, LogLevel::Warn));
        assert_eq!(warn.source, "engine");

        let lowercase_warn = parse_log_line("warn: retrying");
        assert!(matches!(lowercase_warn.level, LogLevel::Warn));

        let error_wins = parse_log_line("error and warn together");
        assert!(
            matches!(error_wins.level, LogLevel::Error),
            "l'erreur prime sur l'avertissement"
        );

        let trimmed = parse_log_line("  listening on 127.0.0.1:8080  ");
        assert!(matches!(trimmed.level, LogLevel::Info));
        assert_eq!(trimmed.source, "engine");
        assert_eq!(trimmed.message, "listening on 127.0.0.1:8080");
    }

    /// Les extracteurs refusent ce qu'ils ne savent pas lire, et l'UTF-8
    /// multi-octets avant le nombre ne doit pas les faire deraper : la coupe se
    /// fait sur des frontieres de caractere, jamais au milieu.
    #[test]
    fn number_and_unit_after_handles_multibyte_and_missing_units() {
        assert_eq!(
            number_and_unit_after("téléchargé: 1.50gib", "téléchargé:"),
            Some((1.5, "gib"))
        );
        assert_eq!(
            parse_size_after("téléchargé: 1.50gib", "téléchargé:"),
            Some(1.5 * 1024.0 * 1024.0 * 1024.0)
        );
        assert_eq!(number_and_unit_after("x: 7.00", "x:"), None, "unite absente : refuser");
        assert_eq!(number_and_unit_after("x: aucun", "x:"), None);
        assert_eq!(number_and_unit_after("sans mot-cle", "x:"), None);
    }

    #[test]
    fn iec_units_are_converted_to_bytes() {
        assert_eq!(parse_size_after("downloaded: 1.50gib", "downloaded:"), Some(1.5 * 1024.0 * 1024.0 * 1024.0));
        assert_eq!(parse_size_after("size: 500.00mib", "size:"), Some(500.0 * 1024.0 * 1024.0));
        assert_eq!(parse_size_after("x: 2.00kib", "x:"), Some(2048.0));
        assert_eq!(parse_size_after("x: 7.00b", "x:"), Some(7.0));
        assert_eq!(parse_size_after("x: 1.00zb", "x:"), None, "unité inconnue : refuser plutôt que deviner");
        assert_eq!(parse_size_after("x: aucun", "x:"), None);
    }

    /// L'estimateur de secours parle désormais octets/seconde, convention du
    /// moteur (input.go : 1 mbps = 1024×1024 o/s, seuls kbps/mbps existent).
    #[test]
    fn parse_speed_config_uses_engine_byte_convention() {
        assert_eq!(parse_speed_config("5mbps").unwrap(), 5.0 * 1024.0 * 1024.0);
        assert_eq!(parse_speed_config("512kbps").unwrap(), 512.0 * 1024.0);
        assert_eq!(parse_speed_config("5 MBPS").unwrap(), 5.0 * 1024.0 * 1024.0);
        assert!(parse_speed_config("5").is_err(), "le moteur refuse une vitesse sans unité");
    }

    /// `extract_first_number` ne doit jamais paniquer sur de l'UTF-8
    /// multi-octets : l'ancienne version comptait des `char` mais slicait des
    /// octets (« byte index is not a char boundary »), tuant la tâche de
    /// lecture et bloquant la session en `Running`.
    #[test]
    fn extract_first_number_survives_multibyte_utf8() {
        assert_eq!(extract_first_number("é…12"), Some("12"));
        assert_eq!(extract_first_number("日本語 3.5MiB"), Some("3.5"));
        assert_eq!(extract_first_number("téléchargé: 800.00MiB"), Some("800.00"));
        assert_eq!(extract_first_number("sans chiffre"), None);
    }

    /// `parse_speed_config` refuse `NaN`, l'infini et le négatif : ces valeurs
    /// empoisonnaient le JSON (`null` à la place des nombres) et les graphiques.
    #[test]
    fn parse_speed_config_rejects_nan_inf_and_negative() {
        assert!(parse_speed_config("nanmbps").is_err());
        assert!(parse_speed_config("infmbps").is_err());
        assert!(parse_speed_config("-5mbps").is_err());
        assert!(parse_speed_config("9999999999mbps").is_err());
        assert!(parse_speed_config("5 MBPS").is_ok());
    }
}
