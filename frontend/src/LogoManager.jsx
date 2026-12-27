import React, { useEffect, useRef, useState } from 'react';
import { ImageUp, Trash2, RefreshCw, Upload } from 'lucide-react';
import { useApp } from './context.jsx';
import { api } from './api.js';
import { TeamLogo } from './components.jsx';

const MAX = 2 * 1024 * 1024;
const ALLOWED = ['image/png', 'image/jpeg'];

export default function LogoManager({ team, onChanged }) {
  const { t, msg, notify, canManage } = useApp();
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);

  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);

  const pick = (e) => {
    setError('');
    const f = e.target.files?.[0];
    if (!f) return;
    if (!ALLOWED.includes(f.type) && !/\.(png|jpe?g)$/i.test(f.name)) {
      setError(t('invalidFile'));
      return;
    }
    if (f.size > MAX) {
      setError(t('fileTooLarge'));
      return;
    }
    setFile(f);
    setPreview(URL.createObjectURL(f));
  };

  const reset = () => {
    setFile(null);
    setPreview(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  const save = async () => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('logo', file);
      const d = await api(`/teams/${team.id}/logo`, { method: 'POST', form: fd });
      notify(msg(d));
      reset();
      onChanged?.();
    } catch (err) {
      setError(msg(err.data) || err.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(t('confirmRemoveLogo'))) return;
    setBusy(true);
    try {
      const d = await api(`/teams/${team.id}/logo`, { method: 'DELETE' });
      notify(msg(d));
      onChanged?.();
    } catch (err) {
      notify(msg(err.data) || err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!canManage) return null;

  return (
    <section className="card">
      <h3 className="section-title">
        <ImageUp size={18} /> {t('logoManagement')}
      </h3>
      <div className="logo-manager">
        <div className="logo-slot">
          <TeamLogo team={team} size={96} />
          <small className="muted">{team.has_custom_logo ? t('customLogo') : t('placeholderLogo')}</small>
        </div>
        {preview && (
          <div className="logo-slot preview">
            <img src={preview} alt="preview" className="team-logo" style={{ width: 96, height: 96 }} />
            <small className="muted">{t('preview')}</small>
          </div>
        )}
      </div>

      <label className="file-drop">
        <Upload size={18} />
        <span>{file ? file.name : t('chooseImage')}</span>
        <input ref={inputRef} type="file" accept="image/png,image/jpeg" onChange={pick} hidden />
      </label>
      {error && <div className="alert alert-danger">{error}</div>}

      <div className="btn-row">
        {file && (
          <>
            <button className="btn btn-primary" disabled={busy} onClick={save}>
              {team.has_custom_logo ? <RefreshCw size={16} /> : <Upload size={16} />}
              {team.has_custom_logo ? t('replaceLogo') : t('uploadLogo')}
            </button>
            <button className="btn" disabled={busy} onClick={reset}>
              {t('cancel')}
            </button>
          </>
        )}
        {team.has_custom_logo && !file && (
          <button className="btn btn-danger" disabled={busy} onClick={remove}>
            <Trash2 size={16} /> {t('removeLogo')}
          </button>
        )}
      </div>
    </section>
  );
}
