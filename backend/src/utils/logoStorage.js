import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_LOGO_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB

/**
 * Validates image buffer using magic bytes (not just MIME/extension) for PNG and JPEG.
 * Returns { valid: true, ext: '.png' | '.jpg', mime: 'image/png' | 'image/jpeg' } or { valid: false }.
 */
export function validateImageMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    return { valid: false };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  const isPng =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  if (isPng) {
    return { valid: true, ext: '.png', mime: 'image/png' };
  }

  // JPEG: FF D8 FF
  const isJpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (isJpg) {
    return { valid: true, ext: '.jpg', mime: 'image/jpeg' };
  }

  return { valid: false };
}

export function saveSecureLogo(uploadsDir, buffer, ext) {
  fs.mkdirSync(uploadsDir, { recursive: true });
  const filename = `team-logo-${crypto.randomUUID()}${ext}`;
  const targetPath = path.join(uploadsDir, filename);
  fs.writeFileSync(targetPath, buffer);
  return filename;
}

export function deleteLogoFile(uploadsDir, filename) {
  if (!filename) return;
  const safeName = path.basename(filename);
  const targetPath = path.join(uploadsDir, safeName);
  if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath);
  }
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderPlaceholderSvg(team) {
  const isTawasa = team.slug === 'tawasa';
  const primary = team.primary_color || (isTawasa ? '#0f766e' : '#1d4ed8');
  const secondary = team.secondary_color || (isTawasa ? '#f59e0b' : '#38bdf8');

  const strippedAr = String(team.name_ar || '')
    .trim()
    .replace(/^(فريق|نادي)\s+/, '')
    .replace(/^ال/, '')
    .trim();
  const initials = escapeXml(strippedAr[0] || (isTawasa ? 'ط' : 'خ'));

  const strippedEn = String(team.name_en || '')
    .trim()
    .replace(/^(Al-|FC\s+)/i, '')
    .replace(/\s+FC$/i, '')
    .trim();
  const sub = escapeXml((strippedEn || team.slug || '').slice(0, 10).toUpperCase());

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120" role="img" aria-label="${escapeXml(team.name_en)}">
  <defs>
    <linearGradient id="g-${escapeXml(team.slug)}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${escapeXml(primary)}" />
      <stop offset="100%" stop-color="#0f172a" />
    </linearGradient>
  </defs>
  <path d="M60 6 L108 24 V60 C108 88 86 106 60 114 C34 106 12 88 12 60 V24 Z" fill="url(#g-${escapeXml(team.slug)})" stroke="${escapeXml(secondary)}" stroke-width="4"/>
  <circle cx="60" cy="52" r="24" fill="rgba(255,255,255,0.12)" stroke="${escapeXml(secondary)}" stroke-width="2"/>
  <text x="60" y="61" text-anchor="middle" fill="#ffffff" font-family="Arial, sans-serif" font-size="28" font-weight="bold">${initials}</text>
  <text x="60" y="96" text-anchor="middle" fill="${escapeXml(secondary)}" font-family="Arial, sans-serif" font-size="11" font-weight="bold" letter-spacing="1.5">${sub}</text>
</svg>`;
}
