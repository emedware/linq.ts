import { defineConfig } from 'vite'

// Fixed strict port so the documented URL and browser checks stay stable.
export default defineConfig({
	server: { port: 5313, strictPort: true },
	preview: { port: 5313, strictPort: true },
})
