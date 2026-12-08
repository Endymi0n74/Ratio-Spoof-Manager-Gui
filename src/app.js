import { invoke } from '@tauri-apps/api/core';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { NewSessionForm } from './components/NewSessionForm.js';
import { SessionCard, formatSpeedParts, paintSpeedVariation, recordSpeed } from './components/SessionCard.js';
import { LogPanel } from './components/LogPanel.js';
import { Toast } from './components/Toast.js';
import { SpeedChart } from './components/SpeedChart.js';
// Menu « Client par defaut » : memes codes que le formulaire, source unique.
import { clientOptionsHtml, resolveClientId } from './clients.js';

const ICONS = {
  upload: `<svg width='16' height='16' viewBox='0 0 24 24' fill='none'><path fill-rule='evenodd' clip-rule='evenodd' d='M11.3636 3.36358C11.7151 3.01211 12.2849 3.01211 12.6364 3.36358L17.0808 7.80802C17.4323 8.1595 17.4323 8.72934 17.0808 9.08082C16.7293 9.43229 16.1595 9.43229 15.808 9.08082L12.9 6.17277V14.6666C12.9 15.1637 12.497 15.5666 12 15.5666C11.5029 15.5666 11.1 15.1637 11.1 14.6666V6.17277L8.19193 9.08082C7.84046 9.43229 7.27061 9.43229 6.91914 9.08082C6.56766 8.72934 6.56766 8.1595 6.91914 7.80802L11.3636 3.36358Z' fill='currentColor'/></svg>`,
  download: `<svg width='16' height='16' viewBox='0 0 24 24' fill='none'><path fill-rule='evenodd' clip-rule='evenodd' d='M12 2.90002C12.4971 2.90002 12.9 3.30297 12.9 3.80002V12.2939L15.8081 9.38585C16.1595 9.03438 16.7294 9.03438 17.0808 9.38585C17.4323 9.73732 17.4323 10.3072 17.0808 10.6586L12.6364 15.1031C12.4676 15.2719 12.2387 15.3667 12 15.3667C11.7613 15.3667 11.5324 15.2719 11.3636 15.1031L6.91917 10.6586C6.5677 10.3072 6.5677 9.73732 6.91917 9.38585C7.27064 9.03438 7.84049 9.03438 8.19196 9.38585L11.1 12.2939V3.80002C11.1 3.30297 11.503 2.90002 12 2.90002Z' fill='currentColor'/></svg>`,
  play: `<svg width='16' height='16' viewBox='0 0 24 24' fill='none'><path d='M7.76253 3.10547C8.25778 3.10552 8.74424 3.23849 9.17073 3.49023L19.533 9.60742C20.8536 10.3869 21.2923 12.0901 20.5174 13.4121C20.2785 13.8195 19.9398 14.1604 19.533 14.4004L9.16975 20.5156C7.84722 21.2958 6.14596 20.8511 5.36995 19.5273C5.11962 19.1003 4.9872 18.6142 4.98714 18.1191V5.88672C4.98717 4.3537 6.22731 3.10547 7.76253 3.10547Z' fill='currentColor'/></svg>`,
  stop: `<svg width='16' height='16' viewBox='0 0 24 24' fill='none'><path fill-rule='evenodd' clip-rule='evenodd' d='M7.78027 8.90405C7.5 9.45411 7.5 10.1742 7.5 11.6144V12.3856C7.5 13.8258 7.5 14.5459 7.78027 15.096C8.02681 15.5798 8.42019 15.9732 8.90405 16.2197C9.45411 16.5 10.1742 16.5 11.6144 16.5H12.3856C13.8258 16.5 14.5459 16.5 15.096 16.2197C15.5798 15.9732 15.9732 15.5798 16.2197 15.096C16.5 14.5459 16.5 13.8258 16.5 12.3856V11.6144C16.5 10.1742 16.5 9.45411 16.2197 8.90405C15.9732 8.42019 15.5798 8.02681 15.096 7.78027C14.5459 7.5 13.8258 7.5 12.3856 7.5H11.6144C10.1742 7.5 9.45411 7.5 8.90405 7.78027C8.42019 8.02681 8.02681 8.42019 7.78027 8.90405Z' fill='currentColor'/></svg>`,
  pause: `<svg width='16' height='16' viewBox='0 0 24 24' fill='none'><rect x='7' y='4' width='3' height='16' rx='1' fill='currentColor'/><rect x='14' y='4' width='3' height='16' rx='1' fill='currentColor'/></svg>`,
  add: `<svg width='16' height='16' viewBox='0 0 24 24' fill='none'><path d='M12.0684 2.03418C12.5654 2.03421 12.9687 2.43755 12.9688 2.93457V11.0996H21.0654C21.5625 11.0996 21.9658 11.503 21.9658 12C21.9658 12.497 21.5625 12.9004 21.0654 12.9004H12.9688V21.0654C12.9687 21.5624 12.5654 21.9658 12.0684 21.9658C11.5713 21.9658 11.168 21.5625 11.168 21.0654V12.9004H2.93457C2.43751 12.9004 2.03418 12.4971 2.03418 12C2.03418 11.5029 2.43751 11.0996 2.93457 11.0996H11.168V2.93457C11.168 2.43753 11.5713 2.03418 12.0684 2.03418Z' fill='currentColor'/></svg>`,
};

export function compareVersions(a, b) {
  const pa = String(a || '').trim().replace(/^v/, '').split('.').map(Number);
  const pb = String(b || '').trim().replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

async function notify(title, body) {
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body });
      return;
    }
    if ('Notification' in window && Notification.permission !== 'denied') {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') new Notification(title, { body });
    }
  } catch (e) {}
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function sessionHash(s) {
  const num = (v) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n.toFixed(2) : '0.00'; };
  return s.status + '|' + num(s.total_uploaded_mb) + '|' + num(s.current_upload_speed) + '|' + num(s.ratio) + '|' + num(s.progress_percent) + '|' + (s.logs ? s.logs.length : 0) + '|' + (s.elapsed_seconds || 0);
}

// Exporte pour les tests (`src/app.test.js`) qui instancient `App`
// directement. Sans effet sur la production : le point d'entree reste
// l'ecouteur `DOMContentLoaded` en bas de fichier.
export class App {
  constructor() {
    this.sessions = [];
    this.settings = null;
    this.presets = [];
    this.customPresets = [];
    this.pollingInterval = null;
    this.selectedSessionId = null;
    this.dragCounter = 0;
    this.searchQuery = '';
    this.autoRestartEnabled = true;
    this.restartAttempts = new Map();
    this.sessionConfigs = new Map();
    this.ratioAlerts = new Set();
    this.miniMode = false;
    this.globalChart = null;
    // Vitesses UL agregees successives : meme source de calcul que la pastille
    // des cartes de session (moyenne des 5 mesures precedentes).
    this.totalSpeedHistory = [];
    this.sessionCards = new Map();
    this.logPanel = null;
    this.newSessionForm = null;
    this._sessionHashes = new Map();
    this._lastBackendUpdate = null;
    this._isBackground = false;
    this._backgroundInterval = 30000;
    this._intersectionObserver = null;
    // Dernier resultat de verification de mise a jour, affiche dans la
    // fenetre « A propos ». La verification de demarrage (silencieuse) le
    // renseigne aussi : ouvrir « A propos » montre donc l'etat reel, pas un
    // « jamais verifie » trompeur.
    this.updateStatus = '';
    this.updateStatusError = false;
    this._refreshing = false;
    this._deletedIds = new Map();
    this._eventsInstalled = false;
    this._offline = false;
    this._offlineToastShown = false;
    this.init().catch((e) => {
      console.error("Échec d'initialisation :", e);
      const app = document.getElementById('app');
      if (app) app.innerHTML = '<div style="padding:40px;text-align:center">Échec du démarrage. Relancez l\'application.</div>';
    });
  }

  async init() {
    await this.loadSettings();
    // Réglage persisté ; absent du fichier (jamais sauvegardé avant la
    // correction de `save_settings`) = activé par défaut.
    if (this.settings) this.autoRestartEnabled = this.settings.auto_restart !== false;
    await this.loadPresets();
    this.loadCustomPresets();
    this.loadTheme();
    this.loadPersistedSessions();
    this.render();
    this.setupResizer();
    this.setupDragDrop();
    this.setupKeyboardShortcuts();
    this.setupVisibilityPolling();
    this.setupLazyCharts();
    this.startPolling();
    this.setupGlobalEvents();
    this.requestNotificationPermission();
    // Identité du binaire (version + commit) : remplie dès que le backend
    // répond ; le bandeau garde sa valeur de repli en attendant.
    this.loadBuildInfo();
    // Auto-mise à jour : vérification discrète, légèrement différée pour ne pas
    // ralentir le démarrage. Un échec (release sans manifeste, réseau absent)
    // reste silencieux — voir checkForUpdates. Le résultat est mémorisé pour
    // la fenêtre « A propos », qui peut être ouverte à tout moment.
    setTimeout(async () => {
      await this.checkForUpdates();
      // La fenêtre a pu être ouverte pendant la vérification : on repeint
      // son statut, sinon elle resterait vide pendant plusieurs secondes.
      if (document.getElementById('about-modal')?.classList.contains('active')) {
        this.renderUpdateStatus(true);
      }
    }, 3000);
  }

  /// Vérifie la release la plus récente (`latest.json` publié par le workflow
  /// de release) et propose l'installation.
  ///
  /// `manual` : appelé depuis les Paramètres — l'absence de mise à jour est
  /// annoncée et une erreur devient un toast. Au démarrage, tout reste
  /// silencieux (console) : la mise à jour ne doit jamais être un obstacle.
  async checkForUpdates(manual = false) {
    try {
      const update = await check();
      if (!update) {
        // Statut memorise pour la fenetre « A propos », qui peut etre ouverte
        // sans que l'utilisateur ait declenche la verification.
        this.updateStatus = 'Vous etes a jour.';
        this.updateStatusError = false;
        if (manual) Toast.info('Vous etes a jour');
        return;
      }

      this.updateStatus = 'Version ' + update.version + ' disponible.';
      this.updateStatusError = false;

      // Garde anti-downgrade : l'endpoint `latest.json` n'est pas signé, seul
      // l'artefact l'est (`requireSignedVersion` inutilisable ici car nos
      // signatures ne portent pas la version). Une réponse trafiquée qui
      // annoncerait une version <= courante est donc refusée explicitement.
      if (compareVersions(update.version, update.currentVersion) <= 0) {
        this.updateStatus = 'Version annoncee (' + update.version + ') non postérieure : installation refusée.';
        this.updateStatusError = true;
        console.warn('Mise à jour refusée (downgrade ou égal) :', update.version, 'vs', update.currentVersion);
        if (manual) Toast.error('Version annoncee non postérieure : installation refusée par sécurité.');
        return;
      }

      const question = 'Nouvelle version ' + update.version + ' disponible (actuelle '
        + update.currentVersion + ').'
        + (update.notes ? '\n\n' + update.notes : '')
        + '\n\nInstaller et redemarrer maintenant ?';
      if (!confirm(question)) return;

      Toast.info('Telechargement de la version ' + update.version + '...');
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          console.log('Telechargement :', event.data.contentLength, 'octets');
        }
      });
      Toast.success('Version ' + update.version + ' installee : redemarrage');
      await relaunch();
    } catch (e) {
      this.updateStatus = 'Verification impossible : ' + (e?.message || e);
      this.updateStatusError = true;
      if (manual) {
        Toast.error('Verification de mise a jour impossible : ' + (e?.message || e));
      } else {
        console.warn('Verification de mise a jour impossible :', e);
      }
    }
  }

  loadPersistedSessions() {
    try {
      const raw = localStorage.getItem('rsm_persisted_sessions');
      if (raw) {
        const persisted = JSON.parse(raw);
        if (persisted && Array.isArray(persisted.sessions) && typeof persisted.timestamp === 'number') {
          const age = Date.now() - persisted.timestamp;
          if (age >= 0 && age < 24 * 60 * 60 * 1000) {
            // Les moteurs ne survivent pas à l'application (job « kill on close »
            // + arrêt à la fermeture) : une session restaurée ne peut pas être
            // encore vivante. La restaurer « En cours » créait des fantômes qui
            // tournaient pour toujours et refusaient de se supprimer.
            this.sessions = persisted.sessions
              .filter(s => s && typeof s.id === 'string' && s.config && typeof s.config.torrent_path === 'string')
              .map(s => ({
                ...s,
                status: typeof s.status === 'string' && s.status !== 'stopped' ? 'stopped' : s.status,
              }));
            const lb = persisted.lastBackendUpdate;
            this._lastBackendUpdate = (typeof lb === 'string' && !Number.isNaN(Date.parse(lb))) ? lb : null;
          } else {
            try { localStorage.removeItem('rsm_persisted_sessions'); } catch (e) {}
          }
        } else if (persisted) {
          console.warn('Sessions persistées invalides, purge.');
          try { localStorage.removeItem('rsm_persisted_sessions'); } catch (e) {}
        }
      }
    } catch (e) { console.warn('Restauration des sessions impossible :', e); }
  }

  persistSessions() {
    try {
      const stripped = this.sessions.map(s => ({
        id: s.id,
        config: s.config,
        status: s.status,
        created_at: s.created_at,
        total_uploaded_mb: s.total_uploaded_mb || 0,
        total_downloaded_mb: s.total_downloaded_mb || 0,
        current_upload_speed: s.current_upload_speed || 0,
        ratio: s.ratio || 0,
        progress_percent: s.progress_percent || 0,
        elapsed_seconds: s.elapsed_seconds || 0,
      }));
      localStorage.setItem('rsm_persisted_sessions', JSON.stringify({
        sessions: stripped,
        timestamp: Date.now(),
        lastBackendUpdate: this._lastBackendUpdate,
      }));
    } catch (e) {}
  }

  setupVisibilityPolling() {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this._isBackground = true;
        this.restartPolling();
      } else {
        this._isBackground = false;
        this.restartPolling();
        this.refreshSessions();
      }
    });
  }

  startPolling() {
    if (this.pollingInterval) clearInterval(this.pollingInterval);
    const foreground = Math.max(1, (this.settings?.polling_interval_sec || 2)) * 1000;
    const interval = this._isBackground ? this._backgroundInterval : foreground;
    this.pollingInterval = setInterval(() => this.refreshSessions(), interval);
  }

  restartPolling() {
    if (this.pollingInterval) { clearInterval(this.pollingInterval); this.pollingInterval = null; }
    this.startPolling();
  }

  setupLazyCharts() {
    if (!('IntersectionObserver' in window)) return;
    try {
      this._intersectionObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        const card = entry.target.closest('.session-card');
        if (!card) return;
        const id = card.dataset.sessionId;
        const sessionCard = this.sessionCards.get(id);
        if (!sessionCard) return;
        if (entry.isIntersecting) {
          if (!sessionCard.chart) sessionCard.initChart(sessionCard.session);
          sessionCard._isVisible = true;
        } else {
          sessionCard._isVisible = false;
        }
      });
    }, { root: document.getElementById('sessions-container'), rootMargin: '100px' });
    } catch (e) { console.warn('Lazy charts indisponibles :', e); }
  }

  destroy() {
    if (this.pollingInterval) { clearInterval(this.pollingInterval); this.pollingInterval = null; }
    try { this._intersectionObserver?.disconnect(); } catch (e) {}
    window.removeEventListener('beforeunload', this._persistBound);
  }

  render() {
    const app = document.getElementById('app');
    if (!app) { console.error('#app introuvable, rendu impossible'); return; }
    const isLight = document.documentElement.classList.contains('light');
    app.innerHTML = `
      <header class='app-header'>
        <div class='app-header-left'>
          <div class='app-logo'>RSM</div>
          <div>
            <span class='app-title'>Ratio Spoof Manager</span>
            <span class='app-version' id='app-version'>v2.0.12</span>
          </div>
        </div>
        <div class='app-header-right'>
          <button class='btn btn-secondary' id='btn-mini' title='Mini mode'>□</button>
          <button class='btn btn-secondary' id='btn-tray' title='Minimiser'>_</button>
          <button class='btn btn-secondary' id='btn-about' title='A propos du binaire'>A propos</button>
          <button class='btn btn-secondary' id='btn-settings'>Parametres</button>
        </div>
      </header>
      <div class='stats-bar'>
        <div class='stat-card'>
          <div class='stat-label'>Sessions actives</div>
          <div class='stat-value' id='stat-active'>0</div>
        </div>
        <div class='stat-card'>
          <div class='stat-label'>Upload total</div>
          <div class='stat-value success' id='stat-upload'>0 <span class='stat-unit'>GB</span></div>
        </div>
        <div class='stat-card'>
          <div class='stat-label'>Vitesse UL</div>
          <div class='stat-value success stat-speed-line'><span id='stat-speed'>—</span><span class='stat-delta' id='stat-speed-delta'></span></div>
        </div>
        <div class='stat-card'>
          <div class='stat-label'>Download total</div>
          <div class='stat-value' id='stat-download'>0 <span class='stat-unit'>GB</span></div>
        </div>
        <div class='stat-card'>
          <div class='stat-label'>Ratio moyen</div>
          <div class='stat-value success' id='stat-ratio'>0.0</div>
        </div>
      </div>
      <div class='global-chart-wrap' id='global-chart-wrap'>
        <div class='global-chart-label'>Upload global (24h)</div>
        <div class='global-chart' id='global-chart'></div>
      </div>
      <div class='main-content'>
        <div class='panel panel-left'>
          <div class='panel-header'>
            <div class='panel-title'>Nouvelle session</div>
          </div>
          <div class='panel-body' id='new-session-container'></div>
        </div>
        <div class='resizer' id='resizer'></div>
        <div class='panel panel-right'>
          <div class='panel-header'>
            <div class='panel-title'>Sessions actives</div>
            <span style='font-size: 12px; color: var(--text-muted);' id='session-count'>0 torrents</span>
          </div>
          <div class='panel-body'>
            <div class='session-search'>
              <input type='text' class='form-input' id='session-search' placeholder='Rechercher une session...' autocomplete='off' aria-label='Rechercher une session'>
            </div>
            <div id='sessions-container'></div>
          </div>
        </div>
      </div>
      <div class='log-panel-wrapper'>
        <div class='panel' style='border-radius: 12px 12px 0 0;'>
          <div class='panel-header'>
            <div class='panel-title'>Journal</div>
            <span style='font-size: 12px; color: var(--text-muted);' id='log-session-name'>Aucune session</span>
          </div>
          <div class='panel-body' id='log-panel-container' style='max-height: 220px; min-height: 120px;'></div>
        </div>
      </div>
      <div class='drag-overlay' id='drag-overlay'>
        <div class='drag-overlay-content'>
          <div class='drag-overlay-icon'>${ICONS.upload}</div>
          <div class='drag-overlay-text'>Deposer le fichier ici</div>
          <div class='drag-overlay-hint'>Fichiers .torrent uniquement</div>
        </div>
      </div>
      <div class='modal-overlay' id='settings-modal' role='dialog' aria-modal='true' aria-label='Parametres'>
        <div class='modal'>
          <div class='modal-header'>
            <div class='modal-title'>Parametres</div>
            <button class='modal-close' id='modal-close'>&times;</button>
          </div>
          <div class='modal-body' id='modal-body'>
            <div style='display: flex; flex-direction: column; gap: 12px;'>
              <div class='theme-toggle' id='theme-toggle'>
                <span class='theme-toggle-icon' id='theme-icon'>${isLight ? '&#9728;' : '&#9790;'}</span>
                <span class='theme-toggle-text'>Theme</span>
                <span class='theme-toggle-value' id='theme-value'>${isLight ? 'Clair' : 'Sombre'}</span>
                <div class='switch ${isLight ? 'active' : ''}' id='theme-switch'></div>
              </div>
              <div class='form-group'>
                <label class='form-label' for='setting-client'>Client par defaut</label>
                <select class='form-select' id='setting-client'>
                  ${clientOptionsHtml({ selected: this.settings?.default_client })}
                </select>
              </div>
              <div class='form-row'>
                <div class='form-group'>
                  <label class='form-label' for='setting-port'>Port par defaut</label>
                  <input type='text' class='form-input' id='setting-port' value='8999'>
                </div>
                <div class='form-group'>
                  <label class='form-label' for='setting-polling'>Polling (sec)</label>
                  <input type='text' class='form-input' id='setting-polling' value='2'>
                </div>
              </div>
              <div class='form-group'>
                <label class='form-label' for='setting-ratio-target'>Alerte ratio cible</label>
                <input type='text' class='form-input' id='setting-ratio-target' value='2.0' placeholder='ex: 2.0'>
              </div>
              <div class='form-group'>
                <label class='form-label' style='display: flex; align-items: center; gap: 10px; cursor: pointer;'>
                  <div class='switch ${this.autoRestartEnabled ? 'active' : ''}' id='auto-restart-switch'></div>
                  <span>Redemarrage auto en cas de crash</span>
                </label>
              </div>
              <div class='form-group'>
                <label class='form-label'>Presets personnalises</label>
                <div id='custom-presets-list' style='display: flex; flex-direction: column; gap: 6px;'></div>
              </div>
            </div>
          </div>
          <div class='modal-footer'>
            <button class='btn btn-secondary' id='modal-cancel'>Annuler</button>
            <button class='btn btn-primary' id='modal-save'>Enregistrer</button>
          </div>
        </div>
      </div>
      <div class='modal-overlay' id='about-modal' role='dialog' aria-modal='true' aria-label='A propos'>
        <div class='modal'>
          <div class='modal-header'>
            <div class='modal-title'>A propos</div>
            <button class='modal-close' id='about-close'>&times;</button>
          </div>
          <div class='modal-body'>
            <div class='about-grid'>
              <div class='about-row'>
                <span class='about-label'>Version</span>
                <span class='about-value' id='about-version'>inconnue</span>
              </div>
            </div>
            <div class='about-update'>
              <button class='btn btn-secondary w-full' id='btn-about-update'>
                ${ICONS.download || ''} Verifier une mise a jour
              </button>
              <div class='about-update-status' id='about-update-status'></div>
            </div>
            <p class='about-hint'>
              Cette version est figee dans l'executable au moment de sa compilation :
              elle identifie la livraison qui tourne, independamment du depot present
              sur cette machine.
            </p>
          </div>
          <div class='modal-footer'>
            <button class='btn btn-primary' id='about-ok'>Fermer</button>
          </div>
        </div>
      </div>
    `;

    const formContainer = document.getElementById('new-session-container');
    this.newSessionForm = new NewSessionForm(formContainer, {
      presets: [...this.presets, ...this.customPresets],
      settings: this.settings,
      onLaunch: (config) => this.handleLaunch(config),
      icons: ICONS,
      onSavePreset: (preset) => this.savePreset(preset),
    });

    this.renderSessions();
    this.renderLogPanel();
    this.initGlobalChart();
    this.setupModalEvents();
    this.setupSearch();
    this.setupTrayButton();
    this.setupMiniButton();
    document.getElementById('btn-settings')?.addEventListener('click', () => this.openSettings());
    this.setupAboutModal();
  }

  initGlobalChart() {
    const container = document.getElementById('global-chart');
    if (!container) return;
    this.globalChart = new SpeedChart(container, { height: 60, color: '#3b82f6', maxPoints: 120 });
  }

  savePreset(preset) {
    this.customPresets.push(preset);
    this.saveCustomPresets();
    this.newSessionForm.presets = [...this.presets, ...this.customPresets];
    this.newSessionForm.renderPresets();
    Toast.success('Preset sauvegarde');
  }

  setupMiniButton() {
    const btn = document.getElementById('btn-mini');
    if (!btn) return;
    btn.addEventListener('click', () => {
      this.miniMode = !this.miniMode;
      document.body.classList.toggle('mini-mode', this.miniMode);
      btn.textContent = this.miniMode ? '▭' : '□';
      btn.title = this.miniMode ? 'Mode normal' : 'Mini mode';
    });
  }

  setupTrayButton() {
    const btn = document.getElementById('btn-tray');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      try { await invoke('minimize_window'); }
      catch (e) { console.error('Minimize failed:', e); }
    });
  }

  setupSearch() {
    const input = document.getElementById('session-search');
    if (!input) return;
    const debounced = debounce((val) => {
      this.searchQuery = val.trim().toLowerCase();
      this.renderSessions();
    }, 200);
    input.addEventListener('input', (e) => debounced(e.target.value));
  }

  setupResizer() {
    const resizer = document.getElementById('resizer');
    const leftPanel = document.querySelector('.panel-left');
    const mainContent = document.querySelector('.main-content');
    if (!resizer || !leftPanel || !mainContent) return;
    let isResizing = false;
    resizer.addEventListener('mousedown', (e) => {
      isResizing = true;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      resizer.classList.add('resizing');
      e.preventDefault();
    });
    const onMouseMove = (e) => {
      if (!isResizing) return;
      const rect = mainContent.getBoundingClientRect();
      const clamped = Math.max(220, Math.min(520, e.clientX - rect.left));
      leftPanel.style.flex = '0 0 ' + clamped + 'px';
    };
    const onMouseUp = () => {
      if (!isResizing) return;
      isResizing = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      resizer.classList.remove('resizing');
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  setupDragDrop() {
    const overlay = document.getElementById('drag-overlay');
    if (!overlay) return;
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
      document.body.addEventListener(eventName, (e) => { e.preventDefault(); e.stopPropagation(); }, false);
    });
    document.body.addEventListener('dragenter', () => { this.dragCounter++; overlay.classList.add('active'); });
    document.body.addEventListener('dragleave', () => { this.dragCounter--; if (this.dragCounter === 0) overlay.classList.remove('active'); });
    document.body.addEventListener('drop', (e) => {
      this.dragCounter = 0;
      overlay.classList.remove('active');
      const files = e.dataTransfer.files;
      if (files.length > 0) {
        const file = files[0];
        if (file.name.endsWith('.torrent')) {
          this.newSessionForm?.setTorrent(file.path || file.name);
          Toast.success('Torrent "' + file.name + '" charge');
        } else {
          Toast.error('Format non supporte. Utilisez un fichier .torrent');
        }
      }
    });
  }

  setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key === 'n') {
        e.preventDefault();
        const dropZone = document.getElementById('drop-zone');
        if (dropZone) { dropZone.scrollIntoView({ behavior: 'smooth', block: 'center' }); dropZone.style.borderColor = 'var(--accent)'; setTimeout(() => dropZone.style.borderColor = '', 800); }
      }
      if (e.ctrlKey && e.key === ',') { e.preventDefault(); this.openSettings(); }
      if (e.key === 'Escape') {
        document.getElementById('settings-modal')?.classList.remove('active');
        document.getElementById('about-modal')?.classList.remove('active');
      }
      if (e.ctrlKey && e.key === 'q') { e.preventDefault(); this.quitApp(); }
      if (e.ctrlKey && e.key === 'f') { e.preventDefault(); document.getElementById('session-search')?.focus(); }
      if (e.ctrlKey && e.key === 'm') { e.preventDefault(); document.getElementById('btn-mini')?.click(); }
    });
  }

  async quitApp() {
    const active = this.sessions.filter(s => s.status === 'running').length;
    if (active > 0) { if (!confirm(active + ' session(s) en cours. Quitter quand meme ?')) return; }
    try { await invoke('quit_app'); } catch (e) { window.close(); }
  }

  setupModalEvents() {
    const modal = document.getElementById('settings-modal');
    const closeBtn = document.getElementById('modal-close');
    const cancelBtn = document.getElementById('modal-cancel');
    const saveBtn = document.getElementById('modal-save');
    const themeToggle = document.getElementById('theme-toggle');
    const autoRestartSwitch = document.getElementById('auto-restart-switch');
    const close = () => modal.classList.remove('active');
    closeBtn?.addEventListener('click', close);
    cancelBtn?.addEventListener('click', close);
    modal?.addEventListener('click', (e) => { if (e.target === modal) close(); });
    themeToggle?.addEventListener('click', () => {
      const isLight = document.documentElement.classList.toggle('light');
      const switchEl = document.getElementById('theme-switch');
      const valueEl = document.getElementById('theme-value');
      const iconEl = document.getElementById('theme-icon');
      if (isLight) { switchEl?.classList.add('active'); if (valueEl) valueEl.textContent = 'Clair'; if (iconEl) iconEl.innerHTML = '&#9728;'; }
      else { switchEl?.classList.remove('active'); if (valueEl) valueEl.textContent = 'Sombre'; if (iconEl) iconEl.innerHTML = '&#9790;'; }
      this.saveTheme();
    });
    autoRestartSwitch?.addEventListener('click', () => {
      this.autoRestartEnabled = !this.autoRestartEnabled;
      autoRestartSwitch.classList.toggle('active', this.autoRestartEnabled);
    });
    saveBtn?.addEventListener('click', async () => {
      const portRaw = (document.getElementById('setting-port')?.value ?? '').trim();
      // `resolveClientId` : une selection vide (reglage herite d'un client
      // retire, menu sans correspondance) ne doit jamais etre persistee.
      const client = resolveClientId(document.getElementById('setting-client')?.value);
      const pollingRaw = (document.getElementById('setting-polling')?.value ?? '').trim();
      const ratioRaw = (document.getElementById('setting-ratio-target')?.value ?? '').trim();
      // Validation explicite avant envoi : les replis silencieux (`|| 8999`)
      // masquaient les saisies invalides et faisaient rejeter la sauvegarde
      // en bloc côté backend, avec un toast trompeur.
      if (!/^\d{1,5}$/.test(portRaw) || Number(portRaw) < 1 || Number(portRaw) > 65535 || String(Number(portRaw)) !== portRaw) {
        Toast.error('Port invalide (1-65535)');
        return;
      }
      const polling = Number(pollingRaw);
      if (!Number.isFinite(polling) || polling < 1 || polling > 3600) {
        Toast.error('Polling invalide (1-3600 s)');
        return;
      }
      const ratioTarget = Number(ratioRaw);
      if (!Number.isFinite(ratioTarget) || ratioTarget <= 0 || ratioTarget > 1000) {
        Toast.error('Ratio cible invalide');
        return;
      }
      const newSettings = {
        default_port: Number(portRaw),
        default_client: client,
        polling_interval_sec: polling,
        ratio_target: ratioTarget,
        auto_restart: this.autoRestartEnabled,
        theme: document.documentElement.classList.contains('light') ? 'light' : 'dark',
      };
      this.settings = { ...this.settings, ...newSettings };
      this.restartPolling();
      try { await invoke('save_settings', { settings: newSettings }); Toast.success('Parametres enregistres'); }
      catch (e) { Toast.info('Parametres appliques (non persistes)'); }
      close();
    });
  }

  openSettings() {
    const modal = document.getElementById('settings-modal');
    if (!modal) return;
    const portEl = document.getElementById('setting-port');
    const clientEl = document.getElementById('setting-client');
    const pollingEl = document.getElementById('setting-polling');
    const ratioEl = document.getElementById('setting-ratio-target');
    const restartSwitch = document.getElementById('auto-restart-switch');
    const presetsList = document.getElementById('custom-presets-list');
    if (portEl && this.settings?.default_port) portEl.value = this.settings.default_port;
    // Un client retire des menus (ex. qBittorrent 5.3.1 tant que le sidecar ne
    // l'embarque pas) ne doit pas laisser une selection vide : on retombe sur
    // le client par defaut, qui est aussi ce qu'enregistrera « Enregistrer ».
    if (clientEl) clientEl.value = resolveClientId(this.settings?.default_client);
    if (pollingEl && this.settings?.polling_interval_sec) pollingEl.value = this.settings.polling_interval_sec;
    if (ratioEl && this.settings?.ratio_target) ratioEl.value = this.settings.ratio_target;
    if (restartSwitch) restartSwitch.classList.toggle('active', this.autoRestartEnabled);
    if (presetsList) {
      if (this.customPresets.length === 0) {
        presetsList.innerHTML = '<span style="color: var(--text-muted); font-size: 12px;">Aucun preset personnalise</span>';
      } else {
        presetsList.textContent = '';
        this.customPresets.forEach((p, i) => {
          const row = document.createElement('div');
          row.style.cssText = 'display: flex; align-items: center; justify-content: space-between; background: var(--bg-tertiary); padding: 8px 12px; border-radius: var(--radius);';
          const label = document.createElement('span');
          label.style.cssText = 'font-size: 12px; font-weight: 500;';
          label.textContent = p.name;
          const del = document.createElement('button');
          del.className = 'btn-icon danger';
          del.dataset.presetIdx = String(i);
          del.style.cssText = 'width: 22px; height: 22px; font-size: 10px;';
          del.setAttribute('aria-label', 'Supprimer le preset ' + p.name);
          del.textContent = '✕';
          del.addEventListener('click', () => {
            const idx = parseInt(del.dataset.presetIdx, 10);
            if (!Number.isInteger(idx) || idx < 0 || idx >= this.customPresets.length) return;
            this.customPresets.splice(idx, 1);
            this.saveCustomPresets();
            this.openSettings();
            this.newSessionForm.presets = [...this.presets, ...this.customPresets];
            this.newSessionForm.renderPresets();
          });
          row.append(label, del);
          presetsList.append(row);
        });
      }
    }
    modal.classList.add('active');
  }

  renderSessions() {
    const container = document.getElementById('sessions-container');
    const countEl = document.getElementById('session-count');
    let displaySessions = this.sessions;
    if (this.searchQuery) {
      displaySessions = this.sessions.filter(s => {
        const name = this.getTorrentName(s.config?.torrent_path).toLowerCase();
        return name.includes(this.searchQuery);
      });
    }
    if (countEl) countEl.textContent = displaySessions.length + ' torrent' + (displaySessions.length !== 1 ? 's' : '');
    if (displaySessions.length === 0) {
      this.sessionCards?.forEach((card) => {
        if (this._intersectionObserver) {
          const chartWrap = card.element.querySelector('.session-chart-wrap');
          if (chartWrap) this._intersectionObserver.unobserve(chartWrap);
        }
        card.element.remove();
      });
      this.sessionCards?.clear();
      this._sessionHashes.clear();
      if (container) {
        container.innerHTML = '<div class="empty-state"><div class="empty-state-title">Aucune session active</div><div class="empty-state-text">' + (this.searchQuery ? 'Aucun resultat pour cette recherche' : 'Creez une nouvelle session pour commencer') + '</div></div>';
      }
      return;
    }
    let list = container.querySelector('.sessions-list');
    if (!list) {
      container.innerHTML = '<div class="sessions-list" style="position: relative;"></div>';
      list = container.querySelector('.sessions-list');
    }
    const currentIds = new Set();
    if (!this.sessionCards) this.sessionCards = new Map();
    displaySessions.forEach(session => {
      currentIds.add(session.id);
      const existing = this.sessionCards.get(session.id);
      if (existing) {
        const newHash = sessionHash(session);
        const oldHash = this._sessionHashes.get(session.id);
        if (newHash !== oldHash) {
          existing.update(session);
          this._sessionHashes.set(session.id, newHash);
        }
        existing.setSelected(session.id === this.selectedSessionId);
      } else {
        const card = new SessionCard(session, {
          icons: ICONS,
          onSelect: (id) => this.selectSession(id),
          onStop: (id) => this.handleStop(id),
          onDelete: (id) => this.handleDelete(id),
          onPause: (id) => this.handlePause(id),
          onResume: (id) => this.handleResume(id),
          isSelected: session.id === this.selectedSessionId,
          lazyChart: true,
        });
        this.sessionCards.set(session.id, card);
        this._sessionHashes.set(session.id, sessionHash(session));
        list.appendChild(card.element);
        if (this._intersectionObserver && card.element) {
          const chartWrap = card.element.querySelector('.session-chart-wrap');
          if (chartWrap) this._intersectionObserver.observe(chartWrap);
        }
      }
    });
    this.sessionCards.forEach((card, id) => {
      if (!currentIds.has(id)) {
        if (this._intersectionObserver && card.element) {
          const chartWrap = card.element.querySelector('.session-chart-wrap');
          if (chartWrap) this._intersectionObserver.unobserve(chartWrap);
        }
        card.element.remove();
        this.sessionCards.delete(id);
        this._sessionHashes.delete(id);
      }
    });
  }

  renderLogPanel() {
    const container = document.getElementById('log-panel-container');
    const nameEl = document.getElementById('log-session-name');
    if (!container) return;
    const session = this.selectedSessionId
      ? this.sessions.find(s => s.id === this.selectedSessionId)
      : this.sessions[0];
    if (!session) {
      if (nameEl) nameEl.textContent = 'Aucune session';
      if (this.logPanel) {
        this.logPanel = null;
        container.innerHTML = '<div class="empty-state" style="padding: 20px;"><div class="empty-state-text">Lancez une session pour voir les logs</div></div>';
      }
      return;
    }
    if (nameEl) nameEl.textContent = this.getTorrentName(session.config?.torrent_path);
    if (this.logPanel && this.logPanel.session && this.logPanel.session.id === session.id) {
      this.logPanel.update(session);
    } else {
      this.logPanel = new LogPanel(container, { session, icons: ICONS });
    }
  }

  getTorrentName(path) {
    if (!path) return 'Unknown';
    const idx = path.lastIndexOf('/');
    const idx2 = path.lastIndexOf('\\');
    const lastSep = Math.max(idx, idx2);
    return lastSep >= 0 ? path.slice(lastSep + 1) : path;
  }

  async handleLaunch(config) {
    this.sessionConfigs.set(config.torrent_path, config);
    this.restartAttempts.set(config.torrent_path, 0);
    try {
      const res = await invoke('launch_session', { req: config });
      if (res.success) {
        if (typeof res.data === 'string' && res.data) this.sessionConfigs.set(res.data, config);
        Toast.success('Session lancee avec succes');
        await notify('RSM', 'Session lancee : ' + this.getTorrentName(config.torrent_path));
        await this.refreshSessions();
      } else {
        Toast.error(res.error || 'Echec du lancement');
      }
    } catch (e) {
      Toast.error(e.message || 'Erreur de lancement');
    }
  }

  async handleStop(id) {
    try {
      const res = await invoke('stop_session', { id });
      if (res.success) {
        // La carte reste affichée en « Arrete » : supprimer est une action
        // distincte (bouton ✕). Pas de notification ici, l'état de la carte
        // suffit et un arrêt en deux temps ne doit pas empiler les toasts.
        await this.refreshSessions();
      }
    } catch (e) { Toast.error(e.message); }
  }

  async handleDelete(id) {
    try {
      const res = await invoke('delete_session', { id });
      if (res.success) {
        if (this.selectedSessionId === id) this.selectedSessionId = null;
        this._deletedIds.set(id, Date.now());
        this.restartAttempts.delete(id);
        // Retrait immédiat de la carte : sans cela elle resterait affichée
        // jusqu'au prochain rafraîchissement, et un backend qui ne connaît plus
        // la session ne la renverra jamais.
        const card = this.sessionCards.get(id);
        if (card) {
          if (this._intersectionObserver) {
            const chartWrap = card.element.querySelector('.session-chart-wrap');
            if (chartWrap) this._intersectionObserver.unobserve(chartWrap);
          }
          card.element.remove();
          this.sessionCards.delete(id);
          this._sessionHashes.delete(id);
        }
        this.sessions = this.sessions.filter(s => s.id !== id);
        this.updateStats();
        this.persistSessions();
        this.renderSessions();
        if (this.selectedSessionId === null) this.renderLogPanel();
        Toast.info('Session supprimee');
      } else {
        Toast.error(res.error || 'Echec de la suppression');
      }
    } catch (e) { Toast.error(e.message); }
  }

  async handlePause(id) {
    try { await invoke('pause_session', { id }); await this.refreshSessions(); }
    catch (e) { Toast.error(e.message); }
  }

  async handleResume(id) {
    try { await invoke('resume_session', { id }); await this.refreshSessions(); }
    catch (e) { Toast.error(e.message); }
  }

  selectSession(id) {
    this.selectedSessionId = id;
    this.renderSessions();
    this.renderLogPanel();
  }

  async refreshSessions() {
    if (this._refreshing) return;
    this._refreshing = true;
    try {
      let res;
      if (this._lastBackendUpdate) {
        try {
          res = await invoke('get_sessions_since', { since: this._lastBackendUpdate });
        } catch (e) {
          res = await invoke('get_sessions');
        }
      } else {
        res = await invoke('get_sessions');
      }
      if (res.success) {
        const prevSessions = this.sessions;
        const newData = Array.isArray(res.data) ? res.data : [];
        if (newData.length > 0) {
          // Garder le plus récent des last_update pour ne jamais rater de mise à jour
          let latest = this._lastBackendUpdate ? Date.parse(this._lastBackendUpdate) || 0 : 0;
          for (const s of newData) {
            const ts = s.last_update ? Date.parse(s.last_update) : 0;
            if (Number.isFinite(ts) && ts > latest) latest = ts;
          }
          if (latest > 0) this._lastBackendUpdate = new Date(latest).toISOString();
        }
        // Fusion delta : la liste ne renvoie que les sessions modifiées, donc
        // on conserve celles absentes de la réponse. Une session supprimée ne
        // peut pas ressusciter : les ids supprimés sont ignorés 30 s.
        const now = Date.now();
        for (const [id, ts] of [...this._deletedIds]) {
          if (now - ts > 30000) this._deletedIds.delete(id);
        }
        const merged = new Map(prevSessions.map(s => [s.id, s]));
        for (const s of newData) {
          if (s && typeof s.id === 'string' && !this._deletedIds.has(s.id)) {
            merged.set(s.id, s);
          }
        }
        this.sessions = Array.from(merged.values());
        if (this._offline) { this._offline = false; this._offlineToastShown = false; }
        this.persistSessions();
        this.updateStats();
        this.renderSessions();
        this.checkRatioAlerts();
        this.updateGlobalChart();
        if (this.autoRestartEnabled) this.checkAutoRestart(prevSessions);
        const shouldUpdateLog = !this.selectedSessionId
          || prevSessions.length !== this.sessions.length
          || (prevSessions.find(s => s.id === this.selectedSessionId)?.logs?.length || 0)
             !== (this.sessions.find(s => s.id === this.selectedSessionId)?.logs?.length || 0);
        if (shouldUpdateLog) this.renderLogPanel();
      }
    } catch (e) {
      console.error('Failed to refresh sessions:', e);
      if (!this._offlineToastShown) {
        this._offline = true;
        this._offlineToastShown = true;
        Toast.warning('Backend injoignable — réessai automatique…');
      }
    } finally {
      this._refreshing = false;
    }
  }

  checkRatioAlerts() {
    const rawTarget = Number(this.settings?.ratio_target);
    const target = Number.isFinite(rawTarget) && rawTarget > 0 ? rawTarget : 2.0;
    this.sessions.forEach(s => {
      const ratio = Number(s.ratio);
      if (s.status === 'running' && Number.isFinite(ratio) && ratio >= target && !this.ratioAlerts.has(s.id)) {
        this.ratioAlerts.add(s.id);
        Toast.success('Ratio cible atteint ! ' + this.getTorrentName(s.config?.torrent_path) + ' : ' + ratio.toFixed(1));
        notify('RSM', 'Ratio cible atteint : ' + this.getTorrentName(s.config?.torrent_path));
      }
    });
  }

  /// Somme des vitesses UL des sessions en cours : seule base de la carte
  /// « Vitesse UL » et du graphe global. Une session arretee ou restauree au
  /// demarrage garde sa derniere vitesse connue en memoire, et l'additionner
  /// affichait « 800 KB/s » avec zero session active.
  totalUploadSpeed() {
    return this.sessions.reduce(
      (sum, s) => sum + (s.status === 'running' ? (Number(s.current_upload_speed) || 0) : 0),
      0,
    );
  }

  updateGlobalChart() {
    if (!this.globalChart) return;
    this.globalChart.push(this.totalUploadSpeed());
  }

  checkAutoRestart(prevSessions) {
    prevSessions.forEach(prev => {
      const current = this.sessions.find(s => s.id === prev.id);
      const wasRunning = prev.status === 'running' || prev.status === 'starting';
      const isCrashed = current && current.status === 'error';
      const isMissing = !current;
      if (wasRunning && (isCrashed || isMissing)) {
        if (this._deletedIds.has(prev.id)) return;
        const config = this.sessionConfigs.get(prev.id) ?? this.sessionConfigs.get(prev.config?.torrent_path);
        if (config) {
          const attempts = this.restartAttempts.get(prev.id) || 0;
          if (attempts < 3) {
            this.restartAttempts.set(prev.id, attempts + 1);
            Toast.warning('Redemarrage auto (' + (attempts + 1) + '/3) : ' + this.getTorrentName(prev.config?.torrent_path));
            notify('RSM', 'Redemarrage auto : ' + this.getTorrentName(prev.config?.torrent_path));
            setTimeout(() => { if (!this._deletedIds.has(prev.id)) this.handleLaunch(config); }, 2000 * (attempts + 1));
          } else {
            Toast.error('Arret apres 3 echecs : ' + this.getTorrentName(prev.config?.torrent_path));
            notify('RSM', 'Session arretee apres 3 echecs');
          }
        }
      }
    });
  }

  updateStats() {
    const statActive = document.getElementById('stat-active');
    if (!statActive) return;
    const setStat = (id, value, unit) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = '';
      el.append(document.createTextNode(value));
      if (!unit) return;
      const span = document.createElement('span');
      span.className = 'stat-unit';
      span.textContent = unit;
      el.append(document.createTextNode(' '), span);
    };
    const active = this.sessions.filter(s => s.status === 'running').length;
    const totalUploadMb = this.sessions.reduce((sum, s) => sum + (Number(s.total_uploaded_mb) || 0), 0);
    const totalDownloadMb = this.sessions.reduce((sum, s) => sum + (Number(s.total_downloaded_mb) || 0), 0);
    const { value: upVal, unit: upUnit } = this.formatSizeDynamic(totalUploadMb);
    const { value: dlVal, unit: dlUnit } = this.formatSizeDynamic(totalDownloadMb);
    const ratios = this.sessions.map(s => Number(s.ratio)).filter(r => Number.isFinite(r) && r > 0);
    const avgRatio = ratios.length > 0 ? (ratios.reduce((a, b) => a + b, 0) / ratios.length).toFixed(1) : '0.0';
    statActive.textContent = active;
    setStat('stat-upload', upVal, upUnit);
    setStat('stat-download', dlVal, dlUnit);

    // Vitesse UL agregee, avec la meme pastille de variation que les cartes
    // (moyenne des 5 mesures precedentes).
    const totalSpeed = this.totalUploadSpeed();
    recordSpeed(this.totalSpeedHistory, totalSpeed);
    // Valeur et unite separees comme les autres cartes (« 18.4 » + « GB ») :
    // a cinq cartes, la place manque pour « 18.4 MB/s » en 22 px suivi de la
    // pastille.
    const { value, unit } = formatSpeedParts(totalSpeed);
    setStat('stat-speed', value, unit);
    paintSpeedVariation(document.getElementById('stat-speed-delta'), this.totalSpeedHistory, 'stat-delta');
    const ratioEl = document.getElementById('stat-ratio');
    if (ratioEl) ratioEl.textContent = avgRatio;
  }

  formatSizeDynamic(mb) {
    if (mb >= 1024 * 1024) return { value: (mb / 1024 / 1024).toFixed(1), unit: 'TB' };
    if (mb >= 1024) return { value: (mb / 1024).toFixed(1), unit: 'GB' };
    if (mb >= 1) return { value: mb.toFixed(0), unit: 'MB' };
    return { value: (mb * 1024).toFixed(0), unit: 'KB' };
  }

  setupGlobalEvents() {
    if (this._eventsInstalled) return;
    this._eventsInstalled = true;
    this._persistBound = () => this.persistSessions();
    window.addEventListener('beforeunload', this._persistBound);
    window.addEventListener('beforeunload', (e) => {
      const active = this.sessions.filter(s => s.status === 'running').length;
      if (active > 0) { e.preventDefault(); e.returnValue = ''; }
    });
    window.addEventListener('online', () => { this._offline = false; this._offlineToastShown = false; this.refreshSessions(); });
    window.addEventListener('offline', () => { this._offline = true; Toast.warning('Hors ligne — les données affichées peuvent être périmées.'); });
  }

  async requestNotificationPermission() {
    try {
      if ('Notification' in window && Notification.permission === 'default') {
        await Notification.requestPermission();
      }
    } catch (e) {}
  }

  // Identité du binaire : la version vient du crate, le commit est fige dans
  // l'executable a la compilation (src-tauri/build.rs). Le bandeau et la fenetre
  // « A propos » decrivent donc la livraison reellement executee, pas l'etat du
  // depot local (qui peut etre en avance ou en retard sur le binaire).
  async loadBuildInfo() {
    try {
      const res = await invoke('get_build_info');
      if (res.success && res.data) this.applyBuildInfo(res.data);
    } catch (e) {
      console.error('Informations de build indisponibles :', e);
    }
  }

  applyBuildInfo(info) {
    this.buildInfo = info;
    const version = 'v' + (info.version || '?');
    const versionEl = document.getElementById('app-version');
    if (versionEl) versionEl.textContent = version;
    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    set('about-version', version);
  }

  setupAboutModal() {
    const modal = document.getElementById('about-modal');
    if (!modal) return;
    const close = () => modal.classList.remove('active');
    document.getElementById('about-close')?.addEventListener('click', close);
    document.getElementById('about-ok')?.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.getElementById('btn-about')?.addEventListener('click', () => modal.classList.add('active'));

    // La verification de mise a jour a quitte les Parametres : elle ne
    // concerne pas la configuration, et la fenetre « A propos » est
    // l'endroit ou l'on regarde « que version est-ce, et est-ce qu'il y a
    // plus recent ? ». Le bouton est rafraichi a chaque ouverture, donc le
    // statut affiche correspond toujours a la tentative la plus recente.
    document.getElementById('btn-about-update')?.addEventListener('click', async () => {
      await this.checkForUpdates(true);
      this.renderUpdateStatus(true);
    });
    this.renderUpdateStatus(false);
  }

  /// Affiche dans « A propos » le resultat de la derniere verification.
  /// N'ecrit dans le DOM que si la fenetre existe (le bandeau, lui, ne
  /// montre que la version).
  renderUpdateStatus(checked) {
    const el = document.getElementById('about-update-status');
    if (!el) return;
    if (!checked) {
      el.textContent = this.updateStatus || '';
      el.className = 'about-update-status' + (this.updateStatusError ? ' error' : '');
      return;
    }
    // Verification manuelle : le statut vient d'etre renseigne, il ne reste
    // qu'a le relire apres le `await` de `checkForUpdates`.
    const txt = this.updateStatus || '';
    el.textContent = txt || 'Aucune mise a jour disponible.';
    el.className = 'about-update-status' + (this.updateStatusError ? ' error' : '');
  }

  async loadSettings() {
    try {
      const res = await invoke('get_settings');
      if (res.success) this.settings = res.data;
    } catch (e) { console.error(e); }
  }

  async loadPresets() {
    try {
      const res = await invoke('get_presets');
      if (res.success) this.presets = res.data;
    } catch (e) { console.error(e); }
  }

  loadCustomPresets() {
    try {
      const raw = localStorage.getItem('rsm_custom_presets');
      if (!raw) { this.customPresets = []; return; }
      const v = JSON.parse(raw);
      this.customPresets = Array.isArray(v)
        ? v.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && p.config && typeof p.config === 'object')
        : [];
      if (!Array.isArray(v)) console.warn('Presets personnalisés invalides, réinitialisés.');
    } catch (e) { this.customPresets = []; }
  }

  saveCustomPresets() {
    try {
      localStorage.setItem('rsm_custom_presets', JSON.stringify(this.customPresets));
    } catch (e) {
      console.warn('Stockage des presets plein ou indisponible :', e);
      Toast.warning('Stockage plein : preset gardé en mémoire seulement.');
    }
  }

  loadTheme() {
    const saved = localStorage.getItem('rsm_theme');
    if (saved === 'light') document.documentElement.classList.add('light');
    else if (saved === 'dark') document.documentElement.classList.remove('light');
  }

  saveTheme() {
    localStorage.setItem('rsm_theme', document.documentElement.classList.contains('light') ? 'light' : 'dark');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.app = new App();
});
