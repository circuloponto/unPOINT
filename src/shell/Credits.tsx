import { Button, Panel } from '../components/ui';

const ITEMS: { name: string; what: string }[] = [
  { name: 'unPOINT licence', what: 'unPOINT is free software under the GNU General Public License, version 3 or later (see LICENSE and NOTICE.md in the source). There is no warranty.' },
  { name: 'BEASTtools v1.0 (University of Birmingham, BEAST)', what: '© 2011 Daniel Barreiro, Pete Batchelor, Eric Bumstead, James Carpenter, Alex Harker, Jonty Harrison, Erik Oña and Chris Tarren, with special thanks to Ben Thigpen. GPL-3 or later. The tools marked "BEAST" in the palette are ports of BEASTtools to stereo and the browser. This is a modified version: the originals are Max/MSP patches for 2- and 8-channel work, and any fault in the ports belongs to unPOINT, not to the BEASTtools authors.' },
  { name: 'Composers\' Desktop Project (CDP)', what: 'Trevor Wishart and many contributors. Many of the process families here (waveset distortion, spectral blur / focus / stretch, brassage, grain, pitch-synchronous grains, texture) follow methods documented by CDP and described in the concept notes. No CDP source code is included in this build. If CDP code is compiled into unPOINT later it stays under its own licence (LGPL-2.1), and this page will list it.' },
  { name: 'Trevor Wishart, Audible Design', what: 'The waveset idea: a pseudo-cycle between two zero crossings, and the operations on it.' },
  { name: 'Curtis Roads, Microsound', what: 'Grain clouds, granulation, pulsar synthesis, trainlets and the perceptual zones used in the particle engine\'s hints.' },
  { name: 'Texture engine typology', what: 'The states, propagation modes, textons and filaments follow the typology described in the concept notes for this project.' },
  { name: 'Phase vocoder and WSOLA', what: 'The spectral processes and time stretching are standard published techniques (phase vocoder with true-frequency tracking, waveform-similarity overlap-add), implemented from scratch for this app.' },
  { name: 'Reverb and filter designs', what: 'Feedback delay network reverb, Zavalishin state-variable filters, RBJ biquads and Schroeder allpasses are standard published designs.' },
  { name: 'React, zustand, idb, Vite, TypeScript', what: 'Open-source libraries (MIT / Apache-2.0 licences) that the app is built with.' },
  { name: 'IBM Plex Mono', what: 'Typeface by IBM, SIL Open Font Licence 1.1.' },
];

export function CreditsOverlay({ onClose }: { onClose: () => void }) {
  return (
    <div
      role="dialog"
      aria-label="Credits"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'grid', placeItems: 'center', zIndex: 10 }}
      onClick={onClose}
    >
      <div style={{ width: 680, maxHeight: '85vh', overflow: 'auto', background: 'var(--bg)' }} onClick={(e) => e.stopPropagation()}>
        <Panel title="Credits and licences" accent aside={<Button small onClick={onClose}>Close</Button>}>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.6 }}>
            unPOINT stands on a long tradition of electroacoustic research and software. This list says where the ideas come from and what is, and is not, included.
          </span>
          {ITEMS.map((i) => (
            <div key={i.name} style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
              <div style={{ color: 'var(--accent)' }}>{i.name}</div>
              <div className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.6 }}>{i.what}</div>
            </div>
          ))}
        </Panel>
      </div>
    </div>
  );
}
