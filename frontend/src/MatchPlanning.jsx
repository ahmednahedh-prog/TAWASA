import React, { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, CalendarPlus, Bell, CheckCheck, Users, Trash2, Megaphone, Send, Dices, Trophy } from 'lucide-react';
import { useApp } from './context.jsx';
import { api } from './api.js';
import { Modal, TeamLogo, formatDate } from './components.jsx';
import { VenueMapPicker } from './VenueMap.jsx';

// Bumps a counter whenever the server pushes attendance/notification events -> used to refetch data
export function useLiveKey() {
  const { subscribe } = useApp();
  const [key, setKey] = useState(0);
  useEffect(() => subscribe((type) => {
    if (['attendance', 'notification', 'match_deleted', 'announcement', 'notification_deleted', 'match_draw'].includes(type)) setKey((k) => k + 1);
  }), [subscribe]);
  return key;
}

export function CreateMatchModal({ onClose, onCreated }) {
  const { t, L, msg, notify, teams } = useApp();
  const defaultDate = new Date(Date.now() + 2 * 86400000);
  defaultDate.setHours(21, 0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  const localIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const [f, setF] = useState({
    home_team_id: teams[0]?.id || '',
    away_team_id: teams[1]?.id || '',
    match_date: localIso(defaultDate),
    venue_ar: '',
    venue_lat: null,
    venue_lng: null,
    venue_map_url: '',
    notes_ar: ''
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      // Send as absolute time so the server validates "future" correctly regardless of timezone
      const body = { ...f, match_date: f.match_date };
      const d = await api('/matches', { method: 'POST', body });
      notify(msg(d));
      onCreated?.(d.match);
      onClose();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('createMatch')} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="grid-2">
          <label>{t('homeTeam')}
            <select value={f.home_team_id} onChange={set('home_team_id')}>
              {teams.map((x) => <option key={x.id} value={x.id}>{L(x, 'name')}</option>)}
            </select>
          </label>
          <label>{t('awayTeam')}
            <select value={f.away_team_id} onChange={set('away_team_id')}>
              {teams.map((x) => <option key={x.id} value={x.id}>{L(x, 'name')}</option>)}
            </select>
          </label>
        </div>
        <label>{t('matchDateTime')}<input required type="datetime-local" value={f.match_date} min={localIso(new Date())} onChange={set('match_date')} /></label>
        <label>{t('venueAr')}<input required dir="auto" value={f.venue_ar} onChange={set('venue_ar')} placeholder="ملعب الواحة السباعي" /></label>
        <VenueMapPicker
          lat={f.venue_lat}
          lng={f.venue_lng}
          mapUrl={f.venue_map_url}
          onChange={(patch) => setF((prev) => ({ ...prev, ...patch }))}
        />
        <label>{t('matchNotes')}<input value={f.notes_ar} onChange={set('notes_ar')} dir="auto" /></label>
        <div className="alert alert-info"><Bell size={16} /> {t('notifyAllHint')}</div>
        {error && <div className="alert alert-danger">{error}</div>}
        <div className="btn-row">
          <button className="btn btn-primary" disabled={busy}><CalendarPlus size={16} /> {t('createAndNotify')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function BroadcastModal({ onClose, onSent }) {
  const { t, L, lang, msg, notify, teams } = useApp();
  const [teamId, setTeamId] = useState('');
  const [titleAr, setTitleAr] = useState('');
  const [bodyAr, setBodyAr] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const applyWinTemplate = (team) => {
    setTeamId(String(team.id));
    if (lang === 'ar') {
      setTitleAr(`نتيجة مباراة اليوم — ${team.name_ar}`);
      setBodyAr(`فاز ${team.name_ar} اليوم بنتيجة `);
    } else {
      setTitleAr(`Today's Match Result — ${team.name_en}`);
      setBodyAr(`${team.name_en} won today with a score of `);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const d = await api('/notifications/broadcast', {
        method: 'POST',
        body: {
          team_id: teamId ? Number(teamId) : null,
          title_ar: titleAr,
          body_ar: bodyAr
        }
      });
      notify(msg(d));
      onSent?.();
      onClose();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('broadcastModalTitle')} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="muted small">
          {t('quickTemplates')}{' '}
          {teams.map((tm) => (
            <button
              type="button"
              key={tm.id}
              className="chip"
              onClick={() => applyWinTemplate(tm)}
            >
              {t('winTemplateBtn')} {L(tm, 'name')}
            </button>
          ))}
        </div>

        <label>{t('broadcastTeamLabel')}
          <select value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            <option value="">{t('allTeamsGeneral')}</option>
            {teams.map((tm) => (
              <option key={tm.id} value={tm.id}>{L(tm, 'name')}</option>
            ))}
          </select>
        </label>

        <label>{t('notifTitleLabel')}
          <input
            required
            maxLength={200}
            value={titleAr}
            onChange={(e) => setTitleAr(e.target.value)}
            placeholder={t('notifTitlePlaceholder')}
            dir="auto"
          />
        </label>

        <label>{t('notifBodyLabel')}
          <textarea
            required
            rows={4}
            maxLength={1000}
            value={bodyAr}
            onChange={(e) => setBodyAr(e.target.value)}
            placeholder={t('notifBodyPlaceholder')}
            dir="auto"
          />
        </label>

        <div className="alert alert-info"><Megaphone size={16} /> {t('broadcastHint')}</div>
        {error && <div className="alert alert-danger">{error}</div>}
        <div className="btn-row">
          <button className="btn btn-primary" disabled={busy}>
            <Send size={16} /> {t('sendBroadcastBtn')}
          </button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function DeleteMatchModal({ match, onClose, onDeleted }) {
  const { t, L, msg, notify } = useApp();
  const [reason, setReason] = useState('postponed');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const d = await api(`/matches/${match.id}`, { method: 'DELETE', body: { reason, note } });
      notify(msg(d));
      onDeleted?.(match.id);
      onClose();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('deleteMatchTitle')} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="center" style={{ fontWeight: 700 }}>
          {L(match.home_team, 'name')} {t('vs')} {L(match.away_team, 'name')}
        </div>
        <label>{t('deleteReasonLabel')}
          <select value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="postponed">{t('reasonPostponed')}</option>
            <option value="cancelled">{t('reasonCancelled')}</option>
          </select>
        </label>
        <label>{t('deleteReasonNote')}
          <input value={note} onChange={(e) => setNote(e.target.value)} dir="auto" />
        </label>
        <div className="alert alert-warning"><Bell size={16} /> {t('deleteMatchHint')}</div>
        {error && <div className="alert alert-danger">{error}</div>}
        <div className="btn-row">
          <button className="btn btn-danger" disabled={busy}><Trash2 size={16} /> {t('confirmDeleteMatch')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function AttendanceBox({ match, onChanged, compact = false }) {
  const { t, user, msg, notify } = useApp();
  const [att, setAtt] = useState(match.attendance);
  const [busy, setBusy] = useState(false);
  useEffect(() => setAtt(match.attendance), [match.attendance]);
  if (!att || match.status !== 'upcoming') return null;

  const respond = async (status) => {
    setBusy(true);
    try {
      const d = await api(`/matches/${match.id}/attendance`, { method: 'PUT', body: { status } });
      setAtt(d.attendance);
      notify(msg(d));
      onChanged?.();
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`attendance ${compact ? 'compact' : ''}`} onClick={(e) => e.stopPropagation()}>
      <div className="att-counts">
        <span className="att-yes"><CheckCircle2 size={14} /> {att.attending} {t('attendingCount')}</span>
        <span className="att-no"><XCircle size={14} /> {att.not_attending} {t('notAttendingCount')}</span>
        <span className="muted"><Users size={14} /> {att.no_response} {t('noResponse')}</span>
      </div>
      {user ? (
        <>
          {!compact && <div className="att-question">{att.my_status ? t('yourResponse') : t('willYouAttend')}</div>}
          <div className="att-buttons">
            <button type="button" disabled={busy} className={`btn att-btn yes ${att.my_status === 'attending' ? 'selected' : ''}`} onClick={() => respond('attending')}>
              <CheckCircle2 size={16} /> {t('attend')}
            </button>
            <button type="button" disabled={busy} className={`btn att-btn no ${att.my_status === 'not_attending' ? 'selected' : ''}`} onClick={() => respond('not_attending')}>
              <XCircle size={16} /> {t('notAttend')}
            </button>
          </div>
        </>
      ) : (
        <small className="muted">{t('loginToRsvp')}</small>
      )}
    </div>
  );
}

export function AttendanceList({ list }) {
  const { t, L, teams } = useApp();
  const teamById = Object.fromEntries(teams.map((x) => [x.id, x]));
  if (!list?.length) return <div className="muted small">{t('noResponsesYet')}</div>;
  const groups = [['attending', list.filter((x) => x.status === 'attending')], ['not_attending', list.filter((x) => x.status === 'not_attending')]];
  return (
    <div className="grid-2">
      {groups.map(([status, rows]) => (
        <div key={status} className="lineup">
          <div className={`lineup-head ${status === 'attending' ? 'att-yes' : 'att-no'}`}>
            {status === 'attending' ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
            <strong>{t(status === 'attending' ? 'attendingCount' : 'notAttendingCount')} ({rows.length})</strong>
          </div>
          <ul>
            {rows.map((r) => (
              <li key={r.user_id}>
                <TeamLogo team={teamById[r.team_id]} size={22} />
                {L(r, 'full_name')}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function NotificationsView({ go }) {
  const { t, L, lang, user, isAdmin, teams, notifications, markRead, markAllRead, unreadCount, loadNotifications, msg, notify } = useApp();
  const [broadcasting, setBroadcasting] = useState(false);
  const teamById = Object.fromEntries(teams.map((x) => [x.id, x]));
  useEffect(() => { if (user) loadNotifications().catch(() => {}); }, [user, loadNotifications]);
  if (!user) return <div className="card center">{t('loginToRsvp')}</div>;

  const removeNotification = async (e, n) => {
    e.stopPropagation();
    if (!window.confirm(`${t('confirmDeleteNotification')}\n${L(n, 'title')}`)) return;
    try {
      const d = await api(`/notifications/${n.id}`, { method: 'DELETE' });
      notify(msg(d));
      loadNotifications().catch(() => {});
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    }
  };

  return (
    <div className="stack">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {isAdmin && (
          <button className="btn btn-primary" onClick={() => setBroadcasting(true)}>
            <Megaphone size={16} /> {t('sendBroadcast')}
          </button>
        )}
        {unreadCount > 0 && (
          <button className="btn btn-ghost" onClick={markAllRead}><CheckCheck size={16} /> {t('markAllRead')}</button>
        )}
      </div>
      <div className="card">
        {notifications.map((n) => {
          const openNotif = () => {
            markRead(n.id);
            if (n.match_id) go('match', n.match_id);
            else if (n.type === 'admin_broadcast') go('announcements');
          };
          return (
            <div
              key={n.id}
              role="button"
              tabIndex={0}
              className={`notif-row clickable ${n.read_at ? '' : 'unread-row'}`}
              onClick={openNotif}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && openNotif()}
            >
              {n.team_id && teamById[n.team_id] ? (
                <TeamLogo team={teamById[n.team_id]} size={40} />
              ) : (
                <span className="ann-icon">
                  {n.type === 'match_created' ? (
                    <CalendarPlus size={20} />
                  ) : n.type === 'match_reminder' ? (
                    <Bell size={20} style={{ color: 'var(--gold)' }} />
                  ) : n.type === 'match_draw' ? (
                    <Dices size={20} style={{ color: '#4ade80' }} />
                  ) : n.type === 'match_completed' ? (
                    <Trophy size={20} style={{ color: 'var(--gold)' }} />
                  ) : n.type === 'admin_broadcast' ? (
                    <Megaphone size={20} />
                  ) : (
                    <XCircle size={20} className="att-no" />
                  )}
                </span>
              )}
              <div className="grow">
                <strong>{L(n, 'title')}</strong>
                <p className="small">{L(n, 'body')}</p>
                <small className="muted">{formatDate(n.created_at.replace(' ', 'T') + 'Z', lang)}</small>
              </div>
              {!n.read_at && <span className="dot" />}
              {isAdmin && (
                <button
                  type="button"
                  className="icon-btn danger"
                  title={t('deleteNotification')}
                  aria-label={t('deleteNotification')}
                  onClick={(e) => removeNotification(e, n)}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          );
        })}
        {notifications.length === 0 && <div className="muted center">{t('noNotifications')}</div>}
      </div>
      {broadcasting && (
        <BroadcastModal
          onClose={() => setBroadcasting(false)}
          onSent={() => loadNotifications().catch(() => {})}
        />
      )}
    </div>
  );
}
