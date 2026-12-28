'use client';
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet-draw';
import 'leaflet/dist/leaflet.css';
import 'leaflet-draw/dist/leaflet.draw.css';
import { Ban, Layers, LocateFixed, ScanLine, Search, Undo2 } from 'lucide-react';
import type { RoofDesign, RoofLayout } from '@solar/core';
import { publicApi } from '@/lib/public-api';

type Shape = RoofDesign['roofs'][number];
type DrawingLayer = 'roofs' | 'obstacles';
export type Drawing = Pick<RoofDesign, 'roofs' | 'obstacles' | 'manualPanelCenters' | 'manualPanelRotations'>;
type Props = {
  drawing: Drawing;
  change: (drawing: Drawing) => void;
  undo: () => void;
  canUndo: boolean;
  layout?: RoofLayout | null;
  manualPlacement: boolean;
  canStartManualPlacement: boolean;
  manualPanelLimit: number | null;
  onManualPlacementChange: (enabled: boolean) => void;
  placePanel: (center: [number, number]) => void;
  movePanel: (index: number, center: [number, number]) => boolean;
  clearPanelPlacements: () => void;
  selectedPanelIndex: number | null;
  onSelectPanel: (index: number | null) => void;
  rotatePanel: (index: number, degrees: number) => void;
  removePanel: (index: number) => void;
  onLocationSelect?: (label: string) => void;
};

const colors: Record<DrawingLayer, string> = { roofs: '#a7ef8f', obstacles: '#ff925c' };
const satelliteAttribution = 'Imagery © Esri, Maxar, Earthstar Geographics and the GIS User Community';
const streetAttribution = '© OpenStreetMap contributors';

export default function RoofMap(props: Props) {
  const node = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const shapes = useRef<L.FeatureGroup | null>(null);
  const satLayer = useRef<L.TileLayer | null>(null);
  const streetLayer = useRef<L.TileLayer | null>(null);
  const locationLayer = useRef<L.LayerGroup | null>(null);
  const layerKinds = useRef(new WeakMap<L.Layer, DrawingLayer>());
  const tool = useRef<L.Draw.Polygon | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const kind = useRef<DrawingLayer>('roofs');

  const [active, setActive] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ lat: number; lon: number; label: string }[]>([]);
  const [message, setMessage] = useState('');
  const [tileError, setTileError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(true);
  const [basemap, setBasemap] = useState<'satellite' | 'street'>('satellite');

  useEffect(() => {
    if (!node.current) return;
    const m = L.map(node.current, { maxZoom: 22, scrollWheelZoom: false }).setView([14.4793, 120.8967], 18);
    map.current = m;

    const sat = L.tileLayer(
      process.env.NEXT_PUBLIC_TILE_URL || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxNativeZoom: 18,
        maxZoom: 22,
        attribution: process.env.NEXT_PUBLIC_TILE_ATTRIBUTION || satelliteAttribution,
      },
    ).addTo(m);
    sat.on('tileerror', () => setTileError(true));
    satLayer.current = sat;

    const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19,
      maxZoom: 22,
      attribution: streetAttribution,
    });
    streetLayer.current = street;

    const group = L.featureGroup().addTo(m);
    shapes.current = group;
    locationLayer.current = L.layerGroup().addTo(m);

    m.addControl(
      new L.Control.Draw({
        position: 'topright',
        draw: false as unknown as L.Control.DrawConstructorOptions['draw'],
        edit: { featureGroup: group },
      }),
    );

    function sync() {
      const value: Drawing = { roofs: [], obstacles: [] };
      group.eachLayer((layer) => {
        if (layer instanceof L.Polygon) {
          value[layerKinds.current.get(layer) ?? 'roofs'].push(layer.toGeoJSON(9).geometry as Shape);
        }
      });
      latest.current.change(value);
    }

    m.on('draw:created', (event) => {
      const layer = (event as L.DrawEvents.Created).layer;
      layerKinds.current.set(layer, kind.current);
      group.addLayer(layer);
      sync();
    });
    m.on('draw:edited draw:deleted', sync);
    m.on('draw:drawstop', () => setActive(''));
    m.on('click', (event) => {
      if (latest.current.manualPlacement && !tool.current?.enabled()) {
        latest.current.placePanel([event.latlng.lng, event.latlng.lat]);
      }
    });

    const observer = new ResizeObserver(() => m.invalidateSize());
    observer.observe(node.current);
    return () => {
      observer.disconnect();
      m.remove();
      map.current = null;
      shapes.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !satLayer.current || !streetLayer.current) return;
    if (basemap === 'satellite') {
      if (m.hasLayer(streetLayer.current)) m.removeLayer(streetLayer.current);
      if (!m.hasLayer(satLayer.current)) satLayer.current.addTo(m);
    } else {
      if (m.hasLayer(satLayer.current)) m.removeLayer(satLayer.current);
      if (!m.hasLayer(streetLayer.current)) streetLayer.current.addTo(m);
    }
  }, [basemap]);

  useEffect(() => {
    const group = shapes.current;
    if (!group) return;
    group.clearLayers();
    for (const key of ['roofs', 'obstacles'] as const) {
      for (const polygon of props.drawing[key]) {
        const layer = L.polygon(
          polygon.coordinates.map((r) => r.map(([lon, lat]) => L.latLng(lat, lon))),
          { color: colors[key], weight: 2, fillOpacity: 0.16 },
        );
        layerKinds.current.set(layer, key);
        group.addLayer(layer);
      }
    }
  }, [props.drawing]);

  useEffect(() => {
    const currentMap = map.current;
    if (!currentMap || !visible || !props.layout) return;
    const activeMap: L.Map = currentMap;
    const group = L.layerGroup().addTo(activeMap);
    const panels = props.layout.panels;
    let drag: {
      layer: L.Polygon;
      index: number;
      ring: [number, number][];
      startPointer: L.Point;
      startCenter: L.Point;
      zoom: number;
    } | null = null;
    function moveDraggedPanel(event: L.LeafletMouseEvent) {
      const current = drag;
      if (!current) return;
      const offset = activeMap.project(event.latlng, current.zoom).subtract(current.startPointer);
      current.layer.setLatLngs([current.ring.map(([lng, lat]) =>
        activeMap.unproject(activeMap.project(L.latLng(lat, lng), current.zoom).add(offset), current.zoom))]);
    }
    function finishDragging(event: L.LeafletMouseEvent) {
      if (!drag) return;
      const current = drag;
      drag = null;
      activeMap.dragging.enable();
      const offset = activeMap.project(event.latlng, current.zoom).subtract(current.startPointer);
      const center = activeMap.unproject(current.startCenter.add(offset), current.zoom);
      if (!props.movePanel(current.index, [center.lng, center.lat])) {
        current.layer.setLatLngs([current.ring.map(([lng, lat]) => L.latLng(lat, lng))]);
      }
    }
    activeMap.on('mousemove', moveDraggedPanel);
    activeMap.on('mouseup', finishDragging);
    function render() {
      group.clearLayers();
      for (const [index, panel] of panels.entries()) {
        const ring: [number, number][] = panel.coordinates[0].map(([lng, lat]) => [lng, lat]);
        const layer = L.polygon(ring.map(([x, y]) => [y, x] as L.LatLngTuple), {
          color: props.manualPlacement && props.selectedPanelIndex === index ? '#ffd166' : '#b4cce1',
          weight: props.manualPlacement && props.selectedPanelIndex === index ? 2 : 0.8,
          fillColor: '#163b60',
          fillOpacity: 0.94,
          interactive: props.manualPlacement,
          bubblingMouseEvents: false,
          className: props.manualPlacement ? 'manual-panel' : undefined,
        }).addTo(group);
        if (props.manualPlacement) {
          layer.on('click', (event) => {
            L.DomEvent.stopPropagation(event.originalEvent);
            props.onSelectPanel(index);
          });
          layer.on('mousedown', (event) => {
            const center = props.drawing.manualPanelCenters?.[index];
            if (!center) return;
            L.DomEvent.stopPropagation(event.originalEvent);
            L.DomEvent.preventDefault(event.originalEvent);
            const zoom = activeMap.getZoom();
            drag = {
              layer,
              index,
              ring,
              startPointer: activeMap.project(event.latlng, zoom),
              startCenter: activeMap.project(L.latLng(center[1], center[0]), zoom),
              zoom,
            };
            activeMap.dragging.disable();
          });
        }
        if (activeMap.getZoom() >= 20 && panels.length < 500) {
          for (const t of [0.25, 0.5, 0.75]) {
            const a = ring[0], b = ring[1], c = ring[2], d = ring[3];
            L.polyline(
              [
                [a[1] + (b[1] - a[1]) * t, a[0] + (b[0] - a[0]) * t],
                [d[1] + (c[1] - d[1]) * t, d[0] + (c[0] - d[0]) * t],
              ],
              { weight: 0.5, color: '#bac8e1', interactive: false },
            ).addTo(group);
          }
        }
      }
    }
    render();
    activeMap.on('zoomend', render);
    return () => {
      if (drag) activeMap.dragging.enable();
      activeMap.off('mousemove', moveDraggedPanel);
      activeMap.off('mouseup', finishDragging);
      activeMap.off('zoomend', render);
      group.remove();
    };
  }, [
    props.layout, props.drawing.manualPanelCenters, visible, props.manualPlacement,
    props.selectedPanelIndex, props.onSelectPanel, props.movePanel,
  ]);

  function draw(key: DrawingLayer) {
    if (!map.current) return;
    props.onManualPlacementChange(false);
    tool.current?.disable();
    kind.current = key;
    const handler = new L.Draw.Polygon(map.current as L.DrawMap, {
      allowIntersection: false,
      shapeOptions: { color: colors[key] },
    });
    tool.current = handler;
    handler.enable();
    setActive(key);
  }

  function startManualPlacement() {
    tool.current?.disable();
    setActive('');
    const currentMap = map.current;
    if (currentMap) {
      const points = props.drawing.roofs.flatMap((roof) => roof.coordinates.flat());
      const bounds = L.latLngBounds(points.map(([lng, lat]) => L.latLng(lat, lng)));
      currentMap.setView(
        bounds.getCenter(),
        currentMap.getMaxZoom(),
        { animate: true },
      );
    }
    props.onManualPlacementChange(true);
  }

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage('');
    setHits([]);
    try {
      const rows = await publicApi<typeof hits>('/public/geocode?q=' + encodeURIComponent(query.trim()));
      setHits(rows);
      if (!rows.length) setMessage('No matching address. Try a nearby landmark or switch to Street view.');
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function locate() {
    if (!navigator.geolocation) {
      setMessage('Location is unavailable in this browser.');
      return;
    }
    setMessage('Finding your high-accuracy location…');
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const { latitude, longitude, accuracy } = p.coords;
        const m = map.current;
        if (m) {
          m.setView([latitude, longitude], 19);
          const loc = locationLayer.current;
          if (loc) {
            loc.clearLayers();
            L.circle([latitude, longitude], {
              radius: Math.min(accuracy, 500),
              color: '#38bdf8',
              weight: 1.5,
              fillColor: '#38bdf8',
              fillOpacity: 0.14,
              interactive: false,
            }).addTo(loc);
            L.circleMarker([latitude, longitude], {
              radius: 7,
              color: '#ffffff',
              weight: 2.5,
              fillColor: '#0284c7',
              fillOpacity: 1,
            })
              .bindPopup(`Detected position (±${Math.round(accuracy)} m)`)
              .addTo(loc)
              .openPopup();
          }
        }
        if (accuracy > 150) {
          setMessage(
            `Browser location accuracy is ±${Math.round(accuracy)} m (Wi-Fi/IP estimate). Switch to Street map or search your street/colony to pinpoint your exact roof.`,
          );
        } else {
          setMessage(`Centered on your location (±${Math.round(accuracy)} m). Click "Draw roof" to outline your roof.`);
        }
      },
      () => setMessage('Location permission denied or unavailable. Search for a landmark or pan the map.'),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }

  const selectedPanelIndex = props.selectedPanelIndex;

  return (
    <section className="map-panel" aria-label="Satellite roof drawing">
      <form className="map-search" onSubmit={search}>
        <input
          aria-label="Address or landmark"
          placeholder="Search Cavite, street, or landmark"
          required
          minLength={3}
          maxLength={180}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button disabled={busy} aria-label="Search address" title="Search address">
          <Search size={17} /> Search
        </button>
        <button type="button" onClick={locate} aria-label="Locate my device" title="Center map on my current location">
          <LocateFixed size={17} /> Locate me
        </button>
      </form>
      {hits.length > 0 && (
        <div className="search-results">
          {hits.map((h, i) => (
            <button
              key={i}
              type="button"
              onClick={() => {
                locationLayer.current?.clearLayers();
                map.current?.setView([h.lat, h.lon], 19);
                setHits([]);
                setQuery(h.label);
                props.onLocationSelect?.(h.label);
              }}
            >
              {h.label}
            </button>
          ))}
        </div>
      )}
      <div className="map-tools">
        <button type="button" className={active === 'roofs' ? 'active' : ''} onClick={() => draw('roofs')}>
          <ScanLine size={16} /> Draw roof
        </button>
        <button type="button" className={active === 'obstacles' ? 'active' : ''} onClick={() => draw('obstacles')}>
          <Ban size={16} /> Exclude obstacle
        </button>
        <button type="button" disabled={!props.canUndo} onClick={props.undo}>
          <Undo2 size={15} /> Undo
        </button>
        <button
          type="button"
          className={props.manualPlacement ? 'active' : ''}
          disabled={!props.manualPlacement && (!props.drawing.roofs.length || !props.canStartManualPlacement)}
          aria-pressed={props.manualPlacement}
          onClick={() => {
            if (props.manualPlacement) props.onManualPlacementChange(false);
            else startManualPlacement();
          }}
        >
          {props.manualPlacement ? 'Stop placing' : 'Place panels'}
        </button>
        <button
          type="button"
          disabled={!props.drawing.manualPanelCenters?.length}
          onClick={props.clearPanelPlacements}
        >
          Clear placed panels
        </button>
        {props.manualPlacement && selectedPanelIndex !== null && selectedPanelIndex < (props.drawing.manualPanelCenters?.length ?? 0) && (
          <>
            <span>Panel {selectedPanelIndex + 1} selected</span>
            <button type="button" onClick={() => props.rotatePanel(selectedPanelIndex, -15)}>
              Rotate −15°
            </button>
            <button type="button" onClick={() => props.rotatePanel(selectedPanelIndex, 15)}>
              Rotate +15°
            </button>
            <button type="button" onClick={() => props.removePanel(selectedPanelIndex)}>
              Remove panel
            </button>
          </>
        )}
        <button
          type="button"
          aria-pressed={visible}
          disabled={!props.manualPlacement}
          onClick={() => setVisible(!visible)}
        >
          {visible ? 'Hide' : 'Show'} panels
        </button>
        <button
          type="button"
          onClick={() => setBasemap((b) => (b === 'satellite' ? 'street' : 'satellite'))}
          title="Switch between Satellite imagery and Street map"
        >
          <Layers size={15} /> {basemap === 'satellite' ? 'Street map' : 'Satellite'}
        </button>
        {active && (
          <button type="button" onClick={() => tool.current?.disable()}>
            Cancel draw
          </button>
        )}
      </div>
      <p className="notice" style={{ margin: '0 15px 10px' }}>
        {props.manualPlacement
          ? `Map zoomed in for panel placement; panels remain true to their real-world size. Place up to ${props.manualPanelLimit ?? 0} ${props.manualPanelLimit === 1 ? 'panel' : 'panels'} from the current quote. Use the map controls to adjust the view. Click to place, drag to move, or click a panel to select and rotate it.`
          : active
          ? 'Click each corner of the area on the map, then click the first point to finish.'
          : 'Step 1: Search or locate your building. Step 2: Click "Draw roof" and outline your roof. Step 3: Optionally exclude tanks or shade. Step 4: Click "Place panels" and add panels one at a time.'}
      </p>
      <div className="map-canvas" ref={node} aria-label="Interactive satellite map" />
      <div className="legend">
        <span><i style={{ background: colors.roofs }} />Roof</span>
        <span><i style={{ background: colors.obstacles }} />Exclusion</span>
        <span><i style={{ background: '#163b60' }} />Panel</span>
        {props.layout && (
          <strong>
            {props.layout.grossAreaM2.toFixed(1)} m² · {Math.round(props.layout.grossAreaSqFt)} sq ft
          </strong>
        )}
      </div>
      {tileError && (
        <p className="notice">
          Satellite imagery failed to load at this location. Switch to Street map or estimate directly from your electricity bill.
        </p>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
