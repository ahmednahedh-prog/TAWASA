import React, { useEffect, useState } from 'react';
import { Trophy, Megaphone, CalendarDays, CalendarPlus, Bell, Users, UserCog, Lock, History, Shirt, BarChart3, FileText, ChevronLeft, ChevronRight, Trash2, Pencil, MessagesSquare, Dices, CheckSquare, Download } from 'lucide-react';
import { useApp } from './context.jsx';
import { api, apiUrl, getToken, isNativeApp, getApiOrigin, setApiOrigin } from './api.js';
import { TeamLogo, CapacityBar, MatchCard, formatDate } from './components.jsx';
import { EditTeamModal } from './TeamProfile.jsx';
import { CreateMatchModal, DeleteMatchModal, BroadcastModal, AttendanceBox, AttendanceList, useLiveKey } from './MatchPlanning.jsx';
import { VenueMapPreview } from './VenueMap.jsx';
import { PitchFormation, CompleteMatchModal, LeaderboardSection, WhatsAppButton } from './MatchExtras.jsx';

function useData(path, deps = []) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    api(path).then((d) => alive && setData(d)).catch(() => alive && setData({}));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  return data;
}

export function AnnouncementItem({ a, onDelete }) {
  const { t, L, lang } = useApp();
  return (
    <article className="announcement">
      {a.team ? <TeamLogo team={a.team} size={40} /> : <span className="ann-icon"><Megaphone size={20} /></span>}
      <div className="grow">
        <h4>{L(a, 'title')}</h4>
        <p>{L(a, 'body')}</p>
        <small className="muted">{L(a, 'author_name')} · {formatDate(a.created_at.replace(' ', 'T') + 'Z', lang)}</small>
      </div>
      {onDelete && (
        <button
          type="button"
          className="icon-btn danger"
          style={{ alignSelf: 'flex-start' }}
          title={t('deleteNotification')}
          aria-label={t('deleteNotification')}
          onClick={() => onDelete(a)}
        >
          <Trash2 size={15} />
        </button>
      )}
    </article>
  );
}

export function Dashboard({ go }) {
  const { t, L, teams, user, isAdmin, unreadCount, chatUnreadTotal, anyChatTyping, msg, notify, loadNotifications } = useApp();
  const liveKey = useLiveKey();
  const [bump, setBump] = useState(0);
  const [creating, setCreating] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const m = useData('/matches', [teams, user, liveKey, bump]);
  const a = useData('/announcements', [teams, liveKey, bump]);
  const matches = m?.matches || [];
  const upcoming = [...matches].filter((x) => x.status === 'upcoming').sort((x, y) => x.match_date.localeCompare(y.match_date));
  const last = matches.find((x) => x.status === 'completed');

  const arabicUserName = String(user?.full_name_ar || user?.username || '').replace(
    /\s*\((مدير النظام|مدرب|لاعب)\)\s*$/,
    ''
  );

  return (
    <div className="stack">
      <section className="stadium-banner">
        <img src="/images/stadium-hero.jpg" alt="" className="stadium-banner-img" />
        <div className="stadium-banner-overlay">
          <span className="hero-pill">🏆 {t('appName')}</span>
          <h2>{t('welcomeGreeting')} {arabicUserName} 👋</h2>
          <p>{t('heroSubline')}</p>
        </div>
      </section>

      {isAdmin && (
        <section className="card admin-action-card">
          <div>
            <h3><Megaphone size={18} /> {t('adminPanelTitle')}</h3>
            <p className="muted small">{t('createMatchDesc')}</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              <CalendarPlus size={16} /> {t('createMatch')}
            </button>
            <button className="btn" onClick={() => setBroadcasting(true)}>
              <Megaphone size={16} /> {t('sendBroadcast')}
            </button>
            <button className="btn" onClick={() => go('users')}>
              <UserCog size={16} /> {t('usersManagement')}
            </button>
            <button
              className="btn"
              onClick={async () => {
                try {
                  const res = await fetch(apiUrl('/admin/backup'), {
                    headers: { Authorization: `Bearer ${getToken()}` }
                  });
                  if (!res.ok) throw new Error('Backup failed');
                  const blob = await res.blob();
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(blob);
                  a.download = `tawasa-backup-${new Date().toISOString().slice(0, 10)}.db`;
                  a.click();
                  URL.revokeObjectURL(a.href);
                } catch {
                  notify(t('backupError'), 'error');
                }
              }}
            >
              <Download size={16} /> {t('downloadBackup')}
            </button>
          </div>
        </section>
      )}

      {unreadCount > 0 && (
        <button className="card notif-banner" onClick={() => go('notifications')}>
          <Bell size={20} />
          <span className="grow">{t('unreadAlertsBanner')} ({unreadCount})</span>
          <span className="badge badge-live">{t('viewNotifications')}</span>
        </button>
      )}

      {(chatUnreadTotal > 0 || anyChatTyping) && (
        <button className="card chat-active-banner" onClick={() => go('chat')}>
          <MessagesSquare size={20} />
          <div className="grow">
            <strong>{t('chatActiveBanner')}</strong>
            <div className="small">
              {anyChatTyping
                ? t('someoneTypingInChat')
                : `${chatUnreadTotal} ${t('newChatMessagesCount')}`}
            </div>
          </div>
          {chatUnreadTotal > 0 && <span className="unread">{chatUnreadTotal}</span>}
          <span className="badge badge-live">{t('openChatNow')}</span>
        </button>
      )}

      <section className="team-grid">
        {teams.map((team) => (
          <button key={team.id} className="card team-card" onClick={() => go('team', team.id)} style={{ '--team': team.primary_color }}>
            <TeamLogo team={team} size={64} />
            <h3>{L(team, 'name')}</h3>
            <CapacityBar team={team} />
          </button>
        ))}
      </section>

      {upcoming.length > 0 && (
        <>
          <h3 className="section-title"><CalendarDays size={18} /> {t('nextMatch')}</h3>
          {upcoming.slice(0, 2).map((x) => (
            <MatchCard
              key={x.id}
              match={x}
              onOpen={(id) => go('match', id)}
              onDelete={isAdmin ? setDeleting : undefined}
              footer={<AttendanceBox match={x} compact onChanged={() => setBump((k) => k + 1)} />}
            />
          ))}
        </>
      )}

      {last && (<><h3 className="section-title"><Trophy size={18} /> {t('latestResult')}</h3><MatchCard match={last} onOpen={(id) => go('match', id)} onDelete={isAdmin ? setDeleting : undefined} /></>)}
      <LeaderboardSection refreshKey={liveKey + bump} />
      <h3 className="section-title"><Megaphone size={18} /> {t('announcements')}</h3>
      <div className="card">
        {(a?.announcements || []).slice(0, 3).map((x) => (
          <AnnouncementItem
            key={x.id}
            a={x}
            onDelete={
              isAdmin
                ? async (item) => {
                    if (!window.confirm(`${t('confirmDeleteNotification')}\n${L(item, 'title')}`)) return;
                    try {
                      const d = await api(`/announcements/${item.id}`, { method: 'DELETE' });
                      notify(msg(d));
                      setBump((k) => k + 1);
                      loadNotifications().catch(() => {});
                    } catch (err) {
                      notify(msg(err.data) || err.message, 'error');
                    }
                  }
                : undefined
            }
          />
        ))}
      </div>

      {creating && (
        <CreateMatchModal
          onClose={() => setCreating(false)}
          onCreated={() => setBump((k) => k + 1)}
        />
      )}
      {broadcasting && (
        <BroadcastModal
          onClose={() => setBroadcasting(false)}
          onSent={() => setBump((k) => k + 1)}
        />
      )}
      {deleting && (
        <DeleteMatchModal
          match={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => setBump((k) => k + 1)}
        />
      )}
    </div>
  );
}

export function TeamsList({ go }) {
  const { t, L, teams, canManage, refreshTeams } = useApp();
  const [editingTeam, setEditingTeam] = useState(null);
  return (
    <div className="stack">
      {teams.map((team) => (
        <div
          key={team.id}
          className="card team-row clickable"
          role="button"
          tabIndex={0}
          onClick={() => go('team', team.id)}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && go('team', team.id)}
        >
          <TeamLogo team={team} size={64} />
          <div className="grow">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <h3>{L(team, 'name')}</h3>
              {canManage && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingTeam(team);
                  }}
                >
                  <Pencil size={14} /> {t('editTeamBtn')}
                </button>
              )}
            </div>
            <small className="muted">{t('coach')}: {L(team, 'coach_name')}</small>
            <CapacityBar team={team} />
          </div>
        </div>
      ))}
      {editingTeam && (
        <EditTeamModal
          team={editingTeam}
          onClose={() => setEditingTeam(null)}
          onSaved={refreshTeams}
        />
      )}
    </div>
  );
}

export function MatchesList({ go }) {
  const { t, teams, user, isAdmin } = useApp();
  const liveKey = useLiveKey();
  const [bump, setBump] = useState(0);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const d = useData('/matches', [teams, user, liveKey, bump]);
  return (
    <div className="stack">
      <section className="stadium-banner" style={{ minHeight: 130 }}>
        <img src="/images/match-arena.jpg" alt="" className="stadium-banner-img" />
        <div className="stadium-banner-overlay">
          <span className="hero-pill">⚽ {t('matches')}</span>
        </div>
      </section>

      {isAdmin && (
        <button className="btn btn-primary" onClick={() => setCreating(true)}>
          <CalendarPlus size={16} /> {t('createMatch')}
        </button>
      )}
      {(d?.matches || []).map((m) => (
        <MatchCard
          key={m.id}
          match={m}
          onOpen={(id) => go('match', id)}
          onDelete={isAdmin ? setDeleting : undefined}
          footer={m.status === 'upcoming' ? <AttendanceBox match={m} compact onChanged={() => setBump((k) => k + 1)} /> : null}
        />
      ))}
      {creating && <CreateMatchModal onClose={() => setCreating(false)} onCreated={() => setBump((k) => k + 1)} />}
      {deleting && <DeleteMatchModal match={deleting} onClose={() => setDeleting(null)} onDeleted={() => setBump((k) => k + 1)} />}
    </div>
  );
}

function StatRow({ label, home, away, pct }) {
  const total = home + away || 1;
  return (
    <div className="stat-row">
      <div className="stat-values"><strong>{home}{pct ? '%' : ''}</strong><span>{label}</span><strong>{away}{pct ? '%' : ''}</strong></div>
      <div className="stat-bar"><div className="home" style={{ width: `${(home / total) * 100}%` }} /><div className="away" style={{ width: `${(away / total) * 100}%` }} /></div>
    </div>
  );
}

function Lineup({ team, players }) {
  const { t, L } = useApp();
  return (
    <div className="lineup">
      <div className="lineup-head"><TeamLogo team={team} size={32} /><strong>{L(team, 'name')}</strong></div>
      <ul>
        {players.map((p) => (
          <li key={p.id}><span className="jersey sm" style={{ background: team.primary_color }}>{p.jersey_number}</span>{L(p, 'full_name')}<small className="muted">{t(p.position)}</small></li>
        ))}
      </ul>
    </div>
  );
}

export function MatchDetails({ matchId, go }) {
  const { t, L, lang, teams, user, isAdmin, canManage, msg, notify } = useApp();
  const liveKey = useLiveKey();
  const [bump, setBump] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const d = useData(`/matches/${matchId}`, [teams, user, liveKey, bump]);
  if (!d?.match) return <div className="loading" />;
  const { match, lineups, attendance_list } = d;
  const s = match.stats || {};
  const done = match.status === 'completed';
  const Back = lang === 'ar' ? ChevronRight : ChevronLeft;

  const triggerDraw = async () => {
    setDrawing(true);
    try {
      const res = await api(`/matches/${match.id}/draw`, { method: 'POST' });
      notify(msg(res));
      setBump((k) => k + 1);
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    } finally {
      setDrawing(false);
    }
  };

  return (
    <div className="stack">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-ghost" onClick={() => go('matches')}><Back size={16} /> {t('back')}</button>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <WhatsAppButton match={match} small />
          {isAdmin && (
            <button className="btn btn-danger sm" onClick={() => setDeleting(true)}>
              <Trash2 size={15} /> {t('deleteMatch')}
            </button>
          )}
        </div>
      </div>
      <section className="card match-hero">
        <img src="/images/match-arena.jpg" alt="" className="match-hero-bg" />
        <div className="match-hero-inner">
          <div className="muted small center">{formatDate(match.match_date, lang)} · {L(match, 'venue')}</div>
          <div className="match-row">
            <button className="match-team link" onClick={() => go('team', match.home_team.id)}><TeamLogo team={match.home_team} size={80} /><span>{L(match.home_team, 'name')}</span></button>
            <div className="match-score big">{done ? `${match.home_score} - ${match.away_score}` : t('vs')}</div>
            <button className="match-team link" onClick={() => go('team', match.away_team.id)}><TeamLogo team={match.away_team} size={80} /><span>{L(match.away_team, 'name')}</span></button>
          </div>
          <div className="center"><span className={`badge ${done ? '' : 'badge-live'}`}>{t(match.status)}</span></div>
        </div>
      </section>

      <VenueMapPreview match={match} />

      {!done && (
        <section className="card stack">
          <div className="section-head" style={{ marginBottom: 0 }}>
            <h3 className="section-title"><Users size={18} /> {t('attendance')}</h3>
            {canManage && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button className="btn sm" disabled={drawing} onClick={triggerDraw}>
                  <Dices size={14} /> {t('randomDrawBtn')}
                </button>
                <button className="btn btn-primary sm" onClick={() => setCompleting(true)}>
                  <CheckSquare size={14} /> {t('completeMatchBtn')}
                </button>
              </div>
            )}
          </div>
          <AttendanceBox match={match} onChanged={() => setBump((k) => k + 1)} />
          <PitchFormation match={match} attendanceList={attendance_list} />
          {user && <AttendanceList list={attendance_list} />}
        </section>
      )}

      <section className="card">
        <h3 className="section-title"><Shirt size={18} /> {t('lineup')}</h3>
        <div className="grid-2">
          <Lineup team={match.home_team} players={lineups.home} />
          <Lineup team={match.away_team} players={lineups.away} />
        </div>
      </section>

      {done && (
        <section className="card">
          <div className="stats-head"><TeamLogo team={match.home_team} size={28} /><h3 className="section-title"><BarChart3 size={18} /> {t('stats')}</h3><TeamLogo team={match.away_team} size={28} /></div>
          <StatRow label={t('possession')} home={s.possessionHome} away={s.possessionAway} pct />
          <StatRow label={t('shots')} home={s.shotsHome} away={s.shotsAway} />
          <StatRow label={t('shotsOnTarget')} home={s.shotsOnTargetHome} away={s.shotsOnTargetAway} />
          <StatRow label={t('corners')} home={s.cornersHome} away={s.cornersAway} />
          <StatRow label={t('fouls')} home={s.foulsHome} away={s.foulsAway} />
          <StatRow label={t('yellowCards')} home={s.yellowCardsHome} away={s.yellowCardsAway} />
          <div className="mvp"><Trophy size={16} /> {t('mvp')}: <strong>{lang === 'ar' ? s.mvpAr : s.mvpEn}</strong></div>
        </section>
      )}

      <section className="card">
        <div className="stats-head"><TeamLogo team={match.home_team} size={28} /><h3 className="section-title"><FileText size={18} /> {t('report')}</h3><TeamLogo team={match.away_team} size={28} /></div>
        <p>{L(match, 'report')}</p>
      </section>
      {deleting && <DeleteMatchModal match={match} onClose={() => setDeleting(false)} onDeleted={() => go('matches')} />}
      {completing && (
        <CompleteMatchModal
          match={match}
          lineups={lineups}
          onClose={() => setCompleting(false)}
          onCompleted={() => setBump((k) => k + 1)}
        />
      )}
    </div>
  );
}

export function Announcements() {
  const { t, L, teams, isAdmin, msg, notify, loadNotifications } = useApp();
  const liveKey = useLiveKey();
  const [bump, setBump] = useState(0);
  const [broadcasting, setBroadcasting] = useState(false);
  const d = useData('/announcements', [teams, liveKey, bump]);

  const removeAnnouncement = async (item) => {
    if (!window.confirm(`${t('confirmDeleteNotification')}\n${L(item, 'title')}`)) return;
    try {
      const res = await api(`/announcements/${item.id}`, { method: 'DELETE' });
      notify(msg(res));
      setBump((k) => k + 1);
      loadNotifications().catch(() => {});
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    }
  };

  return (
    <div className="stack">
      {isAdmin && (
        <button className="btn btn-primary" onClick={() => setBroadcasting(true)}>
          <Megaphone size={16} /> {t('sendBroadcast')}
        </button>
      )}
      <div className="card">
        {(d?.announcements || []).map((a) => (
          <AnnouncementItem key={a.id} a={a} onDelete={isAdmin ? removeAnnouncement : undefined} />
        ))}
      </div>
      {broadcasting && <BroadcastModal onClose={() => setBroadcasting(false)} onSent={() => setBump((k) => k + 1)} />}
    </div>
  );
}

export function AuditLog() {
  const { t, L, lang, teams, isAdmin } = useApp();
  const [filter, setFilter] = useState('');
  const d = useData(`/audit-logs${filter ? `?entity_type=${filter}` : ''}`, [teams]);
  const teamById = Object.fromEntries(teams.map((x) => [x.id, x]));
  const tabs = [
    ['', 'allEntries'],
    ['roster', 'rosterChanges'],
    ['logo', 'logoChanges'],
    ...(isAdmin ? [['users', 'usersAuditTab']] : [])
  ];
  return (
    <div className="stack">
      <div className="segmented">
        {tabs.map(([v, k]) => (
          <button key={k} className={filter === v ? 'active' : ''} onClick={() => setFilter(v)}>{t(k)}</button>
        ))}
      </div>
      <div className="card">
        {(d?.logs || []).map((l) => (
          <div key={l.id} className="audit-row">
            {l.team_id ? (
              <TeamLogo team={teamById[l.team_id]} size={32} />
            ) : (
              <span className="ann-icon sm"><UserCog size={16} /></span>
            )}
            <div className="grow">
              <div>
                <span className={`badge ${l.entity_type === 'logo' ? 'badge-logo' : l.entity_type === 'users' ? 'badge-live' : ''}`}>
                  {t(l.entity_type === 'logo' ? 'logoChanges' : l.entity_type === 'users' ? 'usersAuditTab' : 'rosterChanges')}
                </span>{' '}
                {L(l, 'details')}
              </div>
              <small className="muted"><History size={12} /> {formatDate(l.created_at.replace(' ', 'T') + 'Z', lang)} · {t('by')} {l.performed_by_name} ({t(`role_${l.performed_by_role}`)})</small>
            </div>
          </div>
        ))}
        {d?.logs?.length === 0 && <div className="muted center">{t('noData')}</div>}
      </div>
    </div>
  );
}

export function Login({ onDone }) {
  const { t, login, msg } = useApp();
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showServer, setShowServer] = useState(false);
  const [serverUrl, setServerUrl] = useState(() => getApiOrigin());
  const native = isNativeApp();
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      if (native) setApiOrigin(serverUrl);
      await login(u, p);
      onDone?.();
    } catch (x) {
      setErr(msg(x.data) || x.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="login-showcase card">
      <div className="login-visual">
        <img src="/images/login-pitch.jpg" alt="" />
        <div className="login-visual-overlay">
          <span className="hero-pill">⚽ {t('heroBadge')}</span>
        </div>
      </div>
      <form className="form login-body" onSubmit={submit}>
        <div className="center stack" style={{ gap: 6 }}>
          <span className="ann-icon gold-icon" style={{ margin: '0 auto' }}><Lock size={20} /></span>
          <h2>{t('login')}</h2>
          <p className="muted small">{t('membersOnlySubtitle')}</p>
        </div>
        <label>{t('username')}<input required dir="ltr" value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" /></label>
        <label>{t('password')}<input required dir="ltr" type="password" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" /></label>
        {native && (
          <div>
            <button type="button" className="btn btn-ghost sm" onClick={() => setShowServer((v) => !v)}>
              {t('serverSettingsBtn')}
            </button>
            {showServer && (
              <label style={{ marginTop: 6 }}>
                {t('serverUrlLabel')}
                <input dir="ltr" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder="http://192.168.1.10:4000" />
              </label>
            )}
          </div>
        )}
        {err && <div className="alert alert-danger">{err}</div>}
        <button className="btn btn-primary" disabled={busy}>{t('login')}</button>
        <p className="muted small center">{t('contactAdminNote')}</p>
      </form>
    </div>
  );
}
