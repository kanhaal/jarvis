// Tool schemas every provider accepts. Run: npm test
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { createTools, searchFilesInNode, shellFor } from '../tools.mjs';

const noop = async () => {};
const { tools } = createTools({ allowActions: false, ui: () => {}, ask: async () => false, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', focus: { start: () => 'ok', stop: () => 'ok' }, jobs: { changed: () => {}, run: async () => ({ id: 'a1' }) }, skills: { changed: () => {} } });
// Focus mode's tools are there where the window in front can be read (focus given), and checked below with the rest.
assert.ok(tools.some((t) => t.name === 'start_focus') && tools.some((t) => t.name === 'stop_focus'), 'focus tools');

// Scheduled jobs' tools are there when the chat runs jobs (jobs given), and checked below with the rest.
for (const n of ['schedule_job', 'update_job', 'list_jobs', 'use_skill', 'save_skill', 'forget_skill', 'install_skill']) assert.ok(tools.some((t) => t.name === n), n);
assert.ok(!createTools({ allowActions: false, ui: () => {}, ask: async () => false, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test' }).tools.some((t) => t.name === 'schedule_job'), 'no job tools without jobs (background agents)');

// Connections' tools (mcp.mjs) are checked with the rest.
{
  const { createMcpTools } = await import('../mcp.mjs');
  const { isYes } = await import('../safety.mjs');
  const extra = createMcpTools({ mcp: {}, ask: async () => null, isYes, checkCall: () => ({ level: 'safe' }) });
  assert.deepEqual(extra.map((t) => t.name), ['add_connection', 'remove_connection', 'connection_tools', 'use_connection']);
  tools.push(...extra);
}

// Regression: the old fetch_url's url had format "uri", which OpenAI strict schemas reject, failing every OpenAI request.
const formats = [];
const walk = (name, node, at) => {
  if (Array.isArray(node)) return node.forEach((n, i) => walk(name, n, `${at}/${i}`));
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'format' && typeof v === 'string') formats.push(`${name}${at}: ${v}`); // a property named format is an object
    walk(name, v, `${at}/${k}`);
  }
};
for (const t of tools) walk(t.name, resolveToolSchema(t), '');
// Live mode declares the same tools to Gemini Live: every one converts, none is left out.
{
  const { liveDeclarations } = await import('../livebrain.mjs');
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), tools.map((t) => t.name), 'every tool is a Live declaration');
}
assert.deepEqual(formats, [], 'no tool uses a string format');
// draw replaced point_at, on every platform (pixels from a screenshot work everywhere).
assert.ok(tools.some((t) => t.name === 'draw') && !tools.some((t) => t.name === 'point_at'), 'draw, not point_at');
const drawSchema = JSON.stringify(resolveToolSchema(tools.find((t) => t.name === 'draw')));
assert.ok(!/"(oneOf|anyOf|allOf)"/.test(drawSchema), 'draw is one flat object schema (no unions some providers reject)');
// Labels on a photo need a look at the picture first: see_photo is there, and draw refuses labels on an unseen one
// before anything is fetched or drawn, saying which call to make.
{
  assert.ok(tools.some((t) => t.name === 'see_photo'), 'see_photo is a tool');
  const draw = tools.find((t) => t.name === 'draw'), see = tools.find((t) => t.name === 'see_photo');
  const labelled = { beats: [{ say: 'The parts of a guitar.', marks: [{ kind: 'photo', query: 'Acoustic guitar', labels: [{ text: 'neck', x: 0.5, y: 0.3 }] }] }] };
  await assert.rejects(draw.execute(labelled, { toolCallId: 't1' }), /labels go on a picture you have looked at[^\n]*First call see_photo with \{"query":"Acoustic guitar"\}/, 'labels on an unseen picture are refused with what to do');
  await assert.rejects(see.execute({}), /Give query/, 'see_photo needs something to look at');
  await assert.rejects(see.execute({ url: 'http://127.0.0.1:8080/cam.png' }), /Blocked for safety/, 'see_photo goes through the URL rules');
}
// What the model reads is what the schema takes: every new card's fields are there, and the text has real backslashes.
{
  const d = tools.find((t) => t.name === 'draw'), mark = resolveToolSchema(d).properties.beats.items.properties.marks.items.properties;
  for (const f of ['nodes', 'links', 'columns', 'rows', 'bars', 'unit', 'labels', 'region', 'shade', 'pins', 'routes', 'steps', 'vertices', 'lines', 'angles', 'circles', 'questions']) assert.ok(mark[f], `a mark can have ${f}`);
  for (const k of ['flow', 'table', 'bars', 'map', 'math', 'geometry', 'quiz']) assert.ok(mark.kind.enum.includes(k), `${k} is a kind of mark`);
  assert.ok(mark.parts.items.properties.motion, 'a part can move');
  assert.ok(d.description.includes('\\frac{a}{b}, \\sqrt{x}') && d.description.includes('no \\begin, & or \\\\ line breaks'), 'the LaTeX in the description reaches the model with single backslashes');
  assert.ok(d.description.includes('At most 4 cards show at once (one more closes the oldest)'), 'the model knows only a few cards stay up');
  assert.ok(d.description.length < 9000, `the draw description stays a readable size (${d.description.length})`);
}
console.log('tool schema ok');

// act_in_app that only types a web address into a browser's bar becomes a direct open.
{
  const { typedAddress } = await import('../tools.mjs');
  const go = (t) => [{ do: 'type', text: t }, { do: 'key', key: 'return' }];
  assert.equal(typedAddress('Safari', [{ do: 'key', key: 'cmd+l' }, ...go('example.com'), { do: 'wait', seconds: 2 }]), 'example.com');
  assert.equal(typedAddress('Safari', [{ do: 'click_text', text: 'smart search field' }, ...go('example.com')]), 'example.com');
  assert.equal(typedAddress('Google Chrome', [{ do: 'key', key: 'cmd+t' }, ...go('https://bbc.co.uk/news')]), 'https://bbc.co.uk/news');
  assert.equal(typedAddress('browser', [{ do: 'click_text', text: 'New Tab' }, ...go('example.com')]), 'example.com');
  // Not just opening a link: leave it alone.
  assert.equal(typedAddress('TextEdit', [{ do: 'key', key: 'cmd+l' }, ...go('example.com')]), null);
  assert.equal(typedAddress('Safari', [{ do: 'key', key: 'cmd+l' }, ...go('cheap flights to rome')]), null);
  assert.equal(typedAddress('Safari', [{ do: 'click_text', text: 'Search' }, ...go('example.com')]), null);
  assert.equal(typedAddress('Safari', [{ do: 'key', key: 'cmd+l' }, ...go('example.com'), { do: 'click_text', text: 'More information' }]), null);
  assert.equal(typedAddress('Safari', [{ do: 'key', key: 'cmd+l' }, { do: 'type', text: 'example.com' }]), null);
  assert.equal(typedAddress('Safari', [{ do: 'fill', field: 'Email', text: 'a@b.com' }, ...go('example.com')]), null);
  console.log('typed address ok');
}

// Regression: a YouTube search typed into the search box failed and re-ran the old search; the search URL works.
// act_in_app is there on macOS, and elsewhere when the hands helper is (JARVIS_HANDS).
assert.equal(tools.some((t) => t.name === 'act_in_app'), process.platform === 'darwin' || !!process.env.JARVIS_HANDS, 'act_in_app follows the helper');
if (process.platform === 'darwin') {
  const actInApp = tools.find((t) => t.name === 'act_in_app').description;
  assert.match(actInApp, /youtube\.com\/results\?search_query=/);
  // ...but when the user asks for the page's own search box, it uses the box.
  assert.match(actInApp, /unless the user asks you to use the box: then fill it/);
}

// Linux: apps are opened by name through their .desktop files.
{
  const { parseDesktopEntry, findDesktopApp } = await import('../tools.mjs');
  const e = parseDesktopEntry('# a comment\n[Desktop Entry]\nType=Application\nName=Files\nName[de]=Dateien\nGenericName=File Manager\nExec=nautilus --new-window %U\n\n[Desktop Action new-window]\nName=New Window\nExec=nautilus --new-window\n');
  assert.equal(e.Name, 'Files', 'the main name, not a translation');
  assert.equal(e.Exec, 'nautilus --new-window %U', 'keys from [Desktop Entry] only, not its actions');
  assert.equal(e.GenericName, 'File Manager');
  const app = (id, entry) => ({ id, file: `/usr/share/applications/${id}.desktop`, entry: { Type: 'Application', Exec: id, ...entry } });
  const apps = [
    app('org.gnome.Nautilus', { Name: 'Files', GenericName: 'File Manager' }),
    app('google-chrome', { Name: 'Google Chrome', GenericName: 'Web Browser' }),
    app('firefox', { Name: 'Firefox Web Browser', GenericName: 'Web Browser' }),
    app('secret-tool-helper', { Name: 'Hidden Helper', NoDisplay: 'true' }),
    app('gone', { Name: 'Gone', Hidden: 'true' }),
    { id: 'a-link', file: '/x/a-link.desktop', entry: { Type: 'Link', Name: 'A Link', URL: 'https://example.com' } },
  ];
  const find = (n) => findDesktopApp(apps, n)?.id ?? null;
  assert.equal(find('Files'), 'org.gnome.Nautilus', 'by the name in the menus');
  assert.equal(find('files'), 'org.gnome.Nautilus', 'any case');
  assert.equal(find('nautilus'), 'org.gnome.Nautilus', 'by the last part of its id');
  assert.equal(find('org.gnome.Nautilus.desktop'), 'org.gnome.Nautilus', 'by its file name');
  assert.equal(find('chrome'), 'google-chrome', 'a word of its name');
  assert.equal(find('firefox'), 'firefox');
  assert.equal(find('Web Browser'), 'google-chrome', 'by its kind when nothing is named that');
  assert.equal(find('Hidden Helper'), null, 'never one hidden from the menus');
  assert.equal(find('Gone'), null);
  assert.equal(find('A Link'), null, 'only apps');
  assert.equal(find('Photoshop'), null);
  assert.equal(find('  '), null);
  console.log('linux app tests: passed');
}

// Regression: a launcher's output is inherited by the app it starts, so waiting for it to close waited for the app.
{
  const { launch } = await import('../tools.mjs');
  const t0 = Date.now();
  const r = await launch(process.execPath, ['-e', "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit', detached: true }).unref()"]);
  assert.equal(r.err, null);
  assert.ok(Date.now() - t0 < 2500, 'done when the launcher exits, not when the app it started does');
  const bad = await launch(process.execPath, ['-e', "process.stderr.write('Unable to find application'); process.exit(2)"]);
  assert.equal(bad.err.code, 2);
  assert.match(bad.stderr, /Unable to find application/);
  assert.equal((await launch('/no/such/launcher', [])).err.code, 'ENOENT');
  console.log('launch tests: passed');
}
// Regression: on Windows a command with quotes in it (node -e "…") reached cmd with Node's \" escapes and broke.
{
  const cmd = `node -e "require('fs').writeFileSync('a b.txt', 'x')"`;
  assert.deepEqual(shellFor(cmd, 'win32'), ['cmd.exe', ['/d', '/s', '/c', `"${cmd}"`], { windowsVerbatimArguments: true }], 'cmd gets the command as is');
  assert.deepEqual(shellFor(cmd, 'darwin', {}), ['/bin/zsh', ['-lc', cmd], {}]);
  assert.deepEqual(shellFor(cmd, 'linux', {}), ['/bin/bash', ['-lc', cmd], {}]);
  assert.equal(shellFor('ls', 'linux', { SHELL: '/usr/bin/fish' })[0], '/usr/bin/fish', 'their own shell where set');
  console.log('run_command shell tests: passed');
}

// install_skill always asks, even with Skip Allow prompts on, says where the skill comes from, and a no installs nothing.
{
  const asks = [];
  const fake = { slug: 'zz-test-skill', name: 'zz test skill', description: 'Only for this test', text: '---\nname: zz test skill\n---\nx', files: [], skipped: 0, from: 'github.com/o/r/zz' };
  const { tools: t } = createTools({ allowActions: false, ui: () => {}, ask: async (q) => { asks.push(q); return null; }, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', skipAllow: () => true,
    skills: { changed: () => {}, fetch: async (src, { pick }) => (pick ? { skills: [fake] } : { choices: ['zz', 'yy'], from: 'github.com/o/r' }) } });
  const install = t.find((x) => x.name === 'install_skill');
  assert.match(await install.execute({ source: 'o/r' }), /github\.com\/o\/r has 2 skills: zz, yy\. Ask Test which/, 'several: asks which, installs nothing');
  assert.equal(asks.length, 0);
  await assert.rejects(install.execute({ source: 'o/r', skill: 'zz' }, {}), /Test said no, so nothing was installed/);
  assert.equal(asks.length, 1, 'asked, Skip Allow or not');
  assert.match(asks[0].placeholder, /Install the skill "zz test skill" from github\.com\/o\/r\/zz\? Only for this test/);
  assert.deepEqual(asks[0].choices, ['Install', "Don't install"]);
  console.log('install_skill asks tests: passed');
}

// edit_file, read_file offset/limit, and pure-Node searchFilesInNode fallback.
{
  const tmp = realpathSync.native(await fs.mkdtemp(path.join(os.homedir(), 'jarvis-tools-test-')));
  try {
    const roDir = path.join(tmp, 'ro');
    await fs.mkdir(roDir, { recursive: true });
    const roFile = path.join(roDir, 'keep.txt');
    await fs.writeFile(roFile, 'hello world');
    const envFile = path.join(tmp, '.env');
    await fs.writeFile(envFile, 'SECRET_KEY=topsecret');
    const sample = path.join(tmp, 'sample.txt');
    await fs.writeFile(sample, ['alpha', 'beta foo', 'gamma', 'delta foo', 'epsilon'].join('\n'));
    const gitDir = path.join(tmp, '.git');
    const nmDir = path.join(tmp, 'node_modules');
    await fs.mkdir(gitDir, { recursive: true });
    await fs.mkdir(nmDir, { recursive: true });
    await fs.writeFile(path.join(gitDir, 'config'), 'foo in git');
    await fs.writeFile(path.join(nmDir, 'pkg.js'), 'foo in node_modules');

    const { tools: t } = createTools({
      allowActions: () => true,
      ui: () => {},
      ask: async () => 'Yes',
      openUrl: noop,
      onCommitments: noop,
      showList: noop,
      fmtWhen: String,
      commitmentsText: () => '',
      userName: 'Test',
      workdir: tmp,
      readOnly: () => [roDir],
      skipAllow: () => true,
    });
    const readFile = t.find((x) => x.name === 'read_file');
    const editFile = t.find((x) => x.name === 'edit_file');

    const slice = await readFile.execute({ path: sample, offset: 2, limit: 2 });
    assert.equal(slice, '[Lines 2–3 of 5]\n2: beta foo\n3: gamma');
    const past = await readFile.execute({ path: sample, offset: 9, limit: 2 });
    assert.equal(past, '[Lines 9–9 of 5: past end of file]');

    await assert.rejects(editFile.execute({ path: sample, old_text: 'missing', new_text: 'x' }, {}), /not found/);
    await assert.rejects(editFile.execute({ path: sample, old_text: 'foo', new_text: 'bar' }, {}), /matched 2 times/);
    await editFile.execute({ path: sample, old_text: 'gamma', new_text: 'GAMMA $1' }, {});
    assert.ok((await fs.readFile(sample, 'utf8')).includes('GAMMA $1'), 'literal replacement without $1 expansion');
    await editFile.execute({ path: sample, old_text: 'foo', new_text: 'baz', replace_all: true }, {});
    assert.equal(await fs.readFile(sample, 'utf8'), ['alpha', 'beta baz', 'GAMMA $1', 'delta baz', 'epsilon'].join('\n'));
    await assert.rejects(editFile.execute({ path: envFile, old_text: 'topsecret', new_text: 'nope' }, {}), /Blocked for safety/);
    await assert.rejects(editFile.execute({ path: roFile, old_text: 'hello', new_text: 'nope' }, {}), /Blocked for safety/);

    const hits = await searchFilesInNode(tmp, 'baz|SECRET_KEY|foo', { home: os.homedir(), maxChars: 12_000 });
    assert.match(hits, /sample\.txt:2:beta baz/);
    assert.match(hits, /sample\.txt:4:delta baz/);
    assert.doesNotMatch(hits, /topsecret|\.env|\.git|node_modules/);

    // Atomic batch edits: failure on edit 2 leaves file untouched; valid batch writes once.
    const batchFile = path.join(tmp, 'batch.txt');
    await fs.writeFile(batchFile, 'one\ntwo\nthree\n');
    await assert.rejects(
      editFile.execute({ path: batchFile, edits: [{ old_text: 'one', new_text: 'ONE' }, { old_text: 'missing', new_text: 'X' }] }, {}),
      /\(edit 2\).*not found/,
    );
    assert.equal(await fs.readFile(batchFile, 'utf8'), 'one\ntwo\nthree\n', 'failed batch edit does not partially write');
    await editFile.execute({ path: batchFile, edits: [{ old_text: 'one', new_text: 'ONE' }, { old_text: 'three', new_text: 'THREE' }] }, {});
    assert.equal(await fs.readFile(batchFile, 'utf8'), 'ONE\ntwo\nTHREE\n');

    // Recursive list_files skips .git, node_modules, and secrets, and honors max_depth.
    const deepDir = path.join(tmp, 'src', 'nested', 'deep');
    await fs.mkdir(deepDir, { recursive: true });
    await fs.writeFile(path.join(tmp, 'src', 'index.js'), 'export default 1;');
    await fs.writeFile(path.join(deepDir, 'leaf.js'), 'export const x = 1;');
    const listFiles = t.find((x) => x.name === 'list_files');
    const tree1 = await listFiles.execute({ dir: tmp, recursive: true, max_depth: 1 });
    assert.match(tree1, /src\//);
    assert.doesNotMatch(tree1, /src\/index\.js|\.git|node_modules|\.env/);
    const tree3 = await listFiles.execute({ dir: tmp, recursive: true, max_depth: 3 });
    assert.match(tree3, /src\/index\.js/);
    assert.match(tree3, /src\/nested\/deep\//);
    assert.doesNotMatch(tree3, /leaf\.js|\.git|node_modules|\.env/);

    // file_ops: mkdir, copy, move, stat, delete, plus safety blocks.
    const fileOps = t.find((x) => x.name === 'file_ops');
    const madeDir = path.join(tmp, 'sub');
    await fileOps.execute({ action: 'mkdir', path: madeDir }, {});
    const copied = path.join(madeDir, 'copy.txt');
    await fileOps.execute({ action: 'copy', path: batchFile, dest: copied }, {});
    assert.match(await fileOps.execute({ action: 'stat', path: copied }, {}), /file, 14 bytes/);
    const moved = path.join(madeDir, 'moved.txt');
    await fileOps.execute({ action: 'move', path: copied, dest: moved }, {});
    assert.equal(await fs.readFile(moved, 'utf8'), 'ONE\ntwo\nTHREE\n');
    await fileOps.execute({ action: 'delete', path: moved }, {});
    await assert.rejects(fileOps.execute({ action: 'stat', path: envFile }, {}), /Blocked for safety/);
    await assert.rejects(fileOps.execute({ action: 'delete', path: roFile }, {}), /Blocked for safety/);

    // run_command honors cwd and blocks secret cwd.
    const runCmd = t.find((x) => x.name === 'run_command');
    const pwdCmd = process.platform === 'win32' ? 'cd' : 'pwd';
    const srcDir = path.join(tmp, 'src');
    const outCwd = await runCmd.execute({ command: pwdCmd, cwd: srcDir }, {});
    assert.ok(outCwd.toLowerCase().includes(srcDir.toLowerCase()), `expected cwd in output: ${outCwd}`);
    await assert.rejects(runCmd.execute({ command: pwdCmd, cwd: path.join(os.homedir(), '.ssh') }, {}), /Blocked for safety/);

    // clipboard tool is registered with flat schema and converts for Live.
    const clipTool = t.find((x) => x.name === 'clipboard');
    assert.ok(clipTool, 'clipboard tool exists');
    const clipSchema = resolveToolSchema(clipTool);
    assert.ok(!/"(oneOf|anyOf|allOf)"/.test(JSON.stringify(clipSchema)));

    // read_file on local PNG, ZIP (listing + entry + blocking .env inside zip), and tail.
    const pngBuf = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBuf, 0);
    pngBuf.writeUInt32BE(13, 8); pngBuf.write('IHDR', 12, 'ascii');
    pngBuf.writeUInt32BE(4, 16); pngBuf.writeUInt32BE(5, 20);
    const pngPath = path.join(tmp, 'pic.png');
    await fs.writeFile(pngPath, pngBuf);
    const imgOut = await readFile.execute({ path: pngPath });
    assert.equal(imgOut.content[1].type, 'image');
    assert.match(imgOut.content[0].text, /4×5/);

    const tailOut = await readFile.execute({ path: sample, tail: true, limit: 2 });
    assert.match(tailOut, /delta baz\nepsilon/);

    const zlib = await import('node:zlib');
    const mkZip = (items) => {
      const lp = [], cp = []; let off = 0;
      for (const { name, data } of items) {
        const nb = Buffer.from(name, 'utf8'), raw = Buffer.from(data, 'utf8'), comp = zlib.deflateRawSync(raw);
        const lfh = Buffer.alloc(30); lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 8);
        lfh.writeUInt32LE(comp.length, 18); lfh.writeUInt32LE(raw.length, 22); lfh.writeUInt16LE(nb.length, 26);
        const cdh = Buffer.alloc(46); cdh.writeUInt32LE(0x02014b50, 0); cdh.writeUInt16LE(20, 4); cdh.writeUInt16LE(20, 6); cdh.writeUInt16LE(8, 10);
        cdh.writeUInt32LE(comp.length, 20); cdh.writeUInt32LE(raw.length, 24); cdh.writeUInt16LE(nb.length, 28); cdh.writeUInt32LE(off, 42);
        lp.push(lfh, nb, comp); cp.push(cdh, nb); off += lfh.length + nb.length + comp.length;
      }
      const cdSz = cp.reduce((n, b) => n + b.length, 0);
      const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(items.length, 8); eocd.writeUInt16LE(items.length, 10);
      eocd.writeUInt32LE(cdSz, 12); eocd.writeUInt32LE(off, 16);
      return Buffer.concat([...lp, ...cp, eocd]);
    };
    const zipPath = path.join(tmp, 'pack.zip');
    await fs.writeFile(zipPath, mkZip([{ name: 'readme.txt', data: 'hello zip' }, { name: '.env', data: 'TOP=SECRET' }]));
    assert.match(await readFile.execute({ path: zipPath }), /readme\.txt/);
    assert.equal(await readFile.execute({ path: zipPath, entry: 'readme.txt' }), 'hello zip');
    await assert.rejects(readFile.execute({ path: zipPath, entry: '.env' }), /Blocked for safety/);

    // search_files glob / files_only / context_lines.
    const sfNode = await searchFilesInNode(tmp, 'export', { home: os.homedir(), glob: '*.js', filesOnly: true });
    assert.match(sfNode, /src\/index\.js/);
    assert.doesNotMatch(sfNode, /sample\.txt/);
    const sfCtx = await searchFilesInNode(tmp, 'GAMMA', { home: os.homedir(), contextLines: 1 });
    assert.match(sfCtx, /sample\.txt-2-beta baz/);
    assert.match(sfCtx, /sample\.txt:3:GAMMA/);

    // git_info blocks .ssh and works in a real temp git repo.
    const gitTool = t.find((x) => x.name === 'git_info');
    assert.ok(gitTool, 'git_info tool exists');
    await assert.rejects(gitTool.execute({ action: 'status', dir: path.join(os.homedir(), '.ssh') }, {}), /Blocked for safety/);
    const { execFileSync } = await import('node:child_process');
    const repoDir = path.join(tmp, 'repo');
    await fs.mkdir(repoDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repoDir });
    await fs.writeFile(path.join(repoDir, 'a.txt'), 'hi');
    assert.match(await gitTool.execute({ action: 'status', dir: repoDir }, {}), /a\.txt/);

    // file_ops hash & unzip.
    assert.match(await fileOps.execute({ action: 'hash', path: batchFile }, {}), /sha256=[0-9a-f]{64}/);
    const unzipDir = path.join(tmp, 'unzipped');
    const uzOut = await fileOps.execute({ action: 'unzip', path: zipPath, dest: unzipDir }, {});
    assert.match(uzOut, /Extracted 1 file\(s\)/);
    assert.equal(await fs.readFile(path.join(unzipDir, 'readme.txt'), 'utf8'), 'hello zip');
    assert.equal(await fs.stat(path.join(unzipDir, '.env')).then(() => true, () => false), false);

    // clipboard read/history allowed when allowActions is off; write/paste blocked.
    const { tools: offTools } = createTools({
      allowActions: () => false, ui: () => {}, ask: async () => null, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', workdir: tmp,
    });
    const offClip = offTools.find((x) => x.name === 'clipboard');
    assert.equal(await offClip.execute({ action: 'history' }, {}), '(clipboard history is empty)');
    await assert.rejects(offClip.execute({ action: 'write', text: 'x' }, {}), /switched off/);
    await assert.rejects(offClip.execute({ action: 'paste', text: 'x' }, {}), /switched off/);
    const offOps = offTools.find((x) => x.name === 'file_ops');
    assert.match(await offOps.execute({ action: 'hash', path: batchFile }, {}), /sha256=/);

    console.log('edit_file/read_file/searchFilesInNode tests: passed');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
