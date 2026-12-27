import React, { useState } from 'react';
import { CheckCircle2, LogOut, ShieldAlert } from 'lucide-react';
import { useApp } from './context.jsx';
import { api } from './api.js';
import { TeamLogo } from './components.jsx';

const POSITIONS = ['GK', 'DEF', 'MID', 'FWD'];

export default function FirstLoginTeamModal() {
  const { t, L, user, teams, setUser, refreshTeams, msg, notify, logout } = useApp();
  const [selectedTeamId, setSelectedTeamId] = useState(null);
  const [position, setPosition] = useState('MID');
  const [jersey, setJersey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!user || user.role === 'admin' || user.has_chosen_team) return null;

  const isPlayer = user.role === 'player';
  const allFull = isPlayer && teams.length > 0 && teams.every((tm) => tm.is_full);

  const submit = async (e) => {
    e.preventDefault();
    if (!selectedTeamId) return;
    setBusy(true);
    setError('');
    try {
      const d = await api('/auth/choose-team', {
        method: 'POST',
        body: {
          team_id: selectedTeamId,
          position,
          jersey_number: jersey ? Number(jersey) : null
        }
      });
      setUser(d.user);
      await refreshTeams();
      notify(msg(d));
    } catch (err) {
      setError(msg(err.data) || err.message);
      refreshTeams().catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal first-team-modal" role="dialog" aria-modal="true">
        <div className="center stack" style={{ gap: 6, marginBottom: 14 }}>
          <span className="hero-pill" style={{ margin: '0 auto' }}>⚽ {t('firstLoginBadge')}</span>
          <h2>{t('welcomePlayer')} {L(user, 'full_name')}!</h2>
          <p className="choose-team-prompt">{t('whichTeamQuestion')}</p>
          <small className="muted">{t('whichTeamHint')}</small>
        </div>

        {allFull && (
          <div className="alert alert-warning">
            <ShieldAlert size={18} />
            <span>{t('allTeamsFullNotice')}</span>
          </div>
        )}

        <form className="form" onSubmit={submit}>
          <div className="team-choice-grid">
            {teams.map((tm) => {
              const disabled = isPlayer && tm.is_full;
              const active = selectedTeamId === tm.id;
              return (
                <button
                  type="button"
                  key={tm.id}
                  disabled={disabled}
                  className={`team-choice-card ${active ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}
                  style={{ '--team': tm.primary_color }}
                  onClick={() => setSelectedTeamId(tm.id)}
                >
                  {active && <span className="choice-check"><CheckCircle2 size={20} /></span>}
                  <TeamLogo team={tm} size={74} />
                  <strong>{L(tm, 'name')}</strong>
                  <small className="muted">{t('coach')}: {L(tm, 'coach_name')}</small>
                  <span className={`badge ${tm.is_full ? 'badge-danger' : 'badge-live'}`}>
                    {tm.player_count}/{tm.max_players} {tm.is_full ? `· ${t('rosterFull')}` : ''}
                  </span>
                </button>
              );
            })}
          </div>

          {isPlayer && (
            <div className="grid-2" style={{ marginTop: 4 }}>
              <label>{t('position')}
                <select value={position} onChange={(e) => setPosition(e.target.value)}>
                  {POSITIONS.map((p) => (
                    <option key={p} value={p}>{t(p)}</option>
                  ))}
                </select>
              </label>
              <label>{t('preferredJerseyOptional')}
                <input
                  type="number"
                  min="1"
                  max="99"
                  value={jersey}
                  onChange={(e) => setJersey(e.target.value)}
                  placeholder={t('autoJerseyPlaceholder')}
                />
              </label>
            </div>
          )}

          {error && <div className="alert alert-danger">{error}</div>}

          <button className="btn btn-primary" disabled={busy || !selectedTeamId}>
            ⚽ {t('confirmJoinTeamBtn')}
          </button>
          <button type="button" className="btn btn-ghost sm" onClick={logout}>
            <LogOut size={15} /> {t('logout')}
          </button>
        </form>
      </div>
    </div>
  );
}
