import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, apiUrl, getToken, setToken } from './api.js';
import { dict } from './i18n.js';

const AppContext = createContext(null);

export function AppProvider({ children }) {
  const [lang, setLang] = useState(() => localStorage.getItem('tawasa_lang') || 'ar');
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(() => Boolean(getToken()));
  const [teams, setTeams] = useState([]);
  const [toast, setToast] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [chatUnread, setChatUnread] = useState({});
  const [typingByRoom, setTypingByRoom] = useState({});
  const [pendingChatRoom, setPendingChatRoom] = useState(null);
  const [live, setLive] = useState(false);
  const activeChatRoomRef = useRef(null);
  const navHandlerRef = useRef(null);
  const listeners = useRef(new Set());

  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  const registerNavigator = useCallback((fn) => {
    navHandlerRef.current = fn;
  }, []);

  const setActiveChatRoom = useCallback((roomId) => {
    activeChatRoomRef.current = roomId;
    if (roomId) {
      setChatUnread((prev) => (prev[roomId] ? { ...prev, [roomId]: 0 } : prev));
    }
  }, []);

  const clearChatUnread = useCallback((roomId) => {
    setChatUnread((prev) => (prev[roomId] ? { ...prev, [roomId]: 0 } : prev));
    api(`/chat/rooms/${roomId}/read`, { method: 'POST' }).catch(() => {});
  }, []);

  const loadChatUnread = useCallback(async () => {
    const d = await api('/chat/rooms');
    const next = {};
    for (const r of d.rooms || []) {
      next[r.id] = activeChatRoomRef.current === r.id ? 0 : r.unread_count || 0;
    }
    setChatUnread(next);
  }, []);

  const loadNotifications = useCallback(async () => {
    const d = await api('/notifications');
    setNotifications(d.notifications);
    setUnreadCount(d.unread_count);
  }, []);

  useEffect(() => {
    localStorage.setItem('tawasa_lang', lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  const t = useCallback((key) => dict[lang][key] ?? dict.en[key] ?? key, [lang]);
  const L = useCallback((obj, field) => (obj ? obj[`${field}_${lang}`] ?? obj[`${field}_ar`] : ''), [lang]);
  const msg = useCallback((data) => (data ? data[`message_${lang}`] || data.message_en : ''), [lang]);

  const refreshTeams = useCallback(async () => {
    const data = await api('/teams');
    setTeams(data.teams);
    return data.teams;
  }, []);

  useEffect(() => {
    const onUnauth = () => {
      setToken(null);
      setUser(null);
      setTeams([]);
      setChatUnread({});
      setTypingByRoom({});
    };
    window.addEventListener('tawasa:unauthorized', onUnauth);
    if (getToken()) {
      api('/auth/me')
        .then((d) => setUser(d.user))
        .catch(() => setToken(null))
        .finally(() => setAuthLoading(false));
    } else {
      setAuthLoading(false);
    }
    return () => window.removeEventListener('tawasa:unauthorized', onUnauth);
  }, []);

  useEffect(() => {
    if (user) {
      refreshTeams().catch(() => {});
      loadChatUnread().catch(() => {});
    } else {
      setTeams([]);
      setChatUnread({});
      setTypingByRoom({});
    }
  }, [user, refreshTeams, loadChatUnread]);

  // Periodically prune expired typing indicators
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setTypingByRoom((prev) => {
        let changed = false;
        const next = {};
        for (const [room, list] of Object.entries(prev)) {
          const alive = list.filter((u) => u.expiresAt > now);
          if (alive.length !== list.length) changed = true;
          if (alive.length > 0) next[room] = alive;
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const login = async (username, password) => {
    const d = await api('/auth/login', { method: 'POST', body: { username, password } });
    setToken(d.token);
    setUser(d.user);
  };
  const logout = () => {
    setToken(null);
    setUser(null);
    setTeams([]);
    setChatUnread({});
    setTypingByRoom({});
  };

  const notify = useCallback((text, type = 'success', onClick = null) => {
    const id = Date.now();
    setToast({ text, type, id, onClick });
    setTimeout(() => setToast((cur) => (cur && cur.id === id ? null : cur)), 4500);
  }, []);

  const canManage = Boolean(user && ['admin', 'coach'].includes(user.role));

  // Single live connection per signed-in user (chat, typing, notifications, attendance updates)
  useEffect(() => {
    if (!user) {
      setNotifications([]);
      setUnreadCount(0);
      return undefined;
    }
    loadNotifications().catch(() => {});
    const es = new EventSource(apiUrl(`/chat/stream?token=${encodeURIComponent(getToken())}`));
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    const dispatch = (type) => (e) => {
      const data = JSON.parse(e.data);
      listeners.current.forEach((fn) => fn(type, data));
    };

    es.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      // Clear typing indicator for the sender immediately
      setTypingByRoom((prev) => {
        if (!prev[m.room]) return prev;
        const filtered = prev[m.room].filter((u) => u.id !== m.user.id);
        const next = { ...prev };
        if (filtered.length) next[m.room] = filtered;
        else delete next[m.room];
        return next;
      });

      if (m.user.id !== user.id) {
        if (activeChatRoomRef.current === m.room) {
          api(`/chat/rooms/${m.room}/read`, { method: 'POST' }).catch(() => {});
        } else {
          setChatUnread((prev) => ({ ...prev, [m.room]: (prev[m.room] || 0) + 1 }));
          const curLang = localStorage.getItem('tawasa_lang') || 'ar';
          const senderName = (m.user[`full_name_${curLang}`] || m.user.full_name_ar || '').replace(
            /\s*\((مدير النظام|مدرب|لاعب)\)\s*$/,
            ''
          );
          notify(`💬 ${senderName}: ${m.body.slice(0, 60)}`, 'info', () => {
            setPendingChatRoom(m.room);
            navHandlerRef.current?.('chat');
          });
        }
      }
      listeners.current.forEach((fn) => fn('message', m));
    });

    es.addEventListener('typing', (e) => {
      const { room, user: typer } = JSON.parse(e.data);
      if (typer.id === user.id) return;
      const expiresAt = Date.now() + 4000;
      setTypingByRoom((prev) => {
        const list = (prev[room] || []).filter((u) => u.id !== typer.id);
        return { ...prev, [room]: [...list, { ...typer, expiresAt }] };
      });
      listeners.current.forEach((fn) => fn('typing', { room, user: typer }));
    });

    es.addEventListener('deleted', dispatch('deleted'));
    es.addEventListener('message_updated', dispatch('message_updated'));
    es.addEventListener('match_draw', dispatch('match_draw'));
    es.addEventListener('attendance', dispatch('attendance'));
    es.addEventListener('match_deleted', dispatch('match_deleted'));
    es.addEventListener('announcement', dispatch('announcement'));
    es.addEventListener('notification_deleted', () => {
      loadNotifications().catch(() => {});
      listeners.current.forEach((fn) => fn('notification_deleted', {}));
    });
    es.addEventListener('notification', (e) => {
      const n = JSON.parse(e.data);
      setNotifications((prev) => [n, ...prev.filter((x) => x.id !== n.id)]);
      setUnreadCount((c) => c + 1);
      const curLang = localStorage.getItem('tawasa_lang') || 'ar';
      const titleText = n[`title_${curLang}`] || n.title_ar;
      const bodyText = n[`body_${curLang}`] || n.body_ar;
      notify(`🔔 ${titleText}${bodyText ? ` — ${bodyText.slice(0, 70)}` : ''}`, 'info', () => {
        navHandlerRef.current?.('notifications');
      });
      listeners.current.forEach((fn) => fn('notification', n));
    });
    return () => {
      es.close();
      setLive(false);
    };
  }, [user, loadNotifications, notify]);

  const markRead = useCallback(async (id) => {
    setNotifications((prev) => prev.map((n) => (n.id === id && !n.read_at ? { ...n, read_at: 'now' } : n)));
    await api(`/notifications/${id}/read`, { method: 'POST' }).catch(() => {});
    loadNotifications().catch(() => {});
  }, [loadNotifications]);

  const markAllRead = useCallback(async () => {
    await api('/notifications/read-all', { method: 'POST' }).catch(() => {});
    loadNotifications().catch(() => {});
  }, [loadNotifications]);

  const chatUnreadTotal = useMemo(
    () => Object.values(chatUnread).reduce((sum, n) => sum + (Number(n) || 0), 0),
    [chatUnread]
  );
  const anyChatTyping = useMemo(
    () => Object.values(typingByRoom).some((list) => list && list.length > 0),
    [typingByRoom]
  );

  const value = useMemo(
    () => ({
      lang, setLang, t, L, msg, user, setUser, authLoading, login, logout, canManage, teams, refreshTeams, toast, notify,
      notifications, unreadCount, loadNotifications, markRead, markAllRead, subscribe, live,
      chatUnread, chatUnreadTotal, clearChatUnread, loadChatUnread,
      typingByRoom, anyChatTyping, setActiveChatRoom, pendingChatRoom, setPendingChatRoom, registerNavigator,
      isAdmin: user?.role === 'admin'
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      lang, t, L, msg, user, authLoading, canManage, teams, refreshTeams, toast, notify,
      notifications, unreadCount, loadNotifications, markRead, markAllRead, subscribe, live,
      chatUnread, chatUnreadTotal, clearChatUnread, loadChatUnread, typingByRoom, anyChatTyping,
      setActiveChatRoom, pendingChatRoom
    ]
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export const useApp = () => useContext(AppContext);
