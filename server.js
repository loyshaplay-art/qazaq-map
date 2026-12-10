const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const STATS_FILE = path.join(DATA_DIR, 'stats.json');

loadEnv(path.join(ROOT_DIR, '.env'));

const PORT = Number(process.env.PORT || 3000);
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const TELEGRAM_POLLING = (process.env.TELEGRAM_POLLING || 'true').toLowerCase() !== 'false';
const STATS_KEY = (process.env.STATS_KEY || '').trim();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const CITY_RU_ALIASES = {
  'almaty': 'Алматы',
  'alma-ata': 'Алматы',
  'astana': 'Астана',
  'nur-sultan': 'Астана',
  'nursultan': 'Астана',
  'shymkent': 'Шымкент',
  'chimkent': 'Шымкент',
  'karaganda': 'Караганда',
  'qaraghandy': 'Караганда',
  'aktobe': 'Актобе',
  'aqtobe': 'Актобе',
  'taraz': 'Тараз',
  'pavlodar': 'Павлодар',
  'ust-kamenogorsk': 'Усть-Каменогорск',
  'oskemen': 'Усть-Каменогорск',
  'semey': 'Семей',
  'atyrau': 'Атырау',
  'kostanay': 'Костанай',
  'kyzylorda': 'Кызылорда',
  'uralsk': 'Уральск',
  'oral': 'Уральск',
  'petropavlovsk': 'Петропавловск',
  'petropavl': 'Петропавловск',
  'aktau': 'Актау',
  'aqtau': 'Актау',
  'temirtau': 'Темиртау',
  'turkestan': 'Туркестан',
  'turkistan': 'Туркестан',
  'kokshetau': 'Кокшетау',
  'taldykorgan': 'Талдыкорган',
  'ekibastuz': 'Экибастуз',
  'rudny': 'Рудный',
  'zhanaozen': 'Жанаозен',
};

const ipGeoCache = new Map();
const IP_CACHE_TTL_MS = 60 * 60 * 1000;

function loadEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function ensureStatsStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STATS_FILE)) {
    const initial = {
      totalVisits: 0,
      gpsConfirmed: 0,
      uniqueIps: [],
      cities: {},
      countries: {},
      visitors: {},
      yearly: {},
      announcedYears: [],
      recentVisits: [],
    };
    fs.writeFileSync(STATS_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
    return {
      totalVisits: Number(parsed.totalVisits || 0),
      gpsConfirmed: Number(parsed.gpsConfirmed || 0),
      uniqueIps: Array.isArray(parsed.uniqueIps) ? parsed.uniqueIps : [],
      cities: parsed.cities && typeof parsed.cities === 'object' ? parsed.cities : {},
      countries: parsed.countries && typeof parsed.countries === 'object' ? parsed.countries : {},
      visitors: parsed.visitors && typeof parsed.visitors === 'object' ? parsed.visitors : {},
      yearly: parsed.yearly && typeof parsed.yearly === 'object' ? parsed.yearly : {},
      announcedYears: Array.isArray(parsed.announcedYears) ? parsed.announcedYears : [],
      recentVisits: Array.isArray(parsed.recentVisits) ? parsed.recentVisits : [],
    };
  } catch {
    return {
      totalVisits: 0,
      gpsConfirmed: 0,
      uniqueIps: [],
      cities: {},
      countries: {},
      visitors: {},
      yearly: {},
      announcedYears: [],
      recentVisits: [],
    };
  }
}

let stats = ensureStatsStore();

function saveStats() {
  try {
    fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2), 'utf8');
  } catch (err) {
    console.error('Ошибка сохранения статистики:', err.message);
  }
}

function normalizeCity(city) {
  if (!city || typeof city !== 'string') return 'Не определён';
  const trimmed = city.trim();
  if (!trimmed) return 'Не определён';
  const alias = CITY_RU_ALIASES[trimmed.toLowerCase()];
  return alias || trimmed;
}

function extractClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  const realIp = req.headers['x-real-ip'];
  const forwarded = req.headers['x-forwarded-for'];

  let ip = '';
  if (typeof cfIp === 'string' && cfIp.trim()) {
    ip = cfIp.trim();
  } else if (typeof realIp === 'string' && realIp.trim()) {
    ip = realIp.trim();
  } else if (typeof forwarded === 'string' && forwarded.trim()) {
    ip = forwarded.split(',')[0].trim();
  } else {
    ip = req.socket.remoteAddress || '';
  }

  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  return ip || '127.0.0.1';
}

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  const parts = ip.split('.').map(Number);
  if (parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

async function lookupIpGeo(ip, reqHeaders = {}) {
  const cached = ipGeoCache.get(ip);
  if (cached && Date.now() - cached.ts < IP_CACHE_TTL_MS) {
    return cached.data;
  }

  const cfCity = reqHeaders['cf-ipcity'];
  const cfCountry = reqHeaders['cf-ipcountry'];
  const isLocal = isPrivateIp(ip);

  let geo = {
    ip,
    isLocal,
    city: cfCity ? normalizeCity(String(cfCity)) : 'Не определён',
    region: '',
    country: cfCountry ? String(cfCountry) : 'Не определена',
    countryCode: cfCountry ? String(cfCountry) : '',
    lat: 48.0196,
    lng: 66.9237,
    isp: '',
  };

  try {
    const endpoint = isLocal
      ? 'https://ipwho.is/?lang=ru'
      : `https://ipwho.is/${encodeURIComponent(ip)}?lang=ru`;
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const data = await res.json();
      if (data && data.success !== false) {
        geo = {
          ip: isLocal && data.ip ? `${data.ip} (локальный тест)` : (data.ip || ip),
          isLocal,
          city: normalizeCity(data.city),
          region: data.region || '',
          country: data.country || 'Не определена',
          countryCode: data.country_code || '',
          lat: typeof data.latitude === 'number' ? data.latitude : 48.0196,
          lng: typeof data.longitude === 'number' ? data.longitude : 66.9237,
          isp: data.connection?.isp || data.connection?.org || '',
        };
        ipGeoCache.set(ip, { ts: Date.now(), data: geo });
        return geo;
      }
    }
  } catch {
    // Fallback to ip-api.com below
  }

  try {
    const endpoint = isLocal
      ? 'http://ip-api.com/json/?lang=ru'
      : `http://ip-api.com/json/${encodeURIComponent(ip)}?lang=ru`;
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const data = await res.json();
      if (data && data.status === 'success') {
        geo = {
          ip: isLocal && data.query ? `${data.query} (локальный тест)` : (data.query || ip),
          isLocal,
          city: normalizeCity(data.city),
          region: data.regionName || '',
          country: data.country || 'Не определена',
          countryCode: data.countryCode || '',
          lat: typeof data.lat === 'number' ? data.lat : 48.0196,
          lng: typeof data.lon === 'number' ? data.lon : 66.9237,
          isp: data.isp || data.org || '',
        };
        ipGeoCache.set(ip, { ts: Date.now(), data: geo });
        return geo;
      }
    }
  } catch {
    // Offline or API rate limit fallback
  }

  return geo;
}

function recordCityStat(city, country, { incrementVisit = true, incrementGps = false } = {}) {
  const normalizedCity = normalizeCity(city);
  const nowIso = new Date().toISOString();

  if (!stats.cities[normalizedCity]) {
    stats.cities[normalizedCity] = {
      count: 0,
      gpsCount: 0,
      country: country || 'Казахстан',
      lastVisit: nowIso,
    };
  }
  if (incrementVisit) {
    stats.cities[normalizedCity].count += 1;
  }
  if (incrementGps) {
    stats.cities[normalizedCity].gpsCount += 1;
  }
  if (country && country !== 'Не определена') {
    stats.cities[normalizedCity].country = country;
  }
  stats.cities[normalizedCity].lastVisit = nowIso;
}

function decrementCityVisit(city) {
  const normalizedCity = normalizeCity(city);
  const entry = stats.cities[normalizedCity];
  if (!entry) return;
  entry.count = Math.max(0, Number(entry.count || 0) - 1);
  if (entry.count === 0 && Number(entry.gpsCount || 0) === 0) {
    delete stats.cities[normalizedCity];
  }
}

function getSortedCities() {
  return Object.entries(stats.cities)
    .map(([name, info]) => ({
      city: name,
      visits: Number(info.count || 0),
      gpsCount: Number(info.gpsCount || 0),
      country: info.country || '',
      lastVisit: info.lastVisit || '',
    }))
    .sort((a, b) => b.visits - a.visits || b.gpsCount - a.gpsCount);
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getAlmatyDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Almaty',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    year: map.year || String(date.getFullYear()),
    month: map.month || '01',
    day: map.day || '01',
    hour: map.hour || '00',
    minute: map.minute || '00',
  };
}

function ensureYearBucket(yearStr) {
  if (!stats.yearly[yearStr]) {
    stats.yearly[yearStr] = {
      totalVisits: 0,
      cities: {},
      visitors: {},
    };
  }
  return stats.yearly[yearStr];
}

function recordVisitorActivity({ visitorKey, ip, city, platform, yearStr, incrementVisit = true, incrementGps = false }) {
  const nowIso = new Date().toISOString();
  const normalizedCity = normalizeCity(city);

  if (!stats.visitors[visitorKey]) {
    stats.visitors[visitorKey] = {
      id: visitorKey,
      visits: 0,
      gpsCount: 0,
      lastIp: ip,
      lastCity: normalizedCity,
      lastPlatform: platform,
      firstSeen: nowIso,
      lastSeen: nowIso,
    };
  }
  const globalV = stats.visitors[visitorKey];
  if (incrementVisit) globalV.visits += 1;
  if (incrementGps) globalV.gpsCount += 1;
  globalV.lastIp = ip;
  globalV.lastCity = normalizedCity;
  if (platform) globalV.lastPlatform = platform;
  globalV.lastSeen = nowIso;

  const yearBucket = ensureYearBucket(yearStr);
  if (incrementVisit) {
    yearBucket.totalVisits += 1;
    yearBucket.cities[normalizedCity] = (yearBucket.cities[normalizedCity] || 0) + 1;
  }
  if (!yearBucket.visitors[visitorKey]) {
    yearBucket.visitors[visitorKey] = {
      id: visitorKey,
      visits: 0,
      gpsCount: 0,
      lastIp: ip,
      lastCity: normalizedCity,
      lastPlatform: platform,
    };
  }
  const yv = yearBucket.visitors[visitorKey];
  if (incrementVisit) yv.visits += 1;
  if (incrementGps) yv.gpsCount += 1;
  yv.lastIp = ip;
  yv.lastCity = normalizedCity;
  if (platform) yv.lastPlatform = platform;
}

function shiftYearlyCity(yearStr, oldCity, newCity) {
  const yearBucket = ensureYearBucket(yearStr);
  const prev = normalizeCity(oldCity);
  const next = normalizeCity(newCity);
  if (prev === next) return;
  if (yearBucket.cities[prev]) {
    yearBucket.cities[prev] = Math.max(0, yearBucket.cities[prev] - 1);
    if (yearBucket.cities[prev] === 0) delete yearBucket.cities[prev];
  }
  yearBucket.cities[next] = (yearBucket.cities[next] || 0) + 1;
}

function buildYearWinnerMessage(yearStr, isFinalAnnouncement = true) {
  const bucket = stats.yearly[yearStr];
  const header = isFinalAnnouncement
    ? `🏆🎉 <b>Итоги ${escapeHtml(yearStr)} года на QazaqMap — Победитель объявлен!</b>`
    : `🏆 <b>Лидеры ${escapeHtml(yearStr)} года на QazaqMap</b>`;

  if (!bucket || !bucket.totalVisits) {
    return `${header}\n\nЗа ${escapeHtml(yearStr)} год пока нет зафиксированных посещений.`;
  }

  const topVisitors = Object.values(bucket.visitors || {})
    .sort((a, b) => b.visits - a.visits || b.gpsCount - a.gpsCount);
  const topCities = Object.entries(bucket.cities || {})
    .sort((a, b) => b[1] - a[1]);

  const lines = [
    header,
    '',
    `📊 Всего визитов за ${escapeHtml(yearStr)} год: <b>${bucket.totalVisits}</b>`,
  ];

  if (topVisitors.length) {
    const winner = topVisitors[0];
    const shortId = winner.id.length > 14 ? `${winner.id.slice(0, 8)}…` : winner.id;
    lines.push(
      '',
      '👑 <b>Победитель (чаще всех пользовался сайтом):</b>',
      `• Пользователь: <code>${escapeHtml(shortId)}</code>`,
      `• Заходов: <b>${winner.visits}</b> (GPS: ${winner.gpsCount})`,
      `• Город: <b>${escapeHtml(winner.lastCity)}</b>`,
      `• Последний IP: <code>${escapeHtml(winner.lastIp)}</code>`,
      winner.lastPlatform ? `• Устройство: ${escapeHtml(winner.lastPlatform)}` : null
    );

    if (topVisitors.length > 1) {
      lines.push('', '🥇 <b>Топ активных пользователей года:</b>');
      topVisitors.slice(0, 5).forEach((v, idx) => {
        const tag = v.id.length > 12 ? `${v.id.slice(0, 8)}…` : v.id;
        lines.push(`${idx + 1}. <code>${escapeHtml(tag)}</code> (${escapeHtml(v.lastCity)}) — <b>${v.visits}</b> виз.`);
      });
    }
  }

  if (topCities.length) {
    lines.push('', '🏙 <b>Самые активные города года:</b>');
    topCities.slice(0, 5).forEach(([cityName, cnt], idx) => {
      lines.push(`${idx + 1}. <b>${escapeHtml(cityName)}</b> — ${cnt} виз.`);
    });
  }

  return lines.filter((l) => l !== null).join('\n');
}

async function checkYearEndWinnerAnnouncement() {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const { year, month, day, hour, minute } = getAlmatyDateParts();

  // 31 декабря в 23:55–23:59 по времени Казахстана объявляем победителя текущего года
  if (month === '12' && day === '31' && Number(hour) === 23 && Number(minute) >= 55) {
    if (!stats.announcedYears.includes(year)) {
      const msg = buildYearWinnerMessage(year, true);
      const res = await sendTelegramMessage(msg);
      if (res.sent) {
        stats.announcedYears.push(year);
        saveStats();
      }
    }
  }

  // Если сервер пропустил полночь 31 декабря — объявляем победителя прошедшего года при первом запуске
  const prevYear = String(Number(year) - 1);
  if (stats.yearly[prevYear] && stats.yearly[prevYear].totalVisits > 0 && !stats.announcedYears.includes(prevYear)) {
    const msg = buildYearWinnerMessage(prevYear, true);
    const res = await sendTelegramMessage(msg);
    if (res.sent) {
      stats.announcedYears.push(prevYear);
      saveStats();
    }
  }
}

function formatDeviceShort(ua = '') {
  if (!ua) return 'Неизвестно';
  if (/iPhone|iPad/i.test(ua)) return 'iOS (мобильное)';
  if (/Android/i.test(ua)) return 'Android (мобильное)';
  if (/Windows/i.test(ua)) return 'Windows (ПК)';
  if (/Macintosh|Mac OS/i.test(ua)) return 'macOS (ПК)';
  if (/Linux/i.test(ua)) return 'Linux';
  return ua.slice(0, 40);
}

function formatTopCitiesLine(limit = 5) {
  const top = getSortedCities().slice(0, limit);
  if (!top.length) return 'Пока нет данных';
  return top
    .map((item, idx) => `${idx + 1}. <b>${escapeHtml(item.city)}</b> — ${item.visits} (GPS: ${item.gpsCount})`)
    .join('\n');
}

function formatAlmatyTime(date = new Date()) {
  const formatted = date.toLocaleString('ru-RU', {
    timeZone: 'Asia/Almaty',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return formatted.replace(',', '');
}

function sanitizeDeviceInfo(raw = {}, reqHeaders = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const str = (val, fallback = 'недоступно', max = 64) =>
    typeof val === 'string' && val.trim() ? val.trim().slice(0, max) : fallback;

  const uaLang = String(reqHeaders['accept-language'] || '').split(',')[0].trim();
  return {
    battery: str(src.battery),
    screen: str(src.screen),
    platform: str(src.platform, formatDeviceShort(String(reqHeaders['user-agent'] || ''))),
    language: str(src.language, uaLang || 'неизвестно'),
    timezone: str(src.timezone),
    ram: str(src.ram),
    network: str(src.network),
    touch: Number.isFinite(Number(src.touch)) ? Number(src.touch) : 0,
  };
}

function formatIpBlockLines(geo, timeStr) {
  const locationLabel = [geo.country, geo.city].filter((v) => v && !v.startsWith('Не определ')).join(' / ') || 'Не определено';
  return [
    `🌍 IP: <code>${escapeHtml(geo.ip)}</code>`,
    `├─Местоположение по IP: ${escapeHtml(locationLabel)}`,
    geo.isp ? `├─Провайдер: ${escapeHtml(geo.isp)}` : null,
    `└─Время: ${escapeHtml(timeStr)}`,
  ].filter(Boolean);
}

function formatDeviceTelemetryLines(deviceInfo) {
  return [
    `🔋 Батарея: ${escapeHtml(deviceInfo.battery)}`,
    `🖥 Экран: ${escapeHtml(deviceInfo.screen)}`,
    `💻 Платформа: ${escapeHtml(deviceInfo.platform)}`,
    `🌐 Язык: ${escapeHtml(deviceInfo.language)}`,
    `🕒 Таймзона: ${escapeHtml(deviceInfo.timezone)}`,
    `🧠 RAM: ${escapeHtml(deviceInfo.ram)}`,
    `📶 Сеть: ${escapeHtml(deviceInfo.network)}`,
    `👆 Touch: ${escapeHtml(deviceInfo.touch)}`,
  ];
}

async function sendTelegramMessage(htmlText, chatId = TELEGRAM_CHAT_ID) {
  if (!TELEGRAM_BOT_TOKEN || !chatId) {
    return { sent: false, reason: 'not_configured' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlText,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json();
    if (!data.ok) {
      console.error('Telegram API error:', data.description);
      return { sent: false, reason: data.description };
    }
    return { sent: true };
  } catch (err) {
    console.error('Telegram send failed:', err.message);
    return { sent: false, reason: err.message };
  }
}

let pollingOffset = 0;
let pollingActive = false;

async function pollTelegramUpdates() {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_POLLING || pollingActive) return;
  pollingActive = true;
  console.log('Telegram Bot polling запущен (команды: /stats, /top, /id)');

  while (pollingActive) {
    try {
      const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates?offset=${pollingOffset}&timeout=25`;
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) {
        await sleep(4000);
        continue;
      }
      const data = await res.json();
      if (!data.ok || !Array.isArray(data.result)) {
        await sleep(4000);
        continue;
      }

      for (const update of data.result) {
        pollingOffset = update.update_id + 1;
        const msg = update.message;
        if (!msg || typeof msg.text !== 'string') continue;

        const incomingChatId = String(msg.chat.id);
        const cmd = msg.text.trim().split(/\s+/)[0].toLowerCase();

        if (cmd === '/id' || (!TELEGRAM_CHAT_ID && cmd === '/start')) {
          await sendTelegramMessage(
            `🆔 Ваш Chat ID: <code>${escapeHtml(incomingChatId)}</code>\nДобавьте его в <code>.env</code> как <code>TELEGRAM_CHAT_ID=${escapeHtml(incomingChatId)}</code> и перезапустите сервер.`,
            incomingChatId
          );
          continue;
        }

        if (TELEGRAM_CHAT_ID && incomingChatId !== TELEGRAM_CHAT_ID) {
          continue;
        }

        if (cmd === '/start' || cmd === '/stats' || cmd === '/top' || cmd === '/cities') {
          const text = [
            '📊 <b>Статистика QazaqMap (только для владельца)</b>',
            '',
            `👥 Всего визитов: <b>${stats.totalVisits}</b>`,
            `🌐 Уникальных IP: <b>${stats.uniqueIps.length}</b>`,
            `📍 Разрешили GPS: <b>${stats.gpsConfirmed}</b>`,
            '',
            '🏙 <b>Популярные города:</b>',
            formatTopCitiesLine(10),
            '',
            '🏆 Победитель года: /winner',
          ].join('\n');
          await sendTelegramMessage(text, incomingChatId);
        } else if (cmd === '/winner' || cmd === '/year') {
          const { year } = getAlmatyDateParts();
          await sendTelegramMessage(buildYearWinnerMessage(year, false), incomingChatId);
        }
      }
    } catch {
      await sleep(5000);
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJsonBody(req, limitBytes = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function serveStaticFile(reqPath, res) {
  let cleanPath = reqPath.split('?')[0];
  if (cleanPath === '/' || cleanPath === '') cleanPath = '/index.html';
  if (cleanPath === '/stats' || cleanPath === '/stats.html') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const resolvedPath = path.normalize(path.join(PUBLIC_DIR, cleanPath));
  if (!resolvedPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolvedPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolvedPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    });
    res.end(content);
  });
}

function isAuthorizedForStats(req, urlObj) {
  if (!STATS_KEY) return true;
  const keyParam = urlObj.searchParams.get('key') || '';
  const headerKey = req.headers['x-stats-key'] || '';
  return keyParam === STATS_KEY || headerKey === STATS_KEY;
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      telegramConfigured: Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID),
      totalVisits: stats.totalVisits,
    });
  }

  if (req.method === 'POST' && pathname === '/api/visit') {
    try {
      const body = await readJsonBody(req);
      const rawIp = extractClientIp(req);
      const geo = await lookupIpGeo(rawIp, req.headers);
      const ua = String(req.headers['user-agent'] || '');
      const referrer = typeof body.referrer === 'string' ? body.referrer.slice(0, 200) : '';
      const deviceInfo = sanitizeDeviceInfo(
        body.deviceInfo || { screen: body.screen },
        req.headers
      );
      const visitorId = typeof body.visitorId === 'string' && body.visitorId.trim()
        ? body.visitorId.trim().slice(0, 64)
        : '';
      const visitorKey = visitorId || geo.ip;
      const { year } = getAlmatyDateParts();

      const visitId = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      stats.totalVisits += 1;
      if (!stats.uniqueIps.includes(geo.ip)) {
        stats.uniqueIps.push(geo.ip);
        if (stats.uniqueIps.length > 10000) {
          stats.uniqueIps = stats.uniqueIps.slice(-10000);
        }
      }

      recordCityStat(geo.city, geo.country, { incrementVisit: true });
      recordVisitorActivity({
        visitorKey,
        ip: geo.ip,
        city: geo.city,
        platform: deviceInfo.platform,
        yearStr: year,
        incrementVisit: true,
      });
      const countryKey = geo.country || 'Не определена';
      stats.countries[countryKey] = (stats.countries[countryKey] || 0) + 1;

      const visitEntry = {
        id: visitId,
        visitorKey,
        year,
        time: nowIso,
        ip: geo.ip,
        city: geo.city,
        region: geo.region,
        country: geo.country,
        lat: geo.lat,
        lng: geo.lng,
        accuracy: null,
        altitude: null,
        address: '',
        source: 'ip',
        isp: geo.isp,
        device: formatDeviceShort(ua),
        deviceInfo,
      };

      stats.recentVisits.unshift(visitEntry);
      if (stats.recentVisits.length > 150) {
        stats.recentVisits = stats.recentVisits.slice(0, 150);
      }
      saveStats();

      const timeStr = formatAlmatyTime();
      const tgText = [
        '<b>Новый переход по сайту (IP)</b>',
        '',
        ...formatIpBlockLines(geo, timeStr),
        referrer ? `🔗 Источник: ${escapeHtml(referrer)}` : null,
        '',
        ...formatDeviceTelemetryLines(deviceInfo),
        '',
        '📊 <b>Топ городов:</b>',
        formatTopCitiesLine(5),
      ]
        .filter((line) => line !== null)
        .join('\n');

      const tgResult = await sendTelegramMessage(tgText);

      return sendJson(res, 200, {
        visitId,
        ip: geo.ip,
        city: geo.city,
        region: geo.region,
        country: geo.country,
        countryCode: geo.countryCode,
        lat: geo.lat,
        lng: geo.lng,
        isp: geo.isp,
        telegramSent: tgResult.sent,
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/location') {
    try {
      const body = await readJsonBody(req);
      const lat = Number(body.lat);
      const lng = Number(body.lng);
      const accuracy = body.accuracy != null ? Math.round(Number(body.accuracy)) : null;
      const altitude = body.altitude != null && Number.isFinite(Number(body.altitude))
        ? Number(body.altitude)
        : null;

      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return sendJson(res, 400, { error: 'Invalid coordinates' });
      }

      const rawIp = extractClientIp(req);
      const ipGeo = await lookupIpGeo(rawIp, req.headers);
      const resolvedCity = normalizeCity(body.city || ipGeo.city);
      const resolvedCountry = typeof body.country === 'string' && body.country.trim() ? body.country.trim() : ipGeo.country;
      const address = typeof body.address === 'string' ? body.address.trim().slice(0, 240) : '';
      const visitId = typeof body.visitId === 'string' ? body.visitId : '';
      const visitorId = typeof body.visitorId === 'string' && body.visitorId.trim()
        ? body.visitorId.trim().slice(0, 64)
        : '';

      const existing = visitId ? stats.recentVisits.find((v) => v.id === visitId) : null;
      const visitorKey = existing?.visitorKey || visitorId || ipGeo.ip;
      const { year } = getAlmatyDateParts();
      const deviceInfo = sanitizeDeviceInfo(
        body.deviceInfo || existing?.deviceInfo,
        req.headers
      );
      const isFirstGpsForVisit = !existing || existing.source !== 'gps';

      if (isFirstGpsForVisit) {
        stats.gpsConfirmed += 1;
      }

      if (existing) {
        const previousCity = existing.city;
        if (previousCity && previousCity !== resolvedCity) {
          decrementCityVisit(previousCity);
          shiftYearlyCity(existing.year || year, previousCity, resolvedCity);
          recordCityStat(resolvedCity, resolvedCountry, {
            incrementVisit: true,
            incrementGps: isFirstGpsForVisit,
          });
        } else {
          recordCityStat(resolvedCity, resolvedCountry, {
            incrementVisit: false,
            incrementGps: isFirstGpsForVisit,
          });
        }
        recordVisitorActivity({
          visitorKey,
          ip: ipGeo.ip,
          city: resolvedCity,
          platform: deviceInfo.platform,
          yearStr: existing.year || year,
          incrementVisit: false,
          incrementGps: isFirstGpsForVisit,
        });
        existing.city = resolvedCity;
        existing.country = resolvedCountry;
        existing.lat = lat;
        existing.lng = lng;
        existing.accuracy = accuracy;
        existing.altitude = altitude;
        existing.address = address;
        existing.source = 'gps';
        existing.deviceInfo = deviceInfo;
      } else {
        recordCityStat(resolvedCity, resolvedCountry, {
          incrementVisit: true,
          incrementGps: true,
        });
        recordVisitorActivity({
          visitorKey,
          ip: ipGeo.ip,
          city: resolvedCity,
          platform: deviceInfo.platform,
          yearStr: year,
          incrementVisit: true,
          incrementGps: true,
        });
        stats.recentVisits.unshift({
          id: visitId || crypto.randomUUID(),
          visitorKey,
          year,
          time: new Date().toISOString(),
          ip: ipGeo.ip,
          city: resolvedCity,
          region: ipGeo.region,
          country: resolvedCountry,
          lat,
          lng,
          accuracy,
          altitude,
          address,
          source: 'gps',
          isp: ipGeo.isp,
          device: formatDeviceShort(String(req.headers['user-agent'] || '')),
          deviceInfo,
        });
        if (stats.recentVisits.length > 150) {
          stats.recentVisits = stats.recentVisits.slice(0, 150);
        }
      }
      saveStats();

      const coordsStr = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
      const osmUrl = `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lng.toFixed(6)}#map=16/${lat.toFixed(6)}/${lng.toFixed(6)}`;
      const gmapsUrl = `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
      const timeStr = formatAlmatyTime();

      const tgText = [
        '<b>Новая геолокация</b>',
        '',
        ...formatIpBlockLines(ipGeo, timeStr),
        '',
        `📍 Координаты: <code>${coordsStr}</code>`,
        `├─Точность: ${accuracy != null ? `${accuracy} м` : 'недоступно'}`,
        `├─Высота: ${altitude != null ? `${altitude.toFixed(1)} м` : 'недоступно'}`,
        address ? `└─Адрес: ${escapeHtml(address)}` : `└─Город: ${escapeHtml(resolvedCity)}`,
        '',
        ...formatDeviceTelemetryLines(deviceInfo),
        '',
        `🗺 <a href="${gmapsUrl}">Google Maps</a> · <a href="${osmUrl}">OpenStreetMap</a>`,
        '📊 <b>Топ городов:</b>',
        formatTopCitiesLine(5),
      ].join('\n');

      const tgResult = await sendTelegramMessage(tgText);

      return sendJson(res, 200, {
        ok: true,
        city: resolvedCity,
        telegramSent: tgResult.sent,
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'GET') {
    return serveStaticFile(pathname, res);
  }

  res.writeHead(405);
  res.end('Method Not Allowed');
});

server.listen(PORT, () => {
  console.log(`QazaqMap запущен: http://localhost:${PORT}`);
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log('Telegram не настроен: укажите TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID в файле .env');
  } else {
    console.log('Telegram интеграция активна (статистика доступна только в боте).');
  }
  pollTelegramUpdates();
  checkYearEndWinnerAnnouncement();
  setInterval(checkYearEndWinnerAnnouncement, 60 * 1000);
});
