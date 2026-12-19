import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Home } from '../pages/Home'
import { Practice } from '../pages/Practice'
import { Review } from '../pages/Review'
import { Settings } from '../pages/Settings'
import { Solver } from '../pages/Solver'
import { StudyIndex } from '../pages/StudyIndex'
import { MODULES } from './curriculum'

// Renders every lesson and page to a string. This catches exceptions thrown while
// rendering (bad data, missing imports) without needing a browser.

describe('rendering', () => {
  for (const m of MODULES.filter((x) => x.Lesson)) {
    it(`renders lesson ${m.id}`, () => {
      const Lesson = m.Lesson!
      const html = renderToString(<Lesson />)
      expect(html.length).toBeGreaterThan(2000)
      expect(html).toContain('Gate quiz')
      expect(html).toContain('Check your assumptions')
    })
  }

  it('renders the pages', () => {
    expect(renderToString(<Home />)).toContain('Module 0')
    expect(renderToString(<StudyIndex />)).toContain('Foundations')
    expect(renderToString(<Practice />)).toContain('Practice')
    expect(renderToString(<Solver />)).toContain('Solver')
    expect(renderToString(<Settings />)).toContain('Theme')
    expect(renderToString(<Review />)).toContain('Pass the quiz at the end of a module')
  })
})
