import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const splitProxyTarget =
    process.env.FRONTEND_SPLIT_DEV === 'true'
      ? process.env.VITE_DEV_PROXY_TARGET || `http://127.0.0.1:${process.env.BACKEND_PORT || 4949}`
      : undefined;
  const apiProxy = splitProxyTarget
    ? {
        '/api': {
          target: splitProxyTarget,
          changeOrigin: true,
          secure: false,
        },
      }
    : undefined;

  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: process.env.FRONTEND_HOST || '127.0.0.1',
      port: Number(process.env.FRONTEND_PORT || 1119),
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      ...(apiProxy ? {proxy: apiProxy} : {}),
    },
    preview: {
      host: process.env.FRONTEND_HOST || '127.0.0.1',
      port: Number(process.env.FRONTEND_PORT || 1119),
      ...(apiProxy ? {proxy: apiProxy} : {}),
    },
  };
});
