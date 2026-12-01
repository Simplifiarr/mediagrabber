import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  Film,
  Filter,
  KeyRound,
  Link2,
  Music,
  Plus,
  RefreshCw,
  Rss,
  Trash2,
  Youtube,
  Zap,
} from 'lucide-react';
import {
  GrabOptions,
  LibraryDrive,
  LibraryTagId,
  LibraryTagInfo,
  SpotifyFeed,
  SpotifyFeedItem,
  SpotifyFeedResult,
  UserAccount,
  YoutubeFeedChannel,
  YoutubeFeedVideoWithStatus,
} from '../types';

interface HomeViewProps {
  user: UserAccount | null;
  onGrab: (
    urls: string[],
    mode: 'video' | 'audio',
    options?: GrabOptions,
    dest?: { tag?: string; drive?: string }
  ) => Promise<string[]>;
  onNotify: (type: 'info' | 'success' | 'error', msg: string) => void;
}

type Mode = 'video' | 'audio';

const card: React.CSSProperties = { backgroundColor: 'var(--mg-card)', borderColor: 'var(--mg-border)' };
const field: React.CSSProperties = {
  backgroundColor: 'var(--mg-bg)',
  borderColor: 'var(--mg-border)',
  color: 'var(--mg-text)',
};
const muted: React.CSSProperties = { color: 'var(--mg-muted)' };

const SPOTIFY_GREEN = '#1db954';
const YOUTUBE_RED = '#ff3b30';

function timeAgo(iso?: string): string {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return 'just now';
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

function isSpotifyFeedLink(raw: string) {
  return /open\.spotify\.com\/(intl-[a-z]{2}\/)?(playlist|artist)\/|spotify:(playlist|artist):/i.test(raw);
}

const Segmented: React.FC<{ value: Mode; onChange: (m: Mode) => void; small?: boolean }> = ({ value, onChange, small }) => (
  <div className="inline-flex rounded-lg border p-0.5 shrink-0" style={{ borderColor: 'var(--mg-border)' }}>
    {(['video', 'audio'] as Mode[]).map((m) => {
      const Icon = m === 'video' ? Film : Music;
      const on = value === m;
      return (
        <button
          key={m}
          type="button"
          onClick={() => onChange(m)}
          aria-pressed={on}
          className={`inline-flex items-center gap-1 rounded-md font-medium ${small ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1.5 text-xs'}`}
          style={{ backgroundColor: on ? 'var(--mg-accent)' : 'transparent', color: on ? '#fff' : 'var(--mg-muted)' }}
        >
          <Icon className={small ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
          {m === 'video' ? 'Video' : 'Audio'}
        </button>
      );
    })}
  </div>
);

const AutoToggle: React.FC<{ on: boolean; onToggle: () => void; title: string }> = ({ on, onToggle, title }) => (
  <button
    type="button"
    onClick={onToggle}
    title={title}
    aria-pressed={on}
    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium whitespace-nowrap"
    style={{
      backgroundColor: on ? 'var(--mg-accent)' : 'transparent',
      borderColor: on ? 'var(--mg-accent)' : 'var(--mg-border)',
      color: on ? '#fff' : 'var(--mg-muted)',
    }}
  >
    <Zap className="w-3 h-3" />
    {on ? 'Auto-grab on' : 'Auto-grab off'}
  </button>
);

interface ChannelFolder {
  drive: string;
  path: string;
  files: number;
  bytes: number;
}

interface FolderMove {
  status: 'running' | 'done' | 'error';
  to_drive: string;
  moved: number;
  duplicates: number;
  kept: string[];
  error?: string;
}

const fmtSize = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;

interface Libraries {
  tags: LibraryTagInfo[];
  drives: LibraryDrive[];
  defaults: Partial<Record<LibraryTagId, string>>;
}

// Picks where a download goes: a tag (Movies, TV, Music...) and, when more than one
// drive has a folder for that tag, the drive (default = the tag's default drive).
const TagPicker: React.FC<{
  libs: Libraries;
  tag: LibraryTagId;
  drive: string;
  onChange: (tag: LibraryTagId, drive: string) => void;
  audioOnly?: boolean;
  small?: boolean;
  label: string;
}> = ({ libs, tag, drive, onChange, audioOnly, small, label }) => {
  const tags = libs.tags.filter((t) => !audioOnly || t.mode === 'audio');
  const drivesForTag = libs.drives.filter((d) => d.enabled !== false && String(d.paths[tag] || '').trim());
  const cls = `rounded-lg border outline-none ${small ? 'px-1.5 py-0.5 text-[11px]' : 'px-2.5 py-2 text-xs'}`;
  return (
    <div className="inline-flex items-center gap-1 shrink-0">
      <select
        value={tag}
        onChange={(e) => onChange(e.target.value as LibraryTagId, '')}
        aria-label={`${label}: tag`}
        title="Where this goes (tag)"
        className={cls}
        style={field}
      >
        {tags.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
      {drivesForTag.length > 1 && (
        <select
          value={drive}
          onChange={(e) => onChange(tag, e.target.value)}
          aria-label={`${label}: drive`}
          title="Drive"
          className={cls}
          style={field}
        >
          <option value="">{libs.defaults[tag] ? `${libs.defaults[tag]} (default)` : 'Default drive'}</option>
          {drivesForTag
            .filter((d) => d.name !== libs.defaults[tag])
            .map((d) => (
              <option key={d.name} value={d.name}>
                {d.name}
              </option>
            ))}
        </select>
      )}
    </div>
  );
};

const tagOf = (ch: YoutubeFeedChannel): LibraryTagId => ch.tag || (ch.auto_mode === 'audio' ? 'music' : 'youtube');
const modeOf = (libs: Libraries, tag: LibraryTagId): Mode => libs.tags.find((t) => t.id === tag)?.mode || 'video';

const DownloadedBadge: React.FC = () => (
  <span className="inline-flex items-center gap-1 text-[11px] font-medium shrink-0" style={{ color: SPOTIFY_GREEN }}>
    <Check className="w-3 h-3" /> Saved
  </span>
);

export const HomeView: React.FC<HomeViewProps> = ({ user, onGrab, onNotify }) => {
  // Quick paste
  const [pasteUrl, setPasteUrl] = useState('');
  const [pasteTag, setPasteTag] = useState<LibraryTagId>('youtube');
  const [pasteDrive, setPasteDrive] = useState('');
  const [followTag, setFollowTag] = useState<LibraryTagId>('youtube');
  const [followDrive, setFollowDrive] = useState('');
  const [libs, setLibs] = useState<Libraries>({ tags: [], drives: [], defaults: {} });
  const [grabbing, setGrabbing] = useState(false);

  // Feeds
  const [ytChannels, setYtChannels] = useState<YoutubeFeedChannel[]>([]);
  const [ytVideos, setYtVideos] = useState<YoutubeFeedVideoWithStatus[]>([]);
  const [spFeeds, setSpFeeds] = useState<SpotifyFeedResult[]>([]);
  const [hasSpotifyKeys, setHasSpotifyKeys] = useState(false);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [followInput, setFollowInput] = useState('');
  const [following, setFollowing] = useState(false);
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  // Older uploads loaded with "Show more", per channel.
  const [ytMore, setYtMore] = useState<
    Record<string, { videos: YoutubeFeedVideoWithStatus[]; next: number; done: boolean; loading: boolean }>
  >({});
  const [filtersOpen, setFiltersOpen] = useState<string | null>(null);
  // A channel's folders on other drives, found after its drive was changed.
  const [folderMoves, setFolderMoves] = useState<
    Record<string, { folders: ChannelFolder[]; to_drive: string; move?: FolderMove | null }>
  >({});

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const q = force ? '?force=1' : '';
      const [ytRes, spRes, libRes] = await Promise.all([
        fetch(`/api/feeds/youtube${q}`),
        fetch(`/api/feeds/spotify${q}`),
        fetch('/api/libraries'),
      ]);
      if (libRes.ok) {
        const d = await libRes.json();
        setLibs({ tags: d.tags || [], drives: d.drives || [], defaults: d.defaults || {} });
      }
      if (ytRes.ok) {
        const d = await ytRes.json();
        setYtChannels(Array.isArray(d.channels) ? d.channels : []);
        setYtVideos(Array.isArray(d.videos) ? d.videos : []);
      }
      if (spRes.ok) {
        const d = await spRes.json();
        setSpFeeds(Array.isArray(d.feeds) ? d.feeds : []);
        setHasSpotifyKeys(Boolean(d.has_credentials));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user) void load(false);
  }, [user, load]);

  const videosByChannel = useMemo(() => {
    const map = new Map<string, YoutubeFeedVideoWithStatus[]>();
    for (const v of ytVideos) {
      const list = map.get(v.channelId) || [];
      list.push(v);
      map.set(v.channelId, list);
    }
    return map;
  }, [ytVideos]);

  const feedCount = ytChannels.length + spFeeds.length;
  const autoCount = ytChannels.filter((c) => c.auto_download).length + spFeeds.filter((f) => f.feed.auto_download).length;

  // ---- actions ----
  const handlePaste = async (e: React.FormEvent) => {
    e.preventDefault();
    const urls = pasteUrl
      .split(/[\s,]+/)
      .map((u) => u.trim())
      .filter((u) => /^https?:\/\//i.test(u));
    if (urls.length === 0 || grabbing) return;
    setGrabbing(true);
    try {
      const isPlaylist = urls.some((u) => /[?&]list=/.test(u) && !/[?&]v=/.test(u));
      const isSpotify = urls.every((u) => /spotify\.com/i.test(u));
      // Spotify is audio only: a video tag falls back to Music.
      const tag: LibraryTagId = isSpotify && modeOf(libs, pasteTag) === 'video' ? 'music' : pasteTag;
      const ids = await onGrab(
        urls,
        modeOf(libs, tag),
        { playlist_mode: isPlaylist ? 'playlist' : 'single' },
        { tag, drive: tag === pasteTag ? pasteDrive : '' }
      );
      if (ids.length > 0) setPasteUrl('');
    } finally {
      setGrabbing(false);
    }
  };

  const handleFollow = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = followInput.trim();
    if (!raw || following) return;
    setFollowing(true);
    try {
      const spotify = isSpotifyFeedLink(raw);
      const res = await fetch(spotify ? '/api/feeds/spotify/add' : '/api/feeds/youtube/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(spotify ? { url: raw } : { channel: raw }),
          // Spotify feeds are audio only; a video tag falls back to Music on the server.
          tag: followTag,
          ...(followDrive ? { drive: followDrive } : {}),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify('error', d.error || 'Could not follow that link.');
        if (spotify && /Client ID/i.test(String(d.error || ''))) setKeysOpen(true);
        return;
      }
      setFollowInput('');
      onNotify('success', `Following ${d.channel?.title || d.feed?.title || 'feed'}.`);
      await load(true);
    } finally {
      setFollowing(false);
    }
  };

  const checkNow = async () => {
    setChecking(true);
    try {
      const res = await fetch('/api/feeds/poll', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        onNotify('info', d.queued > 0 ? `Queued ${d.queued} new item${d.queued === 1 ? '' : 's'}.` : 'No new items in your auto-grab feeds.');
        await load(true);
      }
    } finally {
      setChecking(false);
    }
  };

  const setYtAuto = async (ch: YoutubeFeedChannel, auto_download: boolean, tag: LibraryTagId, drive: string) => {
    const res = await fetch(`/api/feeds/youtube/${encodeURIComponent(ch.channelId)}/auto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_download, auto_mode: modeOf(libs, tag), tag, drive }),
    });
    if (res.ok) {
      const d = await res.json();
      if (Array.isArray(d.channels)) setYtChannels(d.channels);
      // Changed where it saves: offer to bring the channel's existing folder along, so
      // Jellyfin doesn't show it twice (one show per folder).
      if (drive !== (ch.drive || '') || tag !== tagOf(ch)) void checkChannelFolders(ch.channelId);
    }
  };

  const checkChannelFolders = async (channelId: string) => {
    try {
      const res = await fetch(`/api/feeds/youtube/${encodeURIComponent(channelId)}/folders`);
      const d = await res.json().catch(() => ({}));
      if (!res.ok) return;
      setFolderMoves((p) => ({
        ...p,
        [channelId]: {
          folders: Array.isArray(d.folders) ? d.folders : [],
          to_drive: d.to_drive || '',
          move: d.move || null,
        },
      }));
    } catch {
      // ignore: the prompt is a convenience
    }
  };

  const moveChannelFolders = async (ch: YoutubeFeedChannel) => {
    const res = await fetch(`/api/feeds/youtube/${encodeURIComponent(ch.channelId)}/move-folders`, { method: 'POST' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      onNotify('error', d.error || 'Could not move the folder.');
      return;
    }
    setFolderMoves((p) => ({ ...p, [ch.channelId]: { ...(p[ch.channelId] || { folders: [], to_drive: '' }), move: d.move } }));
    // Poll until the move finishes.
    for (let i = 0; i < 720; i++) {
      await new Promise((r) => setTimeout(r, 2500));
      const r = await fetch(`/api/feeds/youtube/${encodeURIComponent(ch.channelId)}/folders`).catch(() => null);
      const s = r && r.ok ? await r.json().catch(() => null) : null;
      if (!s) continue;
      const mv: FolderMove | null = s.move || null;
      if (mv && mv.status === 'running') {
        setFolderMoves((p) => ({ ...p, [ch.channelId]: { folders: s.folders || [], to_drive: s.to_drive || '', move: mv } }));
        continue;
      }
      setFolderMoves((p) => {
        const next = { ...p };
        delete next[ch.channelId];
        return next;
      });
      if (mv?.status === 'error') onNotify('error', `Moving ${ch.title}: ${mv.error}`);
      else if (mv)
        onNotify(
          mv.kept.length ? 'error' : 'success',
          `Moved ${ch.title} to ${mv.to_drive}: ${mv.moved} file${mv.moved === 1 ? '' : 's'} moved` +
            (mv.duplicates ? `, ${mv.duplicates} duplicate${mv.duplicates === 1 ? '' : 's'} removed` : '') +
            (mv.kept.length ? `. ${mv.kept.length} file${mv.kept.length === 1 ? ' has' : 's have'} a different copy there and stayed put: ${mv.kept.join(', ')}` : '.') +
            ' Rescan the library in Jellyfin to merge the show.'
        );
      return;
    }
  };

  const loadMoreYt = async (ch: YoutubeFeedChannel) => {
    const cur = ytMore[ch.channelId] || { videos: [], next: 0, done: false, loading: false };
    if (cur.loading || cur.done) return;
    setYtMore((p) => ({ ...p, [ch.channelId]: { ...cur, loading: true } }));
    let videos = cur.videos;
    let next = cur.next;
    let done = false;
    try {
      // With narrow filters a page can have no matches: keep paging (up to 10 pages,
      // 300 uploads) until something matches or the channel runs out.
      for (let page = 0; page < 10 && !done; page++) {
        const res = await fetch(`/api/feeds/youtube/${encodeURIComponent(ch.channelId)}/more?offset=${next}`);
        const d = await res.json().catch(() => ({}));
        if (!res.ok) {
          onNotify('error', d.error || 'Could not load older uploads.');
          break;
        }
        const found: YoutubeFeedVideoWithStatus[] = Array.isArray(d.videos) ? d.videos : [];
        videos = [...videos, ...found];
        next = Number(d.next_offset) || next;
        done = Boolean(d.done);
        setYtMore((p) => ({ ...p, [ch.channelId]: { videos, next, done, loading: !done } }));
        if (found.length > 0) break;
      }
    } catch {
      // network error: keep what we have
    }
    setYtMore((p) => ({ ...p, [ch.channelId]: { videos, next, done, loading: false } }));
  };

  const setYtFilters = async (
    ch: YoutubeFeedChannel,
    patch: { skip_shorts?: boolean; skip_lyric?: boolean; skip_words?: string; only_words?: string }
  ) => {
    const tag = tagOf(ch);
    const res = await fetch(`/api/feeds/youtube/${encodeURIComponent(ch.channelId)}/auto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_download: Boolean(ch.auto_download), auto_mode: modeOf(libs, tag), tag, drive: ch.drive || '', ...patch }),
    });
    if (!res.ok) {
      onNotify('error', 'Could not save the filter.');
      return;
    }
    // Filters change which uploads show: start the list over.
    setYtMore((p) => {
      const next = { ...p };
      delete next[ch.channelId];
      return next;
    });
    await load(true);
  };

  // Rolling deletion. Turning it on (or lowering it) deletes the extra videos now, so
  // list them and ask first.
  const setKeepLatest = async (ch: YoutubeFeedChannel, input: HTMLInputElement) => {
    const raw = input.value.trim();
    const n = raw ? Math.floor(Number(raw)) : 0;
    if (raw && (!Number.isFinite(n) || n < 1)) {
      onNotify('error', 'Enter a number of videos (1 or more), or leave it empty to keep everything.');
      input.value = ch.keep_latest ? String(ch.keep_latest) : '';
      return;
    }
    if ((n || 0) === (ch.keep_latest || 0)) return;
    if (n) {
      const res = await fetch(`/api/feeds/youtube/${encodeURIComponent(ch.channelId)}/rolling?keep=${n}`);
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify('error', d.error || 'Could not check the downloaded videos.');
        input.value = ch.keep_latest ? String(ch.keep_latest) : '';
        return;
      }
      const remove: { name: string; date: string }[] = Array.isArray(d.remove) ? d.remove : [];
      if (remove.length > 0) {
        const shown = remove.slice(0, 15).map((v) => `• ${v.date}  ${v.name}`).join('\n');
        const extra = remove.length > 15 ? `\n…and ${remove.length - 15} more` : '';
        const ok = window.confirm(
          `${ch.title} has ${d.total} downloaded video${d.total === 1 ? '' : 's'}. Keeping the newest ${n} deletes these ${remove.length} now (files can't be recovered):

${shown}${extra}`
        );
        if (!ok) {
          input.value = ch.keep_latest ? String(ch.keep_latest) : '';
          return;
        }
      }
    }
    const tag = tagOf(ch);
    const res = await fetch(`/api/feeds/youtube/${encodeURIComponent(ch.channelId)}/auto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_download: Boolean(ch.auto_download), auto_mode: modeOf(libs, tag), tag, drive: ch.drive || '', keep_latest: n || 0 }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      onNotify('error', d.error || 'Could not save rolling deletion.');
      return;
    }
    if (Array.isArray(d.channels)) setYtChannels(d.channels);
    onNotify(
      'success',
      n
        ? `${ch.title} keeps its newest ${n} video${n === 1 ? '' : 's'}${d.rolled ? `; deleted ${d.rolled} older` : ''}.`
        : `${ch.title} keeps all its videos now.`
    );
  };

  const removeYt = async (ch: YoutubeFeedChannel) => {
    if (!window.confirm(`Stop following ${ch.title}? Downloaded files stay in your library.`)) return;
    await fetch(`/api/feeds/youtube/${encodeURIComponent(ch.channelId)}`, { method: 'DELETE' });
    await load(true);
  };

  const setSpAuto = async (f: SpotifyFeed, patch: { auto_download?: boolean; tag?: LibraryTagId; drive?: string }) => {
    const res = await fetch(`/api/feeds/spotify/${f.kind}/${encodeURIComponent(f.id)}/auto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const d = await res.json();
      setSpFeeds((prev) => prev.map((r) => (r.feed.id === f.id && r.feed.kind === f.kind ? { ...r, feed: d.feed } : r)));
    }
  };

  const removeSp = async (f: SpotifyFeed) => {
    if (!window.confirm(`Stop following ${f.title}? Downloaded files stay in your library.`)) return;
    await fetch(`/api/feeds/spotify/${f.kind}/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
    await load(true);
  };

  const grabItem = async (key: string, url: string, tag: LibraryTagId, drive: string | undefined, markSaved: () => void) => {
    setBusyItem(key);
    try {
      const ids = await onGrab([url], modeOf(libs, tag), { playlist_mode: 'single' }, { tag, drive: drive || '' });
      if (ids.length > 0) markSaved();
    } finally {
      setBusyItem(null);
    }
  };

  const saveKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/feeds/spotify/credentials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      onNotify('error', d.error || 'Could not save Spotify keys.');
      return;
    }
    setHasSpotifyKeys(Boolean(d.has_credentials));
    setClientSecret('');
    setKeysOpen(false);
    onNotify('success', d.has_credentials ? 'Spotify keys saved. You can now follow artists.' : 'Spotify keys cleared.');
  };

  // ---- render ----
  return (
    <div className="max-w-6xl mx-auto flex flex-col gap-6">
      {/* Quick paste */}
      <section className="rounded-xl border p-4 sm:p-5" style={card}>
        <h1 className="font-display text-lg font-semibold mb-3 flex items-center gap-2">
          <Link2 className="w-5 h-5" style={{ color: 'var(--mg-accent)' }} /> Grab a link
        </h1>
        <form onSubmit={handlePaste} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={pasteUrl}
            onChange={(e) => setPasteUrl(e.target.value)}
            placeholder="Paste a YouTube, YouTube Music or Spotify link"
            aria-label="Link to download"
            className="flex-1 min-w-0 px-3 py-2.5 rounded-lg border text-sm outline-none focus:border-[var(--mg-accent)]"
            style={field}
          />
          <div className="flex gap-2">
            <TagPicker
              libs={libs}
              tag={pasteTag}
              drive={pasteDrive}
              label="Grab a link"
              onChange={(t, d) => {
                setPasteTag(t);
                setPasteDrive(d);
              }}
            />
            <button
              type="submit"
              disabled={grabbing || !pasteUrl.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-40"
              style={{ backgroundColor: 'var(--mg-accent)' }}
            >
              <Download className="w-4 h-4" /> Grab
            </button>
          </div>
        </form>
        <p className="text-xs mt-2" style={muted}>
          The tag decides the folder and the format: Movies, TV, YouTube and Music Videos download as video; Music, Audiobooks
          and Podcasts as audio. Spotify is always audio. Folders are set in Settings &gt; Library folders.
        </p>
      </section>

      {/* Feeds header */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold flex items-center gap-2">
              <Rss className="w-5 h-5" style={{ color: 'var(--mg-accent)' }} /> Your feeds
            </h2>
            <p className="text-xs mt-0.5" style={muted}>
              {feedCount === 0
                ? 'Follow channels, playlists and artists. New uploads show up here, and Auto-grab downloads them for you.'
                : `${feedCount} followed · ${autoCount} on auto-grab · checked every 15 minutes`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void checkNow()}
              disabled={checking || autoCount === 0}
              title="Check auto-grab feeds for new items now"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium disabled:opacity-40"
              style={{ ...card, color: 'var(--mg-text)' }}
            >
              <Zap className={`w-3.5 h-3.5 ${checking ? 'animate-pulse' : ''}`} /> Check now
            </button>
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={loading}
              aria-label="Refresh feeds"
              title="Refresh feeds"
              className="p-2 rounded-lg border disabled:opacity-40"
              style={{ ...card, color: 'var(--mg-muted)' }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <form onSubmit={handleFollow} className="flex flex-wrap gap-2">
          {/* Full width on phones; the pickers and button wrap onto the next line. */}
          <input
            type="text"
            value={followInput}
            onChange={(e) => setFollowInput(e.target.value)}
            placeholder="Follow: YouTube @handle or channel link, Spotify playlist or artist link"
            aria-label="Channel, playlist or artist to follow"
            className="basis-full sm:basis-auto flex-1 min-w-0 px-3 py-2 rounded-lg border text-sm outline-none focus:border-[var(--mg-accent)]"
            style={field}
          />
          <TagPicker
            libs={libs}
            tag={followTag}
            drive={followDrive}
            label="Follow"
            onChange={(t, d) => {
              setFollowTag(t);
              setFollowDrive(d);
            }}
          />
          <button
            type="submit"
            disabled={following || !followInput.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-40"
            style={{ backgroundColor: 'var(--mg-accent)' }}
          >
            <Plus className="w-4 h-4" /> Follow
          </button>
        </form>

        {/* Spotify keys (only needed for artists) */}
        <div className="text-xs" style={muted}>
          <button
            type="button"
            onClick={() => setKeysOpen((v) => !v)}
            className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
          >
            <KeyRound className="w-3 h-3" />
            Spotify keys {hasSpotifyKeys ? '(set)' : '(needed only to follow artists)'}
          </button>
          {keysOpen && (
            <form onSubmit={saveKeys} className="mt-2 rounded-lg border p-3 flex flex-col gap-2 max-w-xl" style={card}>
              <p>
                Playlists work without keys. To follow an artist's new releases, create a free app at
                developer.spotify.com (any name, any redirect URL), then paste its Client ID and Secret.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="Client ID"
                  aria-label="Spotify Client ID"
                  className="flex-1 px-2.5 py-1.5 rounded-md border outline-none"
                  style={field}
                />
                <input
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  type="password"
                  placeholder={hasSpotifyKeys ? 'Client Secret (saved)' : 'Client Secret'}
                  aria-label="Spotify Client Secret"
                  className="flex-1 px-2.5 py-1.5 rounded-md border outline-none"
                  style={field}
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-md text-white font-medium"
                  style={{ backgroundColor: 'var(--mg-accent)' }}
                >
                  Save
                </button>
              </div>
            </form>
          )}
        </div>
      </section>

      {/* Feed cards */}
      {feedCount > 0 && (
        <section className="grid gap-4 md:grid-cols-2">
          {ytChannels.map((ch) => {
            const feedTag = tagOf(ch);
            const feedDrive = ch.drive || '';
            const more = ytMore[ch.channelId];
            const recent = videosByChannel.get(ch.channelId) || [];
            const seen = new Set(recent.map((v) => v.videoId));
            const vids = [...recent, ...(more?.videos || []).filter((v) => !seen.has(v.videoId))];
            const filterCount = (ch.skip_shorts ? 1 : 0) + (ch.skip_lyric ? 1 : 0) + (String(ch.skip_words || '').trim() ? 1 : 0) + (String(ch.only_words || '').trim() ? 1 : 0);
            const showFilters = filtersOpen === ch.channelId;
            const fm = folderMoves[ch.channelId];
            return (
              <article key={`yt-${ch.channelId}`} className="rounded-xl border flex flex-col overflow-hidden" style={card}>
                <header className="flex flex-col gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--mg-border)' }}>
                  <div className="flex items-center gap-2">
                    <Youtube className="w-5 h-5 shrink-0" style={{ color: YOUTUBE_RED }} />
                    <div className="min-w-0 flex-1">
                      <a
                        href={`https://www.youtube.com/channel/${ch.channelId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-base font-semibold truncate block hover:underline"
                        title={ch.title}
                      >
                        {ch.title}
                      </a>
                      <div className="text-[11px] truncate" style={muted}>
                        YouTube channel{ch.last_checked_at ? ` · checked ${timeAgo(ch.last_checked_at)}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void removeYt(ch)}
                      aria-label={`Unfollow ${ch.title}`}
                      title="Unfollow"
                      className="p-1 rounded hover:text-red-400 shrink-0"
                      style={muted}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px]" style={muted}>
                      Saves to
                    </span>
                    <TagPicker
                      small
                      libs={libs}
                      tag={feedTag}
                      drive={feedDrive}
                      label={ch.title}
                      onChange={(t, d) => void setYtAuto(ch, Boolean(ch.auto_download), t, d)}
                    />
                    {fm && fm.move?.status === 'running' && (
                      <span className="w-full order-last text-xs" style={muted}>
                        Moving to {fm.move.to_drive}… {fm.move.moved} file{fm.move.moved === 1 ? '' : 's'} so far
                      </span>
                    )}
                    {fm && fm.move?.status !== 'running' && fm.folders.length > 0 && (
                      <div
                        className="w-full order-last flex flex-col gap-2 rounded-md border px-3 py-2 text-xs"
                        style={{ borderColor: 'var(--mg-accent)' }}
                        role="alert"
                      >
                        <span>
                          {ch.title} already has videos on{' '}
                          {fm.folders.map((f) => `${f.drive} (${f.files} file${f.files === 1 ? '' : 's'}, ${fmtSize(f.bytes)})`).join(' and ')}.
                          Move {fm.folders.length === 1 ? 'that folder' : 'those folders'} to {fm.to_drive} too? Otherwise Jellyfin shows the channel twice.
                        </span>
                        <span className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => void moveChannelFolders(ch)}
                            className="px-2.5 py-1 rounded-md text-xs font-medium text-white"
                            style={{ background: 'var(--mg-accent)' }}
                          >
                            Move to {fm.to_drive}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setFolderMoves((p) => {
                                const next = { ...p };
                                delete next[ch.channelId];
                                return next;
                              })
                            }
                            className="px-2.5 py-1 rounded-md border text-xs"
                            style={{ borderColor: 'var(--mg-border)' }}
                          >
                            Leave it
                          </button>
                        </span>
                      </div>
                    )}
                    <AutoToggle
                      on={Boolean(ch.auto_download)}
                      onToggle={() => void setYtAuto(ch, !ch.auto_download, feedTag, feedDrive)}
                      title="Download new uploads automatically"
                    />
                    <button
                      type="button"
                      onClick={() => setFiltersOpen(showFilters ? null : ch.channelId)}
                      aria-expanded={showFilters}
                      title="Keep only certain titles, or skip Shorts, lyric videos or titles with certain words"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium whitespace-nowrap"
                      style={{
                        borderColor: filterCount ? 'var(--mg-accent)' : 'var(--mg-border)',
                        color: filterCount ? 'var(--mg-accent)' : 'var(--mg-muted)',
                      }}
                    >
                      <Filter className="w-3 h-3" />
                      {filterCount ? `Filters (${filterCount})` : 'Filters'}
                    </button>
                    {ch.keep_latest ? (
                      <span
                        className="px-2 py-0.5 rounded-md border text-[11px] whitespace-nowrap"
                        style={{ borderColor: 'var(--mg-border)', color: 'var(--mg-muted)' }}
                        title="Rolling deletion: older downloads are deleted (change in Filters)"
                      >
                        Keeps newest {ch.keep_latest}
                      </span>
                    ) : null}
                  </div>
                  {showFilters && (
                    <div className="flex flex-col gap-2 pt-1 text-xs">
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(ch.skip_shorts)}
                            onChange={(e) => void setYtFilters(ch, { skip_shorts: e.target.checked })}
                          />
                          Skip Shorts
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(ch.skip_lyric)}
                            onChange={(e) => void setYtFilters(ch, { skip_lyric: e.target.checked })}
                          />
                          Skip lyric videos
                        </label>
                      </div>
                      <label className="flex flex-col gap-1">
                        <span style={muted}>Only titles containing (comma-separated; empty = everything)</span>
                        <input
                          type="text"
                          defaultValue={ch.only_words || ''}
                          placeholder="e.g. official music video"
                          onBlur={(e) => {
                            if (e.target.value.trim() !== String(ch.only_words || '').trim()) {
                              void setYtFilters(ch, { only_words: e.target.value.trim() });
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          className="px-2 py-1 rounded-md border outline-none text-xs"
                          style={{ backgroundColor: 'var(--mg-bg)', borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span style={muted}>Skip titles containing (comma-separated)</span>
                        <input
                          type="text"
                          defaultValue={ch.skip_words || ''}
                          placeholder="e.g. visualizer, live, teaser"
                          onBlur={(e) => {
                            if (e.target.value.trim() !== String(ch.skip_words || '').trim()) {
                              void setYtFilters(ch, { skip_words: e.target.value.trim() });
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          className="px-2 py-1 rounded-md border outline-none text-xs"
                          style={{ backgroundColor: 'var(--mg-bg)', borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
                        />
                      </label>
                      <span className="text-[11px]" style={muted}>
                        Filtered-out uploads are hidden here and never auto-grabbed. Skip wins over Only.
                      </span>
                      <label className="flex flex-col gap-1 pt-1 border-t" style={{ borderColor: 'var(--mg-border)' }}>
                        <span style={muted}>Rolling deletion: keep only the newest videos (empty = keep all)</span>
                        <span className="flex items-center gap-2">
                          <input
                            type="number"
                            min={1}
                            inputMode="numeric"
                            defaultValue={ch.keep_latest ? String(ch.keep_latest) : ''}
                            key={`keep-${ch.keep_latest || 0}`}
                            placeholder="All"
                            onBlur={(e) => void setKeepLatest(ch, e.target)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                            }}
                            className="w-20 px-2 py-1 rounded-md border outline-none text-xs"
                            style={{ backgroundColor: 'var(--mg-bg)', borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
                          />
                          <span style={muted}>videos. Older downloads of this channel are deleted from every drive, with their artwork and .nfo.</span>
                        </span>
                      </label>
                    </div>
                  )}
                </header>
                <ul className="flex flex-col divide-y max-h-[28rem] overflow-y-auto" style={{ borderColor: 'var(--mg-border)' }}>
                  {vids.length === 0 && (
                    <li className="px-4 py-3 text-xs" style={muted}>
                      {loading ? 'Loading uploads…' : filterCount ? 'No recent uploads match your filters.' : 'No recent uploads.'}
                    </li>
                  )}
                  {vids.map((v) => {
                    const key = `yt-${v.videoId}`;
                    return (
                      <li key={key} className="flex items-center gap-3 px-4 py-2.5" style={{ borderColor: 'var(--mg-border)' }}>
                        <img
                          src={v.thumbnail}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="w-20 h-11 rounded object-cover shrink-0 border"
                          style={{ borderColor: 'var(--mg-border)' }}
                        />
                        <div className="min-w-0 flex-1">
                          <a href={v.url} target="_blank" rel="noreferrer" className="text-xs font-medium line-clamp-2 hover:underline" title={v.title}>
                            {v.title}
                          </a>
                          <div className="text-[11px] mt-0.5" style={muted}>
                            {v.published ? timeAgo(v.published) : 'Older upload'}
                            {v.isShort ? ' · Short' : ''}
                          </div>
                        </div>
                        {v.downloaded ? (
                          <DownloadedBadge />
                        ) : (
                          <button
                            type="button"
                            disabled={busyItem === key}
                            onClick={() =>
                              void grabItem(key, v.url, feedTag, feedDrive, () =>
                                {
                                setYtVideos((prev) => prev.map((x) => (x.videoId === v.videoId ? { ...x, downloaded: true } : x)));
                                setYtMore((p) =>
                                  p[ch.channelId]
                                    ? {
                                        ...p,
                                        [ch.channelId]: {
                                          ...p[ch.channelId],
                                          videos: p[ch.channelId].videos.map((x) =>
                                            x.videoId === v.videoId ? { ...x, downloaded: true } : x
                                          ),
                                        },
                                      }
                                    : p
                                );
                              })
                            }
                            title={`Download to ${libs.tags.find((t) => t.id === feedTag)?.label || feedTag}`}
                            aria-label={`Download ${v.title}`}
                            className="p-1.5 rounded-md border disabled:opacity-40 hover:opacity-80 shrink-0"
                            style={{ borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                  {(vids.length > 0 || filterCount > 0) && !loading && !more?.done && (
                    <li className="px-4 py-2.5 flex justify-center" style={{ borderColor: 'var(--mg-border)' }}>
                      <button
                        type="button"
                        disabled={more?.loading}
                        onClick={() => void loadMoreYt(ch)}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md border text-xs font-medium disabled:opacity-50"
                        style={{ borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
                      >
                        <RefreshCw className={`w-3 h-3 ${more?.loading ? 'animate-spin' : ''}`} />
                        {more?.loading ? 'Loading older uploads…' : 'Show more'}
                      </button>
                    </li>
                  )}
                  {more?.done && (
                    <li className="px-4 py-2.5 text-center text-[11px]" style={{ ...muted, borderColor: 'var(--mg-border)' }}>
                      That's every upload on the channel's Videos tab.
                    </li>
                  )}
                </ul>
              </article>
            );
          })}

          {spFeeds.map(({ feed, items, error }) => (
            <article key={`sp-${feed.kind}-${feed.id}`} className="rounded-xl border flex flex-col overflow-hidden" style={card}>
              <header className="flex flex-col gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--mg-border)' }}>
                <div className="flex items-center gap-2">
                  {feed.image ? (
                    <img src={feed.image} alt="" referrerPolicy="no-referrer" className="w-9 h-9 rounded object-cover shrink-0" />
                  ) : (
                    <Music className="w-5 h-5 shrink-0" style={{ color: SPOTIFY_GREEN }} />
                  )}
                  <div className="min-w-0 flex-1">
                    <a
                      href={feed.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-base font-semibold truncate block hover:underline"
                      title={feed.title}
                    >
                      {feed.title}
                    </a>
                    <div className="text-[11px] truncate" style={muted}>
                      <span style={{ color: SPOTIFY_GREEN }}>Spotify</span> {feed.kind === 'artist' ? 'artist · new releases' : 'playlist · new tracks'}
                      {feed.last_checked_at ? ` · checked ${timeAgo(feed.last_checked_at)}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void removeSp(feed)}
                    aria-label={`Unfollow ${feed.title}`}
                    title="Unfollow"
                    className="p-1 rounded hover:text-red-400 shrink-0"
                    style={muted}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px]" style={muted}>
                    Saves to
                  </span>
                  <TagPicker
                    small
                    audioOnly
                    libs={libs}
                    tag={feed.tag || 'music'}
                    drive={feed.drive || ''}
                    label={feed.title}
                    onChange={(t, d) => void setSpAuto(feed, { tag: t, drive: d })}
                  />
                  <AutoToggle
                    on={feed.auto_download}
                    onToggle={() => void setSpAuto(feed, { auto_download: !feed.auto_download })}
                    title={feed.kind === 'artist' ? 'Download new releases automatically' : 'Download tracks added to this playlist automatically'}
                  />
                </div>
              </header>
              <ul className="flex flex-col divide-y max-h-[28rem] overflow-y-auto" style={{ borderColor: 'var(--mg-border)' }}>
                {(error || feed.last_error) && (
                  <li className="px-4 py-3 text-xs text-red-400">{error || feed.last_error}</li>
                )}
                {!error && items.length === 0 && (
                  <li className="px-4 py-3 text-xs" style={muted}>
                    {loading ? 'Loading…' : 'Nothing here yet.'}
                  </li>
                )}
                {items.map((it: SpotifyFeedItem) => {
                  const key = `sp-${it.id}`;
                  return (
                    <li key={key} className="flex items-center gap-3 px-4 py-2.5" style={{ borderColor: 'var(--mg-border)' }}>
                      {feed.kind === 'artist' && it.image && (
                        <img src={it.image} alt="" referrerPolicy="no-referrer" className="w-11 h-11 rounded object-cover shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <a href={it.url} target="_blank" rel="noreferrer" className="text-xs font-medium truncate block hover:underline" title={it.title}>
                          {it.title}
                        </a>
                        <div className="text-[11px] truncate mt-0.5" style={muted}>
                          {it.subtitle}
                        </div>
                      </div>
                      {it.downloaded ? (
                        <DownloadedBadge />
                      ) : (
                        <button
                          type="button"
                          disabled={busyItem === key}
                          onClick={() =>
                            void grabItem(key, it.url, feed.tag || 'music', feed.drive, () =>
                              setSpFeeds((prev) =>
                                prev.map((r) =>
                                  r.feed.id === feed.id ? { ...r, items: r.items.map((x) => (x.id === it.id ? { ...x, downloaded: true } : x)) } : r
                                )
                              )
                            )
                          }
                          title="Download"
                          aria-label={`Download ${it.title}`}
                          className="p-1.5 rounded-md border disabled:opacity-40 hover:opacity-80 shrink-0"
                          style={{ borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </article>
          ))}
        </section>
      )}
    </div>
  );
};
