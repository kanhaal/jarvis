// Weather tool tests: schema, wttr.in primary, Open-Meteo fallback, safety guard, default location. Run: npm test
import assert from 'node:assert/strict';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createWeatherTools, fetchWeather, formatWeather } from '../weather.mjs';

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

console.log('weather tests: passed');
