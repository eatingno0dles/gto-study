import { useEffect } from 'react'
import { Link, useRoute } from './lib/router'
import { useProgress } from './lib/progress'
import { Home } from './pages/Home'
import { ModulePage } from './pages/ModulePage'
import { Practice } from './pages/Practice'
import { Review } from './pages/Review'
import { Settings } from './pages/Settings'
import { Solver } from './pages/Solver'
import { BuildPage } from './postflop/SpotBuilder'
import { StudyIndex } from './pages/StudyIndex'
import { WeakSpots } from './pages/WeakSpots'

const NAV = [
  { to: '/', label: 'Home' },
  { to: '/study', label: 'Study' },
  { to: '/practice', label: 'Practice' },
  { to: '/solver', label: 'Solver' },
  { to: '/settings', label: 'Settings' },
]

export default function App() {
  const route = useRoute()
  const { settings } = useProgress()

  useEffect(() => {
    const root = document.documentElement
    if (settings.theme === 'system') delete root.dataset.theme
    else root.dataset.theme = settings.theme
    root.dataset.deck = settings.fourColour ? 'four' : 'two'
  }, [settings.theme, settings.fourColour])

  // A new page starts at the top, as it would with full page loads.
  const path = route.split('?')[0]
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [path])

  const section = '/' + (path.split('/')[1] ?? '')
  let page
  if (route === '/') page = <Home />
  else if (route === '/study') page = <StudyIndex />
  else if (route === '/study/review') page = <Review />
  else if (route.startsWith('/study/')) page = <ModulePage id={route.slice('/study/'.length)} />
  else if (route === '/practice' || route.startsWith('/practice?')) page = <Practice />
  else if (route === '/practice/weak-spots') page = <WeakSpots />
  else if (route === '/solver' || route.startsWith('/solver?')) page = <Solver />
  else if (route === '/solver/build' || route.startsWith('/solver/build?')) page = <BuildPage />
  else if (route === '/settings') page = <Settings />
  else
    page = (
      <div className="page page-narrow">
        <h1>Page not found</h1>
        <p>
          <Link to="/">Back to the start</Link>
        </p>
      </div>
    )

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="brand">
            <span className="brand-mark">♠</span>
            <span>GTO Study</span>
          </Link>
          <nav className="nav" aria-label="Main">
            {NAV.map((n) => (
              <Link key={n.to} to={n.to} className={section === n.to ? 'active' : undefined}>
                {n.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <main>{page}</main>
    </>
  )
}
