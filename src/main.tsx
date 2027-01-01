import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App.tsx'
import { applyRememberedLook } from './store/device.ts'

// The theme last used on this device, so the screens before sign-in match the dashboard behind them.
applyRememberedLook()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// The service worker keeps the page itself (not its data) available through short server outages.
// Not used while developing.
if ('serviceWorker' in navigator && import.meta.env.PROD)
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js')
  })
