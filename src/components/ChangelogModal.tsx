import React, { useEffect, useState } from 'react';
import { X, Sparkles, BookOpen, ExternalLink } from 'lucide-react';
import { VersionInfo } from '../types';

interface ChangelogEntryItem {
  kind: 'new' | 'fix' | 'security';
  text: string;
}

interface NightlyReleaseNote {
  version: string;
  channel: string;
  date: string;
  summary: string;
  items: ChangelogEntryItem[];
}

// Changes in the Simplifiarr fork. Newest first; add an entry when the fork changes.
const FORK_RELEASES: NightlyReleaseNote[] = [
  {
    version: 'v2.1-fork',
    channel: 'Simplifiarr fork',
    date: '2026-11-29',
    summary:
      'Simplified for a home Jellyfin setup and laid out like Simplifiarr: a Home page with YouTube and Spotify feeds, Jellyfin-ready files, and download fixes. Updates come only from Simplifiarr/mediagrabber.',
    items: [
      { kind: 'new', text: 'Library folders and tags: drives with a folder per tag (YouTube, Movies, TV, Music Videos, Music, Audiobooks, Podcasts and custom tags), a default drive per tag, and Import from Simplifiarr. Every grab and feed picks a tag, which sets the folder, the format and the Jellyfin layout.' },
      { kind: 'new', text: 'Utilities: Organize a library folder (preview, then apply) puts MediaGrabber downloads into the fork layout; duplicate cleanup only ever touches files MediaGrabber downloaded.' },
      { kind: 'new', text: 'Setup wizard and Settings follow the new layout, with step-by-step instructions for sign-in cookies and phone alerts.' },
      { kind: 'new', text: 'Home page: "Grab a link" box plus one card per followed feed, with Saved markers, one-click downloads and an Auto-grab switch per feed.' },
      { kind: 'new', text: 'Spotify feeds: follow playlists (no key needed) and artists (free Spotify Client ID/Secret), checked every 15 minutes with YouTube channels.' },
      { kind: 'new', text: 'Jellyfin-ready files: .nfo, thumbnails, channel art and embedded music tags, from the source. Backfill script for older downloads.' },
      { kind: 'new', text: 'Updates come only from the fork (Utilities > Version Manager compares commits on Simplifiarr/mediagrabber); the version reads v2.1-fork.' },
      { kind: 'fix', text: 'Following a YouTube @handle follows that channel, not a channel featured on its page.' },
      { kind: 'fix', text: 'Every playlist item is moved to the library; a file left in temp counts as failed, not done. YouTube requests are paced to avoid rate limits.' },
      { kind: 'fix', text: 'Files moved into the library take the folder permissions (Jellyfin could not read them before).' },
      { kind: 'fix', text: 'Spotify file names no longer end in ".{ext}.mp3".' },
      { kind: 'fix', text: 'Music is named Artist/Album/NN - Title like Simplifiarr; feed cards show their name on phones; the Windows installer picks Python 3.10+ and installs Deno.' },
      { kind: 'fix', text: 'Updating no longer drops the build tools, which left the old server running after an update.' },
    ],
  },
];

const BADGE_STYLES: Record<ChangelogEntryItem['kind'], { label: string; color: string }> = {
  new: { label: 'NEW', color: '#5b7cfa' },
  fix: { label: 'FIX', color: '#10b981' },
  security: { label: 'SEC', color: '#f59e0b' },
};

export const ChangelogModal: React.FC<{
  open: boolean;
  currentVersion: string;
  onClose: () => void;
  onOpenQuickStart?: () => void;
}> = ({ open, currentVersion, onClose, onOpenQuickStart }) => {
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch('/api/version/info')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: VersionInfo | null) => {
        if (active && data) setVersionInfo(data);
      })
      .catch(() => {});

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      active = false;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="changelog-modal-title"
        className="w-full max-w-2xl rounded-xl border p-5 flex flex-col gap-4 max-h-[88vh] overflow-y-auto"
        style={{ backgroundColor: 'var(--mg-card)', borderColor: 'var(--mg-border)' }}
      >
        <div
          className="flex items-start justify-between gap-3 border-b pb-3"
          style={{ borderColor: 'var(--mg-border)' }}
        >
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="w-4 h-4" style={{ color: 'var(--mg-accent)' }} />
              <h2 id="changelog-modal-title" className="font-display text-base font-semibold">
                What&apos;s New in {currentVersion}
              </h2>
              <span
                className="font-mono text-[11px] px-2 py-0.5 rounded border"
                style={{
                  backgroundColor: 'var(--mg-bg)',
                  borderColor: 'var(--mg-accent)',
                  color: 'var(--mg-accent)',
                }}
              >
                {versionInfo?.edition || 'Simplifiarr fork'}
              </span>
            </div>
            <p className="text-xs mt-1" style={{ color: 'var(--mg-muted)' }}>
              Changes in this fork. The original project&apos;s history is on its GitHub page.
              {versionInfo?.update_available
                ? ` An update from your fork is available${versionInfo.latest_message ? `: ${versionInfo.latest_message}` : ''}. Install it from Utilities → Version Manager or the updater script.`
                : ' You are up to date with your fork.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close changelog"
            className="p-1.5 rounded-lg border shrink-0"
            style={{ borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col gap-3">
          {FORK_RELEASES.map((release) => {
            const normalizedCurrent = currentVersion
              .trim()
              .replace(/-(?:linux|windows11|windows10|windows|macos|darwin)$/i, '')
              .toLowerCase();
            const isCurrent =
              release.version.toLowerCase() === currentVersion.trim().toLowerCase() ||
              release.version.toLowerCase() === normalizedCurrent;
            return (
              <React.Fragment key={release.version}>
              <section
                className="p-4 rounded-xl border flex flex-col gap-2.5"
                style={{
                  backgroundColor: 'var(--mg-bg)',
                  borderColor: isCurrent ? 'var(--mg-accent)' : 'var(--mg-border)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{release.version}</span>
                    {isCurrent && (
                      <span
                        className="text-[11px] font-medium px-2 py-0.5 rounded text-white"
                        style={{ backgroundColor: 'var(--mg-accent)' }}
                      >
                        Installed
                      </span>
                    )}
                    <span className="text-[11px]" style={{ color: 'var(--mg-muted)' }}>
                      {release.channel}
                    </span>
                  </div>
                  <span
                    className="font-mono tabular-nums text-[11px]"
                    style={{ color: 'var(--mg-muted)' }}
                  >
                    {release.date}
                  </span>
                </div>

                <p className="text-xs leading-relaxed" style={{ color: 'var(--mg-muted)' }}>
                  {release.summary}
                </p>

                <ul className="flex flex-col gap-1.5 pt-1">
                  {release.items.map((item, idx) => {
                    const badge = BADGE_STYLES[item.kind];
                    return (
                      <li key={idx} className="flex items-start gap-2 text-xs leading-relaxed">
                        <span
                          className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border mt-0.5 shrink-0"
                          style={{
                            borderColor: badge.color,
                            color: badge.color,
                            backgroundColor: 'var(--mg-card)',
                          }}
                        >
                          {badge.label}
                        </span>
                        <span style={{ color: 'var(--mg-text)' }}>{item.text}</span>
                      </li>
                    );
                  })}
                </ul>
              </section>
              </React.Fragment>
            );
          })}
        </div>

        <div
          className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t"
          style={{ borderColor: 'var(--mg-border)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://github.com/Simplifiarr/mediagrabber/commits/mediagrabber"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap"
              style={{ borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Fork history</span>
            </a>
            {onOpenQuickStart && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenQuickStart();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap"
                style={{ borderColor: 'var(--mg-border)', color: 'var(--mg-text)' }}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Open Setup Wizard</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold text-white whitespace-nowrap"
            style={{ backgroundColor: 'var(--mg-accent)' }}
          >
            <span>Close</span>
          </button>
        </div>
      </div>
    </div>
  );
};
