import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The library lives in the browser's storage, which belongs to one address (host + port). A fixed port keeps it the
// same address every time: if the port is busy Vite stops with an error instead of quietly opening an empty library
// on another one.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
});
