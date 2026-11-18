// Analyst "Search" tab: W2 radius search and W3 semantic search.
// Both stay mounted once opened, so each keeps its inputs and results.
import { useState } from 'react'
import RadiusSearch from './RadiusSearch'
import SemanticSearch from './SemanticSearch'

const KINDS = [
  ['radius', 'Radius search', 'Incidents within a distance of a point (PostGIS)'],
  ['semantic', 'Semantic search', 'Reports by meaning (pgvector)'],
]

export default function SearchPage({ options, defaults, visible, onSelect }) {
  const [kind, setKind] = useState('radius')
  const [semanticOpened, setSemanticOpened] = useState(false)

  const choose = (next) => {
    setKind(next)
    if (next === 'semantic') setSemanticOpened(true)
  }

  return (
    <div className="page" hidden={!visible}>
      <div className="subtabs" role="tablist" aria-label="Search type">
        {KINDS.map(([id, label, hint]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={kind === id}
            className={kind === id ? 'active' : ''}
            title={hint}
            onClick={() => choose(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <RadiusSearch options={options} defaults={defaults} visible={visible && kind === 'radius'} onSelect={onSelect} />
      {semanticOpened && (
        <SemanticSearch options={options} visible={visible && kind === 'semantic'} onSelect={onSelect} />
      )}
    </div>
  )
}
