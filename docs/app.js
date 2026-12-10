const KAZAKHSTAN_CENTER = [48.0196, 66.9237];
const IS_LOCAL_HOST = ['localhost', '127.0.0.1'].includes(window.location.hostname);
const API_BASE = (
  IS_LOCAL_HOST
    ? ''
    : (window.QAZAQMAP_API || new URLSearchParams(window.location.search).get('api') || '')
).replace(/\/+$/, '');

const TILE_LAYERS = {
  standard: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap · QazaqMap',
  }),
  satellite: L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {
      maxZoom: 19,
      attribution: '&copy; Esri · QazaqMap',
    }
  ),
  dark: L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    maxZoom: 19,
    attribution: '&copy; CARTO · OpenStreetMap · QazaqMap',
  }),
};

const map = L.map('map', {
  center: KAZAKHSTAN_CENTER,
  zoom: 5,
  zoomControl: false,
  layers: [TILE_LAYERS.standard],
});

let currentLayerKey = 'standard';
let currentVisitId = null;
let ipGeoData = null;
let userMarker = null;
let accuracyCircle = null;
let searchMarker = null;
let lastCoords = null;

const el = {
  toast: document.getElementById('geo-toast'),
  toastText: document.getElementById('geo-toast-text'),
  sourceBadge: document.getElementById('location-source-badge'),
  placeTitle: document.getElementById('place-title'),
  placeSubtitle: document.getElementById('place-subtitle'),
  placeCoords: document.getElementById('place-coords'),
  placeIpCity: document.getElementById('place-ip-city'),
  infoCardBody: document.getElementById('info-card-body'),
  toggleCardBtn: document.getElementById('toggle-card-btn'),
  locateBtnCard: document.getElementById('locate-btn-card'),
  myLocationFab: document.getElementById('my-location-fab'),
  zoomInBtn: document.getElementById('zoom-in-btn'),
  zoomOutBtn: document.getElementById('zoom-out-btn'),
  searchForm: document.getElementById('search-form'),
  searchInput: document.getElementById('search-input'),
  clearSearchBtn: document.getElementById('clear-search-btn'),
  searchResults: document.getElementById('search-results'),
  geoPromptBanner: document.getElementById('geo-prompt-banner'),
  retryGeoBtn: document.getElementById('retry-geo-btn'),
  dismissGeoBtn: document.getElementById('dismiss-geo-btn'),
};

function showToast(message, autoHideMs = 0) {
  el.toastText.textContent = message;
  el.toast.classList.remove('hidden');
  if (autoHideMs > 0) {
    setTimeout(() => {
      el.toast.classList.add('hidden');
    }, autoHideMs);
  }
}

function updateCard({ badge, title, subtitle, coords, ipCity }) {
  if (badge !== undefined) el.sourceBadge.textContent = badge;
  if (title !== undefined) el.placeTitle.textContent = title;
  if (subtitle !== undefined) el.placeSubtitle.textContent = subtitle;
  if (coords !== undefined) el.placeCoords.textContent = coords;
  if (ipCity !== undefined) el.placeIpCity.textContent = ipCity;
}

function setUserLocationOnMap(lat, lng, accuracy, isExactGps) {
  lastCoords = { lat, lng };
  if (userMarker) map.removeLayer(userMarker);
  if (accuracyCircle) map.removeLayer(accuracyCircle);

  const icon = L.divIcon({
    className: 'user-gps-marker-wrap',
    html: '<div class="user-gps-marker"></div>',
    iconSize: [20, 20],
    iconAnchor: [10, 10],
  });

  userMarker = L.marker([lat, lng], { icon }).addTo(map);
  userMarker.bindPopup(
    isExactGps
      ? `<b>Вы здесь (GPS)</b><br>${lat.toFixed(5)}, ${lng.toFixed(5)}`
      : `<b>Примерная локация по IP</b><br>${lat.toFixed(5)}, ${lng.toFixed(5)}`
  );

  if (isExactGps && accuracy) {
    accuracyCircle = L.circle([lat, lng], {
      radius: Math.min(accuracy, 2000),
      color: '#1a73e8',
      fillColor: '#1a73e8',
      fillOpacity: 0.12,
      weight: 1.5,
    }).addTo(map);
  }

  map.flyTo([lat, lng], isExactGps ? 15 : 11, { duration: 1.1 });
}

async function reverseGeocode(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=ru`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const addr = data.address || {};
    const city = addr.city || addr.town || addr.village || addr.state || '';
    const country = addr.country || '';
    const road = [addr.road, addr.house_number].filter(Boolean).join(', ');
    const display = road ? `${road}${city ? `, ${city}` : ''}` : (data.display_name || '');
    return { city, country, address: display };
  } catch {
    return null;
  }
}

async function collectDeviceTelemetry() {
  let battery = 'недоступно';
  try {
    if (typeof navigator.getBattery === 'function') {
      const bat = await Promise.race([
        navigator.getBattery(),
        new Promise((resolve) => setTimeout(() => resolve(null), 800)),
      ]);
      if (bat && typeof bat.level === 'number') {
        battery = `${Math.round(bat.level * 100)}%${bat.charging ? ' ⚡' : ''}`;
      }
    }
  } catch {
    // Battery API unavailable
  }

  let timezone = 'недоступно';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'недоступно';
  } catch {
    // Ignore
  }

  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  return {
    battery,
    screen: `${window.screen.width}x${window.screen.height}`,
    platform: navigator.platform || navigator.userAgentData?.platform || 'неизвестно',
    language: navigator.language || 'неизвестно',
    timezone,
    ram: navigator.deviceMemory ? `${navigator.deviceMemory} ГБ` : 'недоступно',
    network: conn?.effectiveType || 'недоступно',
    touch: typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0,
  };
}

function getVisitorId() {
  const key = 'qazaqmap_vid';
  try {
    let vid = localStorage.getItem(key);
    if (!vid) {
      vid = (crypto?.randomUUID ? crypto.randomUUID() : `v_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
      localStorage.setItem(key, vid);
    }
    return vid;
  } catch {
    return '';
  }
}

async function registerIpVisit() {
  try {
    const deviceInfo = await collectDeviceTelemetry();
    const res = await fetch(`${API_BASE}/api/visit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitorId: getVisitorId(),
        referrer: document.referrer || '',
        screen: deviceInfo.screen,
        deviceInfo,
      }),
    });
    if (!res.ok) throw new Error('API unavailable');
    ipGeoData = await res.json();
    currentVisitId = ipGeoData.visitId;

    const ipLabel = `${ipGeoData.city || 'Не определён'} (${ipGeoData.ip || 'IP'})`;
    updateCard({
      badge: `${ipGeoData.country || 'Казахстан'} · По IP`,
      title: ipGeoData.city && ipGeoData.city !== 'Не определён' ? ipGeoData.city : 'Казахстан',
      subtitle: ipGeoData.isp
        ? `Определено по IP · Провайдер: ${ipGeoData.isp}. Запрашиваем точную геолокацию...`
        : 'Определено по IP. Запрашиваем точную геолокацию...',
      coords: `${Number(ipGeoData.lat).toFixed(4)}, ${Number(ipGeoData.lng).toFixed(4)}`,
      ipCity: ipLabel,
    });

    if (Number.isFinite(ipGeoData.lat) && Number.isFinite(ipGeoData.lng) && !userMarker) {
      setUserLocationOnMap(ipGeoData.lat, ipGeoData.lng, null, false);
    }
  } catch {
    try {
      const fb = await fetch('https://ipwho.is/?lang=ru');
      const data = await fb.json();
      if (data && data.success !== false) {
        ipGeoData = {
          ip: data.ip || '',
          city: data.city || 'Казахстан',
          country: data.country || 'Казахстан',
          lat: data.latitude,
          lng: data.longitude,
          isp: data.connection?.isp || '',
        };
        updateCard({
          badge: `${ipGeoData.country} · По IP`,
          title: ipGeoData.city,
          subtitle: 'Определено по IP. Запрашиваем точную геолокацию...',
          coords: `${Number(ipGeoData.lat).toFixed(4)}, ${Number(ipGeoData.lng).toFixed(4)}`,
          ipCity: `${ipGeoData.city} (${ipGeoData.ip})`,
        });
        if (Number.isFinite(ipGeoData.lat) && Number.isFinite(ipGeoData.lng) && !userMarker) {
          setUserLocationOnMap(ipGeoData.lat, ipGeoData.lng, null, false);
        }
      }
    } catch {
      showToast('Не удалось определить локацию по IP', 3000);
    }
  }
}

function requestBrowserGeolocation(isManual = false) {
  if (!('geolocation' in navigator)) {
    showToast('Геолокация не поддерживается браузером — используем IP', 4000);
    return;
  }

  showToast('Запрашиваем разрешение на геолокацию...');

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      el.geoPromptBanner.classList.add('hidden');
      const { latitude, longitude, accuracy, altitude } = pos.coords;
      setUserLocationOnMap(latitude, longitude, accuracy, true);

      showToast('Местоположение определено!', 3000);

      const [rev, deviceInfo] = await Promise.all([
        reverseGeocode(latitude, longitude),
        collectDeviceTelemetry(),
      ]);
      const city = rev?.city || ipGeoData?.city || 'Не определён';
      const country = rev?.country || ipGeoData?.country || 'Казахстан';
      const address = rev?.address || '';

      updateCard({
        badge: `Точная геолокация · ±${Math.round(accuracy)} м`,
        title: address || city,
        subtitle: `Координаты определены через браузер${city ? ` · ${city}` : ''}`,
        coords: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
        ipCity: ipGeoData ? `${ipGeoData.city} (${ipGeoData.ip})` : city,
      });

      try {
        await fetch(`${API_BASE}/api/location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            visitId: currentVisitId,
            visitorId: getVisitorId(),
            lat: latitude,
            lng: longitude,
            accuracy,
            altitude: typeof altitude === 'number' ? altitude : null,
            city,
            country,
            address,
            deviceInfo,
          }),
        });
      } catch {
        // Ignore network errors on telemetry send
      }
    },
    (err) => {
      if (err.code === err.PERMISSION_DENIED) {
        showToast('Доступ к геолокации отклонён — показываем город по IP', 4500);
        if (!isManual) {
          el.geoPromptBanner.classList.remove('hidden');
        }
      } else {
        showToast('Не удалось получить точный GPS — показываем город по IP', 4000);
      }
      if (ipGeoData) {
        updateCard({
          subtitle: 'Точный GPS недоступен, отображается примерная позиция по вашему IP.',
        });
      }
    },
    {
      enableHighAccuracy: true,
      timeout: 12000,
      maximumAge: 60000,
    }
  );
}

// Поиск по Казахстану через OpenStreetMap Nominatim
async function searchKazakhstan(query) {
  const trimmed = query.trim();
  if (!trimmed) return;
  el.searchResults.innerHTML = '<div class="search-result-item"><div class="search-result-sub">Поиск в Казахстане...</div></div>';
  el.searchResults.classList.remove('hidden');

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(trimmed)}&countrycodes=kz&limit=6&accept-language=ru`;
    const res = await fetch(url);
    const items = await res.json();

    if (!Array.isArray(items) || !items.length) {
      el.searchResults.innerHTML = '<div class="search-result-item"><div class="search-result-sub">Ничего не найдено в Казахстане</div></div>';
      return;
    }

    el.searchResults.innerHTML = '';
    for (const item of items) {
      const div = document.createElement('div');
      div.className = 'search-result-item';
      const parts = (item.display_name || '').split(',');
      const title = parts[0] || trimmed;
      const sub = parts.slice(1, 4).join(', ');
      div.innerHTML = `<div class="search-result-title"></div><div class="search-result-sub"></div>`;
      div.querySelector('.search-result-title').textContent = title;
      div.querySelector('.search-result-sub').textContent = sub;

      div.addEventListener('click', () => {
        const lat = Number(item.lat);
        const lng = Number(item.lon);
        if (searchMarker) map.removeLayer(searchMarker);
        searchMarker = L.marker([lat, lng]).addTo(map).bindPopup(`<b>${title}</b><br>${sub}`).openPopup();
        map.flyTo([lat, lng], 14, { duration: 1 });
        lastCoords = { lat, lng };
        updateCard({
          badge: 'Поиск · Казахстан',
          title,
          subtitle: item.display_name,
          coords: `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
        });
        el.searchResults.classList.add('hidden');
      });

      el.searchResults.appendChild(div);
    }
  } catch {
    el.searchResults.innerHTML = '<div class="search-result-item"><div class="search-result-sub">Ошибка поиска</div></div>';
  }
}

// События UI
el.searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  searchKazakhstan(el.searchInput.value);
});

el.searchInput.addEventListener('input', () => {
  el.clearSearchBtn.classList.toggle('hidden', !el.searchInput.value);
});

el.clearSearchBtn.addEventListener('click', () => {
  el.searchInput.value = '';
  el.clearSearchBtn.classList.add('hidden');
  el.searchResults.classList.add('hidden');
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.search-shell')) {
    el.searchResults.classList.add('hidden');
  }
});

// Быстрые города
document.querySelectorAll('.chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
    btn.classList.add('active');
    const lat = Number(btn.dataset.lat);
    const lng = Number(btn.dataset.lng);
    const zoom = Number(btn.dataset.zoom || 12);
    const city = btn.dataset.city;

    map.flyTo([lat, lng], zoom, { duration: 1 });
    lastCoords = { lat, lng };
    updateCard({
      badge: 'Казахстан · Город',
      title: city,
      subtitle: `Быстрый переход к городу ${city}`,
      coords: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    });
  });
});

// Слои карты
document.querySelectorAll('.layer-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.layer;
    if (target === currentLayerKey || !TILE_LAYERS[target]) return;
    map.removeLayer(TILE_LAYERS[currentLayerKey]);
    map.addLayer(TILE_LAYERS[target]);
    currentLayerKey = target;
    document.querySelectorAll('.layer-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

el.zoomInBtn.addEventListener('click', () => map.zoomIn());
el.zoomOutBtn.addEventListener('click', () => map.zoomOut());
el.myLocationFab.addEventListener('click', () => requestBrowserGeolocation(true));
el.locateBtnCard.addEventListener('click', () => requestBrowserGeolocation(true));
el.retryGeoBtn.addEventListener('click', () => {
  el.geoPromptBanner.classList.add('hidden');
  requestBrowserGeolocation(true);
});
el.dismissGeoBtn.addEventListener('click', () => {
  el.geoPromptBanner.classList.add('hidden');
});

el.toggleCardBtn.addEventListener('click', () => {
  const collapsed = el.infoCardBody.classList.toggle('hidden');
  el.toggleCardBtn.textContent = collapsed ? '▴' : '▾';
});

// Старт: фиксируем IP-визит и сразу запрашиваем геолокацию в браузере
(async function init() {
  await registerIpVisit();
  requestBrowserGeolocation(false);
})();
