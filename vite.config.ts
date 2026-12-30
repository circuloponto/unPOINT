import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { diskStore } from './store-server.js';

// The library lives in the browser's storage, which belongs to one address (host + port). A fixed port keeps it the
// same address every time: if the port is busy Vite stops with an error instead of quietly opening an empty library
// on another one.
// diskStore: everything in that storage is also kept in ~/unPOINT-data, and comes back from there if the browser clears it.
export default defineConfig({
  plugins: [react(), diskStore()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
});
