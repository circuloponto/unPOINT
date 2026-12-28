import { useRef } from 'react';
import { importFiles, type ImportResult } from '../lib/ingest';
import { Button } from './ui';

export const AUDIO_ACCEPT = 'audio/*,.wav,.aif,.aiff,.aifc,.flac,.mp3,.ogg,.m4a';

export function LoadAudioButton({
  onResult,
  onBusy,
  label = 'Load audio',
}: {
  onResult?: (r: ImportResult) => void;
  onBusy?: (busy: boolean) => void;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);

  const handle = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    onBusy?.(true);
    const r = await importFiles(Array.from(files));
    onBusy?.(false);
    if (onResult) onResult(r);
    else if (r.failed.length) alert(r.failed.map((f) => `${f.name}: ${f.reason}`).join('\n'));
    if (input.current) input.current.value = '';
  };

  return (
    <>
      <Button onClick={() => input.current?.click()} style={{ width: '100%' }}>
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept={AUDIO_ACCEPT}
        multiple
        hidden
        onChange={(e) => void handle(e.target.files)}
      />
    </>
  );
}
