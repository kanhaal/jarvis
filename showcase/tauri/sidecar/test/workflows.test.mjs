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
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('workflows tests: passed');
