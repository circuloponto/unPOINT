/** The backup folder: its section in Settings, and a bar under the top bar when it needs a click or has sounds to bring back. */
import { useState } from 'react';
import { Button } from '../components/ui';
import { chooseFolder, reconnect, restoreMissing, sync, useBackup } from '../lib/backup';
import { useApp } from '../state/store';
import { useDisk } from '../lib/disk';

export function BackupSection() {
  const b = useBackup();
  const disk = useDisk();
  const n = useApp((s) => s.sounds.length);
  const [note, setNote] = useState('');
  const restore = async () => { const k = await restoreMissing(); setNote(`${k} sound${k === 1 ? '' : 's'} brought back`); };
  return (
    <>
      <span className="label">Disk copy</span>
      <span style={{ fontSize: 12, color: disk.error ? 'var(--danger, #ff6b6b)' : 'var(--fg-dim)', lineHeight: 1.5 }}>
        {disk.on
          ? `On: everything (sounds, Clatter scenes and sessions, presets, the sound map) is also kept in ${disk.root} and comes back from there by itself if the browser clears its storage.${disk.waiting ? ` ${disk.waiting} still to write.` : ''}${disk.note ? ` ${disk.note}.` : ''}${disk.error ? ` ${disk.error}.` : ''}`
          : 'Off: the app was not started with its own server (npm run dev), so there is no copy on the disk.'}
      </span>
      <span className="label">Backup folder</span>
      {b.status === 'unsupported' ? (
        <span style={{ fontSize: 12, color: 'var(--fg-dim)' }}>This browser cannot write to a folder. Use Chrome or Edge for the backup folder, or save a session file below.</span>
      ) : (
        <>
          <span style={{ fontSize: 12, color: 'var(--fg-dim)', lineHeight: 1.5 }}>
            Every library sound is also written to a folder you choose, as it is made or changed. If the browser ever loses its storage, the sounds come back from there. Deleted sounds go to its trash folder; nothing is erased.
          </span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
            {b.status === 'none' && <Button primary onClick={() => void chooseFolder()}>Choose backup folder</Button>}
            {b.status === 'needs-permission' && <Button primary onClick={() => void reconnect()}>Allow the backup folder "{b.folder}"</Button>}
            {b.status === 'ok' && (
              <>
                <span>folder <b>{b.folder}</b> · {b.backed} sounds backed up · {n} in the library</span>
                <Button small onClick={() => void sync()} disabled={!!b.busy}>Back up now</Button>
                <Button small onClick={() => void chooseFolder()} disabled={!!b.busy}>Change folder</Button>
              </>
            )}
            {b.status === 'ok' && b.missing.length > 0 && (
              <Button small primary disabled={!!b.busy} onClick={() => void restore()}>Bring back {b.missing.length} sound{b.missing.length === 1 ? '' : 's'} from the backup</Button>
            )}
          </div>
          {b.busy && <span style={{ fontSize: 12 }}>{b.busy}</span>}
          {note && <span style={{ fontSize: 12 }}>{note}</span>}
          {b.error && <span style={{ fontSize: 12, color: 'var(--danger, #ff6b6b)' }}>{b.error}</span>}
        </>
      )}
    </>
  );
}

/** under the top bar: only when the folder needs a click, or holds sounds the library lacks */
export function BackupBar() {
  const b = useBackup();
  const [hide, setHide] = useState(false);
  const [note, setNote] = useState('');
  if (hide || b.status === 'unsupported' || b.status === 'none') return null;
  const ask = b.status === 'needs-permission';
  const lost = b.status === 'ok' && b.missing.length > 0;
  // everyday backing up stays quiet (Settings shows it); the bar is for what needs you
  if (!ask && !lost && !note) return null;
  const restore = async () => { const k = await restoreMissing(); setNote(`${k} sound${k === 1 ? '' : 's'} brought back from the backup folder`); };
  return (
    <div style={{ position: 'fixed', top: 'var(--topbar-h)', left: 0, right: 0, zIndex: 9, display: 'flex', gap: 10, alignItems: 'center', padding: '6px 12px', borderBottom: '1px solid var(--line-strong)', fontSize: 12, background: 'var(--bg)' }}>
      {ask && <><span>The backup folder "{b.folder}" needs your OK after a restart.</span><Button small primary onClick={() => void reconnect()}>Allow</Button></>}
      {lost && !b.busy && <><span>{b.missing.length} sound{b.missing.length === 1 ? ' is' : 's are'} in the backup folder but not in the library.</span><Button small primary onClick={() => void restore()}>Bring them back</Button></>}
      {b.busy && <span>{b.busy}</span>}
      {note && !b.busy && <span>{note}</span>}
      <span style={{ flex: 1 }} />
      <Button small onClick={() => setHide(true)}>hide</Button>
    </div>
  );
}
