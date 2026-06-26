import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Required so asset paths resolve correctly when loaded from the file system by PyWebView
  base: './',
  server: {
    port: 5173,
  },
})
