import { escapeHtml, escapeAttr } from './escape.js';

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

/** Champs affiches par la carte, tels que la vue de session les nomme. */
function metricsOf(s) {
  return {
    uploadedMb: Number(s.total_uploaded_mb) || 0,
    uploadSpeed: Number(s.current_upload_speed) || 0,
    ratio: Number(s.ratio) || 0,
    progress: Number(s.progress_percent) || 0,
    elapsed: Number(s.elapsed_seconds) || 0,
  };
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
    this._lastStatus = null;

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

    return card;
  }

  renderHTML(s) {
    const { uploadedMb, uploadSpeed, ratio, progress, elapsed } = metricsOf(s);
    const torrentPath = s.config?.torrent_path || '';
    const client = s.config?.client || '?';
    const port = s.config?.port ?? '?';

    return `
      <div class="session-card-header">
        <div class="session-card-info">
          <div class="session-status-dot ${this.getStatusClass(s.status)}"></div>
          <div>
            <div class="session-name" title="${escapeAttr(torrentPath)}">${escapeHtml(this.getTorrentName(torrentPath))}</div>
            <div class="session-meta">${escapeHtml(client)} &middot; port ${escapeHtml(String(port))} &middot; ${escapeHtml(this.getStatusText(s.status))}</div>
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
          <div class="session-metric-value success" data-stat="speed">${formatSpeed(uploadSpeed)}</div>
        </div>
        <div class="session-metric">
          <div class="session-metric-label">Ratio</div>
          <div class="session-metric-value" data-stat="ratio">${ratio.toFixed(1)}</div>
        </div>
        <div class="session-metric">
          <div class="session-metric-label">Temps</div>
          <div class="session-metric-value" data-stat="time">${this.formatTime(elapsed)}</div>
        </div>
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

  update(session) {
    this.session = session;
    const s = session;

    // Seul le statut change la structure de la carte (point, libelle, actions).
    // Les valeurs sont reecrites a chaque appel : l'appelant ne rappelle
    // `update` que si un champ affiche a change (`sessionHash`).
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

    const m = metricsOf(s);
    this.setText('upload', this.formatSize(m.uploadedMb));
    this.setText('speed', formatSpeed(m.uploadSpeed));
    this.setText('ratio', m.ratio.toFixed(1));
    this.setText('time', this.formatTime(m.elapsed));

    const bar = this.element.querySelector('[data-stat="progress"]');
    if (bar) bar.style.width = Math.min(m.progress, 100) + '%';
  }

  setText(stat, text) {
    const el = this.element.querySelector('[data-stat="' + stat + '"]');
    if (el) el.textContent = text;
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
