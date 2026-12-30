import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { startDisk } from './lib/disk';
import './styles/global.css';

// the disk copy is asked first: presets and other small settings the browser lost are back before any screen reads them
void startDisk().then(async () => {
  const { App } = await import('./App');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
