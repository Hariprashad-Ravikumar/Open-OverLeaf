import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Runs TeX so that it can read its own project and the TeX installation, write to its own build
 * folder, and nothing else. It uses Landlock, which is part of Linux since 5.13 and needs no
 * special rights, so it also works inside an ordinary Docker container. The calls are made from
 * Perl because latexmk already needs Perl.
 */
const SCRIPT = String.raw`
use strict;
my (@ro, @rw);
while (@ARGV) {
  my $a = shift @ARGV;
  if ($a eq '--ro') { push @ro, shift @ARGV }
  elsif ($a eq '--rw') { push @rw, shift @ARGV }
  else { last }
}
use Fcntl;
my $prctl = { x86_64 => 157, aarch64 => 167, arm64 => 167 }->{ (POSIX::uname())[4] } or die "sandbox: unknown machine\n";
use POSIX ();
my ($NEW, $ADD, $RESTRICT) = (444, 445, 446);
my $abi = syscall($NEW, 0, 0, 1);
die "sandbox: Landlock is not available\n" if $abi < 1;
my $all = (1 << 13) - 1;
$all |= 1 << 13 if $abi >= 2;
$all |= 1 << 14 if $abi >= 3;
$all |= 1 << 15 if $abi >= 5;
# From version 4 on, refusing all TCP is one more field.
my $attr = $abi >= 4 ? pack('QQ', $all, 3) : pack('Q', $all);
my $set = syscall($NEW, $attr, length($attr), 0);
die "sandbox: no ruleset: $!\n" if $set < 0;
my $read = (1 << 0) | (1 << 2) | (1 << 3);
my $write = $all & ~((1 << 6) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 12) | (1 << 15));
my $file_only = (1 << 0) | (1 << 1) | (1 << 2) | ($abi >= 3 ? 1 << 14 : 0) | ($abi >= 5 ? 1 << 15 : 0);
sub allow {
  my ($path, $rights) = @_;
  return unless -e $path;
  $rights &= $file_only unless -d $path;
  # O_PATH | O_CLOEXEC
  sysopen(my $fh, $path, 010000000 | 02000000) or return;
  my $rule = pack('Ql', $rights, fileno($fh));
  syscall($ADD, $set, 1, $rule, 0) == 0 or die "sandbox: $path: $!\n";
  close $fh;
}
allow($_, $read) for @ro;
allow($_, $write) for @rw;
allow('/dev/null', $file_only);
allow($_, 1 << 2) for '/dev/urandom', '/dev/random', '/dev/zero';
syscall($prctl, 38, 1, 0, 0, 0) == 0 or die "sandbox: prctl: $!\n";
syscall($RESTRICT, $set, 0) == 0 or die "sandbox: restrict: $!\n";
exec { $ARGV[0] } @ARGV or die "sandbox: $ARGV[0]: $!\n";
`;

const SYSTEM = [
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/etc',
  '/opt',
  '/nix',
  '/var/lib/texmf',
  '/var/cache/fonts',
  '/var/cache/fontconfig',
  '/var/lib/ghostscript',
];

const KEEP_ENV =
  /^(PATH|HOME|LANG|LC_\w+|TZ|TEX\w*|TEXMF\w*|BIBINPUTS|BSTINPUTS|OSFONTDIR|FONTCONFIG_\w+|SystemRoot|COMSPEC|PATHEXT|APPDATA|LOCALAPPDATA|USERPROFILE|ProgramData|TEMP|TMP)$/i;

/** TeX gets only the variables it needs, so a document can't print the server's settings or keys. */
export function texEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (KEEP_ENV.test(k)) env[k] = v;
  return { ...env, ...extra };
}

let state: { script: string; system: string[] } | null | undefined;

/** Installs and tests the sandbox once. Returns whether compiles are isolated. */
export function setupSandbox(dataDir: string, off = false): boolean {
  state = null;
  if (off || process.platform !== 'linux') return false;
  const script = path.join(dataDir, 'sandbox.pl');
  fs.writeFileSync(script, SCRIPT, { mode: 0o600 });
  const system = new Set(SYSTEM.filter((p) => fs.existsSync(p)));
  // TeX Live can live anywhere, for example in someone's home folder.
  try {
    const out = execFileSync('kpsewhich', ['-var-value=TEXMFROOT'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out) system.add(fs.realpathSync(out));
    const home = execFileSync('kpsewhich', ['-var-value=TEXMFHOME'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (home && fs.existsSync(home)) system.add(fs.realpathSync(home));
    const bin = fs.realpathSync(execFileSync('/bin/sh', ['-c', 'command -v pdftex || command -v pdflatex'], { encoding: 'utf8' }).trim());
    system.add(path.dirname(bin));
  } catch {
    /* no TeX yet */
  }
  const candidate = { script, system: [...system] };
  const probe = path.join(dataDir, 'sandbox-probe');
  fs.writeFileSync(probe, 'x');
  const test = (extra: string[]) =>
    spawnSync('perl', [
      script,
      ...candidate.system.flatMap((p) => ['--ro', p]),
      ...extra,
      '--',
      'perl',
      '-e',
      'exit(open(my $f, "<", $ARGV[0]) ? 0 : 7)',
      probe,
    ]).status;
  if (test([]) === 7 && test(['--ro', probe]) === 0) state = candidate;
  fs.rmSync(probe, { force: true });
  return !!state;
}

export const sandboxed = () => !!state;

export interface Access {
  read: string[];
  write: string[];
}

/** Whether a program gets a group of its own, so that everything it starts can be ended with it. On Windows that would open a console window. */
export const GROUPS = process.platform !== 'win32';

/** Ends a program and all that it started. */
export function endTree(child: ChildProcess, how: NodeJS.Signals = 'SIGKILL') {
  if (process.platform === 'win32') {
    // Windows has no groups of processes to signal. This ends the program and everything below it, and does nothing when it is gone.
    if (child.pid && child.exitCode === null)
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
    return;
  }
  try {
    if (child.pid) process.kill(-child.pid, how);
  } catch {
    // It is gone already.
  }
}

/** Starts a program with limits on file size and memory, and inside the sandbox when there is one. It ends when `signal` says so. */
export function spawnTex(cmd: string, args: string[], access: Access, opts: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal }): ChildProcess {
  let full = [cmd, ...args];
  if (state)
    full = [
      'perl',
      state.script,
      ...state.system.flatMap((p) => ['--ro', p]),
      ...access.read.flatMap((p) => ['--ro', p]),
      ...access.write.flatMap((p) => ['--rw', p]),
      '--',
      ...full,
    ];
  // A runaway document can't fill the disk or the memory.
  if (process.platform !== 'win32') full = ['/bin/sh', '-c', 'ulimit -f 2097152 2>/dev/null; ulimit -v 8388608 2>/dev/null; exec "$@"', 'sh', ...full];
  const child = spawn(full[0], full.slice(1), { cwd: opts.cwd, env: opts.env, detached: GROUPS, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const end = () => endTree(child);
  opts.signal?.addEventListener('abort', end, { once: true });
  child.on('close', () => opts.signal?.removeEventListener('abort', end));
  if (opts.signal?.aborted) end();
  return child;
}
