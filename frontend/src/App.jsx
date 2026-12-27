import React, { useEffect, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Home, Users, CalendarDays, Megaphone, History, LogOut, Languages, MessagesSquare, Bell, UserCog } from 'lucide-react';
import { useApp } from './context.jsx';
import { Toast, UserAvatar, ProfileAvatarModal } from './components.jsx';
import TeamProfile from './TeamProfile.jsx';
import Chat from './Chat.jsx';
import UsersManager from './UsersManager.jsx';
import FirstLoginTeamModal from './FirstLoginTeamModal.jsx';
import { NotificationsView } from './MatchPlanning.jsx';
import { Dashboard, TeamsList, MatchesList, MatchDetails, Announcements, AuditLog, Login } from './views.jsx';

export default function App() {
  const {
    t, lang, setLang, user, authLoading, logout, canManage, isAdmin,
    unreadCount, chatUnreadTotal, anyChatTyping, registerNavigator
  } = useApp();
  const [route, setRoute] = useState({ name: 'dashboard' });
  const [photoModal, setPhotoModal] = useState(false);
  const routeRef = useRef(route);
  routeRef.current = route;
  const go = (name, id) => {
    setRoute({ name, id });
    window.scrollTo(0, 0);
  };
  useEffect(() => {
    registerNavigator(go);
  }, [registerNavigator]);

  // Android hardware back button support
  useEffect(() => {
    if (!window.Capacitor?.isNativePlatform?.()) return undefined;
    let handle;
    CapApp.addListener('backButton', () => {
      const cur = routeRef.current.name;
      if (photoModal) {
        setPhotoModal(false);
      } else if (cur === 'team') {
        go('teams');
      } else if (cur === 'match') {
        go('matches');
      } else if (cur !== 'dashboard') {
        go('dashboard');
      } else {
        CapApp.minimizeApp();
      }
    }).then((h) => {
      handle = h;
    });
    return () => {
      handle?.remove?.();
    };
  }, [photoModal]);

  if (authLoading) {
    return (
      <div className="app">
        <main className="content" style={{ paddingTop: 64 }}>
          <div className="loading" />
        </main>
      </div>
    );
  }

  // Strict authentication gate: no one without a username & password can enter the app
  if (!user) {
    return (
      <div className="app">
        <header className="topbar">
          <div className="brand">⚽ {t('appName')}</div>
          <div className="top-actions">
            <button className="btn btn-ghost sm" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>
              <Languages size={16} /> {t('language')}
            </button>
          </div>
        </header>
        <main className="content" style={{ paddingTop: 40 }}>
          <Login onDone={() => go('dashboard')} />
        </main>
        <Toast />
      </div>
    );
  }

  const tabs = [
    ['dashboard', Home],
    ['teams', Users],
    ['matches', CalendarDays],
    ['chat', MessagesSquare],
    ['announcements', Megaphone],
    ...(canManage ? [['audit', History]] : []),
    ...(isAdmin ? [['users', UserCog]] : [])
  ];
  const activeTab = { team: 'teams', match: 'matches' }[route.name] || route.name;

  let view;
  switch (route.name) {
    case 'teams': view = <TeamsList go={go} />; break;
    case 'team': view = <TeamProfile key={route.id} teamId={route.id} />; break;
    case 'matches': view = <MatchesList go={go} />; break;
    case 'match': view = <MatchDetails matchId={route.id} go={go} />; break;
    case 'announcements': view = <Announcements />; break;
    case 'chat': view = <Chat go={go} />; break;
    case 'notifications': view = <NotificationsView go={go} />; break;
    case 'audit': view = canManage ? <AuditLog /> : <Dashboard go={go} />; break;
    case 'users': view = isAdmin ? <UsersManager /> : <Dashboard go={go} />; break;
    default: view = <Dashboard go={go} />;
  }

  const displayArabicName = String(user.full_name_ar || user.username || '').replace(
    /\s*\((مدير النظام|مدرب|لاعب)\)\s*$/,
    ''
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand-block" onClick={() => go('dashboard')}>
          <div className="brand">⚽ {t('appName')}</div>
          <div className="brand-welcome">{t('welcomeGreeting')} {displayArabicName}</div>
        </div>
        <div className="top-actions">
          <button className="btn btn-ghost sm" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>
            <Languages size={16} /> {t('language')}
          </button>
          <button className="icon-btn light notif-bell" onClick={() => go('notifications')} aria-label={t('notifications')}>
            <Bell size={18} />
            {unreadCount > 0 && <span className="bell-badge">{unreadCount > 9 ? '9+' : unreadCount}</span>}
          </button>
          <button
            className="user-pill clickable-pill"
            onClick={() => setPhotoModal(true)}
            title={t('myProfilePhoto')}
          >
            <UserAvatar user={user} size={22} />
            <span>{t(`role_${user.role}`)}</span>
          </button>
          <button className="icon-btn light" onClick={() => { logout(); go('dashboard'); }} aria-label={t('logout')}><LogOut size={18} /></button>
        </div>
      </header>

      <main className="content">
        <h1 className="page-title">{t(activeTab === 'dashboard' ? 'dashboard' : activeTab)}</h1>
        {view}
      </main>

      <nav className="tabbar">
        {tabs.map(([name, Icon]) => {
          const isChat = name === 'chat';
          return (
            <button
              key={name}
              className={`${activeTab === name ? 'active' : ''} ${isChat && anyChatTyping ? 'chat-typing-glow' : ''}`}
              onClick={() => go(name)}
            >
              <span className="tab-icon-wrap">
                <Icon size={20} />
                {isChat && chatUnreadTotal > 0 && (
                  <span className="tab-badge">{chatUnreadTotal > 99 ? '99+' : chatUnreadTotal}</span>
                )}
                {isChat && anyChatTyping && (
                  <span className="tab-typing-dot" title={t('someoneTypingInChat')}>•••</span>
                )}
              </span>
              <span>{t(name)}</span>
            </button>
          );
        })}
      </nav>
      <FirstLoginTeamModal />
      {photoModal && <ProfileAvatarModal onClose={() => setPhotoModal(false)} />}
      <Toast />
    </div>
  );
}
