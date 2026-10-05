import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// HTTPS on the LAN so the Quest browser can open it directly (WebXR needs a secure context).
// `vite --mode http` serves plain HTTP for desktop testing on localhost.
export default defineConfig(({ mode }) => ({
  plugins: mode === 'http' ? [] : [basicSsl()],
  server: { host: true, port: mode === 'http' ? 5174 : 5173 },
}));
