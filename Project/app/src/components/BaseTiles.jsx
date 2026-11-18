// Base map tiles with automatic fallback.
// OpenStreetMap's own tile server is a volunteer service that throttles apps,
// which left most of the map grey, so Esri's tile service is the main provider.
// If the current provider keeps failing, switch to the next one.
import { useMemo, useRef, useState } from 'react'
import { TileLayer } from 'react-leaflet'

// Measured 15 Nov 2026: Esri filled the whole map in about 1.6 s. OpenStreetMap
// filled about half in 15 s. CARTO now serves "API KEY REQUIRED" images.
const PROVIDERS = [
  {
    name: 'Esri World Street Map',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Sources: Esri, HERE, Garmin, USGS, NGA, and others',
    maxZoom: 19,
  },
  {
    name: 'OpenStreetMap',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  },
]

const ERRORS_BEFORE_FALLBACK = 4

export default function BaseTiles({ maxZoom = 18 }) {
  const [index, setIndex] = useState(0)
  const errorsRef = useRef(0)
  const provider = PROVIDERS[index]

  const eventHandlers = useMemo(() => ({
    tileerror: () => {
      errorsRef.current += 1
      if (errorsRef.current >= ERRORS_BEFORE_FALLBACK && index < PROVIDERS.length - 1) {
        errorsRef.current = 0
        setIndex(index + 1)
      }
    },
  }), [index])

  return (
    <TileLayer
      key={provider.name}
      url={provider.url}
      attribution={provider.attribution}
      subdomains={provider.subdomains ?? 'abc'}
      maxZoom={Math.min(maxZoom, provider.maxZoom)}
      maxNativeZoom={provider.maxZoom}
      detectRetina={false}
      keepBuffer={4}
      eventHandlers={eventHandlers}
    />
  )
}
