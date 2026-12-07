import { defineConfig } from 'vite'

// Fixed port: must match the Google OAuth Client ID authorized origin.
export default defineConfig({
	server: { port: 5274, strictPort: true },
	preview: { port: 5274, strictPort: true },
})
