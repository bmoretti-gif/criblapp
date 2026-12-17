import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@capra/theme/base.css'
import '@capra/core/styles.css'
import '@capra/icons/styles.css'
import App from './app/App'
import './design-system/tokens.css'
import './design-system/global.css'

/**
 * The theme bridge lives inside <AppProviders> (src/app/providers.tsx) because
 * charts need the theme as a React value, not only as a body class. The
 * first-paint hint is applied there too, before the first render.
 */
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
