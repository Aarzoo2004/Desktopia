/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // the demo data lives next to the frontend (../demo); it is imported lazily and only in demo mode
  // ../guide is allowed so Settings can serve indexing-guide.md, summarizer-guide.md, and scripts from guide/ for manual download.
  server: { fs: { allow: ['.', '../demo', '../guide'] } },
  // the layout tests are CPU-heavy; a generous limit keeps them from timing out when files run in parallel
  test: { testTimeout: 60000 },
})
