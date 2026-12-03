import { useState, type ReactNode } from 'react'

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="lesson-section">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

export function Formula({ children }: { children: ReactNode }) {
  return <div className="formula">{children}</div>
}

export function Callout({
  kind = 'note',
  title,
  children,
}: {
  kind?: 'note' | 'key' | 'warn'
  title?: string
  children: ReactNode
}) {
  return (
    <div className={`callout callout-${kind}`}>
      {title && <div className="callout-title">{title}</div>}
      {children}
    </div>
  )
}

export function Panel({
  title,
  tag,
  children,
}: {
  title?: string
  tag?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="panel">
      {(title || tag) && (
        <div className="panel-title">
          {title && <h3>{title}</h3>}
          {tag}
        </div>
      )}
      {children}
    </div>
  )
}

/** A worked example revealed one step at a time, so the reader can try each step first. */
export function Worked({ title, steps }: { title: string; steps: ReactNode[] }) {
  const [shown, setShown] = useState(1)
  return (
    <Panel title={title} tag={<span className="tag">Worked example</span>}>
      <div className="worked">
        <ol>
          {steps.slice(0, shown).map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
        {shown < steps.length ? (
          <div className="btn-row" style={{ marginTop: 10 }}>
            <button className="btn btn-sm" onClick={() => setShown(shown + 1)}>
              Next step
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setShown(steps.length)}>
              Show all
            </button>
          </div>
        ) : null}
      </div>
    </Panel>
  )
}
