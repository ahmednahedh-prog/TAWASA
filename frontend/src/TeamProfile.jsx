import React, { useCallback, useEffect, useState } from 'react';
import { UserPlus, Pencil, Trash2, ArrowLeftRight, Lock, Users, ShieldAlert } from 'lucide-react';
import { useApp } from './context.jsx';
import { api } from './api.js';
import { TeamLogo, CapacityBar, Modal } from './components.jsx';
import LogoManager from './LogoManager.jsx';

const POSITIONS = ['GK', 'DEF', 'MID', 'FWD'];
const STATUSES = ['active', 'injured', 'suspended'];

function PlayerForm({ initial, onSubmit, onCancel, busy, error }) {
  const { t } = useApp();
  const [f, setF] = useState(
    initial || { full_name_ar: '', full_name_en: '', jersey_number: '', position: 'MID', phone: '', status: 'active' }
  );
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ ...f, jersey_number: Number(f.jersey_number) });
      }}
    >
      <label>{t('nameAr')}<input required dir="rtl" value={f.full_name_ar} onChange={set('full_name_ar')} /></label>
      <label>{t('nameEn')}<input dir="ltr" value={f.full_name_en} onChange={set('full_name_en')} /></label>
      <div className="grid-2">
        <label>{t('jersey')}<input required type="number" min="1" max="99" value={f.jersey_number} onChange={set('jersey_number')} /></label>
        <label>{t('position')}
          <select value={f.position} onChange={set('position')}>
            {POSITIONS.map((p) => <option key={p} value={p}>{t(p)}</option>)}
          </select>
        </label>
      </div>
      <div className="grid-2">
        <label>{t('phone')}<input dir="ltr" value={f.phone || ''} onChange={set('phone')} /></label>
        <label>{t('status')}
          <select value={f.status} onChange={set('status')}>
            {STATUSES.map((s) => <option key={s} value={s}>{t(s)}</option>)}
          </select>
        </label>
      </div>
      {initial && (
        <div className="grid-3">
          <label>{t('goals')}<input type="number" min="0" value={f.goals} onChange={set('goals')} /></label>
          <label>{t('assists')}<input type="number" min="0" value={f.assists} onChange={set('assists')} /></label>
          <label>{t('played')}<input type="number" min="0" value={f.matches_played} onChange={set('matches_played')} /></label>
        </div>
      )}
      {error && <div className="alert alert-danger">{error}</div>}
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy}>{t('save')}</button>
        <button type="button" className="btn" onClick={onCancel}>{t('cancel')}</button>
      </div>
    </form>
  );
}

export function EditTeamModal({ team, onClose, onSaved }) {
  const { t, msg, notify } = useApp();
  const [f, setF] = useState({
    name_ar: team.name_ar || '',
    name_en: team.name_en || '',
    coach_name_ar: team.coach_name_ar || '',
    coach_name_en: team.coach_name_en || '',
    description_ar: team.description_ar || ''
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const d = await api(`/teams/${team.id}`, { method: 'PUT', body: f });
      notify(msg(d));
      await onSaved?.();
      onClose();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('editTeamTitle')} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>{t('teamNameAr')}<input required dir="rtl" maxLength={100} value={f.name_ar} onChange={set('name_ar')} /></label>
        <label>{t('teamNameEn')}<input dir="ltr" maxLength={100} value={f.name_en} onChange={set('name_en')} /></label>
        <label>{t('coachNameAr')}<input required dir="rtl" maxLength={100} value={f.coach_name_ar} onChange={set('coach_name_ar')} /></label>
        <label>{t('coachNameEn')}<input dir="ltr" maxLength={100} value={f.coach_name_en} onChange={set('coach_name_en')} /></label>
        <label>{t('teamDescriptionAr')}<textarea rows={2} dir="rtl" value={f.description_ar} onChange={set('description_ar')} /></label>
        {error && <div className="alert alert-danger">{error}</div>}
        <div className="btn-row">
          <button className="btn btn-primary" disabled={busy}>{t('save')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function TeamProfile({ teamId }) {
  const { t, L, msg, notify, canManage, teams, refreshTeams } = useApp();
  const [team, setTeam] = useState(null);
  const [players, setPlayers] = useState([]);
  const [modal, setModal] = useState(null); // {type:'add'|'edit'|'transfer', player}
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [target, setTarget] = useState('');

  const load = useCallback(async () => {
    const d = await api(`/teams/${teamId}`);
    setTeam(d.team);
    setPlayers(d.players);
  }, [teamId]);

  useEffect(() => { load().catch(() => {}); }, [load]);

  const afterChange = async () => {
    await Promise.all([load(), refreshTeams()]);
  };

  const close = () => { setModal(null); setError(''); setTarget(''); };

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      const d = await fn();
      notify(msg(d));
      close();
      await afterChange();
    } catch (err) {
      setError(msg(err.data) || err.message);
      // Server is source of truth: refresh counts if the roster was full
      if (['TEAM_ROSTER_FULL', 'DESTINATION_TEAM_FULL'].includes(err.data?.error)) afterChange();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p) => {
    if (!window.confirm(`${t('confirmRemove')}\n${L(p, 'full_name')}`)) return;
    try {
      const d = await api(`/players/${p.id}`, { method: 'DELETE' });
      notify(msg(d));
      await afterChange();
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    }
  };

  if (!team) return <div className="loading" />;
  const otherTeams = teams.filter((x) => x.id !== team.id);

  return (
    <div className="stack">
      <section className="card team-hero" style={{ '--team': team.primary_color, '--team2': team.secondary_color }}>
        <TeamLogo team={team} size={96} />
        <div className="grow">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
            <h2>{L(team, 'name')}</h2>
            {canManage && (
              <button className="btn sm" onClick={() => setModal({ type: 'editTeam' })}>
                <Pencil size={14} /> {t('editTeamBtn')}
              </button>
            )}
          </div>
          <p className="muted">{L(team, 'description')}</p>
          <div className="chips">
            <span className="chip">{t('coach')}: {L(team, 'coach_name')}</span>
            <span className="chip">{t('founded')}: {team.founded_year}</span>
          </div>
        </div>
      </section>

      <section className="card">
        <CapacityBar team={team} />
      </section>

      <section className="card">
        <div className="section-head">
          <h3 className="section-title"><Users size={18} /> {t('players')}</h3>
          {canManage && (
            <button
              className="btn btn-primary"
              disabled={team.is_full}
              title={team.is_full ? t('rosterFullMsg') : ''}
              onClick={() => setModal({ type: 'add' })}
            >
              {team.is_full ? <Lock size={16} /> : <UserPlus size={16} />} {t('addPlayer')}
            </button>
          )}
        </div>

        {canManage && team.is_full && (
          <div className="alert alert-warning"><ShieldAlert size={18} /> <span><strong>{t('rosterFull')}</strong> — {t('rosterFullMsg')}</span></div>
        )}
        {!canManage && <div className="alert alert-info">{t('readOnlyNotice')}</div>}

        <ul className="player-list">
          {players.map((p) => (
            <li key={p.id} className="player-row">
              <span className="jersey" style={{ background: team.primary_color }}>{p.jersey_number}</span>
              <div className="player-info">
                <strong>{L(p, 'full_name')}</strong>
                <small className="muted">
                  {t(p.position)} · <span className={`status-${p.status}`}>{t(p.status)}</span> · {p.goals} {t('goals')} · {p.assists} {t('assists')}
                </small>
              </div>
              {canManage && (
                <div className="row-actions">
                  <button className="icon-btn" title={t('edit')} onClick={() => setModal({ type: 'edit', player: p })}><Pencil size={16} /></button>
                  <button className="icon-btn" title={t('transfer')} onClick={() => setModal({ type: 'transfer', player: p })}><ArrowLeftRight size={16} /></button>
                  <button className="icon-btn danger" title={t('removePlayer')} onClick={() => remove(p)}><Trash2 size={16} /></button>
                </div>
              )}
            </li>
          ))}
          {players.length === 0 && <li className="muted center">{t('noData')}</li>}
        </ul>
      </section>

      <LogoManager team={team} onChanged={afterChange} />

      {modal?.type === 'editTeam' && (
        <EditTeamModal team={team} onClose={close} onSaved={afterChange} />
      )}
      {modal?.type === 'add' && (
        <Modal title={`${t('addPlayer')} — ${L(team, 'name')}`} onClose={close}>
          <PlayerForm
            busy={busy}
            error={error}
            onCancel={close}
            onSubmit={(body) => run(() => api(`/teams/${team.id}/players`, { method: 'POST', body }))}
          />
        </Modal>
      )}
      {modal?.type === 'edit' && (
        <Modal title={t('editPlayer')} onClose={close}>
          <PlayerForm
            initial={modal.player}
            busy={busy}
            error={error}
            onCancel={close}
            onSubmit={(body) => run(() => api(`/players/${modal.player.id}`, { method: 'PUT', body }))}
          />
        </Modal>
      )}
      {modal?.type === 'transfer' && (
        <Modal title={`${t('transferPlayer')}: ${L(modal.player, 'full_name')}`} onClose={close}>
          <div className="form">
            <label>{t('destination')}</label>
            <div className="dest-list">
              {otherTeams.map((x) => (
                <label key={x.id} className={`dest ${x.is_full ? 'disabled' : ''} ${String(x.id) === target ? 'selected' : ''}`}>
                  <input type="radio" name="dest" value={x.id} disabled={x.is_full} checked={String(x.id) === target} onChange={(e) => setTarget(e.target.value)} />
                  <TeamLogo team={x} size={36} />
                  <span>{L(x, 'name')}</span>
                  <span className={`badge ${x.is_full ? 'badge-danger' : ''}`}>
                    {x.player_count}/{x.max_players} {x.is_full ? `· ${t('destinationFull')}` : ''}
                  </span>
                </label>
              ))}
            </div>
            {error && <div className="alert alert-danger">{error}</div>}
            <div className="btn-row">
              <button
                className="btn btn-primary"
                disabled={busy || !target}
                onClick={() => run(() => api(`/players/${modal.player.id}/transfer`, { method: 'POST', body: { target_team_id: Number(target) } }))}
              >
                <ArrowLeftRight size={16} /> {t('confirm')}
              </button>
              <button className="btn" onClick={close}>{t('cancel')}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
