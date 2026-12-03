'use strict';
/**
 * Cross-platform process launcher.
 *
 * Source types:
 *   exe     - a file path (.exe, .lnk shortcut, .bat/.cmd, or any executable)
 *   uri     - a protocol/link: steam://, com.epicgames.launcher://, https://, etc.
 *   command - a raw command line run through the system shell
 *
 * Launched processes are detached so they survive a launcher restart, and
 * playtime is accumulated whenever a tracked process exits.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const store = require('./store');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

/** id -> { child, startedAt, name } */
const running = new Map();

function isUri(target) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(target);
}

function quoteWin(s) {
  return '"' + String(s).replace(/"/g, '\\"') + '"';
}

/** Split a command-line argument string, honouring double quotes. */
function parseArgs(s) {
  if (!s || typeof s !== 'string') return [];
  const out = [];
  let cur = '';
  let quoted = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && /\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function openUri(uri, args) {
  if (IS_WIN) {
    // `start "" <uri>` — the empty quoted token is the (unused) window title.
    return spawn('cmd.exe', ['/c', 'start', '', uri].concat(args), {
      stdio: 'ignore',
      detached: true,
      windowsHide: true
    });
  }
  if (IS_MAC) return spawn('open', [uri], { stdio: 'ignore', detached: true });
  return spawn('xdg-open', [uri], { stdio: 'ignore', detached: true });
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/**
 * Launch a library entry. Returns { pid, name, already? }.
 */
function launchGame(game, opts) {
  opts = opts || {};
  const src = game.source || {};
  const target = String(src.target || '').trim();
  if (!target) throw httpError(400, 'This game has no target configured.');

  const existing = running.get(game.id);
  if (existing && existing.child && existing.child.exitCode === null && existing.child.pid) {
    return { pid: existing.child.pid, name: game.name, already: true };
  }

  const args = Array.isArray(opts.args) && opts.args.length
    ? opts.args.map(String)
    : parseArgs(src.args);
  const cwd = src.cwd && fs.existsSync(src.cwd) ? src.cwd : undefined;
  const type = String(src.type || 'exe').toLowerCase();
  const ext = path.extname(target).toLowerCase();

  let child;
  try {
    if (type === 'command') {
      child = spawn(target, {
        shell: true,
        cwd: cwd || undefined,
        stdio: 'ignore',
        detached: true,
        windowsHide: true
      });
    } else if (type === 'uri' || isUri(target)) {
      child = openUri(target, args);
    } else {
      if (!fs.existsSync(target)) throw httpError(404, 'File not found: ' + target);
      const workDir = cwd || path.dirname(target);
      if (IS_WIN) {
        if (ext === '.bat' || ext === '.cmd') {
          const line = ['call', quoteWin(target)]
            .concat(args.map(quoteWin))
            .join(' ');
          child = spawn(line, {
            shell: true,
            cwd: workDir,
            stdio: 'ignore',
            detached: true,
            windowsHide: true
          });
        } else if (ext === '.lnk') {
          child = spawn('cmd.exe', ['/c', 'start', '', target].concat(args), {
            stdio: 'ignore',
            detached: true,
            windowsHide: true
          });
        } else {
          child = spawn(target, args, {
            cwd: workDir,
            stdio: 'ignore',
            detached: true,
            windowsHide: true
          });
        }
      } else {
        if (ext === '.lnk' || ext === '.bat' || ext === '.cmd') {
          throw httpError(400, ext + ' files can only be launched on Windows.');
        }
        child = spawn(target, args, {
          cwd: workDir,
          stdio: 'ignore',
          detached: true
        });
      }
    }
  } catch (err) {
    if (err && err.status) throw err;
    throw httpError(500, 'Failed to launch: ' + (err && err.message ? err.message : err));
  }

  child.on('error', (err) => {
    if (running.get(game.id) && running.get(game.id).child === child) running.delete(game.id);
    // surface the failure to anyone polling state
    lastErrors.set(game.id, { message: 'Launch failed: ' + (err.message || err), at: Date.now() });
  });
  child.unref();

  running.set(game.id, { child, startedAt: Date.now(), name: game.name });
  lastErrors.delete(game.id);

  child.on('exit', () => {
    const entry = running.get(game.id);
    if (entry && entry.child === child) {
      running.delete(game.id);
      const secs = Math.max(0, Math.round((Date.now() - entry.startedAt) / 1000));
      if (secs > 0) store.addPlaytime(game.id, secs);
    }
  });

  store.touchLaunch(game.id);
  return { pid: child.pid, name: game.name };
}

const lastErrors = new Map();

function takeError(id) {
  const err = lastErrors.get(id);
  if (err) lastErrors.delete(id);
  return err || null;
}

function isRunning(id) {
  const entry = running.get(id);
  return !!(entry && entry.child);
}

function listRunning() {
  const out = [];
  for (const [id, entry] of running) {
    if (!entry.child || entry.child.exitCode !== null) {
      running.delete(id);
      continue;
    }
    out.push({ id, name: entry.name, pid: entry.child.pid, startedAt: entry.startedAt });
  }
  return out;
}

module.exports = { launchGame, listRunning, isRunning, parseArgs, takeError, isUri };