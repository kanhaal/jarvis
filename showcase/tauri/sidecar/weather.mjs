// Weather tool using wttr.in JSON as primary source and Open-Meteo (geocoding + forecast) as automatic fallback.
// Every outbound URL passes through safety.mjs checkFetch before the request is sent.
import { z } from 'zod';
import { BLOCK, checkFetch } from './safety.mjs';

export const WMO_CODES = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  56: 'Light freezing drizzle',
  57: 'Dense freezing drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  66: 'Light freezing rain',
  67: 'Heavy freezing rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  85: 'Slight snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

const COMPASS_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const degToCompass = (deg) => {
  const n = Number(deg);
  if (!Number.isFinite(n)) return '';
  return COMPASS_DIRS[Math.round(((n % 360) + 360) % 360 / 45) % 8];
};

/** Best-effort city/region hint from the local IANA timezone (e.g. Asia/Bahrain -> Bahrain). */
export function timezoneLocationHint() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (!tz || /^(?:UTC|GMT|Etc\/)/i.test(tz)) return '';
    const part = tz.split('/').pop() || '';
    return part.replace(/_/g, ' ').trim();
  } catch {
    return '';
  }
}

let geoCache = null;
const GEO_TTL_MS = 30 * 60_000;
export function resetGeoCache() { geoCache = null; }

export function formatWeather(report) {
  const lines = [
    `${report.location}: ${report.condition}, ${report.tempC}°C (feels like ${report.feelsLikeC}°C)`,
    `Humidity ${report.humidity}%, wind ${report.windKmph} km/h${report.windDir ? ` ${report.windDir}` : ''}`,
  ];
  if (Array.isArray(report.forecast) && report.forecast.length) {
    lines.push('Forecast:');
    for (const day of report.forecast) {
      const cond = day.condition ? ` — ${day.condition}` : '';
      const rain = day.rainChance > 0 ? ` (${day.rainChance}% rain)` : '';
      lines.push(`- ${day.date}: ${day.minC}°C to ${day.maxC}°C${cond}${rain}`);
    }
  }
  return lines.join('\n');
}

const guardedJson = async (url, { doFetch, guard, timeoutMs }) => {
  const v = await guard(url);
  if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
  const res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Weather request failed (HTTP ${res.status}).`);
  return res.json();
};

async function detectLocationByIp({ doFetch, guard, timeoutMs }) {
  if (geoCache && Date.now() - geoCache.at < GEO_TTL_MS) return geoCache;
  let blockedErr = null;
  const providers = [
    async () => {
      const d = await guardedJson('https://get.geojs.io/v1/ip/geo.json', { doFetch, guard, timeoutMs });
      const lat = Number(d?.latitude);
      const lon = Number(d?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('Incomplete geojs response.');
      const place = [d?.city, d?.country].filter(Boolean).join(', ') || 'Current location';
      return { latitude: lat, longitude: lon, place };
    },
    async () => {
      const d = await guardedJson('https://ipwho.is/', { doFetch, guard, timeoutMs });
      if (d?.success === false) throw new Error('ipwho lookup failed.');
      const lat = Number(d?.latitude);
      const lon = Number(d?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('Incomplete ipwho response.');
      const place = [d?.city, d?.country].filter(Boolean).join(', ') || 'Current location';
      return { latitude: lat, longitude: lon, place };
    },
  ];
  for (const run of providers) {
    try {
      const hit = await run();
      geoCache = { ...hit, at: Date.now() };
      return geoCache;
    } catch (err) {
      if (/^Blocked for safety:/.test(err?.message ?? '')) blockedErr = err;
    }
  }
  if (blockedErr) throw blockedErr;
  return null;
}

async function fetchOpenMeteoByCoords(lat, lon, place, count, { doFetch, guard, timeoutMs }) {
  const fcUrl = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&forecast_days=${count}&timezone=auto`;
  const fc = await guardedJson(fcUrl, { doFetch, guard, timeoutMs });
  const cur = fc?.current;
  if (!cur) throw new Error('Could not parse Open-Meteo forecast.');
  const daily = fc?.daily ?? {};
  const forecast = (daily.time ?? []).slice(0, count).map((date, i) => {
    const rainRaw = daily.precipitation_probability_max?.[i];
    const rainChance = Number.isFinite(Number(rainRaw)) ? Math.round(Number(rainRaw)) : 0;
    return {
      date,
      minC: Math.round(Number(daily.temperature_2m_min?.[i])),
      maxC: Math.round(Number(daily.temperature_2m_max?.[i])),
      condition: WMO_CODES[daily.weather_code?.[i]] || 'Unknown',
      ...(rainChance > 0 ? { rainChance } : {}),
    };
  });
  return {
    source: 'open-meteo',
    location: place,
    condition: WMO_CODES[cur.weather_code] || 'Unknown',
    tempC: Math.round(Number(cur.temperature_2m)),
    feelsLikeC: Math.round(Number(cur.apparent_temperature)),
    humidity: Math.round(Number(cur.relative_humidity_2m)),
    windKmph: Math.round(Number(cur.wind_speed_10m)),
    windDir: degToCompass(cur.wind_direction_10m),
    forecast,
  };
}

async function fetchOpenMeteoByName(name, count, { doFetch, guard, timeoutMs }) {
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en&format=json`;
  const geo = await guardedJson(geoUrl, { doFetch, guard, timeoutMs });
  const hit = geo?.results?.[0];
  if (!hit) throw new Error(`Could not find weather for "${name}".`);
  const place = [hit.name, hit.country].filter(Boolean).join(', ') || name;
  return fetchOpenMeteoByCoords(hit.latitude, hit.longitude, place, count, { doFetch, guard, timeoutMs });
}

export async function fetchWeather(
  location,
  { days = 1, fetch: doFetch = (...a) => fetch(...a), guard = checkFetch, timeoutMs = 3500, tzHint = timezoneLocationHint } = {},
) {
  const loc = String(location ?? '').trim();
  const count = Math.max(1, Math.min(3, Math.round(Number(days) || 1)));
  const wttrUrl = `https://wttr.in/${loc ? encodeURIComponent(loc) : ''}?format=j1`;

  let primaryErr = null;
  try {
    const data = await guardedJson(wttrUrl, { doFetch, guard, timeoutMs });
    const cur = data?.current_condition?.[0];
    const area = data?.nearest_area?.[0];
    if (!cur) throw new Error('Incomplete weather data.');
    const place = [area?.areaName?.[0]?.value, area?.country?.[0]?.value].filter(Boolean).join(', ') || loc || 'Current location';
    const forecast = Array.isArray(data?.weather)
      ? data.weather.slice(0, count).map((w) => ({
          date: w.date,
          minC: Number(w.mintempC),
          maxC: Number(w.maxtempC),
          condition: w.hourly?.[4]?.weatherDesc?.[0]?.value || '',
        }))
      : [];
    return {
      source: 'wttr.in',
      location: place,
      condition: cur.weatherDesc?.[0]?.value || 'Unknown',
      tempC: Number(cur.temp_C),
      feelsLikeC: Number(cur.FeelsLikeC),
      humidity: Number(cur.humidity),
      windKmph: Number(cur.windspeedKmph),
      windDir: cur.winddir16Point || '',
      forecast,
    };
  } catch (err) {
    if (/^Blocked for safety:/.test(err?.message ?? '')) throw err;
    primaryErr = err;
  }

  // Fallback for explicit city: Open-Meteo geocoding + forecast (no API key required).
  if (loc) {
    return fetchOpenMeteoByName(loc, count, { doFetch, guard, timeoutMs });
  }

  // Fallback when location omitted: IP geolocation -> Open-Meteo coords, then local timezone city hint.
  const ipGeo = await detectLocationByIp({ doFetch, guard, timeoutMs });
  if (ipGeo) {
    return fetchOpenMeteoByCoords(ipGeo.latitude, ipGeo.longitude, ipGeo.place, count, { doFetch, guard, timeoutMs });
  }
  const hinted = typeof tzHint === 'function' ? String(tzHint() ?? '').trim() : '';
  if (hinted) {
    return fetchOpenMeteoByName(hinted, count, { doFetch, guard, timeoutMs });
  }
  throw new Error(primaryErr?.message || 'Could not fetch weather right now.');
}

export function createWeatherTools({ defaultLocation = () => '', fetch: doFetch, guard = checkFetch } = {}) {
  return [{
    name: 'get_weather',
    description: "Get the real-time current weather and optional 1 to 3 day forecast. Omit location to automatically detect the user's current city (or uses saved default location).",
    parameters: z.object({
      location: z.string().optional(),
      days: z.number().int().min(1).max(3).optional(),
    }),
    execute: async ({ location, days }) => {
      const target = String(location ?? '').trim() || String(defaultLocation() ?? '').trim();
      const report = await fetchWeather(target, { days, fetch: doFetch, guard });
      return formatWeather(report);
    },
  }];
}
