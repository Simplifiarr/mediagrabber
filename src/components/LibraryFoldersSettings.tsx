import React, { useCallback, useEffect, useState } from 'react';
import { DownloadCloud, HardDrive, Plus, Save, Trash2 } from 'lucide-react';
import { LibraryDrive, LibraryLayout, LibraryTagInfo, LibraryTagId, SimplifiarrSource } from '../types';

const LAYOUT_LABEL: Record<LibraryLayout, string> = {
  episode: 'saved like a show',
  movie: 'saved like a movie',
  musicvideo: 'saved like music videos',
  album: 'saved like music',
  audiobook: 'saved like an audiobook',
  podcast: 'saved like a podcast',
};
const LAYOUT_MODE: Record<LibraryLayout, 'video' | 'audio'> = {
  episode: 'video',
  movie: 'video',
  musicvideo: 'video',
  album: 'audio',
  audiobook: 'audio',
  podcast: 'audio',
};

function sourceLabel(s: SimplifiarrSource): string {
  const port = s.url.match(/:(\d+)\/?$/)?.[1];
  const who = s.service ? `${s.service}${port ? ` (port ${port})` : ''}` : s.file;
  return `${who} · ${s.drives} drive${s.drives === 1 ? '' : 's'}`;
}

interface Props {
  onNotify: (type: 'info' | 'success' | 'error', msg: string) => void;
}

const field: React.CSSProperties = {
  backgroundColor: 'var(--mg-bg)',
  borderColor: 'var(--mg-border)',
  color: 'var(--mg-text)',
};
const muted: React.CSSProperties = { color: 'var(--mg-muted)' };

// Drives and the folder for each tag, laid out like Simplifiarr's drive profiles.
export const LibraryFoldersSettings: React.FC<Props> = ({ onNotify }) => {
  const [tags, setTags] = useState<LibraryTagInfo[]>([]);
  const [drives, setDrives] = useState<LibraryDrive[]>([]);
  const [defaults, setDefaults] = useState<Partial<Record<LibraryTagId, string>>>({});
  const [notSaved, setNotSaved] = useState(false);
  const [sources, setSources] = useState<SimplifiarrSource[]>([]);
  const [source, setSource] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/libraries');
    if (!res.ok) return;
    const d = await res.json();
    setTags(d.tags || []);
    setDrives(d.drives || []);
    setDefaults(d.defaults || {});
    setNotSaved(Boolean(d.not_saved_yet));
    const found: SimplifiarrSource[] = d.simplifiarr_sources || [];
    setSources(found);
    // Newest settings first; keep the user's choice if it is still there.
    setSource((prev) => (found.some((s) => s.file === prev) ? prev : found[0]?.file || ''));
    setDirty(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const change = (fn: () => void) => {
    fn();
    setDirty(true);
  };

  const updateDrive = (i: number, patch: Partial<LibraryDrive>) =>
    change(() => setDrives((prev) => prev.map((d, idx) => (idx === i ? { ...d, ...patch } : d))));

  const updatePath = (i: number, tag: LibraryTagId, value: string) =>
    change(() =>
      setDrives((prev) => prev.map((d, idx) => (idx === i ? { ...d, paths: { ...d.paths, [tag]: value } } : d)))
    );

  const removeDrive = (i: number) => {
    const name = drives[i]?.name;
    change(() => {
      setDrives((prev) => prev.filter((_, idx) => idx !== i));
      setDefaults((prev) => {
        const next = { ...prev };
        for (const k of Object.keys(next) as LibraryTagId[]) if (next[k] === name) delete next[k];
        return next;
      });
    });
  };

  const removeCustomTag = (id: LibraryTagId) =>
    change(() => {
      setTags((prev) => prev.filter((t) => t.id !== id));
      setDrives((prev) =>
        prev.map((d) => {
          const paths = { ...d.paths };
          delete paths[id];
          return { ...d, paths };
        })
      );
      setDefaults((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    });

  const addDrive = () =>
    change(() => setDrives((prev) => [...prev, { name: `Drive ${prev.length + 1}`, root: '', enabled: true, paths: {} }]));

  const importSimplifiarr = async () => {
    const res = await fetch(`/api/libraries/simplifiarr${source ? `?source=${encodeURIComponent(source)}` : ''}`);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      onNotify('error', d.error || 'Could not read Simplifiarr settings.');
      return;
    }
    const imported: LibraryDrive[] = d.drives || [];
    // Simplifiarr custom libraries (e.g. "Kids Movies") become custom tags.
    const newTags: LibraryTagInfo[] = (d.custom_tags || [])
      .filter((t: any) => !tags.some((x) => x.id === t.id))
      .map((t: any) => ({ id: t.id, label: t.label, layout: t.layout, mode: LAYOUT_MODE[t.layout as LibraryLayout], custom: true }));
    const allTags = [...tags, ...newTags];
    setTags(allTags);
    // Imported drives replace drives with the same name; other drives (e.g. your
    // current YouTube folder) stay so nothing is lost. Review, then Save.
    const importedNames = new Set(imported.map((x) => x.name));
    const merged = [...imported, ...drives.filter((x) => !importedNames.has(x.name))];
    const nextDefaults = { ...defaults };
    for (const t of allTags) {
      const current = nextDefaults[t.id];
      if (current && merged.some((x) => x.name === current && x.paths[t.id])) continue;
      const first = merged.find((x) => x.enabled !== false && x.paths[t.id]);
      if (first) nextDefaults[t.id] = first.name;
    }
    change(() => {
      setDrives(merged);
      setDefaults(nextDefaults);
    });
    onNotify(
      'info',
      `Imported ${imported.length} drive${imported.length === 1 ? '' : 's'}${
        newTags.length ? ` and ${newTags.length} custom librar${newTags.length === 1 ? 'y' : 'ies'} (${newTags.map((t) => t.label).join(', ')})` : ''
      } from Simplifiarr. Review the folders, then Save.`
    );
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/libraries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          drives,
          defaults,
          custom_tags: tags.filter((t) => t.custom).map((t) => ({ id: t.id, label: t.label, layout: t.layout })),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify('error', d.error || 'Could not save library folders.');
        return;
      }
      onNotify('success', 'Library folders saved.');
      await load();
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="max-w-4xl mx-auto w-full p-5 rounded-xl border flex flex-col gap-4 mb-6"
      style={{ backgroundColor: 'var(--mg-card)', borderColor: 'var(--mg-border)' }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--mg-border)' }}>
        <div>
          <h2 className="font-display text-sm font-semibold flex items-center gap-2">
            <HardDrive className="w-4 h-4" style={{ color: 'var(--mg-accent)' }} /> Library folders
          </h2>
          <p className="text-xs mt-1 max-w-xl" style={muted}>
            Each drive has a folder per tag, like Simplifiarr&apos;s drive profiles. When you grab a link or follow a feed you pick a
            tag (Movies, TV, Music…); it goes to that tag&apos;s default drive below. Leave a folder empty if the drive doesn&apos;t hold that type.
          </p>
          {notSaved && (
            <p className="text-xs mt-1" style={{ color: 'var(--mg-accent)' }}>
              Not saved yet: showing your current YouTube and music folders. Import from Simplifiarr or add drives, then Save.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {sources.length > 1 && (
            <select
              value={source}
              onChange={(e) => setSource(e.target.value)}
              aria-label="Simplifiarr install to import from"
              title={source}
              className="px-2 py-1.5 rounded-lg border text-xs outline-none max-w-[16rem]"
              style={field}
            >
              {sources.map((s) => (
                <option key={s.file} value={s.file}>
                  {sourceLabel(s)}
                </option>
              ))}
            </select>
          )}
          {sources.length > 0 && (
            <button
              type="button"
              onClick={() => void importSimplifiarr()}
              title={source}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium"
              style={{ ...field }}
            >
              <DownloadCloud className="w-3.5 h-3.5" /> Import from Simplifiarr
            </button>
          )}
          <button
            type="button"
            onClick={addDrive}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium"
            style={{ ...field }}
          >
            <Plus className="w-3.5 h-3.5" /> Add drive
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!dirty || saving}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white disabled:opacity-40"
            style={{ backgroundColor: 'var(--mg-accent)' }}
          >
            <Save className="w-3.5 h-3.5" /> {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      {drives.map((d, i) => (
        <div key={i} className="rounded-lg border p-3 flex flex-col gap-3" style={{ borderColor: 'var(--mg-border)', opacity: d.enabled === false ? 0.6 : 1 }}>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={d.name}
              onChange={(e) => updateDrive(i, { name: e.target.value })}
              aria-label="Drive name"
              className="px-2.5 py-1.5 rounded-md border text-sm font-semibold outline-none w-44"
              style={field}
            />
            <input
              value={d.root}
              onChange={(e) => updateDrive(i, { root: e.target.value })}
              placeholder="Drive root, e.g. D:\"
              aria-label="Drive root"
              className="px-2.5 py-1.5 rounded-md border text-xs font-mono outline-none w-32"
              style={field}
            />
            <label className="inline-flex items-center gap-1.5 text-xs" style={muted}>
              <input
                type="checkbox"
                checked={d.enabled !== false}
                onChange={(e) => updateDrive(i, { enabled: e.target.checked })}
              />
              Enabled
            </label>
            <button
              type="button"
              onClick={() => removeDrive(i)}
              aria-label={`Remove ${d.name}`}
              title="Remove drive"
              className="ml-auto p-1.5 rounded hover:text-red-400"
              style={muted}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {tags.map((t) => (
              <label key={t.id} className="flex items-center gap-2 text-xs">
                <span className="w-24 shrink-0 font-medium">{t.label}</span>
                <input
                  value={d.paths[t.id] || ''}
                  onChange={(e) => updatePath(i, t.id, e.target.value)}
                  placeholder={t.mode === 'audio' ? 'audio folder' : 'video folder'}
                  aria-label={`${d.name} ${t.label} folder`}
                  className="flex-1 min-w-0 px-2 py-1.5 rounded-md border font-mono outline-none"
                  style={field}
                />
              </label>
            ))}
          </div>
        </div>
      ))}

      <div className="rounded-lg border p-3" style={{ borderColor: 'var(--mg-border)' }}>
        <div className="text-xs font-semibold mb-2">Default drive per tag</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {tags.map((t) => {
            const options = drives.filter((d) => d.enabled !== false && String(d.paths[t.id] || '').trim());
            return (
              <label key={t.id} className="flex items-center gap-2 text-xs">
                <span className="w-24 shrink-0 font-medium" title={t.custom ? `Custom tag, ${LAYOUT_LABEL[t.layout]}` : undefined}>
                  {t.label}
                  {t.custom && (
                    <span className="block text-[10px] font-normal" style={muted}>
                      {LAYOUT_LABEL[t.layout]}
                    </span>
                  )}
                </span>
                <select
                  value={defaults[t.id] || ''}
                  onChange={(e) => change(() => setDefaults((prev) => ({ ...prev, [t.id]: e.target.value })))}
                  aria-label={`Default drive for ${t.label}`}
                  className="flex-1 min-w-0 px-2 py-1.5 rounded-md border outline-none"
                  style={field}
                >
                  <option value="">{options.length === 0 ? 'No drive has this folder' : 'Choose a drive'}</option>
                  {options.map((d) => (
                    <option key={d.name} value={d.name}>
                      {d.name} ({d.paths[t.id]})
                    </option>
                  ))}
                </select>
                {t.custom && (
                  <button
                    type="button"
                    onClick={() => removeCustomTag(t.id)}
                    aria-label={`Remove the ${t.label} tag`}
                    title="Remove this custom tag"
                    className="p-1 rounded hover:text-red-400"
                    style={muted}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </label>
            );
          })}
        </div>
      </div>
    </section>
  );
};
