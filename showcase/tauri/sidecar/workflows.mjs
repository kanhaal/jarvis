// Custom workspace workflows (named sets of apps, URLs, and folders opened together).
// Every workflow name and step is validated via safety.mjs checkWorkflow before saving and before running.
import path from 'node:path';
import { z } from 'zod';
import { BLOCK, checkWorkflow } from './safety.mjs';
import { readJson, writeJson } from './store.mjs';

export const BUILTIN_WORKFLOWS = {
  coding: {
    name: 'coding',
    description: 'Open Visual Studio Code and GitHub',
    builtin: true,
    steps: [
      { kind: 'app', target: 'Visual Studio Code' },
      { kind: 'url', target: 'https://github.com' },
    ],
  },
  research: {
    name: 'research',
    description: 'Open Google Scholar and ChatGPT (plus your Second Brain if set)',
    builtin: true,
    steps: [
      { kind: 'url', target: 'https://scholar.google.com' },
      { kind: 'url', target: 'https://chatgpt.com' },
    ],
  },
  video: {
    name: 'video',
    description: 'Open YouTube and Instagram for video production',
    builtin: true,
    steps: [
      { kind: 'url', target: 'https://www.youtube.com' },
      { kind: 'url', target: 'https://www.instagram.com' },
    ],
  },
};

const keyOf = (name) => String(name ?? '').trim().toLowerCase();
const VAR_TOKEN_RE = /\{\{([a-zA-Z0-9_]{1,32})\}\}/g;

function resolveVars(str, vars, requiredSet) {
  if (typeof str !== 'string') return str;
  return str.replace(VAR_TOKEN_RE, (_m, name) => {
    if (Object.hasOwn(vars, name) && vars[name] != null && String(vars[name]).trim() !== '') {
      return String(vars[name]).trim();
    }
    requiredSet.add(name);
    return `{{${name}}}`;
  });
}

const SENSITIVE_WF_APP = /1password|bitwarden|keepass|keychain|lastpass|dashlane|enpass|authy|authenticator|credential manager/i;
const OWN_WF_APP = /^jarvis$/i;

export function createWorkflows({
  dir,
  home,
  openTarget,
  focusWindow = null,
  runSystem = null,
  runMedia = null,
  listWindows = null,
  secondBrainDir = () => '',
} = {}) {
  const file = path.join(dir, 'workflows.json');

  const loadCustom = () => {
    const raw = readJson(file);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  };

  const merged = () => {
    const map = new Map();
    for (const wf of Object.values(BUILTIN_WORKFLOWS)) map.set(keyOf(wf.name), { ...wf, steps: wf.steps.map((s) => ({ ...s })) });
    for (const [k, wf] of Object.entries(loadCustom())) {
      if (wf && typeof wf === 'object' && wf.name) map.set(keyOf(k), { ...wf, builtin: false });
    }
    return map;
  };

  function list() {
    return [...merged().values()];
  }

  function get(name) {
    return merged().get(keyOf(name)) ?? null;
  }

  function sanitizeStep(s) {
    const kind = String(s.kind ?? '').trim();
    if (kind === 'wait') return { kind: 'wait', seconds: Number(s.seconds) };
    if (kind === 'system') {
      return {
        kind: 'system',
        action: String(s.action ?? '').trim(),
        ...(s.level != null ? { level: Number(s.level) } : {}),
        ...(s.app ? { app: String(s.app).trim() } : {}),
      };
    }
    if (kind === 'media') {
      return {
        kind: 'media',
        action: String(s.action ?? '').trim(),
        ...(s.service ? { service: String(s.service).trim() } : {}),
        ...(s.query ? { query: String(s.query).trim() } : {}),
      };
    }
    if (kind === 'focus_window') {
      return {
        kind: 'focus_window',
        target: String(s.target ?? '').trim(),
        ...(s.win_action ? { win_action: String(s.win_action).trim() } : {}),
      };
    }
    return {
      kind,
      target: String(s.target ?? '').trim(),
      ...(s.app ? { app: String(s.app).trim() } : {}),
    };
  }

  async function save({ name, description = '', steps }) {
    const trimmed = String(name ?? '').trim();
    const v = checkWorkflow({ name: trimmed, steps }, home);
    if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
    const custom = loadCustom();
    const cleanSteps = steps.map(sanitizeStep);
    const entry = { name: trimmed, description: String(description ?? '').trim(), steps: cleanSteps };
    custom[keyOf(trimmed)] = entry;
    await writeJson(file, custom);
    return entry;
  }

  async function captureCurrent({ name, description = '' }) {
    if (typeof listWindows !== 'function') {
      throw new Error('Listing open windows is unavailable on this platform.');
    }
    const wins = await listWindows();
    const seen = new Set();
    const steps = [];
    for (const w of Array.isArray(wins) ? wins : []) {
      const app = String(w?.app ?? '').trim();
      if (!app || OWN_WF_APP.test(app) || SENSITIVE_WF_APP.test(app) || SENSITIVE_WF_APP.test(String(w?.title ?? ''))) continue;
      const k = app.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      steps.push({ kind: 'app', target: app });
      if (steps.length >= 12) break;
    }
    if (!steps.length) throw new Error('No open apps found to capture into a workflow.');
    return save({
      name,
      description: description || `Captured workspace (${steps.map((s) => s.target).join(', ')})`,
      steps,
    });
  }

  async function remove(name) {
    const k = keyOf(name);
    const custom = loadCustom();
    if (!Object.hasOwn(custom, k)) {
      if (Object.hasOwn(BUILTIN_WORKFLOWS, k)) {
        throw new Error(`"${BUILTIN_WORKFLOWS[k].name}" is a built-in workflow and can't be deleted.`);
      }
      throw new Error(`No custom workflow named "${name}".`);
    }
    delete custom[k];
    await writeJson(file, custom);
    return Object.hasOwn(BUILTIN_WORKFLOWS, k)
      ? `Reset "${BUILTIN_WORKFLOWS[k].name}" back to the built-in default.`
      : `Deleted workflow "${name}".`;
  }

  async function run(name, vars = {}) {
    const wf = get(name);
    if (!wf) {
      const names = list().map((w) => w.name).join(', ');
      throw new Error(`No workflow found for "${name}". Available workflows: ${names}.`);
    }
    const varMap = vars && typeof vars === 'object' && !Array.isArray(vars) ? vars : {};
    const missing = new Set();
    const steps = wf.steps.map((s) => {
      const copy = { ...s };
      if (copy.target != null) copy.target = resolveVars(copy.target, varMap, missing);
      if (copy.app != null) copy.app = resolveVars(copy.app, varMap, missing);
      if (copy.query != null) copy.query = resolveVars(copy.query, varMap, missing);
      return copy;
    });
    if (missing.size) {
      throw new Error(`Workflow "${wf.name}" needs variable(s): ${[...missing].join(', ')}.`);
    }
    if (wf.builtin && keyOf(wf.name) === 'research') {
      const brain = String(secondBrainDir() ?? '').trim();
      if (brain && !steps.some((s) => s.target === brain)) {
        steps.push({ kind: 'folder', target: brain });
      }
    }
    // Always re-validate RESOLVED steps before running anything.
    const v = checkWorkflow({ name: wf.name, steps }, home);
    if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);

    const results = [];
    for (const step of steps) {
      try {
        if (step.kind === 'wait') {
          await new Promise((r) => setTimeout(r, Math.round(Number(step.seconds) * 1000)));
          results.push({ ok: true, target: `waited ${step.seconds}s` });
        } else if (step.kind === 'focus_window') {
          if (typeof focusWindow !== 'function') throw new Error('focus_window unavailable');
          const r = await focusWindow(step.target, step.win_action || 'focus');
          if (r?.ok === false) throw new Error(`couldn't focus ${step.target}`);
          results.push({ ok: true, target: `${step.win_action || 'focus'} ${step.target}` });
        } else if (step.kind === 'system') {
          if (typeof runSystem !== 'function') throw new Error('system actions unavailable');
          await runSystem(step);
          results.push({ ok: true, target: `system:${step.action}` });
        } else if (step.kind === 'media') {
          if (typeof runMedia !== 'function') throw new Error('media actions unavailable');
          await runMedia(step);
          results.push({ ok: true, target: `media:${step.action}` });
        } else {
          await openTarget(step.target, step.app);
          results.push({ ok: true, target: step.target });
        }
      } catch (err) {
        results.push({ ok: false, target: step.target || step.action || step.kind, error: err?.message || String(err) });
      }
    }
    const opened = results.filter((r) => r.ok).map((r) => r.target);
    const failed = results.filter((r) => !r.ok).map((r) => `${r.target} (${r.error})`);
    const parts = [`Ran workflow "${wf.name}".`];
    if (opened.length) parts.push(`Opened: ${opened.join(', ')}.`);
    if (failed.length) parts.push(`Couldn't open: ${failed.join('; ')}.`);
    return { workflow: wf.name, opened, failed, text: parts.join(' ') };
  }

  return { list, get, save, captureCurrent, remove, run };
}

export function createWorkflowTools({ workflows }) {
  return [
    {
      name: 'run_workflow',
      description: 'Run a named workspace workflow (for example "coding", "research", "video", or a custom workflow). Pass vars: [{key, value}] when the workflow contains {{var}} placeholders.',
      parameters: z.object({
        name: z.string(),
        vars: z.array(z.object({ key: z.string().min(1).max(32), value: z.string().max(200) })).max(10).optional(),
      }),
      execute: async ({ name, vars }) => {
        const map = {};
        if (Array.isArray(vars)) {
          for (const kv of vars) if (kv?.key) map[kv.key] = kv.value;
        }
        return (await workflows.run(name, map)).text;
      },
    },
    {
      name: 'manage_workflow',
      description: 'List, save (create or override), delete, or capture_current open windows as a workspace workflow. Step kinds: url, app, folder, focus_window, wait (0.2..10s), system (safe actions except quit_jarvis), media (safe actions).',
      parameters: z.object({
        action: z.enum(['list', 'save', 'delete', 'capture_current']),
        name: z.string().optional(),
        description: z.string().optional(),
        steps: z.array(z.object({
          kind: z.enum(['url', 'app', 'folder', 'focus_window', 'wait', 'system', 'media']),
          target: z.string().optional(),
          app: z.string().optional(),
          win_action: z.string().optional(),
          seconds: z.number().optional(),
          action: z.string().optional(),
          level: z.number().optional(),
          service: z.string().optional(),
          query: z.string().optional(),
        })).max(12).optional(),
      }),
      execute: async ({ action, name, description, steps }) => {
        if (action === 'list') {
          const items = workflows.list();
          return items.map((w) => `- ${w.name}${w.builtin ? ' (built-in)' : ''}: ${w.description || w.steps.map((s) => s.target || s.action || s.kind).join(', ')}`).join('\n');
        }
        if (action === 'capture_current') {
          const saved = await workflows.captureCurrent({ name, description });
          return `Captured workflow "${saved.name}" with ${saved.steps.length} app(s): ${saved.steps.map((s) => s.target).join(', ')}.`;
        }
        if (action === 'save') {
          const saved = await workflows.save({ name, description, steps });
          return `Saved workflow "${saved.name}" with ${saved.steps.length} step(s).`;
        }
        return workflows.remove(name);
      },
    },
  ];
}
