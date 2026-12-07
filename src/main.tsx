import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Self-hosted, so the page makes no request to a font CDN.
import '@fontsource/inter/500.css'
import '@fontsource/inter/800.css'
import './index.css'
import App from './App.tsx'
import brand from './brand.json'

// The brand colors live in one file, shared with the app icon (npm run icons).
const root = document.documentElement.style
root.setProperty('--brand', brand.brand)
root.setProperty('--ink', brand.ink)
root.setProperty('--paper', brand.paper)
root.setProperty('--stone', brand.stone)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
