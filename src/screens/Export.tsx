import { Panel } from '../components/ui';
import { ScreenFrame } from './ScreenFrame';

/** Phase 8: export objects and stems with metadata. No mockup yet. */
export function Export() {
  return (
    <ScreenFrame
      title="Export"
      subtitle="finished objects to the DAW"
      main={
        <Panel title="Objects ready to export">
          <div className="placeholder">file names · metadata · stems with cue points · phase 8</div>
        </Panel>
      }
    />
  );
}
