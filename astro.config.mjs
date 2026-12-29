// @ts-check
import { defineConfig } from "astro/config";

import cloudflare from "@astrojs/cloudflare";

import react from "@astrojs/react";
import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  adapter: cloudflare({
    persistState: {
      path: '../.ebichu-state'
    }
  }),
  security: {
    checkOrigin: false,
    // Local Miniflare uploads use a single PUT action for files up to
    // SINGLE_PUT_MAX_BYTES (32 MB), plus multipart form overhead.
    actionBodySizeLimit: 33 * 1024 * 1024,
  },

  integrations: [react()],

  vite: {
    optimizeDeps: {
      include: ["react-dom/client"],
    },
    build: {
      commonjsOptions: {
        include: [/react-dom\/client/, /node_modules/],
      },
    },
    // @ts-ignore
    plugins: [tailwindcss()],
  },
});
