import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import './styles/global.css'
import App from './App.jsx'
import { campgroundMapQuery, primeCampgroundMap } from './api/client.js'

// Opening a region directly: ask for its campgrounds now, not after the map
// code has downloaded. No filters are set on a fresh page.
const region = new URLSearchParams(window.location.search).get('region')
if (region) primeCampgroundMap(campgroundMapQuery(region, {}))

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
