// Workspace workflows tests: schema, built-ins, Second Brain inclusion, persistence, safety, partial failures. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { BUILTIN_WORKFLOWS, createWorkflows, createWorkflowTools } from '../workflows.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wf-'));
try {
  const home = path.join(tmp, 'home');
  const brain = path.join(home, 'Brain');
  fs.mkdirSync(brain, { recursive: true });
  const opened = [];
  const wf = createWorkflows({
    dir: tmp,
    home,
    secondBrainDir: () => brain,
    openTarget: async (target, app) => {
      if (target === 'MissingApp') throw new Error('not installed');
      opened.push({ target, app });
    },
  });

  // Schema & Live declarations: flat, no string formats.
  const tools = createWorkflowTools({ workflows: wf });
  for (const t of tools) {
    assert.equal(hasFormat(resolveToolSchema(t)), false, `${t.name} has no string format`);
  }
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), ['run_workflow', 'manage_workflow']);

  // Built-in workflows + Second Brain folder added to research.
  assert.ok(BUILTIN_WORKFLOWS.coding && BUILTIN_WORKFLOWS.research && BUILTIN_WORKFLOWS.video);
  const res = await wf.run('Research');
  assert.ok(opened.some((x) => x.target === 'https://scholar.google.com'));
  assert.ok(opened.some((x) => x.target === brain));
  assert.match(res.text, /Ran workflow "research"/);

  // manage_workflow save/list/delete + persistence.
  const [runTool, manageTool] = tools;
  await manageTool.execute({
    action: 'save',
    name: 'Design',
    description: 'Open Figma and refs',
    steps: [
      { kind: 'app', target: 'MissingApp' },
      { kind: 'url', target: 'https://www.figma.com' },
    ],
  });
  const listed = await manageTool.execute({ action: 'list' });
  assert.match(listed, /Design: Open Figma and refs/);

  // Partial failure resilience: MissingApp fails, figma still opens.
  opened.length = 0;
  const designOut = await runTool.execute({ name: 'design' });
  assert.deepEqual(opened, [{ target: 'https://www.figma.com', app: undefined }]);
  assert.match(designOut, /Opened: https:\/\/www\.figma\.com/);
  assert.match(designOut, /Couldn't open: MissingApp/);

  // Reloading from disk keeps saved workflow.
  const reloaded = createWorkflows({ dir: tmp, home, openTarget: async () => {} });
  assert.ok(reloaded.get('design'));

  // Safety rejections.
  await assert.rejects(
    manageTool.execute({ action: 'save', name: 'bad', steps: [{ kind: 'url', target: 'http://127.0.0.1:9000' }] }),
    /Blocked for safety/,
  );
  await assert.rejects(
    manageTool.execute({ action: 'save', name: 'bad2', steps: [{ kind: 'folder', target: '~/run.sh' }] }),
    /Blocked for safety/,
  );
  await assert.rejects(
    manageTool.execute({ action: 'save', name: 'bad/name', steps: [{ kind: 'url', target: 'https://example.com' }] }),
    /Blocked for safety/,
  );

  // Delete custom workflow; built-in cannot be deleted when not customized.
  assert.match(await manageTool.execute({ action: 'delete', name: 'Design' }), /Deleted workflow "Design"/);
  assert.equal(wf.get('design'), null);
  await assert.rejects(manageTool.execute({ action: 'delete', name: 'coding' }), /built-in workflow/);
  await assert.rejects(runTool.execute({ name: 'nope' }), /No workflow found/);

  // Extended workflows: {{var}} substitution, safe re-validation, rich steps, capture_current.
  const calls = [];
  const richWf = createWorkflows({
    dir: tmp,
    home,
    openTarget: async (target) => calls.push({ kind: 'open', target }),
    focusWindow: async (target, action) => { calls.push({ kind: 'focus', target, action }); return { ok: true }; },
    runSystem: async (s) => calls.push({ kind: 'system', action: s.action, level: s.level }),
    runMedia: async (s) => calls.push({ kind: 'media', action: s.action }),
    listWindows: async () => [
      { app: 'Visual Studio Code', title: 'jarvis' },
      { app: '1Password', title: 'Vault' },
      { app: 'Jarvis', title: 'Panel' },
      { app: 'Brave', title: 'Docs' },
    ],
  });
  const [richRun, richManage] = createWorkflowTools({ workflows: richWf });
  await richManage.execute({
    action: 'save',
    name: 'FocusTopic',
    steps: [
      { kind: 'url', target: 'https://example.com/search?q={{topic}}' },
      { kind: 'focus_window', target: 'Code', win_action: 'snap_left' },
      { kind: 'wait', seconds: 0.2 },
      { kind: 'system', action: 'volume_set', level: 30 },
      { kind: 'media', action: 'play_pause' },
    ],
  });
  await assert.rejects(richRun.execute({ name: 'FocusTopic' }), /needs variable/);
  const richOut = await richRun.execute({ name: 'FocusTopic', vars: [{ key: 'topic', value: 'rust' }] });
  assert.match(richOut, /https:\/\/example\.com\/search\?q=rust/);
  assert.deepEqual(calls, [
    { kind: 'open', target: 'https://example.com/search?q=rust' },
    { kind: 'focus', target: 'Code', action: 'snap_left' },
    { kind: 'system', action: 'volume_set', level: 30 },
    { kind: 'media', action: 'play_pause' },
  ]);
  const capOut = await richManage.execute({ action: 'capture_current', name: 'Now' });
  assert.match(capOut, /Visual Studio Code, Brave/);
  assert.doesNotMatch(capOut, /1Password|Jarvis/);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('workflows tests: passed');
