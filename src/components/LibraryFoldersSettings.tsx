import React, { useCallback, useEffect, useState } from 'react';
import { DownloadCloud, HardDrive, Plus, Save, Trash2 } from 'lucide-react';
import { LibraryDrive, LibraryTagInfo, LibraryTagId } from '../types';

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
  const [simplifiarr, setSimplifiarr] = useState(false);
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
    setSimplifiarr(Boolean(d.simplifiarr_available));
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

  const addDrive = () =>
    change(() => setDrives((prev) => [...prev, { name: `Drive ${prev.length + 1}`, root: '', enabled: true, paths: {} }]));

  const importSimplifiarr = async () => {
    const res = await fetch('/api/libraries/simplifiarr');
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      onNotify('error', d.error || 'Could not read Simplifiarr settings.');
      return;
    }
    const imported: LibraryDrive[] = d.drives || [];
    // Imported drives replace drives with the same name; other drives (e.g. your
    // current YouTube folder) stay so nothing is lost. Review, then Save.
    const importedNames = new Set(imported.map((x) => x.name));
    const merged = [...imported, ...drives.filter((x) => !importedNames.has(x.name))];
    const nextDefaults = { ...defaults };
    for (const t of tags) {
      const current = nextDefaults[t.id];
      if (current && merged.some((x) => x.name === current && x.paths[t.id])) continue;
      const first = merged.find((x) => x.enabled !== false && x.paths[t.id]);
      if (first) nextDefaults[t.id] = first.name;
    }
    change(() => {
      setDrives(merged);
      setDefaults(nextDefaults);
    });
    onNotify('info', `Imported ${imported.length} drive${imported.length === 1 ? '' : 's'} from Simplifiarr. Review the folders, then Save.`);
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/libraries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drives, defaults }),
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
          {simplifiarr && (
            <button
              type="button"
              onClick={() => void importSimplifiarr()}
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
                <span className="w-24 shrink-0 font-medium">{t.label}</span>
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
              </label>
            );
          })}
        </div>
      </div>
    </section>
  );
};
