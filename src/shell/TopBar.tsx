import { Slider, Tab, Button } from '../components/ui';
import { STAGES } from '../lib/types';
import { useApp } from '../state/store';

export function TopBar({ onDiary, onCredits, onTree, onSettings }: { onDiary: () => void; onCredits: () => void; onTree: () => void; onSettings: () => void }) {
  const { stage, setStage, pieceTitle, setPieceTitle, warmth, setWarmth } = useApp();
  return (
    <header className="topbar">
      <span className="logo">unPOINT</span>
      {STAGES.map((s) => (
        <Tab key={s.id} active={stage === s.id} onClick={() => setStage(s.id)}>
          {s.label}
        </Tab>
      ))}
      <span className="spacer" />
      <label className="piece">
        <span className="label">Piece</span>
        <input value={pieceTitle} onChange={(e) => setPieceTitle(e.target.value)} spellCheck={false} />
      </label>
      <div className="warmth">
        <span className="label">Warmth</span>
        <Slider inline value={warmth} onChange={setWarmth} format={(v) => `${v}%`} />
      </div>
      <Button onClick={onTree}>Family tree</Button>
      <Button onClick={onDiary}>Diary</Button>
      <Button onClick={onSettings}>Settings</Button>
      <Button onClick={onCredits}>Credits</Button>
    </header>
  );
}
