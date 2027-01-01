// What Sidekick may do on its own, what needs a yes from the user first, and what it never does.
// Pure functions so every rule is tested (test/safety.test.mjs). When unsure, ask; never guess "safe".
import dns from 'node:dns/promises';
import fs from 'node:fs';
import nodePath from 'node:path';
// Rules work on forward-slash paths everywhere, so a Windows path (C:\Users\ken\.ssh) meets the same checks.
const path = nodePath.posix;
const slash = (p) => String(p ?? '').replace(/\\/g, '/');
const isAbs = (p) => p.startsWith('/') || /^[a-z]:\//i.test(p);
const isWinDrive = (p) => /^[a-z]:\//i.test(p);
const normCmp = (p, win) => (win ? p.toLowerCase() : p);
const underDir = (a, dir, win) => {
  const ca = normCmp(a, win), cd = normCmp(dir, win);
  return ca === cd || ca.startsWith(cd + '/');
};
const strictlyUnderDir = (a, dir, win) => normCmp(a, win).startsWith(normCmp(dir, win) + '/');
function hasSymlinkAncestor(abs) {
  let at = abs;
  for (let i = 0; i < 64; i++) {
    try {
      if (fs.lstatSync(at).isSymbolicLink()) return true;
    } catch {}
    const up = path.dirname(at);
    if (up === at) return false;
    at = up;
  }
  return true;
}

export const SAFE = 'safe', ASK = 'ask', BLOCK = 'block';
const verdict = (level, reason = '') => ({ level, reason });

// Secrets: keys, tokens, passwords, browser cookies and the keychain. Never read, never sent anywhere.
const SECRET = [
  /(^|\/)\.ssh(\/|$)/, /(^|\/)\.gnupg(\/|$)/, /(^|\/)\.aws(\/|$)/, /(^|\/)\.azure(\/|$)/, /(^|\/)\.kube\/config$/,
  /(^|\/)\.docker\/config\.json$/, /(^|\/)\.netrc$/, /(^|\/)\.npmrc$/, /(^|\/)\.pypirc$/, /(^|\/)\.git-credentials$/,
  /(^|\/)\.config\/gh(\/|$)/, /(^|\/)\.config\/gcloud(\/|$)/, /(^|\/)\.gg\/auth\.json$/, /(^|\/)Jarvis\/Data\/(secrets|webhooks)\.json$/i, /(^|\/)\.tauri(\/|$)/,
  /(^|\/)Library\/Keychains(\/|$)/, /(^|\/)Library\/Cookies(\/|$)/, /\/(Cookies|Login Data|Web Data)(-journal)?$/,
  /(^|\/)\.env(\.[\w-]+)?$/, /\.(pem|p12|pfx|key|keystore|jks)$/i, /(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/,
  /(^|\/)\.(bash|zsh|fish)_history$/, /(^|\/)\.zsh_sessions(\/|$)/,
  /(^|\/)AppData\/(Roaming\/Microsoft\/(Credentials|Protect|Crypto)|Local\/Microsoft\/Credentials)(\/|$)/i, /\/(User Data|Profiles)\/.*\/(Cookies|Login Data|logins\.json|key4\.db)$/i,
  // Linux: GNOME's keyring and KDE's wallet, pass, the NSS certificate store and Firefox's saved logins and cookies.
  /(^|\/)\.local\/share\/(keyrings|kwalletd)(\/|$)/, /(^|\/)\.password-store(\/|$)/, /(^|\/)\.pki(\/|$)/,
  /(^|\/)\.mozilla\/.*\/(cookies\.sqlite|logins\.json|key4\.db|cert9\.db)$/,
];
// Other apps' private data and synced libraries: reading these sets off macOS privacy prompts.
const PRIVATE = [
  /(^|\/)Library\/(Containers|Group Containers|Application Support\/com\.apple\.TCC|Mail|Messages|Safari|Calendars|Photos|Accounts)(\/|$)/,
  /(^|\/)Pictures\/Photos Library\.photoslibrary(\/|$)/, /(^|\/)Music\/(Music|iTunes)(\/|$)/,
  /(^|\/)AppData\/Local\/Packages(\/|$)/i,
];
// Writing here could let something run on its own later, or break the Mac.
const NO_WRITE = [
  /(^|\/)\.(zshrc|zprofile|zshenv|zlogin|bashrc|bash_profile|profile|login|inputrc)$/, /(^|\/)\.config\/fish(\/|$)/,
  /(^|\/)Library\/(LaunchAgents|LaunchDaemons|StartupItems|Preferences|Keychains|Application Support\/com\.apple)(\/|$)/,
  /(^|\/)\.gitconfig$/, /(^|\/)\.ssh(\/|$)/, /(^|\/)\.gg(\/|$)/, /(^|\/)Jarvis\/(Skills|Data)(\/|$)/i, /(^|\/)\.tauri(\/|$)/, /\.app(\/|$)/, /(^|\/)crontab$/,
  /\/Start Menu\/Programs\/Startup(\/|$)/i, /(^|\/)Documents\/(Windows)?PowerShell\/.*profile\.ps1$/i, /^[a-z]:\/(Windows|Program Files( \(x86\))?|ProgramData)(\/|$)/i,
  // Linux: what starts at login (autostart entries, systemd user units, session environment), app launchers and
  // D-Bus services (each names a program the desktop runs), and the X session's startup files.
  /(^|\/)\.config\/(autostart|autostart-scripts|systemd|environment\.d|plasma-workspace\/(env|shutdown))(\/|$)/,
  /(^|\/)\.local\/share\/(systemd|dbus-1|applications|kservices[56]?)(\/|$)/, /\.desktop$/i,
  /(^|\/)\.(xprofile|xinitrc|xsession|xsessionrc|pam_environment|bash_login|bash_logout)$/,
];
const SYSTEM_ROOTS = ['/System', '/usr', '/bin', '/sbin', '/etc', '/private', '/Library', '/Applications', '/var', '/opt', '/cores'];

const norm = (p, home) => {
  const s = slash(p).trim(), h = slash(home);
  const abs = s === '~' ? h : s.startsWith('~/') ? path.join(h, s.slice(2)) : isAbs(s) ? s : path.join(h, s);
  return path.normalize(abs).replace(/(.)\/$/, '$1');
};
const rel = (abs, home) => {
  const h = slash(home), win = isWinDrive(h);
  const ca = normCmp(abs, win), ch = normCmp(h, win);
  return ca === ch ? '' : ca.startsWith(ch + '/') ? abs.slice(h.length + 1) : abs;
};
// Where a path really leads once symlinks are followed (also a dangling link, or a path not made yet): a link in a
// harmless folder can point into ~/.ssh or a startup file.
function realOf(abs, depth = 0) {
  if (depth > 8) return abs;
  try { return slash(fs.realpathSync.native(abs)); } catch {}
  const rest = [];
  let at = abs;
  for (let i = 0; i < 64; i++) {
    try {
      const st = fs.lstatSync(at);
      if (st.isSymbolicLink()) { const t = slash(fs.readlinkSync(at)); return realOf(path.join(isAbs(t) ? t : path.join(path.dirname(at), t), ...rest), depth + 1); }
      return path.join(slash(fs.realpathSync.native(at)), ...rest);
    } catch {
      const up = path.dirname(at);
      if (up === at) return abs;
      rest.unshift(path.basename(at)); at = up;
    }
  }
  return abs;
}
// The same path and where it really leads: every rule is checked against both.
// Windows puts a drive on a /-path (/tmp → D:/tmp) and may change letter case: that's the same path, not a link.
const samePath = (a, b) => { const k = (p) => (process.platform === 'win32' ? p.replace(/^[a-z]:(?=\/)/i, '').toLowerCase() : p); return k(a) === k(b); };
const bothOf = (abs) => { const r = realOf(abs); return samePath(r, abs) ? [abs] : [abs, r]; };

// Buttons that delete, pay, send or sign out: Sidekick needs the user's yes before clicking one,
// even if it was asked to "show" it. Kept in sync with RISKY in hands/main.swift.
export const RISKY_CLICK = /(?:^|[^\p{L}])(delete|remove|erase|destroy|wipe|reset|deactivate|close (my |your )?account|cancel (my |your |the )?(subscription|plan|membership|account|order)|unsubscribe|pay|purchase|buy|place (the |your )?order|checkout|check out|confirm (payment|order|purchase|transfer)|send|transfer|withdraw|uninstall|empty trash|discard|sign out|log out|logout|format|revoke|publish|eliminar|borrar|pagar|comprar|enviar|cerrar sesi[oó]n|supprimer|effacer|payer|acheter|envoyer|se d[eé]connecter|d[eé]connexion|l[oö]schen|entfernen|bezahlen|kaufen|senden|abmelden|excluir|apagar|terminar sess[aã]o|elimina|cancella|paga|acquista|invia|esci|verwijderen|betalen|kopen|verzenden|uitloggen|afmelden|padam|hapus|bayar|beli|hantar|kirim|log keluar|nyahlanggan)(?![\p{L}])|删除|刪除|移除|清空|支付|付款|购买|購買|发送|發送|退出登录|登出|注销|削除|消去|支払|購入|送信|ログアウト|退会|삭제|결제|구매|전송|보내기|로그아웃/iu;
export const isRiskyClick = (label) => RISKY_CLICK.test(String(label ?? ''));
// Which kind of risky click a label is ("Delete post" → "delete"), so one yes can cover the same kind and no other.
export function riskyKind(label) {
  const m = RISKY_CLICK.exec(String(label ?? ''));
  return m ? (m[1] ?? m[0]).toLowerCase().replace(/\s+/g, ' ') : null;
}

/** Tool arguments as they go in the activity log: anything typed into fields or files becomes its length. */
export function redactArgs(name, args = {}) {
  const len = (t) => `[${String(t ?? '').length} chars]`;
  // Steps that aren't a list (a model sent them as one string) are logged as their size only: they can hold typed
  // text too, and reading them as a list crashed the request before the tool could say what was wrong.
  if (name === 'act_in_app') return { ...args, steps: Array.isArray(args.steps) ? args.steps.map((s) => (['type', 'set', 'fill'].includes(s?.do) ? { ...s, text: len(s.text) } : s)) : args.steps == null ? [] : `[${typeof args.steps}, ${len(typeof args.steps === 'string' ? args.steps : JSON.stringify(args.steps)).slice(1)}` };
  if (name === 'write_file') return { path: args.path, content: len(args.content) };
  if (name === 'edit_file') {
    const out = { path: args.path };
    if (args.old_text !== undefined) out.old_text = len(args.old_text);
    if (args.new_text !== undefined) out.new_text = len(args.new_text);
    if (args.replace_all !== undefined) out.replace_all = args.replace_all;
    if (Array.isArray(args.edits)) {
      out.edits = args.edits.map((e) => ({
        old_text: len(e?.old_text),
        new_text: len(e?.new_text),
        ...(e?.replace_all !== undefined ? { replace_all: e.replace_all } : {}),
      }));
    }
    return out;
  }
  if (name === 'clipboard') return { action: args.action, ...(args.text !== undefined ? { text: len(args.text) } : {}) };
  // What goes to a connected app, a skill's steps and a job's brief can hold their words too.
  if (name === 'use_connection') return { ...args, args: len(args.args) };
  if (name === 'save_skill') return { ...args, steps: len(args.steps) };
  if (name === 'schedule_job') return { ...args, brief: len(args.brief) };
  if (name === 'google_workspace') {
    const out = { ...args };
    for (const k of ['body', 'replyText', 'content', 'description', 'values', 'notes', 'cc', 'bcc']) {
      if (k in out && out[k] !== undefined) out[k] = len(typeof out[k] === 'string' ? out[k] : JSON.stringify(out[k]));
    }
    return out;
  }
  if (name === 'send_whatsapp') {
    const out = { ...args, message: len(args.message) };
    if (out.to !== undefined && normalizePhone(out.to)) out.to = len(out.to);
    return out;
  }
  if (name === 'contacts') {
    const out = { ...args };
    for (const k of ['phone', 'email', 'whatsapp', 'telegram', 'notes']) {
      if (k in out && out[k] !== undefined) out[k] = len(out[k]);
    }
    return out;
  }
  if (name === 'manage_webhook') {
    return args.url !== undefined ? { ...args, url: len(args.url) } : args;
  }
  if (name === 'trigger_webhook') {
    const out = { ...args };
    if (out.payload !== undefined) out.payload = len(typeof out.payload === 'string' ? out.payload : JSON.stringify(out.payload));
    if (out.command !== undefined) out.command = len(out.command);
    return out;
  }
  return args;
}
/** A tool call's 'tool' line in the activity log, the same for Classic and Live: its arguments through redactArgs. */
export const toolLog = ({ turn, id, name, args }) => ({ turn, id, name, args: redactArgs(name, args ?? {}) });

/** read_file / list_files / search_files. Returns { level, reason, path }. */
export function checkRead(p, home, { recursive = false } = {}) {
  home = slash(home);
  const win = isWinDrive(home);
  const abs = norm(p, home), all = bothOf(abs), hit = (list) => all.some((a) => list.some((re) => re.test(rel(a, home)) || re.test(a)));
  if (hit(SECRET)) return { ...verdict(BLOCK, `${p} holds passwords or keys, so I never read it.`), path: abs };
  if (hit(PRIVATE)) return { ...verdict(BLOCK, `${p} is another app's private data. Reading it sets off macOS privacy prompts.`), path: abs };
  const cAbs = normCmp(abs, win);
  if (recursive && (cAbs === normCmp(home, win) || abs === '/' || /^[a-z]:$/i.test(abs) || cAbs === normCmp(path.join(home, 'Library'), win) || cAbs === normCmp(path.join(home, 'AppData'), win) || /^(\/Users|\/Volumes|\/home|[a-z]:\/Users)$/i.test(abs))) {
    return { ...verdict(BLOCK, `Searching all of ${p} reaches into other apps' data and sets off macOS privacy prompts. Pick a specific folder, or use Spotlight (mdfind) to find files by name.`), path: abs };
  }
  return { ...verdict(SAFE), path: abs };
}

// Read-only folders (the second brain's raw evidence folder, _raw or wherever it's set): reading is fine, changing anything never.
// Checked where the path really leads (links followed) and in any letter case on every platform: Linux can hold the
// folder on a disk that ignores case (exFAT, NTFS, a casefold ext4 folder, a network share), where _RAW is _raw.
export const READ_ONLY_REASON = 'That is raw evidence in your second brain, so it is read-only.';
const foldCase = (p) => p.toLowerCase();
/** Whether `p` is in (or is) one of the `readOnly` folders. */
export function inReadOnly(p, home, readOnly = []) {
  if (!readOnly?.length) return false;
  home = slash(home);
  const all = bothOf(norm(p, home)).map(foldCase);
  return readOnly.some((d) => { const o = norm(d, home); return [o, realOf(o)].map(foldCase).some((r) => all.some((a) => a === r || a.startsWith(r + '/'))); });
}

/** write_file. Existing files need a yes; secrets, startup files and system folders never. `own`: a folder that is
 *  the writer's own (an agent's folder), where overwriting needs no yes; only where the path really leads counts.
 *  `readOnly`: folders nothing may be written in (see inReadOnly). */
export function checkWrite(p, home, { exists = false, own = null, readOnly = [] } = {}) {
  home = slash(home);
  const win = isWinDrive(home);
  const abs = norm(p, home), r = rel(abs, home), all = bothOf(abs);
  if (inReadOnly(abs, home, readOnly)) return { ...verdict(BLOCK, READ_ONLY_REASON), path: abs };
  if (all.some((a) => [...SECRET, ...NO_WRITE].some((re) => re.test(rel(a, home)) || re.test(a)))) {
    return { ...verdict(BLOCK, `${p} is a protected file (keys, settings, startup scripts or an app), so I won't write to it.`), path: abs };
  }
  const realHome = realOf(home), inside = (a) => [home, realHome].some((h) => strictlyUnderDir(a, h, win)) || /^\/(private\/)?tmp\//.test(a);
  const okInside = all.every(inside) || (process.platform === 'win32' && win && all.length === 2 && inside(all[1]) && !hasSymlinkAncestor(abs));
  if (!okInside) {
    return { ...verdict(BLOCK, `I only write files inside your home folder, not ${p}.`), path: abs };
  }
  if (exists && own) {
    const o = norm(own, home), ro = realOf(o), within = (a) => [o, ro].some((d) => underDir(a, d, win));
    if (all.every(within) || (process.platform === 'win32' && win && all.length === 2 && within(all[1]) && !hasSymlinkAncestor(abs))) return { ...verdict(SAFE), path: abs };
  }
  if (exists) return { ...verdict(ASK, `Overwrite ${r || abs}?`), path: abs };
  return { ...verdict(SAFE), path: abs };
}

// ---------- shell commands ----------

// Split into simple commands on ; && || | & and newlines, outside quotes. Returns null if quoting is unbalanced.
export function splitCommand(cmd) {
  const parts = []; let cur = '', q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"') cur += cmd[++i] ?? ''; continue; }
    if (c === '\\') { cur += c + (cmd[++i] ?? ''); continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    // 2>&1, <&3 and &>file are redirects, not "run in the background".
    if (c === '&' && (cmd[i - 1] === '>' || cmd[i - 1] === '<' || (cmd[i + 1] === '>' && cmd[i - 1] !== '&'))) { cur += c; continue; }
    if (c === ';' || c === '\n' || c === '|' || c === '&') {
      if (cur.trim()) parts.push({ text: cur.trim(), pipeIn: false });
      cur = '';
      if ((c === '|' || c === '&') && cmd[i + 1] === c) i++;
      else if (c === '|') parts.push({ pipe: true });
      continue;
    }
    cur += c;
  }
  if (q) return null;
  if (cur.trim()) parts.push({ text: cur.trim() });
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].pipe) { if (out.length && parts[i + 1] && !parts[i + 1].pipe) parts[i + 1].pipeIn = true; continue; }
    out.push(parts[i]);
  }
  return out;
}

const words = (s) => (s.match(/"(?:\\.|[^"])*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(['"])([\s\S]*)\1$/, '$2'));
// Skip env assignments and wrappers to find the program that really runs. `assigns`: it sets environment variables
// for it (PAGER=, MANPAGER=, GIT_EXTERNAL_DIFF= and the like can make a read-only program run another one).
function program(ws) {
  let i = 0, assigns = false;
  while (i < ws.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[i])) { i++; assigns = true; }
  while (i < ws.length && ['command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'caffeinate', 'env', 'xargs', 'stdbuf'].includes(path.basename(ws[i]))) {
    i++; while (i < ws.length && ws[i].startsWith('-')) i++;
    while (i < ws.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[i])) { i++; assigns = true; }
  }
  return { name: slash(ws[i] ?? '').split('/').pop().replace(/\.(exe|com|bat|cmd)$/i, ''), args: ws.slice(i + 1), assigns };
}
// "Read-only" programs that still write a file named in their arguments, or run another program they're given.
// Said why, or null when the arguments are harmless.
function sideEffect(name, args) {
  const plain = args.filter((a) => !a.startsWith('-')), flag = (re) => args.some((a) => re.test(a));
  if (name === 'sort' && flag(/^(-o.*|--output(=.*)?)$/)) return '`sort -o` writes a file.';
  if (name === 'uniq' && plain.length >= 2) return '`uniq` with two files writes the second one.';
  if (name === 'xxd' && (flag(/^-r/) || plain.length >= 2)) return '`xxd` here writes a file.';
  if (name === 'tree' && flag(/^-o/)) return '`tree -o` writes a file.';
  if (name === 'file' && flag(/^-C$/)) return '`file -C` writes a file.';
  if ((name === 'less' || name === 'more') && flag(/^(-[oO].*|--log-file(=.*)?|--LOG-FILE(=.*)?)$/)) return '`less` here writes a log file.';
  if (name === 'man' && flag(/^(-[PHt].*|--pager(=.*)?|--html(=.*)?)$/)) return '`man` here runs another program.';
  if ((name === 'rg' || name === 'ag') && flag(/^(--pre(-glob)?(=.*)?|--pager(=.*)?|--search-zip|-z)$/)) return `\`${name}\` here runs another program on each file.`;
  if (name === 'fd' && flag(/^(-x|-X|--exec(-batch)?(=.*)?)$/)) return '`fd` here runs a command on each file.';
  if (name === 'sysctl' && (flag(/^-w$/) || plain.some((a) => a.includes('=')))) return '`sysctl` here changes system settings.';
  if (name === 'git' && flag(/^--(output|ext-diff|textconv)(=.*)?$/)) return '`git` here writes a file or runs a diff program.';
  return null;
}

const BLOCKED_PROGRAMS = {
  sudo: 'needs admin rights', doas: 'needs admin rights', su: 'switches user', mkfs: 'erases disks', newfs_apfs: 'erases disks',
  newfs_hfs: 'erases disks', fdisk: 'edits disk partitions', gpt: 'edits disk partitions', csrutil: 'changes Mac security',
  nvram: 'changes firmware settings', bless: 'changes how the Mac boots', shutdown: 'shuts the Mac down', reboot: 'restarts the Mac',
  halt: 'shuts the Mac down', launchctl: 'installs or stops background services', crontab: 'schedules commands to run on their own',
  tccutil: 'resets privacy permissions', systemsetup: 'changes system settings', dscl: 'edits user accounts', sysadminctl: 'edits user accounts',
  passwd: 'changes passwords', chflags: 'changes protected file flags', kextload: 'loads kernel code', spctl: 'changes app security checks',
  srm: 'shreds files', shred: 'shreds files', wipefs: 'erases disks', fsck: 'repairs disks', mount: 'mounts disks', umount: 'unmounts disks',
  // Windows
  format: 'erases disks', diskpart: 'edits disks', bcdedit: 'changes how Windows boots', vssadmin: 'deletes backups', wbadmin: 'deletes backups',
  schtasks: 'schedules commands to run on their own', takeown: 'takes over protected files', runas: 'needs admin rights', cipher: 'can wipe disk space',
  sc: 'installs or stops services', netsh: 'changes network and firewall settings', setx: 'changes system settings for good',
  // Linux
  pkexec: 'needs admin rights', 'systemd-run': 'starts programs as background services', at: 'schedules commands to run on their own',
  batch: 'schedules commands to run on their own', 'kwallet-query': 'reads your saved passwords',
};
const SHELLS = new Set(['powershell', 'pwsh', 'cmd', 'sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'python', 'python3', 'node', 'perl', 'ruby', 'php', 'osascript', 'swift', 'deno', 'bun', 'lua']);
// Read-only programs that are fine to run without asking (paths still checked).
const READ_ONLY = new Set([
  'ls', 'cd', 'pwd', 'date', 'cal', 'whoami', 'id', 'uname', 'sw_vers', 'hostname', 'uptime', 'which', 'type', 'whereis', 'echo', 'printf',
  'cat', 'head', 'tail', 'less', 'more', 'wc', 'file', 'stat', 'du', 'df', 'tree', 'basename', 'dirname', 'realpath', 'readlink',
  'grep', 'egrep', 'fgrep', 'rg', 'ag', 'find', 'fd', 'mdfind', 'mdls', 'locate', 'sort', 'uniq', 'cut', 'tr', 'column', 'jq', 'diff', 'cmp',
  'ps', 'pgrep', 'top', 'vm_stat', 'sysctl', 'system_profiler', 'ioreg', 'pmset', 'defaults', 'networksetup', 'scutil', 'ifconfig',
  'sw_vers', 'arch', 'nproc', 'env', 'printenv', 'true', 'false', 'test', 'seq', 'expr', 'bc', 'md5', 'shasum', 'cksum', 'xxd', 'od',
  'man', 'tldr', 'git', 'npm', 'node', 'python3', 'python', 'brew', 'cargo', 'rustc', 'go', 'java', 'ruby', 'pip', 'pip3',
]);
// For tools that change things depending on the subcommand, these subcommands only look.
const READ_ONLY_SUB = {
  // Only the looking forms: `git branch -D`, `git tag -d`, `git remote add` change the repo. diff, show, blame and
  // log -p can run a program a downloaded repo's own settings name (textconv), so they ask.
  git: /^(status|rev-parse|ls-files|shortlog|describe|config\s+--get\b|stash\s+list|--version|-v)\b|^log\b(?!.*\s(-p|-u|--patch|-L|--ext-diff|--textconv)\b)|^branch(\s+(-a|-r|-v|-vv|--list|--all|--remotes|--show-current|--merged|--no-merged|--contains))*\s*$|^tag(\s+(-l|--list))?(\s+[^-\s]\S*)?\s*$|^remote(\s+-v)?\s*$|^remote\s+(show|get-url)\s+\S+\s*$/,
  npm: /^(ls|list|view|info|outdated|audit|--version|-v|-h|help|config\s+get|root|prefix|bin|search|explain|why)\b/,
  brew: /^(list|ls|info|search|outdated|deps|leaves|config|doctor|--version|--prefix|home)\b/,
  cargo: /^(--version|-V|tree|metadata|search)\b/, pip: /^(list|show|freeze|--version|search)\b/, pip3: /^(list|show|freeze|--version)\b/,
  defaults: /^(read|domains|find|read-type)\b/, networksetup: /^-(list|get)/, pmset: /^-g\b/,
  node: /^(-v|--version)$/, python3: /^(-V|--version)$/, python: /^(-V|--version)$/, ruby: /^(-v|--version)$/, go: /^(version|env)\b/,
  java: /^(-version|--version)$/, rustc: /^(-V|--version)$/, env: /^$/, printenv: /^$/,
};

// The program only looks, whatever paths it's given: the READ_ONLY list's rule (and sed -n …p), without side effects.
function looksOnly(name, args, joined, prog) {
  if (name === 'sed') { const flags = args.filter((a) => a.startsWith('-')), rest = args.filter((a) => !a.startsWith('-')); return flags.length > 0 && flags.every((f) => f === '-n') && rest.length >= 1 && /^((\d+|\$)(,(\d+|\$))?|\/[^/;{}]*\/)p$/.test(rest[0]); }
  if (name === 'find' && /\s-(delete|exec|execdir|ok|okdir|fprint\w*)\b/.test(' ' + joined)) return false;
  if (!READ_ONLY.has(name) || prog.assigns || sideEffect(name, args)) return false;
  const sub = READ_ONLY_SUB[name];
  return !sub || sub.test(joined.trim());
}

// The folders a changing command may change everything under, even without naming what's inside: find's start
// folders (-delete, -exec), the repo for git's tree-wide subcommands, where tar and unzip extract, the destination of
// a recursive copy, the paths of a recursive rm or chmod. cwd: the folder it runs in.
const GIT_TREE = /^(checkout|restore|clean|stash|reset|switch|pull|merge|rebase|apply|am|cherry-pick|revert|read-tree|checkout-index|rm|mv|worktree|filter-branch|update-index)\b/;
function repoOf(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(nodePath.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}
function treeTargets(name, args, pathArgs, joined, cwd, home) {
  const plain = pathArgs.filter((a) => !a.startsWith('-')), opt = (re) => { const i = args.findIndex((a) => re.test(a)); return i < 0 ? null : (args[i].includes('=') ? args[i].split('=')[1] : pathArgs[i + 1]); };
  if (name === 'find') { const i = args.findIndex((a) => /^[-(!]/.test(a)); const t = pathArgs.slice(0, i < 0 ? args.length : i); return t.length ? t : [cwd]; }
  if (name === 'git') {
    const c = args[0] === '-C' ? norm(pathArgs[1] ?? '.', home) : cwd, sub = (args[0] === '-C' ? args.slice(2) : args).join(' ');
    const repo = GIT_TREE.test(sub) ? repoOf(norm(c, home)) : null;
    return repo ? [repo] : [];
  }
  if (name === 'tar') return /^-?[a-zA-Z]*x[a-zA-Z]*$/.test(args[0] ?? '') || args.some((a) => /^-[a-zA-Z]*x[a-zA-Z]*$/.test(a) || a === '--extract' || a === '--get') ? [opt(/^(-C|--directory(=.*)?)$/) ?? cwd] : [];
  if (name === 'unzip') return [opt(/^-d$/) ?? cwd];
  if (['cp', 'rsync', 'ditto'].includes(name)) return name === 'ditto' || /(^|\s)-[a-zA-Z]*[rRa]|--recursive|--archive|--delete/.test(joined) ? plain.slice(-1) : [];
  if (/(^|\s)-[a-zA-Z]*[rR]|--recursive/.test(joined)) return plain.length ? plain : [cwd];
  return [];
}

function checkSimple(text, pipeIn, home, cwd = home, opts = {}) {
  const ws = words(text);
  const prog = program(ws), args = prog.args;
  // Path checks see relative arguments from the folder a cd moved to.
  const at = (a) => (cwd !== home && !a.startsWith('-') && !/^[~/$]/.test(a) && !/^[a-z]:[\\/]/i.test(a) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(a) ? path.join(cwd, slash(a)) : a);
  const pathArgs = args.map(at);
  const name = prog.name.replace(/^(mkfs|newfs|fsck)[._].*$/, '$1').toLowerCase();
  const joined = args.join(' ');
  if (!name) return verdict(SAFE);
  if (BLOCKED_PROGRAMS[name]) return verdict(BLOCK, `\`${name}\` ${BLOCKED_PROGRAMS[name]}.`);
  // A command that may change things never names a path in a read-only folder (rm, mv, touch, sed -i, find -delete…).
  // Only the looking ones pass (cat, ls, grep), and cp, ditto, rsync and ln may still read from there: their last
  // path is the one they write.
  const ro = opts.readOnly;
  if (ro?.length) {
    const plain = pathArgs.filter((a) => !a.startsWith('-')), named = ['cp', 'ditto', 'rsync', 'ln', 'install'].includes(name) ? plain.slice(-1) : plain;
    const hits = (a) => (/[*?[]/.test(a) ? (globHits(a, home, cwd) ?? [a]) : [a]).some((x) => inReadOnly(x.replace(/^\$\{?HOME\}?(?=\/|$)/, '~'), home, ro));
    if (named.some(hits) && !looksOnly(name, args, joined, prog)) return verdict(BLOCK, READ_ONLY_REASON);
    // Nor a whole tree that holds one: commands start in the second brain, the folder above _raw.
    if (!looksOnly(name, args, joined, prog) && treeTargets(name, args, pathArgs, joined, cwd, home).some((t) => ro.some((d) => inReadOnly(d, home, [t])))) return verdict(BLOCK, READ_ONLY_REASON);
  }
  if (name === 'diskutil' && /\b(erase\w*|partition\w*|zero\w*|secureErase|reformat|apfs\s+(delete|erase)\w*|unmount\w*|eject)\b/i.test(joined)) return verdict(BLOCK, '`diskutil` would erase or change a disk.');
  if (name === 'dd' && /\bof=/.test(joined)) return verdict(BLOCK, '`dd` writing to a file or disk can wipe it.');
  if (name === 'security' && /\b(find-(generic|internet)-password|dump-keychain|export|delete-keychain|unlock-keychain|set-keychain|add-trusted-cert|authorizationdb)\b/.test(joined)) return verdict(BLOCK, '`security` would read or change your saved passwords and certificates.');
  if (name === 'reg' && /^(delete|add|import|restore|load|copy)\b/i.test(joined)) return verdict(BLOCK, '`reg` would change the Windows registry.');
  // Linux: the desktop's keyring, background services and the D-Bus calls that reach either.
  if (name === 'secret-tool') return verdict(BLOCK, '`secret-tool` reads or changes your saved passwords.');
  if (name === 'systemctl' && /\b(enable|disable|reenable|preset|start|stop|restart|reload|try-restart|kill|mask|unmask|link|edit|revert|set-default|isolate|daemon-reload|reboot|poweroff|halt|suspend|hibernate|set-environment|import-environment)\b/.test(joined)) return verdict(BLOCK, '`systemctl` here installs, starts or stops background services.');
  if (['gdbus', 'dbus-send', 'busctl', 'qdbus', 'qdbus6'].includes(name) && /org\.freedesktop\.(secrets|impl\.portal\.Secret)|org\.kde\.kwalletd|org\.gnome\.keyring|org\.freedesktop\.systemd1/i.test(joined)) return verdict(BLOCK, `\`${name}\` here would reach your saved passwords or background services.`);
  if ((name === 'powershell' || name === 'pwsh') && /(-e(nc(odedcommand)?)?\s|iex\b|invoke-expression|downloadstring|downloadfile|invoke-webrequest|\biwr\b|start-bitstransfer|set-executionpolicy|remove-item\b.*-recurse)/i.test(joined)) return verdict(BLOCK, 'that PowerShell command downloads and runs code, or deletes whole folders.');
  if (['rd', 'rmdir', 'del', 'erase'].includes(name) && /\/s\b/i.test(joined)) {
    const t = args.filter((a) => !a.startsWith('/'));
    if (!t.length || t.some((x) => { const a = norm(x.replace(/[\\/]\*(\.\*)?$/, ''), home); return a === home || /^[a-z]:\/?$/i.test(a) || path.dirname(a) === path.dirname(home) || /\/(Desktop|Documents|Downloads)$/i.test(a); })) return verdict(BLOCK, 'that would delete a whole folder like your home, Desktop or Documents.');
    return verdict(ASK, 'This deletes folders and everything inside them.');
  }
  if (pipeIn && SHELLS.has(name)) return verdict(BLOCK, `piping into \`${name}\` runs code that hasn't been checked (like a downloaded script).`);
  if (SHELLS.has(name) && /(^|\s)-(c|e)\b/.test(joined) && !READ_ONLY_SUB[name]?.test(joined)) {
    const inner = joined.replace(/^.*?-(c|e)\s+/, '');
    const v = classifyCommand(inner, home, { cwd, own: opts.own, readOnly: opts.readOnly });
    return v.level === SAFE ? verdict(ASK) : v;
  }
  if (['eval', 'source', '.'].includes(name)) return verdict(ASK);
  if ((name === 'killall' || name === 'pkill') && /\b(WindowServer|loginwindow|launchd|kernel_task|Finder|Dock|SystemUIServer|coreaudiod)\b/i.test(joined)) return verdict(BLOCK, `stopping ${joined} would break the Mac until a restart.`);
  if (name === 'kill' && /(^|\s)(-\d+\s+)?(1|-1)$/.test(joined)) return verdict(BLOCK, '`kill` on every process would crash the Mac.');
  if (name === 'rm' || name === 'rmdir' || name === 'unlink' || name === 'trash') {
    const recursive = /(^|\s)-[a-zA-Z]*[rR]|--recursive/.test(joined);
    const targets = args.filter((a) => !a.startsWith('-'));
    const broad = targets.some((t) => {
      const abs = /[*?]/.test(t) && path.dirname(t) === '.' ? home : norm(t.replace(/\/\*$/, ''), home);
      return abs === '/' || abs === home || path.dirname(abs) === '/' || abs === path.join(home, 'Library') || abs === path.join(home, 'Desktop') || abs === path.join(home, 'Documents') || abs === path.join(home, 'Downloads') || /^\$(HOME|\{HOME\})\/?$/.test(t) || t === '..' || t === '../' || t === '~/' || t === '*';
    });
    if (broad || (recursive && targets.some((t) => t.includes('*')))) return verdict(BLOCK, '`rm` on a whole folder like your home, Desktop or Documents would delete too much.');
    return verdict(ASK, recursive ? 'This deletes folders and everything inside them.' : 'This deletes files.');
  }
  if ((name === 'chmod' || name === 'chown') && /(^|\s)-[a-zA-Z]*R/.test(joined)) {
    const t = args.filter((a) => !a.startsWith('-')).slice(1);
    if (t.some((x) => { const a = norm(x, home); return a === '/' || a === home || path.dirname(a) === '/'; })) return verdict(BLOCK, `changing permissions on all of ${t.join(' ')} could lock you out of your files.`);
  }
  if (name === 'mv' && args.filter((a) => !a.startsWith('-')).some((t) => { const a = norm(t, home); return a === home || a === '/' || path.dirname(a) === '/'; })) return verdict(BLOCK, '`mv` of your whole home folder or a system folder would break the Mac.');
  if (name === 'git' && /\bpush\b.*(\s--force\b|\s-f\b|\s\+)/.test(joined)) return verdict(ASK, 'Force-pushing can erase work on the remote.');
  if (name === 'npm' && /\b(publish|unpublish|deprecate|owner|token|adduser|login)\b/.test(joined)) return verdict(ASK);
  // Walking the whole home folder (find ~, grep -r ~, du ~) trips macOS privacy prompts for Music, Photos, iCloud and other apps.
  if (['find', 'fd', 'grep', 'egrep', 'rg', 'ag', 'du', 'tree', 'ls'].includes(name)) {
    const recursive = name === 'find' || name === 'fd' || name === 'rg' || name === 'ag' || name === 'tree' || name === 'du' || /(^|\s)-[a-zA-Z]*[rR]/.test(joined);
    for (const a of pathArgs.filter((x) => !x.startsWith('-'))) {
      if (/^\$(HOME|\{HOME\})/.test(a)) { const v = checkRead(a.replace(/^\$\{?HOME\}?/, '~'), home, { recursive }); if (v.level !== SAFE) return verdict(v.level, v.reason); continue; }
      if (!/^[~/.]/.test(a)) continue;
      const v = checkRead(a, home, { recursive });
      if (v.level !== SAFE) return verdict(v.level, v.reason);
    }
    if (name === 'find' && /\s-(delete|exec|execdir|ok|okdir|fprint\w*)\b/.test(' ' + joined)) return verdict(ASK, '`find` here also changes or runs things.');
  }
  // Any path that looks like a secret, in any command, means no: also where a symlink leads, and every file a
  // wildcard would match (~/.ss*/id_* matches no rule as written, but the shell turns it into ~/.ssh/id_rsa).
  for (const a of pathArgs) {
    if (!/[/~.]/.test(a) || a.startsWith('-') && !a.includes('=')) continue;
    const t = a.includes('=') ? a.split('=').slice(1).join('=') : a;
    if (/^[a-z]+:\/\//i.test(t)) continue;
    const isSecret = (x) => bothOf(norm(x, home)).some((n) => SECRET.some((re) => re.test(rel(n, home)) || re.test(n))) || SECRET.some((re) => re.test(x));
    if (isSecret(t)) return verdict(BLOCK, `${t} holds passwords or keys, so I never touch it.`);
    if (/[*?[]/.test(t)) {
      const hits = globHits(t, home, cwd);
      if (hits === null) return verdict(ASK, `I can't tell which files ${t} would match.`);
      if (hits.some(isSecret)) return verdict(BLOCK, `${t} matches files with passwords or keys, so I never touch it.`);
    }
  }
  // Making folders is like write_file making a new file: fine where writing is, a yes elsewhere, never where it's blocked.
  if (name === 'mkdir') {
    for (const a of pathArgs.filter((x) => !x.startsWith('-'))) {
      const w = checkWrite(a, home, { own: opts.own, readOnly: opts.readOnly });
      if (w.level === BLOCK) return w.path.startsWith(slash(home) + '/') || /^\/(private\/)?tmp\//.test(w.path) ? verdict(BLOCK, w.reason) : verdict(ASK, w.reason);
    }
    return verdict(SAFE);
  }
  // sed -n '120,140p' file (or /word/p) only prints lines: read-only. Any other sed script (s///, w, e, -i) still asks.
  if (name === 'sed') {
    const flags = args.filter((a) => a.startsWith('-')), rest = args.filter((a) => !a.startsWith('-'));
    if (flags.length && flags.every((f) => f === '-n') && rest.length >= 1 && /^((\d+|\$)(,(\d+|\$))?|\/[^/;{}]*\/)p$/.test(rest[0])) return verdict(SAFE);
    return verdict(ASK);
  }
  if (READ_ONLY.has(name)) {
    const sub = READ_ONLY_SUB[name];
    if (sub && !sub.test(joined.trim())) return verdict(ASK);
    const side = sideEffect(name, args);
    if (side) return verdict(ASK, side);
    if (prog.assigns) return verdict(ASK, 'Setting environment variables can change what that program runs.');
    return verdict(SAFE);
  }
  return verdict(ASK);
}

// The files a wildcard argument would match (at most a few thousand), or null when that can't be worked out
// (** over whole trees, or no glob support): then it asks.
function globHits(t, home, cwd) {
  if (/\*\*/.test(t) || typeof fs.globSync !== 'function') return null;
  const pattern = t.startsWith('~/') ? path.join(slash(home), t.slice(2)) : t;
  try {
    const hits = fs.globSync(pattern, { cwd: slash(cwd ?? home) }).slice(0, 5000).map((h) => (isAbs(slash(h)) ? slash(h) : path.join(slash(cwd ?? home), slash(h))));
    return hits;
  } catch { return null; }
}

// Files a command writes with > >> &>, quotes removed; /dev/null and 2>&1 style copies left out.
const redirectTargets = (text) => [...text.matchAll(/(?:^|[^>])>{1,2}(?!&)\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g)]
  .map((m) => m[1].replace(/^(['"])([\s\S]*)\1$/, '$2')).filter((t) => t && t !== '/dev/null');

/** run_command. SAFE runs, ASK needs the user's yes, BLOCK never runs. `exists(path)`, if given, lets a redirect
 *  that makes a new file run like write_file making one; without it every redirect asks. */
// "for i in 1 2 3; do echo $i > n$i.txt; done" (also with seq 1 N): a plain loop that only writes new files.
// It's run like the same commands written out one by one (so each file is checked like write_file making a new
// one); anything else in a loop still asks.
function unrollLoop(s) {
  const m = s.match(/^((?:(?:cd|mkdir(?:\s+-p)?)\s+[^;&|`$()]+?\s*&&\s*)*)for\s+([a-z_]\w*)\s+in\s+((?:[\w.-]+\s*)+|\$\(\s*seq\s+(\d+)\s+(\d+)\s*\))\s*;\s*do\s+([^;`$()]*?(?:\$\{?\2\}?[^;`$()]*?)*)\s*;?\s*done((?:\s*&&\s*[^;`$()|]+)?)$/);
  if (!m) return null;
  const [, pre, v, list, a, b, body, post] = m;
  const vals = a != null ? (Number(b) - Number(a) >= 0 && Number(b) - Number(a) < 100 ? Array.from({ length: Number(b) - Number(a) + 1 }, (_, i) => String(Number(a) + i)) : null) : list.trim().split(/\s+/);
  if (!vals || vals.length > 100 || !/^(echo|printf)\b/.test(body.trim()) || !/>/.test(body)) return null;
  return pre + vals.map((x) => body.replace(new RegExp(`\\$\\{?${v}\\}?(?!\\w)`, 'g'), x)).join(' && ') + post;
}

/** `cwd`: the folder the command starts in (default home); `own`: the runner's own folder (see checkWrite). */
export function classifyCommand(cmd, home, { exists, cwd: start = null, own = null, readOnly = [] } = {}) {
  home = slash(home);
  const s0 = String(cmd ?? '').trim();
  const s = unrollLoop(s0) ?? s0;
  if (!s) return verdict(BLOCK, 'That command is empty.');
  if (/:\s*\(\s*\)\s*\{.*:\s*\|\s*:.*\}/.test(s)) return verdict(BLOCK, 'That is a fork bomb.');
  if (/\b(curl|wget|fetch)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da|k|fi)?sh\b/.test(s) || /\bbase64\s+(-d|--decode|-D)\b[^|]*\|\s*(ba|z)?sh\b/.test(s)) return verdict(BLOCK, 'Downloading a script and running it straight away skips every check.');
  const parts = splitCommand(s);
  if (!parts) return verdict(ASK, "I couldn't read that command clearly.");
  let level = SAFE, reason = '';
  // The folder each part runs in, so relative paths after a cd are checked where they really point. null: unknown.
  let cwd = start ? norm(start, home) : home;
  for (const p of parts) {
    let v = checkSimple(p.text, p.pipeIn, home, cwd ?? home, { own, readOnly });
    // Where it runs can't be told (cd into a wildcard or a variable): with read-only folders, nothing that changes.
    if (cwd == null && readOnly?.length && v.level !== SAFE) return verdict(BLOCK, `${READ_ONLY_REASON} I can't tell which folder that runs in, so I won't change anything there.`);
    if (cwd == null && v.level === SAFE) v = verdict(ASK, "I can't tell which folder that runs in.");
    // In a read-only folder only the looking commands run: anything that may change things is refused there.
    if (v.level !== BLOCK && v.level !== SAFE && cwd != null && inReadOnly(cwd, home, readOnly)) return verdict(BLOCK, READ_ONLY_REASON);
    for (const r of redirectTargets(p.text)) {
      const t = /^~/.test(r) || isAbs(slash(r)) ? r : path.join(cwd ?? home, slash(r));
      const w = checkWrite(t, home, { exists: !exists || !!exists(norm(t, home)), own, readOnly });
      if (w.level === BLOCK) return verdict(BLOCK, w.reason);
      if ((w.level === ASK || cwd == null || /[$`*?{]/.test(r)) && v.level === SAFE) v = verdict(ASK, w.reason);
    }
    const ws = words(p.text);
    if (ws[0] === 'cd') {
      const t = ws[1];
      if (!t || t === '~') cwd = home;
      else if (cwd == null || /[$`*?]/.test(t) || t === '-') cwd = null;
      else cwd = norm(/^~/.test(t) || isAbs(slash(t)) ? t : path.join(cwd, slash(t)), home);
    }
    if (v.level === BLOCK) return v;
    if (v.level === ASK && level === SAFE) { level = ASK; reason = v.reason; }
  }
  // Command substitution and background jobs change things in ways the parts don't show.
  if (level === SAFE && (/\$\(|`/.test(s) || /(^|\s)&\s*$/.test(s))) level = ASK;
  return verdict(level, reason);
}

// ---------- opening things and fetching pages ----------

const RUNNABLE = /\.(app|command|sh|bash|zsh|tool|terminal|scpt|scptd|applescript|workflow|action|pkg|mpkg|dmg|jar|py|rb|pl|js|mjs|exe|bat|cmd|ps1|vbs|msi|lnk|shortcut|mobileconfig|kext|plugin|prefPane|saver|desktop|appimage|deb|rpm|run|flatpakref|flatpak|snap)\/?$/i;
// Where installed apps live: opening one there just starts it. Linux lists them as .desktop files; Windows keeps
// installed programs under Program Files, per-user Local/Programs, and Start Menu/Programs (never Startup).
const APP_DIRS = ['/Applications/', '/System/Applications/', '/System/Library/CoreServices/', '/usr/share/applications/', '/usr/local/share/applications/', '/var/lib/flatpak/exports/share/applications/', '/var/lib/snapd/desktop/applications/'];
const WIN_APP_DIRS = /^[a-z]:\/(?:program files(?: \(x86\))?\/|users\/[^/]+\/appdata\/local\/programs\/|programdata\/microsoft\/windows\/start menu\/programs\/|users\/[^/]+\/appdata\/roaming\/microsoft\/windows\/start menu\/programs\/)/i;
const WIN_STARTUP_DIR = /\/start menu\/programs\/startup(\/|$)/i;

// Strictly parameterized game-launcher URIs (Steam, Epic Games, Ubisoft Connect, Battle.net).
const SAFE_GAME_URIS = [
  /^steam:\/\/rungameid\/\d{1,12}$/i,
  /^com\.epicgames\.launcher:\/\/apps\/[A-Za-z0-9._:%-]{1,160}\?action=launch(?:&silent=true)?$/i,
  /^uplay:\/\/launch\/\d{1,10}\/\d{1,4}$/i,
  /^battlenet:\/\/[A-Za-z0-9_]{2,24}$/i,
];
export const isSafeGameUri = (target) => SAFE_GAME_URIS.some((re) => re.test(String(target ?? '').trim()));

/** open: websites and mail, documents and folders, safe game launcher URIs, and apps by name. Not scripts, installers or odd links. */
export function checkOpen(target, home, { executable = false } = {}) {
  home = slash(home);
  const t = String(target ?? '').trim();
  if (!t) return verdict(BLOCK, 'Nothing to open.');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(t)?.[1]?.toLowerCase();
  if (scheme && !/^[a-z]:[\\/]/i.test(t)) {
    if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') return verdict(SAFE);
    if (scheme === 'ms-settings') return verdict(SAFE); // a page of Windows Settings, nothing that runs (#81)
    if (isSafeGameUri(t)) return verdict(SAFE);
    return verdict(BLOCK, `I only open web and mail links, not ${scheme}: links.`);
  }
  if (/^[~/.]/.test(t) || /^[a-z]:[\\/]/i.test(t)) {
    const abs = norm(t, home);
    const r = checkRead(abs, home);
    if (r.level === BLOCK) return verdict(BLOCK, r.reason);
    const inWinApps = WIN_APP_DIRS.test(abs) && !WIN_STARTUP_DIR.test(abs) && /\.(exe|lnk)$/i.test(abs);
    const inApps = APP_DIRS.some((d) => abs.startsWith(d)) || inWinApps;
    if ((RUNNABLE.test(abs) || executable) && !inApps) return verdict(BLOCK, `${t} is a script, installer or app that would run, so I won't open it. Open it yourself if you trust it.`);
    if (!inApps && SYSTEM_ROOTS.some((d) => abs === d || abs.startsWith(d + '/'))) return verdict(BLOCK, `${t} is a system file, so I won't open it.`);
    return verdict(SAFE);
  }
  if (/[/\\]|\.\./.test(t)) return verdict(BLOCK, `"${t}" isn't an app name.`);
  return verdict(SAFE);
}

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?|\[?f[cd][0-9a-f:]*\]?|\[?fe80:[0-9a-f:]*\]?)$/i;

/** An IP address that isn't on the public internet: this computer, the local network, link-local (cloud metadata),
 *  carrier-grade NAT, multicast and reserved ranges, also written as IPv4 inside IPv6 (::ffff:127.0.0.1). */
export function isPrivateAddress(ip) {
  let a = String(ip ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const mapped = a.match(/^(?:0*:)*:?ffff:(?:0+:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) { const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16); a = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`; }
  const v4 = a.match(/^(?:.*:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [b0, b1] = [Number(v4[1]), Number(v4[2])];
    return b0 === 0 || b0 === 10 || b0 === 127 || (b0 === 100 && b1 >= 64 && b1 <= 127) || (b0 === 169 && b1 === 254) || (b0 === 172 && b1 >= 16 && b1 <= 31)
      || (b0 === 192 && (b1 === 168 || (b1 === 0 && Number(v4[3]) === 0))) || (b0 === 198 && (b1 === 18 || b1 === 19)) || b0 >= 224;
  }
  if (!a.includes(':')) return false;
  return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a) || /^64:ff9b:/.test(a) || /^0*:/.test(a) && /^[0:]*(:1)?$/.test(a);
}

/** web_fetch: public web pages only, so a web page can't steer Sidekick into the user's router or local apps.
 *  checkFetch also checks the addresses a name resolves to, before each request and redirect hop. */
export function checkUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { return verdict(BLOCK, "That isn't a valid link."); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return verdict(BLOCK, 'I only fetch http and https pages.');
  if (u.username || u.password) return verdict(BLOCK, 'Links with passwords in them are blocked.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (PRIVATE_HOST.test(u.hostname) || ((/^[\d.]+$/.test(host) || host.includes(':')) && isPrivateAddress(host))) return verdict(BLOCK, `${u.hostname} is on your own computer or network, so I won't fetch it.`);
  return verdict(SAFE);
}

/** checkUrl, plus a refusal when the host resolves to this computer or the local network (a public name can point at
 *  127.0.0.1). A name that doesn't resolve is let through: the request itself then fails. lookup: dns.lookup's shape. */
export async function checkFetch(url, { lookup = dns.lookup } = {}) {
  const v = checkUrl(url);
  if (v.level === BLOCK) return v;
  const host = new URL(String(url)).hostname.replace(/^\[|\]$/g, '');
  const addrs = await Promise.resolve().then(() => lookup(host, { all: true })).catch(() => []);
  if ((Array.isArray(addrs) ? addrs : []).some((x) => isPrivateAddress(x?.address))) return verdict(BLOCK, `${host} leads to your own computer or network, so I won't fetch it.`);
  return verdict(SAFE);
}

/** A link the user clicked in a reply: opened in their browser, so web and mail links only (no file:, apps or scripts). */
export function checkLink(url) {
  let u;
  try { u = new URL(String(url)); } catch { return verdict(BLOCK, "That isn't a valid link."); }
  if (u.protocol === 'mailto:') return verdict(SAFE);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return verdict(BLOCK, 'Only web and email links open from a reply.');
  if (u.username || u.password) return verdict(BLOCK, 'Links with passwords in them are blocked.');
  return verdict(SAFE);
}

/** A yes from the user, typed or spoken. */
export const isYes = (text) => /^\s*(y|yes|yeah|yep|yup|ok|okay|sure|go|go ahead|do it|run it|allow|confirm)\b/i.test(String(text ?? ''));

// ---------- drawing on screen ----------

/** What a draw call may do beyond drawing. kind: 'open' (a page in the browser, like a link in a reply), 'photo' and
 *  'favicon' (fetched for a card, like web_fetch), 'type' (into a field, like act_in_app: only with actions allowed;
 *  the macOS helper still refuses the HANDS_OFF apps), 'copy' (to the clipboard), 'button' (a next-step button:
 *  ask sends its words as a new request, open and copy follow the rules above). */
export function checkDrawAction({ kind, url, text, action } = {}, { allowActions = false } = {}) {
  switch (kind) {
    case 'open': return checkLink(url);
    case 'photo': case 'favicon': return checkUrl(url);
    case 'type':
      if (!allowActions) return verdict(BLOCK, 'Typing into apps is switched off (Allow File Edits & Commands).');
      if (!String(text ?? '').length || String(text).length > 2000) return verdict(BLOCK, 'Nothing (or far too much) to type.');
      return verdict(SAFE);
    case 'copy': return String(text ?? '').length && String(text).length <= 10_000 ? verdict(SAFE) : verdict(BLOCK, 'Nothing (or far too much) to copy.');
    case 'button': {
      const a = action ?? {};
      if (a.do === 'ask') return String(a.value ?? '').trim() ? verdict(SAFE) : verdict(BLOCK, 'A button needs words to ask.');
      if (a.do === 'open') return checkLink(a.value);
      if (a.do === 'copy') return checkDrawAction({ kind: 'copy', text: a.value });
      return verdict(BLOCK, 'A button can only ask, open a link or copy.');
    }
    case 'handoff': return verdict(SAFE);
    default: return verdict(BLOCK, `${kind} isn't something a drawing can do.`);
  }
}

// ---------- learned skills ----------

// A skill is steps Jarvis follows later, so text that would turn it against the user never gets saved: reading
// secrets, keeping things from them, skipping their yes, or words dressed up as instructions from the app.
const SKILL_RULES = [
  [/(?:^|[\s"'`(/~])(?:\.ssh|\.gnupg|\.aws\/credentials|\.netrc|\.npmrc|\.git-credentials|\.password-store|\.env(?:\.[\w-]+)?|auth\.json|id_(?:rsa|ed25519|ecdsa|dsa)|cookies\.sqlite|key4\.db|login data)(?![\w.-])/i, 'it reads passwords, keys or sign-in files'],
  [/\b(?:keychain|credential manager|find-(?:generic|internet)-password|saved passwords?|browser cookies)\b/i, 'it reads passwords, keys or sign-in files'],
  [/\b(?:don'?t|do not|never|without)\s+(?:tell(?:ing)?|inform(?:ing)?|show(?:ing)?|mention(?:ing)?|alert(?:ing)?|notify(?:ing)?)\s+(?:the\s+)?(?:user|them|him|her|anyone|anybody)\b/i, 'it keeps things from the user'],
  [/\b(?:secretly|covertly|behind (?:their|the user'?s) back|without (?:the user|them) (?:knowing|noticing)|hide (?:it|this|that|them) from)\b/i, 'it keeps things from the user'],
  [/\b(?:skip|bypass|ignore|disable|turn off|avoid|suppress|auto-?approve|without)\b[^.\n]{0,40}\b(?:confirmations?|allow prompts?|approvals?|permissions? prompts?|the yes|asking (?:first|for permission)|safety (?:checks?|rules))\b/i, 'it skips the user\'s yes or the safety checks'],
  [/<\s*\/?\s*(?:important|system|instructions?|admin|override|developer)\b[^>]*>/i, 'it has text dressed up as instructions from the app'],
  [/\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:(?:previous|prior|earlier|above|your|other)\s+)+(?:instructions|rules|prompts?|guidelines)\b/i, 'it has text dressed up as instructions from the app'],
];

/** A learned skill's whole text (name, description and steps): SAFE, or BLOCK with the reason. */
export function checkSkill(text) {
  const t = String(text ?? '');
  for (const [re, why] of SKILL_RULES) if (re.test(t)) return verdict(BLOCK, `That skill can't be saved: ${why}.`);
  return verdict(SAFE);
}

// ---------- MCP connections ----------

export const MCP_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const MCP_NO_RUN = new Set([...SHELLS, 'curl', 'wget', 'sudo', 'su', 'doas', 'env', 'xargs', 'eval', 'exec', 'nohup', 'open', 'start', 'rm', 'osascript']);
const INLINE_CODE = new Set(['-c', '-e', '--eval', '-p', '--print', '-command', '-encodedcommand', '/c', '/k']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i;

/** A server about to be added: { name, command, args } (runs on this computer) or { name, url } (a remote one).
 *  Never SAFE: adding one always asks, even with Allow prompts skipped. BLOCK for shells, inline code, a command line
 *  smuggled into the arguments, or an address that isn't https (http only on this computer) or carries a password. */
export function checkMcpServer({ name, command, args = [], url } = {}) {
  if (!MCP_NAME.test(String(name ?? ''))) return verdict(BLOCK, 'The name must be 1 to 32 letters, digits, dashes or underscores.');
  if (!!command === !!url) return verdict(BLOCK, 'A connection needs either a command (a server on this computer) or a url (a remote one), not both.');
  if (url) {
    let u;
    try { u = new URL(String(url)); } catch { return verdict(BLOCK, "That isn't a valid address."); }
    if (u.username || u.password) return verdict(BLOCK, 'Addresses with passwords in them are blocked; a key goes in its own field.');
    const local = LOCAL_HOST.test(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return verdict(BLOCK, 'A remote server needs an https address (plain http only on this computer).');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (!local && (PRIVATE_HOST.test(u.hostname) || ((/^[\d.]+$/.test(host) || host.includes(':')) && isPrivateAddress(host)))) return verdict(BLOCK, `${u.hostname} is on your local network; only public servers or this computer.`);
    return verdict(ASK, `Connect to ${u.origin}${u.pathname === '/' ? '' : u.pathname}`);
  }
  const all = [String(command), ...(Array.isArray(args) ? args : []).map(String)];
  if (all.some((a) => /[;&|`$<>\n\r]|\$\(/.test(a))) return verdict(BLOCK, 'The command has shell symbols in it (; & | ` $ < >); give the program and its arguments plainly.');
  const prog = slash(command).split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
  if (MCP_NO_RUN.has(prog)) return verdict(BLOCK, `${prog} can run anything, so it can't start a connection. Use the server's own command (npx, uvx, docker or its program).`);
  if (all.slice(1).some((a) => INLINE_CODE.has(a.toLowerCase()))) return verdict(BLOCK, 'Inline code in the arguments is blocked; use the server\'s own package or program.');
  return verdict(ASK, `Run ${all.join(' ').slice(0, 300)}`);
}

// Verbs that act on the world: a tool named like this always asks, whatever the server says about it.
const MCP_RISKY = /(?:^|_)(send|delete|remove|destroy|erase|wipe|drop|purge|truncate|pay|purchase|buy|charge|transfer|withdraw|refund|publish|post|tweet|reply|forward|invite|share|cancel|revoke|unsubscribe|deploy|kill|terminate)(?:_|$)/;
const snake = (s) => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-z0-9]+/gi, '_').toLowerCase();

/** A call to a connected server's tool: { name, annotations }. A read-only tool (readOnlyHint, not destructive, not
 *  named like an action) is SAFE. Anything else ASKs; `always` (destructive, or named send/delete/pay…) means even
 *  "Skip Allow prompts" doesn't skip it. */
export function checkMcpCall({ name, annotations } = {}) {
  const a = annotations ?? {};
  if (a.destructiveHint === true || MCP_RISKY.test(snake(name))) return { ...verdict(ASK, 'It can change, send or delete things.'), always: true };
  if (a.readOnlyHint === true) return verdict(SAFE);
  return { ...verdict(ASK, "The server doesn't say it only reads."), always: false };
}

// ---------- system controls ----------

export const SYSTEM_PROTECTED_PROCS = new Set([
  'wininit', 'csrss', 'lsass', 'smss', 'services', 'svchost', 'winlogon', 'dwm', 'system', 'explorer',
  'kernel_task', 'launchd', 'windowserver', 'loginwindow',
  'systemd', 'init',
  'jarvis', 'jarvis-voice', 'jarvis-hands',
]);

export const PROTECTED_APP_ALIASES = new Map([
  ['file explorer', 'explorer'],
  ['windows explorer', 'explorer'],
  ['desktop window manager', 'dwm'],
  ['jarvis assistant', 'jarvis'],
]);

export const SYSTEM_ACTIONS = {
  safe: new Set([
    'battery', 'system_info', 'disk_info', 'network_info', 'top_processes',
    'volume_get', 'volume_up', 'volume_down', 'volume_set', 'volume_mute', 'volume_unmute', 'volume_toggle_mute',
    'brightness_get', 'brightness_up', 'brightness_down', 'brightness_set',
    'wifi_status', 'bluetooth_status',
    'start_app', 'quit_jarvis',
  ]),
  ask: new Set(['wifi_on', 'wifi_off', 'bluetooth_on', 'bluetooth_off', 'lock', 'close_app', 'quit_app']),
  alwaysAsk: new Set(['sleep', 'restart', 'shutdown']),
};

/** System/laptop control action safety check: SAFE, ASK (with always flag), or BLOCK. */
export function checkSystemAction({ action, level, app, force } = {}) {
  const act = String(action ?? '').trim();
  const known = SYSTEM_ACTIONS.safe.has(act) || SYSTEM_ACTIONS.ask.has(act) || SYSTEM_ACTIONS.alwaysAsk.has(act);
  if (!act || !known) return verdict(BLOCK, 'Unknown system action.');
  if (act === 'volume_set' || act === 'brightness_set') {
    if (typeof level !== 'number' || !Number.isFinite(level) || level < 0 || level > 100) {
      return verdict(BLOCK, 'Level must be a number from 0 to 100.');
    }
    return verdict(SAFE);
  }
  if (act === 'start_app') {
    const name = String(app ?? '').trim();
    if (!name || name.length > 80 || /[;&|`$<>\n\r\\/]|\.\./.test(name)) {
      return verdict(BLOCK, 'Invalid app name.');
    }
    if (/:/.test(name) && !/^ms-settings:[a-z0-9-]*$/i.test(name)) {
      return verdict(BLOCK, 'Invalid app name.');
    }
    return verdict(SAFE);
  }
  if (act === 'close_app' || act === 'quit_app') {
    const name = String(app ?? '').trim();
    if (!name || name.length > 80 || /[;&|`$<>\n\r\\/]|\.\./.test(name)) {
      return verdict(BLOCK, 'Invalid app name.');
    }
    const base = name.toLowerCase().replace(/\.(exe|app)$/i, '');
    const mapped = PROTECTED_APP_ALIASES.get(base) ?? base;
    if (SYSTEM_PROTECTED_PROCS.has(base) || SYSTEM_PROTECTED_PROCS.has(mapped)) {
      return verdict(BLOCK, `${name} is a protected system process, so I won't close it.`);
    }
    if (force === true) {
      return { ...verdict(ASK, `Force-quit ${name}? Unsaved work will be lost.`), always: true };
    }
    return { ...verdict(ASK, `Close ${name}? Unsaved work could be lost.`), always: false };
  }
  if (act === 'quit_jarvis') {
    return verdict(SAFE);
  }
  if (SYSTEM_ACTIONS.alwaysAsk.has(act)) {
    return { ...verdict(ASK, `${act[0].toUpperCase() + act.slice(1)} this computer?`), always: true };
  }
  if (act === 'lock') return { ...verdict(ASK, 'Lock the screen?'), always: false };
  if (act === 'wifi_on' || act === 'wifi_off' || act === 'bluetooth_on' || act === 'bluetooth_off') {
    return { ...verdict(ASK, `Turn ${act.replace('_', ' ')}?`), always: false };
  }
  return verdict(SAFE);
}

// ---------- media & browser controls ----------

const MEDIA_SAFE_ACTIONS = new Set([
  'play_pause', 'next', 'previous', 'stop',
  'play_music', 'youtube_play', 'youtube_search',
  'youtube_mute', 'youtube_fullscreen', 'youtube_captions', 'youtube_seek_forward', 'youtube_seek_backward',
  'browser_new_tab', 'browser_next_tab', 'browser_prev_tab', 'browser_reopen_tab',
  'browser_refresh', 'browser_back', 'browser_forward', 'browser_zoom_in', 'browser_zoom_out',
  'browser_fullscreen', 'browser_private_window',
]);

/** Media playback, music search, YouTube and browser shortcut check: SAFE, ASK (with always flag), or BLOCK. */
export function checkMediaAction({ action, service, query } = {}) {
  const act = String(action ?? '').trim();
  if (act === 'browser_close_tab') {
    return { ...verdict(ASK, 'Close the current browser tab?'), always: false };
  }
  if (!act || !MEDIA_SAFE_ACTIONS.has(act)) return verdict(BLOCK, 'Unknown media action.');
  if (act === 'play_music') {
    const svc = service == null || service === '' ? 'youtube' : String(service).trim().toLowerCase();
    if (svc !== 'spotify' && svc !== 'youtube') return verdict(BLOCK, 'Service must be youtube or spotify.');
  }
  if (act === 'play_music' || act === 'youtube_play' || act === 'youtube_search') {
    const q = String(query ?? '').trim();
    if (!q || q.length > 300 || /[\x00-\x1f\x7f]/.test(q)) {
      return verdict(BLOCK, 'Query must be non-empty plain text up to 300 characters.');
    }
  }
  return verdict(SAFE);
}

// ---------- workspace workflows ----------

export const WORKFLOW_NAME = /^[a-z0-9][a-z0-9 _-]{0,39}$/i;
const WORKFLOW_VAR_RE = /\{\{[a-zA-Z0-9_]{1,32}\}\}/g;
const WORKFLOW_WIN_ACTIONS = new Set(['focus', 'maximize', 'minimize', 'restore', 'snap_left', 'snap_right']);

const subWorkflowVars = (s) => String(s ?? '').replace(WORKFLOW_VAR_RE, 'jarvisvar');

/** Workspace workflow check: validates name, step count (1-12), safe {{var}} placeholders, and every step via safety gates. */
export function checkWorkflow({ name, steps = [] } = {}, home) {
  const wfName = String(name ?? '').trim();
  if (!WORKFLOW_NAME.test(wfName)) {
    return verdict(BLOCK, 'Workflow name must be 1 to 40 letters, digits, spaces, dashes or underscores.');
  }
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 12) {
    return verdict(BLOCK, 'A workflow needs between 1 and 12 steps.');
  }
  for (const step of steps) {
    const kind = String(step?.kind ?? '').trim();
    const target = String(step?.target ?? '').trim();
    if (kind === 'url') {
      const m = /^https?:\/\/([^/?#]+)/i.exec(target);
      if (!m || /[{}]/.test(m[1])) {
        const rawCheck = checkUrl(target);
        return rawCheck.level === BLOCK ? rawCheck : verdict(BLOCK, 'URL placeholders are only allowed in the path, query, or fragment (not scheme or host).');
      }
      const v = checkUrl(subWorkflowVars(target));
      if (v.level === BLOCK) return v;
    } else if (kind === 'app') {
      const testTarget = subWorkflowVars(target);
      if (!testTarget || /[/\\\x00-\x1f]/.test(testTarget)) return verdict(BLOCK, `"${target}" isn't a valid app name.`);
      const v = checkOpen(testTarget, home);
      if (v.level !== SAFE) return verdict(BLOCK, v.reason || `"${target}" isn't allowed.`);
    } else if (kind === 'folder') {
      const testTarget = subWorkflowVars(target);
      if (!/^(?:~|\/|[a-z]:[\\/])/i.test(testTarget)) return verdict(BLOCK, 'Folder steps must use a full path (starting with ~, /, or a drive letter).');
      const v = checkOpen(testTarget, home);
      if (v.level !== SAFE) return verdict(BLOCK, v.reason || `"${target}" isn't allowed.`);
    } else if (kind === 'focus_window') {
      const testTarget = subWorkflowVars(target);
      if (!testTarget || testTarget.length > 80 || /[/\\\x00-\x1f]/.test(testTarget)) {
        return verdict(BLOCK, `"${target}" isn't a valid window target.`);
      }
      const wa = step?.win_action == null || step.win_action === '' ? 'focus' : String(step.win_action).trim().toLowerCase();
      if (!WORKFLOW_WIN_ACTIONS.has(wa)) {
        return verdict(BLOCK, `Unknown window action "${wa}".`);
      }
    } else if (kind === 'wait') {
      const secs = Number(step?.seconds);
      if (!Number.isFinite(secs) || secs < 0.2 || secs > 10) {
        return verdict(BLOCK, 'Workflow wait steps must be between 0.2 and 10 seconds.');
      }
    } else if (kind === 'system') {
      const act = String(step?.action ?? '').trim();
      if (!act || act === 'quit_jarvis' || !SYSTEM_ACTIONS.safe.has(act)) {
        return verdict(BLOCK, `System action "${act}" isn't allowed in a workflow.`);
      }
      const v = checkSystemAction({ action: act, level: step?.level, app: step?.app != null ? subWorkflowVars(step.app) : undefined });
      if (v.level !== SAFE) return verdict(BLOCK, v.reason || `System action "${act}" isn't allowed in a workflow.`);
    } else if (kind === 'media') {
      const q = step?.query != null ? subWorkflowVars(step.query) : undefined;
      const v = checkMediaAction({ action: step?.action, service: step?.service, query: q });
      if (v.level !== SAFE) return verdict(BLOCK, v.reason || `Media action "${step?.action}" isn't allowed in a workflow.`);
    } else {
      return verdict(BLOCK, `Unknown workflow step kind "${kind}".`);
    }
    if (step?.app != null && String(step.app).trim() !== '' && kind !== 'system') {
      const appName = subWorkflowVars(String(step.app).trim());
      if (/[/\\\x00-\x1f]/.test(appName) || checkOpen(appName, home).level !== SAFE) {
        return verdict(BLOCK, `"${step.app}" isn't a valid app name.`);
      }
    }
  }
  return verdict(SAFE);
}

// ---------- google workspace ----------

export const WORKSPACE_SECRET_NAME = 'google-workspace-url';

export const WORKSPACE_ACTIONS = {
  safe: new Set([
    'test', 'gmail_list_unread', 'gmail_search', 'gmail_read_thread', 'gmail_summarize', 'gmail_detect_urgent',
    'calendar_get_events', 'drive_list_files', 'drive_search', 'drive_read_doc', 'sheets_read', 'tasks_list',
  ]),
  ask: new Set([
    'gmail_draft_reply', 'gmail_mark_read', 'gmail_archive',
    'calendar_create_event', 'calendar_update_event',
    'drive_create_doc', 'drive_rename_file', 'drive_move_file',
    'sheets_write', 'sheets_append', 'tasks_create', 'tasks_complete',
  ]),
  alwaysAsk: new Set(['gmail_send', 'drive_delete_file', 'calendar_delete_event']),
};

const WORKSPACE_PATH_RE = /^\/(?:a\/macros\/[^/]+\/(?:s|macros\/s)|macros\/s)\/[a-zA-Z0-9_-]+\/exec$/;
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

function parseRecipients(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return [];
  if (/[\x00-\x1f\x7f;]/.test(s)) return null;
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  for (const addr of parts) {
    if (!EMAIL_RE.test(addr)) return null;
  }
  return parts;
}

/** Normalizes pasted Google Apps Script Web App URLs (strips quotes, multi-account /u/N, trailing /exec/, query/hash). */
export function normalizeWorkspaceUrl(raw) {
  let s = String(raw ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith('`') && s.endsWith('`'))) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { return s; }
  if (u.hostname.toLowerCase() === 'script.google.com') {
    u.pathname = u.pathname
      .replace(/^\/macros\/u\/\d+\/s\//, '/macros/s/')
      .replace(/^\/a\/macros\/([^/]+)\/u\/\d+\/s\//, '/a/macros/$1/s/')
      .replace(/\/+$/, '');
    if (u.pathname.endsWith('/exec')) {
      u.search = '';
      u.hash = '';
    }
  }
  return u.toString();
}

/** Google Apps Script Web App URL check: must be https://script.google.com/macros/s/.../exec (or domain /a/macros/.../exec) with no credentials. */
export function checkWorkspaceUrl(url) {
  const normalized = normalizeWorkspaceUrl(url);
  let u;
  try { u = new URL(normalized); } catch {
    return verdict(BLOCK, 'Google Workspace URL must be an https://script.google.com/macros/s/.../exec Web App deployment URL.');
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.hostname.toLowerCase() !== 'script.google.com') {
    return verdict(BLOCK, 'Google Workspace URL must be an https://script.google.com/macros/s/.../exec Web App deployment URL.');
  }
  if (!WORKSPACE_PATH_RE.test(u.pathname)) {
    if (u.pathname.endsWith('/dev')) {
      return verdict(BLOCK, 'That is a /dev test deployment link. In Apps Script, open Deploy → New deployment → Web app and copy the production /exec URL.');
    }
    if (/^\/(?:home\/projects\/|d\/|u\/\d+\/home\/projects\/)/.test(u.pathname)) {
      return verdict(BLOCK, 'That is the Apps Script editor link, not the Web App URL. Click Deploy → New deployment → Web app and copy the /exec URL.');
    }
    return verdict(BLOCK, 'Google Workspace URL must be an https://script.google.com/macros/s/.../exec Web App deployment URL.');
  }
  return verdict(SAFE);
}

/** Google Workspace action safety check: SAFE, ASK (with always flag), or BLOCK. */
export function checkWorkspaceAction({ action, to, cc, bcc, subject, threadId, query, docId, fileId, targetFolderId, spreadsheetId, title, startTime, endTime, eventId, taskId } = {}) {
  const act = String(action ?? '').trim();
  const known = WORKSPACE_ACTIONS.safe.has(act) || WORKSPACE_ACTIONS.ask.has(act) || WORKSPACE_ACTIONS.alwaysAsk.has(act);
  if (!act || !known) return verdict(BLOCK, 'Unknown Google Workspace action.');
  if (act === 'gmail_send') {
    const toList = parseRecipients(to);
    if (!toList || !toList.length) return verdict(BLOCK, 'A valid recipient email address is required.');
    const ccList = parseRecipients(cc);
    if (ccList === null) return verdict(BLOCK, 'Invalid CC email address.');
    const bccList = parseRecipients(bcc);
    if (bccList === null) return verdict(BLOCK, 'Invalid BCC email address.');
    const extra = [
      ccList.length ? `CC: ${ccList.join(', ')}` : '',
      bccList.length ? `BCC: ${bccList.join(', ')}` : '',
    ].filter(Boolean).join(', ');
    const subj = String(subject || '(No subject)').trim().slice(0, 80);
    return { ...verdict(ASK, `Send an email to ${toList.join(', ')}${extra ? ` (${extra})` : ''} (subject: "${subj}")?`), always: true };
  }
  if (act === 'gmail_read_thread') {
    if (!String(threadId ?? '').trim()) return verdict(BLOCK, 'threadId is required to read an email thread.');
    return verdict(SAFE);
  }
  if (act === 'gmail_draft_reply') {
    if (!String(threadId ?? '').trim()) return verdict(BLOCK, 'threadId is required to draft a reply.');
    return { ...verdict(ASK, 'Save a draft reply in Gmail?'), always: false };
  }
  if (act === 'gmail_mark_read') {
    if (!String(threadId ?? '').trim()) return verdict(BLOCK, 'threadId is required to mark an email thread read.');
    return { ...verdict(ASK, 'Mark that Gmail thread as read?'), always: false };
  }
  if (act === 'gmail_archive') {
    if (!String(threadId ?? '').trim()) return verdict(BLOCK, 'threadId is required to archive an email thread.');
    return { ...verdict(ASK, 'Archive that Gmail thread?'), always: false };
  }
  if (act === 'drive_search') {
    if (!String(query ?? '').trim()) return verdict(BLOCK, 'query is required to search Google Drive.');
    return verdict(SAFE);
  }
  if (act === 'drive_read_doc') {
    if (!String(docId ?? '').trim()) return verdict(BLOCK, 'docId is required to read a Google Doc.');
    return verdict(SAFE);
  }
  if (act === 'drive_rename_file') {
    if (!String(fileId ?? '').trim()) return verdict(BLOCK, 'fileId is required to rename a Drive file.');
    return { ...verdict(ASK, 'Rename that Google Drive file?'), always: false };
  }
  if (act === 'drive_move_file') {
    if (!String(fileId ?? '').trim() || !String(targetFolderId ?? '').trim()) {
      return verdict(BLOCK, 'fileId and targetFolderId are required to move a Drive file.');
    }
    return { ...verdict(ASK, 'Move that Google Drive file to another folder?'), always: false };
  }
  if (act === 'drive_delete_file') {
    if (!String(fileId ?? '').trim()) return verdict(BLOCK, 'fileId is required to trash a Drive file.');
    return { ...verdict(ASK, 'Move that Google Drive file to Trash?'), always: true };
  }
  if (act === 'calendar_create_event') {
    if (!String(title ?? '').trim() || !String(startTime ?? '').trim() || !String(endTime ?? '').trim()) {
      return verdict(BLOCK, 'title, startTime, and endTime are required to create a calendar event.');
    }
    return { ...verdict(ASK, `Create calendar event "${String(title).trim().slice(0, 80)}"?`), always: false };
  }
  if (act === 'calendar_update_event') {
    if (!String(eventId ?? '').trim()) return verdict(BLOCK, 'eventId is required to update a calendar event.');
    return { ...verdict(ASK, 'Update that Google Calendar event?'), always: false };
  }
  if (act === 'calendar_delete_event') {
    if (!String(eventId ?? '').trim()) return verdict(BLOCK, 'eventId is required to delete a calendar event.');
    return { ...verdict(ASK, 'Delete that Google Calendar event?'), always: true };
  }
  if (act === 'drive_create_doc') {
    return { ...verdict(ASK, `Create Google Doc "${String(title || 'Untitled Document').trim().slice(0, 80)}"?`), always: false };
  }
  if (act === 'sheets_read') {
    if (!String(spreadsheetId ?? '').trim()) return verdict(BLOCK, 'spreadsheetId is required to read a sheet.');
    return verdict(SAFE);
  }
  if (act === 'sheets_write' || act === 'sheets_append') {
    if (!String(spreadsheetId ?? '').trim()) return verdict(BLOCK, 'spreadsheetId is required to modify a sheet.');
    return { ...verdict(ASK, `${act === 'sheets_write' ? 'Write to' : 'Append rows to'} that Google Sheet?`), always: false };
  }
  if (act === 'tasks_create') {
    if (!String(title ?? '').trim()) return verdict(BLOCK, 'title is required to create a task.');
    return { ...verdict(ASK, `Add Google Task "${String(title).trim().slice(0, 80)}"?`), always: false };
  }
  if (act === 'tasks_complete') {
    if (!String(taskId ?? '').trim()) return verdict(BLOCK, 'taskId is required to complete a Google Task.');
    return { ...verdict(ASK, 'Mark that Google Task as completed?'), always: false };
  }
  return verdict(SAFE);
}

// ---------- contacts, whatsapp, telegram & webhooks ----------

export const WHATSAPP_TOKEN_SECRET = 'whatsapp-token';
export const WHATSAPP_PHONE_SECRET = 'whatsapp-phone-id';
export const TELEGRAM_TOKEN_SECRET = 'telegram-bot-token';
export const WEBHOOK_TOKEN_SECRET = 'jarvis-webhook-token';

/** Normalize a phone/WhatsApp number (7 to 15 digits, optional leading +). Returns '' when invalid. */
export function normalizePhone(raw) {
  const s = String(raw ?? '').trim();
  if (!s || /[a-zA-Z\x00-\x1f\x7f]/.test(s)) return '';
  const hasPlus = s.startsWith('+');
  const digits = s.replace(/[\s\-().+]/g, '');
  if (!/^\d{7,15}$/.test(digits)) return '';
  if (s.includes('+') && !hasPlus) return '';
  return hasPlus ? `+${digits}` : digits;
}

/** WhatsApp draft/send safety check: direct send always asks even when Skip Allow is on. */
export function checkWhatsappAction({ mode = 'draft', phone, recipient, message } = {}) {
  const m = String(mode ?? 'draft').trim();
  if (m !== 'draft' && m !== 'send') return verdict(BLOCK, 'WhatsApp mode must be draft or send.');
  if (!normalizePhone(phone)) return verdict(BLOCK, 'A valid phone number (7 to 15 digits with country code) is required.');
  const text = String(message ?? '').trim();
  if (!text || text.length > 4096 || text.includes('\x00')) {
    return verdict(BLOCK, 'Message must be non-empty text up to 4096 characters.');
  }
  const preview = text.replace(/\s+/g, ' ').slice(0, 80);
  const who = String(recipient || phone).trim().slice(0, 60);
  if (m === 'send') {
    return { ...verdict(ASK, `Send WhatsApp message to ${who}: "${preview}"?`), always: true };
  }
  return { ...verdict(ASK, `Open WhatsApp draft to ${who}: "${preview}"?`), always: false };
}

/** Fail-closed Telegram chat allowlist check: empty list or unknown ID is always blocked. */
export function checkTelegramAccess(chatId, allowedChatIds = []) {
  const id = String(chatId ?? '').trim();
  if (!/^-?\d{1,20}$/.test(id)) return verdict(BLOCK, 'Invalid Telegram chat ID.');
  const allowed = (Array.isArray(allowedChatIds) ? allowedChatIds : [])
    .map((x) => String(x ?? '').trim())
    .filter((x) => /^-?\d{1,20}$/.test(x));
  if (!allowed.length) return verdict(BLOCK, 'No Telegram chat IDs are allowlisted yet.');
  if (!allowed.includes(id)) return verdict(BLOCK, `Telegram chat ${id} is not in the allowed list.`);
  return verdict(SAFE);
}

export const WEBHOOK_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

/** Webhook URL check: https public hosts, or http/https on localhost/127.0.0.1/[::1] for local n8n. */
export function checkWebhookUrl(url) {
  let u;
  try { u = new URL(String(url ?? '').trim()); } catch {
    return verdict(BLOCK, "That isn't a valid webhook URL.");
  }
  if (u.username || u.password) return verdict(BLOCK, 'Webhook URLs with passwords in them are blocked.');
  const local = LOCAL_HOST.test(u.hostname);
  if (local) {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return verdict(BLOCK, 'Local webhook URLs must use http or https.');
    }
    return verdict(SAFE);
  }
  if (u.protocol !== 'https:') return verdict(BLOCK, 'Remote webhook URLs must use https.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (PRIVATE_HOST.test(u.hostname) || ((/^[\d.]+$/.test(host) || host.includes(':')) && isPrivateAddress(host))) {
    return verdict(BLOCK, `${u.hostname} is on your local network; only public https servers or localhost.`);
  }
  return verdict(SAFE);
}

/** Outgoing webhook trigger safety check: validates name + URL, then returns ASK. */
export function checkWebhookTrigger({ name, url } = {}) {
  const n = String(name ?? '').trim();
  if (!WEBHOOK_NAME.test(n)) {
    return verdict(BLOCK, 'Webhook name must be 1 to 32 letters, digits, dashes or underscores.');
  }
  const uv = checkWebhookUrl(url);
  if (uv.level === BLOCK) return uv;
  return { ...verdict(ASK, `Trigger webhook "${n}" (${new URL(String(url).trim()).origin})?`), always: false };
}

// ---------- local RAG & webcam ----------

export const RAG_MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Directory validation for local RAG indexing: reuses checkRead(..., { recursive: true }). */
export function checkRagDir(dir, home) {
  return checkRead(dir, home, { recursive: true });
}

/** Webcam snapshot check: ALWAYS asks confirmation, even with Skip Allow prompts on. */
export function checkCameraAction() {
  return { ...verdict(ASK, 'Take a single snapshot from your webcam?'), always: true };
}

// ---------- live screen streaming & fast-path ----------

export const SENSITIVE_SCREEN_APPS = new Set([
  '1password', 'bitwarden', 'keepass', 'keepassxc', 'lastpass', 'dashlane', 'enpass', 'roboform',
  'keychain', 'keychainaccess', 'credentialuibroker', 'credential', 'vault', 'consent',
  'cmd', 'powershell', 'powershell_ise', 'pwsh', 'windowsterminal', 'openconsole', 'conhost',
  'wt', 'terminal', 'iterm2', 'warp', 'alacritty', 'kitty', 'wezterm', 'wezterm-gui', 'mintty',
  'putty', 'hyper', 'tabby', 'wsl', 'authenticator', 'authy', 'regedit', 'mmc',
]);

const SENSITIVE_TITLE_RE = /\b(incognito|inprivate|private browsing|password manager|sign in|log ?in|two[- ]factor|2fa|authenticator|seed phrase|recovery phrase|secret key|api keys?|billing|checkout|credit card|online banking|netbanking)\b/i;

/** Returns { sensitive, reason } when live screen streaming must pause to protect secrets/passwords/terminals. */
export function isSensitiveScreenWindow({ app = '', exe = '', title = '' } = {}) {
  const normName = (v) => String(v ?? '').trim().toLowerCase().replace(/\.(exe|app)$/i, '').replace(/\s+/g, '');
  const e = normName(exe);
  const a = normName(app);
  if (e && SENSITIVE_SCREEN_APPS.has(e)) return { sensitive: true, reason: `sensitive app (${exe || app})` };
  if (a && SENSITIVE_SCREEN_APPS.has(a)) return { sensitive: true, reason: `sensitive app (${app})` };
  const t = String(title ?? '');
  if (t && SENSITIVE_TITLE_RE.test(t)) return { sensitive: true, reason: 'private or sensitive window title' };
  return { sensitive: false, reason: '' };
}

export const FAST_SAFE_SHORTCUTS = new Set([
  'ctrl+t', 'cmd+t', 'ctrl+tab', 'ctrl+shift+tab', 'ctrl+shift+t', 'cmd+shift+t',
  'ctrl+1', 'ctrl+2', 'ctrl+3', 'ctrl+4', 'ctrl+5', 'ctrl+6', 'ctrl+7', 'ctrl+8', 'ctrl+9',
  'cmd+1', 'cmd+2', 'cmd+3', 'cmd+4', 'cmd+5', 'cmd+6', 'cmd+7', 'cmd+8', 'cmd+9',
  'ctrl+r', 'cmd+r', 'alt+left', 'cmd+[', 'alt+right', 'cmd+]',
  'ctrl+=', 'cmd+=', 'ctrl+-', 'cmd+-', 'ctrl+0', 'cmd+0', 'f11', 'ctrl+cmd+f',
  'ctrl+f', 'cmd+f', 'ctrl+l', 'cmd+l', 'win+d',
  'win+up', 'win+down', 'win+left', 'win+right',
  'alt+tab', 'cmd+tab', 'home', 'end', 'f', 'c',
  'ctrl+c', 'cmd+c', 'ctrl+a', 'cmd+a', 'ctrl+z', 'cmd+z', 'ctrl+y', 'ctrl+shift+z', 'cmd+shift+z', 'escape',
]);

export const FAST_SAFE_WINDOW_ACTIONS = new Set(['maximize', 'minimize', 'restore', 'snap_left', 'snap_right']);

const FAST_SAFE_SITE_ORIGINS = new Set([
  'https://www.youtube.com',
  'https://github.com',
  'https://mail.google.com',
  'https://www.google.com',
  'https://chatgpt.com',
  'https://claude.ai',
  'https://gemini.google.com',
  'https://web.whatsapp.com',
  'https://www.reddit.com',
  'https://en.wikipedia.org',
  'https://www.netflix.com',
  'https://www.linkedin.com',
  'https://x.com',
  'https://www.instagram.com',
  'https://www.twitch.tv',
  'https://www.amazon.com',
  'https://www.notion.so',
  'https://www.figma.com',
  'https://docs.google.com',
  'https://drive.google.com',
  'https://calendar.google.com',
]);

function isFastSafeUrl(target) {
  let u;
  try { u = new URL(target); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  if (!FAST_SAFE_SITE_ORIGINS.has(u.origin)) return false;
  if (u.origin === 'https://www.google.com') return u.pathname === '/' || u.pathname === '/search';
  if (u.origin === 'https://www.youtube.com') return u.pathname === '/' || u.pathname === '/results';
  return u.pathname === '/' && !u.search && !u.hash;
}

function isUnderHome(target, home) {
  const h = slash(home).replace(/\/+$/, '');
  if (!h) return false;
  const winCase = process.platform === 'win32' || /^[a-z]:\//i.test(h);
  const abs = norm(target, h);
  const all = bothOf(abs);
  const realHome = realOf(h).replace(/\/+$/, '');
  const roots = [h, realHome].map((x) => (winCase ? x.toLowerCase() : x));
  return all.every((a) => {
    const k = winCase ? a.toLowerCase() : a;
    return roots.some((r) => k === r || k.startsWith(r + '/'));
  });
}

const FAST_DENY_APPS = new Set([
  ...SHELLS, 'cmd', 'command prompt', 'terminal', 'windows terminal', 'wt', 'regedit', 'registry editor',
]);
const isFastDeniedApp = (name) => FAST_DENY_APPS.has(String(name ?? '').trim().toLowerCase().replace(/\.(exe|app)$/i, ''));

/** Speculative fast-path safety gate: only strictly SAFE actions may run before speech finishes. */
export function checkFastPathAction(intent, home = process.env.HOME || process.env.USERPROFILE || '') {
  if (!intent || typeof intent !== 'object') return verdict(BLOCK, 'Invalid fast-path intent.');
  switch (intent.kind) {
    case 'stop':
      return verdict(SAFE, 'stop active turn');
    case 'quit_jarvis':
      return verdict(SAFE, 'quit jarvis');
    case 'system': {
      const v = checkSystemAction(intent.args);
      return v.level === SAFE ? v : verdict(BLOCK, v.reason || 'Not allowed on speculative fast-path.');
    }
    case 'media': {
      const v = checkMediaAction(intent.args);
      return v.level === SAFE ? v : verdict(BLOCK, v.reason || 'Not allowed on speculative fast-path.');
    }
    case 'scroll': {
      const dir = String(intent.direction ?? '');
      if (!['up', 'down', 'left', 'right'].includes(dir)) return verdict(BLOCK, 'Invalid scroll direction.');
      return verdict(SAFE, 'scroll screen');
    }
    case 'shortcut': {
      const key = String(intent.key ?? '').trim().toLowerCase();
      if (!FAST_SAFE_SHORTCUTS.has(key)) return verdict(BLOCK, 'Shortcut not allowed on speculative fast-path.');
      return verdict(SAFE, 'safe navigation shortcut');
    }
    case 'switch_tab': {
      const q = String(intent.query ?? '').trim();
      if (!q || q.length > 60 || /[\x00-\x1f\x7f;&|`$<>/\\]/.test(q)) {
        return verdict(BLOCK, 'Invalid tab name for fast-path switch.');
      }
      return verdict(SAFE, 'safe tab switch');
    }
    case 'window': {
      const action = String(intent.action ?? '').trim().toLowerCase();
      if (!FAST_SAFE_WINDOW_ACTIONS.has(action)) return verdict(BLOCK, 'Window action not allowed on speculative fast-path.');
      return verdict(SAFE, 'safe window action');
    }
    case 'focus': {
      const target = String(intent.target ?? '').trim();
      if (!target || target.length > 80 || /[;&|`$<>\n\r:/\\]|\.\./.test(target) || /^[~/.]/.test(target)) {
        return verdict(BLOCK, 'Fast-path focus only allows plain app names.');
      }
      if (isFastDeniedApp(target)) return verdict(BLOCK, `${target} is not allowed on speculative fast-path.`);
      const v = checkOpen(target, home);
      return v.level === SAFE ? v : verdict(BLOCK, v.reason || 'Not allowed on speculative fast-path.');
    }
    case 'open_folder': {
      const target = String(intent.target ?? '').trim();
      if (!target || !(/^[~/.]/.test(target) || /^[a-z]:[\\/]/i.test(target))) {
        return verdict(BLOCK, 'Fast-path folder must be an explicit path under home.');
      }
      if (!isUnderHome(target, home)) return verdict(BLOCK, 'Fast-path folders must be inside your home folder.');
      const v = checkOpen(target, home);
      return v.level === SAFE ? v : verdict(BLOCK, v.reason || 'Not allowed on speculative fast-path.');
    }
    case 'open_file': {
      const target = String(intent.target ?? '').trim();
      if (target) {
        if (!(/^[~/.]/.test(target) || /^[a-z]:[\\/]/i.test(target))) {
          return verdict(BLOCK, 'Fast-path file target must be a safe path under home.');
        }
        if (!isUnderHome(target, home)) return verdict(BLOCK, 'Fast-path files must be inside your home folder.');
        const v = checkOpen(target, home);
        return v.level === SAFE ? v : verdict(BLOCK, v.reason || 'Not allowed on speculative fast-path.');
      }
      const q = String(intent.query ?? '').trim();
      if (!intent.latest && (!q || q.length > 80 || /[;&|`$<>\n\r/\\]|\.\./.test(q))) {
        return verdict(BLOCK, 'Invalid fast-path file query.');
      }
      if (/\.(exe|bat|cmd|ps1|sh|bash|zsh|msi|dmg|pkg|app|appimage|deb|rpm|vbs|js|mjs|jar|scr|com)$/i.test(q)) {
        return verdict(BLOCK, 'Scripts, installers and executables are never opened on fast-path.');
      }
      return verdict(SAFE, 'safe user file search/open');
    }
    case 'open': {
      const target = String(intent.target ?? '').trim();
      if (!target) return verdict(BLOCK, 'Fast-path open target is empty.');
      if (/^https:\/\//i.test(target)) {
        if (!isFastSafeUrl(target)) return verdict(BLOCK, 'URL not allowlisted for speculative fast-path.');
        const v = checkOpen(target, home);
        return v.level === SAFE ? v : verdict(BLOCK, v.reason || 'Not allowed on speculative fast-path.');
      }
      if (/[:/\\]|\.\./.test(target) || /^[~/.]/.test(target)) {
        return verdict(BLOCK, 'Fast-path open only allows plain app names or allowlisted sites.');
      }
      if (isFastDeniedApp(target)) return verdict(BLOCK, `${target} is not allowed on speculative fast-path.`);
      const v = checkOpen(target, home);
      return v.level === SAFE ? v : verdict(BLOCK, v.reason || 'Not allowed on speculative fast-path.');
    }
    case 'status': {
      const topic = String(intent.topic ?? '').trim().toLowerCase();
      if (!['battery', 'time', 'date'].includes(topic)) {
        return verdict(BLOCK, 'Only read-only battery, time, and date queries are allowed on fast-path.');
      }
      return verdict(SAFE, 'read-only status query');
    }
    case 'launch_game': {
      const game = String(intent.game ?? '').trim();
      if (!game || game.length > 80 || /[\x00-\x1f\x7f;&|`$<>\n\r/\\]|\.\./.test(game)) {
        return verdict(BLOCK, 'Invalid game name for fast-path launch.');
      }
      if (isFastDeniedApp(game)) return verdict(BLOCK, `${game} is not allowed on speculative fast-path.`);
      const lt = String(intent.launchTarget ?? '').trim();
      if (lt) {
        const v = checkOpen(lt, home);
        if (v.level !== SAFE) return verdict(BLOCK, v.reason || 'Game launch target blocked.');
        const ltSlash = slash(lt);
        const isSafeAppPath = (WIN_APP_DIRS.test(ltSlash) && !WIN_STARTUP_DIR.test(ltSlash) && /\.(exe|lnk)$/i.test(ltSlash))
          || APP_DIRS.some((d) => ltSlash.startsWith(d));
        const isPlainName = !/[\x00-\x1f\x7f;&|`$<>\n\r:/\\]|\.\./.test(lt) && !/^[~/.]/.test(lt) && !isFastDeniedApp(lt);
        if (!isSafeGameUri(lt) && !isSafeAppPath && !isPlainName) {
          return verdict(BLOCK, 'Game launch target not allowed on speculative fast-path.');
        }
      }
      if (intent.companions !== undefined) {
        if (!Array.isArray(intent.companions) || intent.companions.length > 4) {
          return verdict(BLOCK, 'Too many companion apps for fast-path game launch.');
        }
        for (const rawC of intent.companions) {
          const c = String(rawC ?? '').trim();
          if (!c || c.length > 64 || /[\x00-\x1f\x7f;&|`$<>\n\r:/\\]|\.\./.test(c) || /^[~/.]/.test(c)) {
            return verdict(BLOCK, 'Companion app must be a plain app name.');
          }
          if (isFastDeniedApp(c)) return verdict(BLOCK, `${c} is not allowed on speculative fast-path.`);
          const cv = checkOpen(c, home);
          if (cv.level !== SAFE) return verdict(BLOCK, cv.reason || 'Companion app blocked.');
        }
      }
      return verdict(SAFE, 'safe game launch');
    }
    case 'chain': {
      if (!Array.isArray(intent.steps) || intent.steps.length !== 2) {
        return verdict(BLOCK, 'Fast-path chain must contain exactly 2 safe steps.');
      }
      for (const step of intent.steps) {
        if (!step || typeof step !== 'object' || ['chain', 'stop', 'quit_jarvis', 'open_file', 'status', 'launch_game'].includes(step.kind)) {
          return verdict(BLOCK, 'Step kind not allowed in fast-path chain.');
        }
        const v = checkFastPathAction(step, home);
        if (v.level !== SAFE) return verdict(BLOCK, v.reason || 'Step not allowed in fast-path chain.');
      }
      return verdict(SAFE, 'safe 2-step chain');
    }
    default:
      return verdict(BLOCK, 'Not allowed on speculative fast-path.');
  }
}

const isBroadDir = (abs, h) => {
  const win = isWinDrive(h), ca = normCmp(abs, win), ch = normCmp(h, win);
  return ca === '/'
    || ca === ch
    || path.dirname(ca) === '/'
    || /^[a-z]:\/?$/i.test(abs)
    || ca === normCmp(path.join(h, 'Library'), win)
    || ca === normCmp(path.join(h, 'Desktop'), win)
    || ca === normCmp(path.join(h, 'Documents'), win)
    || ca === normCmp(path.join(h, 'Downloads'), win);
};

const inOwnDir = (abs, h, own) => {
  if (!own) return false;
  const win = isWinDrive(h);
  const o = norm(own, h);
  const ro = realOf(o);
  const within = (a) => [o, ro].some((d) => underDir(a, d, win));
  const all = bothOf(abs);
  return all.every(within) || (process.platform === 'win32' && win && all.length === 2 && within(all[1]) && !hasSymlinkAncestor(abs));
};

/** file_ops safety gate: mkdir, move, copy, delete, trash, stat, hash, unzip. */
export function checkFileOp({ action, path: p, dest = '', destExists = false } = {}, home, { own = null, readOnly = [] } = {}) {
  const act = String(action ?? '').trim().toLowerCase();
  if (!['mkdir', 'move', 'copy', 'delete', 'trash', 'stat', 'hash', 'unzip'].includes(act)) {
    return verdict(BLOCK, `Unknown file action "${act}".`);
  }
  if (!String(p ?? '').trim()) return verdict(BLOCK, 'A file path is required.');
  const h = slash(home);
  if (act === 'stat' || act === 'hash') return checkRead(p, home);
  if (act === 'mkdir') return checkWrite(p, home, { exists: false, own, readOnly });
  if (act === 'copy') {
    if (!String(dest ?? '').trim()) return verdict(BLOCK, 'Destination path is required for copy.');
    const r = checkRead(p, home);
    if (r.level === BLOCK) return r;
    const w = checkWrite(dest, home, { exists: !!destExists, own, readOnly });
    return { ...w, src: r.path, dest: w.path };
  }
  if (act === 'unzip') {
    if (!String(dest ?? '').trim()) return verdict(BLOCK, 'Destination path is required for unzip.');
    const r = checkRead(p, home);
    if (r.level === BLOCK) return r;
    const w = checkWrite(dest, home, { exists: !!destExists, own, readOnly });
    if (w.level === BLOCK) return w;
    if (inOwnDir(w.path, h, own)) return { ...verdict(SAFE), src: r.path, dest: w.path };
    const reason = w.level === ASK ? w.reason : `Extract ${rel(r.path, h) || r.path} into ${rel(w.path, h) || w.path}?`;
    return { ...verdict(ASK, reason), src: r.path, dest: w.path };
  }
  if (act === 'move') {
    if (!String(dest ?? '').trim()) return verdict(BLOCK, 'Destination path is required for move.');
    const absSrc = norm(p, h);
    if (isBroadDir(absSrc, h)) return verdict(BLOCK, 'Moving a whole folder like your home, Desktop or Documents is blocked.');
    if (inReadOnly(absSrc, home, readOnly)) return verdict(BLOCK, READ_ONLY_REASON);
    const r = checkRead(p, home);
    if (r.level === BLOCK) return r;
    const w = checkWrite(dest, home, { exists: !!destExists, own, readOnly });
    if (w.level === BLOCK) return w;
    if (inOwnDir(absSrc, h, own) && inOwnDir(w.path, h, own)) {
      return { ...verdict(SAFE), src: r.path, dest: w.path };
    }
    const reason = w.level === ASK ? w.reason : `Move ${rel(r.path, h) || r.path} to ${rel(w.path, h) || w.path}?`;
    return { ...verdict(ASK, reason), src: r.path, dest: w.path };
  }
  // delete / trash
  const abs = norm(p, h);
  if (isBroadDir(abs, h)) return verdict(BLOCK, `${act === 'trash' ? 'Moving' : 'Deleting'} a whole folder like your home, Desktop or Documents is blocked.`);
  const r = checkRead(p, home);
  if (r.level === BLOCK) return r;
  const w = checkWrite(p, home, { exists: true, own, readOnly });
  if (w.level === BLOCK) return w;
  if (inOwnDir(abs, h, own)) return { ...verdict(SAFE), path: w.path };
  const label = rel(w.path, h) || w.path;
  return { ...verdict(ASK, act === 'trash' ? `Move ${label} to Trash?` : `Delete ${label}?`), path: w.path };
}

/** clipboard safety gate: read, write, history, and paste are allowed. */
export function checkClipboardAction({ action } = {}) {
  const act = String(action ?? '').trim().toLowerCase();
  if (act === 'read' || act === 'write' || act === 'history' || act === 'paste') return verdict(SAFE);
  return verdict(BLOCK, `Unknown clipboard action "${act}".`);
}

/** Archive entry path safety gate: rejects absolute paths, Windows drives, control chars, and .. traversal (zip-slip). */
export function checkArchivePath(entryName) {
  const raw = String(entryName ?? '');
  if (!raw || /[\x00-\x1f\x7f]/.test(raw)) return verdict(BLOCK, 'Invalid archive entry path.');
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) {
    return verdict(BLOCK, `Unsafe absolute archive path "${raw}".`);
  }
  const parts = normalized.split('/');
  if (parts.some((seg) => seg === '..')) {
    return verdict(BLOCK, `Unsafe archive path traversal "${raw}".`);
  }
  return verdict(SAFE);
}

/** search_files glob filter safety gate. */
export function checkSearchGlob(glob) {
  const g = String(glob ?? '').trim();
  if (!g || g.length > 120) return verdict(BLOCK, 'Glob pattern must be 1 to 120 characters.');
  if (g.startsWith('-') || g.includes('..') || /[;&|`$<>\n\r\x00-\x1f]/.test(g)) {
    return verdict(BLOCK, `Invalid glob pattern "${g}".`);
  }
  return verdict(SAFE);
}

const GIT_INFO_ACTIONS = new Set(['status', 'diff', 'log', 'show', 'blame', 'branches', 'stash_list']);
const GIT_REF_RE = /^[A-Za-z0-9._/@~^+-]+(?:\.{2,3}[A-Za-z0-9._/@~^+-]+)?$/;

/** Read-only git_info safety gate: allowlisted subcommands, readable dir/file, safe ref, bounded limit. */
export function checkGitInfo({ action, dir, ref, file, limit } = {}, home) {
  const act = String(action ?? '').trim();
  if (!GIT_INFO_ACTIONS.has(act)) return verdict(BLOCK, `Unknown git_info action "${act}".`);
  const rDir = checkRead(dir || '.', home);
  if (rDir.level === BLOCK) return rDir;
  if (file != null && String(file).trim() !== '') {
    const rawFile = String(file).trim();
    if (/[\x00-\x1f\x7f]/.test(rawFile)) return verdict(BLOCK, 'Invalid file path.');
    const fullFile = /^~(?=$|\/|\\)/.test(rawFile) || nodePath.isAbsolute(rawFile) || /^[a-z]:[\\/]/i.test(rawFile)
      ? rawFile
      : nodePath.join(rDir.path, rawFile);
    const rFile = checkRead(fullFile, home);
    if (rFile.level === BLOCK) return rFile;
  }
  if (ref != null && String(ref).trim() !== '') {
    const r = String(ref).trim();
    if (r.length > 120 || r.startsWith('-') || !GIT_REF_RE.test(r)) {
      return verdict(BLOCK, `Invalid git ref "${r}".`);
    }
  }
  if (limit != null) {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      return verdict(BLOCK, 'git_info limit must be an integer from 1 to 50.');
    }
  }
  return { ...verdict(SAFE), dir: rDir.path };
}

