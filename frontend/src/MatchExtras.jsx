import React, { useEffect, useState } from 'react';
import { Trophy, Share2, Dices, CheckSquare, Flame, Handshake, Shield } from 'lucide-react';
import { useApp } from './context.jsx';
import { api } from './api.js';
import { Modal, TeamLogo, UserAvatar, formatDate } from './components.jsx';

function cleanName(n) {
  return String(n || '').replace(/\s*\((مدير النظام|مدرب|لاعب)\)\s*$/, '');
}

export function openWhatsAppShare(match, L, lang) {
  const dateStr = formatDate(match.match_date, lang);
  const home = L(match.home_team, 'name');
  const away = L(match.away_team, 'name');
  const venue = L(match, 'venue');
  const attending = match.attendance?.attending ?? 0;
  const mapLine = match.map_url ? `\n📍 الموقع: ${match.map_url}` : '';
  const scoreLine = match.status === 'completed' ? `\n🏁 النتيجة: ${match.home_score} - ${match.away_score}` : `\n✅ المؤكدون حضورهم: ${attending}/12 (+ احتياطي اختياري)`;
  const text = `⚽ *${home} ضد ${away}*\n📅 ${dateStr}\n🏟️ ${venue}${mapLine}${scoreLine}`;
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
}

export function WhatsAppButton({ match, small = false }) {
  const { L, lang, t } = useApp();
  return (
    <button
      type="button"
      className={`btn ${small ? 'sm' : ''} btn-wa`}
      onClick={(e) => {
        e.stopPropagation();
        openWhatsAppShare(match, L, lang);
      }}
      title={t('shareWhatsApp')}
    >
      <Share2 size={14} /> {t('shareWhatsApp')}
    </button>
  );
}

function buildFormation(players) {
  const pool = [...players];
  const take = (predicate) => {
    const idx = pool.findIndex(predicate);
    if (idx === -1) return null;
    return pool.splice(idx, 1)[0];
  };

  // 1 GK + 5 Outfield (2 DEF, 2 MID, 1 FWD)
  let gk = take((p) => p.position === 'GK');
  const def1 = take((p) => p.position === 'DEF');
  const def2 = take((p) => p.position === 'DEF');
  const mid1 = take((p) => p.position === 'MID');
  const mid2 = take((p) => p.position === 'MID');
  const fwd = take((p) => p.position === 'FWD');

  // Fill any remaining empty outfield slots with leftover confirmed players
  const fillOutfield = (slot) => slot || take(() => true);
  const defs = [fillOutfield(def1), fillOutfield(def2)];
  const mids = [fillOutfield(mid1), fillOutfield(mid2)];
  const fwds = [fillOutfield(fwd)];

  // If GK is still empty and there's a leftover player, assign them as GK
  if (!gk && pool.length > 0) gk = pool.shift();

  return { gk, defs, mids, fwds, bench: pool };
}

function PitchNode({ player, label, away = false, isGk = false }) {
  const { L } = useApp();
  if (!player) {
    return (
      <div className={`pitch-node empty ${isGk ? 'gk-slot' : ''}`}>
        <span className="pitch-empty-circle">{isGk ? '🧤' : '+'}</span>
        <span className="pitch-name muted">{label}</span>
      </div>
    );
  }
  return (
    <div className={`pitch-node ${away ? 'away' : ''} ${isGk ? 'gk-slot' : ''}`}>
      <div className="pitch-avatar-wrap">
        <UserAvatar user={player} size={38} />
        {player.jersey_number ? (
          <span className={`pitch-jersey ${isGk ? 'gk' : away ? 'away' : ''}`}>
            #{player.jersey_number}
          </span>
        ) : null}
      </div>
      <span className="pitch-name">{cleanName(L(player, 'full_name'))}</span>
      <small className="pitch-pos">{label}</small>
    </div>
  );
}

function TacticalHalf({ team, players, away = false, reversed = false }) {
  const { t, L } = useApp();
  const f = buildFormation(players);
  const rows = [
    { key: 'gk', items: [{ p: f.gk, label: t('GK'), isGk: true }] },
    { key: 'def', items: f.defs.map((p) => ({ p, label: t('DEF') })) },
    { key: 'mid', items: f.mids.map((p) => ({ p, label: t('MID') })) },
    { key: 'fwd', items: f.fwds.map((p) => ({ p, label: t('FWD') })) }
  ];
  const orderedRows = reversed ? [...rows].reverse() : rows;

  return (
    <div className={`tactical-half ${away ? 'away' : ''} ${reversed ? 'reversed' : ''}`}>
      <div className="pitch-team-head" style={{ justifyContent: 'space-between' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <TeamLogo team={team} size={24} />
          <strong>{L(team, 'name')}</strong>
        </span>
        <span className="badge">{players.length}/6</span>
      </div>

      <div className="tactical-rows">
        {orderedRows.map((row) => (
          <div key={row.key} className={`tactical-row ${row.key === 'gk' ? 'goal-box' : ''}`}>
            {row.items.map((item, idx) => (
              <PitchNode
                key={item.p?.user_id || `${row.key}-${idx}`}
                player={item.p}
                label={item.label}
                away={away}
                isGk={item.isGk}
              />
            ))}
          </div>
        ))}
      </div>

      {f.bench.length > 0 && (
        <div className="pitch-bench">
          <small className="muted">{t('benchLabel')} ({f.bench.length}):</small>
          <div className="pitch-players" style={{ padding: '4px 0' }}>
            {f.bench.map((p) => (
              <PitchNode key={p.user_id} player={p} label={t(p.position || 'MID')} away={away} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function PitchFormation({ match, attendanceList }) {
  const { t, lang } = useApp();
  const draw = match.draw;
  const confirmed = (attendanceList || []).filter((r) => r.status === 'attending');

  // After random draw: display both teams facing each other in 1 GK + 5 formation
  if (draw && (draw.home?.length || draw.away?.length)) {
    return (
      <div className="stack">
        <div className="draw-banner">
          <Dices size={18} />
          <div className="grow">
            <strong>{t('randomDrawDone')}</strong>
            <small className="muted">
              {draw.automatic ? t('autoDrawnTag') : t('manualDrawnTag')} · {formatDate(draw.drawn_at, lang)}
            </small>
          </div>
          <span className="badge badge-live">{draw.total_players}</span>
        </div>

        <div className="pitch-board">
          <TacticalHalf team={match.home_team} players={draw.home || []} />
          <div className="pitch-midline"><span className="pitch-circle">VS</span></div>
          <TacticalHalf team={match.away_team} players={draw.away || []} away reversed />
        </div>
      </div>
    );
  }

  // Before draw: show ONLY confirmed attending players grouped by their team in 1 GK + 5 formation
  const homeConfirmed = confirmed.filter((p) => Number(p.team_id) === Number(match.home_team_id));
  const awayConfirmed = confirmed.filter((p) => Number(p.team_id) === Number(match.away_team_id));
  const unassigned = confirmed.filter(
    (p) => Number(p.team_id) !== Number(match.home_team_id) && Number(p.team_id) !== Number(match.away_team_id)
  );

  return (
    <div className="pitch-board">
      <div className="pitch-team-head" style={{ justifyContent: 'center', marginBottom: 8 }}>
        <Shield size={16} />
        <strong>{t('confirmedPitchTitle')} — ({t('pitchFormationLabel')}) · {confirmed.length}</strong>
      </div>

      {confirmed.length === 0 ? (
        <div className="muted small center" style={{ padding: '18px 8px' }}>
          {t('emptyPitchHint')}
        </div>
      ) : (
        <>
          <TacticalHalf team={match.home_team} players={homeConfirmed} />
          <div className="pitch-midline"><span className="pitch-circle">VS</span></div>
          <TacticalHalf team={match.away_team} players={awayConfirmed} away reversed />
          {unassigned.length > 0 && (
            <div className="pitch-bench" style={{ marginTop: 10 }}>
              <small className="muted">{t('unassignedConfirmed')} ({unassigned.length}):</small>
              <div className="pitch-players">
                {unassigned.map((p) => (
                  <PitchNode key={p.user_id} player={p} label={t(p.position || 'MID')} />
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <small className="muted center" style={{ display: 'block', marginTop: 10 }}>
        {t('autoDrawExplain')}
      </small>
    </div>
  );
}

export function CompleteMatchModal({ match, lineups, onClose, onCompleted }) {
  const { t, L, msg, notify } = useApp();
  const [homeScore, setHomeScore] = useState(0);
  const [awayScore, setAwayScore] = useState(0);
  const [mvpAr, setMvpAr] = useState('');
  const [reportAr, setReportAr] = useState('');
  const [possHome, setPossHome] = useState(50);
  const [scorerGoals, setScorerGoals] = useState({});
  const [scorerAssists, setScorerAssists] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const allPlayers = [...(lineups?.home || []), ...(lineups?.away || [])];

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const scorers = allPlayers
        .map((p) => ({
          player_id: p.id,
          goals: Number(scorerGoals[p.id] || 0),
          assists: Number(scorerAssists[p.id] || 0)
        }))
        .filter((s) => s.goals > 0 || s.assists > 0);

      const d = await api(`/matches/${match.id}/complete`, {
        method: 'POST',
        body: {
          home_score: Number(homeScore),
          away_score: Number(awayScore),
          mvp_ar: mvpAr,
          report_ar: reportAr,
          stats: {
            possessionHome: Number(possHome),
            possessionAway: Math.max(0, 100 - Number(possHome))
          },
          scorers
        }
      });
      notify(msg(d));
      onCompleted?.();
      onClose();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('completeMatchTitle')} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="grid-2">
          <label>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <TeamLogo team={match.home_team} size={20} /> {L(match.home_team, 'name')}
            </span>
            <input required type="number" min="0" value={homeScore} onChange={(e) => setHomeScore(e.target.value)} />
          </label>
          <label>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <TeamLogo team={match.away_team} size={20} /> {L(match.away_team, 'name')}
            </span>
            <input required type="number" min="0" value={awayScore} onChange={(e) => setAwayScore(e.target.value)} />
          </label>
        </div>

        <div className="grid-2">
          <label>{t('mvp')}
            <input value={mvpAr} onChange={(e) => setMvpAr(e.target.value)} placeholder={t('mvpPlaceholder')} dir="auto" />
          </label>
          <label>{t('possession')} ({L(match.home_team, 'name')} %)
            <input type="number" min="0" max="100" value={possHome} onChange={(e) => setPossHome(e.target.value)} />
          </label>
        </div>

        {allPlayers.length > 0 && (
          <div>
            <small className="muted" style={{ display: 'block', marginBottom: 6 }}>{t('recordScorersHint')}</small>
            <div className="scorers-box">
              {allPlayers.map((p) => (
                <div key={p.id} className="scorer-row">
                  <span className="grow small">#{p.jersey_number} {L(p, 'full_name')}</span>
                  <input
                    type="number"
                    min="0"
                    placeholder="⚽"
                    title={t('goals')}
                    value={scorerGoals[p.id] || ''}
                    onChange={(e) => setScorerGoals({ ...scorerGoals, [p.id]: e.target.value })}
                  />
                  <input
                    type="number"
                    min="0"
                    placeholder="🎯"
                    title={t('assists')}
                    value={scorerAssists[p.id] || ''}
                    onChange={(e) => setScorerAssists({ ...scorerAssists, [p.id]: e.target.value })}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        <label>{t('report')}
          <textarea rows={3} value={reportAr} onChange={(e) => setReportAr(e.target.value)} dir="auto" />
        </label>

        {error && <div className="alert alert-danger">{error}</div>}
        <div className="btn-row">
          <button className="btn btn-primary" disabled={busy}><CheckSquare size={16} /> {t('saveMatchResult')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function LeaderboardSection({ refreshKey = 0 }) {
  const { t, L } = useApp();
  const [data, setData] = useState(null);

  useEffect(() => {
    api('/stats/leaderboard').then(setData).catch(() => {});
  }, [refreshKey]);

  if (!data?.standings?.length) return null;

  return (
    <div className="stack">
      <h3 className="section-title"><Trophy size={18} /> {t('standingsTitle')}</h3>
      <div className="card standings-card">
        <div className="standings-head muted small">
          <span className="grow">{t('teams')}</span>
          <span>{t('stPlayed')}</span>
          <span>{t('stWins')}</span>
          <span>{t('stDraws')}</span>
          <span>{t('stLosses')}</span>
          <span>{t('stGD')}</span>
          <strong>{t('stPts')}</strong>
        </div>
        {data.standings.map((row) => (
          <div key={row.team.id} className="standings-row">
            <span className="grow" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <TeamLogo team={row.team} size={28} />
              <strong>{L(row.team, 'name')}</strong>
            </span>
            <span>{row.played}</span>
            <span>{row.wins}</span>
            <span>{row.draws}</span>
            <span>{row.losses}</span>
            <span dir="ltr">{row.gd >= 0 ? `+${row.gd}` : row.gd}</span>
            <strong className="pts-pill">{row.points}</strong>
          </div>
        ))}
      </div>

      <div className="grid-2">
        <div className="card">
          <h4 className="section-title" style={{ marginBottom: 8 }}><Flame size={16} style={{ color: 'var(--gold)' }} /> {t('topScorers')}</h4>
          <ul className="mini-leaders">
            {(data.top_scorers || []).slice(0, 5).map((p, idx) => (
              <li key={p.id}>
                <span className="leader-rank">{idx + 1}</span>
                <TeamLogo team={p.team} size={20} />
                <span className="grow ellipsis small">{L(p, 'full_name')}</span>
                <strong className="leader-val">⚽ {p.goals}</strong>
              </li>
            ))}
          </ul>
        </div>
        <div className="card">
          <h4 className="section-title" style={{ marginBottom: 8 }}><Handshake size={16} style={{ color: '#4ade80' }} /> {t('topAssists')}</h4>
          <ul className="mini-leaders">
            {(data.top_assists || []).slice(0, 5).map((p, idx) => (
              <li key={p.id}>
                <span className="leader-rank">{idx + 1}</span>
                <TeamLogo team={p.team} size={20} />
                <span className="grow ellipsis small">{L(p, 'full_name')}</span>
                <strong className="leader-val">🎯 {p.assists}</strong>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
