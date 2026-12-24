import { fileURLToPath, URL } from 'node:url';
import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// Base path defaults to '/' for standard web deploys and './' for Electron.
const desktop = process.env.VITE_DESKTOP === 'true';
const base = process.env.VITE_BASE ?? (desktop ? './' : '/');
const PACKAGE = createRequire(import.meta.url)('./package.json') as { version: string };
const APP_VERSION = PACKAGE.version;

export default defineConfig({
  base,
  define: { __BRAIN_VERSION__: JSON.stringify(APP_VERSION) },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    // The Mac-only chrome in globals.css keys off this attribute, and it has to be
    // in the HTML itself: set from JS it would arrive a frame after the first paint.
    desktop && {
      name: 'brain-desktop-html',
      transformIndexHtml: (html: string) => html.replace('<html ', '<html data-desktop '),
    },
    !desktop &&
      VitePWA({
        registerType: 'autoUpdate',
        manifest: {
          name: 'Brain',
          short_name: 'Brain',
          description: 'A personal knowledge graph and AI agent workspace.',
          theme_color: '#0B0B0C',
          background_color: '#0B0B0C',
          display: 'standalone',
          start_url: base,
          scope: base,
          // An SVG-only manifest is not installable on Android: Chrome requires a
          // raster icon of at least 192px, and a separate `maskable` one, or it
          // silently withholds the install prompt with no error anywhere.
          icons: [
            { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
            { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            {
              // Full-bleed, glyph inside the safe zone — the platform applies its
              // own mask, so rounded corners baked into the art would clip wrong.
              src: 'icon-maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          // Firestore has its own offline layer; the service worker only caches the shell.
          navigateFallback: `${base}index.html`,
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          // No background-sync plugin: Firestore's own offline queue already
          // holds writes and replays them on reconnect, and a second queue over
          // the top of it would be a second chance to lose or duplicate a write.
        },
      }),
  ],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'desktop/**/*.test.ts', 'shared/**/*.test.ts'],
  },
  build: {
    target: 'es2022',
    // ADR 0001 §6: the app is auth-gated, so the login shell must not carry Firestore.
    // Everything past sign-in is lazy; these manual chunks keep the split legible in
    // the bundle report rather than leaving it to whatever Rolldown decides.
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        // Separate runtime entries avoid a dependency-cycle mega-chunk and preserve lazy language parsers.
        'codemirror-state': fileURLToPath(
          new URL('./node_modules/@codemirror/state/dist/index.js', import.meta.url),
        ),
        'codemirror-view': fileURLToPath(
          new URL('./node_modules/@codemirror/view/dist/index.js', import.meta.url),
        ),
        'codemirror-language': fileURLToPath(
          new URL('./node_modules/@codemirror/language/dist/index.js', import.meta.url),
        ),
        ...(desktop ? { orb: fileURLToPath(new URL('./orb.html', import.meta.url)) } : {}),
      },
      output: {
        manualChunks(id: string) {
          if (id.includes('/firebase/firestore') || id.includes('@firebase/firestore')) {
            return 'firebase-store';
          }
          if (id.includes('/firebase/auth') || id.includes('@firebase/auth')) {
            return 'firebase-auth';
          }
          return null;
        },
      },
    },
  },
});
