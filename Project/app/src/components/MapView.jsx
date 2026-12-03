// W1 map: Leaflet base map with
//  * Clusters layer: clustered incident markers (FR10). Click a marker -> detail modal (FR11).
//  * Heatmap layer: density of the same incident points (FR10), drawn with leaflet.heat.
//  * Regions layer: polygons from PostGIS shaded by incident count (choropleth):
//    countries in the world view, the regions of a country once one is chosen.
//    Click a country -> show its regions; click a region -> filter to that region.
// The same boundaries are drawn as thin outlines in the other layers.
import { useEffect, useRef } from 'react'
import { MapContainer, GeoJSON, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet.markercluster'
import 'leaflet.heat'
import BaseTiles from './BaseTiles'
import { TYPE_COLORS, REGION_BINS, typeColor, regionColor, formatDate, formatNumber } from '../lib/format'

export const WORLD_CENTER = [20, 15]
export const WORLD_ZOOM = 2
export const MIN_ZOOM = 2
export const MAX_ZOOM = 18

const iconCache = new Map()
function iconFor(type) {
  if (!iconCache.has(type)) {
    iconCache.set(type, L.divIcon({
      className: 'incident-marker',
      html: `<span style="background:${typeColor(type)}"></span>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    }))
  }
  return iconCache.get(type)
}

export function ClusterLayer({ incidents, onSelect }) {
  const map = useMap()
  const groupRef = useRef(null)
  const onSelectRef = useRef(onSelect)

  useEffect(() => {
    onSelectRef.current = onSelect
  }, [onSelect])

  // Create the cluster group once per map.
  useEffect(() => {
    const group = L.markerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 50,
      spiderfyOnMaxZoom: true, // incidents at the same place fan out on click
      chunkedLoading: true, // keeps the page responsive with thousands of markers
    })
    groupRef.current = group
    map.addLayer(group)
    return () => {
      map.removeLayer(group)
      groupRef.current = null
    }
  }, [map])

  // Replace the markers whenever the incident list changes.
  useEffect(() => {
    const group = groupRef.current
    if (!group) return
    group.clearLayers()
    const markers = incidents.map((inc) => {
      const marker = L.marker([inc.lat, inc.lon], {
        icon: iconFor(inc.event_type),
        title: `${inc.event_type} · ${inc.location_name} · ${formatDate(inc.event_date)}`,
        keyboard: true,
      })
      marker.on('click', () => onSelectRef.current(inc.incident_id))
      return marker
    })
    group.addLayers(markers)
  }, [incidents])

  return null
}

// leaflet.heat draws on the next animation frame. If the layer is removed
// before that frame (React re-creates it in development, or the layer is
// switched quickly), the frame would run without a map; skip it then.
const SafeHeatLayer = L.HeatLayer.extend({
  _redraw() {
    if (this._map) L.HeatLayer.prototype._redraw.call(this)
    else this._frame = null
  },
})

// Heatmap colours, low to high density (also drawn in the legend).
export const HEAT_GRADIENT = { 0.2: '#2563eb', 0.4: '#06b6d4', 0.6: '#84cc16', 0.8: '#f59e0b', 1: '#dc2626' }

// Density of the incident points. Each incident adds the same weight; where
// many overlap the colour moves from blue to red. The layer is only on the
// map while its page is visible: leaflet.heat cannot draw into a hidden
// (zero-size) map.
function HeatLayer({ incidents, visible }) {
  const map = useMap()
  const layerRef = useRef(null)

  useEffect(() => {
    if (!visible) return
    const layer = new SafeHeatLayer([], {
      radius: 14,
      blur: 16,
      minOpacity: 0.35,
      maxZoom: 11, // points count at full weight from this zoom in
      max: 1,
      gradient: HEAT_GRADIENT,
    })
    layerRef.current = layer
    map.addLayer(layer)
    return () => {
      map.removeLayer(layer)
      layerRef.current = null
    }
  }, [map, visible])

  useEffect(() => {
    layerRef.current?.setLatLngs(incidents.map((inc) => [inc.lat, inc.lon, 0.5]))
  }, [incidents, visible])

  return null
}

// Which filter a shape stands for: a country (world view) or a region.
const shapeId = (level, p) => (level === 'country' ? p.country_id : p.region_id)

function RegionLayer({ regions, layer, selectedCountryId, selectedRegionId, onShapeClick }) {
  const choropleth = layer === 'regions'
  const level = regions?.level ?? 'region'
  const selectedId = level === 'country' ? selectedCountryId : selectedRegionId
  const onClickRef = useRef(onShapeClick)
  useEffect(() => {
    onClickRef.current = onShapeClick
  }, [onShapeClick])

  const style = (feature) => {
    const p = feature.properties
    const selected = String(shapeId(level, p)) === String(selectedId)
    return choropleth
      ? { color: selected ? '#111827' : '#4b5563', weight: selected ? 3 : 1, fillColor: regionColor(p.incidents), fillOpacity: 0.75 }
      : { color: selected ? '#111827' : '#374151', weight: selected ? 2.5 : 1, opacity: selected ? 0.9 : 0.45, fill: false, dashArray: selected ? null : '3 3' }
  }

  const onEachFeature = (feature, lyr) => {
    if (!choropleth) return
    const p = feature.properties
    const tip = document.createElement('div')
    const name = document.createElement('strong')
    name.textContent = p.name // names come from the data: set as text, never as HTML
    tip.append(name, document.createElement('br'),
      `${formatNumber(p.incidents)} incidents · ${formatNumber(p.deaths)} deaths`, document.createElement('br'))
    const hint = document.createElement('em')
    hint.textContent = level === 'country' ? 'Click to show its regions' : 'Click to show this region'
    tip.append(hint)
    lyr.bindTooltip(tip, { sticky: true })
    lyr.on({
      click: () => onClickRef.current({ level, id: shapeId(level, p), countryId: p.country_id }),
      mouseover: (e) => e.target.setStyle({ weight: 3, color: '#111827' }),
      mouseout: (e) => e.target.setStyle(style(feature)),
    })
  }

  if (!regions?.features?.length) return null
  // The key forces a rebuild when the data, layer or selection changes
  // (react-leaflet's GeoJSON does not watch its data prop).
  const key = `${layer}-${level}-${selectedId}-${regions.features.map((f) => `${shapeId(level, f.properties)}:${f.properties.incidents}`).join(',')}`
  return (
    <GeoJSON
      key={key}
      data={regions}
      style={style}
      onEachFeature={onEachFeature}
      interactive={choropleth}
    />
  )
}

// Zoom to the chosen region, else to the chosen country (the box around its
// incidents), else back out to the world.
function FitToSelection({ regions, countries, selectedCountryId, selectedRegionId }) {
  const map = useMap()
  const lastRef = useRef('world')
  useEffect(() => {
    const target = selectedRegionId ? `r${selectedRegionId}` : selectedCountryId ? `c${selectedCountryId}` : 'world'
    if (lastRef.current === target) return
    if (target === 'world') {
      lastRef.current = target
      map.flyTo(WORLD_CENTER, WORLD_ZOOM, { duration: 0.6 })
      return
    }
    let bounds = null
    if (selectedRegionId) {
      const feature = regions?.level === 'region'
        ? regions.features.find((f) => String(f.properties.region_id) === String(selectedRegionId))
        : null
      if (!feature) return // wait until the country's regions have loaded
      bounds = L.geoJSON(feature).getBounds()
    } else {
      const country = countries?.find((c) => String(c.country_id) === String(selectedCountryId))
      if (!country?.bbox || country.bbox.some((v) => v == null)) return // wait for the filter options
      const [west, south, east, north] = country.bbox
      bounds = L.latLngBounds([south, west], [north, east])
    }
    lastRef.current = target
    // maxZoom: a country with a single event has a box of zero size
    map.flyToBounds(bounds, { padding: [30, 30], maxZoom: 8, duration: 0.6 })
  }, [map, regions, countries, selectedCountryId, selectedRegionId])
  return null
}

// Leaflet measures its container once; a map inside a hidden tab must be
// told to re-measure when the tab is shown again.
export function InvalidateOnShow({ visible }) {
  const map = useMap()
  useEffect(() => {
    if (visible) map.invalidateSize()
  }, [map, visible])
  return null
}

// `children` are drawn over the map (loading and empty-state notes).
export default function MapView({
  incidents, regions, layer, countries, selectedCountryId, selectedRegionId, onSelect, onShapeClick, visible = true, children,
}) {
  // Sort the stops: JavaScript lists the key "1" before "0.2".
  const heatStops = Object.entries(HEAT_GRADIENT)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([at, color]) => `${color} ${Number(at) * 100}%`)
  return (
    <div className="map-wrap">
      <MapContainer
        center={WORLD_CENTER}
        zoom={WORLD_ZOOM}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        className="map"
        worldCopyJump
      >
        <BaseTiles maxZoom={MAX_ZOOM} />
        <RegionLayer
          regions={regions}
          layer={layer}
          selectedCountryId={selectedCountryId}
          selectedRegionId={selectedRegionId}
          onShapeClick={onShapeClick}
        />
        {layer === 'clusters' && <ClusterLayer incidents={incidents} onSelect={onSelect} />}
        {layer === 'heatmap' && <HeatLayer incidents={incidents} visible={visible} />}
        <FitToSelection
          regions={regions}
          countries={countries}
          selectedCountryId={selectedCountryId}
          selectedRegionId={selectedRegionId}
        />
        <InvalidateOnShow visible={visible} />
      </MapContainer>
      {children}

      <div className="legend" aria-label="Legend">
        {layer === 'clusters' ? (
          <>
            <strong>Incident type</strong>
            <ul>
              {Object.entries(TYPE_COLORS).map(([type, color]) => (
                <li key={type}>
                  <span className="dot" style={{ background: color }} />
                  {type}
                </li>
              ))}
            </ul>
            <p className="legend-note">Numbered circles group nearby incidents. Click to zoom in.</p>
          </>
        ) : layer === 'heatmap' ? (
          <>
            <strong>Heat density</strong>
            <div className="heat-scale" style={{ background: `linear-gradient(to right, ${heatStops.join(', ')})` }} />
            <div className="heat-ends"><span>Few incidents</span><span>Many</span></div>
            <p className="legend-note">The same incidents as the clusters, shown as density. Switch to Clusters to open one.</p>
          </>
        ) : (
          <>
            <strong>Incidents per {regions?.level === 'country' ? 'country' : 'region'}</strong>
            <ul>
              {REGION_BINS.map((b) => (
                <li key={b.label}>
                  <span className="swatch" style={{ background: b.color }} />
                  {b.label}
                </li>
              ))}
            </ul>
            <p className="legend-note">
              Counts follow the date and type filters.{' '}
              {regions?.level === 'country' ? 'Click a country to see its regions.' : 'Click a region to show it.'}
            </p>
          </>
        )}
        <p className="legend-source">
          Events: <a href="https://ucdp.uu.se/downloads/" target="_blank" rel="noopener noreferrer">UCDP GED 26.1</a> (CC BY 4.0)
          <br />
          Boundaries: <a href="https://www.geoboundaries.org/" target="_blank" rel="noopener noreferrer">geoBoundaries</a> (open licences, per country)
        </p>
      </div>
    </div>
  )
}
