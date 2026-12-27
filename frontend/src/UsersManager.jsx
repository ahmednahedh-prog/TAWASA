import React, { useCallback, useEffect, useState } from 'react';
import { UserPlus, Pencil, Trash2, KeyRound, Eye, EyeOff, Sparkles, UserCog } from 'lucide-react';
import { useApp } from './context.jsx';
import { api, setToken } from './api.js';
import { Modal, TeamLogo, UserAvatar } from './components.jsx';

const ROLES = ['player', 'coach', 'admin'];

function generatePassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function UserFormModal({ initial, teams, onClose, onSaved }) {
  const { t, L, msg, notify } = useApp();
  const isEdit = Boolean(initial);
  const [f, setF] = useState({
    full_name_ar: initial?.full_name_ar || '',
    full_name_en: initial?.full_name_en || '',
    username: initial?.username || '',
    password: '',
    role: initial?.role || 'player',
    team_id: initial?.team_id ? String(initial.team_id) : ''
  });
  const [showPwd, setShowPwd] = useState(true);
  const [changePwd, setChangePwd] = useState(!isEdit);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = {
        full_name_ar: f.full_name_ar,
        full_name_en: f.full_name_en,
        username: f.username,
        role: f.role,
        team_id: f.team_id ? Number(f.team_id) : null
      };
      if (!isEdit || (changePwd && f.password)) payload.password = f.password;

      const d = isEdit
        ? await api(`/users/${initial.id}`, { method: 'PUT', body: payload })
        : await api('/users', { method: 'POST', body: payload });
      if (d.token) setToken(d.token);
      notify(msg(d));
      onSaved?.();
      onClose();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={isEdit ? t('editUserTitle') : t('createUserTitle')} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>{t('nameAr')}
          <input required dir="rtl" value={f.full_name_ar} onChange={set('full_name_ar')} placeholder={t('userFullNamePlaceholder')} />
        </label>
        <label>{t('nameEn')}
          <input dir="ltr" value={f.full_name_en} onChange={set('full_name_en')} />
        </label>

        <div className="grid-2">
          <label>{t('username')}
            <input
              required
              dir="ltr"
              value={f.username}
              onChange={set('username')}
              placeholder="ahmed10"
              autoComplete="off"
            />
          </label>
          <label>{t('userRoleLabel')}
            <select value={f.role} onChange={set('role')}>
              {ROLES.map((r) => (
                <option key={r} value={r}>{t(`role_${r}`)}</option>
              ))}
            </select>
          </label>
        </div>

        <label>{t('userTeamLabel')}
          <select value={f.team_id} onChange={set('team_id')}>
            <option value="">{t('noTeamAssigned')}</option>
            {teams.map((tm) => (
              <option key={tm.id} value={tm.id}>{L(tm, 'name')}</option>
            ))}
          </select>
        </label>

        {isEdit && !changePwd ? (
          <button
            type="button"
            className="btn sm"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setChangePwd(true)}
          >
            <KeyRound size={14} /> {t('newPasswordOptional')}
          </button>
        ) : (
          <label>
            <span>{isEdit ? t('newPasswordOptional') : t('password')}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                required={!isEdit}
                dir="ltr"
                name="tawasa_new_pwd"
                type={showPwd ? 'text' : 'password'}
                minLength={4}
                style={{ flex: 1 }}
                value={f.password}
                onChange={set('password')}
                placeholder={isEdit ? t('leaveBlankKeepPwd') : '••••••'}
                autoComplete="off"
              />
              <button type="button" className="icon-btn" onClick={() => setShowPwd((s) => !s)} title={t('togglePassword')}>
                {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setShowPwd(true);
                  setF({ ...f, password: generatePassword() });
                }}
                title={t('generatePwd')}
              >
                <Sparkles size={14} /> {t('generatePwd')}
              </button>
            </div>
          </label>
        )}

        {error && <div className="alert alert-danger">{error}</div>}
        <div className="btn-row">
          <button className="btn btn-primary" disabled={busy}>{t('save')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function UsersManager() {
  const { t, L, user, teams, msg, notify } = useApp();
  const [users, setUsers] = useState([]);
  const [modal, setModal] = useState(null); // null | { mode: 'create' | 'edit', target?: user }

  const teamById = Object.fromEntries(teams.map((x) => [x.id, x]));

  const load = useCallback(async () => {
    const d = await api('/users');
    setUsers(d.users);
  }, []);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const removeUser = async (u) => {
    if (!window.confirm(`${t('confirmDeleteUser')}\n${L(u, 'full_name')} (@${u.username})`)) return;
    try {
      const d = await api(`/users/${u.id}`, { method: 'DELETE' });
      notify(msg(d));
      load().catch(() => {});
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    }
  };

  return (
    <div className="stack">
      <section className="card">
        <div className="section-head">
          <div>
            <h3 className="section-title"><UserCog size={18} /> {t('usersManagement')} ({users.length})</h3>
            <small className="muted">{t('usersManagementHint')}</small>
          </div>
          <button className="btn btn-primary" onClick={() => setModal({ mode: 'create' })}>
            <UserPlus size={16} /> {t('createUserBtn')}
          </button>
        </div>

        <ul className="player-list">
          {users.map((u) => {
            const tm = u.team_id ? teamById[u.team_id] : null;
            const isSelf = u.id === user?.id;
            return (
              <li key={u.id} className="player-row">
                <UserAvatar user={u} size={40} />
                <div className="player-info">
                  <strong>
                    {L(u, 'full_name')}{' '}
                    <span className={`badge ${u.role === 'admin' ? 'badge-live' : u.role === 'coach' ? 'badge-logo' : ''}`}>
                      {t(`role_${u.role}`)}
                    </span>
                  </strong>
                  <small className="muted">
                    <span dir="ltr">@{u.username}</span>
                    {tm
                      ? ` · ${L(tm, 'name')}`
                      : u.role !== 'admin' && !u.has_chosen_team
                        ? ` · ${t('awaitingFirstLoginChoice')}`
                        : ''}
                  </small>
                </div>
                <div className="row-actions">
                  <button
                    className="icon-btn"
                    title={t('editUserTitle')}
                    onClick={() => setModal({ mode: 'edit', target: u })}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    className="icon-btn danger"
                    disabled={isSelf}
                    title={t('removePlayer')}
                    onClick={() => removeUser(u)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {modal && (
        <UserFormModal
          initial={modal.mode === 'edit' ? modal.target : null}
          teams={teams}
          onClose={() => setModal(null)}
          onSaved={load}
        />
      )}
    </div>
  );
}
