import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  root,
  base: '/pitch/',
  plugins: [react()],
  build: {
    reportCompressedSize: process.env.REPORT_COMPRESSED_SIZE === '1',
    outDir: '../dist/pitch',
    emptyOutDir: true,
  },
})
