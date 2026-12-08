import { SpeedChart } from './SpeedChart.js';
import { escapeHtml, escapeAttr } from './escape.js';

// Fenetre de comparaison de la variation de vitesse : la derniere mesure est
// comparee a la moyenne des cinq precedentes. Se comparer au seul point
// precedent faisait sauter la pastille de « +180 % » a « -70 % » d'un
// rafraichissement a l'autre, alors que la vitesse reelle bougeait a peine.
const DELTA_WINDOW = 5;

// Le graphe garde 60 points : c'est aussi la borne des historiques de vitesse.
const HISTORY_LIMIT = 60;

/**
 * Variation relative (%) de la derniere mesure face a la moyenne des
 * `DELTA_WINDOW` precedentes.
 *
 * Rend `null` sans base comparable (une seule mesure, vitesse de depart nulle) :
 * mieux vaut ne rien afficher qu'un pourcentage invente. Une chute a zero rend
 * -100 %, c'est une information reelle.
 */
export function speedVariation(samples) {
  if (!Array.isArray(samples) || samples.length < 2) return null;
  const current = Number(samples[samples.length - 1]) || 0;
  const past = samples.slice(-1 - DELTA_WINDOW, -1);
  const baseline = past.reduce((sum, value) => sum + (Number(value) || 0), 0) / past.length;
  if (!(baseline > 0)) return null;
  return ((current - baseline) / baseline) * 100;
}

/** Texte de la pastille : « ▲ 12 % », « ▼ 7 % ». Vide si l'arrondi est nul. */
export function formatSpeedVariation(percent) {
  const rounded = Math.round(Math.abs(percent || 0));
  if (!rounded) return '';
  return `${percent > 0 ? '▲' : '▼'} ${rounded} %`;
}

/**
 * Peint une pastille de variation depuis un historique de vitesses : texte
 * (« ▲ 12 % ») et sens dans la classe (`up` / `down`, absent si nul).
 * Une seule implementation du sens, pour la carte comme pour la barre.
 */
export function paintSpeedVariation(el, samples, baseClass) {
  if (!el) return;
  const percent = speedVariation(samples);
  el.textContent = formatSpeedVariation(percent);
  el.className = baseClass + (percent > 0 ? ' up' : percent < 0 ? ' down' : '');
}

/** Ajoute une mesure a un historique de vitesse en le gardant borne. */
export function recordSpeed(history, kbps) {
  history.push(kbps || 0);
  if (history.length > HISTORY_LIMIT) history.shift();
}

/** Vitesse eclatee en valeur + unite, pour les endroits qui stylent l'unite. */
export function formatSpeedParts(kbps) {
  const v = Number(kbps) || 0;
  if (!Number.isFinite(v) || v <= 0) return { value: '—', unit: '' };
  if (v >= 1000) return { value: (v / 1000).toFixed(1), unit: 'MB/s' };
  return { value: v.toFixed(0), unit: 'KB/s' };
}

/** Vitesse lisible : « 1.5 MB/s », « 640 KB/s », « — » a l'arret. */
function formatSpeed(kbps) {
  const { value, unit } = formatSpeedParts(kbps);
  return unit ? value + ' ' + unit : value;
}

export class SessionCard {
  constructor(session, options) {
    this.session = session;
    this.icons = options.icons || {};
    this.onSelect = options.onSelect;
    this.onStop = options.onStop;
    this.onDelete = options.onDelete;
    this.onPause = options.onPause;
    this.onResume = options.onResume;
    this.isSelected = options.isSelected || false;
    this.lazyChart = options.lazyChart || false;
    this.speedHistory = [];
    this.chart = null;
    this._isVisible = false;
    this._lastSpeed = null;
    this._lastStatus = null;
    this._lastUpload = null;
    this._lastRatio = null;
    this._lastProgress = null;
    this._lastTime = null;

    this.element = this.createElement();
    this.attachCardEvents();
    this.attachActionEvents();
  }

  createElement() {
    const s = this.session;
    const card = document.createElement('div');
    card.className = 'session-card';
    card.dataset.sessionId = s.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', 'Session ' + this.getTorrentName(s.config?.torrent_path));
    if (this.isSelected) card.classList.add('selected');

    card.innerHTML = this.renderHTML(s);
    this.element = card;

    if (!this.lazyChart) {
      this.initChart(s);
    }

    return card;
  }

  initChart(s) {
    const root = this.element ?? null;
    const chartContainer = root?.querySelector('.session-chart');
    if (chartContainer && !this.chart) {
      this.chart = new SpeedChart(chartContainer, { height: 50, color: '#22c55e' });
      this.pushSpeed(s.current_upload_speed ?? s.upload_speed ?? s.speed ?? 0);
    }
  }

  renderHTML(s) {
    const statusClass = this.getStatusClass(s.status);
    const statusText = this.getStatusText(s.status);
    const uploadedMb = Number(s.total_uploaded_mb ?? s.uploaded_mb ?? s.uploaded ?? 0) || 0;
    const uploadSpeed = Number(s.current_upload_speed ?? s.upload_speed ?? s.speed ?? 0) || 0;
    const downloadedMb = Number(s.total_downloaded_mb ?? s.downloaded_mb ?? s.downloaded ?? 1) || 1;
    const rawRatio = Number(s.ratio ?? (downloadedMb > 0 ? uploadedMb / downloadedMb : 0)) || 0;
    const ratio = Number.isFinite(rawRatio) ? rawRatio : 0;
    const progress = Number(s.progress_percent ?? s.progress ?? s.downloaded_percent ?? 0) || 0;
    const elapsed = Number(s.elapsed_seconds ?? s.elapsed ?? s.uptime ?? 0) || 0;
    const torrentPath = s.config?.torrent_path || '';
    const client = s.config?.client || '?';
    const port = s.config?.port ?? '?';

    return `
      <div class="session-card-header">
        <div class="session-card-info">
          <div class="session-status-dot ${statusClass}"></div>
          <div>
            <div class="session-name" title="${escapeAttr(torrentPath)}">${escapeHtml(this.getTorrentName(torrentPath))}</div>
            <div class="session-meta">${escapeHtml(client)} &middot; port ${escapeHtml(String(port))} &middot; ${escapeHtml(statusText)}</div>
          </div>
        </div>
        <div class="session-actions">
          ${this.renderActions(s.status)}
        </div>
      </div>

      <div class="session-metrics">
        <div class="session-metric">
          <div class="session-metric-label">Upload</div>
          <div class="session-metric-value" data-stat="upload">${this.formatSize(uploadedMb)}</div>
        </div>
        <div class="session-metric">
          <div class="session-metric-label">Vitesse UL</div>
          <div class="session-metric-value success"><span class="session-metric-speed" data-stat="speed">${formatSpeed(uploadSpeed)}</span><span class="session-metric-delta" data-stat="speed-delta"></span></div>
        </div>
        <div class="session-metric">
          <div class="session-metric-label">Ratio</div>
          <div class="session-metric-value" data-stat="ratio">${Number.isFinite(ratio) ? ratio.toFixed(1) : '—'}</div>
        </div>
        <div class="session-metric">
          <div class="session-metric-label">Temps</div>
          <div class="session-metric-value" data-stat="time">${this.formatTime(elapsed)}</div>
        </div>
      </div>

      <div class="session-chart-wrap">
        <div class="session-chart"></div>
      </div>

      <div class="session-progress">
        <div class="session-progress-bar" data-stat="progress" style="width: ${Math.min(progress, 100)}%"></div>
      </div>
    `;
  }

  attachCardEvents() {
    this.element.addEventListener('click', (e) => {
      if (!e.target.closest('.session-actions') && !e.target.closest('button')) {
        this.onSelect?.(this.session.id);
      }
    });
    this.element.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('button')) {
        e.preventDefault();
        this.onSelect?.(this.session.id);
      }
    });
  }

  attachActionEvents() {
    this.element.querySelector('.btn-stop')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onStop?.(this.session.id);
    });
    this.element.querySelector('.btn-delete')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onDelete?.(this.session.id);
    });
    this.element.querySelector('.btn-pause')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onPause?.(this.session.id);
    });
    this.element.querySelector('.btn-resume')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onResume?.(this.session.id);
    });
  }

  pushSpeed(kbps) {
    recordSpeed(this.speedHistory, kbps);
    if (this.chart) {
      this.chart.data = this.speedHistory;
      this.chart.draw();
    }
  }

  update(session) {
    this.session = session;
    const s = session;

    const uploadedMb = Number(s.total_uploaded_mb ?? s.uploaded_mb ?? s.uploaded ?? 0) || 0;
    const uploadSpeed = Number(s.current_upload_speed ?? s.upload_speed ?? s.speed ?? 0) || 0;
    const downloadedMb = Number(s.total_downloaded_mb ?? s.downloaded_mb ?? s.downloaded ?? 1) || 1;
    const rawRatio = Number(s.ratio ?? (downloadedMb > 0 ? uploadedMb / downloadedMb : 0)) || 0;
    const ratio = Number.isFinite(rawRatio) ? rawRatio : 0;
    const progress = Number(s.progress_percent ?? s.progress ?? s.downloaded_percent ?? 0) || 0;
    const elapsed = Number(s.elapsed_seconds ?? s.elapsed ?? s.uptime ?? 0) || 0;

    if (this._lastStatus !== s.status) {
      this._lastStatus = s.status;
      const dot = this.element.querySelector('.session-status-dot');
      if (dot) dot.className = 'session-status-dot ' + this.getStatusClass(s.status);

      const meta = this.element.querySelector('.session-meta');
      if (meta) {
        meta.textContent = '';
        meta.append(document.createTextNode(s.config?.client || '?'), document.createTextNode(' · port '), document.createTextNode(String(s.config?.port ?? '?')), document.createTextNode(' · '), document.createTextNode(this.getStatusText(s.status)));
      }

      const actions = this.element.querySelector('.session-actions');
      if (actions) {
        actions.innerHTML = this.renderActions(s.status);
        this.attachActionEvents();
      }
    }

    if (this._lastUpload !== uploadedMb) {
      this._lastUpload = uploadedMb;
      const uploadEl = this.element.querySelector('[data-stat="upload"]');
      if (uploadEl) uploadEl.textContent = this.formatSize(uploadedMb);
    }

    if (this._lastSpeed === null || Math.abs((this._lastSpeed || 0) - uploadSpeed) > 0.1) {
      this._lastSpeed = uploadSpeed;
      const speedEl = this.element.querySelector('[data-stat="speed"]');
      if (speedEl) speedEl.textContent = formatSpeed(uploadSpeed);
      // L'historique alimente aussi la pastille de variation : il doit tourner
      // meme quand le graphe n'est pas encore visible (cartes creees avec
      // `lazyChart`), sinon la pastille resterait vide jusqu'au defilement.
      // `pushSpeed` ne dessine que si le graphe existe deja.
      this.pushSpeed(uploadSpeed);
      this.renderSpeedVariation();
    }

    if (this._lastRatio !== ratio) {
      this._lastRatio = ratio;
      const ratioEl = this.element.querySelector('[data-stat="ratio"]');
      if (ratioEl) ratioEl.textContent = Number.isFinite(ratio) ? ratio.toFixed(1) : '—';
    }

    if (this._lastProgress !== progress) {
      this._lastProgress = progress;
      const progressEl = this.element.querySelector('[data-stat="progress"]');
      if (progressEl) progressEl.style.width = Math.min(progress, 100) + '%';
    }

    if (this._lastTime !== elapsed) {
      this._lastTime = elapsed;
      const timeEl = this.element.querySelector('[data-stat="time"]');
      if (timeEl) timeEl.textContent = this.formatTime(elapsed);
    }
  }

  /** Pastille de variation : recalculée à chaque changement de vitesse. */
  renderSpeedVariation() {
    paintSpeedVariation(this.element.querySelector('[data-stat="speed-delta"]'), this.speedHistory, 'session-metric-delta');
  }

  setSelected(isSelected) {
    this.isSelected = isSelected;
    this.element.classList.toggle('selected', isSelected);
  }

  getStatusClass(status) {
    // « stopping » : arrêt demandé au moteur (annonce finale en cours).
    // S'il disparaissait de la carte, le point repasserait à « arrêté » avant
    // l'accord du backend.
    const map = { running: 'running', paused: 'paused', stopping: 'stopping', stopped: 'stopped', error: 'error' };
    return map[status] || 'stopped';
  }

  getStatusText(status) {
    const map = {
      running: 'En cours',
      paused: 'En pause',
      stopping: 'Arret...',
      stopped: 'Arrete',
      starting: 'Demarrage...',
      error: 'Erreur'
    };
    return map[status] || status;
  }

  renderActions(status) {
    if (status === 'stopping') {
      // Arrêt en cours : aucune action possible tant que le moteur n'a pas
      // répondu (bouton figé = double-clic impossible, session qui reste
      // « fantôme » impossible).
      return '';
    } else if (status === 'running') {
      return `
        <button class="btn-icon btn-pause" title="Pause" aria-label="Pause">${this.icons.pause || '&#10074;&#10074;'}</button>
        <button class="btn-icon danger btn-stop" title="Arreter" aria-label="Arrêter">${this.icons.stop || '&#9632;'}</button>
      `;
    } else if (status === 'paused') {
      return `
        <button class="btn-icon btn-resume" title="Reprendre" aria-label="Reprendre">${this.icons.play || '&#9654;'}</button>
        <button class="btn-icon danger btn-stop" title="Arreter" aria-label="Arrêter">${this.icons.stop || '&#9632;'}</button>
      `;
    } else {
      return `
        <button class="btn-icon danger btn-delete" title="Supprimer" aria-label="Supprimer">&#10005;</button>
      `;
    }
  }

    getTorrentName(path) {
    if (!path) return 'Unknown';
    const idx = path.lastIndexOf('/');
    const idx2 = path.lastIndexOf('\\');
    const lastSep = Math.max(idx, idx2);
    return lastSep >= 0 ? path.slice(lastSep + 1) : path;
  }

  formatSize(mb) {
    const v = Number(mb) || 0;
    if (!Number.isFinite(v) || v < 0) return '—';
    if (v >= 1024) return (v / 1024).toFixed(1) + ' GB';
    if (v >= 1) return v.toFixed(0) + ' MB';
    return (v * 1024).toFixed(0) + ' KB';
  }

  formatTime(seconds) {
    if (!seconds || seconds <= 0) return '—';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const sec = Math.floor(seconds % 60);
    if (h > 0) return h + 'h' + m.toString().padStart(2, '0');
    return m + 'm' + sec.toString().padStart(2, '0') + 's';
  }
}
