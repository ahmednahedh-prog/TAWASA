const TOKEN_KEY = 'tawasa_token';
const ORIGIN_KEY = 'tawasa_api_origin';
const DEFAULT_NATIVE_ORIGIN = 'http://192.168.221.64:4000';

export const isNativeApp = () =>
  typeof window !== 'undefined' && Boolean(window.Capacitor?.isNativePlatform?.());

export function getApiOrigin() {
  if (!isNativeApp()) return '';
  const saved = localStorage.getItem(ORIGIN_KEY);
  return (saved || DEFAULT_NATIVE_ORIGIN).replace(/\/+$/, '');
}

export function setApiOrigin(url) {
  const clean = String(url || '').trim().replace(/\/+$/, '');
  if (clean) localStorage.setItem(ORIGIN_KEY, clean);
  else localStorage.removeItem(ORIGIN_KEY);
}

export function apiUrl(path) {
  return `${getApiOrigin()}/api${path}`;
}

export function resolveAssetUrl(url) {
  if (!url) return url;
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  const origin = getApiOrigin();
  if (!origin) return url;
  return `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
}

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.message_en || `HTTP ${status}`);
    this.status = status;
    this.data = data || {};
  }
}

export async function api(path, { method = 'GET', body, form } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(apiUrl(path), { method, headers, body: payload });
  } catch {
    const origin = getApiOrigin();
    throw new ApiError(0, {
      error: 'NETWORK_ERROR',
      message_ar: origin
        ? `تعذر الاتصال بالخادم (${origin}). تأكد أن الخادم يعمل وأن الهاتف على نفس الشبكة أو عدّل رابط الخادم.`
        : 'تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت وحاول مرة أخرى.',
      message_en: origin
        ? `Cannot reach server (${origin}). Verify the server is running and reachable or update the server URL.`
        : 'Cannot reach the server. Please check your connection and try again.'
    });
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') {
      window.dispatchEvent(new CustomEvent('tawasa:unauthorized'));
    }
    throw new ApiError(res.status, data);
  }
  return data;
}
