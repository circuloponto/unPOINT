import { useEffect, useState } from 'react';
import { Button, Panel } from './components/ui';
import { Classify } from './screens/Classify';
import { Collect } from './screens/Collect';
import { Compose } from './screens/Compose';
import { Export } from './screens/Export';
import { Transform } from './screens/Transform';
import { CreditsOverlay } from './shell/Credits';
import { FamilyTreeOverlay } from './shell/FamilyTree';
import { SettingsOverlay } from './shell/Settings';
import { TourOverlay } from './shell/Tour';
import { TopBar } from './shell/TopBar';
import { BackupBar } from './shell/Backup';
import { initBackup } from './lib/backup';
import { Transport } from './shell/Transport';
import { startAutosave, useApp } from './state/store';
import { engine } from './audio/engine';
import { getBuffer } from './audio/buffers';

function DiaryOverlay({ onClose }: { onClose: () => void }) {
  const { diary, addDiaryEntry } = useApp();
  const [text, setText] = useState('');
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'grid', placeItems: 'center', zIndex: 10 }}
      onClick={onClose}
    >
      <div style={{ width: 560, maxHeight: '80vh', overflow: 'auto', background: 'var(--bg)' }} onClick={(e) => e.stopPropagation()}>
        <Panel title="Composition diary" accent aside={<Button small onClick={onClose}>Close</Button>}>
          <textarea className="field" placeholder="write an entry" value={text} onChange={(e) => setText(e.target.value)} />
          <Button
            primary
            disabled={!text.trim()}
            onClick={() => {
              addDiaryEntry(text.trim());
              setText('');
            }}
          >
            Add entry
          </Button>
          {diary.map((d) => (
            <div key={d.id}>
              <div className="label">{new Date(d.at).toLocaleDateString()}</div>
              <div>{d.text}</div>
            </div>
          ))}
        </Panel>
      </div>
    </div>
  );
}

export function App() {
  const { ready, hydrate, stage, warmth } = useApp();
  const [diaryOpen, setDiaryOpen] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);

  useEffect(() => {
    void hydrate();
    // ask the browser not to clear the library when it runs short of space (without this it may, silently)
    void navigator.storage?.persist?.().catch(() => false);
    return startAutosave();
  }, [hydrate]);

  // warmth is stored now; audio modules read it from the engine from phase 3 on
  useEffect(() => {
    void warmth;
  }, [warmth]);

  // whatever is selected in the library becomes the transport material
  const selectedId = useApp((s) => s.selectedId);
  const audioRev = useApp((s) => s.audioRev);
  useEffect(() => {
    let cancelled = false;
    if (!selectedId) {
      engine.load(null);
      return;
    }
    void getBuffer(selectedId)
      .then((buf) => {
        if (cancelled) return;
        const loop = useApp.getState().sounds.find((x) => x.id === selectedId)?.loop ?? null;
        engine.load(buf, loop);
      })
      .catch(() => {
        if (!cancelled) engine.load(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, audioRev]);

  // first visit with an empty library: offer the tour once
  useEffect(() => {
    if (!ready) return;
    try {
      if (!localStorage.getItem('unpoint-tour-seen') && useApp.getState().sounds.length === 0) {
        localStorage.setItem('unpoint-tour-seen', '1');
        setTourOpen(true);
      }
    } catch {
      /* storage blocked: skip the first-run tour */
    }
  }, [ready]);

  // the backup folder starts once the library is loaded, so it can tell what the library lacks
  useEffect(() => { if (ready) void initBackup(); }, [ready]);

  if (!ready) return null;

  const screen = {
    collect: <Collect />,
    classify: <Classify />,
    transform: <Transform />,
    compose: <Compose />,
    export: <Export />,
  }[stage];

  return (
    <div className="app" onPointerDown={() => void engine.ensure()}>
      <TopBar onDiary={() => setDiaryOpen(true)} onCredits={() => setCreditsOpen(true)} onTree={() => setTreeOpen(true)} onSettings={() => setSettingsOpen(true)} />
      <BackupBar />
      {screen}
      <Transport />
      {diaryOpen && <DiaryOverlay onClose={() => setDiaryOpen(false)} />}
      {creditsOpen && <CreditsOverlay onClose={() => setCreditsOpen(false)} />}
      {treeOpen && <FamilyTreeOverlay onClose={() => setTreeOpen(false)} />}
      {settingsOpen && <SettingsOverlay onClose={() => setSettingsOpen(false)} onTour={() => setTourOpen(true)} />}
      {tourOpen && <TourOverlay onClose={() => setTourOpen(false)} />}
    </div>
  );
}
