// Weather tool tests: schema, wttr.in primary, Open-Meteo fallback, safety guard, default location. Run: npm test
import assert from 'node:assert/strict';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createWeatherTools, fetchWeather, formatWeather, resetGeoCache } from '../weather.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Schema & Live declarations: flat, no string formats.
{
  const tools = createWeatherTools();
  assert.equal(hasFormat(resolveToolSchema(tools[0])), false, 'get_weather has no string format');
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), ['get_weather']);
}

// Primary wttr.in JSON parsing & formatting (1-day & 3-day).
{
  const wttrBody = {
    current_condition: [{ temp_C: '24', FeelsLikeC: '25', humidity: '55', windspeedKmph: '14', winddir16Point: 'NW', weatherDesc: [{ value: 'Partly cloudy' }] }],
    nearest_area: [{ areaName: [{ value: 'Manama' }], country: [{ value: 'Bahrain' }] }],
    weather: [
      { date: '2026-12-23', mintempC: '19', maxtempC: '26', hourly: [{}, {}, {}, {}, { weatherDesc: [{ value: 'Sunny' }] }] },
      { date: '2026-12-24', mintempC: '18', maxtempC: '25', hourly: [{}, {}, {}, {}, { weatherDesc: [{ value: 'Clear' }] }] },
      { date: '2026-12-25', mintempC: '17', maxtempC: '24', hourly: [{}, {}, {}, {}, { weatherDesc: [{ value: 'Cloudy' }] }] },
    ],
  };
  const report = await fetchWeather('Manama', {
    days: 3,
    guard: async () => ({ level: 'safe' }),
    fetch: async () => ({ ok: true, json: async () => wttrBody }),
  });
  assert.equal(report.source, 'wttr.in');
  assert.equal(report.location, 'Manama, Bahrain');
  assert.equal(report.forecast.length, 3);
  const text = formatWeather(report);
  assert.match(text, /Manama, Bahrain: Partly cloudy, 24°C \(feels like 25°C\)/);
  assert.match(text, /2026-12-25: 17°C to 24°C — Cloudy/);
}

// Automatic Open-Meteo fallback when wttr.in returns 500.
{
  const seen = [];
  const report = await fetchWeather('London', {
    days: 2,
    guard: async (u) => { seen.push(u); return { level: 'safe' }; },
    fetch: async (url) => {
      if (url.includes('wttr.in')) return { ok: false, status: 500 };
      if (url.includes('geocoding-api.open-meteo.com')) {
        return { ok: true, json: async () => ({ results: [{ name: 'London', country: 'United Kingdom', latitude: 51.5, longitude: -0.12 }] }) };
      }
      if (url.includes('api.open-meteo.com')) {
        return {
          ok: true,
          json: async () => ({
            current: { temperature_2m: 11.4, apparent_temperature: 9.2, relative_humidity_2m: 81, weather_code: 61, wind_speed_10m: 18.6 },
            daily: { time: ['2026-12-23', '2026-12-24'], temperature_2m_min: [7.1, 6.4], temperature_2m_max: [12.3, 11.0], weather_code: [61, 3] },
          }),
        };
      }
      throw new Error(`unexpected url ${url}`);
    },
  });
  assert.equal(report.source, 'open-meteo');
  assert.equal(report.location, 'London, United Kingdom');
  assert.equal(report.condition, 'Slight rain');
  assert.equal(report.forecast.length, 2);
  assert.equal(report.forecast[1].condition, 'Overcast');
  assert.equal(seen.length, 3, 'every outbound URL passed through safety guard');
}

// Safety guard blocks private/unsafe URL.
{
  await assert.rejects(
    fetchWeather('Tokyo', {
      guard: async () => ({ level: 'block', reason: 'local address' }),
      fetch: async () => { throw new Error('must not fetch'); },
    }),
    /Blocked for safety: local address/,
  );
}

// Default location fallback via tool.
{
  let requested = '';
  const [tool] = createWeatherTools({
    defaultLocation: () => 'Edinburgh',
    guard: async () => ({ level: 'safe' }),
    fetch: async (url) => {
      requested = url;
      return {
        ok: true,
        json: async () => ({
          current_condition: [{ temp_C: '8', FeelsLikeC: '5', humidity: '70', windspeedKmph: '20', winddir16Point: 'W', weatherDesc: [{ value: 'Windy' }] }],
          nearest_area: [{ areaName: [{ value: 'Edinburgh' }], country: [{ value: 'UK' }] }],
          weather: [],
        }),
      };
    },
  });
  const out = await tool.execute({});
  assert.match(requested, /Edinburgh/);
  assert.match(out, /Edinburgh, UK: Windy, 8°C/);
}

// Auto-location when location is omitted: wttr.in 503 -> geojs.io -> Open-Meteo coords (+ cache hit).
{
  resetGeoCache();
  let geoHits = 0;
  const fakeFetch = async (url) => {
    if (url.includes('wttr.in')) return { ok: false, status: 503 };
    if (url.includes('get.geojs.io')) {
      geoHits++;
      return { ok: true, json: async () => ({ latitude: '26.2285', longitude: '50.5860', city: 'Manama', country: 'Bahrain' }) };
    }
    if (url.includes('api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          current: { temperature_2m: 22.1, apparent_temperature: 22.5, relative_humidity_2m: 50, weather_code: 0, wind_speed_10m: 12.2, wind_direction_10m: 315 },
          daily: { time: ['2027-01-01'], temperature_2m_min: [17], temperature_2m_max: [24], weather_code: [1], precipitation_probability_max: [20] },
        }),
      };
    }
    throw new Error(`unexpected url ${url}`);
  };
  const r1 = await fetchWeather('', { guard: async () => ({ level: 'safe' }), fetch: fakeFetch });
  assert.equal(r1.source, 'open-meteo');
  assert.equal(r1.location, 'Manama, Bahrain');
  assert.equal(r1.windDir, 'NW');
  assert.match(formatWeather(r1), /\(20% rain\)/);
  assert.equal(geoHits, 1);

  await fetchWeather('', { guard: async () => ({ level: 'safe' }), fetch: fakeFetch });
  assert.equal(geoHits, 1, 'geo cache reused on second lookup');
}

// ipwho.is fallback when geojs.io fails.
{
  resetGeoCache();
  const report = await fetchWeather('', {
    guard: async () => ({ level: 'safe' }),
    fetch: async (url) => {
      if (url.includes('wttr.in') || url.includes('get.geojs.io')) return { ok: false, status: 502 };
      if (url.includes('ipwho.is')) return { ok: true, json: async () => ({ success: true, latitude: 25.2, longitude: 55.27, city: 'Dubai', country: 'UAE' }) };
      if (url.includes('api.open-meteo.com')) {
        return { ok: true, json: async () => ({ current: { temperature_2m: 27, apparent_temperature: 28, relative_humidity_2m: 40, weather_code: 0, wind_speed_10m: 10, wind_direction_10m: 90 }, daily: { time: [], temperature_2m_min: [], temperature_2m_max: [], weather_code: [] } }) };
      }
      throw new Error(`unexpected ${url}`);
    },
  });
  assert.equal(report.location, 'Dubai, UAE');
  assert.equal(report.windDir, 'E');
}

// Timezone city fallback when both IP geolocation providers fail.
{
  resetGeoCache();
  const report = await fetchWeather('', {
    tzHint: () => 'Bahrain',
    guard: async () => ({ level: 'safe' }),
    fetch: async (url) => {
      if (url.includes('wttr.in') || url.includes('get.geojs.io') || url.includes('ipwho.is')) return { ok: false, status: 500 };
      if (url.includes('geocoding-api.open-meteo.com')) {
        return { ok: true, json: async () => ({ results: [{ name: 'Manama', country: 'Bahrain', latitude: 26.2, longitude: 50.5 }] }) };
      }
      if (url.includes('api.open-meteo.com')) {
        return { ok: true, json: async () => ({ current: { temperature_2m: 21, apparent_temperature: 21, relative_humidity_2m: 55, weather_code: 2, wind_speed_10m: 15, wind_direction_10m: 0 }, daily: { time: [], temperature_2m_min: [], temperature_2m_max: [], weather_code: [] } }) };
      }
      throw new Error(`unexpected ${url}`);
    },
  });
  assert.equal(report.location, 'Manama, Bahrain');
  assert.equal(report.condition, 'Partly cloudy');
}

// Safety guard blocking IP geo URL propagates.
{
  resetGeoCache();
  await assert.rejects(
    fetchWeather('', {
      guard: async (u) => (u.includes('geojs.io') || u.includes('ipwho.is') ? { level: 'block', reason: 'blocked geo' } : { level: 'safe' }),
      fetch: async () => ({ ok: false, status: 500 }),
    }),
    /Blocked for safety: blocked geo/,
  );
}

console.log('weather tests: passed');
