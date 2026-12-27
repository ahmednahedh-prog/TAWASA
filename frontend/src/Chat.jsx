import React, { useEffect, useRef, useState } from 'react';
import { Send, Trash2, MessagesSquare, Globe2, Camera, ImagePlus, Reply, Pencil, X, Volume2, VolumeX } from 'lucide-react';
import { useApp } from './context.jsx';
import { api, resolveAssetUrl } from './api.js';
import { TeamLogo, UserAvatar, ProfileAvatarModal } from './components.jsx';

const GENERAL_ROOM = 'general';
const REACTIONS = ['👍', '❤️', '⚽', '🔥', '😂'];

const timeOf = (iso, lang) =>
  new Date(iso.replace(' ', 'T') + 'Z').toLocaleTimeString(lang === 'ar' ? 'ar-SA' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit'
  });

function cleanName(name) {
  return String(name || '').replace(/\s*\((مدير النظام|مدرب|لاعب)\)\s*$/, '');
}

function playChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.22);
  } catch {
    // ignore audio block
  }
}

export default function Chat({ go }) {
  const {
    t, L, lang, user, msg, notify, teams, subscribe, live,
    clearChatUnread, typingByRoom, setActiveChatRoom, setPendingChatRoom
  } = useApp();
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [replyTo, setReplyTo] = useState(null);
  const [editingMsg, setEditingMsg] = useState(null);
  const [reactOpenId, setReactOpenId] = useState(null);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('tawasa_chat_sound') !== '0');
  const [sending, setSending] = useState(false);
  const [editingPhoto, setEditingPhoto] = useState(false);
  const listRef = useRef(null);
  const imgRef = useRef(null);
  const lastTypingSentRef = useRef(0);
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;

  const teamById = Object.fromEntries(teams.map((x) => [x.id, x]));

  useEffect(() => () => imagePreview && URL.revokeObjectURL(imagePreview), [imagePreview]);

  useEffect(() => {
    setPendingChatRoom(null);
    setActiveChatRoom(GENERAL_ROOM);
    clearChatUnread(GENERAL_ROOM);
    api(`/chat/rooms/${GENERAL_ROOM}/messages`)
      .then((d) => setMessages(d.messages))
      .catch(() => {});
    return () => setActiveChatRoom(null);
  }, [setActiveChatRoom, clearChatUnread, setPendingChatRoom]);

  useEffect(() => {
    if (!user) return undefined;
    return subscribe((type, m) => {
      if (type === 'message' && m.room === GENERAL_ROOM) {
        setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
        if (m.user.id !== user.id && soundRef.current) playChime();
      } else if (type === 'message_updated' && m.room === GENERAL_ROOM) {
        setMessages((prev) => prev.map((x) => (x.id === m.id ? m : x)));
      } else if (type === 'deleted' && m.room === GENERAL_ROOM) {
        setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, deleted: true, body: '', image_url: null } : x)));
      }
    });
  }, [user, subscribe]);

  const currentTypers = typingByRoom[GENERAL_ROOM] || [];

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, currentTypers.length]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    localStorage.setItem('tawasa_chat_sound', next ? '1' : '0');
  };

  const handleInputChange = (e) => {
    const val = e.target.value;
    setText(val);
    if (val.trim() && !editingMsg) {
      const now = Date.now();
      if (now - lastTypingSentRef.current > 2200) {
        lastTypingSentRef.current = now;
        api(`/chat/rooms/${GENERAL_ROOM}/typing`, { method: 'POST' }).catch(() => {});
      }
    }
  };

  const pickImage = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 4 * 1024 * 1024) {
      notify('حجم الصورة يجب ألا يتجاوز 4 ميجابايت.', 'error');
      return;
    }
    setImageFile(f);
    setImagePreview(URL.createObjectURL(f));
  };

  const clearImage = () => {
    setImageFile(null);
    setImagePreview(null);
    if (imgRef.current) imgRef.current.value = '';
  };

  const send = async (e) => {
    e.preventDefault();
    const body = text.trim();
    if ((!body && !imageFile) || sending) return;
    setSending(true);
    lastTypingSentRef.current = 0;
    try {
      if (editingMsg) {
        const d = await api(`/chat/messages/${editingMsg.id}`, { method: 'PUT', body: { body } });
        setMessages((prev) => prev.map((x) => (x.id === d.message.id ? d.message : x)));
        setEditingMsg(null);
        setText('');
      } else if (imageFile) {
        const fd = new FormData();
        fd.append('body', body);
        if (replyTo) fd.append('reply_to_id', String(replyTo.id));
        fd.append('image', imageFile);
        const d = await api(`/chat/rooms/${GENERAL_ROOM}/messages`, { method: 'POST', form: fd });
        setMessages((prev) => (prev.some((x) => x.id === d.message.id) ? prev : [...prev, d.message]));
        setText('');
        setReplyTo(null);
        clearImage();
      } else {
        const d = await api(`/chat/rooms/${GENERAL_ROOM}/messages`, {
          method: 'POST',
          body: { body, reply_to_id: replyTo?.id || null }
        });
        setMessages((prev) => (prev.some((x) => x.id === d.message.id) ? prev : [...prev, d.message]));
        setText('');
        setReplyTo(null);
      }
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    } finally {
      setSending(false);
    }
  };

  const toggleReaction = async (messageId, emoji) => {
    setReactOpenId(null);
    try {
      const d = await api(`/chat/messages/${messageId}/react`, { method: 'POST', body: { emoji } });
      setMessages((prev) => prev.map((x) => (x.id === d.message.id ? d.message : x)));
    } catch {
      // ignore
    }
  };

  const remove = async (m) => {
    if (!window.confirm(t('confirmDeleteMsg'))) return;
    try {
      await api(`/chat/messages/${m.id}`, { method: 'DELETE' });
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, deleted: true, body: '', image_url: null } : x)));
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    }
  };

  if (!user) {
    return (
      <div className="card center stack">
        <MessagesSquare size={40} style={{ margin: '0 auto' }} />
        <p>{t('chatLoginRequired')}</p>
        <button className="btn btn-primary" onClick={() => go('login')}>{t('login')}</button>
      </div>
    );
  }

  const formatTypers = (list) => list.map((u) => cleanName(L(u, 'full_name'))).join('، ');
  const isModerator = ['admin', 'coach'].includes(user.role);

  return (
    <div className="chat">
      <div className="chat-head card">
        <span className="ann-icon sm"><Globe2 size={18} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <strong>{t('generalRoom')}</strong>
          {currentTypers.length > 0 ? (
            <div className="typing-line small">
              <span className="typing-dots"><span>•</span><span>•</span><span>•</span></span>{' '}
              {formatTypers(currentTypers)} {t('typingNow')}...
            </div>
          ) : !live ? (
            <div className="small" style={{ color: 'var(--warning)' }}>{t('reconnecting')}</div>
          ) : (
            <div className="muted small">{t('generalRoomDesc')}</div>
          )}
        </div>
        <button className="icon-btn" onClick={toggleSound} title={soundOn ? 'Mute' : 'Unmute'}>
          {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
        </button>
        <button className="btn sm" onClick={() => setEditingPhoto(true)} title={t('myProfilePhoto')}>
          <UserAvatar user={user} size={22} />
          <Camera size={14} />
        </button>
        <span className={`live-dot ${live ? 'on' : ''}`} title={live ? 'live' : 'offline'} />
      </div>

      <div className="chat-list" ref={listRef}>
        {messages.length === 0 && currentTypers.length === 0 && <div className="muted center">{t('noMessages')}</div>}
        {messages.map((m) => {
          const mine = m.user.id === user.id;
          const sender = mine ? { ...m.user, avatar_url: user.avatar_url } : m.user;
          const canDelete = !m.deleted && (mine || isModerator);
          const reactionsEntries = Object.entries(m.reactions || {}).filter(([, ids]) => ids?.length > 0);

          return (
            <div key={m.id} className={`bubble-wrap ${mine ? 'mine' : ''}`}>
              <UserAvatar user={sender} size={30} />
              <div className={`bubble ${m.deleted ? 'deleted' : ''}`}>
                <div className="bubble-author">
                  <UserAvatar user={sender} size={18} />
                  <span>{L(sender, 'full_name')}</span>
                  {teamById[sender.team_id] && <TeamLogo team={teamById[sender.team_id]} size={16} />}
                  {sender.role !== 'player' && <span className="role-tag">{t(`role_${sender.role}`)}</span>}
                </div>

                {m.reply_to && !m.deleted && (
                  <div className="reply-quote">
                    <strong>{cleanName(L(m.reply_to, 'full_name'))}</strong>
                    <span>{m.reply_to.deleted ? t('messageDeleted') : m.reply_to.body || '📷'}</span>
                  </div>
                )}

                {!m.deleted && m.image_url && (
                  <img src={resolveAssetUrl(m.image_url)} alt="" className="chat-img" loading="lazy" />
                )}

                <div className="bubble-body">{m.deleted ? t('messageDeleted') : m.body}</div>

                {!m.deleted && reactionsEntries.length > 0 && (
                  <div className="reaction-bar">
                    {reactionsEntries.map(([emoji, ids]) => (
                      <button
                        type="button"
                        key={emoji}
                        className={`reaction-pill ${ids.includes(user.id) ? 'active' : ''}`}
                        onClick={() => toggleReaction(m.id, emoji)}
                      >
                        {emoji} {ids.length}
                      </button>
                    ))}
                  </div>
                )}

                <div className="bubble-meta">
                  {m.edited_at && !m.deleted && <span>({t('editedLabel')})</span>}
                  <span>{timeOf(m.created_at, lang)}</span>
                  {!m.deleted && (
                    <>
                      <button className="bubble-del" onClick={() => setReactOpenId(reactOpenId === m.id ? null : m.id)} title="React">😊</button>
                      <button className="bubble-del" onClick={() => { setEditingMsg(null); setReplyTo(m); }} title={t('replyAction')}><Reply size={12} /></button>
                      {mine && (
                        <button className="bubble-del" onClick={() => { setReplyTo(null); setEditingMsg(m); setText(m.body); }} title={t('editMessageAction')}><Pencil size={12} /></button>
                      )}
                    </>
                  )}
                  {canDelete && (
                    <button className="bubble-del" onClick={() => remove(m)} aria-label={t('delete')}><Trash2 size={12} /></button>
                  )}
                </div>

                {reactOpenId === m.id && (
                  <div className="react-picker">
                    {REACTIONS.map((em) => (
                      <button type="button" key={em} onClick={() => toggleReaction(m.id, em)}>{em}</button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {currentTypers.length > 0 && (
          <div className="typing-bubble">
            <span className="typing-dots"><span>•</span><span>•</span><span>•</span></span>
            <span>{formatTypers(currentTypers)} {t('typingNow')}...</span>
          </div>
        )}
      </div>

      {(replyTo || editingMsg || imagePreview) && (
        <div className="chat-compose-bar">
          {imagePreview && (
            <div className="compose-preview">
              <img src={imagePreview} alt="" />
              <button type="button" className="icon-btn danger sm" onClick={clearImage}><X size={13} /></button>
            </div>
          )}
          {replyTo && (
            <div className="compose-note">
              <Reply size={14} />
              <span className="grow ellipsis">
                <strong>{t('replyingTo')} {cleanName(L(replyTo.user, 'full_name'))}:</strong> {replyTo.body}
              </span>
              <button type="button" className="icon-btn" onClick={() => setReplyTo(null)}><X size={13} /></button>
            </div>
          )}
          {editingMsg && (
            <div className="compose-note">
              <Pencil size={14} />
              <span className="grow ellipsis">{t('editMessageAction')}: {editingMsg.body}</span>
              <button type="button" className="icon-btn" onClick={() => { setEditingMsg(null); setText(''); }}><X size={13} /></button>
            </div>
          )}
        </div>
      )}

      <form className="chat-input" onSubmit={send}>
        {!editingMsg && (
          <label className="icon-btn" title={t('attachImage')} style={{ cursor: 'pointer', alignItems: 'center' }}>
            <ImagePlus size={19} />
            <input ref={imgRef} type="file" accept="image/png,image/jpeg" hidden onChange={pickImage} />
          </label>
        )}
        <input
          value={text}
          maxLength={1000}
          placeholder={t('typeMessage')}
          onChange={handleInputChange}
          dir="auto"
        />
        <button className="btn btn-primary" disabled={(!text.trim() && !imageFile) || sending} aria-label={t('send')}>
          <Send size={18} style={{ transform: lang === 'ar' ? 'scaleX(-1)' : undefined }} />
        </button>
      </form>
      {editingPhoto && <ProfileAvatarModal onClose={() => setEditingPhoto(false)} />}
    </div>
  );
}
