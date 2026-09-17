import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * `VITE_`-prefixed variables are inlined into the bundle at build time, so the
 * dev server reads them from .env and CI can override them per environment.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:4000';

  // Only needed behind a proxy/tunnel that rewrites ports (HTTPS gateway,
  // sandboxed preview): the HMR socket must dial the public port, not Vite's
  // own. Host is intentionally omitted so the browser uses the page hostname.
  const hmrPort = Number(env.VITE_HMR_PORT || 0);
  const hmr = hmrPort
    ? { clientPort: hmrPort, protocol: hmrPort === 443 ? 'wss' : 'ws' }
    : true;

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: Number(env.VITE_CLIENT_PORT || 5173),
      host: true,
      allowedHosts: true,
      hmr,
      proxy: {
        // Used when VITE_API_URL stays relative, so the browser never needs to
        // know which host the API is on — same origin, no CORS in development.
        '/api': { target: apiTarget, changeOrigin: true },
        '/socket.io': { target: apiTarget, changeOrigin: true, ws: true },
      },
    },
    preview: { port: 4173, host: true, allowedHosts: true },
    build: {
      outDir: 'dist',
      sourcemap: mode !== 'production',
      chunkSizeWarningLimit: 700,
      rollupOptions: {
        output: {
          // React and the router change far less often than app code, so a
          // shared vendor chunk keeps repeat deploys cache-friendly.
          manualChunks: {
            vendor: ['react', 'react-dom', 'react-router-dom', 'axios'],
          },
        },
      },
    },
  };
});
