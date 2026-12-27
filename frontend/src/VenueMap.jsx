import React, { useEffect, useRef, useState } from 'react';
import { MapPin, Navigation, Plus, Minus, Search, ExternalLink, X } from 'lucide-react';
import { useApp } from './context.jsx';

const TILE = 256;
const DEFAULT_CENTER = { lat: 24.7136, lng: 46.6753 }; // Default map view

function clampLat(lat) {
  return Math.max(-85, Math.min(85, lat));
}
function wrapLng(lng) {
  let x = ((lng + 180) % 360 + 360) % 360 - 180;
  return x;
}
function lngToWorldX(lng, z) {
  return ((lng + 180) / 360) * TILE * Math.pow(2, z);
}
function latToWorldY(lat, z) {
  const rad = (clampLat(lat) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * TILE * Math.pow(2, z);
}
function worldXToLng(wx, z) {
  return wrapLng((wx / (TILE * Math.pow(2, z))) * 360 - 180);
}
function worldYToLat(wy, z) {
  const n = Math.PI - (2 * Math.PI * wy) / (TILE * Math.pow(2, z));
  return clampLat((180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))));
}

export function extractCoordsFromMapUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const patterns = [
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
    /[?&](?:q|ll|query)=(-?\d+\.\d+),(-?\d+\.\d+)/,
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
    /\/(-?\d+\.\d+)\/(-?\d+\.\d+)/
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) return { lat, lng };
    }
  }
  return null;
}

function SlippyTileCanvas({ center, zoom, pin, interactive = true, height = 220, onPick, onPan, onZoom }) {
  const boxRef = useRef(null);
  const [size, setSize] = useState({ w: 460, h: height });
  const dragRef = useRef(null);

  useEffect(() => {
    if (!boxRef.current) return undefined;
    const update = () => {
      if (boxRef.current) {
        setSize({ w: boxRef.current.clientWidth || 460, h: height });
      }
    };
    update();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(boxRef.current);
    return () => ro?.disconnect();
  }, [height]);

  const maxTile = Math.pow(2, zoom);
  const cx = lngToWorldX(center.lng, zoom);
  const cy = latToWorldY(center.lat, zoom);
  const left = cx - size.w / 2;
  const top = cy - size.h / 2;

  const minTx = Math.floor(left / TILE);
  const maxTx = Math.floor((left + size.w) / TILE);
  const minTy = Math.max(0, Math.floor(top / TILE));
  const maxTy = Math.min(maxTile - 1, Math.floor((top + size.h) / TILE));

  const tiles = [];
  for (let tx = minTx; tx <= maxTx; tx++) {
    for (let ty = minTy; ty <= maxTy; ty++) {
      const wrappedTx = ((tx % maxTile) + maxTile) % maxTile;
      tiles.push({
        key: `${zoom}-${tx}-${ty}`,
        url: `https://tile.openstreetmap.org/${zoom}/${wrappedTx}/${ty}.png`,
        x: Math.round(tx * TILE - left),
        y: Math.round(ty * TILE - top)
      });
    }
  }

  let pinPos = null;
  if (pin && Number.isFinite(pin.lat) && Number.isFinite(pin.lng)) {
    pinPos = {
      x: lngToWorldX(pin.lng, zoom) - left,
      y: latToWorldY(pin.lat, zoom) - top
    };
  }

  const onPointerDown = (e) => {
    if (!interactive) return;
    if (e.target.closest('button')) return;
    const rect = boxRef.current.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startCx: cx,
      startCy: cy,
      moved: false,
      rect
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e) => {
    if (!interactive || !dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragRef.current.moved = true;
      const newCx = dragRef.current.startCx - dx;
      const newCy = dragRef.current.startCy - dy;
      onPan?.({
        lat: worldYToLat(newCy, zoom),
        lng: worldXToLng(newCx, zoom)
      });
    }
  };

  const onPointerUp = (e) => {
    if (!interactive || !dragRef.current) return;
    const d = dragRef.current;
    dragRef.current = null;
    if (!d.moved) {
      const offsetX = e.clientX - d.rect.left;
      const offsetY = e.clientY - d.rect.top;
      const clickLat = worldYToLat(top + offsetY, zoom);
      const clickLng = worldXToLng(left + offsetX, zoom);
      onPick?.({ lat: Number(clickLat.toFixed(6)), lng: Number(clickLng.toFixed(6)) });
    }
  };

  return (
    <div
      ref={boxRef}
      className={`slippy-map ${interactive ? 'interactive' : ''}`}
      style={{ height }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {tiles.map((tl) => (
        <img
          key={tl.key}
          src={tl.url}
          alt=""
          draggable={false}
          className="slippy-tile"
          style={{ left: tl.x, top: tl.y }}
        />
      ))}

      {pinPos && (
        <div
          className="slippy-pin"
          style={{ left: pinPos.x, top: pinPos.y }}
          aria-label="venue-pin"
        >
          <MapPin size={30} fill="#ef4444" color="#ffffff" />
        </div>
      )}

      {onZoom && (
        <div className="slippy-controls">
          <button type="button" className="icon-btn" onClick={() => onZoom(Math.min(18, zoom + 1))} aria-label="zoom in">
            <Plus size={15} />
          </button>
          <button type="button" className="icon-btn" onClick={() => onZoom(Math.max(4, zoom - 1))} aria-label="zoom out">
            <Minus size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

export function VenueMapPicker({ lat, lng, mapUrl, onChange }) {
  const { t } = useApp();
  const hasPin = lat !== null && lat !== '' && lng !== null && lng !== '';
  const [center, setCenter] = useState(() =>
    hasPin ? { lat: Number(lat), lng: Number(lng) } : DEFAULT_CENTER
  );
  const [zoom, setZoom] = useState(13);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);

  const pickCoords = ({ lat: newLat, lng: newLng }) => {
    onChange({
      venue_lat: newLat,
      venue_lng: newLng,
      venue_map_url: `https://www.google.com/maps?q=${newLat},${newLng}`
    });
  };

  const locateMe = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const c = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6))
        };
        setCenter(c);
        setZoom(16);
        pickCoords(c);
      },
      () => {}
    );
  };

  const runSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setResults([]);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=4&q=${encodeURIComponent(q)}`
      );
      const data = await res.json();
      setResults(Array.isArray(data) ? data : []);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handleUrlInput = (e) => {
    const val = e.target.value;
    const extracted = extractCoordsFromMapUrl(val);
    if (extracted) {
      setCenter(extracted);
      setZoom(15);
      onChange({ venue_lat: extracted.lat, venue_lng: extracted.lng, venue_map_url: val });
    } else {
      onChange({ venue_lat: hasPin ? lat : null, venue_lng: hasPin ? lng : null, venue_map_url: val });
    }
  };

  return (
    <div className="venue-map-picker stack" style={{ gap: 8 }}>
      <div className="section-head" style={{ marginBottom: 0 }}>
        <span className="small" style={{ fontWeight: 700, color: '#fde68a', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <MapPin size={16} /> {t('venueMapLocation')}
        </span>
        <button type="button" className="btn sm" onClick={locateMe}>
          <Navigation size={13} /> {t('useMyLocation')}
        </button>
      </div>

      <div style={{ display: 'flex', gap: 6 }}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              runSearch();
            }
          }}
          placeholder={t('searchMapPlaceholder')}
          style={{ flex: 1 }}
        />
        <button type="button" className="btn sm" disabled={searching} onClick={runSearch}>
          <Search size={14} /> {t('searchMapBtn')}
        </button>
      </div>

      {results.length > 0 && (
        <div className="map-search-results">
          {results.map((r) => (
            <button
              type="button"
              key={r.place_id}
              className="map-result-item"
              onClick={() => {
                const c = { lat: Number(Number(r.lat).toFixed(6)), lng: Number(Number(r.lon).toFixed(6)) };
                setCenter(c);
                setZoom(16);
                pickCoords(c);
                setResults([]);
              }}
            >
              <MapPin size={14} /> <span className="ellipsis">{r.display_name}</span>
            </button>
          ))}
        </div>
      )}

      <SlippyTileCanvas
        center={center}
        zoom={zoom}
        pin={hasPin ? { lat: Number(lat), lng: Number(lng) } : null}
        onPick={pickCoords}
        onPan={setCenter}
        onZoom={setZoom}
        height={210}
      />
      <small className="muted">{t('tapMapHint')}</small>

      {hasPin && (
        <div className="pinned-chip">
          <span>📍 {t('locationPinned')}: <span dir="ltr">{Number(lat).toFixed(5)}, {Number(lng).toFixed(5)}</span></span>
          <button
            type="button"
            className="icon-btn danger"
            style={{ padding: 4 }}
            onClick={() => onChange({ venue_lat: null, venue_lng: null, venue_map_url: '' })}
            title={t('clearLocation')}
          >
            <X size={13} />
          </button>
        </div>
      )}

      <label>
        {t('pasteGoogleMapUrlOptional')}
        <input
          dir="ltr"
          value={mapUrl || ''}
          onChange={handleUrlInput}
          placeholder="https://maps.google.com/..."
        />
      </label>
    </div>
  );
}

export function VenueMapPreview({ match }) {
  const { t, L } = useApp();
  const [zoom, setZoom] = useState(15);
  const hasCoords = match.venue_lat !== null && match.venue_lat !== undefined && match.venue_lng !== null && match.venue_lng !== undefined;
  const [center, setCenter] = useState(() =>
    hasCoords ? { lat: Number(match.venue_lat), lng: Number(match.venue_lng) } : DEFAULT_CENTER
  );

  useEffect(() => {
    if (hasCoords) {
      setCenter({ lat: Number(match.venue_lat), lng: Number(match.venue_lng) });
    }
  }, [hasCoords, match.venue_lat, match.venue_lng]);

  if (!hasCoords && !match.map_url) return null;

  return (
    <section className="card stack">
      <div className="section-head" style={{ marginBottom: 0 }}>
        <h3 className="section-title"><MapPin size={18} /> {t('venueMapLocation')} — {L(match, 'venue')}</h3>
        {match.map_url && (
          <a
            href={match.map_url}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary sm"
            style={{ textDecoration: 'none' }}
          >
            <ExternalLink size={14} /> {t('openInGoogleMaps')}
          </a>
        )}
      </div>
      {hasCoords && (
        <SlippyTileCanvas
          center={center}
          zoom={zoom}
          pin={{ lat: Number(match.venue_lat), lng: Number(match.venue_lng) }}
          interactive={true}
          onPan={setCenter}
          onZoom={setZoom}
          height={200}
        />
      )}
    </section>
  );
}
