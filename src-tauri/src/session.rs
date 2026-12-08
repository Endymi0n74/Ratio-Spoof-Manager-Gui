use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Local};
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use uuid::Uuid;

use crate::process::{force_kill, request_graceful_stop, ProcessHandle, STOP_GRACE_PERIOD};

// Limite de logs en mémoire par session (rotation)
const MAX_LOGS_PER_SESSION: usize = 200;

/// Fenetre minimale entre deux annonces pour en deduire une vitesse. Les
/// annonces arrivent toutes les ~30 s : une fenetre plus courte (rafale de
/// re-annonces) n'est pas une mesure et donnerait un pic artificiel ; elle est
/// reportee a la progression suivante.
const MIN_ANNOUNCE_WINDOW_SECS: f64 = 5.0;
// Nombre de logs renvoyés par l'API (pas besoin de tout cloner)
const API_LOG_LIMIT: usize = 50;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionConfig {
    pub torrent_path: String,
    pub downloaded: String,
    pub dl_speed: String,
    pub uploaded: String,
    pub ul_speed: String,
    pub port: u16,
    pub client: String,
    pub engine_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionState {
    pub id: String,
    pub config: SessionConfig,
    pub status: SessionStatus,
    /// D'ou vient `current_*_speed` (voir `SpeedSource`). Interne : absent de
    /// l'API.
    #[serde(skip)]
    pub speed_source: SpeedSource,
    /// Instant et totaux de la derniere mesure aboutie : base de la vitesse
    /// deduite du trafic (voir `update_stats_from_log`). Interne : absent de
    /// l'API.
    #[serde(skip)]
    pub speed_reference: Option<(DateTime<Local>, f64, f64)>,
    /// Numero de la derniere annonce vue (`#3` dans le bloc du moteur). Le
    /// moteur reimprime tout son historique chaque seconde : un numero
    /// superieur est la seule marque d'une nouvelle annonce, donc la seule
    /// facon de publier un debit nul quand les totaux ne progressent plus.
    /// Interne : absent de l'API.
    #[serde(skip)]
    pub announce_seq: Option<u32>,
    pub created_at: DateTime<Local>,
    pub last_update: DateTime<Local>,
    pub last_announce: Option<DateTime<Local>>,
    pub total_uploaded_mb: f64,
    pub total_downloaded_mb: f64,
    pub current_upload_speed: f64,
    pub current_download_speed: f64,
    pub ratio: f64,
    pub logs: Vec<LogEntry>,
    pub progress_percent: f64,
    pub elapsed_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Starting,
    Running,
    Paused,
    Stopping,
    Stopped,
    Error(String),
}

/// Origine de la vitesse courante, par confiance croissante.
///
/// Le bloc « Upload Speed: … » que le moteur imprime chaque seconde ne repete
/// que la consigne configuree : il ne doit pas ecraser une vitesse deduite du
/// trafic, sinon la vitesse affichee est constante et sa variation aussi.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SpeedSource {
    /// Aucune mesure encore : la config sert de repli.
    #[default]
    None,
    /// Bloc par seconde du moteur (sa consigne).
    Header,
    /// Ecart des totaux entre deux annonces (trafic reel).
    Announce,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub timestamp: DateTime<Local>,
    pub level: LogLevel,
    pub source: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Info,
    Warn,
    Error,
    Tracker,
    Debug,
}

/// Vue légère d'une session pour l'API (sans tous les logs)
#[derive(Debug, Clone, Serialize)]
pub struct SessionView {
    pub id: String,
    pub config: SessionConfig,
    pub status: SessionStatus,
    pub created_at: DateTime<Local>,
    pub last_update: DateTime<Local>,
    pub last_announce: Option<DateTime<Local>>,
    pub total_uploaded_mb: f64,
    pub total_downloaded_mb: f64,
    pub current_upload_speed: f64,
    pub current_download_speed: f64,
    pub ratio: f64,
    pub logs: Vec<LogEntry>,
    pub progress_percent: f64,
    pub elapsed_seconds: u64,
}

pub struct SessionManager {
    sessions: Arc<DashMap<String, SessionState>>,
    // Handle Tauri (et non tokio) : les tâches sont créées via
    // `tauri::async_runtime::spawn` pour rester valables depuis un thread hors
    // runtime (cf. régression 0xc0000409).
    processes: Arc<DashMap<String, tauri::async_runtime::JoinHandle<()>>>,
    /// Pid du moteur par session : permet de lui adresser un signal d'arrêt
    /// depuis `stop_session`, indépendamment de la tâche qui lit sa sortie.
    pids: Arc<DashMap<String, u32>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(DashMap::new()),
            processes: Arc::new(DashMap::new()),
            pids: Arc::new(DashMap::new()),
        }
    }

    pub async fn create_session(&self, config: SessionConfig) -> Result<String> {
        // Résout le moteur avant de créer l'état de session : si le sidecar est
        // absent du bundle ou si le chemin personnalisé est invalide, l'erreur
        // remonte directement à l'interface au lieu de laisser une session
        // fantôme bloquée en « Starting ».
        let engine_path = crate::process::resolve_engine_path(&config.engine_path)?;
        let engine = engine_path.to_string_lossy().to_string();

        let id = Uuid::new_v4().to_string();
        let now = Local::now();
        let state = SessionState {
            id: id.clone(),
            config: config.clone(),
            status: SessionStatus::Starting,
            created_at: now,
            last_update: now,
            last_announce: None,
            speed_source: SpeedSource::None,
            speed_reference: None,
            announce_seq: None,
            total_uploaded_mb: 0.0,
            total_downloaded_mb: 0.0,
            current_upload_speed: 0.0,
            current_download_speed: 0.0,
            ratio: 0.0,
            logs: vec![LogEntry {
                timestamp: now,
                level: LogLevel::Info,
                source: "manager".to_string(),
                message: format!("Session initialisée (moteur : {})", engine_path.display()),
            }],
            progress_percent: 0.0,
            elapsed_seconds: 0,
        };

        self.sessions.insert(id.clone(), state);

        let args = vec![
            "-t".to_string(), config.torrent_path,
            "-d".to_string(), config.downloaded,
            "-ds".to_string(), config.dl_speed,
            "-u".to_string(), config.uploaded,
            "-us".to_string(), config.ul_speed,
            "-p".to_string(), config.port.to_string(),
            "-c".to_string(), config.client,
        ];

        let sessions = self.sessions.clone();
        let pids = self.pids.clone();
        let id_clone = id.clone();

        // `tauri::async_runtime::spawn` plutôt que `tokio::spawn` : la tâche
        // doit pouvoir être créée même depuis un thread hors runtime (commande
        // synchrone, tests) au lieu de paniquer.
        let handle = tauri::async_runtime::spawn(async move {
            match ProcessHandle::spawn(&engine, args, None).await {
                Ok(mut proc) => {
                    // La session peut disparaître à tout instant (bouton ✕,
                    // arrêt demandé pendant le démarrage) : chaque accès se
                    // fait donc sans `unwrap()`, une panique ici tuerait
                    // l'application entière. Si la session a été supprimée, le
                    // drop de `proc` (`kill_on_drop`) tue le moteur.
                    if let Some(mut s) = sessions.get_mut(&id_clone) {
                        s.status = SessionStatus::Running;
                        s.last_update = Local::now();
                        push_log(&mut s, LogLevel::Info, "manager", "Moteur démarré");
                    }
                    // Perte éventuelle de la garantie anti-orphelin : elle ne se
                    // voit nulle part ailleurs (l'application tourne normalement),
                    // donc elle doit apparaître dans le journal de la session.
                    log_orphan_protection(&sessions, &id_clone, proc.job_warning.as_deref());

                    if let Some(pid) = proc.pid() {
                        // La session a pu être supprimée pendant le spawn
                        // (✕ cliqué pendant le démarrage) : insérer un pid
                        // sans tâche pour le nettoyer laisserait une entrée
                        // orpheline. On tue dans ce cas le moteur aussitôt.
                        if sessions.contains_key(&id_clone) {
                            pids.insert(id_clone.clone(), pid);
                        } else {
                            let _ = proc.child.kill().await;
                            return;
                        }
                    }

                    while let Some(line) = proc.output_rx.recv().await {
                        if let Some(mut s) = sessions.get_mut(&id_clone) {
                            let log = parse_log_line(&line);
                            update_stats_from_log(&mut s, &log);
                            push_log(&mut s, log.level, &log.source, &log.message);
                        } else {
                            // Session supprimée en cours de lecture : on ne
                            // jette plus les lignes dans le vide, on casse la
                            // boucle pour laisser le `Child` se faire dropper
                            // (`kill_on_drop` tue le moteur).
                            break;
                        }
                    }

                    let status = match proc.child.wait().await {
                        Ok(s) => s,
                        Err(e) => {
                            eprintln!("attente du moteur : {e}");
                            pids.remove(&id_clone);
                            if let Some(mut s) = sessions.get_mut(&id_clone) {
                                s.status = SessionStatus::Error(format!("attente du moteur : {e}"));
                                s.last_update = Local::now();
                            }
                            return;
                        }
                    };
                    // Le moteur a quitté : plus rien à signaler pour cette session.
                    pids.remove(&id_clone);
                    if let Some(mut s) = sessions.get_mut(&id_clone) {
                        if status.success() {
                            s.status = SessionStatus::Stopped;
                            s.last_update = Local::now();
                            push_log(&mut s, LogLevel::Info, "manager", "Moteur arrêté");
                        } else {
                            s.status = SessionStatus::Error(format!("moteur sorti avec le code {status}"));
                            s.last_update = Local::now();
                            push_log(&mut s, LogLevel::Error, "manager", &format!("Le moteur a quitté en erreur ({status}) — vérifiez le torrent et les vitesses"));
                        }
                    }
                }
                Err(e) => {
                    if let Some(mut s) = sessions.get_mut(&id_clone) {
                        s.status = SessionStatus::Error(e.to_string());
                        s.last_update = Local::now();
                        push_log(&mut s, LogLevel::Error, "manager", &format!("Échec du démarrage: {}", e));
                    }
                }
            }
        });

        self.processes.insert(id.clone(), handle);
        Ok(id)
    }

    /// Arrête le moteur d'une session.
    ///
    /// L'ancienne version se contentait d'annuler la tâche de lecture : le
    /// `Child` était alors simplement abandonné, donc le processus continuait
    /// d'annoncer au tracker en orphelin pendant que l'interface affichait
    /// « arrêté ». Ici le moteur reçoit un vrai signal d'arrêt (équivalent de
    /// `SIGTERM`), ce qui lui permet d'envoyer son annonce finale ; à défaut, il
    /// est tué de force après le délai de grâce.
    pub fn stop_session(&self, id: &str) -> Result<()> {
        let pid = match self.pids.get(id).map(|entry| *entry.value()) {
            Some(pid) => pid,
            None => {
                // Moteur pas encore lancé (arrêt demandé pendant le démarrage) ou
                // déjà sorti : il n'y a plus de processus à signaler.
                if let Some((_, handle)) = self.processes.remove(id) {
                    handle.abort();
                }
                self.mark_stopped(id);
                return Ok(());
            }
        };

        // Session inconnue du backend (restaurée côté interface uniquement) :
        // un `ok_or_else` ici transformerait le clic en erreur 500 sans
        // information — la session n'a de toute façon rien à arrêter.
        if !self.sessions.contains_key(id) {
            return Ok(());
        }

        {
            let mut s = self
                .sessions
                .get_mut(id)
                .ok_or_else(|| anyhow!("session inconnue : {id}"))?;
            if s.status == SessionStatus::Stopped {
                return Ok(());
            }
            s.status = SessionStatus::Stopping;
            s.last_update = Local::now();
            push_log(
                &mut s,
                LogLevel::Info,
                "manager",
                "Arrêt propre demandé au moteur",
            );
        }

        // La tâche de lecture n'est plus référencée, mais elle n'est pas annulée :
        // elle doit continuer à lire la sortie du moteur pour recueillir son
        // annonce finale « stopped », puis passera elle-même la session en
        // « arrêté ».
        self.processes.remove(id);

        if let Err(e) = request_graceful_stop(pid) {
            self.log(id, LogLevel::Warn, &format!("{e} — arrêt forcé immédiat"));
            self.kill_now(id, pid);
            return Ok(());
        }

        // Filet de sécurité : un moteur coincé dans sa boucle de retry réseau peut
        // ignorer le signal. On lui laisse le délai de grâce, puis on le tue.
        //
        // `tauri::async_runtime::spawn` et non `tokio::spawn` : `stop_session`
        // est appelée depuis le dispatch IPC, qui peut ne pas être un worker
        // tokio — un `tokio::spawn` y panique (« Must be called from the context
        // of a Tokio 1.x runtime ») et, la panique remontant dans le rappel
        // WebView2 FFI, abortait le processus (crash 0xc0000409 au clic sur
        // Arrêter). Elle part donc sur le runtime global de Tauri.
        let pids = self.pids.clone();
        let sessions = self.sessions.clone();
        let id = id.to_string();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(STOP_GRACE_PERIOD).await;
            if !pids.contains_key(&id) {
                return; // déjà arrêté proprement
            }
            match force_kill(pid) {
                Ok(()) => push_log_shared(
                    &sessions,
                    &id,
                    LogLevel::Warn,
                    &format!(
                        "Moteur tué de force : il n'a pas répondu au signal d'arrêt en {} s",
                        STOP_GRACE_PERIOD.as_secs()
                    ),
                ),
                Err(e) => push_log_shared(&sessions, &id, LogLevel::Error, &e.to_string()),
            }
        });

        Ok(())
    }

    /// Supprime une session : tue son moteur s'il vit encore, puis retire
    /// l'état de la carte et des listes.
    ///
    /// Idempotente : supprimer une session déjà absente réussit. Les sessions
    /// restaurées du localStorage n'existent que côté interface (leurs moteurs
    /// sont morts avec l'application précédente) et leur ✕ doit fonctionner
    /// comme celui d'une session que le backend connaît.
    pub fn delete_session(&self, id: &str) -> Result<()> {
        // La tâche de lecture est annulée avant toute autre opération : une fois
        // l'état retiré, ses `get_mut().unwrap()` ne doivent plus jamais être
        // atteints. Son `Child` est lâché à cette occasion et `kill_on_drop`
        // tue alors le moteur s'il vivait encore.
        if let Some((_, handle)) = self.processes.remove(id) {
            handle.abort();
        }
        if let Some(pid) = self.pids.get(id).map(|entry| *entry.value()) {
            self.pids.remove(id);
            if let Err(e) = force_kill(pid) {
                // Déjà sorti tout seul entre le retrait de la tâche et ici :
                // rien à tuer, ce n'est pas un échec de la suppression.
                eprintln!("moteur déjà absent lors de la suppression (pid {pid}) : {e}");
            }
        }
        let _ = self.sessions.remove(id);
        Ok(())
    }

    /// Tue le moteur immédiatement (signal refusé par le système).
    fn kill_now(&self, id: &str, pid: u32) {
        match force_kill(pid) {
            Ok(()) => self.log(id, LogLevel::Warn, "Moteur tué sans arrêt propre"),
            Err(e) => self.log(id, LogLevel::Error, &e.to_string()),
        }
    }

    fn mark_stopped(&self, id: &str) {
        if let Some(mut s) = self.sessions.get_mut(id) {
            s.status = SessionStatus::Stopped;
            s.last_update = Local::now();
        }
    }

    fn log(&self, id: &str, level: LogLevel, message: &str) {
        push_log_shared(&self.sessions, id, level, message);
    }

    /// Arrête tous les moteurs, pour la fermeture de l'application.
    ///
    /// Sans cela, quitter la fenêtre laissait les moteurs orphelins continuer à
    /// annoncer au tracker jusqu'à la mort de la machine. Le délai de grâce
    /// borne l'attente : les moteurs qui n'ont pas répondu sont tués, et leur
    /// nombre est renvoyé pour information. Les échecs sont journalisés sur
    /// `stderr` (visible en dev ; en release Windows l'UI affiche le compte).
    pub async fn shutdown(&self, grace: Duration) -> usize {
        // Re-snapshot en boucle : une session créée pendant la grâce ne doit
        // pas être oubliée (orphelin Unix garanti sinon).
        let deadline = tokio::time::Instant::now() + grace;
        loop {
            let ids: Vec<String> = self.pids.iter().map(|entry| entry.key().clone()).collect();
            if ids.is_empty() {
                return 0;
            }
            for id in &ids {
                if let Err(e) = self.stop_session(id) {
                    eprintln!("arrêt de la session {id} impossible : {e}");
                }
            }
            if tokio::time::Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
            if self.pids.is_empty() {
                return 0;
            }
        }

        let leftovers: Vec<(String, u32)> = self
            .pids
            .iter()
            .map(|entry| (entry.key().clone(), *entry.value()))
            .collect();
        let mut killed = 0;
        for (id, pid) in leftovers {
            // Ne tuer que si la session est toujours en cours d'arrêt : le pid
            // a pu être réutilisé par l'OS entre-temps.
            let still_stopping = self
                .sessions
                .get(&id)
                .map(|s| s.status == SessionStatus::Stopping)
                .unwrap_or(false);
            if !still_stopping {
                self.pids.remove(&id);
                continue;
            }
            match force_kill(pid) {
                Ok(()) => killed += 1,
                Err(e) => eprintln!("échec du kill forcé de {id} (pid {pid}) : {e}"),
            }
            self.pids.remove(&id);
        }
        killed
    }

    pub fn pause_session(&self, id: &str) -> Result<()> {
        let mut s = self
            .sessions
            .get_mut(id)
            .ok_or_else(|| anyhow!("session inconnue : {id}"))?;
        match &s.status {
            SessionStatus::Running => {
                s.status = SessionStatus::Paused;
                s.last_update = Local::now();
                Ok(())
            }
            SessionStatus::Paused => Ok(()),
            // `pause` ne signale jamais le moteur : le passer sur une session
            // sans processus (ou en cours d'arrêt) fabriquerait un état
            // mensonger. Les états terminaux sont donc refusés explicitement.
            other => bail!("pause impossible depuis l'état {other:?}"),
        }
    }

    pub fn resume_session(&self, id: &str) -> Result<()> {
        let mut s = self
            .sessions
            .get_mut(id)
            .ok_or_else(|| anyhow!("session inconnue : {id}"))?;
        match &s.status {
            SessionStatus::Paused => {
                s.status = SessionStatus::Running;
                s.last_update = Local::now();
                Ok(())
            }
            SessionStatus::Running => Ok(()),
            // Reprendre une session arrêtée ou en erreur sans processus
            // recréait un `Running` fantôme dont l'estimateur fabriquait de
            // l'upload linéaire indéfiniment. Interdit.
            other => bail!("reprise impossible depuis l'état {other:?}"),
        }
    }

    /// Renvoie toutes les sessions avec seulement les N derniers logs (pas de clone massif)
    pub fn get_all_sessions(&self) -> Vec<SessionView> {
        let now = Local::now();
        self.sessions.iter().map(|entry| {
            let s = entry.value();
            to_view_limited(s, now, API_LOG_LIMIT)
        }).collect()
    }

    /// Renvoie seulement les sessions modifiées depuis un timestamp (API diff)
    pub fn get_sessions_since(&self, since: DateTime<Local>) -> Vec<SessionView> {
        let now = Local::now();
        self.sessions
            .iter()
            .filter(|entry| entry.value().last_update > since)
            .map(|entry| {
                let s = entry.value();
                to_view_limited(s, now, API_LOG_LIMIT)
            })
            .collect()
    }

    pub fn get_session_logs(&self, id: &str, limit: usize) -> Option<Vec<LogEntry>> {
        self.sessions.get(id).map(|s| {
            let start = s.logs.len().saturating_sub(limit);
            s.logs[start..].to_vec()
        })
    }
}

/// Porte au journal de la session toute perte de la garantie « aucun moteur ne
/// survit à l'application » : un `eprintln!` côté backend serait invisible dans
/// une application GUI, et l'utilisateur croirait la protection active.
fn log_orphan_protection(
    sessions: &DashMap<String, SessionState>,
    id: &str,
    warning: Option<&str>,
) {
    if let Some(warning) = warning {
        push_log_shared(sessions, id, LogLevel::Warn, warning);
    }
}

/// Ajoute un log depuis un contexte qui n'a pas déjà l'état de la session en
/// main (tâches de fond : garde-fou d'arrêt forcé).
fn push_log_shared(
    sessions: &DashMap<String, SessionState>,
    id: &str,
    level: LogLevel,
    message: &str,
) {
    if let Some(mut s) = sessions.get_mut(id) {
        s.last_update = Local::now();
        push_log(&mut s, level, "manager", message);
    }
}

/// Ajoute un log avec rotation automatique
fn push_log(state: &mut SessionState, level: LogLevel, source: &str, message: &str) {
    state.logs.push(LogEntry {
        timestamp: Local::now(),
        level,
        source: source.to_string(),
        message: message.to_string(),
    });
    if state.logs.len() > MAX_LOGS_PER_SESSION {
        // Rotation: supprime les plus anciens par batch de 50 pour éviter le shift constant
        let to_remove = state.logs.len() - MAX_LOGS_PER_SESSION + 50;
        state.logs.drain(0..to_remove.min(state.logs.len()));
    }
}

/// Convertit avec calcul des stats et slice de logs
fn to_view_limited(state: &SessionState, now: DateTime<Local>, log_limit: usize) -> SessionView {
    let elapsed = now.signed_duration_since(state.created_at).num_seconds().max(0) as u64;
    let mut total_uploaded = state.total_uploaded_mb;
    let mut total_downloaded = state.total_downloaded_mb;
    let mut upload_speed = state.current_upload_speed;
    let mut download_speed = state.current_download_speed;
    let mut ratio = state.ratio;
    let progress = state.progress_percent;

    // Session en cours : la vitesse vient de l'etat — ecart des annonces, sinon
    // bloc du moteur, sinon consigne (voir `SpeedSource`). La config ne sert
    // que de repli tant qu'aucune mesure n'est arrivee.
    if state.status == SessionStatus::Running {
        if state.speed_source == SpeedSource::None {
            if let Ok(ul_bps) = parse_speed_config(&state.config.ul_speed) {
                upload_speed = ul_bps / 1024.0;
            }
            if let Ok(dl_bps) = parse_speed_config(&state.config.dl_speed) {
                download_speed = dl_bps / 1024.0;
            }
        }

        // Totaux : entre deux annonces (toutes les ~30 s), on complete avec la
        // consigne — l'engine l'applique en octets/seconde (cf. input.go). Cet
        // estimateur reste sur la consigne : l'extrapoler avec une vitesse
        // deduite du trafic gonflerait le total apres un pic.
        if let Ok(ul_bps) = parse_speed_config(&state.config.ul_speed) {
            let estimated = ul_bps * elapsed as f64 / (1024.0 * 1024.0);
            if total_uploaded < estimated {
                total_uploaded = estimated;
            }
        }
        if let Ok(dl_bps) = parse_speed_config(&state.config.dl_speed) {
            let estimated = dl_bps * elapsed as f64 / (1024.0 * 1024.0);
            if total_downloaded < estimated {
                total_downloaded = estimated;
            }
        }
        if total_downloaded > 0.0 {
            ratio = (total_uploaded / total_downloaded).min(999.9);
        }
    }

    let logs_start = state.logs.len().saturating_sub(log_limit);
    let logs = state.logs[logs_start..].to_vec();

    SessionView {
        id: state.id.clone(),
        config: state.config.clone(),
        status: state.status.clone(),
        created_at: state.created_at,
        last_update: state.last_update,
        last_announce: state.last_announce,
        total_uploaded_mb: total_uploaded,
        total_downloaded_mb: total_downloaded,
        current_upload_speed: upload_speed,
        current_download_speed: download_speed,
        ratio,
        logs,
        progress_percent: progress,
        elapsed_seconds: elapsed,
    }
}

fn parse_log_line(line: &str) -> LogEntry {
    let line = line.trim();
    let timestamp = Local::now();

    if line.contains("announce") || line.contains("tracker") {
        LogEntry {
            timestamp,
            level: LogLevel::Tracker,
            source: "tracker".to_string(),
            message: line.to_string(),
        }
    } else if line.contains("error") || line.contains("Error") || line.contains("FAIL") {
        LogEntry {
            timestamp,
            level: LogLevel::Error,
            source: "engine".to_string(),
            message: line.to_string(),
        }
    } else if line.contains("warn") || line.contains("Warning") {
        LogEntry {
            timestamp,
            level: LogLevel::Warn,
            source: "engine".to_string(),
            message: line.to_string(),
        }
    } else {
        LogEntry {
            timestamp,
            level: LogLevel::Info,
            source: "engine".to_string(),
            message: line.to_string(),
        }
    }
}

/// Alimente les statistiques depuis la sortie réelle du moteur (printer.go),
/// dont les valeurs sont au format IEC sans espace : « 800.00MiB ».
///
/// Deux familles de lignes :
/// - l'annonce, toutes les ~30 s : `#1 downloaded: 800.00MiB(4.00%) | left:
///   19.20GiB | uploaded: 200.00MiB | next announce in: 4m26s` — elle porte
///   les **totaux cumulés** réels côté tracker ;
/// - le bloc rafraîchi chaque seconde : `Download Speed: 2.00MiB/s`,
///   `Upload Speed: 500.00KiB/s`, `Size: 30.00GiB`.
fn update_stats_from_log(state: &mut SessionState, log: &LogEntry) {
    let msg = &log.message;
    let now = Local::now();

    state.last_update = now;
    state.elapsed_seconds = now.signed_duration_since(state.created_at).num_seconds().max(0) as u64;

    let msg_lower = msg.to_lowercase();

    // Totaux : la ligne d'annonce fait foi, on ne garde que les valeurs
    // croissantes (chaque annonce repart de l'état cumulé du tracker).
    if msg_lower.contains("downloaded:") {
        // Totaux avant cette ligne. Le moteur reimprime tout son historique a
        // chaque seconde avec les memes valeurs : seule une progression de
        // total est un evenement.
        let before = (state.total_uploaded_mb, state.total_downloaded_mb);
        // Une vraie annonce se reconnait a son numero (`#1`, `#2`, ...), qui ne
        // progresse qu'une fois par cycle alors que les lignes d'historique
        // sont recopiees telles quelles. Sans ce signal, un total qui ne bouge
        // plus (trafic arrete, tracker muet) ne produirait jamais de mesure et
        // la derniere vitesse resterait affichee pour toujours.
        let is_new_announce = match parse_announce_seq(&msg_lower) {
            Some(seq) => {
                let is_new = !matches!(state.announce_seq, Some(seen) if seen >= seq);
                state.announce_seq = state.announce_seq.max(Some(seq));
                is_new
            }
            None => false,
        };
        state.last_announce = Some(now);
        if let Some(bytes) = parse_size_after(&msg_lower, "downloaded:") {
            let total_mb = bytes / (1024.0 * 1024.0);
            if total_mb > state.total_downloaded_mb {
                state.total_downloaded_mb = total_mb;
            }
        }
        if let Some(pct) = parse_percent_after(&msg_lower, "downloaded:") {
            state.progress_percent = pct;
        }
        if let Some(bytes) = parse_size_after(&msg_lower, "uploaded:") {
            let total_mb = bytes / (1024.0 * 1024.0);
            if total_mb > state.total_uploaded_mb {
                state.total_uploaded_mb = total_mb;
            }
        }
        if state.total_downloaded_mb > 0.0 {
            state.ratio = (state.total_uploaded_mb / state.total_downloaded_mb).min(999.9);
        }

        // Vitesse deduite du trafic : ecart des totaux depuis la derniere
        // mesure, ramene en KiB/s. La reference n'avance qu'apres une mesure
        // aboutie : une fenetre trop courte n'est pas consommee, l'annonce
        // suivante mesure donc l'ecart cumule (sinon une rafale repousserait la
        // fenetre a chaque annonce, sans jamais mesurer).
        //
        // Une vraie annonce clôt la fenetre meme quand rien n'a circule : c'est
        // la seule facon de publier un debit nul plutot que de figer la derniere
        // vitesse.
        let progressed =
            state.total_uploaded_mb > before.0 || state.total_downloaded_mb > before.1;
        if progressed || is_new_announce {
            match state.speed_reference {
                Some((at, prev_uploaded, prev_downloaded)) => {
                    let seconds = now.signed_duration_since(at).num_milliseconds() as f64 / 1000.0;
                    if seconds >= MIN_ANNOUNCE_WINDOW_SECS {
                        state.current_upload_speed =
                            traffic_speed(prev_uploaded, state.total_uploaded_mb, seconds);
                        state.current_download_speed =
                            traffic_speed(prev_downloaded, state.total_downloaded_mb, seconds);
                        state.speed_source = SpeedSource::Announce;
                        state.speed_reference =
                            Some((now, state.total_uploaded_mb, state.total_downloaded_mb));
                    }
                }
                None => {
                    state.speed_reference =
                        Some((now, state.total_uploaded_mb, state.total_downloaded_mb))
                }
            }
        }
    }

    // Vitesses (valeur déjà par seconde) ; l'affichage attend des kB/s
    // (binaires : le KB/s affiché est un KiB/s, comme partout dans l'interface).
    // Ce bloc ne repete que la consigne : une vitesse deduite des annonces, qui
    // reflete le trafic, garde la priorite.
    if state.speed_source != SpeedSource::Announce {
        if msg_lower.contains("download speed:") {
            if let Some(bps) = parse_speed_after(&msg_lower, "download speed:") {
                state.current_download_speed = bps / 1024.0;
                state.speed_source = SpeedSource::Header;
            }
        }
        if msg_lower.contains("upload speed:") {
            if let Some(bps) = parse_speed_after(&msg_lower, "upload speed:") {
                state.current_upload_speed = bps / 1024.0;
                state.speed_source = SpeedSource::Header;
            }
        }
    }
}

/// Debit en KiB/s entre deux totaux (Mo) separes de `seconds`. Aucun octet
/// echange sur la fenetre rend 0 : c'est un debit nul, pas une absence de
/// mesure.
fn traffic_speed(previous_mb: f64, current_mb: f64, seconds: f64) -> f64 {
    (current_mb - previous_mb) * 1024.0 / seconds
}

/// Numero d'annonce en tete de ligne (`#2 downloaded: …`). Le moteur recopie
/// son historique chaque seconde, numeros compris : seul un numero superieur au
/// plus grand deja vu marque une nouvelle annonce.
fn parse_announce_seq(msg_lower: &str) -> Option<u32> {
    let rest = msg_lower.trim_start().strip_prefix('#')?;
    let digits: &str = rest.split(|c: char| !c.is_ascii_digit()).next()?;
    if digits.is_empty() {
        return None;
    }
    digits.parse().ok()
}

/// Convertit la saisie utilisateur en **octets par seconde**, la convention du
/// moteur (input.go : « 5mbps » = 5 × 1024 × 1024 o/s ; seuls « kbps » et
/// « mbps » sont acceptés, tout comme par `extractInputByteSpeed`). Une valeur
/// sans unité est refusée : le moteur la rejetterait aussi.
fn parse_speed_config(val: &str) -> Result<f64> {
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
fn number_and_unit_after(msg_lower: &str, keyword: &str) -> Option<(f64, String)> {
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
    let unit: String = after[i..].chars().take_while(|c| c.is_ascii_alphabetic()).collect();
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

/// Taille qui suit un mot-clé (« downloaded: 800.00MiB »), en octets.
fn parse_size_after(msg_lower: &str, keyword: &str) -> Option<f64> {
    let (val, unit) = number_and_unit_after(msg_lower, keyword)?;
    Some(val * iec_multiplier(&unit)?)
}

/// Vitesse qui suit un mot-clé (« Upload Speed: 500.00KiB/s »), en octets par
/// seconde — le « /s » du format n'a pas besoin d'être consommé.
fn parse_speed_after(msg_lower: &str, keyword: &str) -> Option<f64> {
    parse_size_after(msg_lower, keyword)
}

/// Pourcentage entre parenthèses qui suit un mot-clé : « downloaded:
/// 800.00MiB(4.00%) » → 4.0.
fn parse_percent_after(msg_lower: &str, keyword: &str) -> Option<f64> {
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

    fn session_with_id(id: &str) -> SessionState {
        let now = Local::now();
        SessionState {
            id: id.to_string(),
            config: SessionConfig {
                torrent_path: "exemple.torrent".to_string(),
                downloaded: "100%".to_string(),
                dl_speed: "0kbps".to_string(),
                uploaded: "0%".to_string(),
                ul_speed: "5mbps".to_string(),
                port: 8999,
                client: "qBittorrent".to_string(),
                engine_path: "ratio-spoof".to_string(),
            },
            status: SessionStatus::Running,
            created_at: now,
            last_update: now,
            last_announce: None,
            speed_source: SpeedSource::None,
            speed_reference: None,
            announce_seq: None,
            total_uploaded_mb: 0.0,
            total_downloaded_mb: 0.0,
            current_upload_speed: 0.0,
            current_download_speed: 0.0,
            ratio: 0.0,
            logs: Vec::new(),
            progress_percent: 0.0,
            elapsed_seconds: 0,
        }
    }

    /// Les extracteurs doivent coller au format réel de printer.go : valeurs IEC
    /// sans espace (« 800.00MiB »). Les anciens parsers cherchaient « mb »/« gb »
    /// et « mbps » — ils ne matchaient jamais rien de la sortie du moteur.
    #[test]
    fn announce_line_feeds_totals_progress_and_ratio() {
        let mut s = session_with_id("s1");
        let line = parse_log_line(
            "#1 downloaded: 800.00MiB(4.00%) | left: 19.20GiB | uploaded: 200.00MiB | next announce in: 4m26s",
        );
        update_stats_from_log(&mut s, &line);

        assert!((s.total_downloaded_mb - 800.0).abs() < 1e-9, "{}", s.total_downloaded_mb);
        assert!((s.total_uploaded_mb - 200.0).abs() < 1e-9, "{}", s.total_uploaded_mb);
        assert!((s.progress_percent - 4.0).abs() < 1e-9, "{}", s.progress_percent);
        assert!((s.ratio - 0.25).abs() < 1e-9, "{}", s.ratio);
        assert!(s.last_announce.is_some(), "la ligne d'annonce date la dernière annonce");
    }

    /// Les totaux ne font qu'augmenter : une annonce qui repartirait derrière
    /// (redémarrage, réordonnancement) ne doit pas régresser l'affichage.
    #[test]
    fn announce_totals_never_decrease() {
        let mut s = session_with_id("s1");
        for total in ["100.00MiB", "250.00MiB", "50.00MiB"] {
            let line = parse_log_line(&format!("#2 downloaded: {total}(1.00%) | left: 0B | uploaded: 10.00MiB | announced"));
            update_stats_from_log(&mut s, &line);
        }
        assert!((s.total_downloaded_mb - 250.0).abs() < 1e-9, "{}", s.total_downloaded_mb);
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

    /// Le bloc d'en-tête (rafraîchi chaque seconde) alimente les vitesses
    /// courantes — en kB/s côté affichage — sans toucher aux totaux.
    #[test]
    fn header_block_feeds_current_speeds_in_kbps() {
        let mut s = session_with_id("s1");
        update_stats_from_log(&mut s, &parse_log_line("Download Speed: 2.00MiB/s"));
        update_stats_from_log(&mut s, &parse_log_line("Upload Speed: 512.00KiB/s"));

        assert!((s.current_download_speed - 2048.0).abs() < 1e-6, "{}", s.current_download_speed);
        assert!((s.current_upload_speed - 512.0).abs() < 1e-6, "{}", s.current_upload_speed);
        assert_eq!(s.total_downloaded_mb, 0.0, "l'en-tête ne doit pas faire office de total");
    }

    /// La vue expose la vitesse que le moteur rapporte, pas celle demandee dans
    /// la config. Avant, la config ecrasait la mesure a chaque lecture :
    /// l'interface affichait toujours la meme vitesse et la pastille de variation
    /// restait vide, quel que soit le trafic reel.
    #[test]
    fn engine_reported_speed_wins_over_configured_speed() {
        let mut s = session_with_id("s1");
        s.config.ul_speed = "5mbps".to_string(); // 5120 KiB/s demandes
        s.config.dl_speed = "2mbps".to_string(); // 2048 KiB/s demandes
        update_stats_from_log(&mut s, &parse_log_line("Upload Speed: 300.00KiB/s"));
        update_stats_from_log(&mut s, &parse_log_line("Download Speed: 1.00MiB/s"));

        let view = to_view_limited(&s, Local::now(), API_LOG_LIMIT);
        assert!((view.current_upload_speed - 300.0).abs() < 1e-6, "{}", view.current_upload_speed);
        assert!((view.current_download_speed - 1024.0).abs() < 1e-6, "{}", view.current_download_speed);
    }

    /// Une variation de trafic doit se voir d'une vue a l'autre : c'est ce que
    /// compare la pastille.
    #[test]
    fn reported_speed_changes_reach_the_view() {
        let mut s = session_with_id("s1");
        s.config.ul_speed = "5mbps".to_string();
        let mut seen = Vec::new();
        for reported in ["400.00KiB/s", "400.00KiB/s", "900.00KiB/s"] {
            update_stats_from_log(&mut s, &parse_log_line(&format!("Upload Speed: {reported}")));
            seen.push(to_view_limited(&s, Local::now(), API_LOG_LIMIT).current_upload_speed);
        }

        assert_eq!(seen, vec![400.0, 400.0, 900.0]);
    }

    /// Le bloc par seconde ne repete que la consigne : c'est l'ecart des totaux
    /// entre deux annonces qui refletera le trafic, et donc la pastille de
    /// variation de l'interface.
    #[test]
    fn announce_deltas_give_a_traffic_speed() {
        let mut s = session_with_id("s1");
        s.config.ul_speed = "800kbps".to_string();
        s.total_uploaded_mb = 100.0;
        s.total_downloaded_mb = 400.0;
        s.speed_reference = Some((Local::now() - chrono::Duration::milliseconds(30_000), 100.0, 400.0));

        update_stats_from_log(
            &mut s,
            &parse_log_line("#2 downloaded: 520.00MiB(4.00%) | left: 0B | uploaded: 130.00MiB | announced"),
        );

        // 30 MiB en 30 s = 1024 KiB/s, et non les 800 KiB/s de la consigne.
        assert_eq!(s.speed_source, SpeedSource::Announce);
        assert!((s.current_upload_speed - 1024.0).abs() < 1.0, "{}", s.current_upload_speed);
        let view = to_view_limited(&s, Local::now(), API_LOG_LIMIT);
        assert!((view.current_upload_speed - 1024.0).abs() < 1.0, "{}", view.current_upload_speed);
    }

    /// Le bloc par seconde arrive apres l'annonce : il ne doit pas ramener la
    /// vitesse a la consigne, sinon la variation redevient nulle.
    #[test]
    fn header_speed_does_not_override_a_traffic_speed() {
        let mut s = session_with_id("s1");
        s.total_uploaded_mb = 100.0;
        s.speed_reference = Some((Local::now() - chrono::Duration::milliseconds(30_000), 100.0, 0.0));
        update_stats_from_log(
            &mut s,
            &parse_log_line("#2 downloaded: 0B(0.00%) | left: 0B | uploaded: 130.00MiB | announced"),
        );

        update_stats_from_log(&mut s, &parse_log_line("Upload Speed: 800.00KiB/s"));

        assert!((s.current_upload_speed - 1024.0).abs() < 1.0, "{}", s.current_upload_speed);
    }

    /// Une fenetre trop courte (rafale de re-annonces) n'est pas une mesure — et
    /// surtout elle ne consomme pas la reference : sinon chaque annonce d'une
    /// rafale repousserait la fenetre et aucune vitesse ne serait jamais
    /// mesuree. La progression suivante couvre alors l'ecart cumule.
    #[test]
    fn short_window_defers_the_measurement_to_the_next_progress() {
        let mut s = session_with_id("s1");
        s.total_uploaded_mb = 100.0;
        let at = Local::now() - chrono::Duration::milliseconds(200);
        s.speed_reference = Some((at, 100.0, 0.0));

        update_stats_from_log(
            &mut s,
            &parse_log_line("#2 downloaded: 0B(0.00%) | left: 0B | uploaded: 130.00MiB | announced"),
        );

        assert_eq!(s.speed_source, SpeedSource::None);
        assert_eq!(s.current_upload_speed, 0.0);
        let (kept_at, kept_uploaded, _) = s.speed_reference.expect("la reference doit rester en place");
        assert_eq!(kept_at, at, "la reference ne doit pas avancer sur une fenetre trop courte");
        assert_eq!(kept_uploaded, 100.0, "la reference garde le total de depart");
    }

    /// Le moteur reimprime son bloc d'annonces chaque seconde avec les memes
    /// totaux : ces repetitions ne doivent pas faire glisser la vitesse vers
    /// zero a mesure que la fenetre s'allonge.
    #[test]
    fn repeated_announce_block_does_not_drift_the_speed() {
        let mut s = session_with_id("s1");
        s.speed_reference = Some((Local::now() - chrono::Duration::milliseconds(30_000), 100.0, 400.0));
        let line = parse_log_line("#2 downloaded: 520.00MiB(4.00%) | left: 0B | uploaded: 130.00MiB | announced");
        update_stats_from_log(&mut s, &line);
        let derived = s.current_upload_speed;

        // Les trois lignes du bloc, reimprimees.
        for _ in 0..3 {
            update_stats_from_log(&mut s, &line);
        }

        assert!((derived - 1024.0).abs() < 1.0, "{}", derived);
        assert_eq!(s.current_upload_speed, derived);
    }

    /// Une vraie annonce qui n'apporte aucun octet de plus est un debit nul, pas
    /// une absence de mesure : sans ca, la derniere vitesse reste affichee pour
    /// toujours des que le trafic s'arrete.
    #[test]
    fn a_real_announce_without_progress_publishes_a_zero_speed() {
        let mut s = session_with_id("s1");
        s.config.ul_speed = "800kbps".to_string();
        s.total_uploaded_mb = 130.0;
        s.total_downloaded_mb = 520.0;
        s.current_upload_speed = 1024.0;
        s.current_download_speed = 4096.0;
        s.speed_source = SpeedSource::Announce;
        s.announce_seq = Some(2);
        s.speed_reference = Some((
            Local::now() - chrono::Duration::milliseconds(20_000),
            130.0,
            520.0,
        ));

        update_stats_from_log(
            &mut s,
            &parse_log_line(
                "#3 downloaded: 520.00MiB(4.00%) | left: 0B | uploaded: 130.00MiB | next announce in: 19s",
            ),
        );

        assert_eq!(s.speed_source, SpeedSource::Announce);
        assert_eq!(s.current_upload_speed, 0.0, "aucun octet en 20 s");
        assert_eq!(s.current_download_speed, 0.0);
        let view = to_view_limited(&s, Local::now(), API_LOG_LIMIT);
        assert_eq!(view.current_upload_speed, 0.0, "la consigne ne reprend pas la main");
    }

    /// Le bloc reimprime reprend les numeros des annonces precedentes : ses
    /// lignes ne doivent pas passer pour de nouvelles annonces, sinon la vitesse
    /// retomberait a zero a chaque seconde.
    #[test]
    fn reprinted_history_is_not_a_new_announce() {
        let mut s = session_with_id("s1");
        s.total_uploaded_mb = 130.0;
        s.total_downloaded_mb = 520.0;
        s.current_upload_speed = 1024.0;
        s.speed_source = SpeedSource::Announce;
        s.announce_seq = Some(3);
        s.speed_reference = Some((
            Local::now() - chrono::Duration::milliseconds(20_000),
            130.0,
            520.0,
        ));

        for line in [
            "#1 downloaded: 0.00B(0.00%) | left: 64.00KiB | uploaded: 0.00B | announced",
            "#2 downloaded: 64.00KiB(100.00%) | left: 0B | uploaded: 15.73MiB | announced",
            "#3 downloaded: 520.00MiB(4.00%) | left: 0B | uploaded: 130.00MiB | next announce in: 19s",
        ] {
            update_stats_from_log(&mut s, &parse_log_line(line));
        }

        assert_eq!(s.announce_seq, Some(3), "le plus grand numero vu est retenu");
        assert_eq!(s.current_upload_speed, 1024.0, "une repetition n'est pas une annonce");
    }

    #[test]
    fn announce_number_is_read_from_the_line_head() {
        assert_eq!(parse_announce_seq("#3 downloaded: 0b(0.00%) | uploaded: 0b"), Some(3));
        assert_eq!(parse_announce_seq("downloaded: 0b"), None, "sans numero, rien a dater");
    }

    #[test]
    fn traffic_speed_converts_a_delta_over_the_window_to_kib_per_second() {
        assert_eq!(traffic_speed(100.0, 130.0, 30.0), 1024.0);
        assert_eq!(traffic_speed(100.0, 100.0, 30.0), 0.0, "un palier est un debit nul");
    }

    /// Une mesure a zero est une mesure : le trafic est nul, ce n'est pas une
    /// absence de mesure. La replacer par la vitesse configuree ferait afficher
    /// une vitesse qui n'existe pas.
    #[test]
    fn measured_zero_is_not_replaced_by_configured_speed() {
        let mut s = session_with_id("s1");
        s.config.ul_speed = "5mbps".to_string();
        update_stats_from_log(&mut s, &parse_log_line("Upload Speed: 0.00KiB/s"));

        let view = to_view_limited(&s, Local::now(), API_LOG_LIMIT);
        assert_eq!(view.current_upload_speed, 0.0);
    }

    /// Tant que le moteur n'a rien rapporte, la config sert de repli (demarrage).
    #[test]
    fn configured_speed_is_the_fallback_before_any_measure() {
        let mut s = session_with_id("s1");
        s.config.ul_speed = "800kbps".to_string();
        s.config.dl_speed = "2mbps".to_string();

        let view = to_view_limited(&s, Local::now(), API_LOG_LIMIT);
        assert!((view.current_upload_speed - 800.0).abs() < 1e-6, "{}", view.current_upload_speed);
        assert!((view.current_download_speed - 2048.0).abs() < 1e-6, "{}", view.current_download_speed);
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

    /// Supprimer doit retirer la session des listes — et rester sûr à rejouer :
    /// une session restaurée côté interface n'existe que là, et son ✕ ne doit
    /// pas se plaindre que le backend l'ignore.
    #[test]
    fn delete_removes_the_session_and_is_idempotent() {
        let manager = SessionManager::new();
        manager
            .sessions
            .insert("s1".to_string(), session_with_id("s1"));

        manager
            .delete_session("s1")
            .expect("supprimer une session existante doit réussir");
        assert!(
            !manager.sessions.contains_key("s1"),
            "la session supprimée ne doit plus apparaître"
        );
        manager
            .delete_session("s1")
            .expect("supprimer une session absente doit réussir aussi");
        assert!(manager.sessions.get("s1").is_none());
    }

    /// La perte de la garantie anti-orphelin ne peut pas se contenter d'une
    /// sortie d'erreur : elle doit finir dans le journal de la session, là où
    /// l'utilisateur regarde.
    #[test]
    fn orphan_protection_loss_is_journaled() {
        let sessions: DashMap<String, SessionState> = DashMap::new();
        sessions.insert("s1".to_string(), session_with_id("s1"));

        log_orphan_protection(
            &sessions,
            "s1",
            Some("Protection anti-orphelin inactive : job Windows indisponible"),
        );

        let entry = sessions
            .get("s1")
            .and_then(|s| s.logs.last().cloned())
            .expect("l'avertissement doit être présent dans le journal");
        assert!(
            matches!(entry.level, LogLevel::Warn),
            "la perte de la garantie doit être signalée en avertissement"
        );
        assert!(entry.message.contains("anti-orphelin"), "{}", entry.message);

        // Et rien quand le moteur est réellement protégé : le journal ne doit pas
        // s'alarmer à chaque lancement.
        let before = sessions.get("s1").unwrap().logs.len();
        log_orphan_protection(&sessions, "s1", None);
        assert_eq!(sessions.get("s1").unwrap().logs.len(), before);
    }

    /// Régression du crash 0xc0000409 : cliquer sur « Arrêter » fermait
    /// l'application entière. `stop_session` était exécutée inline dans le
    /// rappel IPC de WebView2 (thread hors runtime tokio) et y appelait
    /// `tokio::spawn` — panique immédiate, qui ne peut pas se dérouler hors
    /// d'une limite `extern "system"` et abortait le processus.
    ///
    /// Le test reproduit les deux conditions du crash : appel depuis un simple
    /// thread (pas un worker tokio) sur une session dont le moteur a un pid.
    /// La simulation d'un vrai moteur n'étant pas triviale, le pid est
    /// volontairement inexistant : `request_graceful_stop` échoue, la branche
    /// de secours tue, la session passe « arrêté » — et surtout rien ne
    /// panique. Avec l'ancien code, ce test mourrait avant l'assertion.
    #[test]
    fn stop_session_from_a_non_runtime_thread_does_not_panic() {
        let manager = SessionManager::new();
        manager.sessions.insert("s1".to_string(), session_with_id("s1"));
        // pid fictif : la session croit avoir un moteur vivant, comme au moment
        // du crash, mais rien de réel à signaler.
        manager.pids.insert("s1".to_string(), 999_999);

        let result = manager.stop_session("s1");
        assert!(
            result.is_ok(),
            "arrêter une session dont le moteur est déjà parti doit réussir : {:?}",
            result.err()
        );
        assert_eq!(
            manager.sessions.get("s1").map(|s| s.status.clone()),
            Some(SessionStatus::Stopping),
            "sans moteur réel à observer, la session reste « arrêt en cours » : \
             c'est la tâche de lecture du vrai moteur qui prononce l'arrêt final"
        );
        let last = manager.sessions.get("s1").and_then(|s| s.logs.last().cloned());
        assert!(
            matches!(last.map(|l| l.level), Some(LogLevel::Error | LogLevel::Warn)),
            "l'échec du signal puis de la mise à mort doit être journalisé"
        );
    }

    /// Arrêter deux fois (double-clic sur le bouton) ou une session inconnue
    /// (restaurée côté interface uniquement) doit rester sans effet ni erreur :
    /// le clic ne doit jamais se transformer en échec bloquant.
    #[test]
    fn stop_session_is_idempotent_and_tolerates_unknown_ids() {
        let manager = SessionManager::new();
        manager.sessions.insert("s1".to_string(), session_with_id("s1"));
        manager
            .stop_session("s1")
            .expect("premier arrêt (sans moteur lancé) doit réussir");
        manager
            .stop_session("s1")
            .expect("second arrêt doit réussir aussi");
        manager
            .stop_session("inconnue")
            .expect("arrêter une session que le backend ignore doit réussir");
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

    /// `pause`/`resume` forment une machine d'états stricte : reprendre une
    /// session arrêtée ou en erreur recréait un `Running` fantôme dont
    /// l'estimateur fabriquait de l'upload linéaire indéfiniment.
    #[test]
    fn pause_resume_reject_terminal_states() {
        let manager = SessionManager::new();
        manager.sessions.insert("s1".to_string(), session_with_id("s1"));
        manager.pause_session("s1").expect("pause depuis Running");
        manager.pause_session("s1").expect("re-pause idempotente");
        manager.resume_session("s1").expect("reprise depuis Paused");

        {
            let mut s = manager.sessions.get_mut("s1").unwrap();
            s.status = SessionStatus::Stopped;
        }
        assert!(manager.resume_session("s1").is_err(), "reprise depuis Stopped interdite");
        assert!(manager.pause_session("s1").is_err(), "pause depuis Stopped interdite");
        assert!(manager.pause_session("nope").is_err(), "pause d'une inconnue");
        assert!(manager.resume_session("nope").is_err(), "reprise d'une inconnue");
    }
}
