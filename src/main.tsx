import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { startDisk } from './lib/disk';
import './styles/global.css';

// the disk copy is asked first: presets and other small settings the browser lost are back before any screen reads them
// on a web space with PHP, stats.php (next to the app) counts the visit; nothing is counted while developing
if (import.meta.env.PROD) void fetch('stats.php?hit=1', { method: 'POST', keepalive: true }).catch(() => { /* no counter on this host */ });

void startDisk().then(async () => {
  const { App } = await import('./App');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
