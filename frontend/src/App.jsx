import { lazy, Suspense } from 'react'
import { AppProvider, useApp } from './context/AppContext.jsx'
import { HomePageNew as HomePage } from './components/HomePage/HomePageNew.jsx'
import { Splash } from './components/HomePage/Splash.jsx'
import { ErrorBoundary } from './components/shared/ErrorBoundary.jsx'
import { useRegions } from './context/useRegions.js'

// Leaflet and everything on the map screen load only when a region is open.
const Dashboard = lazy(() => import('./Dashboard.jsx'))

function RegionScreen() {
  const { regions } = useRegions()
  return (
    <Suspense fallback={<Splash />}>
      <Dashboard allRegions={regions} />
    </Suspense>
  )
}

function AppInner() {
  const { selectedRegion } = useApp()
  return selectedRegion ? <RegionScreen /> : <HomePage />
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <AppInner />
      </AppProvider>
    </ErrorBoundary>
  )
}
