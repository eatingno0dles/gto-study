import { useState } from 'react'
import { resetProgress, updateSettings, useProgress, type Theme } from '../lib/progress'
import { resetReview } from '../lib/reviewStore'
import { clearDecisionLog, useDecisionLog } from '../postflop/decisionLog'
import { Cards } from '../ui/cards'
import { Segmented } from '../ui/controls'
import { Panel } from '../ui/lesson'

export function Settings() {
  const { settings, modules } = useProgress()
  const [confirming, setConfirming] = useState(false)
  const attempts = Object.values(modules).reduce((n, m) => n + m.attempts.length, 0)
  const logged = useDecisionLog().length

  return (
    <div className="page page-narrow">
      <h1>Settings</h1>
      <p className="muted">Stored in this browser only.</p>

      <Panel title="Appearance">
        <div className="stack">
          <div className="btn-row">
            <span style={{ minWidth: 110 }}>Theme</span>
            <Segmented<Theme>
              label="Theme"
              value={settings.theme}
              onChange={(theme) => updateSettings({ theme })}
              options={[
                { value: 'system', label: 'Match system' },
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' },
              ]}
            />
          </div>
          <div className="btn-row">
            <span style={{ minWidth: 110 }}>Card colours</span>
            <Segmented
              label="Card colours"
              value={settings.fourColour ? 'four' : 'two'}
              onChange={(v) => updateSettings({ fourColour: v === 'four' })}
              options={[
                { value: 'four', label: 'Four-colour' },
                { value: 'two', label: 'Red and black' },
              ]}
            />
            <Cards cards="AsKhQdJc" size="sm" />
          </div>
        </div>
      </Panel>

      <Panel title="Course">
        <div className="stack">
          <label className="btn-row" style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={settings.unlockAll}
              onChange={(e) => updateSettings({ unlockAll: e.target.checked })}
            />
            <span>
              Unlock every module
              <span className="muted small"> · skips the quiz gates, for when you already know the earlier material</span>
            </span>
          </label>
          <div className="btn-row">
            {confirming ? (
              <>
                <span>
                  Delete {attempts} recorded quiz attempts, the review schedule and {logged} logged postflop decisions?
                </span>
                <button
                  className="btn"
                  style={{ borderColor: 'var(--bad)', color: 'var(--bad)' }}
                  onClick={() => {
                    resetProgress()
                    resetReview()
                    clearDecisionLog()
                    setConfirming(false)
                  }}
                >
                  Yes, reset progress
                </button>
                <button className="btn btn-ghost" onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button className="btn" disabled={attempts === 0 && logged === 0} onClick={() => setConfirming(true)}>
                Reset progress
              </button>
            )}
          </div>
        </div>
      </Panel>
    </div>
  )
}
