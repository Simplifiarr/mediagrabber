import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile, execFileSync, spawn, ChildProcess } from 'child_process';
import { promisify } from 'util';
import multer from 'multer';
import dotenv from 'dotenv';
import * as webpush from 'web-push';

const IS_PACKAGED_BINARY = Boolean((process as any).pkg);
const IS_COMPILED_CJS =
  !IS_PACKAGED_BINARY &&
  typeof __filename === 'string' &&
  path.extname(__filename) === '.cjs';
if ((IS_PACKAGED_BINARY || IS_COMPILED_CJS) && !process.env.NODE_ENV) {
  process.env.NODE_ENV = 'production';
}

const PACKAGE_ROOT =
  typeof __dirname === 'string'
    ? IS_COMPILED_CJS
      ? path.resolve(__dirname, '..')
      : path.resolve(__dirname)
    : process.cwd();
const APP_ROOT = IS_PACKAGED_BINARY
  ? path.dirname(process.execPath)
  : IS_COMPILED_CJS
  ? PACKAGE_ROOT
  : process.cwd();
const BUNDLE_ROOT =
  IS_PACKAGED_BINARY && typeof __dirname === 'string' ? path.resolve(__dirname) : PACKAGE_ROOT;

dotenv.config();
const appEnvPath = path.join(APP_ROOT, '.env');
if (fs.existsSync(appEnvPath)) {
  dotenv.config({ path: appEnvPath, override: false });
}

const execFileAsync = promisify(execFile);

function resolveCliValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('-')) {
    return process.argv[idx + 1];
  }
  const eqPrefix = `${flag}=`;
  const eqArg = process.argv.find((a) => a.startsWith(eqPrefix));
  return eqArg ? eqArg.slice(eqPrefix.length) : undefined;
}

function resolvePort(): number {
  const cliVal = resolveCliValue('--port');
  if (cliVal) {
    const cliPort = Number(cliVal);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  return Number(process.env.PORT) || 3000;
}

const BASE_APP_VERSION = 'v2.1';

function detectPlatformSuffix(): string {
  if (process.platform === 'linux') return 'Linux';
  if (process.platform === 'win32') {
    const parts = os.release().split('.');
    const major = parseInt(parts[0] || '0', 10);
    const build = parseInt(parts[2] || '0', 10);
    if (major >= 10 && build >= 22000) return 'Windows11';
    if (major >= 10) return 'Windows10';
    return 'Windows';
  }
  if (process.platform === 'darwin') return 'macOS';
  return process.platform;
}

const PLATFORM_SUFFIX = detectPlatformSuffix();
// ---- Fork identity ----
// This is the Simplifiarr fork of MediaGrabber (original: ai-mayhemyt/mediagrabber).
// Updates come only from the fork's branch, never from the original project's
// releases or tags. Override with MEDIAGRABBER_UPDATE_REPO / MEDIAGRABBER_UPDATE_BRANCH.
const APP_EDITION = 'Simplifiarr fork';
const UPSTREAM_REPO = 'ai-mayhemyt/mediagrabber';
const UPDATE_REPO = (process.env.MEDIAGRABBER_UPDATE_REPO || 'Simplifiarr/mediagrabber').trim();
const UPDATE_BRANCH = (process.env.MEDIAGRABBER_UPDATE_BRANCH || 'mediagrabber').trim();
const CURRENT_APP_VERSION = `${BASE_APP_VERSION}-fork-${PLATFORM_SUFFIX}`;
const DEFAULT_UPDATE_CHANNEL: 'stable' | 'nightly' =
  process.env.MEDIAGRABBER_UPDATE_CHANNEL === 'nightly'
    ? 'nightly'
    : process.env.MEDIAGRABBER_UPDATE_CHANNEL === 'stable'
    ? 'stable'
    : /pre|nightly|rc|alpha|beta|dev/i.test(BASE_APP_VERSION)
    ? 'nightly'
    : 'stable';

if (process.argv.includes('--version') || process.argv.includes('-v')) {
  console.log(`MediaGrabber ${CURRENT_APP_VERSION}`);
  process.exit(0);
}

const PORT = resolvePort();
const HOST = '0.0.0.0';
const SHOULD_OPEN_BROWSER =
  process.argv.includes('--open') || process.env.MEDIAGRABBER_OPEN_BROWSER === '1';
const IS_WINDOWS = process.platform === 'win32';
const SYSTEM_TMP_GRAB_DIR = IS_WINDOWS ? path.join(os.tmpdir(), 'mediagrabber') : '/tmp/mediagrabber';
const SNAP_DATA_DIR =
  process.env.SNAP_USER_COMMON || process.env.SNAP_COMMON || process.env.SNAP_USER_DATA || '';
const CLI_DATA_DIR = resolveCliValue('--data-dir');
const WORKSPACE_ROOT = CLI_DATA_DIR
  ? path.resolve(CLI_DATA_DIR)
  : process.env.MEDIAGRABBER_DATA_DIR
  ? path.resolve(process.env.MEDIAGRABBER_DATA_DIR)
  : SNAP_DATA_DIR
  ? path.join(path.resolve(SNAP_DATA_DIR), 'workspace')
  : IS_WINDOWS
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'MediaGrabber')
  : IS_PACKAGED_BINARY || (IS_COMPILED_CJS && !fs.existsSync('/tmp/mediagrabber-workspace'))
  ? path.join(os.homedir(), '.local', 'share', 'mediagrabber')
  : '/tmp/mediagrabber-workspace';
const YT_DIR = path.join(WORKSPACE_ROOT, 'YouTube');
const MUSIC_DIR = path.join(WORKSPACE_ROOT, 'Music');
const GALLERY_DIR = path.join(WORKSPACE_ROOT, 'Gallery');
const TMP_DIR = path.join(WORKSPACE_ROOT, 'tmp');
const TRASH_DIR = path.join(WORKSPACE_ROOT, 'duplicates_trash');
const COVERS_DIR = path.join(WORKSPACE_ROOT, 'covers');
const AVATARS_DIR = path.join(WORKSPACE_ROOT, 'avatars');
const STATE_DIR = path.join(WORKSPACE_ROOT, '.mediagrabber');
const USER_HOME_ARCHIVE = path.join(os.homedir(), '.mediagrabber', 'archive.txt');
const ARCHIVE_FILE =
  process.env.NODE_ENV === 'production' && fs.existsSync(USER_HOME_ARCHIVE)
    ? USER_HOME_ARCHIVE
    : path.join(STATE_DIR, 'archive.txt');
const SETTINGS_FILE = path.join(STATE_DIR, 'settings.json');
const RADIOS_FILE = path.join(STATE_DIR, 'radios.json');
const HISTORY_FILE = path.join(STATE_DIR, 'history.json');
const QUEUE_FILE = path.join(STATE_DIR, 'queue.json');
const USERS_FILE = path.join(STATE_DIR, 'users.json');
const SCHEDULE_FILE = path.join(STATE_DIR, 'scheduled_jobs.json');
const TOKENS_FILE = path.join(STATE_DIR, 'api_tokens.json');
const SESSIONS_FILE = path.join(STATE_DIR, 'sessions.json');
const VAPID_FILE = path.join(STATE_DIR, 'vapid.json');
const PUSH_SUBS_FILE = path.join(STATE_DIR, 'push_subscriptions.json');
const YOUTUBE_FEEDS_FILE = path.join(STATE_DIR, 'youtube_feeds.json');
const MANAGED_YT_COOKIES_FILE = path.join(STATE_DIR, 'cookies_youtube.txt');
const MANAGED_GALLERY_COOKIES_FILE = path.join(STATE_DIR, 'cookies_gallery.txt');
const FILE_SIGN_SECRET = process.env.MEDIAGRABBER_SIGNING_SECRET || crypto.randomBytes(32).toString('hex');

const DEFAULT_AVATAR = '/src/assets/images/avatar_admin_user_1795453948311.jpg';
const DEFAULT_YT_THUMB = '/src/assets/images/cover_youtube_sample_1795453949069.jpg';
const DEFAULT_MUSIC_THUMB = '/src/assets/images/cover_music_album_1795453947963.jpg';
const DEFAULT_GALLERY_THUMB = '/src/assets/images/cover_gallery_sample_1795453948674.jpg';

const MEDIA_EXTS = new Set(['.mp4', '.webm', '.mkv', '.mp3', '.flac', '.m4a', '.opus']);

function ensureDirs() {
  for (const dir of [
    WORKSPACE_ROOT,
    YT_DIR,
    MUSIC_DIR,
    GALLERY_DIR,
    TMP_DIR,
    TRASH_DIR,
    COVERS_DIR,
    AVATARS_DIR,
    STATE_DIR,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function hashPassword(password: string, salt?: string): string {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, s, 32).toString('hex');
  return `${s}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(derived, 'hex'));
}

const BLOCKED_SYSTEM_ROOTS = new Set([
  '/',
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/lib64',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/sys',
  '/usr',
]);

function isSafeLibraryBasePath(dirPath: unknown): string | null {
  if (typeof dirPath !== 'string') return null;
  const trimmed = dirPath.trim();
  if (!trimmed) return null;
  const resolved = path.resolve(trimmed);
  if (IS_WINDOWS) {
    const lower = resolved.toLowerCase();
    const sysDrive = (process.env.SystemDrive || 'C:').toLowerCase();
    const winDir = (process.env.SystemRoot || `${sysDrive}\\Windows`).toLowerCase();
    const progFiles = (process.env.ProgramFiles || `${sysDrive}\\Program Files`).toLowerCase();
    const progFiles86 = (process.env['ProgramFiles(x86)'] || `${sysDrive}\\Program Files (x86)`).toLowerCase();
    if (/^[a-z]:\\?$/i.test(resolved)) return null;
    for (const blocked of [winDir, progFiles, progFiles86, `${sysDrive}\\programdata`]) {
      if (lower === blocked || lower.startsWith(blocked + '\\')) return null;
    }
    return resolved;
  }
  if (BLOCKED_SYSTEM_ROOTS.has(resolved)) return null;
  for (const blocked of BLOCKED_SYSTEM_ROOTS) {
    if (blocked !== '/' && (resolved === blocked || resolved.startsWith(blocked + path.sep))) {
      return null;
    }
  }
  return resolved;
}

function resolveJobBaseDir(engine: string, settings: any): string {
  if (engine === 'SPOTIFY' || engine === 'YT MUSIC') {
    return isSafeLibraryBasePath(settings?.music_base_path) || MUSIC_DIR;
  }
  if (engine === 'GALLERY') {
    return isSafeLibraryBasePath(settings?.gallery_base_path) || GALLERY_DIR;
  }
  return isSafeLibraryBasePath(settings?.yt_base_path) || YT_DIR;
}

// ---- Libraries: drives and tags ----
// Laid out like Simplifiarr's drive profiles: each drive has one library folder per
// media type ("tag"), and each tag has a default drive. A download's tag decides its
// folder, its format (video or audio) and the layout grab.ps1 uses for Jellyfin.
// A tag id: one of the built-in tags below, or a custom tag ("custom-<name>") such as
// a Simplifiarr custom library (e.g. "Kids Movies").
type LibraryTag = string;
// How grab.ps1 lays files out for Jellyfin (see Get-TagLayout in grab-jellyfin.ps1).
type LibraryLayout = 'episode' | 'movie' | 'musicvideo' | 'album' | 'audiobook' | 'podcast';
const LAYOUT_MODE: Record<LibraryLayout, 'video' | 'audio'> = {
  episode: 'video',
  movie: 'video',
  musicvideo: 'video',
  album: 'audio',
  audiobook: 'audio',
  podcast: 'audio',
};
interface LibraryTagInfo {
  id: LibraryTag;
  label: string;
  mode: 'video' | 'audio';
  layout: LibraryLayout;
  custom?: boolean;
}
const LIBRARY_TAGS: LibraryTagInfo[] = [
  { id: 'youtube', label: 'YouTube', mode: 'video', layout: 'episode' },
  { id: 'movies', label: 'Movies', mode: 'video', layout: 'movie' },
  { id: 'tv', label: 'TV', mode: 'video', layout: 'episode' },
  { id: 'music_videos', label: 'Music Videos', mode: 'video', layout: 'musicvideo' },
  { id: 'music', label: 'Music', mode: 'audio', layout: 'album' },
  { id: 'audiobooks', label: 'Audiobooks', mode: 'audio', layout: 'audiobook' },
  { id: 'podcasts', label: 'Podcasts', mode: 'audio', layout: 'podcast' },
];
interface LibraryDrive {
  name: string;
  root: string;
  enabled: boolean;
  paths: Record<LibraryTag, string>;
}
interface LibraryConfig {
  drives: LibraryDrive[];
  defaults: Record<LibraryTag, string>;
  migrated: boolean;
}

function isLibraryLayout(value: unknown): value is LibraryLayout {
  return typeof value === 'string' && value in LAYOUT_MODE;
}

// Built-in tags plus custom tags saved in settings.
function getLibraryTags(settings?: any): LibraryTagInfo[] {
  const s = settings || readJson<any>(SETTINGS_FILE, {});
  const custom: LibraryTagInfo[] = (Array.isArray(s.library_custom_tags) ? s.library_custom_tags : [])
    .filter((t: any) => t && typeof t.id === 'string' && t.id.startsWith('custom-') && isLibraryLayout(t.layout))
    .map((t: any) => ({
      id: t.id,
      label: String(t.label || t.id),
      layout: t.layout,
      mode: LAYOUT_MODE[t.layout as LibraryLayout],
      custom: true,
    }));
  return [...LIBRARY_TAGS, ...custom];
}

function findLibraryTag(tag: unknown, settings?: any): LibraryTagInfo | undefined {
  return typeof tag === 'string' ? getLibraryTags(settings).find((t) => t.id === tag) : undefined;
}

function isLibraryTag(value: unknown): value is LibraryTag {
  return Boolean(findLibraryTag(value));
}

function libraryTagMode(tag: LibraryTag): 'video' | 'audio' {
  return findLibraryTag(tag)?.mode || 'video';
}

function libraryTagLayout(tag: LibraryTag): LibraryLayout {
  return findLibraryTag(tag)?.layout || 'episode';
}

function customTagId(label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `custom-${slug || 'library'}`;
}

function getLibraryConfig(settings?: any): LibraryConfig {
  const s = settings || readJson<any>(SETTINGS_FILE, {});
  if (Array.isArray(s.library_drives) && s.library_drives.length > 0) {
    return {
      drives: s.library_drives as LibraryDrive[],
      defaults: (s.library_tag_defaults || {}) as LibraryConfig['defaults'],
      migrated: false,
    };
  }
  // First run: keep using the existing YouTube and music folders until drives are set up.
  const drive: LibraryDrive = {
    name: 'Current folders',
    root: '',
    enabled: true,
    paths: {
      youtube: isSafeLibraryBasePath(s.yt_base_path) || YT_DIR,
      music: isSafeLibraryBasePath(s.music_base_path) || MUSIC_DIR,
    },
  };
  return { drives: [drive], defaults: { youtube: drive.name, music: drive.name }, migrated: true };
}

// Older jobs and feeds have only a mode: video went to the YouTube folder, audio to music.
function defaultTagFor(mode: 'video' | 'audio', engine?: string): LibraryTag {
  if (engine === 'SPOTIFY' || mode === 'audio') return 'music';
  return 'youtube';
}

function resolveTagDestination(
  tag: LibraryTag,
  driveName: string | undefined,
  settings?: any
): { dir: string; drive: string; tag: LibraryTag } {
  const cfg = getLibraryConfig(settings);
  const label = findLibraryTag(tag, settings)?.label || tag;
  const enabled = cfg.drives.filter((d) => d.enabled !== false);
  const wanted = driveName || cfg.defaults[tag];
  let drive = wanted ? enabled.find((d) => d.name === wanted) : undefined;
  // No default yet: use the only drive that has a folder for this tag.
  if (!drive && !wanted) {
    const withPath = enabled.filter((d) => String(d.paths?.[tag] || '').trim());
    if (withPath.length === 1) drive = withPath[0];
  }
  if (!drive) {
    throw new Error(
      wanted
        ? `Drive "${wanted}" is not set up or is turned off (Settings > Library folders).`
        : `Pick a default drive for ${label} in Settings > Library folders.`
    );
  }
  const dir = isSafeLibraryBasePath(drive.paths?.[tag]);
  if (!dir) {
    throw new Error(`No ${label} folder is set for ${drive.name} (Settings > Library folders).`);
  }
  return { dir, drive: drive.name, tag };
}

// ---- A channel's folders on other drives ----
// YouTube/TV-style tags keep each channel in one folder (<Channel>\Season <Year>), and
// Music Videos keep one folder per artist. Jellyfin makes one show per folder, so the
// same channel in folders on two drives shows up twice. These find a channel's folders
// on drives other than the one it now saves to, and move them there.

// Same cleanup grab-jellyfin.ps1 uses for folder names (ConvertTo-SafeName).
function safeFolderName(name: string): string {
  let clean = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^[ .]+|[ .]+$/g, '');
  if (clean.length > 120) clean = clean.slice(0, 120).replace(/^[ .]+|[ .]+$/g, '');
  return clean;
}

type ChannelFolder = { drive: string; path: string; files: number; bytes: number };

function folderSize(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        files++;
        bytes += fs.statSync(p).size;
      }
    }
  };
  try {
    walk(dir);
  } catch {
    // unreadable: report what was counted
  }
  return { files, bytes };
}

function findChannelFoldersElsewhere(
  ch: { channelId: string; title: string },
  tag: LibraryTag,
  targetDrive: string,
  settings?: any
): ChannelFolder[] {
  const info = findLibraryTag(tag, settings);
  if (!info || (info.layout !== 'episode' && info.layout !== 'musicvideo')) return [];
  const wantName = safeFolderName(ch.title).toLowerCase();
  const found: ChannelFolder[] = [];
  const seen = new Set<string>();
  for (const drive of getLibraryConfig(settings).drives) {
    if (drive.enabled === false || drive.name === targetDrive) continue;
    const base = isSafeLibraryBasePath(drive.paths?.[tag]);
    if (!base || !fs.existsSync(base)) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(base, e.name);
      let match = Boolean(wantName) && e.name.toLowerCase() === wantName;
      if (!match && info.layout === 'episode') {
        // A renamed channel still has its ID in tvshow.nfo.
        try {
          const nfo = fs.readFileSync(path.join(dir, 'tvshow.nfo'), 'utf8');
          match = nfo.includes(`>${ch.channelId}<`);
        } catch {
          // no tvshow.nfo
        }
      }
      const key = dir.toLowerCase();
      if (match && !seen.has(key)) {
        seen.add(key);
        found.push({ drive: drive.name, path: dir, ...folderSize(dir) });
      }
    }
  }
  return found;
}

async function moveFileAcrossDrives(from: string, to: string): Promise<void> {
  try {
    await fs.promises.rename(from, to);
  } catch (err: any) {
    if (err?.code !== 'EXDEV') throw err;
    await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
    const a = (await fs.promises.stat(from)).size;
    const b = (await fs.promises.stat(to)).size;
    if (a !== b) {
      await fs.promises.unlink(to).catch(() => {});
      throw new Error(`Copy of ${from} came out the wrong size.`);
    }
    await fs.promises.unlink(from);
  }
}

// Merges one folder into another. A file that is already at the destination with the
// same size is a duplicate and is removed from the source; one with a different size is
// left where it is (reported as kept). Emptied folders are removed.
async function mergeFolderInto(
  src: string,
  dest: string,
  progress: { moved: number; duplicates: number; kept: string[] }
): Promise<void> {
  await fs.promises.mkdir(dest, { recursive: true });
  for (const e of await fs.promises.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, e.name);
    const to = path.join(dest, e.name);
    if (e.isDirectory()) {
      await mergeFolderInto(from, to, progress);
      continue;
    }
    if (!e.isFile()) continue;
    const existing = await fs.promises.stat(to).catch(() => null);
    if (existing) {
      const size = (await fs.promises.stat(from)).size;
      if (existing.size === size || /\.(nfo|jpg|jpeg|png|webp)$/i.test(e.name)) {
        // Same file, or channel art/metadata the destination already has.
        await fs.promises.unlink(from);
        progress.duplicates++;
      } else {
        progress.kept.push(from);
      }
      continue;
    }
    await moveFileAcrossDrives(from, to);
    progress.moved++;
  }
  const left = await fs.promises.readdir(src).catch(() => ['?']);
  if (left.length === 0) await fs.promises.rmdir(src).catch(() => {});
}

type FolderMoveState = {
  status: 'running' | 'done' | 'error';
  to_drive: string;
  moved: number;
  duplicates: number;
  kept: string[];
  error?: string;
  finished_at?: string;
};
const folderMoves = new Map<string, FolderMoveState>();

// ---- Rolling deletion ----
// A feed can keep only its newest N videos: older ones (and their .nfo, thumbnail,
// .info.json and subtitles) are deleted from the channel's folders on every drive.
// Videos are dated by the <aired> date MediaGrabber writes in their .nfo, else by the
// file's modified time.

const ROLLING_VIDEO_EXT = /\.(mp4|mkv|webm|m4v|mov|avi)$/i;

type RollingVideo = { path: string; date: number; dateText: string };

function channelVideos(ch: { channelId: string; title: string; tag?: string }, settings?: any): RollingVideo[] {
  const tag = ch.tag || 'youtube';
  const videos: RollingVideo[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(p);
        continue;
      }
      if (!e.isFile() || !ROLLING_VIDEO_EXT.test(e.name)) continue;
      let date = NaN;
      try {
        const nfo = fs.readFileSync(p.replace(ROLLING_VIDEO_EXT, '.nfo'), 'utf8');
        const m = nfo.match(/<(aired|premiered)>(\d{4}-\d{2}-\d{2})<\//);
        if (m) date = Date.parse(`${m[2]}T00:00:00Z`);
      } catch {
        // no .nfo
      }
      let mtime = 0;
      try {
        mtime = fs.statSync(p).mtimeMs;
      } catch {
        continue;
      }
      // Same-day uploads: the newer download sorts first.
      const key = Number.isFinite(date) ? date + (mtime % 86_400_000) / 1000 : mtime;
      videos.push({ path: p, date: key, dateText: new Date(Number.isFinite(date) ? date : mtime).toISOString().slice(0, 10) });
    }
  };
  for (const f of findChannelFoldersElsewhere(ch, tag, '', settings)) walk(f.path);
  return videos.sort((a, b) => b.date - a.date);
}

function rollingDeletePlan(ch: { channelId: string; title: string; tag?: string }, keep: number, settings?: any) {
  const all = channelVideos(ch, settings);
  return { total: all.length, remove: keep >= 1 ? all.slice(keep) : [] };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Deletes the videos past the newest `keep`, with their side files. Returns the folders
// that changed (for a media-server refresh) and how many videos were deleted.
function applyRollingDeletion(
  ch: { channelId: string; title: string; tag?: string },
  keep: number,
  settings?: any
): { deleted: number; dirs: string[] } {
  const { remove } = rollingDeletePlan(ch, keep, settings);
  const dirs = new Set<string>();
  let deleted = 0;
  for (const v of remove) {
    const dir = path.dirname(v.path);
    const base = path.basename(v.path).replace(ROLLING_VIDEO_EXT, '');
    const side = new RegExp(
      `^${escapeRegex(base)}(${ROLLING_VIDEO_EXT.source.slice(0, -1)}|\\.(nfo|info\\.json|description|jpg|jpeg|png|webp)|-thumb\\.(jpg|jpeg|png|webp)|\\.[A-Za-z]{2,3}(-[A-Za-z0-9]+)?\\.(srt|vtt|ass))$`,
      'i'
    );
    try {
      for (const name of fs.readdirSync(dir)) {
        if (side.test(name)) fs.unlinkSync(path.join(dir, name));
      }
      deleted++;
      dirs.add(dir);
      console.log(`[rolling] ${ch.title}: deleted ${v.path} (${v.dateText}), keeping newest ${keep}`);
    } catch (err: any) {
      console.warn(`[rolling] ${ch.title}: could not delete ${v.path}: ${err?.message || err}`);
    }
    // An emptied Season folder goes too.
    try {
      if (fs.readdirSync(dir).length === 0 && /^Season \d+$/i.test(path.basename(dir))) fs.rmdirSync(dir);
    } catch {
      // keep it
    }
  }
  return { deleted, dirs: Array.from(dirs) };
}

function allLibraryFolders(settings?: any): string[] {
  const out: string[] = [];
  for (const d of getLibraryConfig(settings).drives) {
    for (const p of Object.values(d.paths || {})) {
      const safe = isSafeLibraryBasePath(p);
      if (safe) out.push(safe);
    }
  }
  return out;
}

function getAllowedLibraryRoots(settings?: any): string[] {
  const s = settings || readJson<any>(SETTINGS_FILE, {});
  const candidates = [
    WORKSPACE_ROOT,
    SYSTEM_TMP_GRAB_DIR,
    isSafeLibraryBasePath(s?.yt_base_path) || YT_DIR,
    isSafeLibraryBasePath(s?.music_base_path) || MUSIC_DIR,
    isSafeLibraryBasePath(s?.gallery_base_path) || GALLERY_DIR,
    ...allLibraryFolders(s),
  ];
  return Array.from(new Set(candidates.map((p) => path.resolve(p))));
}

function safePathWithinLibraries(targetPath: string, settings?: any): string | null {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return null;
  const resolved = path.resolve(targetPath.trim());
  for (const root of getAllowedLibraryRoots(settings)) {
    if (IS_WINDOWS) {
      const rLow = resolved.toLowerCase();
      const rootLow = root.toLowerCase();
      if (rLow === rootLow || rLow.startsWith(rootLow + path.sep)) {
        return resolved;
      }
    } else if (resolved === root || resolved.startsWith(root + path.sep)) {
      return resolved;
    }
  }
  return null;
}

// Copy through a temp name in the destination folder, so a failed copy never
// leaves a partial file at the final path.
function copyFileAtomic(src: string, dest: string) {
  const tmp = `${dest}.mgcopy-${process.pid}`;
  try {
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dest);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* not created */ }
    throw err;
  }
}

// Windows: a same-volume rename keeps the source's ACL (for example a temp folder
// inside the user profile), so services such as Jellyfin may be denied access.
// Reset the file to inherit only from its new folder. Linux: no-op.
function inheritFolderPermissions(file: string) {
  if (!IS_WINDOWS) return;
  try {
    execFileSync('icacls', [file, '/reset', '/Q'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
    return;
  } catch {
    // fall through to the copy fallback
  }
  // A fresh copy made by CopyFile takes the destination folder's inherited ACL.
  try {
    copyFileAtomic(file, file);
  } catch (err: any) {
    console.warn(`[mediagrabber] Could not reset permissions on ${file}: ${err?.message || err}`);
  }
}

function moveFileSafe(src: string, dest: string) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(src, dest);
  } catch (err: any) {
    if (err?.code === 'EXDEV') {
      copyFileAtomic(src, dest);
      fs.unlinkSync(src);
      return;
    }
    throw err;
  }
  inheritFolderPermissions(dest);
}

function getWinExtraToolDirs(): string[] {
  const dirs: string[] = [];
  const pushDir = (d?: string) => {
    if (d && !dirs.includes(d)) dirs.push(d);
  };
  if (process.env.LOCALAPPDATA) {
    pushDir(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    const wingetPkgRoot = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    try {
      if (fs.existsSync(wingetPkgRoot)) {
        for (const entry of fs.readdirSync(wingetPkgRoot)) {
          if (/^(Gyan\.FFmpeg|yt-dlp\.yt-dlp|DenoLand\.Deno)/i.test(entry)) {
            const pkgDir = path.join(wingetPkgRoot, entry);
            pushDir(pkgDir);
            pushDir(path.join(pkgDir, 'bin'));
            try {
              for (const sub of fs.readdirSync(pkgDir)) {
                pushDir(path.join(pkgDir, sub, 'bin'));
              }
            } catch {}
          }
        }
      }
    } catch {}
    const localPyRoot = path.join(process.env.LOCALAPPDATA, 'Programs', 'Python');
    try {
      if (fs.existsSync(localPyRoot)) {
        for (const entry of fs.readdirSync(localPyRoot)) {
          const pyDir = path.join(localPyRoot, entry);
          pushDir(path.join(pyDir, 'Scripts'));
          pushDir(pyDir);
        }
      }
    } catch {}
  }
  if (process.env.APPDATA) {
    const appPyRoot = path.join(process.env.APPDATA, 'Python');
    pushDir(path.join(appPyRoot, 'Scripts'));
    try {
      if (fs.existsSync(appPyRoot)) {
        for (const entry of fs.readdirSync(appPyRoot)) {
          if (/^Python\d+/i.test(entry)) {
            pushDir(path.join(appPyRoot, entry, 'Scripts'));
          }
        }
      }
    } catch {}
  }
  if (process.env.ProgramData) {
    pushDir(path.join(process.env.ProgramData, 'chocolatey', 'bin'));
  }
  pushDir(path.join(os.homedir(), 'scoop', 'shims'));
  pushDir('C:\\ffmpeg\\bin');
  pushDir('C:\\Windows\\System32\\WindowsPowerShell\\v1.0');
  pushDir('C:\\Program Files\\PowerShell\\7');
  return dirs.filter(Boolean);
}

function buildToolEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  if (IS_WINDOWS) {
    const winExtras = getWinExtraToolDirs();
    const basePath = process.env.PATH || process.env.Path || '';
    const mergedPath = [...winExtras, basePath].filter(Boolean).join(path.delimiter);
    return {
      ...process.env,
      PATH: mergedPath,
      // Python tools (yt-dlp, spotdl, gallery-dl) otherwise print in the console code
      // page, which garbles names like "Sigur Rós" in their output.
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      ...(extra || {}),
    };
  }
  const localBin = path.join(os.homedir(), '.local', 'bin');
  const basePath = process.env.PATH || '/usr/local/bin:/usr/bin:/bin';
  const mergedPath = [localBin, '/usr/local/bin', basePath].filter(Boolean).join(path.delimiter);
  return {
    ...process.env,
    PATH: mergedPath,
    ...(extra || {}),
  };
}

function resolveExecutable(name: string, extraPaths: string[] = []): string | null {
  const namesToTry = IS_WINDOWS && !/\.(exe|cmd|bat|ps1)$/i.test(name)
    ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name]
    : [name];
  const accessMode = IS_WINDOWS ? fs.constants.F_OK : fs.constants.X_OK;

  for (const c of extraPaths) {
    if (!c) continue;
    try {
      fs.accessSync(c, accessMode);
      return c;
    } catch {
      // continue
    }
  }

  const fixedDirs = IS_WINDOWS
    ? getWinExtraToolDirs()
    : [
        path.join(os.homedir(), '.local', 'bin'),
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
      ];

  const envPathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of [...fixedDirs, ...envPathDirs]) {
    if (IS_WINDOWS && /^python/i.test(name) && /\\Microsoft\\WindowsApps$/i.test(dir)) {
      continue;
    }
    for (const candidateName of namesToTry) {
      const full = path.join(dir, candidateName);
      try {
        if (fs.existsSync(full) && !fs.statSync(full).isDirectory()) {
          fs.accessSync(full, accessMode);
          return full;
        }
      } catch {
        // continue
      }
    }
  }
  return null;
}

interface ResolvedGrabCommand {
  bin: string;
  prefixArgs: string[];
  scriptPath: string;
}

function getGrabCandidatePaths(): string[] {
  if (IS_WINDOWS) {
    return [
      process.env.MEDIAGRABBER_GRAB_BIN || '',
      path.join(APP_ROOT, 'grab.ps1'),
      path.join(PACKAGE_ROOT, 'grab.ps1'),
      path.join(STATE_DIR, 'grab.ps1'),
      path.join(process.cwd(), 'grab.ps1'),
      path.join(os.homedir(), '.mediagrabber', 'grab.ps1'),
      'C:\\MediaGrabber\\grab.ps1',
    ].filter(Boolean);
  }
  return [
    process.env.MEDIAGRABBER_GRAB_BIN || '',
    '/usr/local/bin/grab',
    path.join(APP_ROOT, 'grab'),
    path.join(PACKAGE_ROOT, 'grab'),
    path.join(STATE_DIR, 'grab'),
    path.join(process.cwd(), 'grab'),
    '/opt/mediagrabber/grab',
    '/opt/mediagrabber.v1-backup/grab',
  ].filter(Boolean);
}

function resolveGrabCommand(): ResolvedGrabCommand | null {
  if (IS_WINDOWS) {
    const psBin = resolveExecutable('pwsh') || resolveExecutable('powershell') || 'powershell.exe';
    for (const candidate of getGrabCandidatePaths()) {
      if (!fs.existsSync(candidate)) continue;
      try {
        if (fs.statSync(candidate).isDirectory()) continue;
      } catch {
        continue;
      }
      if (/\.ps1$/i.test(candidate)) {
        return {
          bin: psBin,
          prefixArgs: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', candidate],
          scriptPath: candidate,
        };
      }
      return { bin: candidate, prefixArgs: [], scriptPath: candidate };
    }
    return null;
  }

  for (const candidate of getGrabCandidatePaths()) {
    if (!fs.existsSync(candidate)) continue;
    try {
      if (fs.statSync(candidate).isDirectory()) continue;
    } catch {
      continue;
    }
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return { bin: candidate, prefixArgs: [], scriptPath: candidate };
    } catch {
      try {
        fs.chmodSync(candidate, 0o755);
        return { bin: candidate, prefixArgs: [], scriptPath: candidate };
      } catch {
        const bashBin = resolveExecutable('bash', ['/bin/bash', '/usr/bin/bash']);
        if (bashBin) {
          return { bin: path.resolve(bashBin), prefixArgs: [candidate], scriptPath: candidate };
        }
      }
    }
  }
  const pathGrab = resolveExecutable('grab');
  if (pathGrab) {
    return { bin: pathGrab, prefixArgs: [], scriptPath: pathGrab };
  }
  return null;
}

function ensureGrabInitialized(): string | null {
  // When running as a standalone packaged binary, materialize bundled grab/grab.ps1 onto real disk
  if (IS_PACKAGED_BINARY) {
    const scriptName = IS_WINDOWS ? 'grab.ps1' : 'grab';
    const bundledScript = path.join(BUNDLE_ROOT, scriptName);
    const extractedScript = path.join(STATE_DIR, scriptName);
    if (fs.existsSync(bundledScript)) {
      try {
        fs.writeFileSync(extractedScript, fs.readFileSync(bundledScript));
        if (!IS_WINDOWS) fs.chmodSync(extractedScript, 0o755);
      } catch {
        // ignore if state dir extraction fails
      }
    }
  }

  if (!IS_WINDOWS) {
    const localGrab = fs.existsSync(path.join(APP_ROOT, 'grab'))
      ? path.join(APP_ROOT, 'grab')
      : path.join(PACKAGE_ROOT, 'grab');
    if (fs.existsSync(localGrab)) {
      try {
        fs.chmodSync(localGrab, 0o755);
      } catch {
        // ignore if read-only or owned by another user
      }
    }

    const sysGrab = '/usr/local/bin/grab';
    if (!fs.existsSync(sysGrab) && fs.existsSync(localGrab)) {
      try {
        fs.copyFileSync(localGrab, sysGrab);
        fs.chmodSync(sysGrab, 0o755);
      } catch {
        // non-root runtime cannot write to /usr/local/bin; localGrab remains usable
      }
    } else if (fs.existsSync(sysGrab)) {
      try {
        fs.accessSync(sysGrab, fs.constants.X_OK);
      } catch {
        try {
          fs.chmodSync(sysGrab, 0o755);
        } catch {
          // ignore if lacking permission; resolveGrabCommand falls back to bash
        }
      }
    }
  }

  try {
    fs.mkdirSync(SYSTEM_TMP_GRAB_DIR, { recursive: true });
  } catch {
    // ignore if temp grab directory cannot be created
  }

  const cmd = resolveGrabCommand();
  return cmd ? cmd.scriptPath : null;
}

function resolveGrabBinary(): string | null {
  return resolveGrabCommand()?.scriptPath || null;
}

function scanForLocalThumbnail(filePath?: string | null, outputDir?: string | null): string | null {
  const thumbExts = ['.jpg', '.jpeg', '.png', '.webp'];
  if (filePath) {
    const base = filePath.replace(/\.[^.]+$/, '');
    for (const ext of thumbExts) {
      if (fs.existsSync(base + ext)) return base + ext;
    }
  }
  const dirs = [filePath ? path.dirname(filePath) : null, outputDir || null].filter(Boolean) as string[];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of walkFiles(dir)) {
      if (thumbExts.includes(path.extname(f).toLowerCase())) return f;
    }
  }
  return null;
}

function toClientThumbUrl(thumb: string | null): string | null {
  if (!thumb) return null;
  if (thumb.startsWith('http://') || thumb.startsWith('https://') || thumb.startsWith('/api/') || thumb.startsWith('/src/')) {
    return thumb;
  }
  if (fs.existsSync(thumb)) {
    return `/api/media-cover?path=${encodeURIComponent(thumb)}`;
  }
  return null;
}

function sanitizeSegment(input: string, fallback = 'Unknown'): string {
  const clean = input.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return clean || fallback;
}

const DEFAULT_YT_NAMING_TEMPLATE = '%(title).150s.%(ext)s';
// Simplifiarr's music layout: Artist/Album/NN - Title.ext
const DEFAULT_MUSIC_NAMING_TEMPLATE = '{album-artist}/{album}/{track-number} - {title}.{ext}';
// The original default; a saved copy of it is treated as "use the current default".
const OLD_DEFAULT_MUSIC_NAMING_TEMPLATE = '{artist}/{album}/{title}.{ext}';
const DEFAULT_GALLERY_NAMING_TEMPLATE = '%(title).100s-%(id)s.%(ext)s';

function sanitizeRateLimit(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  if (!/^\d+(?:\.\d+)?[kKmMgG]?$/.test(trimmed)) {
    throw new Error('Bandwidth limit must be empty (unlimited) or a value like 500K, 5M, or 25M.');
  }
  const last = trimmed[trimmed.length - 1];
  if (/[kKmMgG]/.test(last)) {
    return `${trimmed.slice(0, -1)}${last.toUpperCase()}`;
  }
  return trimmed;
}

function sanitizeRateLimitQuiet(raw: unknown): string {
  try {
    return sanitizeRateLimit(raw);
  } catch {
    return '';
  }
}

function sanitizeNamingTemplate(
  raw: unknown,
  fallback: string,
  allowSubdirs = true
): string {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  if (/[\x00-\x1f\r\n`$;|&><"']/.test(trimmed)) {
    throw new Error('Naming template contains unsafe control or shell characters.');
  }
  if (trimmed.includes('..') || /^[a-zA-Z]:/.test(trimmed) || /^[/\\]/.test(trimmed)) {
    throw new Error('Naming template must be a relative path without ".." or root/drive prefixes.');
  }
  if (!allowSubdirs && /[/\\]/.test(trimmed)) {
    throw new Error('This template cannot contain directory separators.');
  }
  if (trimmed.length > 180) {
    throw new Error('Naming template is too long (max 180 characters).');
  }
  return trimmed;
}

function sanitizeNamingTemplateQuiet(raw: unknown, fallback: string, allowSubdirs = true): string {
  try {
    return sanitizeNamingTemplate(raw, fallback, allowSubdirs);
  } catch {
    return fallback;
  }
}

function hashFileSha256(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function detectEngine(url: string): 'YOUTUBE' | 'YT MUSIC' | 'SPOTIFY' | 'GALLERY' {
  const u = url.toLowerCase();
  if (u.includes('music.youtube.com')) return 'YT MUSIC';
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'YOUTUBE';
  if (u.includes('spotify.com')) return 'SPOTIFY';
  if (
    u.includes('instagram.com') ||
    u.includes('tiktok.com') ||
    u.includes('x.com') ||
    u.includes('twitter.com') ||
    u.includes('pinterest.com') ||
    u.includes('reddit.com')
  ) {
    return 'GALLERY';
  }
  return 'YOUTUBE';
}

function engineToHistorySource(engine: string, url: string): 'youtube' | 'ytmusic' | 'spotify' | 'gallery' | 'other' {
  if (engine === 'YT MUSIC' || url.toLowerCase().includes('music.youtube.com')) return 'ytmusic';
  if (engine === 'YOUTUBE') return 'youtube';
  if (engine === 'SPOTIFY') return 'spotify';
  if (engine === 'GALLERY') return 'gallery';
  return 'other';
}

async function seedWorkspace() {
  ensureDirs();
  ensureGrabInitialized();

  if (!fs.existsSync(SETTINGS_FILE)) {
    const legacyCandidates = [
      '/opt/mediagrabber/settings.json',
      '/opt/mediagrabber.v1-backup/settings.json',
    ];
    let importedLegacy: Record<string, any> | null = null;
    for (const cand of legacyCandidates) {
      if (fs.existsSync(cand)) {
        try {
          importedLegacy = JSON.parse(fs.readFileSync(cand, 'utf-8'));
          break;
        } catch {
          // ignore malformed legacy settings
        }
      }
    }

    const defaultSettings = {
      video_res: '1080',
      container: 'mp4',
      audio_format: 'mp3',
      audio_bitrate: '320k',
      generate_lrc: false,
      folder_structure: 'default',
      yt_base_path: IS_WINDOWS
        ? path.join(os.homedir(), 'Videos', 'MediaGrabber')
        : fs.existsSync('/media')
        ? '/media/YouTube'
        : YT_DIR,
      music_base_path: IS_WINDOWS
        ? path.join(os.homedir(), 'Music', 'MediaGrabber')
        : fs.existsSync('/opt/navidrome/music/navidrome/music')
        ? '/opt/navidrome/music/navidrome/music'
        : MUSIC_DIR,
      gallery_base_path: IS_WINDOWS
        ? path.join(os.homedir(), 'Pictures', 'MediaGrabber')
        : fs.existsSync('/media')
        ? '/media/Gallery'
        : GALLERY_DIR,
      cookies_youtube_path: '',
      cookies_gallery_path: '',
      jellyfin_url: 'http://localhost:8096',
      jellyfin_api_key: '',
      navidrome_url: 'http://localhost:4533',
      navidrome_api_key: '',
      plex_url: '',
      plex_token: '',
      plex_section_id: '',
      ytdlp_extra: '',
      spotdl_extra: '',
      gallerydl_extra: '',
      webhook_url: '',
      stale_timeout_minutes: 120,
      max_concurrent_downloads: 2,
      download_rate_limit: '',
      auto_dedup_schedule: 'off',
      auto_dedup_last_run: null,
      auto_dedup_last_summary: null,
      yt_naming_template: DEFAULT_YT_NAMING_TEMPLATE,
      music_naming_template: DEFAULT_MUSIC_NAMING_TEMPLATE,
      gallery_naming_template: DEFAULT_GALLERY_NAMING_TEMPLATE,
      quick_start_completed: false,
      update_channel: DEFAULT_UPDATE_CHANNEL,
      ...(importedLegacy || {}),
    };
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(defaultSettings, null, 2));
  }

  if (!fs.existsSync(USERS_FILE)) {
    // First run: no accounts; the setup wizard creates the admin.
    const users: unknown[] = [];
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
  }

  if (!fs.existsSync(RADIOS_FILE)) {
    const defaultRadios = [
      {
        id: 'rad-1',
        name: 'SomaFM Groove Salad',
        url: 'https://ice1.somafm.com/groovesalad-128-mp3',
        homepage: 'https://somafm.com/groovesalad/',
        country: 'United States',
        tags: 'ambient,downtempo,electronic',
        bitrate: 128,
        codec: 'MP3',
      },
      {
        id: 'rad-2',
        name: 'Radio Paradise Main Mix',
        url: 'https://stream.radioparadise.com/mp3-192',
        homepage: 'https://radioparadise.com',
        country: 'United States',
        tags: 'eclectic,rock,indie',
        bitrate: 192,
        codec: 'MP3',
      },
    ];
    fs.writeFileSync(RADIOS_FILE, JSON.stringify(defaultRadios, null, 2));
  }

  {
    if (!fs.existsSync(ARCHIVE_FILE)) {
      fs.mkdirSync(path.dirname(ARCHIVE_FILE), { recursive: true });
      fs.writeFileSync(ARCHIVE_FILE, '');
    }
    if (!fs.existsSync(HISTORY_FILE)) {
      fs.writeFileSync(HISTORY_FILE, JSON.stringify([], null, 2));
    }
  }
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

interface StoredVapidKeys {
  publicKey: string;
  privateKey: string;
}

let cachedVapidKeys: StoredVapidKeys | null = null;

function getVapidKeys(): StoredVapidKeys {
  if (cachedVapidKeys) return cachedVapidKeys;
  const envPublic = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPrivate = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  if (envPublic && envPrivate) {
    cachedVapidKeys = { publicKey: envPublic, privateKey: envPrivate };
    return cachedVapidKeys;
  }

  ensureDirs();
  const existing = readJson<Partial<StoredVapidKeys>>(VAPID_FILE, {});
  if (existing.publicKey && existing.privateKey) {
    cachedVapidKeys = { publicKey: existing.publicKey, privateKey: existing.privateKey };
    return cachedVapidKeys;
  }

  const generated = webpush.generateVAPIDKeys();
  cachedVapidKeys = { publicKey: generated.publicKey, privateKey: generated.privateKey };
  writeJson(VAPID_FILE, cachedVapidKeys);
  return cachedVapidKeys;
}

function getWebPushSubject(): string {
  return String(process.env.VAPID_SUBJECT || '').trim() || 'mailto:admin@mediagrabber.local';
}

function ensureWebPushConfigured(): StoredVapidKeys {
  const keys = getVapidKeys();
  webpush.setVapidDetails(getWebPushSubject(), keys.publicKey, keys.privateKey);
  return keys;
}

async function sendPushNotification(payload: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): Promise<{ sent: number; total: number; failed: number }> {
  const subs = readJson<webpush.PushSubscription[]>(PUSH_SUBS_FILE, []);
  if (!Array.isArray(subs) || subs.length === 0) {
    return { sent: 0, total: 0, failed: 0 };
  }

  ensureWebPushConfigured();
  const bodyPayload = JSON.stringify({
    title: payload.title,
    body: payload.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: payload.tag || 'mediagrabber-update',
    url: payload.url || '/',
  });

  let sent = 0;
  let failed = 0;
  const validSubs: webpush.PushSubscription[] = [];

  await Promise.all(
    subs.map(async (sub) => {
      if (!sub || !sub.endpoint) return;
      try {
        await webpush.sendNotification(sub, bodyPayload);
        sent++;
        validSubs.push(sub);
      } catch (err: any) {
        const statusCode = Number(err?.statusCode || 0);
        if (statusCode === 404 || statusCode === 410) {
          failed++;
        } else {
          failed++;
          validSubs.push(sub);
        }
      }
    })
  );

  if (validSubs.length !== subs.length) {
    writeJson(PUSH_SUBS_FILE, validSubs);
  }
  return { sent, total: subs.length, failed };
}

function validateWebhookUrl(rawInput: unknown): string {
  const raw = String(rawInput || '').trim();
  if (!raw) return '';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Webhook URL must be a valid HTTP or HTTPS URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Webhook URL must use http:// or https://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === '169.254.169.254' ||
    host.startsWith('169.254.') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    throw new Error('Webhook URL cannot target cloud metadata endpoints.');
  }
  return parsed.toString();
}

async function sendWebhookNotification(
  payload: {
    status: 'done' | 'failed' | 'test';
    title: string;
    url?: string;
    engine?: string;
    file?: string | null;
    message?: string;
  },
  overrideUrl?: string
): Promise<{ sent: boolean; error?: string }> {
  const settings = readJson<any>(SETTINGS_FILE, {});
  const targetRaw = overrideUrl ?? settings?.webhook_url;
  if (!targetRaw || !String(targetRaw).trim()) {
    return { sent: false };
  }

  let targetUrl: string;
  try {
    targetUrl = validateWebhookUrl(targetRaw);
  } catch (err: any) {
    return { sent: false, error: err?.message || 'Invalid webhook URL' };
  }

  const host = new URL(targetUrl).hostname.toLowerCase();
  const isDiscord = host === 'discord.com' || host.endsWith('.discord.com') || host === 'discordapp.com';
  const isSlack = host === 'hooks.slack.com' || host.endsWith('.slack.com');

  const statusText =
    payload.status === 'done'
      ? 'Download Complete'
      : payload.status === 'failed'
      ? 'Download Failed'
      : 'Webhook Test';
  const summaryLine = payload.message || `${statusText}: ${payload.title}${payload.engine ? ` (${payload.engine})` : ''}`;

  let body: Record<string, any>;
  if (isDiscord) {
    body = {
      content: summaryLine,
      embeds: [
        {
          title: statusText,
          description: payload.title,
          color: payload.status === 'failed' ? 0xdc2626 : payload.status === 'done' ? 0x16a34a : 0x5b7cfa,
          fields: [
            ...(payload.engine ? [{ name: 'Engine', value: payload.engine, inline: true }] : []),
            ...(payload.url ? [{ name: 'Source', value: payload.url.slice(0, 200), inline: false }] : []),
            ...(payload.file ? [{ name: 'Saved File', value: path.basename(payload.file), inline: true }] : []),
          ],
          timestamp: new Date().toISOString(),
        },
      ],
    };
  } else if (isSlack) {
    body = {
      text: `${summaryLine}${payload.url ? `\n${payload.url}` : ''}`,
    };
  } else {
    body = {
      app: 'MediaGrabber',
      event: payload.status === 'done' ? 'job.completed' : payload.status === 'failed' ? 'job.failed' : 'webhook.test',
      status: payload.status,
      title: payload.title,
      url: payload.url || null,
      engine: payload.engine || null,
      file: payload.file || null,
      message: summaryLine,
      timestamp: new Date().toISOString(),
    };
  }

  try {
    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'MediaGrabber/2.0',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(7000),
    });
    if (!resp.ok) {
      return { sent: false, error: `Webhook returned HTTP ${resp.status}` };
    }
    return { sent: true };
  } catch (err: any) {
    return { sent: false, error: err?.message || 'Webhook delivery failed' };
  }
}

function signDownloadToken(resolvedPath: string, expMs: number): string {
  return crypto
    .createHmac('sha256', FILE_SIGN_SECRET)
    .update(`${expMs}:${resolvedPath}`)
    .digest('hex');
}

function verifyDownloadToken(resolvedPath: string, expMs: number, sig: string): boolean {
  if (!sig || !/^[a-f0-9]{64}$/i.test(sig)) return false;
  if (!Number.isFinite(expMs) || Date.now() > expMs) return false;
  const expected = signDownloadToken(resolvedPath, expMs);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(sig.toLowerCase(), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

interface YoutubeFeedChannel {
  channelId: string;
  title: string;
  addedAt: string;
  auto_download?: boolean;
  auto_mode?: 'video' | 'audio';
  // Library tag and drive for this channel's downloads (default: from auto_mode).
  tag?: LibraryTag;
  drive?: string;
  auto_since?: string;
  last_checked_at?: string;
  // Filters: hidden from the feed and never auto-grabbed.
  skip_shorts?: boolean;
  skip_lyric?: boolean;
  // Comma-separated words or phrases; a title containing any of them is skipped.
  skip_words?: string;
  // Comma-separated; when set, only titles containing at least one of them are kept.
  only_words?: string;
  // Rolling deletion: keep only the newest N downloaded videos (unset = keep all).
  keep_latest?: number;
}

interface YoutubeFeedVideo {
  videoId: string;
  channelId: string;
  channelTitle: string;
  title: string;
  url: string;
  published: string;
  thumbnail: string;
  isShort?: boolean;
}

// Why a channel's filters skip this video, or '' when it is kept.
function youtubeFeedSkipReason(ch: YoutubeFeedChannel | undefined, v: YoutubeFeedVideo): string {
  if (!ch) return '';
  if (ch.skip_shorts && v.isShort) return 'short';
  const title = String(v.title || '').toLowerCase();
  if (ch.skip_lyric && /\blyrics?\b/.test(title)) return 'lyric video';
  const list = (raw?: string) =>
    String(raw || '')
      .split(',')
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean);
  const only = list(ch.only_words);
  if (only.length > 0 && !only.some((w) => title.includes(w))) return 'not a match';
  const hit = list(ch.skip_words).find((w) => title.includes(w));
  return hit ? `"${hit}"` : '';
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'");
}

function parseYoutubeAtomFeed(xml: string, fallbackChannelId: string): {
  channelTitle: string;
  videos: YoutubeFeedVideo[];
} {
  const topTitleMatch = xml.match(/<feed[^>]*>[\s\S]*?<title>([\s\S]*?)<\/title>/i);
  const channelTitle = topTitleMatch ? decodeXmlEntities(topTitleMatch[1].trim()) : fallbackChannelId;
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) || [];
  const videos: YoutubeFeedVideo[] = [];

  for (const entry of entries) {
    const vidMatch = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i);
    const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/i);
    const pubMatch = entry.match(/<published>([^<]+)<\/published>/i);
    const videoId = vidMatch ? vidMatch[1].trim() : '';
    if (!videoId || !/^[a-zA-Z0-9_-]{6,}$/.test(videoId)) continue;
    videos.push({
      videoId,
      channelId: fallbackChannelId,
      channelTitle,
      title: titleMatch ? decodeXmlEntities(titleMatch[1].trim()) : `YouTube Video ${videoId}`,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      published: pubMatch ? pubMatch[1].trim() : new Date().toISOString(),
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      isShort: /<link[^>]+href="[^"]*\/shorts\//i.test(entry),
    });
  }
  return { channelTitle, videos };
}

async function resolveYoutubeChannelId(rawInput: string): Promise<string> {
  const input = rawInput.trim();
  if (/^UC[a-zA-Z0-9_-]{20,}$/.test(input)) {
    return input;
  }

  // Handle plain @handle
  let targetUrl = '';
  if (/^@[a-zA-Z0-9._-]{2,}$/.test(input)) {
    targetUrl = `https://www.youtube.com/${input}`;
  } else {
    let parsed: URL;
    try {
      parsed = new URL(input.startsWith('http') ? input : `https://${input}`);
    } catch {
      throw new Error('Enter a valid YouTube channel URL, @handle, or UC... channel ID.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Only HTTP/HTTPS YouTube URLs are supported.');
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'youtube.com' && host !== 'www.youtube.com' && host !== 'm.youtube.com') {
      throw new Error('Only youtube.com channel URLs, @handles, or UC... channel IDs are allowed.');
    }

    const qChannel = parsed.searchParams.get('channel_id') || '';
    if (/^UC[a-zA-Z0-9_-]{20,}$/.test(qChannel)) {
      return qChannel;
    }
    const pathChannelMatch = parsed.pathname.match(/^\/channel\/(UC[a-zA-Z0-9_-]{20,})/);
    if (pathChannelMatch) {
      return pathChannelMatch[1];
    }
    targetUrl = `https://www.youtube.com${parsed.pathname}`;
  }

  const pageRes = await fetch(targetUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MediaGrabber/2.0)',
      Accept: 'text/html',
    },
    signal: AbortSignal.timeout(7000),
  });
  if (!pageRes.ok) {
    throw new Error(`Unable to look up YouTube channel (HTTP ${pageRes.status}).`);
  }
  const html = await pageRes.text();
  // Use the page's own channel ID. A plain "channelId" can belong to another channel
  // shown on the page (featured channels, collaborations, recommendations), so it is
  // only a last resort.
  const idMatch =
    html.match(/<link[^>]+rel="canonical"[^>]+href="https:\/\/www\.youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{20,})"/i) ||
    html.match(/"externalId":"(UC[a-zA-Z0-9_-]{20,})"/) ||
    html.match(/<meta[^>]+itemprop="(?:identifier|channelId)"[^>]+content="(UC[a-zA-Z0-9_-]{20,})"/i) ||
    html.match(/"browseId":"(UC[a-zA-Z0-9_-]{20,})"/) ||
    html.match(/"channelId":"(UC[a-zA-Z0-9_-]{20,})"/);
  if (!idMatch) {
    throw new Error('Could not find a YouTube channel ID (UC...) for that handle or URL.');
  }
  return idMatch[1];
}

async function fetchYoutubeChannelFeed(channelId: string): Promise<{
  channelTitle: string;
  videos: YoutubeFeedVideo[];
}> {
  if (!/^UC[a-zA-Z0-9_-]{20,}$/.test(channelId)) {
    throw new Error('Invalid YouTube channel ID format.');
  }
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  const res = await fetch(feedUrl, {
    headers: { 'User-Agent': 'MediaGrabber/2.0' },
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) {
    throw new Error(`YouTube RSS feed returned HTTP ${res.status}`);
  }
  const xml = await res.text();
  return parseYoutubeAtomFeed(xml, channelId);
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

async function resolveRemoteMetadata(url: string, engine: string): Promise<{ title: string; uploader: string; thumbnail: string }> {
  let fallbackThumb = DEFAULT_YT_THUMB;
  if (engine === 'SPOTIFY' || engine === 'YT MUSIC') fallbackThumb = DEFAULT_MUSIC_THUMB;
  if (engine === 'GALLERY') fallbackThumb = DEFAULT_GALLERY_THUMB;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    if (engine === 'YOUTUBE' || engine === 'YT MUSIC') {
      const oembed = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
        { signal: controller.signal }
      );
      clearTimeout(timer);
      if (oembed.ok) {
        const data = (await oembed.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
        return {
          title: data.title || 'YouTube Media',
          uploader: data.author_name || 'YouTube Creator',
          thumbnail: data.thumbnail_url || fallbackThumb,
        };
      }
    } else if (engine === 'SPOTIFY') {
      const oembed = await fetch(
        `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`,
        { signal: controller.signal }
      );
      clearTimeout(timer);
      if (oembed.ok) {
        const data = (await oembed.json()) as { title?: string; thumbnail_url?: string };
        return {
          title: data.title || 'Spotify Track',
          uploader: 'Spotify Artist',
          thumbnail: data.thumbnail_url || fallbackThumb,
        };
      }
    }
    clearTimeout(timer);
  } catch {
    // Fallback cleanly below
  }

  try {
    const parsed = new URL(url);
    const slug = parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname;
    const cleanTitle = decodeURIComponent(slug).replace(/[-_]+/g, ' ').slice(0, 60) || 'Captured Media';
    return {
      title: cleanTitle,
      uploader: parsed.hostname.replace(/^www\./, ''),
      thumbnail: fallbackThumb,
    };
  } catch {
    return {
      title: 'Captured Media',
      uploader: 'MediaGrabber',
      thumbnail: fallbackThumb,
    };
  }
}

interface JobOptions {
  embed_subtitles?: boolean;
  sponsorblock?: boolean;
  playlist_mode?: 'single' | 'playlist';
}

interface JobRecord {
  job_id: string;
  url: string;
  title?: string;
  uploader?: string;
  mode: 'video' | 'audio';
  // Library tag (movies, tv, music...) and drive; decide the destination folder.
  tag?: LibraryTag;
  drive?: string;
  options?: JobOptions;
  engine: 'YOUTUBE' | 'YT MUSIC' | 'SPOTIFY' | 'GALLERY';
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  progress: number;
  file: string | null;
  thumbnail: string | null;
  output_dir: string | null;
  log: string[];
  created_at: string;
  started_at?: string;
}

async function startServer() {
  await seedWorkspace();

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
  });

  // In-memory state
  const queue = new Map<string, JobRecord>();
  const activeProcesses = new Map<string, ChildProcess>();
  const cancelledJobs = new Set<string>();
  const jobLogSubscribers = new Map<string, Set<(event: string, payload: unknown) => void>>();
  // ---- Sign-in sessions ----
  // Each browser gets its own session cookie. Sessions are saved to disk, so a refresh, a
  // server restart or an update keeps you signed in, and signing out on one device doesn't
  // sign out the others. Only a hash of each session token is stored.
  const SESSION_COOKIE = 'mg_session';
  const SESSION_DAYS = 90;
  type SessionRecord = { hash: string; user_id: string; created_at: string; expires_at: number; last_seen: number };
  let sessionStore: SessionRecord[] = readJson<SessionRecord[]>(SESSIONS_FILE, []).filter(
    (r) => r && typeof r.hash === 'string' && r.expires_at > Date.now()
  );
  const saveSessions = () => writeJson(SESSIONS_FILE, sessionStore);
  const hashSessionToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

  function readSessionCookie(req: express.Request): string {
    const header = String(req.headers.cookie || '');
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0 && part.slice(0, eq).trim() === SESSION_COOKIE) {
        return decodeURIComponent(part.slice(eq + 1).trim());
      }
    }
    return '';
  }

  function sessionCookieAttrs(req: express.Request, maxAgeSec: number): string {
    const secure = req.secure || String(req.headers['x-forwarded-proto'] || '').startsWith('https');
    return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
  }

  function sessionUserId(req: express.Request): string | null {
    const cached = (req as any).mgSessionUserId;
    if (cached !== undefined) return cached;
    let userId: string | null = null;
    const token = readSessionCookie(req);
    if (token) {
      const hash = hashSessionToken(token);
      const rec = sessionStore.find((r) => r.hash === hash);
      if (rec && rec.expires_at > Date.now()) {
        userId = rec.user_id;
        // Sliding expiry: using the app keeps you signed in. Saved at most once an hour.
        if (Date.now() - rec.last_seen > 60 * 60_000) {
          rec.last_seen = Date.now();
          rec.expires_at = Date.now() + SESSION_DAYS * 86_400_000;
          saveSessions();
        }
      }
    }
    (req as any).mgSessionUserId = userId;
    return userId;
  }

  function startSession(req: express.Request, res: express.Response, userId: string) {
    const old = readSessionCookie(req);
    if (old) sessionStore = sessionStore.filter((r) => r.hash !== hashSessionToken(old));
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    sessionStore = sessionStore.filter((r) => r.expires_at > now);
    sessionStore.push({
      hash: hashSessionToken(token),
      user_id: userId,
      created_at: new Date(now).toISOString(),
      expires_at: now + SESSION_DAYS * 86_400_000,
      last_seen: now,
    });
    saveSessions();
    res.append('Set-Cookie', `${SESSION_COOKIE}=${token}; ${sessionCookieAttrs(req, SESSION_DAYS * 86_400)}`);
    (req as any).mgSessionUserId = userId;
  }

  function endSession(req: express.Request, res: express.Response) {
    const token = readSessionCookie(req);
    if (token) {
      sessionStore = sessionStore.filter((r) => r.hash !== hashSessionToken(token));
      saveSessions();
    }
    res.append('Set-Cookie', `${SESSION_COOKIE}=; ${sessionCookieAttrs(req, 0)}`);
    (req as any).mgSessionUserId = null;
  }

  function endUserSessions(userId: string) {
    const before = sessionStore.length;
    sessionStore = sessionStore.filter((r) => r.user_id !== userId);
    if (sessionStore.length !== before) saveSessions();
  }
  let radioDbPath = '/var/lib/navidrome/navidrome.db';

  function broadcastJobEvent(jobId: string, event: string, payload: unknown) {
    const subs = jobLogSubscribers.get(jobId);
    if (!subs || subs.size === 0) return;
    for (const cb of subs) {
      try {
        cb(event, payload);
      } catch {
        // ignore broken SSE sink
      }
    }
  }

  function appendJobLog(job: JobRecord, line: string) {
    job.log.push(line);
    while (job.log.length > 500) job.log.shift();
    broadcastJobEvent(job.job_id, 'line', {
      line,
      progress: job.progress,
      status: job.status,
      engine: job.engine,
      title: job.title,
      uploader: job.uploader,
    });
  }

  function notifyJobStatus(job: JobRecord) {
    broadcastJobEvent(job.job_id, 'status', {
      status: job.status,
      progress: job.progress,
      file: job.file,
      title: job.title,
      engine: job.engine,
      thumbnail: job.thumbnail,
    });
  }

  const reorgState = {
    status: 'idle' as 'idle' | 'running' | 'done',
    logs: [] as string[],
  };

  function persistQueue() {
    try {
      const list = Array.from(queue.values())
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .slice(0, 200)
        .map((j) => ({
          ...j,
          log: Array.isArray(j.log) ? j.log.slice(-200) : [],
        }));
      writeJson(QUEUE_FILE, list);
    } catch {
      // ignore persistence write error
    }
  }

  function getMaxConcurrentDownloads(): number {
    const settings = readJson<any>(SETTINGS_FILE, {});
    const val = Number(settings?.max_concurrent_downloads ?? 2);
    return Number.isFinite(val) ? Math.max(1, Math.min(8, Math.round(val))) : 2;
  }

  const dispatchingJobIds = new Set<string>();

  function scheduleQueueWorker() {
    const maxConcurrent = getMaxConcurrentDownloads();
    let activeCount = 0;
    const pending: JobRecord[] = [];

    for (const job of queue.values()) {
      if (job.status === 'running' || dispatchingJobIds.has(job.job_id)) {
        activeCount++;
      } else if (job.status === 'queued') {
        pending.push(job);
      }
    }

    if (activeCount >= maxConcurrent || pending.length === 0) return;

    pending.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    const slots = maxConcurrent - activeCount;
    for (const nextJob of pending.slice(0, slots)) {
      dispatchingJobIds.add(nextJob.job_id);
      void processJob(nextJob.job_id);
    }
  }

  if (fs.existsSync(QUEUE_FILE)) {
    const saved = readJson<JobRecord[]>(QUEUE_FILE, []);
    if (Array.isArray(saved)) {
      for (const item of saved) {
        if (!item || typeof item.job_id !== 'string' || typeof item.url !== 'string') continue;
        const recovered: JobRecord = {
          ...item,
          log: Array.isArray(item.log) ? item.log : [],
        };
        if (recovered.status === 'running') {
          recovered.status = 'queued';
          recovered.progress = 0;
          recovered.started_at = undefined;
          recovered.log.push('[mediagrabber] Interrupted by server restart — re-queued automatically.');
        }
        queue.set(recovered.job_id, recovered);
      }
    }
  } else {
    persistQueue();
  }

  function getActiveUser(req: express.Request) {
    const userId = sessionUserId(req);
    if (!userId) return null;
    const users = readJson<any[]>(USERS_FILE, []);
    return users.find((u) => u.id === userId) || null;
  }

  function sanitizeUser(u: any) {
    if (!u) return null;
    const { password_hash, totp_secret, ...safe } = u;
    return safe;
  }

  function appendArchiveEntry(engine: string, url: string) {
    let existing = '';
    if (fs.existsSync(ARCHIVE_FILE)) {
      existing = fs.readFileSync(ARCHIVE_FILE, 'utf-8');
    }
    let id = url;
    try {
      const parsed = new URL(url);
      id = parsed.searchParams.get('v') || parsed.pathname.split('/').filter(Boolean).pop() || url;
    } catch {
      // keep url
    }
    const line = `${engine.toLowerCase().replace(/\s+/g, '')} ${id}`;
    if (!existing.includes(line)) {
      fs.appendFileSync(ARCHIVE_FILE, `${line}\n`);
    }
  }

  function removeFromArchive(urlOrId: string) {
    if (!fs.existsSync(ARCHIVE_FILE)) return;
    const lines = fs.readFileSync(ARCHIVE_FILE, 'utf-8').split('\n').filter(Boolean);
    let idMatch = urlOrId;
    try {
      const parsed = new URL(urlOrId);
      idMatch = parsed.searchParams.get('v') || parsed.pathname.split('/').filter(Boolean).pop() || urlOrId;
    } catch {
      // ignore
    }
    const filtered = lines.filter(
      (line) => !line.toLowerCase().includes(urlOrId.toLowerCase()) && !line.toLowerCase().includes(idMatch.toLowerCase())
    );
    fs.writeFileSync(ARCHIVE_FILE, filtered.length ? filtered.join('\n') + '\n' : '');
  }

  async function triggerMediaRefresh(dirPath: string, settings: any) {
    const jfUrl = String(settings?.jellyfin_url || '').trim();
    const jfKey = String(settings?.jellyfin_api_key || '').trim();
    if (jfUrl && jfKey) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        await fetch(`${jfUrl.replace(/\/+$/, '')}/Library/Refresh?path=${encodeURIComponent(dirPath)}`, {
          method: 'POST',
          headers: { 'X-Emby-Token': jfKey },
          signal: controller.signal,
        });
        clearTimeout(timer);
      } catch {
        // ignore offline media server
      }
    }
    const plexUrl = String(settings?.plex_url || '').trim();
    const plexToken = String(settings?.plex_token || '').trim();
    const plexSection = String(settings?.plex_section_id || '').trim();
    if (plexUrl && plexToken && plexSection) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        await fetch(
          `${plexUrl.replace(/\/+$/, '')}/library/sections/${encodeURIComponent(plexSection)}/refresh?X-Plex-Token=${encodeURIComponent(plexToken)}`,
          { method: 'GET', signal: controller.signal }
        );
        clearTimeout(timer);
      } catch {
        // ignore
      }
    }
  }

  function runCommandStreaming(
    jobId: string,
    cmd: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    onLine: (line: string) => void
  ): Promise<number> {
    return new Promise((resolve) => {
      const child = spawn(cmd, args, { env });
      activeProcesses.set(jobId, child);
      let buffer = '';

      const handleChunk = (chunk: Buffer) => {
        buffer += chunk.toString('utf-8');
        const parts = buffer.split(/[\r\n]+/);
        buffer = parts.pop() || '';
        for (const raw of parts) {
          const line = raw.trim();
          if (line) onLine(line);
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);
      child.on('error', (err) => {
        onLine(`[mediagrabber] Process error: ${err.message}`);
        activeProcesses.delete(jobId);
        resolve(1);
      });
      child.on('close', (code) => {
        if (buffer.trim()) onLine(buffer.trim());
        activeProcesses.delete(jobId);
        resolve(typeof code === 'number' ? code : 1);
      });
    });
  }

  async function processJob(jobId: string) {
    const job = queue.get(jobId);
    if (!job) {
      dispatchingJobIds.delete(jobId);
      return;
    }
    try {
      job.status = 'running';
      job.started_at = new Date().toISOString();
      job.progress = 2;
      appendJobLog(job, `[mediagrabber] Job ${jobId.slice(0, 8)} started`);
      notifyJobStatus(job);
      persistQueue();

      const settings = readJson<any>(SETTINGS_FILE, {});
      const rateLimit = sanitizeRateLimitQuiet(settings.download_rate_limit);
      const ytTemplate = sanitizeNamingTemplateQuiet(settings.yt_naming_template, DEFAULT_YT_NAMING_TEMPLATE, true);
      const musicTemplate = sanitizeNamingTemplateQuiet(
        settings.music_naming_template === OLD_DEFAULT_MUSIC_NAMING_TEMPLATE ? '' : settings.music_naming_template,
        DEFAULT_MUSIC_NAMING_TEMPLATE,
        true
      );
      const galleryTemplate = sanitizeNamingTemplateQuiet(settings.gallery_naming_template, DEFAULT_GALLERY_NAMING_TEMPLATE, false);
      const folderStructure = settings.folder_structure === 'flat' ? 'flat' : 'default';

      const meta = await resolveRemoteMetadata(job.url, job.engine);
      job.title = meta.title;
      job.uploader = meta.uploader;
      job.thumbnail = meta.thumbnail;

      if (cancelledJobs.has(jobId)) {
        job.status = 'cancelled';
        appendJobLog(job, '[mediagrabber] Job cancelled by user.');
        notifyJobStatus(job);
        return;
      }

      const galleryDir = isSafeLibraryBasePath(settings.gallery_base_path) || GALLERY_DIR;
      // The job's tag (and drive) decide the library folder.
      let destination: { dir: string; drive: string; tag: LibraryTag };
      try {
        destination = resolveTagDestination(job.tag || defaultTagFor(job.mode, job.engine), job.drive, settings);
      } catch (err: any) {
        job.status = 'failed';
        appendJobLog(job, `[mediagrabber] ${err?.message || err}`);
        notifyJobStatus(job);
        return;
      }
      const ytDir = destination.dir;
      const musicDir = destination.dir;

      const grabCmd = resolveGrabCommand();
      const ytdlpBin = resolveExecutable('yt-dlp');
      const spotdlBin = resolveExecutable('spotdl');
      const gallerydlBin = resolveExecutable('gallery-dl');

      // Use real `grab` / `grab.ps1` wrapper when available on the host or workspace
      if (grabCmd) {
        let tempJobDir = job.output_dir || path.join(SYSTEM_TMP_GRAB_DIR, jobId);
        try {
          fs.mkdirSync(tempJobDir, { recursive: true });
          fs.accessSync(tempJobDir, fs.constants.W_OK);
        } catch (err: any) {
          appendJobLog(job, `[mediagrabber] Failed to initialize ${tempJobDir}: ${err?.message || err}`);
          tempJobDir = path.join(TMP_DIR, jobId);
          fs.mkdirSync(tempJobDir, { recursive: true });
        }
        job.output_dir = tempJobDir;

        let extraYt = String(settings.ytdlp_extra || '').trim();
        if (job.mode !== 'audio' && !extraYt.includes('-S vcodec:') && !extraYt.includes('--format-sort')) {
          extraYt = `${extraYt} -S vcodec:h264,res,br`.trim();
        }

        const env = buildToolEnv({
          MEDIAGRABBER_JOB_ID: jobId,
          GRAB_OUTPUT_DIR: tempJobDir,
          GRAB_YT_DIR: ytDir,
          GRAB_MUSIC_DIR: musicDir,
          GRAB_GALLERY_DIR: galleryDir,
          GRAB_TAG: destination.tag,
          GRAB_LAYOUT: libraryTagLayout(destination.tag),
          GRAB_COOKIES_YOUTUBE: String(settings.cookies_youtube_path || ''),
          GRAB_COOKIES_GALLERY: String(settings.cookies_gallery_path || ''),
          GRAB_VIDEO_RES: String(settings.video_res || '1080'),
          GRAB_AUDIO_FORMAT: String(settings.audio_format || 'mp3'),
          GRAB_AUDIO_BITRATE: String(settings.audio_bitrate || '320k'),
          GRAB_CONTAINER: String(settings.container || 'mp4'),
          GRAB_GENERATE_LRC: settings.generate_lrc ? 'true' : 'false',
          GRAB_AUDIO_ONLY: job.mode === 'audio' ? 'true' : 'false',
          GRAB_EMBED_SUBS: job.options?.embed_subtitles ? 'true' : 'false',
          GRAB_SPONSORBLOCK: job.options?.sponsorblock ? 'true' : 'false',
          GRAB_PLAYLIST: job.options?.playlist_mode === 'playlist' ? 'true' : 'false',
          GRAB_FOLDER_STRUCTURE: folderStructure,
          GRAB_YT_TEMPLATE: ytTemplate,
          GRAB_MUSIC_TEMPLATE: musicTemplate,
          GRAB_GALLERY_TEMPLATE: galleryTemplate,
          ...(rateLimit ? { GRAB_RATE_LIMIT: rateLimit } : {}),
          ...(extraYt ? { GRAB_EXTRA_YT: extraYt } : {}),
          ...(settings.spotdl_extra ? { GRAB_EXTRA_SPOTIFY: String(settings.spotdl_extra) } : {}),
          ...(settings.gallerydl_extra ? { GRAB_EXTRA_GALLERY: String(settings.gallerydl_extra) } : {}),
        });

        const launchArgs = [...grabCmd.prefixArgs, job.url];
        appendJobLog(job, `[mediagrabber] Launching ${grabCmd.scriptPath} (${destination.tag} on ${destination.drive}: ${destination.dir}, ${job.mode}${rateLimit ? `, limit ${rateLimit}` : ''})`);
        let lastProgress = 2;
        let detectedEngine: string = job.engine;
        let galleryDownloadStarted = false;

        let exitCode = await runCommandStreaming(jobId, grabCmd.bin, launchArgs, env, (line) => {
        if (line.includes('Engine → SPOTIFY')) {
          detectedEngine = 'SPOTIFY';
          job.engine = 'SPOTIFY';
        } else if (line.includes('Engine → YT MUSIC')) {
          detectedEngine = 'YT MUSIC';
          job.engine = 'YT MUSIC';
        } else if (line.includes('Engine → GALLERY')) {
          detectedEngine = 'GALLERY';
          job.engine = 'GALLERY';
        } else if (line.includes('Engine → YOUTUBE')) {
          detectedEngine = 'YOUTUBE';
          job.engine = 'YOUTUBE';
        }

        if (line.includes('[download]') && line.includes('%')) {
          const m = line.match(/(\d{1,3}(?:\.\d+)?)%/);
          if (m) {
            const val = parseFloat(m[1]);
            if (!Number.isNaN(val) && val >= lastProgress) {
              lastProgress = Math.min(99, val);
              job.progress = lastProgress;
            }
          }
        }
        if (line.includes('PROGRESS:')) {
          const m = line.match(/PROGRESS:\s*(\d+)\/(\d+)\s*(?:\((\d+)%\))?/);
          if (m) {
            const downloaded = parseInt(m[1], 10);
            const total = parseInt(m[2], 10);
            const pct = m[3] ? parseInt(m[3], 10) : total > 0 ? Math.round((downloaded / total) * 100) : 0;
            if (pct >= lastProgress) {
              lastProgress = Math.min(99, pct);
              job.progress = lastProgress;
            }
          }
        }
        if (detectedEngine === 'GALLERY' && line.includes('Downloading') && !galleryDownloadStarted) {
          galleryDownloadStarted = true;
          lastProgress = Math.max(lastProgress, 50);
          job.progress = lastProgress;
        }
        if (line.includes('FINAL_FILE:')) {
          job.file = line.split('FINAL_FILE:', 2)[1].trim();
        }
        if (line.includes('FINAL_THUMB:')) {
          const rawThumb = line.split('FINAL_THUMB:', 2)[1].trim();
          job.thumbnail = toClientThumbUrl(rawThumb) || job.thumbnail;
        }
        appendJobLog(job, line);
      });

      if (cancelledJobs.has(jobId)) {
        job.status = 'cancelled';
        appendJobLog(job, '[mediagrabber] Job cancelled by user.');
        notifyJobStatus(job);
        return;
      }

      if (!job.file && fs.existsSync(tempJobDir)) {
        const found = walkFiles(tempJobDir)
          .filter((f) => MEDIA_EXTS.has(path.extname(f).toLowerCase()))
          .sort((a, b) => fs.statSync(b).ctimeMs - fs.statSync(a).ctimeMs);
        if (found.length > 0) {
          job.file = found[0];
        }
      }

      if (job.file) {
        const infoFile = job.file.replace(/\.[^.]+$/, '.info.json');
        if (fs.existsSync(infoFile)) {
          const info = readJson<any>(infoFile, {});
          if (info.title) job.title = info.title;
          if (info.uploader || info.artist) job.uploader = info.uploader || info.artist;
        } else {
          job.title = path.basename(job.file, path.extname(job.file));
        }
      }

      // A file that never left the temp folder was not saved to the library.
      // Report it as a failure instead of a false "done".
      const isUnderDir = (file: string, dir: string) => {
        const rel = path.relative(path.resolve(dir), path.resolve(file));
        return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
      };
      if (job.file && [tempJobDir, SYSTEM_TMP_GRAB_DIR, TMP_DIR].some((d) => isUnderDir(job.file!, d))) {
        appendJobLog(job, `[mediagrabber] File was downloaded but not moved to your library; it is still in ${path.dirname(job.file)}`);
        job.file = null;
        if (exitCode === 0) exitCode = 1;
      }

      const localThumb = scanForLocalThumbnail(job.file, tempJobDir);
      if (localThumb) {
        job.thumbnail = toClientThumbUrl(localThumb) || job.thumbnail;
      }

      if (job.file || exitCode === 0) {
        job.status = 'done';
        job.progress = 100;
        setTimeout(() => runRollingDeletions(), 5000);
        if (detectedEngine === 'SPOTIFY') {
          appendArchiveEntry('spotify', job.url);
        } else if (detectedEngine === 'GALLERY') {
          if (job.url.includes('instagram.com')) appendArchiveEntry('instagram', job.url);
          else if (job.url.includes('tiktok.com')) appendArchiveEntry('tiktok', job.url);
        }
        if (job.file) {
          void triggerMediaRefresh(path.dirname(job.file), settings);
        }
        const history = readJson<any[]>(HISTORY_FILE, []);
        history.unshift({
          id: `hist-${Date.now()}-${jobId.slice(0, 4)}`,
          url: job.url,
          title: job.title || path.basename(job.file || job.url),
          thumbnail: job.thumbnail,
          timestamp: new Date().toISOString(),
          source: engineToHistorySource(job.engine, job.url),
          file: job.file,
        });
        writeJson(HISTORY_FILE, history.slice(0, 200));
        appendJobLog(job, '[mediagrabber] Completed successfully.');
        notifyJobStatus(job);
        void sendPushNotification({
          title: 'Download Complete',
          body: `${job.title || job.url} finished (${job.engine}).`,
          tag: `job-${job.job_id}`,
          url: '/',
        });
        void sendWebhookNotification({
          status: 'done',
          title: job.title || job.url,
          url: job.url,
          engine: job.engine,
          file: job.file,
        });
      } else {
        job.status = 'failed';
        job.progress = 0;
        appendJobLog(job, `[mediagrabber] Download failed (exit code ${exitCode}).`);
        notifyJobStatus(job);
        void sendPushNotification({
          title: 'Download Failed',
          body: `${job.title || job.url} failed (${job.engine}).`,
          tag: `job-${job.job_id}`,
          url: '/',
        });
        void sendWebhookNotification({
          status: 'failed',
          title: job.title || job.url,
          url: job.url,
          engine: job.engine,
        });
      }
      return;
    }

    // Fallback: direct yt-dlp / spotdl / gallery-dl execution if `grab` wrapper is absent
    const directTool =
      job.engine === 'SPOTIFY' ? spotdlBin : job.engine === 'GALLERY' ? gallerydlBin || ytdlpBin : ytdlpBin;

    if (directTool) {
      const targetRoot = job.engine === 'GALLERY' ? resolveJobBaseDir(job.engine, settings) : destination.dir;
      const safeUploader = sanitizeSegment(meta.uploader, 'Unknown');
      const year = String(new Date().getFullYear());
      const outDir = folderStructure === 'flat' ? targetRoot : path.join(targetRoot, safeUploader, year);
      fs.mkdirSync(outDir, { recursive: true });
      job.output_dir = outDir;

      const args: string[] = [];
      const toolName = path.basename(directTool);
      if (toolName.includes('yt-dlp')) {
        const isAudio = job.mode === 'audio' || job.engine === 'YT MUSIC';
        args.push('--newline', '--write-info-json', '--write-thumbnail', '--download-archive', ARCHIVE_FILE);
        if (rateLimit) {
          args.push('--limit-rate', rateLimit);
        }
        args.push('--sleep-requests', '1');
        if (job.options?.playlist_mode === 'playlist') {
          args.push('--yes-playlist', '--sleep-interval', '5', '--max-sleep-interval', '15');
        } else {
          args.push('--no-playlist');
        }
        if (job.options?.embed_subtitles && !isAudio) {
          args.push('--write-subs', '--write-auto-subs', '--embed-subs', '--sub-langs', 'en.*,en');
        }
        if (job.options?.sponsorblock) {
          args.push('--sponsorblock-remove', 'sponsor');
        }
        if (settings.cookies_youtube_path && fs.existsSync(String(settings.cookies_youtube_path))) {
          args.push('--cookies', String(settings.cookies_youtube_path));
        }
        if (isAudio) {
          args.push('-x', '--audio-format', String(settings.audio_format || 'mp3'), '--audio-quality', String(settings.audio_bitrate || '320k'));
        } else {
          const resNum = String(settings.video_res || '1080');
          const container = String(settings.container || 'mp4');
          args.push('-f', `bestvideo[height<=${resNum}]+bestaudio/best[height<=${resNum}]/best`, '--merge-output-format', container);
        }
        const ytRel = ytTemplate.replace(/^[/\\]+/, '');
        const hasSubdirs = /[/\\]/.test(ytRel);
        const directOutBase = hasSubdirs ? targetRoot : outDir;
        args.push('-o', path.join(directOutBase, ytRel), job.url);
      } else if (toolName.includes('spotdl')) {
        // spotdl calls the extension {output-ext}; a plain {ext} would end up in the file name.
        args.push(job.url, '--output', path.join(targetRoot, musicTemplate.replace(/\{ext\}/g, '{output-ext}')));
      } else {
        args.push('-D', outDir, '--filename', galleryTemplate);
        if (rateLimit) args.push('--limit-rate', rateLimit);
        args.push(job.url);
      }

      appendJobLog(job, `[mediagrabber] Launching direct ${toolName}...`);
      const beforeSet = new Set(walkFiles(targetRoot));
      const exitCode = await runCommandStreaming(jobId, directTool, args, buildToolEnv(), (line) => {
        const m = line.match(/(\d{1,3}(?:\.\d+)?)%/);
        if (m && line.includes('[download]')) {
          job.progress = Math.min(99, parseFloat(m[1]));
        }
        appendJobLog(job, line);
      });

      if (cancelledJobs.has(jobId)) {
        job.status = 'cancelled';
        appendJobLog(job, '[mediagrabber] Job cancelled by user.');
        notifyJobStatus(job);
        return;
      }

      const afterFiles = walkFiles(targetRoot).filter(
        (f) => !beforeSet.has(f) && MEDIA_EXTS.has(path.extname(f).toLowerCase())
      );
      if (afterFiles.length > 0) {
        job.file = afterFiles[0];
        job.title = path.basename(job.file, path.extname(job.file));
      }

      const localThumb = scanForLocalThumbnail(job.file, outDir);
      if (localThumb) job.thumbnail = toClientThumbUrl(localThumb) || job.thumbnail;

      if (job.file || exitCode === 0) {
        job.status = 'done';
        job.progress = 100;
        setTimeout(() => runRollingDeletions(), 5000);
        if (job.file) void triggerMediaRefresh(path.dirname(job.file), settings);
        const history = readJson<any[]>(HISTORY_FILE, []);
        history.unshift({
          id: `hist-${Date.now()}-${jobId.slice(0, 4)}`,
          url: job.url,
          title: job.title || job.url,
          thumbnail: job.thumbnail,
          timestamp: new Date().toISOString(),
          source: engineToHistorySource(job.engine, job.url),
          file: job.file,
        });
        writeJson(HISTORY_FILE, history.slice(0, 200));
        appendJobLog(job, '[mediagrabber] Completed successfully.');
        notifyJobStatus(job);
        void sendPushNotification({
          title: 'Download Complete',
          body: `${job.title || job.url} finished (${job.engine}).`,
          tag: `job-${job.job_id}`,
          url: '/',
        });
        void sendWebhookNotification({
          status: 'done',
          title: job.title || job.url,
          url: job.url,
          engine: job.engine,
          file: job.file,
        });
      } else {
        job.status = 'failed';
        job.progress = 0;
        appendJobLog(job, `[mediagrabber] ${toolName} failed (exit code ${exitCode}).`);
        notifyJobStatus(job);
        void sendPushNotification({
          title: 'Download Failed',
          body: `${job.title || job.url} failed (${job.engine}).`,
          tag: `job-${job.job_id}`,
          url: '/',
        });
        void sendWebhookNotification({
          status: 'failed',
          title: job.title || job.url,
          url: job.url,
          engine: job.engine,
        });
      }
      return;
    }

      job.status = 'failed';
      job.progress = 0;
      appendJobLog(job, '[mediagrabber] ERROR: No grab script or downloading binary found.');
      appendJobLog(job, '[mediagrabber] Ensure /usr/local/bin/grab or yt-dlp is installed and in PATH.');
      notifyJobStatus(job);
      void sendPushNotification({
        title: 'Download Failed',
        body: `${job.title || job.url} failed: no download binary found.`,
        tag: `job-${job.job_id}`,
        url: '/',
      });
      void sendWebhookNotification({
        status: 'failed',
        title: job.title || job.url,
        url: job.url,
        engine: job.engine,
        message: `Download Failed: ${job.title || job.url} (no download binary found)`,
      });
    } catch (err: any) {
      job.status = 'failed';
      job.progress = 0;
      appendJobLog(job, `[mediagrabber] Unexpected job error: ${err?.message || String(err)}`);
      notifyJobStatus(job);
      void sendPushNotification({
        title: 'Download Failed',
        body: `${job.title || job.url} encountered an unexpected error.`,
        tag: `job-${job.job_id}`,
        url: '/',
      });
      void sendWebhookNotification({
        status: 'failed',
        title: job.title || job.url,
        url: job.url,
        engine: job.engine,
        message: `Download Failed: ${job.title || job.url} (${err?.message || 'unexpected error'})`,
      });
    } finally {
      dispatchingJobIds.delete(jobId);
      persistQueue();
      scheduleQueueWorker();
    }
  }

  function runStaleJobCleanup(): number {
    const settings = readJson<any>(SETTINGS_FILE, {});
    const timeoutMins = Math.max(5, Math.min(1440, Number(settings?.stale_timeout_minutes || 120) || 120));
    const cutoffMs = Date.now() - timeoutMins * 60_000;
    let cleaned = 0;

    for (const job of queue.values()) {
      if (job.status !== 'running') continue;
      const startedMs = new Date(job.started_at || job.created_at).getTime();
      if (!Number.isFinite(startedMs) || startedMs > cutoffMs) continue;

      const proc = activeProcesses.get(job.job_id);
      if (proc) {
        killChildProcessTree(proc);
        activeProcesses.delete(job.job_id);
      }

      job.status = 'failed';
      job.progress = 0;
      appendJobLog(job, `[janitor] Marked failed after exceeding ${timeoutMins}m stale download timeout.`);
      notifyJobStatus(job);
      cleaned++;

      void sendPushNotification({
        title: 'Stale Download Cleaned Up',
        body: `${job.title || job.url} timed out after ${timeoutMins} minutes.`,
        tag: `job-${job.job_id}`,
        url: '/',
      });
      void sendWebhookNotification({
        status: 'failed',
        title: job.title || job.url,
        url: job.url,
        engine: job.engine,
        message: `Stale Download Timed Out (${timeoutMins}m): ${job.title || job.url}`,
      });
    }
    return cleaned;
  }

  setInterval(() => {
    runStaleJobCleanup();
  }, 60_000);

  // ---- Auth & Account Routes ----
  app.get('/api/me', (req, res) => {
    const user = getActiveUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    res.json(sanitizeUser(user));
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, password, totp_code } = req.body || {};
    const cleanUser = String(username || '').trim().toLowerCase();
    const users = readJson<any[]>(USERS_FILE, []);
    const user = users.find((u) => u.username.toLowerCase() === cleanUser);
    if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    if (user.totp_enabled) {
      const code = String(totp_code || '').trim();
      if (!/^\d{6}$/.test(code)) {
        return res.status(403).json({
          error: 'Enter your 6-digit 2FA verification code.',
          requires_2fa: true,
        });
      }
    }
    startSession(req, res, user.id);
    res.json({ success: true, user: sanitizeUser(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    endSession(req, res);
    res.json({ success: true });
  });

  app.post('/api/me/update', upload.single('avatar'), (req, res) => {
    if (!sessionUserId(req)) return res.status(401).json({ error: 'Not signed in' });
    const users = readJson<any[]>(USERS_FILE, []);
    const idx = users.findIndex((u) => u.id === sessionUserId(req));
    if (idx === -1) return res.status(404).json({ error: 'User not found' });

    const { display_name, email, theme, new_password } = req.body || {};
    if (typeof display_name === 'string' && display_name.trim()) users[idx].display_name = display_name.trim();
    if (typeof email === 'string') users[idx].email = email.trim();
    if (theme === 'dark' || theme === 'light') users[idx].theme = theme;

    if (typeof new_password === 'string' && new_password.length > 0) {
      if (new_password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters.' });
      }
      users[idx].password_hash = hashPassword(new_password);
    }

    if (req.file) {
      const ext = path.extname(req.file.originalname).toLowerCase() || '.png';
      const filename = `avatar_${users[idx].id}${ext}`;
      const dest = path.join(AVATARS_DIR, filename);
      fs.writeFileSync(dest, req.file.buffer);
      users[idx].avatar = `/api/avatars/${filename}?t=${Date.now()}`;
    }

    writeJson(USERS_FILE, users);
    res.json({ success: true, user: sanitizeUser(users[idx]) });
  });

  app.get('/api/avatars/:filename', (req, res) => {
    const file = path.basename(req.params.filename);
    const full = path.join(AVATARS_DIR, file);
    if (!fs.existsSync(full)) return res.status(404).end();
    res.sendFile(full);
  });

  app.post('/api/theme', (req, res) => {
    if (!sessionUserId(req)) {
      return res.status(401).json({ error: 'Not signed in' });
    }
    const users = readJson<any[]>(USERS_FILE, []);
    const idx = users.findIndex((u) => u.id === sessionUserId(req));
    if (idx !== -1) {
      users[idx].theme_colors = req.body?.colors ?? null;
      if (req.body?.theme === 'light' || req.body?.theme === 'dark') {
        users[idx].theme = req.body.theme;
      }
      writeJson(USERS_FILE, users);
    }
    res.json({ success: true });
  });

  app.post('/api/me/2fa/setup', (req, res) => {
    const users = readJson<any[]>(USERS_FILE, []);
    const idx = users.findIndex((u) => u.id === sessionUserId(req));
    if (idx === -1) return res.status(404).json({ error: 'User not found' });
    const secret = crypto.randomBytes(10).toString('hex').toUpperCase();
    users[idx].totp_secret = secret;
    writeJson(USERS_FILE, users);
    const otpauth_uri = `otpauth://totp/MediaGrabber:${encodeURIComponent(users[idx].username)}?secret=${secret}&issuer=MediaGrabber`;
    res.json({ secret, otpauth_uri });
  });

  app.post('/api/me/2fa/enable', (req, res) => {
    const code = String(req.body?.code || '').trim();
    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter any 6-digit verification code from your authenticator.' });
    }
    const users = readJson<any[]>(USERS_FILE, []);
    const idx = users.findIndex((u) => u.id === sessionUserId(req));
    if (idx !== -1) {
      users[idx].totp_enabled = true;
      writeJson(USERS_FILE, users);
    }
    res.json({ success: true });
  });

  app.post('/api/me/2fa/disable', (req, res) => {
    const users = readJson<any[]>(USERS_FILE, []);
    const idx = users.findIndex((u) => u.id === sessionUserId(req));
    if (idx !== -1) {
      users[idx].totp_enabled = false;
      users[idx].totp_secret = '';
      writeJson(USERS_FILE, users);
    }
    res.json({ success: true });
  });

  app.get('/api/users', (req, res) => {
    const active = getActiveUser(req);
    if (!active) return res.status(401).json({ error: 'Sign in required.' });
    const users = readJson<any[]>(USERS_FILE, []);
    res.json(users.map(sanitizeUser));
  });

  app.post('/api/users/add', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const { username, password, role } = req.body || {};
    const cleanUser = String(username || '').trim();
    const cleanPass = String(password || '');
    if (!cleanUser || cleanPass.length < 8) {
      return res.status(400).json({ error: 'Username and password (min 8 chars) are required.' });
    }
    const users = readJson<any[]>(USERS_FILE, []);
    if (users.some((u) => u.username.toLowerCase() === cleanUser.toLowerCase())) {
      return res.status(400).json({ error: 'Username already exists.' });
    }
    const newUser = {
      id: `usr-${crypto.randomUUID().slice(0, 8)}`,
      username: cleanUser,
      display_name: cleanUser,
      email: `${cleanUser}@mediagrabber.local`,
      role: role === 'admin' ? 'admin' : 'user',
      avatar: DEFAULT_AVATAR,
      theme: 'dark',
      totp_enabled: false,
      totp_secret: '',
      theme_colors: null,
      password_hash: hashPassword(cleanPass),
    };
    users.push(newUser);
    writeJson(USERS_FILE, users);
    res.json({ success: true, user: sanitizeUser(newUser) });
  });

  app.post('/api/users/remove', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const { id } = req.body || {};
    if (id === sessionUserId(req)) {
      return res.status(400).json({ error: 'Cannot remove the currently active user.' });
    }
    const users = readJson<any[]>(USERS_FILE, []);
    const filtered = users.filter((u) => u.id !== id);
    writeJson(USERS_FILE, filtered);
    endUserSessions(id);
    res.json({ success: true });
  });

  app.post('/api/users/switch', (req, res) => {
    const { id } = req.body || {};
    const users = readJson<any[]>(USERS_FILE, []);
    const found = users.find((u) => u.id === id);
    if (!found) return res.status(404).json({ error: 'User not found' });
    startSession(req, res, found.id);
    res.json({ success: true, user: sanitizeUser(found) });
  });

  // ---- Queue & Grab Routes ----
  app.get('/api/queue', (_req, res) => {
    const list = Array.from(queue.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
    res.json(list);
  });

  function sanitizeGrabOptions(raw: any): JobOptions | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const opts: JobOptions = {};
    if (raw.embed_subtitles === true) opts.embed_subtitles = true;
    if (raw.sponsorblock === true) opts.sponsorblock = true;
    if (raw.playlist_mode === 'playlist') opts.playlist_mode = 'playlist';
    else if (raw.playlist_mode === 'single') opts.playlist_mode = 'single';
    return Object.keys(opts).length > 0 ? opts : undefined;
  }

  function handleGrabRequest(req: express.Request, res: express.Response) {
    const reqTag: LibraryTag | undefined = isLibraryTag(req.body?.tag) ? req.body.tag : undefined;
    const reqDrive = typeof req.body?.drive === 'string' && req.body.drive.trim() ? String(req.body.drive).trim() : undefined;
    const reqMode: 'video' | 'audio' = reqTag ? libraryTagMode(reqTag) : req.body?.mode === 'audio' ? 'audio' : 'video';
    const options = sanitizeGrabOptions(req.body?.options);
    let urlList: string[] = [];
    if (Array.isArray(req.body?.urls)) {
      urlList = req.body.urls
        .map((u: unknown) => String(u || '').trim())
        .filter((u: string) => u.length > 0);
    } else if (typeof req.body?.url === 'string') {
      urlList = req.body.url
        .split(/[\r\n]+/)
        .map((u: string) => u.trim())
        .filter((u: string) => u.length > 0);
    }

    if (urlList.length === 0) {
      return res.status(400).json({ error: 'At least one URL is required' });
    }

    const optTags = [
      options?.embed_subtitles ? 'subtitles' : '',
      options?.sponsorblock ? 'sponsorblock' : '',
      options?.playlist_mode === 'playlist' ? 'playlist' : '',
    ].filter(Boolean);
    const optSuffix = optTags.length > 0 ? ` [${optTags.join(', ')}]` : '';

    // Check every destination before queueing anything, so a missing folder is
    // reported right away instead of as a failed job.
    const planned = urlList.map((rawUrl) => {
      const engine = detectEngine(rawUrl);
      let tag: LibraryTag = reqTag || defaultTagFor(reqMode, engine);
      // Spotify is audio only; a video tag falls back to Music.
      if (engine === 'SPOTIFY' && libraryTagMode(tag) === 'video') tag = 'music';
      const mode: 'video' | 'audio' = engine === 'SPOTIFY' ? 'audio' : libraryTagMode(tag);
      return { rawUrl, engine, tag, mode };
    });
    try {
      for (const p of planned) {
        if (p.engine !== 'GALLERY') resolveTagDestination(p.tag, reqDrive);
      }
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'No folder for that tag.' });
    }

    const jobIds: string[] = [];
    for (const { rawUrl, engine, tag, mode } of planned) {
      const jobId = crypto.randomUUID();
      const job: JobRecord = {
        job_id: jobId,
        url: rawUrl,
        mode,
        tag,
        drive: reqDrive,
        options,
        engine,
        status: 'queued',
        progress: 0,
        file: null,
        thumbnail:
          engine === 'SPOTIFY' || engine === 'YT MUSIC'
            ? DEFAULT_MUSIC_THUMB
            : engine === 'GALLERY'
            ? DEFAULT_GALLERY_THUMB
            : DEFAULT_YT_THUMB,
        output_dir: null,
        log: [`[mediagrabber] Queued ${rawUrl} (${tag}${reqDrive ? ` on ${reqDrive}` : ''}${optSuffix})`],
        created_at: new Date().toISOString(),
      };
      queue.set(jobId, job);
      jobIds.push(jobId);
    }

    persistQueue();
    scheduleQueueWorker();
    res.json({ job_id: jobIds[0], job_ids: jobIds, count: jobIds.length });
  }

  app.post('/api/grab', handleGrabRequest);
  app.post('/grab', handleGrabRequest);

  app.post('/api/grab/notify', (req, res) => {
    const jobId = String(req.body?.job_id || '').trim();
    const rawUrl = String(req.body?.url || '').trim();
    if (!jobId) return res.status(400).json({ error: 'job_id is required' });

    const statusRaw = String(req.body?.status || '').trim().toLowerCase();
    const status: JobRecord['status'] =
      statusRaw === 'done' || statusRaw === 'failed' || statusRaw === 'cancelled' || statusRaw === 'queued'
        ? statusRaw
        : 'running';
    const progressNum = Number(req.body?.progress);
    const message = String(req.body?.message || '').trim();
    const file = String(req.body?.file || '').trim();

    let job = queue.get(jobId);
    if (!job && rawUrl) {
      const engine = detectEngine(rawUrl);
      job = {
        job_id: jobId,
        url: rawUrl,
        mode: 'video',
        engine,
        status,
        progress: Number.isFinite(progressNum) ? progressNum : 2,
        file: file || null,
        thumbnail:
          engine === 'SPOTIFY' || engine === 'YT MUSIC'
            ? DEFAULT_MUSIC_THUMB
            : engine === 'GALLERY'
            ? DEFAULT_GALLERY_THUMB
            : DEFAULT_YT_THUMB,
        output_dir: file ? path.dirname(file) : null,
        log: message ? [message] : [`[cli] Started ${rawUrl}`],
        created_at: new Date().toISOString(),
      };
      queue.set(jobId, job);
      return res.json({ ok: true });
    }

    if (job) {
      if (jobId.startsWith('cli-')) {
        const prevStatus = job.status;
        job.status = status;
        if (Number.isFinite(progressNum) && progressNum >= job.progress) {
          job.progress = Math.min(100, progressNum);
        }
        if (message) {
          job.log.push(message);
          if (job.log.length > 500) job.log.shift();
        }
        if (file) job.file = file;
        if (prevStatus !== status && (status === 'done' || status === 'failed')) {
          void sendPushNotification({
            title: status === 'done' ? 'Download Complete' : 'Download Failed',
            body: `${job.title || job.url} ${status === 'done' ? 'finished' : 'failed'} (${job.engine}).`,
            tag: `job-${job.job_id}`,
            url: '/',
          });
        }
      }
    }
    res.json({ ok: true });
  });

  app.get('/api/log/:jobId', (req, res) => {
    const active = getActiveUser(req);
    if (!active) return res.status(401).json({ error: 'Sign in required.' });
    const job = queue.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json({ job_id: job.job_id, url: job.url, status: job.status, log: job.log });
  });

  app.get('/api/log/:jobId/stream', (req, res) => {
    const active = getActiveUser(req);
    if (!active) return res.status(401).json({ error: 'Sign in required.' });
    const job = queue.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // ignore disconnected stream
      }
    };

    sendEvent('init', {
      job_id: job.job_id,
      status: job.status,
      progress: job.progress,
      title: job.title,
      engine: job.engine,
      log: job.log,
    });

    const isTerminal = job.status === 'done' || job.status === 'failed' || job.status === 'cancelled';
    if (isTerminal) {
      sendEvent('status', {
        status: job.status,
        progress: job.progress,
        file: job.file,
        title: job.title,
        engine: job.engine,
        thumbnail: job.thumbnail,
      });
      res.end();
      return;
    }

    let listeners = jobLogSubscribers.get(job.job_id);
    if (!listeners) {
      listeners = new Set();
      jobLogSubscribers.set(job.job_id, listeners);
    }

    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        cleanup();
      }
    }, 15_000);

    const onEvent = (event: string, payload: any) => {
      sendEvent(event, payload);
      if (
        event === 'status' &&
        (payload?.status === 'done' || payload?.status === 'failed' || payload?.status === 'cancelled')
      ) {
        cleanup();
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    };

    const cleanup = () => {
      clearInterval(heartbeat);
      const setRef = jobLogSubscribers.get(job.job_id);
      if (setRef) {
        setRef.delete(onEvent);
        if (setRef.size === 0) jobLogSubscribers.delete(job.job_id);
      }
    };

    listeners.add(onEvent);
    req.on('close', cleanup);
  });

  function killChildProcessTree(proc: ChildProcess) {
    try {
      if (IS_WINDOWS && proc.pid) {
        execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => {});
        return;
      }
      proc.kill('SIGTERM');
      setTimeout(() => {
        try {
          if (!proc.killed) proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000);
    } catch {
      // ignore
    }
  }

  function cancelJobById(jobId: string): { ok: true } | { ok: false; status: number; error: string } {
    const job = queue.get(jobId);
    if (!job) return { ok: false, status: 404, error: 'Job not found' };
    cancelledJobs.add(job.job_id);
    const proc = activeProcesses.get(job.job_id);
    if (proc) {
      killChildProcessTree(proc);
    }
    if (job.status === 'queued' || job.status === 'running') {
      job.status = 'cancelled';
      appendJobLog(job, '[mediagrabber] Cancelled by user.');
      notifyJobStatus(job);
    }
    dispatchingJobIds.delete(job.job_id);
    persistQueue();
    scheduleQueueWorker();
    return { ok: true };
  }

  function retryJobById(jobId: string): { ok: true; new_job_id: string } | { ok: false; status: number; error: string } {
    const oldJob = queue.get(jobId);
    if (!oldJob) return { ok: false, status: 404, error: 'Job not found' };
    removeFromArchive(oldJob.url);
    queue.delete(oldJob.job_id);

    const newJobId = crypto.randomUUID();
    const newJob: JobRecord = {
      job_id: newJobId,
      url: oldJob.url,
      mode: oldJob.mode,
      options: oldJob.options,
      engine: oldJob.engine,
      status: 'queued',
      progress: 0,
      file: null,
      thumbnail: oldJob.thumbnail,
      output_dir: null,
      log: [`[mediagrabber] Retrying ${oldJob.url}`],
      created_at: new Date().toISOString(),
    };
    queue.set(newJobId, newJob);
    persistQueue();
    scheduleQueueWorker();
    return { ok: true, new_job_id: newJobId };
  }

  app.post('/api/cancel/:jobId', (req, res) => {
    const result = cancelJobById(req.params.jobId);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    res.json({ status: 'cancelled' });
  });

  app.delete('/api/remove/:jobId', (req, res) => {
    queue.delete(req.params.jobId);
    persistQueue();
    res.json({ status: 'removed' });
  });

  app.post('/api/clear-completed', (_req, res) => {
    for (const [id, job] of queue.entries()) {
      if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') {
        queue.delete(id);
      }
    }
    persistQueue();
    res.json({ status: 'cleared' });
  });

  app.post('/api/clear-archive/:jobId', (req, res) => {
    const job = queue.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    removeFromArchive(job.url);
    if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') {
      queue.delete(job.job_id);
      persistQueue();
      return res.json({ status: 'archive cleared and job removed' });
    }
    res.json({ status: 'archive cleared' });
  });

  app.post('/api/retry/:jobId', (req, res) => {
    const result = retryJobById(req.params.jobId);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    res.json({ status: 'retried', new_job_id: result.new_job_id });
  });

  // ---- History Routes ----
  app.get('/api/history', (_req, res) => {
    const history = readJson<any[]>(HISTORY_FILE, []);
    res.json(history);
  });

  app.post('/api/history/clear', (_req, res) => {
    writeJson(HISTORY_FILE, []);
    res.json({ status: 'cleared' });
  });

  // ---- Settings & Storage Routes ----
  app.get('/api/settings', (_req, res) => {
    const s = readJson<any>(SETTINGS_FILE, {});
    res.json({
      download_rate_limit: '',
      auto_dedup_schedule: 'off',
      auto_dedup_last_run: null,
      auto_dedup_last_summary: null,
      yt_naming_template: DEFAULT_YT_NAMING_TEMPLATE,
      music_naming_template: DEFAULT_MUSIC_NAMING_TEMPLATE,
      gallery_naming_template: DEFAULT_GALLERY_NAMING_TEMPLATE,
      ...s,
      // Never send the Spotify secret to the browser.
      spotify_client_secret: s.spotify_client_secret ? '********' : '',
    });
  });

  app.post('/api/settings', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const current = readJson<any>(SETTINGS_FILE, {});
    const incoming = { ...(req.body || {}) };
    // The browser only ever sees a mask for this; keep the stored secret.
    if (incoming.spotify_client_secret === '********' || incoming.spotify_client_secret === '') {
      delete incoming.spotify_client_secret;
    }
    const pathFields = [
      ['yt_base_path', 'YouTube Base Path'],
      ['music_base_path', 'Music Base Path'],
      ['gallery_base_path', 'Gallery Base Path'],
    ] as const;

    for (const [field, label] of pathFields) {
      if (field in incoming) {
        const rawVal = String(incoming[field] || '').trim();
        if (rawVal) {
          const safeDir = isSafeLibraryBasePath(rawVal);
          if (!safeDir) {
            return res.status(400).json({ error: `${label} cannot point to a restricted system directory.` });
          }
          try {
            fs.mkdirSync(safeDir, { recursive: true });
          } catch (err: any) {
            return res.status(400).json({
              error: `Cannot create or write to ${label} (${safeDir}): ${err?.message || 'permission denied'}`,
            });
          }
          incoming[field] = safeDir;
        }
      }
    }

    if ('webhook_url' in incoming) {
      try {
        incoming.webhook_url = validateWebhookUrl(incoming.webhook_url);
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Invalid webhook URL.' });
      }
    }
    if ('download_rate_limit' in incoming) {
      try {
        incoming.download_rate_limit = sanitizeRateLimit(incoming.download_rate_limit);
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Invalid download rate limit.' });
      }
    }
    if ('auto_dedup_schedule' in incoming) {
      const val = String(incoming.auto_dedup_schedule || 'off').toLowerCase();
      incoming.auto_dedup_schedule = val === 'daily' || val === 'weekly' ? val : 'off';
    }
    if ('yt_naming_template' in incoming) {
      try {
        incoming.yt_naming_template = sanitizeNamingTemplate(incoming.yt_naming_template, DEFAULT_YT_NAMING_TEMPLATE, true);
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Invalid YouTube naming template.' });
      }
    }
    if ('music_naming_template' in incoming) {
      try {
        incoming.music_naming_template = sanitizeNamingTemplate(incoming.music_naming_template, DEFAULT_MUSIC_NAMING_TEMPLATE, true);
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Invalid Music naming template.' });
      }
    }
    if ('gallery_naming_template' in incoming) {
      try {
        incoming.gallery_naming_template = sanitizeNamingTemplate(incoming.gallery_naming_template, DEFAULT_GALLERY_NAMING_TEMPLATE, false);
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Invalid Gallery naming template.' });
      }
    }
    if ('stale_timeout_minutes' in incoming) {
      const mins = Number(incoming.stale_timeout_minutes);
      incoming.stale_timeout_minutes = Number.isFinite(mins)
        ? Math.max(5, Math.min(1440, Math.round(mins)))
        : 120;
    }
    if ('max_concurrent_downloads' in incoming) {
      const conc = Number(incoming.max_concurrent_downloads);
      incoming.max_concurrent_downloads = Number.isFinite(conc)
        ? Math.max(1, Math.min(8, Math.round(conc)))
        : 2;
    }
    if ('update_channel' in incoming) {
      incoming.update_channel = incoming.update_channel === 'stable' ? 'stable' : 'nightly';
    }

    const updated = { ...current, ...incoming };
    writeJson(SETTINGS_FILE, updated);
    scheduleQueueWorker();
    res.json({ status: 'saved', settings: updated });
  });

  function buildCookieStatus(kind: 'youtube' | 'gallery', settings: any) {
    const managedPath = path.resolve(
      kind === 'youtube' ? MANAGED_YT_COOKIES_FILE : MANAGED_GALLERY_COOKIES_FILE
    );
    const settingKey = kind === 'youtube' ? 'cookies_youtube_path' : 'cookies_gallery_path';
    const configuredPath = String(settings?.[settingKey] || '').trim();
    const resolvedConfigured = configuredPath ? path.resolve(configuredPath) : '';

    const targetPath = resolvedConfigured && fs.existsSync(resolvedConfigured)
      ? resolvedConfigured
      : fs.existsSync(managedPath)
      ? managedPath
      : resolvedConfigured;

    if (targetPath && fs.existsSync(targetPath)) {
      try {
        const stat = fs.statSync(targetPath);
        if (stat.isFile()) {
          const text = fs.readFileSync(targetPath, 'utf-8');
          const lineCount = text
            .split(/\r?\n/)
            .filter((l) => l.trim() && !l.trim().startsWith('#')).length;
          const isManaged = IS_WINDOWS
            ? targetPath.toLowerCase() === managedPath.toLowerCase()
            : targetPath === managedPath;
          return {
            kind,
            configured: true,
            source: isManaged ? 'managed' : 'custom_path',
            path: targetPath,
            size_bytes: stat.size,
            line_count: lineCount,
            updated_at: stat.mtime.toISOString(),
          };
        }
      } catch {
        // fall through to unconfigured
      }
    }

    return {
      kind,
      configured: false,
      source: 'none',
      path: configuredPath,
      size_bytes: 0,
      line_count: 0,
      updated_at: null,
    };
  }

  app.get('/api/settings/cookies/status', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const settings = readJson<any>(SETTINGS_FILE, {});
    res.json({
      youtube: buildCookieStatus('youtube', settings),
      gallery: buildCookieStatus('gallery', settings),
    });
  });

  app.post('/api/settings/cookies', upload.single('file'), (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const kindRaw = String(req.body?.kind || '').trim().toLowerCase();
    if (kindRaw !== 'youtube' && kindRaw !== 'gallery') {
      return res.status(400).json({ error: 'Cookie kind must be "youtube" or "gallery".' });
    }
    const kind = kindRaw as 'youtube' | 'gallery';

    let rawContent = '';
    if (req.file) {
      rawContent = req.file.buffer.toString('utf-8');
    } else if (typeof req.body?.content === 'string') {
      rawContent = req.body.content;
    }

    const cleaned = rawContent.replace(/\0/g, '').trim();
    if (!cleaned) {
      return res.status(400).json({ error: 'Provide a non-empty Netscape cookies.txt file or text.' });
    }
    if (Buffer.byteLength(cleaned, 'utf-8') > 2 * 1024 * 1024) {
      return res.status(400).json({ error: 'Cookie file exceeds the 2 MB limit.' });
    }

    const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const hasCookieRows = lines.some(
      (l) => l.startsWith('# Netscape') || l.startsWith('# HTTP Cookie') || l.split('\t').length >= 6
    );
    if (!hasCookieRows) {
      return res.status(400).json({
        error: 'Expected Netscape cookies.txt format (tab-separated cookie rows or # Netscape HTTP Cookie File header).',
      });
    }

    const targetPath = path.resolve(
      kind === 'youtube' ? MANAGED_YT_COOKIES_FILE : MANAGED_GALLERY_COOKIES_FILE
    );
    const resolvedStateDir = path.resolve(STATE_DIR);
    if (!targetPath.startsWith(resolvedStateDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid cookie storage target.' });
    }

    ensureDirs();
    fs.writeFileSync(targetPath, `${cleaned}\n`, { encoding: 'utf-8', mode: 0o600 });
    if (!IS_WINDOWS) {
      try { fs.chmodSync(targetPath, 0o600); } catch {}
    }

    const settings = readJson<any>(SETTINGS_FILE, {});
    const settingKey = kind === 'youtube' ? 'cookies_youtube_path' : 'cookies_gallery_path';
    const updatedSettings = { ...settings, [settingKey]: targetPath };
    writeJson(SETTINGS_FILE, updatedSettings);

    res.json({
      ok: true,
      status: buildCookieStatus(kind, updatedSettings),
      settings: updatedSettings,
    });
  });

  app.delete('/api/settings/cookies/:kind', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const kindRaw = String(req.params.kind || '').trim().toLowerCase();
    if (kindRaw !== 'youtube' && kindRaw !== 'gallery') {
      return res.status(400).json({ error: 'Cookie kind must be "youtube" or "gallery".' });
    }
    const kind = kindRaw as 'youtube' | 'gallery';
    const targetPath = path.resolve(
      kind === 'youtube' ? MANAGED_YT_COOKIES_FILE : MANAGED_GALLERY_COOKIES_FILE
    );
    const resolvedStateDir = path.resolve(STATE_DIR);
    if (targetPath.startsWith(resolvedStateDir + path.sep) && fs.existsSync(targetPath)) {
      try { fs.unlinkSync(targetPath); } catch {}
    }

    const settings = readJson<any>(SETTINGS_FILE, {});
    const settingKey = kind === 'youtube' ? 'cookies_youtube_path' : 'cookies_gallery_path';
    const updatedSettings = { ...settings, [settingKey]: '' };
    writeJson(SETTINGS_FILE, updatedSettings);

    res.json({
      ok: true,
      status: buildCookieStatus(kind, updatedSettings),
      settings: updatedSettings,
    });
  });

  app.post('/api/webhook/test', async (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const candidateUrl =
      typeof req.body?.webhook_url === 'string' && req.body.webhook_url.trim()
        ? req.body.webhook_url.trim()
        : undefined;
    const result = await sendWebhookNotification(
      {
        status: 'test',
        title: 'MediaGrabber Webhook Connected',
        engine: 'SYSTEM',
        message: 'Test alert from MediaGrabber — completion and failure webhooks are active.',
      },
      candidateUrl
    );
    if (!result.sent) {
      return res.status(400).json({ ok: false, error: result.error || 'No webhook URL configured.' });
    }
    res.json({ ok: true, message: 'Test webhook delivered.' });
  });

  app.get('/api/quickstart/status', (_req, res) => {
    const settings = readJson<any>(SETTINGS_FILE, {});
    const users = readJson<any[]>(USERS_FILE, []);
    res.json({
      quick_start_completed: settings?.quick_start_completed === true,
      has_admin: users.some((u) => u.role === 'admin'),
      user_count: users.length,
    });
  });

  app.post('/api/quickstart/admin', (req, res) => {
    const users = readJson<any[]>(USERS_FILE, []);
    const hasAdmin = users.some((u) => u.role === 'admin');
    const active = getActiveUser(req);
    if (hasAdmin && (!active || active.role !== 'admin')) {
      return res.status(403).json({
        error: 'Sign in as an existing administrator before creating another admin account.',
      });
    }

    const username = String(req.body?.username || '').trim();
    const displayName = String(req.body?.display_name || '').trim() || username;
    const email = String(req.body?.email || '').trim() || `${username}@mediagrabber.local`;
    const password = String(req.body?.password || '');
    const password2 = String(req.body?.password2 ?? password);
    const switchSession = req.body?.switch_session !== false;

    if (username.length < 3 || username.length > 32) {
      return res.status(400).json({ error: 'Username must be 3 to 32 characters.' });
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(username)) {
      return res.status(400).json({ error: 'Username may only contain letters, numbers, _, ., and -.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    }
    if (password !== password2) {
      return res.status(400).json({ error: 'Passwords do not match.' });
    }
    if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      return res.status(409).json({
        error: `Username "${username}" already exists — existing accounts were preserved untouched.`,
      });
    }

    const newAdmin = {
      id: `usr-${crypto.randomUUID().slice(0, 8)}`,
      username,
      display_name: displayName,
      email,
      role: 'admin',
      avatar: DEFAULT_AVATAR,
      theme: 'dark',
      totp_enabled: false,
      totp_secret: '',
      theme_colors: null,
      password_hash: hashPassword(password),
    };
    const nextUsers = [...users, newAdmin];
    writeJson(USERS_FILE, nextUsers);
    if (switchSession || !sessionUserId(req)) {
      startSession(req, res, newAdmin.id);
    }

    res.status(201).json({
      ok: true,
      user: sanitizeUser(newAdmin),
      preserved_count: users.length,
      users: nextUsers.map(sanitizeUser),
    });
  });

  app.post('/api/quickstart/complete', (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const current = readJson<any>(SETTINGS_FILE, {});
    writeJson(SETTINGS_FILE, { ...current, quick_start_completed: true });
    res.json({ ok: true });
  });

  app.post('/api/queue/cleanup-stale', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const cleaned = runStaleJobCleanup();
    res.json({ ok: true, cleaned });
  });

  app.get('/api/stats', (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const settings = readJson<any>(SETTINGS_FILE, {});
    const jobs = Array.from(queue.values());
    const history = readJson<any[]>(HISTORY_FILE, []);
    const now = Date.now();

    const bySource: Record<string, number> = {
      youtube: 0,
      ytmusic: 0,
      spotify: 0,
      gallery: 0,
      other: 0,
    };
    let recent24h = 0;
    let recent7d = 0;
    for (const h of history) {
      const src = String(h?.source || 'other').toLowerCase();
      if (src in bySource) bySource[src]++;
      else bySource.other++;
      const ts = new Date(h?.timestamp || 0).getTime();
      if (Number.isFinite(ts)) {
        if (now - ts <= 86_400_000) recent24h++;
        if (now - ts <= 7 * 86_400_000) recent7d++;
      }
    }

    const qDone = jobs.filter((j) => j.status === 'done').length;
    const qFailed = jobs.filter((j) => j.status === 'failed').length;
    const totalCompleted = Math.max(history.length, qDone);
    const totalAttempts = totalCompleted + qFailed;
    const successRate = totalAttempts > 0 ? Math.round((totalCompleted / totalAttempts) * 100) : 100;

    // One row per library folder (each tag's default drive; tags sharing a folder are
    // listed together) plus the gallery folder. Library folders are shared with other
    // tools, so only files MediaGrabber downloaded are counted there.
    const folderNames = new Map<string, string[]>();
    for (const t of getLibraryTags(settings)) {
      try {
        const dest = resolveTagDestination(t.id, undefined, settings);
        folderNames.set(dest.dir, [...(folderNames.get(dest.dir) || []), `${t.label} (${dest.drive})`]);
      } catch {
        // no folder for this tag
      }
    }
    const libDefs = [...folderNames.entries()].map(([dir, names]) => ({ name: names.join(', '), dir, onlyMine: true }));
    libDefs.push({ name: 'Gallery', dir: isSafeLibraryBasePath(settings?.gallery_base_path) || GALLERY_DIR, onlyMine: false });
    const mineKeys = mediaGrabberFileKeys();
    let totalBytes = 0;
    let totalFiles = 0;
    const libraries = libDefs.map(({ name, dir, onlyMine }) => {
      let fileCount = 0;
      let bytes = 0;
      if (fs.existsSync(dir)) {
        for (const f of walkFiles(dir)) {
          const ext = path.extname(f).toLowerCase();
          const isImage = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext);
          if (!MEDIA_EXTS.has(ext) && !(isImage && !onlyMine)) continue;
          if (onlyMine && !isMediaGrabberFile(f, mineKeys)) continue;
          try {
            const st = fs.statSync(f);
            if (st.isFile()) {
              fileCount++;
              bytes += st.size;
            }
          } catch {
            // ignore unreadable file
          }
        }
      }
      totalBytes += bytes;
      totalFiles += fileCount;
      return { name, path: dir, file_count: fileCount, size_bytes: bytes };
    });

    res.json({
      queue: {
        total: jobs.length,
        queued: jobs.filter((j) => j.status === 'queued').length,
        running: jobs.filter((j) => j.status === 'running').length,
        done: qDone,
        failed: qFailed,
        cancelled: jobs.filter((j) => j.status === 'cancelled').length,
      },
      history: {
        total: history.length,
        recent_24h: recent24h,
        recent_7d: recent7d,
        by_source: bySource,
      },
      success_rate: successRate,
      storage_summary: {
        total_files: totalFiles,
        total_bytes: totalBytes,
        libraries,
      },
    });
  });

  app.post('/api/scan-media', async (_req, res) => {
    const settings = readJson<any>(SETTINGS_FILE, {});
    const jfUrl = String(settings.jellyfin_url || '').trim();
    const jfKey = String(settings.jellyfin_api_key || '').trim();
    if (!jfUrl || !jfKey) {
      return res.status(400).json({ error: 'Jellyfin URL and API Key are required in Settings.' });
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const r = await fetch(`${jfUrl.replace(/\/+$/, '')}/Library/Refresh`, {
        method: 'POST',
        headers: { 'X-Emby-Token': jfKey },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (r.ok) {
        return res.json({ success: true, message: 'Jellyfin library scan triggered.' });
      }
      return res.status(502).json({ error: `Jellyfin returned HTTP ${r.status}` });
    } catch (err: any) {
      return res.status(502).json({ error: `Could not reach Jellyfin: ${err?.message || 'network error'}` });
    }
  });

  app.get('/api/storage', (_req, res) => {
    const settings = readJson<any>(SETTINGS_FILE, {});
    const mounts: Record<string, string> = {
      Video: isSafeLibraryBasePath(settings.yt_base_path) || YT_DIR,
      Music: isSafeLibraryBasePath(settings.music_base_path) || MUSIC_DIR,
      Gallery: isSafeLibraryBasePath(settings.gallery_base_path) || GALLERY_DIR,
    };

    const result: Record<string, any> = {};
    for (const [label, target] of Object.entries(mounts)) {
      try {
        fs.mkdirSync(target, { recursive: true });
        const stats = fs.statfsSync(target);
        const totalBytes = Number(stats.blocks) * Number(stats.bsize);
        const freeBytes = Number(stats.bavail) * Number(stats.bsize);
        const usedBytes = Math.max(0, totalBytes - freeBytes);
        result[label] = {
          path: target,
          free_gb: Number((freeBytes / 1024 ** 3).toFixed(1)),
          total_gb: Number((totalBytes / 1024 ** 3).toFixed(1)),
          percent_used: totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0,
        };
      } catch {
        result[label] = { path: target, error: 'Unavailable' };
      }
    }
    res.json(result);
  });

  // ---- Organize a library folder ----
  // Puts MediaGrabber's own downloads in one tag's folder into the fork's layout
  // (Show\Season <Year> for YouTube/TV-style tags, Artist\Album for Music), using
  // deploy\jellyfin-backfill.ps1. Only files with MediaGrabber's .info.json are moved;
  // other tools' files in the same folder are left alone. A preview (dry run) unless
  // "apply" is true.
  app.post('/api/reorganize', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    if (!IS_WINDOWS) {
      return res.status(400).json({ error: 'Organizing uses a PowerShell script and is available on Windows only.' });
    }
    if (reorgState.status === 'running') {
      return res.json({ status: 'already running' });
    }
    const settings = readJson<any>(SETTINGS_FILE, {});
    const tag = req.body?.tag;
    const info = findLibraryTag(tag, settings);
    if (!info) return res.status(400).json({ error: 'Pick a tag to organize.' });
    if (info.layout !== 'episode' && info.layout !== 'album') {
      return res.status(400).json({
        error: `${info.label} downloads are already saved in their layout; organizing is for show-style tags (YouTube, TV) and Music.`,
      });
    }
    let dest: { dir: string; drive: string };
    try {
      dest = resolveTagDestination(info.id, typeof req.body?.drive === 'string' && req.body.drive ? req.body.drive : undefined, settings);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || String(err) });
    }
    const script = path.join(APP_ROOT, 'deploy', 'jellyfin-backfill.ps1');
    if (!fs.existsSync(script)) {
      return res.status(500).json({ error: `Missing ${script}.` });
    }
    const apply = req.body?.apply === true;
    const psBin = resolveExecutable('pwsh') || resolveExecutable('powershell') || 'powershell.exe';
    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      ...(info.layout === 'episode' ? ['-YouTubeDir', dest.dir, '-SkipMusic'] : ['-MusicDir', dest.dir, '-SkipVideos']),
      ...(apply ? ['-Apply'] : []),
    ];

    reorgState.status = 'running';
    reorgState.logs = [
      `[${new Date().toLocaleTimeString()}] ${apply ? 'Organizing' : 'Preview of'} ${info.label} on ${dest.drive}: ${dest.dir}`,
    ];
    const child = spawn(psBin, args, { cwd: APP_ROOT, windowsHide: true, env: buildToolEnv() });
    const onData = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        // eslint-disable-next-line no-control-regex
        const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
        if (clean) reorgState.logs.push(clean);
      }
      if (reorgState.logs.length > 2000) reorgState.logs.splice(1, reorgState.logs.length - 2000);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('close', (code) => {
      reorgState.logs.push(
        code === 0
          ? apply
            ? '✅ Done.'
            : '✅ Preview done. Nothing was moved; press Apply to make these changes.'
          : `Stopped with exit code ${code}.`
      );
      reorgState.status = 'done';
    });
    child.on('error', (err) => {
      reorgState.logs.push(`Could not start PowerShell: ${err.message}`);
      reorgState.status = 'done';
    });
    res.json({ status: 'started' });
  });

  app.get('/api/reorganize-logs', (_req, res) => {
    res.json(reorgState);
  });

  // ---- Deduplicate (SHA-256) & Scheduled Auto-Cleanup ----
  // Only files MediaGrabber downloaded are ever compared or moved: ones recorded in its
  // history or queue, or with the .info.json it saves next to each download. Library
  // folders are shared with other tools (Simplifiarr, Sonarr...), whose files are left alone.
  function mediaGrabberFileKeys(): Set<string> {
    const keys = new Set<string>();
    const add = (file: unknown) => {
      if (typeof file === 'string' && file.trim()) keys.add(path.resolve(file).toLowerCase());
    };
    for (const h of readJson<any[]>(HISTORY_FILE, [])) add(h?.file);
    for (const j of queue.values()) add(j.file);
    return keys;
  }

  function isMediaGrabberFile(file: string, keys: Set<string>): boolean {
    if (keys.has(path.resolve(file).toLowerCase())) return true;
    return fs.existsSync(file.replace(/\.[^.]+$/, '.info.json'));
  }

  function dedupTargets(settings: any): string[] {
    return Array.from(
      new Set(
        [...allLibraryFolders(settings), isSafeLibraryBasePath(settings.gallery_base_path) || GALLERY_DIR]
          .map((d) => path.resolve(d))
          .filter((d) => fs.existsSync(d))
      )
    );
  }

  function deduplicateDirectory(targetDir: string, action: 'scan' | 'delete') {
    const trashRoot = path.resolve(TRASH_DIR);
    const tmpRoot = path.resolve(TMP_DIR);
    const keys = mediaGrabberFileKeys();
    let otherFiles = 0;
    const files = walkFiles(targetDir).filter((f) => {
      const resolved = path.resolve(f);
      if (resolved.startsWith(trashRoot + path.sep) || resolved.startsWith(tmpRoot + path.sep)) {
        return false;
      }
      if (!MEDIA_EXTS.has(path.extname(f).toLowerCase())) return false;
      if (!isMediaGrabberFile(f, keys)) {
        otherFiles++;
        return false;
      }
      return true;
    });
    const byHash = new Map<string, string[]>();
    for (const file of files) {
      try {
        const hash = hashFileSha256(file);
        const group = byHash.get(hash) || [];
        group.push(file);
        byHash.set(hash, group);
      } catch {
        // skip unreadable file
      }
    }

    const logs: string[] = [
      `Scanned ${files.length} MediaGrabber download(s) in ${targetDir}` +
        (otherFiles ? ` (${otherFiles} other media file(s) left alone)` : ''),
    ];
    let duplicateCount = 0;
    let trashedCount = 0;

    for (const [hash, group] of byHash.entries()) {
      if (group.length <= 1) continue;
      group.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
      const [keep, ...dups] = group;
      logs.push(`Match [${hash.slice(0, 12)}] — Keep: ${path.basename(keep)}`);
      for (const dup of dups) {
        duplicateCount++;
        if (action === 'delete') {
          fs.mkdirSync(TRASH_DIR, { recursive: true });
          const trashDest = path.join(TRASH_DIR, `${Date.now()}_${path.basename(dup)}`);
          moveFileSafe(dup, trashDest);
          const dupInfo = dup.replace(/\.[^.]+$/, '.info.json');
          if (fs.existsSync(dupInfo)) {
            try { fs.unlinkSync(dupInfo); } catch {}
          }
          // The duplicate's Jellyfin sidecars (.nfo, thumbnail) go to the trash with it.
          const dupBase = dup.replace(/\.[^.]+$/, '');
          for (const side of ['.nfo', '-thumb.jpg', '-thumb.webp', '-thumb.png']) {
            const sidecar = dupBase + side;
            if (fs.existsSync(sidecar)) {
              try { moveFileSafe(sidecar, `${trashDest.replace(/\.[^.]+$/, '')}${side}`); } catch {}
            }
          }
          trashedCount++;
          logs.push(`  🗑️ Moved duplicate to trash: ${path.basename(dup)}`);
        } else {
          logs.push(`  ⚠️ Duplicate found: ${dup}`);
        }
      }
    }

    if (duplicateCount === 0) {
      logs.push('✅ No exact SHA-256 duplicates found.');
    } else if (action === 'scan') {
      logs.push(`Found ${duplicateCount} duplicate file(s). Click "Delete Duplicates" to move them to trash.`);
    } else {
      logs.push(`✅ Moved ${trashedCount} duplicate file(s) to ${TRASH_DIR}.`);
    }

    return { scannedFiles: files.length, duplicateCount, trashedCount, logs };
  }

  let scheduledDedupRunning = false;

  async function runScheduledDeduplication(force = false) {
    if (scheduledDedupRunning) return { ok: false, skipped: true, reason: 'already_running' };
    const settings = readJson<any>(SETTINGS_FILE, {});
    const schedule = settings?.auto_dedup_schedule === 'daily' || settings?.auto_dedup_schedule === 'weekly'
      ? settings.auto_dedup_schedule
      : 'off';

    if (!force) {
      if (schedule === 'off') return { ok: true, skipped: true, reason: 'disabled' };
      const intervalMs = schedule === 'weekly' ? 7 * 86_400_000 : 86_400_000;
      const lastRunMs = settings?.auto_dedup_last_run ? new Date(settings.auto_dedup_last_run).getTime() : 0;
      if (Number.isFinite(lastRunMs) && lastRunMs > 0 && Date.now() - lastRunMs < intervalMs) {
        return { ok: true, skipped: true, reason: 'not_due' };
      }
    }

    scheduledDedupRunning = true;
    try {
      const dirs = dedupTargets(settings);

      let totalScanned = 0;
      let duplicateCount = 0;
      let trashedCount = 0;
      const logs: string[] = [];
      for (const dir of dirs) {
        const resDir = deduplicateDirectory(dir, 'delete');
        totalScanned += resDir.scannedFiles;
        duplicateCount += resDir.duplicateCount;
        trashedCount += resDir.trashedCount;
        logs.push(...resDir.logs);
      }

      const nowIso = new Date().toISOString();
      const summary =
        trashedCount > 0
          ? `Scanned ${totalScanned} files across ${dirs.length} library root(s); moved ${trashedCount} duplicate(s) to trash.`
          : `Scanned ${totalScanned} files across ${dirs.length} library root(s); no duplicates found.`;

      const updated = {
        ...readJson<any>(SETTINGS_FILE, {}),
        auto_dedup_last_run: nowIso,
        auto_dedup_last_summary: summary,
      };
      writeJson(SETTINGS_FILE, updated);

      if (trashedCount > 0) {
        void sendPushNotification({
          title: 'Automated Duplicate Cleanup',
          body: summary,
          tag: 'auto-dedup',
          url: '/',
        });
      }

      return { ok: true, skipped: false, totalScanned, duplicateCount, trashedCount, summary, logs, settings: updated };
    } finally {
      scheduledDedupRunning = false;
    }
  }

  setTimeout(() => {
    void runScheduledDeduplication(false);
  }, 90_000);
  setInterval(() => {
    void runScheduledDeduplication(false);
  }, 30 * 60_000);

  app.post('/api/deduplicate', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const settings = readJson<any>(SETTINGS_FILE, {});
    const action = req.body?.action === 'delete' ? 'delete' : 'scan';
    const requestedPath = String(req.body?.path || '').trim();
    // No folder given: check every library folder (only MediaGrabber's own files).
    const dirs = requestedPath ? [safePathWithinLibraries(requestedPath, settings)] : dedupTargets(settings);
    if (dirs.some((d) => !d || !fs.existsSync(d))) {
      return res.status(400).json({ error: `Folder not found in your library folders: ${requestedPath}` });
    }
    const result = { scannedFiles: 0, duplicateCount: 0, trashedCount: 0, logs: [] as string[] };
    for (const dir of dirs as string[]) {
      const r = deduplicateDirectory(dir, action);
      result.scannedFiles += r.scannedFiles;
      result.duplicateCount += r.duplicateCount;
      result.trashedCount += r.trashedCount;
      result.logs.push(...r.logs);
    }
    res.json({ status: 'done', ...result });
  });

  app.post('/api/deduplicate/run-scheduled', async (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const result = await runScheduledDeduplication(true);
    res.json(result);
  });

  // ---- Archive Manager ----
  app.get('/api/archive', (_req, res) => {
    if (!fs.existsSync(ARCHIVE_FILE)) return res.json([]);
    const lines = fs.readFileSync(ARCHIVE_FILE, 'utf-8').split('\n').filter(Boolean);
    const entries = lines.map((raw) => {
      const parts = raw.trim().split(/\s+/);
      const source = parts[0] || 'unknown';
      const id = parts[1] || raw;
      let url = id;
      if (source === 'youtube' || source === 'ytmusic') url = `https://www.youtube.com/watch?v=${id}`;
      else if (source === 'spotify') url = `https://open.spotify.com/track/${id}`;
      return { raw, source, id, url };
    });
    res.json(entries);
  });

  app.post('/api/archive/delete', (req, res) => {
    const entry = String(req.body?.entry || '').trim();
    if (!entry) return res.status(400).json({ error: 'Entry is required' });
    if (fs.existsSync(ARCHIVE_FILE)) {
      const lines = fs
        .readFileSync(ARCHIVE_FILE, 'utf-8')
        .split('\n')
        .filter((l) => l.trim() && l.trim() !== entry);
      fs.writeFileSync(ARCHIVE_FILE, lines.length ? lines.join('\n') + '\n' : '');
    }
    res.json({ status: 'deleted' });
  });

  // ---- Metadata & Cover Editor ----
  app.post('/api/metadata/editor/scan', (req, res) => {
    const settings = readJson<any>(SETTINGS_FILE, {});
    const defaultScanRoot = isSafeLibraryBasePath(settings.yt_base_path) || WORKSPACE_ROOT;
    const reqFolder = String(req.body?.folder || defaultScanRoot);
    const targetDir = safePathWithinLibraries(reqFolder, settings);
    if (!targetDir || !fs.existsSync(targetDir)) {
      return res.status(400).json({ error: 'Directory not found inside configured library paths' });
    }

    const files = walkFiles(targetDir)
      .filter((f) => MEDIA_EXTS.has(path.extname(f).toLowerCase()) && !f.startsWith(TRASH_DIR) && !f.startsWith(TMP_DIR))
      .sort();

    const items = files.map((filePath) => {
      const infoPath = filePath.replace(/\.[^.]+$/, '.info.json');
      const info = fs.existsSync(infoPath) ? readJson<any>(infoPath, {}) : {};
      const base = filePath.replace(/\.[^.]+$/, '');
      const localCover = ['.jpg', '.jpeg', '.png', '.webp'].map((e) => base + e).find((p) => fs.existsSync(p));
      const stat = fs.statSync(filePath);
      return {
        path: filePath,
        filename: path.basename(filePath),
        title: info.title || path.basename(filePath, path.extname(filePath)),
        artist: info.uploader || info.artist || '',
        album: info.album || '',
        date: info.upload_date || '',
        description: info.description || '',
        extension: path.extname(filePath).slice(1).toLowerCase(),
        size_bytes: stat.size,
        has_cover: Boolean(localCover || info.cover_url),
        cover_url: localCover
          ? `/api/media-cover?path=${encodeURIComponent(localCover)}&t=${stat.mtimeMs}`
          : info.cover_url || DEFAULT_YT_THUMB,
      };
    });

    res.json(items);
  });

  app.get('/api/media-cover', (req, res) => {
    const requested = String(req.query.path || '');
    const safe = safePathWithinLibraries(requested);
    if (!safe || !fs.existsSync(safe)) return res.status(404).end();
    res.sendFile(safe);
  });

  app.post('/api/metadata/editor/update', upload.single('cover'), async (req, res) => {
    const filePath = String(req.body?.file_path || '');
    const safeFile = safePathWithinLibraries(filePath);
    if (!safeFile || !fs.existsSync(safeFile)) {
      return res.status(400).json({ error: 'Invalid media file path' });
    }

    const infoPath = safeFile.replace(/\.[^.]+$/, '.info.json');
    const info = fs.existsSync(infoPath) ? readJson<any>(infoPath, {}) : {};
    info.title = String(req.body?.title || '');
    info.uploader = String(req.body?.artist || '');
    info.album = String(req.body?.album || '');
    info.upload_date = String(req.body?.date || '');
    info.description = String(req.body?.description || '');

    if (req.file) {
      const ext = path.extname(req.file.originalname).toLowerCase() || '.jpg';
      const coverPath = safeFile.replace(/\.[^.]+$/, ext);
      fs.writeFileSync(coverPath, req.file.buffer);
      info.cover_url = `/api/media-cover?path=${encodeURIComponent(coverPath)}&t=${Date.now()}`;

      // Embed cover for audio formats using ffmpeg if possible
      if (['.mp3', '.flac', '.m4a'].includes(path.extname(safeFile).toLowerCase())) {
        const tmpOut = `${safeFile}.tmp${path.extname(safeFile)}`;
        try {
          await execFileAsync(
            'ffmpeg',
            [
              '-y',
              '-i', safeFile,
              '-i', coverPath,
              '-map', '0:a',
              '-map', '1:0',
              '-c', 'copy',
              '-id3v2_version', '3',
              tmpOut,
            ],
            { timeout: 10000 }
          );
          fs.renameSync(tmpOut, safeFile);
        } catch {
          if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
        }
      }
    }

    writeJson(infoPath, info);
    res.json({ status: 'updated' });
  });

  // ---- Radio Manager (Radio-Browser API + Persisted Navidrome List) ----
  app.get('/api/radio/status', (_req, res) => {
    const stations = readJson<any[]>(RADIOS_FILE, []);
    res.json({
      connected: true,
      db_path: radioDbPath,
      station_count: stations.length,
      note: 'Persisted to MediaGrabber Radio Registry (Navidrome-compatible)',
    });
  });

  app.post('/api/radio/setdb', (req, res) => {
    const dbPath = String(req.body?.db_path || '').trim();
    if (!dbPath) return res.status(400).json({ error: 'Database path is required' });
    radioDbPath = dbPath;
    res.json({ status: 'saved', db_path: radioDbPath });
  });

  app.get('/api/radio/list', (_req, res) => {
    const stations = readJson<any[]>(RADIOS_FILE, []);
    res.json({ stations });
  });

  app.post('/api/radio/search', async (req, res) => {
    const query = String(req.body?.query || '').trim();
    const searchType = String(req.body?.type || 'name');
    if (!query) return res.status(400).json({ error: 'Search query is required' });

    const paramKey = searchType === 'genre' ? 'tag' : searchType === 'country' ? 'country' : 'name';
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const apiRes = await fetch(
        `https://de1.api.radio-browser.info/json/stations/search?${paramKey}=${encodeURIComponent(query)}&limit=15&hidebroken=true&order=votes&reverse=true`,
        {
          headers: { 'User-Agent': 'MediaGrabber/1.9' },
          signal: controller.signal,
        }
      );
      clearTimeout(timer);
      if (apiRes.ok) {
        const rows = (await apiRes.json()) as any[];
        const stations = rows
          .filter((r) => r.url_resolved || r.url)
          .map((r) => ({
            id: r.stationuuid || crypto.randomUUID(),
            name: r.name || 'Unnamed Station',
            url: r.url_resolved || r.url,
            homepage: r.homepage || '',
            country: r.country || '',
            tags: r.tags || '',
            bitrate: r.bitrate || 0,
            codec: r.codec || '',
          }));
        return res.json({ stations });
      }
    } catch {
      // Fallback below
    }

    const fallbackCatalog = [
      {
        id: 'fb-1',
        name: 'SomaFM Drone Zone',
        url: 'https://ice1.somafm.com/dronezone-128-mp3',
        homepage: 'https://somafm.com/dronezone/',
        country: 'United States',
        tags: 'ambient,space,drone',
        bitrate: 128,
        codec: 'MP3',
      },
      {
        id: 'fb-2',
        name: 'SomaFM DEF CON Radio',
        url: 'https://ice1.somafm.com/defcon-128-mp3',
        homepage: 'https://somafm.com/defcon/',
        country: 'United States',
        tags: 'electronic,techno,cyber',
        bitrate: 128,
        codec: 'MP3',
      },
      {
        id: 'fb-3',
        name: 'Radio Paradise Mellow Mix',
        url: 'https://stream.radioparadise.com/mellow-192',
        homepage: 'https://radioparadise.com',
        country: 'United States',
        tags: 'mellow,indie,acoustic',
        bitrate: 192,
        codec: 'MP3',
      },
    ];
    const qLower = query.toLowerCase();
    const matched = fallbackCatalog.filter(
      (s) =>
        s.name.toLowerCase().includes(qLower) ||
        s.tags.toLowerCase().includes(qLower) ||
        s.country.toLowerCase().includes(qLower)
    );
    res.json({ stations: matched.length ? matched : fallbackCatalog });
  });

  app.post('/api/radio/add', (req, res) => {
    const url = String(req.body?.url || '').trim();
    const name = String(req.body?.name || '').trim();
    const homepage = String(req.body?.homepage || '').trim();
    if (!url) return res.status(400).json({ error: 'Stream URL is required' });

    const stations = readJson<any[]>(RADIOS_FILE, []);
    if (stations.some((s) => s.url === url)) {
      return res.status(400).json({ error: 'That stream URL is already added.' });
    }
    let derivedName = name;
    if (!derivedName) {
      try {
        derivedName = new URL(url).hostname;
      } catch {
        derivedName = url;
      }
    }
    const newStation = {
      id: `rad-${crypto.randomUUID().slice(0, 8)}`,
      name: derivedName,
      url,
      homepage,
      country: req.body?.country || '',
      tags: req.body?.tags || '',
    };
    stations.push(newStation);
    writeJson(RADIOS_FILE, stations);
    res.json({ status: 'success', station: newStation, message: `Added '${derivedName}' to Navidrome radio list.` });
  });

  app.post('/api/radio/remove', (req, res) => {
    const id = String(req.body?.id || '').trim();
    const url = String(req.body?.url || '').trim();
    const stations = readJson<any[]>(RADIOS_FILE, []);
    const filtered = stations.filter((s) => (id ? s.id !== id : s.url !== url));
    writeJson(RADIOS_FILE, filtered);
    res.json({ status: 'success', message: 'Station removed.' });
  });

  // ---- Server Manager Utilities ----
  app.get('/api/utilities', (_req, res) => {
    res.json([
      { id: 'sysinfo', name: 'System Info' },
      { id: 'manage_users', name: 'User Roster Summary' },
    ]);
  });

  app.post('/api/utilities/run', async (req, res) => {
    const utilId = req.body?.id;
    if (utilId === 'sysinfo') {
      try {
        let hostLine = '';
        if (IS_WINDOWS) {
          hostLine = `${PLATFORM_SUFFIX} (Build ${os.release()}) ${os.arch()} on ${os.hostname()}`;
        } else {
          const { stdout } = await execFileAsync('uname', ['-a']);
          hostLine = `${stdout.trim()} (${PLATFORM_SUFFIX})`;
        }
        let ffmpegVersion = 'unavailable';
        try {
          const ffBin = resolveExecutable('ffmpeg') || 'ffmpeg';
          const ff = await execFileAsync(ffBin, ['-version']);
          ffmpegVersion = ff.stdout.split('\n')[0] || 'installed';
        } catch {
          // ignore
        }
        const ytdlpFound = resolveExecutable('yt-dlp') || 'unavailable';
        const grabFound = resolveGrabCommand()?.scriptPath || 'unavailable';
        return res.json({
          stdout: `${hostLine}\nVersion: ${CURRENT_APP_VERSION}\nNode.js: ${process.version}\nFFmpeg: ${ffmpegVersion}\nyt-dlp: ${ytdlpFound}\ngrab: ${grabFound}\nWorkspace: ${WORKSPACE_ROOT}`,
          stderr: '',
        });
      } catch (err: any) {
        return res.json({ stdout: '', stderr: err?.message || 'Command failed' });
      }
    }
    if (utilId === 'manage_users') {
      const users = readJson<any[]>(USERS_FILE, []);
      const lines = users.map((u) => `${u.username.padEnd(18)} role=${u.role.padEnd(8)} 2fa=${u.totp_enabled ? 'on' : 'off'}`);
      return res.json({
        stdout: `Registered MediaGrabber Users (${users.length}):\n` + lines.join('\n'),
        stderr: '',
      });
    }
    return res.status(400).json({ error: 'Unknown utility' });
  });

  // ---- v2.0 Self-Service Registration ----
  app.post('/api/auth/register', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const displayName = String(req.body?.display_name || '').trim() || username;
    const email = String(req.body?.email || '').trim() || `${username}@mediagrabber.local`;
    const password = String(req.body?.password || '');
    const password2 = String(req.body?.password2 ?? password);
    if (username.length < 3 || username.length > 32) {
      return res.status(400).json({ error: 'Username must be 3 to 32 characters.' });
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(username)) {
      return res.status(400).json({ error: 'Username may only contain letters, numbers, _, ., and -.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    }
    if (password !== password2) {
      return res.status(400).json({ error: 'Passwords do not match.' });
    }
    const users = readJson<any[]>(USERS_FILE, []);
    if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      return res.status(409).json({ error: 'Username already taken.' });
    }
    const needsFirstAdmin = !users.some((u) => u.role === 'admin');
    const newUser = {
      id: `usr-${crypto.randomUUID().slice(0, 8)}`,
      username,
      display_name: displayName,
      email,
      role: needsFirstAdmin ? 'admin' : 'user',
      avatar: DEFAULT_AVATAR,
      theme: 'dark',
      totp_enabled: false,
      totp_secret: '',
      theme_colors: null,
      password_hash: hashPassword(password),
    };
    users.push(newUser);
    writeJson(USERS_FILE, users);
    startSession(req, res, newUser.id);
    res.status(201).json({ success: true, user: sanitizeUser(newUser) });
  });

  // ---- v2.0 Scheduled Downloads & Worker ----
  if (!fs.existsSync(SCHEDULE_FILE)) {
    writeJson(SCHEDULE_FILE, []);
  }

  function runScheduledTick() {
    try {
      const nowLocal = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const nowKey = `${nowLocal.getFullYear()}-${pad(nowLocal.getMonth() + 1)}-${pad(nowLocal.getDate())}T${pad(nowLocal.getHours())}:${pad(nowLocal.getMinutes())}`;
      const jobs = readJson<any[]>(SCHEDULE_FILE, []);
      let changed = false;
      for (const item of jobs) {
        if (item.status === 'pending' && item.scheduled_time <= nowKey) {
          try {
            const jobId = crypto.randomUUID();
            const engine = detectEngine(item.url);
            const qJob: JobRecord = {
              job_id: jobId,
              url: item.url,
              mode: item.mode === 'audio' ? 'audio' : 'video',
              engine,
              status: 'queued',
              progress: 0,
              file: null,
              thumbnail:
                engine === 'SPOTIFY' || engine === 'YT MUSIC'
                  ? DEFAULT_MUSIC_THUMB
                  : engine === 'GALLERY'
                  ? DEFAULT_GALLERY_THUMB
                  : DEFAULT_YT_THUMB,
              output_dir: null,
              log: [`[scheduler] Fired scheduled job #${item.id}: ${item.url}`],
              created_at: new Date().toISOString(),
            };
            queue.set(jobId, qJob);
            void processJob(jobId);
            item.status = 'fired';
            item.fired_at = new Date().toISOString();
            item.job_id = jobId;
            changed = true;
            console.log(`[scheduler] fired job ${item.id}: ${item.url}`);
          } catch (err: any) {
            console.error(`[scheduler] failed to fire job ${item.id}:`, err);
            item.status = 'failed';
            item.fired_at = new Date().toISOString();
            item.error = err?.message || String(err);
            changed = true;
          }
        }
      }
      if (changed) writeJson(SCHEDULE_FILE, jobs);
    } catch (err) {
      console.error('[scheduler] loop error:', err);
    }
  }

  // Startup delay (v1.9.6 fix) so server finishes booting before running scheduled jobs
  setTimeout(() => {
    runScheduledTick();
    setInterval(runScheduledTick, 15_000);
  }, 5_000);

  app.get('/api/schedule', (_req, res) => {
    const jobs = readJson<any[]>(SCHEDULE_FILE, []);
    res.json(jobs.sort((a, b) => a.scheduled_time.localeCompare(b.scheduled_time)));
  });

  app.post('/api/schedule', (req, res) => {
    const url = String(req.body?.url || '').trim();
    const mode = req.body?.mode === 'audio' ? 'audio' : 'video';
    const scheduledTime = String(req.body?.scheduled_time || '').trim();
    if (!url || !scheduledTime) {
      return res.status(400).json({ error: 'URL and scheduled time are required.' });
    }
    const jobs = readJson<any[]>(SCHEDULE_FILE, []);
    const nextId = jobs.reduce((max, j) => Math.max(max, Number(j.id) || 0), 0) + 1;
    const entry = {
      id: nextId,
      url,
      mode,
      scheduled_time: scheduledTime,
      status: 'pending',
      created_at: new Date().toISOString(),
      fired_at: null,
      job_id: null,
    };
    jobs.push(entry);
    writeJson(SCHEDULE_FILE, jobs);
    runScheduledTick();
    res.status(201).json(entry);
  });

  app.delete('/api/schedule/:id', (req, res) => {
    const id = Number(req.params.id);
    const jobs = readJson<any[]>(SCHEDULE_FILE, []);
    writeJson(
      SCHEDULE_FILE,
      jobs.filter((j) => j.id !== id)
    );
    res.json({ deleted: id });
  });

  // ---- v2.0 API Tokens ----
  if (!fs.existsSync(TOKENS_FILE)) {
    writeJson(TOKENS_FILE, []);
  }

  function readTokenStore(): any[] {
    const raw = readJson<any>(TOKENS_FILE, []);
    return Array.isArray(raw) ? raw : [];
  }

  app.get('/api/tokens', (req, res) => {
    const activeUser = getActiveUser(req);
    if (!activeUser || activeUser.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const tokens = readTokenStore();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      tokens: tokens.map(({ token_hash: _h, ...rest }) => rest),
    });
  });

  app.post('/api/tokens', (req, res) => {
    try {
      const activeUser = getActiveUser(req);
      if (!activeUser || activeUser.role !== 'admin') {
        return res.status(403).json({ error: 'Administrator privileges required to create API tokens.' });
      }
      const name = String(req.body?.name || '').trim();
      const scope = ['read', 'download', 'admin'].includes(req.body?.scope) ? req.body.scope : 'read';
      if (!name) {
        return res.status(400).json({ error: 'Token name is required.' });
      }
      const raw = `mg_${crypto.randomBytes(16).toString('hex')}`;
      const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
      const tokens = readTokenStore();
      const nextId = tokens.reduce((max, t) => Math.max(max, Number(t?.id) || 0), 0) + 1;
      const record = {
        id: nextId,
        name,
        token_hash: tokenHash,
        token_prefix: raw.slice(0, 8),
        scope,
        created_by: activeUser.username || 'admin',
        created_at: new Date().toISOString(),
        last_used_at: null,
        revoked: false,
      };
      tokens.unshift(record);
      writeJson(TOKENS_FILE, tokens);
      const { token_hash: _h, ...safeRecord } = record;
      res.status(201).json({
        id: record.id,
        token: raw,
        record: safeRecord,
        warning: 'This token is shown once. Copy it now.',
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to persist API token.' });
    }
  });

  app.post('/api/tokens/:id/revoke', (req, res) => {
    const activeUser = getActiveUser(req);
    if (!activeUser || activeUser.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const id = Number(req.params.id);
    const tokens = readTokenStore();
    const found = tokens.find((t) => Number(t?.id) === id);
    if (!found) return res.status(404).json({ error: 'Token not found.' });
    found.revoked = true;
    writeJson(TOKENS_FILE, tokens);
    res.json({ success: true });
  });

  app.delete('/api/tokens/:id', (req, res) => {
    const activeUser = getActiveUser(req);
    if (!activeUser || activeUser.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const id = Number(req.params.id);
    const tokens = readTokenStore();
    writeJson(
      TOKENS_FILE,
      tokens.filter((t) => Number(t?.id) !== id)
    );
    res.json({ deleted: id });
  });

  // ---- Version Manager (GitHub Full & Nightly Releases + Binary Updates) ----

  // ---- MediaGrabber - Jellyfin Edition Plugin API Bridge ----
  const TOKEN_SCOPE_LEVEL: Record<string, number> = {
    read: 1,
    download: 2,
    admin: 3,
  };

  function extractBearerOrApiKey(req: express.Request): string {
    const headerKey = String(req.header('x-api-key') || '').trim();
    if (headerKey) return headerKey;
    const authHeader = String(req.header('authorization') || '').trim();
    if (/^Bearer\s+/i.test(authHeader)) {
      return authHeader.replace(/^Bearer\s+/i, '').trim();
    }
    return '';
  }

  function authenticateApiToken(
    req: express.Request,
    minScope: 'read' | 'download' | 'admin'
  ): { ok: true; token: any } | { ok: false; status: number; error: string } {
    const rawToken = extractBearerOrApiKey(req);
    if (!rawToken) {
      return {
        ok: false,
        status: 401,
        error: 'MediaGrabber API Key is required (send via X-API-Key or Authorization: Bearer).',
      };
    }
    const candidateHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const candidateBuf = Buffer.from(candidateHash, 'hex');
    const tokens = readJson<any[]>(TOKENS_FILE, []);
    const matched = tokens.find((t) => {
      if (!t || typeof t.token_hash !== 'string' || t.token_hash.length !== candidateHash.length) {
        return false;
      }
      try {
        return crypto.timingSafeEqual(Buffer.from(t.token_hash, 'hex'), candidateBuf);
      } catch {
        return false;
      }
    });

    if (!matched || matched.revoked === true) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid or revoked MediaGrabber API Key.',
      };
    }

    const tokenLevel = TOKEN_SCOPE_LEVEL[String(matched.scope || 'read')] ?? 0;
    const requiredLevel = TOKEN_SCOPE_LEVEL[minScope] ?? 1;
    if (tokenLevel < requiredLevel) {
      return {
        ok: false,
        status: 403,
        error: `This API Key has "${matched.scope || 'read'}" scope; "${minScope}" or "admin" scope is required.`,
      };
    }

    matched.last_used_at = new Date().toISOString();
    writeJson(TOKENS_FILE, tokens);
    return { ok: true, token: matched };
  }

  app.get('/api/jellyfin/verify', (req, res) => {
    const auth = authenticateApiToken(req, 'read');
    if (!auth.ok) {
      return res.status(auth.status).json({ ok: false, error: auth.error });
    }
    const scope = String(auth.token.scope || 'read');
    res.json({
      ok: true,
      service: 'MediaGrabber',
      version: CURRENT_APP_VERSION,
      token_name: auth.token.name,
      scope,
      can_download: scope === 'download' || scope === 'admin',
    });
  });

  app.get('/api/jellyfin/queue', (req, res) => {
    const auth = authenticateApiToken(req, 'read');
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const list = Array.from(queue.values())
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 100)
      .map((j) => ({
        job_id: j.job_id,
        url: j.url,
        title: j.title || j.url,
        mode: j.mode,
        engine: j.engine,
        status: j.status,
        progress: j.progress,
        created_at: j.created_at,
      }));
    res.json(list);
  });

  app.post('/api/jellyfin/grab', (req, res) => {
    const auth = authenticateApiToken(req, 'download');
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const rawInputs: string[] = [];
    if (Array.isArray(req.body?.urls)) {
      for (const u of req.body.urls) {
        const s = String(u || '').trim();
        if (s) rawInputs.push(s);
      }
    }
    if (typeof req.body?.url === 'string') {
      for (const line of req.body.url.split(/[\r\n]+/)) {
        const s = line.trim();
        if (s) rawInputs.push(s);
      }
    }
    const validUrls = rawInputs.filter((u) => {
      try {
        const parsed = new URL(u);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    });
    if (validUrls.length === 0) {
      return res.status(400).json({ error: 'Provide at least one valid http:// or https:// media URL.' });
    }
    req.body = {
      urls: validUrls,
      mode: req.body?.mode === 'audio' ? 'audio' : 'video',
      options: req.body?.options,
    };
    return handleGrabRequest(req, res);
  });

  app.post('/api/jellyfin/cancel/:jobId', (req, res) => {
    const auth = authenticateApiToken(req, 'download');
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = cancelJobById(req.params.jobId);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    res.json({ status: 'cancelled' });
  });

  app.post('/api/jellyfin/retry/:jobId', (req, res) => {
    const auth = authenticateApiToken(req, 'download');
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = retryJobById(req.params.jobId);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    res.json({ status: 'retried', new_job_id: result.new_job_id });
  });
  const versionCacheByChannel: Record<'nightly' | 'stable', { data: any; ts: number }> = {
    nightly: { data: null, ts: 0 },
    stable: { data: null, ts: 0 },
  };

  async function resolveVersionInfo(
    selectedChannel: 'nightly' | 'stable',
    force = false
  ): Promise<any> {
    const now = Date.now();
    const cached = versionCacheByChannel[selectedChannel];
    if (!force && cached.data && now - cached.ts < 300_000) {
      return cached.data;
    }

    const current = CURRENT_APP_VERSION;
    let localSha = '';
    let remoteSha = '';
    let remoteMessage = '';
    let remoteDate = '';
    let error: string | null = null;

    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: APP_ROOT, timeout: 5000 });
      localSha = stdout.trim();
    } catch {
      // not a git checkout (npm/binary install)
    }

    try {
      const ghRes = await fetch(
        `https://api.github.com/repos/${UPDATE_REPO}/commits/${encodeURIComponent(UPDATE_BRANCH)}`,
        {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MediaGrabber' },
          signal: AbortSignal.timeout(6000),
        }
      );
      if (ghRes.ok) {
        const c: any = await ghRes.json();
        remoteSha = String(c?.sha || '');
        remoteMessage = String(c?.commit?.message || '').split(/\r?\n/)[0];
        remoteDate = String(c?.commit?.committer?.date || c?.commit?.author?.date || '');
      }
    } catch {
      // fall back to git ls-remote below
    }
    if (!remoteSha) {
      try {
        const { stdout } = await execFileAsync(
          'git',
          ['ls-remote', `https://github.com/${UPDATE_REPO}.git`, `refs/heads/${UPDATE_BRANCH}`],
          { timeout: 8000 }
        );
        remoteSha = stdout.split(/\s+/)[0] || '';
      } catch (err: any) {
        error = `Could not reach ${UPDATE_REPO}: ${err?.message || err}`;
      }
    }

    // Newer = the fork's branch has a commit we are not running. If we already
    // contain it (e.g. a local commit on top), there is nothing to update.
    let updateAvailable = false;
    if (localSha && remoteSha && localSha !== remoteSha) {
      updateAvailable = true;
      try {
        await execFileAsync('git', ['merge-base', '--is-ancestor', remoteSha, 'HEAD'], { cwd: APP_ROOT, timeout: 5000 });
        updateAvailable = false;
      } catch {
        // not an ancestor, or not fetched yet: it is newer
      }
    }

    const short = (sha: string) => (sha ? sha.slice(0, 7) : '');
    const latest = remoteSha ? `${UPDATE_BRANCH}@${short(remoteSha)}` : 'Unknown';
    const data = {
      current: localSha ? `${current} (${short(localSha)})` : current,
      base_version: BASE_APP_VERSION,
      edition: APP_EDITION,
      update_repo: UPDATE_REPO,
      upstream_repo: UPSTREAM_REPO,
      platform: PLATFORM_SUFFIX,
      os_release: os.release(),
      os_arch: os.arch(),
      is_binary: IS_PACKAGED_BINARY,
      latest,
      latest_message: remoteMessage,
      latest_date: remoteDate,
      local_commit: localSha,
      remote_commit: remoteSha,
      channel: 'stable',
      selected_channel: selectedChannel,
      branch: UPDATE_BRANCH,
      branch_url: `https://github.com/${UPDATE_REPO}/commits/${UPDATE_BRANCH}`,
      is_prerelease: false,
      update_available: updateAvailable,
      release_zip_url: null,
      binary_asset_url: null,
      checked_at: new Date().toISOString(),
      tags: [] as string[],
      error,
    };

    versionCacheByChannel[selectedChannel] = { data, ts: now };
    return data;
  }

  app.get('/api/version/info', async (req, res) => {
    const force = req.query.force === '1';
    const settings = readJson<any>(SETTINGS_FILE, {});
    const reqChannel =
      req.query.channel === 'stable' || req.query.channel === 'nightly'
        ? req.query.channel
        : settings?.update_channel === 'stable' || settings?.update_channel === 'nightly'
        ? settings.update_channel
        : DEFAULT_UPDATE_CHANNEL;
    const data = await resolveVersionInfo(reqChannel, force);
    res.json(data);
  });


  // ---- Restarts and the Windows service ----
  // Under the Windows service (deploy/service-windows.ps1) or systemd, exiting is enough:
  // the supervisor starts the server again. A server started by hand on Windows has
  // nothing to bring it back, so it starts a detached copy of itself that waits for this
  // one to exit. Returns false when nothing would restart it.
  function scheduleRestartAfterExit(): boolean {
    if (process.env.MEDIAGRABBER_SUPERVISED === '1' || process.env.INVOCATION_ID) return true;
    if (!IS_WINDOWS || IS_PACKAGED_BINARY) return false;
    const bat = path.join(APP_ROOT, 'deploy', 'start-windows.bat');
    if (!fs.existsSync(bat)) return false;
    const logDir = path.join(APP_ROOT, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const log = path.join(logDir, `server-${PORT}.log`);
    const q = (a: string) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
    const serverArgs = process.argv.slice(2).map(q).join(' ');
    // ping waits ~5s without needing a console (timeout.exe does).
    const cmdLine = `ping -n 6 127.0.0.1 >nul & ${q(bat)} ${serverArgs} >> ${q(log)} 2>&1`;
    try {
      const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], {
        cwd: APP_ROOT,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      child.unref();
      return true;
    } catch (err) {
      console.error('Could not schedule a restart:', err);
      return false;
    }
  }

  let isElevatedCache: boolean | null = null;
  function isElevated(): boolean {
    if (isElevatedCache !== null) return isElevatedCache;
    try {
      // "net session" only works for administrators.
      execFileSync('net', ['session'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
      isElevatedCache = true;
    } catch {
      isElevatedCache = false;
    }
    return isElevatedCache;
  }

  const SERVICE_SCRIPT = path.join(APP_ROOT, 'deploy', 'service-windows.ps1');
  function serviceCommand(action: string): string {
    let extra = PORT === 3000 ? '' : ` -Port ${PORT}`;
    const argv = process.argv.slice(2);
    // Keep extra server arguments (a custom data folder, say) for the service.
    if (action === 'Install' && argv.some((a, i) => a !== '--port' && argv[i - 1] !== '--port')) {
      const joined = argv.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
      extra += ` -ServerArgs '${joined.replace(/'/g, "''")}'`;
    }
    return `powershell -ExecutionPolicy Bypass -File "${SERVICE_SCRIPT}" -${action}${extra}`;
  }

  // This server's HTTPS address, if Tailscale serves it ("tailscale serve" proxying an
  // https:// address to this port). Phone alerts only work from an https:// page, so the
  // app links here when it was opened over plain http.
  let httpsUrlCache: { at: number; urls: string[] } | null = null;
  app.get('/api/server/https-url', async (req, res) => {
    if (!getActiveUser(req)) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    if (!httpsUrlCache || Date.now() - httpsUrlCache.at > 60_000) {
      const urls: string[] = [];
      const bin =
        resolveExecutable('tailscale', IS_WINDOWS ? ['C:\\Program Files\\Tailscale'] : []) || null;
      if (bin) {
        try {
          const { stdout } = await execFileAsync(bin, ['serve', 'status', '--json'], { timeout: 5000, windowsHide: true });
          const web = (JSON.parse(String(stdout || '{}')).Web || {}) as Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
          const mine = new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${PORT}/?$`, 'i');
          for (const [hostPort, cfg] of Object.entries(web)) {
            const root = cfg?.Handlers?.['/'];
            if (root?.Proxy && mine.test(root.Proxy)) {
              urls.push(`https://${hostPort.replace(/:443$/, '')}/`);
            }
          }
        } catch {
          // Tailscale not running or not serving: no address
        }
      }
      httpsUrlCache = { at: Date.now(), urls };
    }
    res.json({ ok: true, urls: httpsUrlCache.urls });
  });

  app.get('/api/server/service', async (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const supervised = process.env.MEDIAGRABBER_SUPERVISED === '1';
    if (!IS_WINDOWS || IS_PACKAGED_BINARY || !fs.existsSync(SERVICE_SCRIPT)) {
      return res.json({ available: false, supervised, platform: process.platform });
    }
    let status: any = {};
    try {
      const psBin = resolveExecutable('pwsh') || resolveExecutable('powershell') || 'powershell.exe';
      const { stdout } = await execFileAsync(
        psBin,
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SERVICE_SCRIPT, '-Status', '-Json', '-Port', String(PORT)],
        { cwd: APP_ROOT, timeout: 20000, windowsHide: true }
      );
      status = JSON.parse(String(stdout).trim().split(/\r?\n/).pop() || '{}');
    } catch {
      // leave status empty; the UI still offers the command
    }
    res.json({
      available: true,
      supervised,
      installed: Boolean(status.installed),
      task_name: status.task_name || (PORT === 3000 ? 'MediaGrabber' : `MediaGrabber-${PORT}`),
      task_state: status.task_state || '',
      elevated: isElevated(),
      install_command: serviceCommand('Install'),
      uninstall_command: serviceCommand('Uninstall'),
    });
  });

  app.post('/api/server/service/install', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    if (!IS_WINDOWS || IS_PACKAGED_BINARY || !fs.existsSync(SERVICE_SCRIPT)) {
      return res.status(400).json({ error: 'The service option is for Windows installs from a git checkout.' });
    }
    if (!isElevated()) {
      return res.status(400).json({
        error: 'MediaGrabber is not running as administrator, so it cannot install the service itself. Run the command shown on this page.',
        command: serviceCommand('Install'),
      });
    }
    // The install stops this server and starts the service in its place, so run it
    // through "start": it must not be a child of this process, or stopping the server
    // would stop the installer too.
    const psBin = resolveExecutable('pwsh') || resolveExecutable('powershell') || 'powershell.exe';
    const q = (a: string) => (/\s/.test(a) ? `"${a}"` : a);
    const serverArgs = process.argv.slice(2).map(q).join(' ') || `--port ${PORT}`;
    const logDir = path.join(APP_ROOT, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const installLog = path.join(logDir, 'service-install.log');
    const inner = `"${psBin}" -NoProfile -ExecutionPolicy Bypass -File "${SERVICE_SCRIPT}" -Install -Port ${PORT} -ServerArgs "${serverArgs.replace(/"/g, '\\"')}" > "${installLog}" 2>&1`;
    try {
      const child = spawn('cmd.exe', ['/d', '/s', '/c', `"start "" /b cmd /d /s /c "${inner}""`], {
        cwd: APP_ROOT,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      child.unref();
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Could not start the installer.' });
    }
    res.json({ ok: true, message: 'Installing the service. MediaGrabber restarts and the page reconnects in about 30 seconds.' });
  });

  app.post('/api/version/update', async (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }

    try {
      const settings = readJson<any>(SETTINGS_FILE, {});
      const selectedChannel: 'stable' | 'nightly' =
        req.body?.channel === 'stable' || req.body?.channel === 'nightly'
          ? req.body.channel
          : settings?.update_channel === 'stable' || settings?.update_channel === 'nightly'
          ? settings.update_channel
          : DEFAULT_UPDATE_CHANNEL;

      versionCacheByChannel.stable = { data: null, ts: 0 };
      versionCacheByChannel.nightly = { data: null, ts: 0 };
      const cwd = APP_ROOT;
      const current = CURRENT_APP_VERSION;

      void selectedChannel;
      void current;
      if (IS_PACKAGED_BINARY) {
        return res.status(400).json({
          ok: false,
          error: 'This install is a standalone binary. Update the fork from a git checkout instead.',
        });
      }
      const info = await resolveVersionInfo('stable', true);
      if (!info.update_available) {
        return res.status(400).json({
          ok: false,
          error: `Already up to date with ${UPDATE_REPO} (${UPDATE_BRANCH}).`,
        });
      }
      const { stdout: branchOut } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 5000 });
      if (branchOut.trim() !== UPDATE_BRANCH) {
        throw new Error(`The checkout is on "${branchOut.trim()}", not "${UPDATE_BRANCH}". Switch branches first.`);
      }
      const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd, timeout: 10000 });
      const changed = statusOut
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/dist-server\/server\.cjs$|dev-dist\//.test(l));
      if (changed.length > 0) {
        throw new Error(`Local code changes would be overwritten. Commit or stash them first: ${changed.join(', ')}`);
      }
      // Build output is rewritten by every build; put it back so the merge can't conflict.
      await execFileAsync('git', ['checkout', '--', 'dist-server/server.cjs'], { cwd, timeout: 10000 }).catch(() => {});
      // Fetch by URL so a remote named "origin" pointing elsewhere can never be used.
      await execFileAsync('git', ['fetch', `https://github.com/${UPDATE_REPO}.git`, UPDATE_BRANCH], { cwd, timeout: 60000 });
      await execFileAsync('git', ['merge', '--ff-only', 'FETCH_HEAD'], { cwd, timeout: 30000 });
      const targetTag = info.latest;

      const npmBin = IS_WINDOWS ? 'npm.cmd' : 'npm';
      await execFileAsync(
        npmBin,
        ['install', '--no-package-lock', '--legacy-peer-deps', '--include=dev'],
        { cwd, timeout: 120000, shell: IS_WINDOWS }
      );
      await execFileAsync(npmBin, ['run', 'build'], { cwd, timeout: 120000, shell: IS_WINDOWS });
      // Don't swallow this: a failed server build would leave the old server running
      // while the code claims to be updated.
      await execFileAsync(npmBin, ['run', 'build:server'], { cwd, timeout: 120000, shell: IS_WINDOWS });

      const comesBack = scheduleRestartAfterExit();
      res.json({
        ok: true,
        message: comesBack
          ? `Updated to ${targetTag} from ${UPDATE_REPO}. Restarting; the page reconnects in about 30 seconds.`
          : `Updated to ${targetTag} from ${UPDATE_REPO}. Restart MediaGrabber to load it.`,
      });
      if (comesBack) setTimeout(() => process.exit(0), 750);
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Update failed' });
    }
  });

  // ---- Health Check Endpoint ----
  app.get('/healthz', (_req, res) => {
    const jobs = Array.from(queue.values());
    res.json({
      status: 'ok',
      version: CURRENT_APP_VERSION,
      edition: APP_EDITION,
      update_repo: UPDATE_REPO,
      is_binary: IS_PACKAGED_BINARY,
      max_concurrent_downloads: getMaxConcurrentDownloads(),
      uptime_seconds: Math.round(process.uptime()),
      queue: {
        total: jobs.length,
        queued: jobs.filter((j) => j.status === 'queued').length,
        running: jobs.filter((j) => j.status === 'running').length,
        done: jobs.filter((j) => j.status === 'done').length,
        failed: jobs.filter((j) => j.status === 'failed').length,
      },
      active_processes: activeProcesses.size,
      timestamp: new Date().toISOString(),
    });
  });

  // ---- Signed "Send to Device" File Download (iOS / Cross-Device) ----
  app.post('/api/files/sign', (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const jobId = String(req.body?.job_id || '').trim();
    const rawFile = String(req.body?.file || '').trim();

    let candidatePath = rawFile;
    if (jobId) {
      const job = queue.get(jobId);
      if (!job || !job.file) {
        return res.status(404).json({ error: 'Completed job file not found.' });
      }
      candidatePath = job.file;
    }

    const settings = readJson<any>(SETTINGS_FILE, {});
    const safeFile = safePathWithinLibraries(candidatePath, settings);
    if (!safeFile || !fs.existsSync(safeFile)) {
      return res.status(404).json({ error: 'Media file not found on server.' });
    }
    const stat = fs.statSync(safeFile);
    if (!stat.isFile()) {
      return res.status(400).json({ error: 'Path is not a downloadable file.' });
    }

    const expMs = Date.now() + 3600_000; // Valid for 1 hour
    const sig = signDownloadToken(safeFile, expMs);
    const filename = path.basename(safeFile);
    const url = `/api/files/download?path=${encodeURIComponent(safeFile)}&exp=${expMs}&sig=${sig}`;
    res.json({
      url,
      filename,
      size_bytes: stat.size,
      expires_at: new Date(expMs).toISOString(),
    });
  });

  app.get('/api/files/download', (req, res) => {
    const rawPath = String(req.query.path || '');
    const expMs = Number(req.query.exp || 0);
    const sig = String(req.query.sig || '');
    const inline = req.query.inline === '1';

    const settings = readJson<any>(SETTINGS_FILE, {});
    const safeFile = safePathWithinLibraries(rawPath, settings);
    if (!safeFile || !verifyDownloadToken(safeFile, expMs, sig)) {
      return res.status(403).send('Invalid or expired download link.');
    }
    if (!fs.existsSync(safeFile) || !fs.statSync(safeFile).isFile()) {
      return res.status(404).send('File not found.');
    }

    if (!inline) {
      return res.download(safeFile, path.basename(safeFile));
    }

    const ext = path.extname(safeFile).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.mp4': 'video/mp4',
      '.m4v': 'video/mp4',
      '.webm': 'video/webm',
      '.mkv': 'video/x-matroska',
      '.mov': 'video/quicktime',
      '.mp3': 'audio/mpeg',
      '.m4a': 'audio/mp4',
      '.aac': 'audio/aac',
      '.flac': 'audio/flac',
      '.ogg': 'audio/ogg',
      '.opus': 'audio/ogg',
      '.wav': 'audio/wav',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
    };
    const contentType = mimeMap[ext] || 'application/octet-stream';
    const stat = fs.statSync(safeFile);
    const total = stat.size;
    const range = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `inline; filename="${path.basename(safeFile).replace(/"/g, '')}"`);

    if (range) {
      const m = range.match(/bytes=(\d+)-(\d*)/);
      if (!m) {
        return res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      }
      const start = parseInt(m[1], 10);
      const end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
      if (start >= total || start > end) {
        return res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(safeFile, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(safeFile).pipe(res);
  });

  // ---- YouTube RSS Channel Feeds & Auto-Grab Poller ----
  let ytFeedCache: { videos: YoutubeFeedVideo[]; ts: number } = { videos: [], ts: 0 };

  function isVideoAlreadySeenOrQueued(videoId: string, url: string): boolean {
    const idLower = videoId.toLowerCase();
    const urlLower = url.toLowerCase();
    if (fs.existsSync(ARCHIVE_FILE)) {
      const archiveContent = fs.readFileSync(ARCHIVE_FILE, 'utf-8').toLowerCase();
      if (archiveContent.includes(idLower) || archiveContent.includes(urlLower)) {
        return true;
      }
    }
    for (const qJob of queue.values()) {
      const qUrl = String(qJob.url || '').toLowerCase();
      if (qUrl === urlLower || qUrl.includes(idLower)) {
        return true;
      }
    }
    const history = readJson<any[]>(HISTORY_FILE, []);
    for (const h of history) {
      const hUrl = String(h?.url || '').toLowerCase();
      if (hUrl === urlLower || hUrl.includes(idLower)) {
        return true;
      }
    }
    return false;
  }

  let autoPollRunning = false;
  function runRollingDeletions() {
    const settings = readJson<any>(SETTINGS_FILE, {});
    for (const ch of readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, [])) {
      if (!ch.keep_latest || ch.keep_latest < 1) continue;
      try {
        const r = applyRollingDeletion(ch, ch.keep_latest, settings);
        for (const d of r.dirs) void triggerMediaRefresh(d, settings);
      } catch (err: any) {
        console.warn(`[rolling] ${ch.title}: ${err?.message || err}`);
      }
    }
  }
  async function pollYoutubeAutoDownloads(): Promise<{
    checked: number;
    queuedCount: number;
    channels: YoutubeFeedChannel[];
  }> {
    const channels = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []);
    if (autoPollRunning) {
      return { checked: 0, queuedCount: 0, channels };
    }
    autoPollRunning = true;
    let checked = 0;
    let queuedCount = 0;
    try {
      let dirty = false;
      for (const ch of channels) {
        if (!ch.auto_download) continue;
        checked++;
        try {
          const parsed = await fetchYoutubeChannelFeed(ch.channelId);
          const sinceMs = ch.auto_since ? new Date(ch.auto_since).getTime() : 0;
          const autoMode: 'video' | 'audio' = ch.auto_mode === 'audio' ? 'audio' : 'video';
          const feedTag: LibraryTag = isLibraryTag(ch.tag) ? ch.tag : defaultTagFor(autoMode);

          for (const vid of parsed.videos) {
            const pubMs = new Date(vid.published).getTime();
            if (sinceMs > 0 && Number.isFinite(pubMs) && pubMs <= sinceMs) {
              continue;
            }
            if (youtubeFeedSkipReason(ch, vid)) {
              continue;
            }
            if (isVideoAlreadySeenOrQueued(vid.videoId, vid.url)) {
              continue;
            }
            const jobId = crypto.randomUUID();
            const job: JobRecord = {
              job_id: jobId,
              url: vid.url,
              title: vid.title,
              uploader: ch.title || vid.channelTitle,
              mode: libraryTagMode(feedTag),
              tag: feedTag,
              drive: ch.drive || undefined,
              options: { playlist_mode: 'single' },
              engine: 'YOUTUBE',
              status: 'queued',
              progress: 0,
              file: null,
              thumbnail: vid.thumbnail || DEFAULT_YT_THUMB,
              output_dir: null,
              log: [`[auto-grab] Auto-queued new upload from ${ch.title}: ${vid.title}`],
              created_at: new Date().toISOString(),
            };
            queue.set(jobId, job);
            queuedCount++;
          }

          ch.last_checked_at = new Date().toISOString();
          dirty = true;
        } catch {
          // ignore single channel transient fetch errors
        }
      }
      if (dirty) {
        writeJson(YOUTUBE_FEEDS_FILE, channels);
      }
      if (queuedCount > 0) {
        persistQueue();
        scheduleQueueWorker();
        void sendPushNotification({
          title: 'YouTube Auto-Grab',
          body: `Queued ${queuedCount} new upload${queuedCount === 1 ? '' : 's'} from followed channels.`,
          tag: 'yt-auto-grab',
          url: '/',
        });
      }
      runRollingDeletions();
      return { checked, queuedCount, channels };
    } finally {
      autoPollRunning = false;
    }
  }

  app.get('/api/feeds/youtube', async (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const force = req.query.force === '1';
    const channels = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []);
    const now = Date.now();

    const byId = new Map(channels.map((c) => [c.channelId, c]));
    const withDownloadedFlag = (list: YoutubeFeedVideo[]) =>
      list
        .filter((v) => !youtubeFeedSkipReason(byId.get(v.channelId), v))
        .map((v) => ({ ...v, downloaded: isVideoAlreadySeenOrQueued(v.videoId, v.url) }));
    if (!force && ytFeedCache.videos.length > 0 && now - ytFeedCache.ts < 300_000) {
      return res.json({ channels, videos: withDownloadedFlag(ytFeedCache.videos) });
    }

    const results = await Promise.all(
      channels.map(async (ch) => {
        try {
          const parsed = await fetchYoutubeChannelFeed(ch.channelId);
          return parsed.videos;
        } catch {
          return [] as YoutubeFeedVideo[];
        }
      })
    );

    const videos = results
      .flat()
      .sort((a, b) => new Date(b.published).getTime() - new Date(a.published).getTime());

    ytFeedCache = { videos, ts: now };
    res.json({ channels, videos: withDownloadedFlag(videos) });
  });

  app.post('/api/feeds/youtube/add', async (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const raw = String(req.body?.channel || '').trim();
    if (!raw) {
      return res.status(400).json({ error: 'Enter a YouTube channel URL, @handle, or UC... ID.' });
    }

    try {
      const channelId = await resolveYoutubeChannelId(raw);
      const { channelTitle, videos } = await fetchYoutubeChannelFeed(channelId);
      const channels = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []);
      const existing = channels.find((c) => c.channelId === channelId);
      const savedChannel: YoutubeFeedChannel = existing || {
        channelId,
        title: channelTitle,
        addedAt: new Date().toISOString(),
        auto_download: false,
        auto_mode: isLibraryTag(req.body?.tag) ? libraryTagMode(req.body.tag) : 'video',
        ...(isLibraryTag(req.body?.tag) ? { tag: req.body.tag } : {}),
        ...(typeof req.body?.drive === 'string' && req.body.drive.trim() ? { drive: req.body.drive.trim() } : {}),
      };
      if (!existing) {
        channels.push(savedChannel);
        writeJson(YOUTUBE_FEEDS_FILE, channels);
      }
      ytFeedCache = { videos: [], ts: 0 };
      res.status(201).json({ ok: true, channel: savedChannel, sampleCount: videos.length });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Unable to resolve YouTube RSS feed.' });
    }
  });

  app.post('/api/feeds/youtube/:channelId/auto', (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const channelId = String(req.params.channelId || '').trim();
    const channels = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []);
    const target = channels.find((c) => c.channelId === channelId);
    if (!target) {
      return res.status(404).json({ error: 'Channel not found in subscriptions.' });
    }
    const nextEnabled = Boolean(req.body?.auto_download);
    const nextMode: 'video' | 'audio' = req.body?.auto_mode === 'audio' ? 'audio' : target.auto_mode === 'audio' && req.body?.auto_mode !== 'video' ? 'audio' : 'video';
    const wasEnabled = Boolean(target.auto_download);
    target.auto_download = nextEnabled;
    target.auto_mode = nextMode;
    if (isLibraryTag(req.body?.tag)) {
      target.tag = req.body.tag;
      target.auto_mode = libraryTagMode(req.body.tag);
    }
    if (typeof req.body?.drive === 'string') target.drive = req.body.drive.trim() || undefined;
    if (typeof req.body?.skip_shorts === 'boolean') target.skip_shorts = req.body.skip_shorts;
    if (typeof req.body?.skip_lyric === 'boolean') target.skip_lyric = req.body.skip_lyric;
    if (typeof req.body?.skip_words === 'string') target.skip_words = req.body.skip_words.slice(0, 500);
    if (typeof req.body?.only_words === 'string') target.only_words = req.body.only_words.slice(0, 500);
    let pruneNow = false;
    if (req.body?.keep_latest !== undefined) {
      const n = Math.floor(Number(req.body.keep_latest));
      const next = Number.isFinite(n) && n >= 1 ? Math.min(n, 10000) : undefined;
      pruneNow = Boolean(next) && next !== target.keep_latest;
      target.keep_latest = next;
    }
    if (nextEnabled && (!wasEnabled || !target.auto_since)) {
      // Only auto-grab uploads published after enabling Auto-Grab
      target.auto_since = new Date().toISOString();
    }
    writeJson(YOUTUBE_FEEDS_FILE, channels);
    let rolled = 0;
    if (pruneNow && target.keep_latest) {
      const settings = readJson<any>(SETTINGS_FILE, {});
      const r = applyRollingDeletion(target, target.keep_latest, settings);
      rolled = r.deleted;
      for (const d of r.dirs) void triggerMediaRefresh(d, settings);
    }
    res.json({ ok: true, channel: target, channels, rolled });
  });

  // What rolling deletion would remove if the channel kept only its newest `keep` videos.
  app.get('/api/feeds/youtube/:channelId/rolling', (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const channelId = String(req.params.channelId || '').trim();
    const ch = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []).find((c) => c.channelId === channelId);
    if (!ch) return res.status(404).json({ error: 'Channel not found in subscriptions.' });
    const keep = Math.floor(Number(req.query.keep));
    const plan = rollingDeletePlan(ch, Number.isFinite(keep) ? keep : 0, readJson<any>(SETTINGS_FILE, {}));
    res.json({
      ok: true,
      total: plan.total,
      remove: plan.remove.map((v) => ({ name: path.basename(v.path), date: v.dateText })),
    });
  });

  // The channel's folders on drives other than the one it saves to now, so the app can
  // offer to move them (Jellyfin shows a channel split across drives as two shows).
  app.get('/api/feeds/youtube/:channelId/folders', (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const channelId = String(req.params.channelId || '').trim();
    const ch = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []).find((c) => c.channelId === channelId);
    if (!ch) return res.status(404).json({ error: 'Channel not found in subscriptions.' });
    const settings = readJson<any>(SETTINGS_FILE, {});
    const tag = ch.tag || 'youtube';
    let target: { dir: string; drive: string };
    try {
      target = resolveTagDestination(tag, ch.drive, settings);
    } catch (err: any) {
      return res.json({ ok: true, folders: [], move: folderMoves.get(channelId) || null, error: err?.message });
    }
    res.json({
      ok: true,
      to_drive: target.drive,
      to_dir: target.dir,
      folders: findChannelFoldersElsewhere(ch, tag, target.drive, settings),
      move: folderMoves.get(channelId) || null,
    });
  });

  // Moves those folders into the drive the channel saves to now, merging with any folder
  // already there. Runs in the background (large videos across drives take a while).
  app.post('/api/feeds/youtube/:channelId/move-folders', (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const channelId = String(req.params.channelId || '').trim();
    const ch = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []).find((c) => c.channelId === channelId);
    if (!ch) return res.status(404).json({ error: 'Channel not found in subscriptions.' });
    if (folderMoves.get(channelId)?.status === 'running') {
      return res.json({ ok: true, move: folderMoves.get(channelId) });
    }
    if (Array.from(queue.values()).some((j) => j.status === 'running')) {
      return res.status(409).json({ error: 'A download is running. Try again when it finishes.' });
    }
    const settings = readJson<any>(SETTINGS_FILE, {});
    const tag = ch.tag || 'youtube';
    let target: { dir: string; drive: string };
    try {
      target = resolveTagDestination(tag, ch.drive, settings);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'No folder to move to.' });
    }
    const folders = findChannelFoldersElsewhere(ch, tag, target.drive, settings);
    if (folders.length === 0) {
      return res.json({ ok: true, move: null });
    }
    const state: FolderMoveState = { status: 'running', to_drive: target.drive, moved: 0, duplicates: 0, kept: [] };
    folderMoves.set(channelId, state);
    (async () => {
      try {
        for (const f of folders) {
          // Merge into the folder that already exists for this channel, else make one
          // named like the source.
          const existing = findChannelFoldersElsewhere(ch, tag, '', settings).find(
            (x) => x.drive === target.drive
          );
          const dest = existing ? existing.path : path.join(target.dir, path.basename(f.path));
          await mergeFolderInto(f.path, dest, state);
        }
        state.status = 'done';
      } catch (err: any) {
        state.status = 'error';
        state.error = err?.message || String(err);
      }
      state.finished_at = new Date().toISOString();
      console.log(
        `[mediagrabber] Moved ${ch.title} folders to ${target.drive}: ${state.moved} moved, ${state.duplicates} duplicates removed, ${state.kept.length} kept${state.error ? `, error: ${state.error}` : ''}`
      );
    })();
    res.json({ ok: true, move: state });
  });

  // Older uploads for "Show more". The RSS feed only has the latest 15, so this reads the
  // channel's Videos tab (which has no Shorts) through yt-dlp, a page at a time.
  app.get('/api/feeds/youtube/:channelId/more', async (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const channelId = String(req.params.channelId || '').trim();
    if (!/^UC[a-zA-Z0-9_-]{20,}$/.test(channelId)) {
      return res.status(400).json({ error: 'Invalid channel ID.' });
    }
    const ch = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []).find((c) => c.channelId === channelId);
    if (!ch) return res.status(404).json({ error: 'Channel not found in subscriptions.' });
    const offset = Math.max(0, Math.min(5000, Number(req.query.offset) || 0));
    const pageSize = 30;
    const ytdlpBin = resolveExecutable('yt-dlp');
    if (!ytdlpBin) return res.status(500).json({ error: 'yt-dlp is not installed.' });
    try {
      const { stdout } = await execFileAsync(
        ytdlpBin,
        [
          '--flat-playlist',
          '--dump-single-json',
          '--no-warnings',
          // Flat listings have no dates; this fills in YouTube's "3 weeks ago"-style ones.
          '--extractor-args',
          'youtubetab:approximate_date',
          '--playlist-items',
          `${offset + 1}:${offset + pageSize}`,
          `https://www.youtube.com/channel/${channelId}/videos`,
        ],
        { env: buildToolEnv(), timeout: 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true }
      );
      const data = JSON.parse(String(stdout));
      const entries: any[] = Array.isArray(data?.entries) ? data.entries : [];
      const videos = entries
        .filter((e) => e && /^[a-zA-Z0-9_-]{6,}$/.test(String(e.id || '')))
        .map((e): YoutubeFeedVideo => {
          const ts = Number(e.timestamp || e.release_timestamp || 0);
          const ud = String(e.upload_date || '');
          const published = ts
            ? new Date(ts * 1000).toISOString()
            : /^\d{8}$/.test(ud)
            ? `${ud.slice(0, 4)}-${ud.slice(4, 6)}-${ud.slice(6, 8)}T00:00:00Z`
            : '';
          return {
            videoId: String(e.id),
            channelId,
            channelTitle: ch.title,
            title: String(e.title || `YouTube Video ${e.id}`),
            url: `https://www.youtube.com/watch?v=${e.id}`,
            published,
            thumbnail: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`,
            isShort: false,
          };
        });
      const kept = videos
        .filter((v) => !youtubeFeedSkipReason(ch, v))
        .map((v) => ({ ...v, downloaded: isVideoAlreadySeenOrQueued(v.videoId, v.url) }));
      res.json({
        videos: kept,
        skipped: videos.length - kept.length,
        next_offset: offset + entries.length,
        done: entries.length < pageSize,
      });
    } catch (err: any) {
      const msg = String(err?.stderr || err?.message || '').split(/\r?\n/).find((l) => /ERROR/.test(l));
      res.status(502).json({ error: msg || 'Could not load older uploads from YouTube.' });
    }
  });

  app.post('/api/feeds/youtube/poll', async (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const result = await pollYoutubeAutoDownloads();
    res.json({ ok: true, ...result });
  });

  app.delete('/api/feeds/youtube/:channelId', (req, res) => {
    const active = getActiveUser(req);
    if (!active) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    const channelId = String(req.params.channelId || '').trim();
    const channels = readJson<YoutubeFeedChannel[]>(YOUTUBE_FEEDS_FILE, []);
    const filtered = channels.filter((c) => c.channelId !== channelId);
    writeJson(YOUTUBE_FEEDS_FILE, filtered);
    ytFeedCache = { videos: [], ts: 0 };
    res.json({ ok: true, channels: filtered });
  });

  // ---- Library folders (drives and tags) ----
  interface SimplifiarrSource {
    file: string;
    service: string;
    url: string;
    drives: number;
    modified: string;
  }
  let simplifiarrSourceCache: { ts: number; list: SimplifiarrSource[] } = { ts: 0, list: [] };

  // Finds Simplifiarr settings files: from Windows services running Simplifiarr
  // (their --Simplifiarr:DataPath, or the default ProgramData\Simplifiarr), from
  // ProgramData\Simplifiarr* folders, and from SIMPLIFIARR_SETTINGS. Newest first.
  async function findSimplifiarrSources(): Promise<SimplifiarrSource[]> {
    if (!IS_WINDOWS) return [];
    if (Date.now() - simplifiarrSourceCache.ts < 60_000) return simplifiarrSourceCache.list;
    const programData = process.env.ProgramData || 'C:\\ProgramData';
    const found = new Map<string, { file: string; service: string; url: string }>();
    const add = (dir: string, service = '', url = '') => {
      const file = path.join(dir, 'settings.json');
      const key = file.toLowerCase();
      if (!found.has(key) || (service && !found.get(key)!.service)) found.set(key, { file, service, url });
    };
    if (process.env.SIMPLIFIARR_SETTINGS) add(path.dirname(process.env.SIMPLIFIARR_SETTINGS), 'SIMPLIFIARR_SETTINGS');
    try {
      const psBin = resolveExecutable('pwsh') || resolveExecutable('powershell') || 'powershell.exe';
      const { stdout } = await execFileAsync(
        psBin,
        [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_Service | Where-Object { $_.PathName -match 'Simplifiarr' } | ForEach-Object { $_.Name + '|' + $_.PathName }",
        ],
        { timeout: 15000, windowsHide: true }
      );
      for (const line of stdout.split(/\r?\n/)) {
        const [name, ...rest] = line.split('|');
        const cmd = rest.join('|');
        if (!name || !cmd) continue;
        const dataArg = cmd.match(/--Simplifiarr:DataPath=(?:"([^"]+)"|(\S+))/i);
        const urlArg = cmd.match(/Url=(\S+)/i);
        add(dataArg ? dataArg[1] || dataArg[2] : path.join(programData, 'Simplifiarr'), name.trim(), urlArg ? urlArg[1] : '');
      }
    } catch {
      // no PowerShell or no access: fall back to the folder scan below
    }
    try {
      for (const entry of fs.readdirSync(programData, { withFileTypes: true })) {
        if (entry.isDirectory() && /^simplifiarr/i.test(entry.name)) add(path.join(programData, entry.name));
      }
    } catch {
      // ignore
    }
    const list: SimplifiarrSource[] = [];
    for (const meta of found.values()) {
      const file = path.resolve(meta.file);
      try {
        const stat = fs.statSync(file);
        const sx = JSON.parse(fs.readFileSync(file, 'utf-8'));
        const drives = Array.isArray(sx?.DriveProfiles) ? sx.DriveProfiles.length : 0;
        list.push({ file, service: meta.service, url: meta.url, drives, modified: stat.mtime.toISOString() });
      } catch {
        // missing or unreadable
      }
    }
    list.sort((a, b) => b.modified.localeCompare(a.modified));
    simplifiarrSourceCache = { ts: Date.now(), list };
    return list;
  }

  app.get('/api/libraries', async (req, res) => {
    if (!getActiveUser(req)) return res.status(401).json({ error: 'Sign in required.' });
    const settings = readJson<any>(SETTINGS_FILE, {});
    const cfg = getLibraryConfig(settings);
    const sources = await findSimplifiarrSources();
    res.json({
      tags: getLibraryTags(settings),
      drives: cfg.drives,
      defaults: cfg.defaults,
      not_saved_yet: cfg.migrated,
      simplifiarr_available: sources.length > 0,
      simplifiarr_sources: sources,
    });
  });

  app.post('/api/libraries', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') return res.status(403).json({ error: 'Administrator privileges required.' });

    // Custom tags (e.g. Simplifiarr custom libraries) come with the drives.
    const customTags: { id: string; label: string; layout: LibraryLayout }[] = [];
    for (const t of Array.isArray(req.body?.custom_tags) ? req.body.custom_tags : []) {
      const label = String(t?.label || '').trim();
      if (!label || !isLibraryLayout(t?.layout)) continue;
      const id = typeof t?.id === 'string' && t.id.startsWith('custom-') ? t.id : customTagId(label);
      if (LIBRARY_TAGS.some((b) => b.id === id) || customTags.some((c) => c.id === id)) continue;
      customTags.push({ id, label, layout: t.layout });
    }
    const allTags: { id: string; label: string }[] = [...LIBRARY_TAGS, ...customTags];

    const rawDrives: any[] = Array.isArray(req.body?.drives) ? req.body.drives : [];
    const names = new Set<string>();
    const drives: LibraryDrive[] = [];
    for (const d of rawDrives) {
      const name = String(d?.name || '').trim();
      if (!name) return res.status(400).json({ error: 'Every drive needs a name.' });
      if (names.has(name.toLowerCase())) return res.status(400).json({ error: `Two drives are named "${name}".` });
      names.add(name.toLowerCase());
      const paths: LibraryDrive['paths'] = {};
      for (const t of allTags) {
        const raw = String(d?.paths?.[t.id] || '').trim();
        if (!raw) continue;
        const safe = isSafeLibraryBasePath(raw);
        if (!safe) {
          return res.status(400).json({ error: `${name} > ${t.label}: that folder is not allowed (system folder or drive root).` });
        }
        paths[t.id] = safe;
      }
      drives.push({ name, root: String(d?.root || '').trim(), enabled: d?.enabled !== false, paths });
    }
    if (drives.length === 0) return res.status(400).json({ error: 'Add at least one drive.' });
    const defaults: LibraryConfig['defaults'] = {};
    for (const t of allTags) {
      const want = String(req.body?.defaults?.[t.id] || '').trim();
      if (want && drives.some((d) => d.name === want)) defaults[t.id] = want;
    }
    const settings = readJson<any>(SETTINGS_FILE, {});
    settings.library_drives = drives;
    settings.library_tag_defaults = defaults;
    settings.library_custom_tags = customTags;
    writeJson(SETTINGS_FILE, settings);
    res.json({ ok: true, drives, defaults, tags: getLibraryTags(settings) });
  });

  // Reads Simplifiarr's drive profiles and maps them to MediaGrabber drives and tags.
  // Nothing is saved; the page shows the result for review first.
  app.get('/api/libraries/simplifiarr', async (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') return res.status(403).json({ error: 'Administrator privileges required.' });
    const sources = await findSimplifiarrSources();
    const wanted = String(req.query.source || '').trim();
    // Only files that were found as Simplifiarr settings can be read.
    const source = wanted ? sources.find((s) => s.file.toLowerCase() === path.resolve(wanted).toLowerCase()) : sources[0];
    if (!source) return res.status(404).json({ error: 'No Simplifiarr settings were found on this PC.' });
    try {
      const sx = JSON.parse(fs.readFileSync(source.file, 'utf-8'));
      const profiles: any[] = Array.isArray(sx?.DriveProfiles) ? sx.DriveProfiles : [];
      const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');

      // Simplifiarr custom libraries: { Id, Name, Kind }. A name that matches a
      // built-in tag (YouTube, Music Videos...) fills that tag; others become custom tags.
      const libKinds: Record<string, LibraryLayout> = {
        movies: 'movie',
        movie: 'movie',
        tv: 'episode',
        videos: 'episode',
        video: 'episode',
        music: 'album',
        audiobooks: 'audiobook',
        books: 'audiobook',
        podcasts: 'podcast',
      };
      const customTags: { id: string; label: string; layout: LibraryLayout }[] = [];
      const tagForCustom = new Map<string, string>();
      for (const lib of Array.isArray(sx?.CustomLibraries) ? sx.CustomLibraries : []) {
        const name = String(lib?.Name || '').trim();
        const id = String(lib?.Id || '').trim();
        if (!name || !id) continue;
        const builtin = LIBRARY_TAGS.find((t) => norm(t.label) === norm(name) || norm(t.id) === norm(name));
        if (builtin) {
          tagForCustom.set(id, builtin.id);
          continue;
        }
        const tagId = customTagId(name);
        const layout = libKinds[norm(String(lib?.Kind || ''))] || 'episode';
        if (!customTags.some((c) => c.id === tagId)) customTags.push({ id: tagId, label: name, layout });
        tagForCustom.set(id, tagId);
      }

      const drives: LibraryDrive[] = profiles.map((dp) => {
        const paths: LibraryDrive['paths'] = {};
        const put = (tag: string, value: unknown) => {
          const v = String(value || '').trim();
          if (v) paths[tag] = v;
        };
        put('movies', dp.MovieLibraryPath);
        put('tv', dp.TvLibraryPath);
        put('music', dp.MusicLibraryPath);
        put('audiobooks', dp.AudiobookLibraryPath);
        for (const [key, folders] of Object.entries<any>(dp.CustomFolders || {})) {
          // Keyed by library Id; older versions keyed by name.
          const byName = LIBRARY_TAGS.find((t) => norm(t.label) === norm(key) || norm(t.id) === norm(key));
          const tag = tagForCustom.get(key) || byName?.id;
          if (tag) put(tag, folders?.LibraryPath);
        }
        return {
          name: String(dp.Name || dp.DriveRoot || 'Drive'),
          root: String(dp.DriveRoot || ''),
          enabled: dp.Enabled !== false,
          paths,
        };
      });
      res.json({ ok: true, source: source.file, drives, custom_tags: customTags });
    } catch (err: any) {
      res.status(400).json({ error: `Could not read Simplifiarr settings: ${err?.message || err}` });
    }
  });

  // ---- Spotify feeds ----
  // Playlists are read from Spotify's public embed page (no key needed).
  // Artists need the Spotify Web API (free Client ID/Secret from developer.spotify.com),
  // since that is the only way to see an artist's new releases.
  interface SpotifyFeed {
    id: string;
    kind: 'playlist' | 'artist';
    title: string;
    image: string;
    url: string;
    addedAt: string;
    auto_download: boolean;
    tag?: LibraryTag;
    drive?: string;
    auto_since?: string;
    last_checked_at?: string;
    last_error?: string;
    seen: string[];
  }
  interface SpotifyFeedItem {
    id: string;
    feedId: string;
    title: string;
    subtitle: string;
    url: string;
    image: string;
    date?: string;
  }

  const SPOTIFY_FEEDS_FILE = path.join(STATE_DIR, 'spotify_feeds.json');
  const spotifyItemCache = new Map<string, { ts: number; title: string; image: string; items: SpotifyFeedItem[] }>();
  let spotifyToken: { value: string; expires: number } | null = null;

  function parseSpotifyUrl(raw: string): { kind: 'playlist' | 'artist'; id: string } | null {
    const m = String(raw || '').trim().match(/(?:open\.spotify\.com\/(?:intl-[a-z]{2}\/)?|spotify:)(playlist|artist)[/:]([A-Za-z0-9]{10,40})/i);
    if (!m) return null;
    return { kind: m[1].toLowerCase() as 'playlist' | 'artist', id: m[2] };
  }

  async function fetchSpotifyPlaylist(id: string) {
    const resp = await fetch(`https://open.spotify.com/embed/playlist/${encodeURIComponent(id)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Accept-Language': 'en' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) throw new Error(`Spotify returned HTTP ${resp.status} for this playlist.`);
    const html = await resp.text();
    const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (!m) throw new Error('Could not read this playlist from Spotify (is it public?).');
    const entity = JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
    if (!entity || !Array.isArray(entity.trackList)) throw new Error('This Spotify playlist has no readable tracks.');
    const images: any[] = entity.visualIdentity?.image || entity.coverArt?.sources || [];
    const image = [...images].sort((a, b) => (b.maxWidth || b.width || 0) - (a.maxWidth || a.width || 0))[0]?.url || '';
    const items: SpotifyFeedItem[] = entity.trackList
      .map((t: any) => {
        const trackId = String(t.uri || '').split(':').pop() || '';
        return {
          id: trackId,
          feedId: id,
          title: String(t.title || ''),
          subtitle: String(t.subtitle || ''),
          url: `https://open.spotify.com/track/${trackId}`,
          image,
        };
      })
      .filter((t: SpotifyFeedItem) => t.id);
    return { title: String(entity.name || entity.title || 'Spotify playlist'), image, items };
  }

  async function getSpotifyToken(): Promise<string> {
    if (spotifyToken && spotifyToken.expires > Date.now() + 60_000) return spotifyToken.value;
    const settings = readJson<any>(SETTINGS_FILE, {});
    const clientId = String(settings.spotify_client_id || '').trim();
    const clientSecret = String(settings.spotify_client_secret || '').trim();
    if (!clientId || !clientSecret) {
      throw new Error('Following an artist needs a Spotify Client ID and Secret (add them on the Home page under Spotify keys).');
    }
    const resp = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) throw new Error(`Spotify rejected the Client ID/Secret (HTTP ${resp.status}).`);
    const data: any = await resp.json();
    spotifyToken = { value: String(data.access_token), expires: Date.now() + Number(data.expires_in || 3600) * 1000 };
    return spotifyToken.value;
  }

  async function fetchSpotifyArtist(id: string) {
    const token = await getSpotifyToken();
    const get = async (url: string) => {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`Spotify API returned HTTP ${r.status}.`);
      return r.json() as Promise<any>;
    };
    const artist = await get(`https://api.spotify.com/v1/artists/${encodeURIComponent(id)}`);
    const albums = await get(
      `https://api.spotify.com/v1/artists/${encodeURIComponent(id)}/albums?include_groups=album,single&limit=20`
    );
    const image = artist.images?.[0]?.url || '';
    const items: SpotifyFeedItem[] = (albums.items || [])
      .map((a: any) => ({
        id: String(a.id),
        feedId: id,
        title: String(a.name || ''),
        subtitle: `${a.album_type === 'single' ? 'Single' : 'Album'} · ${a.release_date || ''}`,
        url: a.external_urls?.spotify || `https://open.spotify.com/album/${a.id}`,
        image: a.images?.[0]?.url || image,
        date: String(a.release_date || ''),
      }))
      .sort((a: SpotifyFeedItem, b: SpotifyFeedItem) => String(b.date).localeCompare(String(a.date)));
    return { title: String(artist.name || 'Spotify artist'), image, items };
  }

  async function loadSpotifyFeed(feed: Pick<SpotifyFeed, 'id' | 'kind'>, force = false) {
    const key = `${feed.kind}:${feed.id}`;
    const cached = spotifyItemCache.get(key);
    if (!force && cached && Date.now() - cached.ts < 300_000) return cached;
    const data = feed.kind === 'playlist' ? await fetchSpotifyPlaylist(feed.id) : await fetchSpotifyArtist(feed.id);
    const entry = { ts: Date.now(), ...data };
    spotifyItemCache.set(key, entry);
    return entry;
  }

  function queueSpotifyJob(item: SpotifyFeedItem, feedTitle: string, tag: LibraryTag = 'music', drive?: string): void {
    const jobId = crypto.randomUUID();
    const job: JobRecord = {
      job_id: jobId,
      url: item.url,
      title: item.title,
      uploader: item.subtitle || feedTitle,
      mode: 'audio',
      tag: libraryTagMode(tag) === 'audio' ? tag : 'music',
      drive,
      options: { playlist_mode: 'single' },
      engine: 'SPOTIFY',
      status: 'queued',
      progress: 0,
      file: null,
      thumbnail: item.image || DEFAULT_YT_THUMB,
      output_dir: null,
      log: [`[auto-grab] Auto-queued from Spotify feed ${feedTitle}: ${item.title}`],
      created_at: new Date().toISOString(),
    };
    queue.set(jobId, job);
  }

  let spotifyPollRunning = false;
  async function pollSpotifyFeeds(): Promise<number> {
    if (spotifyPollRunning) return 0;
    spotifyPollRunning = true;
    let queuedCount = 0;
    try {
      const feeds = readJson<SpotifyFeed[]>(SPOTIFY_FEEDS_FILE, []);
      for (const feed of feeds) {
        if (!feed.auto_download) continue;
        try {
          const data = await loadSpotifyFeed(feed, true);
          const seen = new Set(feed.seen || []);
          const since = feed.auto_since ? feed.auto_since.slice(0, 10) : '';
          for (const item of data.items) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            // Artists: only releases dated on or after the day Auto-Grab was turned on.
            if (feed.kind === 'artist' && since && item.date && item.date < since) continue;
            if (isVideoAlreadySeenOrQueued(item.id, item.url)) continue;
            queueSpotifyJob(item, feed.title, isLibraryTag(feed.tag) ? feed.tag : 'music', feed.drive);
            queuedCount++;
          }
          feed.seen = [...seen];
          feed.last_error = undefined;
        } catch (err: any) {
          feed.last_error = String(err?.message || err);
        }
        feed.last_checked_at = new Date().toISOString();
      }
      writeJson(SPOTIFY_FEEDS_FILE, feeds);
      if (queuedCount > 0) {
        persistQueue();
        scheduleQueueWorker();
      }
      return queuedCount;
    } finally {
      spotifyPollRunning = false;
    }
  }

  function publicSpotifyFeed(f: SpotifyFeed) {
    const { seen, ...rest } = f;
    return { ...rest, seen_count: (seen || []).length };
  }

  app.get('/api/feeds/spotify', async (req, res) => {
    if (!getActiveUser(req)) return res.status(401).json({ error: 'Sign in required.' });
    const force = req.query.force === '1';
    const feeds = readJson<SpotifyFeed[]>(SPOTIFY_FEEDS_FILE, []);
    const settings = readJson<any>(SETTINGS_FILE, {});
    const results = await Promise.all(
      feeds.map(async (f) => {
        try {
          const data = await loadSpotifyFeed(f, force);
          // Playlists list tracks oldest-added first; show the newest additions first.
          const items = f.kind === 'playlist' ? [...data.items].reverse() : data.items;
          return {
            feed: publicSpotifyFeed(f),
            items: items.slice(0, 200).map((it) => ({
              ...it,
              downloaded: isVideoAlreadySeenOrQueued(it.id, it.url),
            })),
            error: null as string | null,
          };
        } catch (err: any) {
          return { feed: publicSpotifyFeed(f), items: [], error: String(err?.message || err) };
        }
      })
    );
    res.json({
      feeds: results,
      has_credentials: Boolean(settings.spotify_client_id && settings.spotify_client_secret),
    });
  });

  app.post('/api/feeds/spotify/add', async (req, res) => {
    if (!getActiveUser(req)) return res.status(401).json({ error: 'Sign in required.' });
    const parsed = parseSpotifyUrl(String(req.body?.url || ''));
    if (!parsed) {
      return res.status(400).json({ error: 'Paste a Spotify playlist or artist link (open.spotify.com/playlist/… or /artist/…).' });
    }
    try {
      const data = await loadSpotifyFeed(parsed, true);
      const feeds = readJson<SpotifyFeed[]>(SPOTIFY_FEEDS_FILE, []);
      let feed = feeds.find((f) => f.id === parsed.id && f.kind === parsed.kind);
      if (!feed) {
        feed = {
          id: parsed.id,
          kind: parsed.kind,
          title: data.title,
          image: data.image,
          url: `https://open.spotify.com/${parsed.kind}/${parsed.id}`,
          addedAt: new Date().toISOString(),
          auto_download: false,
          tag: isLibraryTag(req.body?.tag) && libraryTagMode(req.body.tag) === 'audio' ? req.body.tag : 'music',
          ...(typeof req.body?.drive === 'string' && req.body.drive.trim() ? { drive: req.body.drive.trim() } : {}),
          // What is there today counts as seen; Auto-Grab only picks up what is added later.
          seen: data.items.map((i) => i.id),
        };
        feeds.push(feed);
        writeJson(SPOTIFY_FEEDS_FILE, feeds);
      }
      res.status(201).json({ ok: true, feed: publicSpotifyFeed(feed) });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Could not read that Spotify link.' });
    }
  });

  app.post('/api/feeds/spotify/:kind/:id/auto', (req, res) => {
    if (!getActiveUser(req)) return res.status(401).json({ error: 'Sign in required.' });
    const feeds = readJson<SpotifyFeed[]>(SPOTIFY_FEEDS_FILE, []);
    const feed = feeds.find((f) => f.id === req.params.id && f.kind === req.params.kind);
    if (!feed) return res.status(404).json({ error: 'Feed not found.' });
    if ('auto_download' in (req.body || {})) {
      const next = Boolean(req.body?.auto_download);
      if (next && !feed.auto_download) feed.auto_since = new Date().toISOString();
      feed.auto_download = next;
    }
    if (isLibraryTag(req.body?.tag) && libraryTagMode(req.body.tag) === 'audio') feed.tag = req.body.tag;
    if (typeof req.body?.drive === 'string') feed.drive = req.body.drive.trim() || undefined;
    writeJson(SPOTIFY_FEEDS_FILE, feeds);
    res.json({ ok: true, feed: publicSpotifyFeed(feed) });
  });

  app.delete('/api/feeds/spotify/:kind/:id', (req, res) => {
    if (!getActiveUser(req)) return res.status(401).json({ error: 'Sign in required.' });
    const feeds = readJson<SpotifyFeed[]>(SPOTIFY_FEEDS_FILE, []);
    writeJson(
      SPOTIFY_FEEDS_FILE,
      feeds.filter((f) => !(f.id === req.params.id && f.kind === req.params.kind))
    );
    spotifyItemCache.delete(`${req.params.kind}:${req.params.id}`);
    res.json({ ok: true });
  });

  app.post('/api/feeds/spotify/credentials', (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') return res.status(403).json({ error: 'Administrator privileges required.' });
    const settings = readJson<any>(SETTINGS_FILE, {});
    settings.spotify_client_id = String(req.body?.client_id || '').trim();
    settings.spotify_client_secret = String(req.body?.client_secret || '').trim();
    writeJson(SETTINGS_FILE, settings);
    spotifyToken = null;
    res.json({ ok: true, has_credentials: Boolean(settings.spotify_client_id && settings.spotify_client_secret) });
  });

  // One button / one timer checks every feed.
  app.post('/api/feeds/poll', async (req, res) => {
    if (!getActiveUser(req)) return res.status(401).json({ error: 'Sign in required.' });
    const yt = await pollYoutubeAutoDownloads();
    const sp = await pollSpotifyFeeds();
    res.json({ ok: true, queued: yt.queuedCount + sp });
  });

  // Poll YouTube and Spotify Auto-Grab feeds every 15 minutes
  setInterval(() => {
    void pollYoutubeAutoDownloads();
    void pollSpotifyFeeds();
  }, 15 * 60_000);
  setTimeout(() => {
    void pollYoutubeAutoDownloads();
    void pollSpotifyFeeds();
  }, 30_000);

  // ---- Pre-Flight Dependency Health Check & 1-Click Tool Updater ----
  async function probeToolVersion(bin: string | null, args: string[]): Promise<string | null> {
    if (!bin) return null;
    try {
      const { stdout, stderr } = await execFileAsync(bin, args, {
        timeout: 4500,
        env: buildToolEnv(),
      });
      const firstLine = (stdout || stderr || '')
        .split(/[\r\n]+/)
        .map((l) => l.trim())
        .find(Boolean);
      return firstLine ? firstLine.slice(0, 96) : 'installed';
    } catch {
      return 'installed';
    }
  }

  async function buildDependencyHealthReport() {
    const platform: 'windows' | 'linux' | 'darwin' = IS_WINDOWS
      ? 'windows'
      : process.platform === 'darwin'
      ? 'darwin'
      : 'linux';

    const ytdlpPath = resolveExecutable('yt-dlp');
    const ffmpegPath = resolveExecutable('ffmpeg');
    const spotdlPath = resolveExecutable('spotdl');
    const gallerydlPath = resolveExecutable('gallery-dl');
    const denoPath = resolveExecutable('deno');
    const grabCmd = resolveGrabCommand();

    const [ytdlpVer, ffmpegVer, spotdlVer, gallerydlVer, denoVer] = await Promise.all([
      probeToolVersion(ytdlpPath, ['--version']),
      probeToolVersion(ffmpegPath, ['-version']),
      probeToolVersion(spotdlPath, ['--version']),
      probeToolVersion(gallerydlPath, ['--version']),
      probeToolVersion(denoPath, ['--version']),
    ]);

    const tools = [
      {
        id: 'yt-dlp',
        name: 'yt-dlp',
        required: true,
        installed: Boolean(ytdlpPath),
        path: ytdlpPath,
        version: ytdlpVer,
        updatable: true,
        install_hint: IS_WINDOWS
          ? 'winget install yt-dlp.yt-dlp'
          : 'python3 -m pip install --user --upgrade yt-dlp',
      },
      {
        id: 'ffmpeg',
        name: 'FFmpeg',
        required: true,
        installed: Boolean(ffmpegPath),
        path: ffmpegPath,
        version: ffmpegVer,
        updatable: false,
        install_hint: IS_WINDOWS ? 'winget install Gyan.FFmpeg' : 'sudo apt install -y ffmpeg',
      },
      {
        id: 'spotdl',
        name: 'spotdl',
        required: true,
        installed: Boolean(spotdlPath),
        path: spotdlPath,
        version: spotdlVer,
        updatable: true,
        install_hint: IS_WINDOWS
          ? 'python -m pip install --upgrade spotdl'
          : 'python3 -m pip install --user --upgrade spotdl',
      },
      {
        id: 'gallery-dl',
        name: 'gallery-dl',
        required: true,
        installed: Boolean(gallerydlPath),
        path: gallerydlPath,
        version: gallerydlVer,
        updatable: true,
        install_hint: IS_WINDOWS
          ? 'python -m pip install --upgrade gallery-dl'
          : 'python3 -m pip install --user --upgrade gallery-dl',
      },
      {
        id: 'deno',
        name: 'Deno (YouTube EJS)',
        required: false,
        installed: Boolean(denoPath),
        path: denoPath,
        version: denoVer,
        updatable: false,
        install_hint: IS_WINDOWS
          ? 'winget install DenoLand.Deno'
          : 'curl -fsSL https://deno.land/install.sh | sh',
      },
      {
        id: 'grab',
        name: IS_WINDOWS ? 'grab.ps1 Wrapper' : 'grab Wrapper',
        required: true,
        installed: Boolean(grabCmd?.scriptPath),
        path: grabCmd?.scriptPath || null,
        version: grabCmd?.scriptPath ? (IS_WINDOWS ? 'PowerShell' : 'Bash') : null,
        updatable: false,
        install_hint: IS_WINDOWS ? 'Included in app root as grab.ps1' : 'Install grab to /usr/local/bin/grab',
      },
    ];

    return {
      platform,
      checked_at: new Date().toISOString(),
      tools,
    };
  }

  async function runPipUpgrade(pkg: 'yt-dlp' | 'spotdl' | 'gallery-dl'): Promise<{ ok: boolean; output: string }> {
    const pyBin = resolveExecutable('python3') || resolveExecutable('python');
    if (!pyBin) {
      return { ok: false, output: `python${IS_WINDOWS ? '' : '3'} not found in PATH.` };
    }
    const baseArgs = IS_WINDOWS
      ? ['-m', 'pip', 'install', '--upgrade', pkg]
      : ['-m', 'pip', 'install', '--user', '--upgrade', pkg];
    try {
      const { stdout, stderr } = await execFileAsync(pyBin, baseArgs, {
        timeout: 90000,
        env: buildToolEnv(),
      });
      return { ok: true, output: (stdout || stderr || `Upgraded ${pkg} via pip.`).trim() };
    } catch (err: any) {
      const msg = `${err?.stderr || ''} ${err?.stdout || ''} ${err?.message || ''}`;
      if (!IS_WINDOWS && /externally-managed-environment|PEP\s*668/i.test(msg)) {
        try {
          const { stdout, stderr } = await execFileAsync(
            pyBin,
            ['-m', 'pip', 'install', '--user', '--break-system-packages', '--upgrade', pkg],
            { timeout: 90000, env: buildToolEnv() }
          );
          return { ok: true, output: (stdout || stderr || `Upgraded ${pkg} via pip.`).trim() };
        } catch (err2: any) {
          return {
            ok: false,
            output: (err2?.stderr || err2?.stdout || err2?.message || `pip upgrade failed for ${pkg}`).trim(),
          };
        }
      }
      return { ok: false, output: msg.trim() };
    }
  }

  app.get('/api/server/dependencies', async (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const report = await buildDependencyHealthReport();
    res.json(report);
  });

  app.post('/api/server/dependencies/update', async (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const rawTool = String(req.body?.tool || 'yt-dlp').trim();
    const ALLOWED = new Set(['yt-dlp', 'spotdl', 'gallery-dl', 'all']);
    if (!ALLOWED.has(rawTool)) {
      return res.status(400).json({ error: 'Invalid dependency target.' });
    }

    const targets: ('yt-dlp' | 'spotdl' | 'gallery-dl')[] =
      rawTool === 'all'
        ? ['yt-dlp', 'spotdl', 'gallery-dl']
        : [rawTool as 'yt-dlp' | 'spotdl' | 'gallery-dl'];

    const logs: string[] = [];
    const updated: string[] = [];
    const failed: string[] = [];

    for (const tool of targets) {
      if (tool === 'yt-dlp') {
        const ytdlpBin = resolveExecutable('yt-dlp');
        let done = false;
        if (ytdlpBin) {
          try {
            const { stdout, stderr } = await execFileAsync(ytdlpBin, ['-U'], {
              timeout: 60000,
              env: buildToolEnv(),
            });
            const out = (stdout || stderr || '').trim();
            logs.push(`[yt-dlp -U]\n${out || 'OK'}`);
            if (!/installed .* via pip|package manager|cannot update/i.test(out)) {
              done = true;
            }
          } catch (err: any) {
            const out = `${err?.stdout || ''}\n${err?.stderr || ''}\n${err?.message || ''}`.trim();
            logs.push(`[yt-dlp -U]\n${out}`);
          }
        }
        if (!done) {
          const pipRes = await runPipUpgrade('yt-dlp');
          logs.push(`[pip upgrade yt-dlp]\n${pipRes.output}`);
          done = pipRes.ok;
          if (!done && IS_WINDOWS) {
            const wingetBin = resolveExecutable('winget');
            if (wingetBin) {
              try {
                const { stdout, stderr } = await execFileAsync(
                  wingetBin,
                  ['upgrade', '--id', 'yt-dlp.yt-dlp', '--accept-source-agreements', '--accept-package-agreements'],
                  { timeout: 90000, env: buildToolEnv() }
                );
                logs.push(`[winget upgrade yt-dlp]\n${(stdout || stderr || 'OK').trim()}`);
                done = true;
              } catch (errW: any) {
                logs.push(`[winget upgrade yt-dlp]\n${errW?.message || 'failed'}`);
              }
            }
          }
        }
        if (done) updated.push(tool);
        else failed.push(tool);
      } else {
        const pipRes = await runPipUpgrade(tool);
        logs.push(`[pip upgrade ${tool}]\n${pipRes.output}`);
        if (pipRes.ok) updated.push(tool);
        else failed.push(tool);
      }
    }

    const report = await buildDependencyHealthReport();
    res.json({
      ok: updated.length > 0 && failed.length === 0,
      updated,
      failed,
      log: logs.join('\n\n'),
      report,
    });
  });

  // ---- Web Push Notifications ----
  app.get('/api/notifications/vapid-public-key', (_req, res) => {
    try {
      const keys = ensureWebPushConfigured();
      res.json({ publicKey: keys.publicKey });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to load VAPID public key' });
    }
  });

  app.get('/api/notifications/status', (_req, res) => {
    try {
      const keys = ensureWebPushConfigured();
      const subs = readJson<webpush.PushSubscription[]>(PUSH_SUBS_FILE, []);
      res.json({
        configured: true,
        publicKey: keys.publicKey,
        subscriptionCount: Array.isArray(subs) ? subs.length : 0,
      });
    } catch (err: any) {
      res.status(500).json({ configured: false, error: err?.message || 'Push unavailable' });
    }
  });

  const handlePushSubscribe = (req: express.Request, res: express.Response) => {
    const sub = req.body as webpush.PushSubscription | undefined;
    if (!sub || typeof sub.endpoint !== 'string' || !sub.endpoint) {
      return res.status(400).json({ error: 'Valid PushSubscription payload is required.' });
    }
    ensureDirs();
    const subs = readJson<webpush.PushSubscription[]>(PUSH_SUBS_FILE, []);
    const filtered = Array.isArray(subs)
      ? subs.filter((item) => item && item.endpoint !== sub.endpoint)
      : [];
    filtered.push(sub);
    writeJson(PUSH_SUBS_FILE, filtered);
    res.status(201).json({ ok: true, subscriptionCount: filtered.length });
  };

  app.post('/api/notifications/subscribe', handlePushSubscribe);
  app.post('/api/subscribe', handlePushSubscribe);

  app.post('/api/notifications/unsubscribe', (req, res) => {
    const endpoint = String(req.body?.endpoint || '').trim();
    if (!endpoint) {
      return res.status(400).json({ error: 'endpoint is required' });
    }
    const subs = readJson<webpush.PushSubscription[]>(PUSH_SUBS_FILE, []);
    const filtered = Array.isArray(subs)
      ? subs.filter((item) => item && item.endpoint !== endpoint)
      : [];
    writeJson(PUSH_SUBS_FILE, filtered);
    res.json({ ok: true, subscriptionCount: filtered.length });
  });

  app.post('/api/notifications/test', async (_req, res) => {
    try {
      const result = await sendPushNotification({
        title: 'MediaGrabber',
        body: 'Push notifications are active for completed and failed downloads.',
        tag: 'mediagrabber-test',
        url: '/',
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to send test push notification' });
    }
  });

  // ---- v2.1 Source Bundle Export for Linux SSH Deployment ----
  app.get('/api/server/export-bundle', async (req, res) => {
    const active = getActiveUser(req);
    if (!active || active.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const bundleSourceRoot = fs.existsSync(path.join(BUNDLE_ROOT, 'package.json'))
      ? BUNDLE_ROOT
      : process.cwd();
    const format = req.query.format === 'tar.gz' ? 'tar.gz' : 'zip';
    const allowlist = [
      'package.json',
      'server.ts',
      'tsconfig.json',
      'vite.config.ts',
      'index.html',
      'metadata.json',
      'README.md',
      'WINDOWS.md',
      'LINUX.md',
      'HANDOFF.md',
      'LICENSE',
      '.env.example',
      '.gitignore',
      '.github',
      'src',
      'public',
      'deploy',
      'snap',
      'jellyfin-plugin',
      'grab',
      'grab.ps1',
    ].filter((item) => fs.existsSync(path.join(bundleSourceRoot, item)));

    try {
      if (format === 'tar.gz') {
        const outTar = path.join(os.tmpdir(), `mediagrabber-${BASE_APP_VERSION}.tar.gz`);
        await execFileAsync(
          'tar',
          [
            '-czf',
            outTar,
            '--exclude=node_modules',
            '--exclude=dist',
            '--exclude=dist-server',
            '--exclude=dist-exe',
            '--exclude=dist-deb',
            '--exclude=.git',
            '--exclude=.env',
            '--exclude=public/assets/aistudio',
            ...allowlist,
          ],
          { cwd: bundleSourceRoot, timeout: 15000 }
        );
        return res.download(outTar, `mediagrabber-${BASE_APP_VERSION}.tar.gz`);
      }

      const outZip = path.join(os.tmpdir(), `mediagrabber-${BASE_APP_VERSION}.zip`);
      const pyBin = resolveExecutable('python3') || resolveExecutable('python');
      if (pyBin) {
        const pyScript = `
import os, sys, zipfile
out_zip = sys.argv[1]
items = sys.argv[2:]
skip_dirs = {'node_modules', 'dist', 'dist-server', 'dist-exe', 'dist-deb', '.git', 'bin', 'obj', 'aistudio'}
with zipfile.ZipFile(out_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
    for item in items:
        if os.path.isfile(item):
            if item != '.env':
                zf.write(item, item)
        elif os.path.isdir(item):
            for root, dirs, files in os.walk(item):
                dirs[:] = [d for d in dirs if d not in skip_dirs]
                for f in files:
                    if f == '.env':
                        continue
                    fp = os.path.join(root, f)
                    zf.write(fp, fp)
`;
        await execFileAsync(pyBin, ['-c', pyScript, outZip, ...allowlist], {
          cwd: bundleSourceRoot,
          timeout: 15000,
        });
      } else if (IS_WINDOWS) {
        const psBin = resolveExecutable('pwsh') || resolveExecutable('powershell') || 'powershell.exe';
        const quotedItems = allowlist.map((i) => `'${i.replace(/'/g, "''")}'`).join(',');
        await execFileAsync(
          psBin,
          ['-NoProfile', '-Command', `Compress-Archive -Path ${quotedItems} -DestinationPath '${outZip.replace(/'/g, "''")}' -Force`],
          { cwd: bundleSourceRoot, timeout: 30000 }
        );
      } else {
        throw new Error('python3 is required to package zip archive on this host.');
      }
      res.setHeader('Content-Type', 'application/zip');
      return res.download(outZip, `mediagrabber-${BASE_APP_VERSION}.zip`);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to package source bundle' });
    }
  });

  // The Jellyfin plugin (jellyfin-plugin/) is kept in the repo for later use but is not
  // offered by the app; it was the original project's plugin.

  const httpServer = http.createServer(app);

  // ---- Vite / Static Frontend ----
  if (process.env.NODE_ENV !== 'production' && !IS_PACKAGED_BINARY && !IS_COMPILED_CJS) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distCandidates = [
      path.resolve(APP_ROOT, 'dist'),
      path.resolve(PACKAGE_ROOT, 'dist'),
      path.resolve(BUNDLE_ROOT, 'dist'),
      path.resolve(process.cwd(), 'dist'),
    ];
    const distPath =
      distCandidates.find((d) => fs.existsSync(path.join(d, 'index.html'))) || distCandidates[0];
    const indexHtml = path.join(distPath, 'index.html');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
    }
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexHtml)) {
        return res.sendFile(indexHtml);
      }
      return res.status(503).send('MediaGrabber frontend build not found. Run: npm run build');
    });
  }

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`HTTP server error on ${HOST}:${PORT}:`, err.message);
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
      process.exit(1);
    }
  });

  // Resume any persisted queued jobs according to max_concurrent_downloads
  scheduleQueueWorker();

  httpServer.listen(PORT, HOST, () => {
    console.log(`MediaGrabber ${CURRENT_APP_VERSION} listening on http://${HOST}:${PORT}`);
    if (SHOULD_OPEN_BROWSER) {
      const localUrl = `http://127.0.0.1:${PORT}`;
      try {
        if (IS_WINDOWS) {
          spawn('cmd.exe', ['/c', 'start', '', localUrl], { detached: true, stdio: 'ignore' }).unref();
        } else if (process.platform === 'darwin') {
          spawn('open', [localUrl], { detached: true, stdio: 'ignore' }).unref();
        } else {
          spawn('xdg-open', [localUrl], { detached: true, stdio: 'ignore' }).unref();
        }
      } catch {
        // ignore if no desktop browser handler exists
      }
    }
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start MediaGrabber server:', err);
  process.exit(1);
});
