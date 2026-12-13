// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// Built into ../app and served by the HQ server at /app/ (it injects window.HQ_TOKEN into index.html).
export default defineConfig({
  base: '/app/',
  plugins: [react(), tailwindcss()],
  // the shared data layer (api client, view models, time and markdown helpers) lives in dashboard/lib
  resolve: { alias: { '@lib': fileURLToPath(new URL('../lib', import.meta.url)) } },
  server: { fs: { allow: ['..'] } },
  build: { outDir: '../app', emptyOutDir: true, chunkSizeWarningLimit: 900 },
});
