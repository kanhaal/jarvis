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

export function createWorkflows({ dir, home, openTarget, secondBrainDir = () => '' } = {}) {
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

  async function save({ name, description = '', steps }) {
    const trimmed = String(name ?? '').trim();
    const v = checkWorkflow({ name: trimmed, steps }, home);
    if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
    const custom = loadCustom();
    const cleanSteps = steps.map((s) => ({
      kind: s.kind,
      target: String(s.target).trim(),
      ...(s.app ? { app: String(s.app).trim() } : {}),
    }));
    const entry = { name: trimmed, description: String(description ?? '').trim(), steps: cleanSteps };
    custom[keyOf(trimmed)] = entry;
    await writeJson(file, custom);
    return entry;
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

  async function run(name) {
    const wf = get(name);
    if (!wf) {
      const names = list().map((w) => w.name).join(', ');
      throw new Error(`No workflow found for "${name}". Available workflows: ${names}.`);
    }
    const steps = wf.steps.map((s) => ({ ...s }));
    if (wf.builtin && keyOf(wf.name) === 'research') {
      const brain = String(secondBrainDir() ?? '').trim();
      if (brain && !steps.some((s) => s.target === brain)) {
        steps.push({ kind: 'folder', target: brain });
      }
    }
    const v = checkWorkflow({ name: wf.name, steps }, home);
    if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);

    const results = [];
    for (const step of steps) {
      try {
        await openTarget(step.target, step.app);
        results.push({ ok: true, target: step.target });
      } catch (err) {
        results.push({ ok: false, target: step.target, error: err?.message || String(err) });
      }
    }
    const opened = results.filter((r) => r.ok).map((r) => r.target);
    const failed = results.filter((r) => !r.ok).map((r) => `${r.target} (${r.error})`);
    const parts = [`Ran workflow "${wf.name}".`];
    if (opened.length) parts.push(`Opened: ${opened.join(', ')}.`);
    if (failed.length) parts.push(`Couldn't open: ${failed.join('; ')}.`);
    return { workflow: wf.name, opened, failed, text: parts.join(' ') };
  }

  return { list, get, save, remove, run };
}

export function createWorkflowTools({ workflows }) {
  return [
    {
      name: 'run_workflow',
      description: 'Run a named workspace workflow (for example "coding", "research", "video", or a custom workflow) to open its apps, links, and folders.',
      parameters: z.object({ name: z.string() }),
      execute: async ({ name }) => (await workflows.run(name)).text,
    },
    {
      name: 'manage_workflow',
      description: 'List, save (create or override), or delete custom workspace workflows.',
      parameters: z.object({
        action: z.enum(['list', 'save', 'delete']),
        name: z.string().optional(),
        description: z.string().optional(),
        steps: z.array(z.object({
          kind: z.enum(['url', 'app', 'folder']),
          target: z.string(),
          app: z.string().optional(),
        })).max(12).optional(),
      }),
      execute: async ({ action, name, description, steps }) => {
        if (action === 'list') {
          const items = workflows.list();
          return items.map((w) => `- ${w.name}${w.builtin ? ' (built-in)' : ''}: ${w.description || w.steps.map((s) => s.target).join(', ')}`).join('\n');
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
