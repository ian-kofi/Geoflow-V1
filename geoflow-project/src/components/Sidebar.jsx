import { useRef } from 'react';
import Icon from './Icon.jsx';
import { NOTE_TYPE } from '../nodes/StickyNote.jsx';
import { CATEGORIES, NODE_TYPES } from '../nodes/registry.js';
import { TEMPLATES } from '../workflow/templates.js';

// The type of data carried when a node is dragged from the palette, so the canvas knows what was dropped
export const DRAG_MIME = 'application/geoflow-node';

/**
 * The left sidebar: the Make a map button, every node type grouped by category (drag one
 * onto the canvas, or click to add it), the example templates, and buttons to export, import
 * or clear the workflow. It can be collapsed to a narrow strip of icons.
 */
export default function Sidebar({ collapsed, onToggleCollapsed, onMakeMap, onAdd, onTemplate, onExport, onImport, onClear }) {
  const importRef = useRef(null);
  const groups = Object.entries(CATEGORIES).map(([key, cat]) => ({
    key,
    ...cat,
    types: Object.entries(NODE_TYPES).filter(([, def]) => def.category === key),
  }));

  return (
    <aside className="gf-sidebar">
      <div className="gf-brand">
        <span className="gf-brand__mark">
          <Icon name="globe" size={16} />
        </span>
        <div className="gf-brand__text">
          <div className="gf-brand__name">GeoFlow</div>
          <div className="gf-brand__tag">Geospatial workflows</div>
        </div>
        <button
          type="button"
          className="gf-icon-btn gf-sidebar__toggle"
          onClick={onToggleCollapsed}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
        >
          <Icon name={collapsed ? 'sidebarOpen' : 'sidebarClose'} size={16} />
        </button>
      </div>

      <button type="button" className="gf-btn gf-make-map" onClick={onMakeMap} title="Make a map in two steps, no GIS knowledge needed">
        <Icon name="map" size={16} />
        <span className="gf-make-map__text">Make a map</span>
      </button>

      <div className="gf-sidebar__scroll">
        {groups.map((group) => (
          <section key={group.key} className="gf-palette">
            <h3 className="gf-section-title">
              <span className="gf-dot" style={{ background: group.color }} />
              {group.label}
            </h3>
            {group.types.map(([type, def]) => (
              <button
                key={type}
                type="button"
                className="gf-palette__item"
                style={{ '--accent': group.color }}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_MIME, type);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onClick={() => onAdd(type)}
                title={`${def.label}: ${def.description}\n\nDrag onto the canvas or click to add.`}
                aria-label={`Add ${def.label} node`}
              >
                <span className="gf-palette__icon">
                  <Icon name={def.icon} size={16} />
                </span>
                <span className="gf-palette__text">
                  <span className="gf-palette__label">{def.label}</span>
                </span>
              </button>
            ))}
          </section>
        ))}

        <section className="gf-palette">
          <h3 className="gf-section-title">
            <span className="gf-dot" style={{ background: 'var(--note-yellow-edge)' }} />
            Notes
          </h3>
          <button
            type="button"
            className="gf-palette__item"
            style={{ '--accent': 'var(--note-yellow-edge)' }}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_MIME, NOTE_TYPE);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onClick={() => onAdd(NOTE_TYPE)}
            title={`Sticky Note: a comment on the canvas for later, like what a step is for or what to check next. It is saved with the workflow but never runs.

Drag onto the canvas or click to add.`}
            aria-label="Add a sticky note"
          >
            <span className="gf-palette__icon">
              <Icon name="note" size={16} />
            </span>
            <span className="gf-palette__text">
              <span className="gf-palette__label">Sticky Note</span>
            </span>
          </button>
        </section>

        <section className="gf-palette gf-palette--templates">
          <h3 className="gf-section-title">
            <Icon name="sparkles" size={16} />
            Templates
          </h3>
          {TEMPLATES.map((t) => (
            <button key={t.id} type="button" className="gf-template" onClick={() => onTemplate(t)} title={t.description}>
              <span className="gf-palette__label">{t.name}</span>
            </button>
          ))}
        </section>
      </div>

      <div className="gf-sidebar__footer">
        <button type="button" className="gf-icon-btn" onClick={onExport} title="Export workflow as JSON" aria-label="Export workflow as JSON">
          <Icon name="download" size={16} />
        </button>
        <button type="button" className="gf-icon-btn" onClick={() => importRef.current?.click()} title="Import workflow JSON" aria-label="Import workflow JSON">
          <Icon name="upload" size={16} />
        </button>
        <button type="button" className="gf-icon-btn gf-icon-btn--danger" onClick={onClear} title="Clear canvas" aria-label="Clear canvas">
          <Icon name="trash" size={16} />
        </button>
        <input
          ref={importRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onImport(file);
            e.target.value = '';
          }}
        />
      </div>
    </aside>
  );
}
