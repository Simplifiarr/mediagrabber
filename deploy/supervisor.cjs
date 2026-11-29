// MediaGrabber supervisor (Windows): keeps the server running.
//
// The Windows service (deploy\service-windows.ps1) runs this script. It starts the server
// through deploy\start-windows.bat and starts it again whenever it stops: after an update
// from the app, after a crash, or after you stop the node process by hand.
//
//   node deploy\supervisor.cjs [server arguments, e.g. --port 3000]
//
// Server output goes to logs\server-<port>.log. To stop the server for good, stop the
// service (deploy\service-windows.ps1 -Stop), which stops this supervisor first.
'use strict';
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const appDir = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const portIdx = args.indexOf('--port');
const port = portIdx >= 0 && args[portIdx + 1] ? args[portIdx + 1] : process.env.PORT || '3000';

const logDir = path.join(appDir, 'logs');
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, `server-${port}.log`);
const pidFile = path.join(logDir, `supervisor-${port}.json`);
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function note(msg) {
  try {
    fs.appendFileSync(logFile, `[supervisor ${new Date().toISOString()}] ${msg}\n`);
  } catch {
    // the log is best effort
  }
}

function rotateLog() {
  try {
    if (fs.statSync(logFile).size > MAX_LOG_BYTES) fs.renameSync(logFile, `${logFile}.old`);
  } catch {
    // no log yet
  }
}

function killTree(pid) {
  try {
    execFileSync('taskkill.exe', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' });
  } catch {
    // already gone
  }
}

// A supervisor that was stopped without its child (Task Scheduler only ends the top
// process) can leave a server behind on the port. Stop it before starting a new one.
try {
  const old = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  if (old && old.child && old.supervisor !== process.pid) {
    let supervisorAlive = false;
    try {
      process.kill(old.supervisor, 0);
      supervisorAlive = true;
    } catch {
      // gone
    }
    if (!supervisorAlive) killTree(old.child);
  }
} catch {
  // no earlier run
}

const quote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
const bat = path.join(appDir, 'deploy', 'start-windows.bat');

let child = null;
let stopping = false;
let quickFailures = 0;

function start() {
  rotateLog();
  const out = fs.openSync(logFile, 'a');
  const startedAt = Date.now();
  child = spawn('cmd.exe', ['/d', '/s', '/c', `"${quote(bat)} ${args.map(quote).join(' ')}"`], {
    cwd: appDir,
    env: { ...process.env, MEDIAGRABBER_SUPERVISED: '1' },
    stdio: ['ignore', out, out],
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  fs.closeSync(out);
  fs.writeFileSync(pidFile, JSON.stringify({ supervisor: process.pid, child: child.pid, port }));
  note(`started the server (PID ${child.pid})`);

  child.on('exit', (code) => {
    child = null;
    if (stopping) return;
    // Restart at once after a normal run; back off when it keeps failing right away
    // (for example while another program holds the port).
    const ranFor = Date.now() - startedAt;
    quickFailures = ranFor < 30_000 ? quickFailures + 1 : 0;
    const delay = Math.min(60_000, 2_000 * 2 ** Math.max(0, quickFailures - 1));
    note(`server stopped (exit ${code}); starting it again in ${Math.round(delay / 1000)}s`);
    setTimeout(start, delay);
  });
}

function shutdown() {
  stopping = true;
  if (child) killTree(child.pid);
  try {
    fs.unlinkSync(pidFile);
  } catch {
    // already gone
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGBREAK', shutdown);

note(`supervisor running (PID ${process.pid}) for ${appDir}`);
start();
