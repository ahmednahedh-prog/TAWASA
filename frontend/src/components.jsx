import React, { useEffect, useRef, useState } from 'react';
import { X, Trash2, Upload, Camera, MapPin } from 'lucide-react';
import { useApp } from './context.jsx';
import { api, resolveAssetUrl } from './api.js';

export function TeamLogo({ team, size = 48, className = '' }) {
  const { L } = useApp();
  if (!team) return null;
  return (
    <img
      src={resolveAssetUrl(team.logo_url)}
      alt={L(team, 'name')}
      width={size}
      height={size}
      className={`team-logo ${className}`}
      style={{ width: size, height: size }}
      onError={(e) => {
        // Fallback to placeholder if a custom logo fails to load
        const ph = resolveAssetUrl(team.placeholder_logo_url);
        if (ph && e.currentTarget.src !== ph && !e.currentTarget.src.endsWith(team.placeholder_logo_url)) {
          e.currentTarget.src = ph;
        }
      }}
    />
  );
}

export function UserAvatar({ user: u, size = 28, className = '' }) {
  const { L } = useApp();
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [u?.avatar_url]);
  const name = L(u, 'full_name') || u?.username || '?';
  const initial = String(name).trim()[0] || '?';

  if (u?.avatar_url && !broken) {
    return (
      <img
        src={resolveAssetUrl(u.avatar_url)}
        alt={name}
        width={size}
        height={size}
        className={`user-avatar ${className}`}
        style={{ width: size, height: size }}
        onError={() => setBroken(true)}
      />
    );
  }

  return (
    <span
      className={`user-avatar-fallback ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.44)) }}
      aria-label={name}
    >
      {initial}
    </span>
  );
}

export function ProfileAvatarModal({ onClose }) {
  const { t, L, user, setUser, msg, notify } = useApp();
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);

  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);

  if (!user) return null;

  const pick = (e) => {
    setError('');
    const f = e.target.files?.[0];
    if (!f) return;
    if (!['image/png', 'image/jpeg'].includes(f.type) && !/\.(png|jpe?g)$/i.test(f.name)) {
      setError(t('invalidFile'));
      return;
    }
    if (f.size > 2 * 1024 * 1024) {
      setError(t('fileTooLarge'));
      return;
    }
    setFile(f);
    setPreview(URL.createObjectURL(f));
  };

  const save = async () => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('avatar', file);
      const d = await api('/auth/avatar', { method: 'POST', form: fd });
      setUser(d.user);
      notify(msg(d));
      onClose();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      const d = await api('/auth/avatar', { method: 'DELETE' });
      setUser(d.user);
      notify(msg(d));
      onClose();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('profilePhotoTitle')} onClose={onClose}>
      <div className="stack">
        <div className="center stack" style={{ gap: 6, alignItems: 'center' }}>
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', justifyContent: 'center' }}>
            <UserAvatar user={user} size={84} />
            {preview && (
              <img
                src={preview}
                alt="preview"
                className="user-avatar"
                style={{ width: 84, height: 84, outline: '2px dashed var(--gold)' }}
              />
            )}
          </div>
          <strong>{L(user, 'full_name')}</strong>
          <small className="muted" dir="ltr">@{user.username}</small>
        </div>

        <p className="muted small center">{t('profilePhotoHint')}</p>

        <label className="file-drop">
          <Camera size={18} />
          <span>{file ? file.name : t('chooseProfilePhoto')}</span>
          <input ref={inputRef} type="file" accept="image/png,image/jpeg" onChange={pick} hidden />
        </label>

        {error && <div className="alert alert-danger">{error}</div>}

        <div className="btn-row">
          {file && (
            <button className="btn btn-primary" disabled={busy} onClick={save}>
              <Upload size={16} /> {t('saveProfilePhoto')}
            </button>
          )}
          {user.avatar_url && !file && (
            <button className="btn btn-danger" disabled={busy} onClick={remove}>
              <Trash2 size={16} /> {t('removeProfilePhoto')}
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {t('cancel')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function CapacityBar({ team }) {
  const { t } = useApp();
  const pct = Math.min(100, (team.player_count / team.max_players) * 100);
  return (
    <div className="capacity">
      <div className="capacity-head">
        <span>{t('rosterCapacity')}</span>
        <strong className={team.is_full ? 'text-danger' : ''}>
          {team.player_count}/{team.max_players}
        </strong>
      </div>
      <div className="capacity-track">
        <div className={`capacity-fill ${team.is_full ? 'full' : ''}`} style={{ width: `${pct}%` }} />
      </div>
      <small className="muted">
        {team.is_full ? t('rosterFull') : `${team.max_players - team.player_count} ${t('slotsLeft')}`}
      </small>
    </div>
  );
}

export function Modal({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="close">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Toast() {
  const { toast } = useApp();
  if (!toast) return null;
  return (
    <div
      className={`toast ${toast.type} ${toast.onClick ? 'clickable' : ''}`}
      role={toast.onClick ? 'button' : 'status'}
      tabIndex={toast.onClick ? 0 : undefined}
      onClick={() => toast.onClick?.()}
    >
      {toast.text}
    </div>
  );
}

export function formatDate(iso, lang) {
  return new Date(iso).toLocaleString(lang === 'ar' ? 'ar-SA' : 'en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function MatchCard({ match, onOpen, onDelete, footer }) {
  const { t, L, lang } = useApp();
  const done = match.status === 'completed';
  return (
    <div
      className="card match-card clickable"
      role="button"
      tabIndex={0}
      onClick={() => onOpen(match.id)}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onOpen(match.id)}
    >
      <div className="match-meta">
        <span className={`badge ${done ? '' : 'badge-live'}`}>{t(match.status)}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="muted">{formatDate(match.match_date, lang)}</span>
          {onDelete && (
            <button
              type="button"
              className="icon-btn danger"
              title={t('deleteMatch')}
              aria-label={t('deleteMatch')}
              onClick={(e) => {
                e.stopPropagation();
                onDelete(match);
              }}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      </div>
      <div className="match-row">
        <div className="match-team">
          <TeamLogo team={match.home_team} size={52} />
          <span>{L(match.home_team, 'name')}</span>
        </div>
        <div className="match-score">{done ? `${match.home_score} - ${match.away_score}` : t('vs')}</div>
        <div className="match-team">
          <TeamLogo team={match.away_team} size={52} />
          <span>{L(match.away_team, 'name')}</span>
        </div>
      </div>
      <div className="muted small center" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>{L(match, 'venue')}</span>
        {match.map_url && (
          <a
            href={match.map_url}
            target="_blank"
            rel="noopener noreferrer"
            className="map-link-pill"
            onClick={(e) => e.stopPropagation()}
          >
            <MapPin size={12} /> {t('openMapShort')}
          </a>
        )}
      </div>
      {footer}
    </div>
  );
}
