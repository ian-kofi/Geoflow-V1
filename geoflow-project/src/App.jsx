/**
 * The whole editor: the node palette on the left, the canvas in the middle and the
 * Inspector and Map panel on the right.
 *
 * Nodes and connections are kept in React Flow's state here. Running them is handled by
 * WorkflowContext (see workflow/useWorkflowRunner.js), which sends each node to the backend.
 * The workflow is saved in the browser as you go, so it's still there after a reload.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addEdge,
  Background,
  ConnectionLineType,
  Controls,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import GeoNode from './nodes/GeoNode.jsx';
import StickyNote, { createNote, NOTE_DRAG_HANDLE, NOTE_SIZE, NOTE_TYPE } from './nodes/StickyNote.jsx';
import { cleanNoteHtml } from './nodes/noteHtml.js';
import { CATEGORIES, createNode, NODE_TYPES } from './nodes/registry.js';
import Sidebar, { DRAG_MIME } from './components/Sidebar.jsx';
import Toolbar from './components/Toolbar.jsx';
import Inspector, { collectMapLayers, MapPreview } from './components/Inspector.jsx';
import LogPanel from './components/LogPanel.jsx';
import RadialMenu from './components/RadialMenu.jsx';
import { WorkflowProvider, useWorkflow } from './workflow/WorkflowContext.jsx';
import { parseSteps, fillValues } from './workflow/dataSteps.js';
import { createsCycle } from './workflow/graph.js';
import { fileStore } from './workflow/fileStore.js';
import { TEMPLATES } from './workflow/templates.js';
import { SIDEBAR_KEY, STORAGE_KEY } from './config.js';
import { downloadJson } from './utils.js';
import { useTheme } from './useTheme.js';
import { UiContext } from './uiContext.js';
import QuickMapDialog from './components/QuickMapDialog.jsx';
import OutputWindow from './components/OutputWindow.jsx';
import Icon from './components/Icon.jsx';
import { normaliseWorkflow, placeNodes } from './workflow/importFormat.js';
import { canConnect, edgeKind, KIND_NAMES } from './workflow/inputs.js';
import { chosenColumns } from './nodes/spatialNodes.js';
import { COLORMAPS } from './colormaps.js';

// Every node type is drawn by the same component, GeoNode, which reads its look from the registry.
// Sticky notes are drawn by their own component and aren't steps.
const nodeTypes = { ...Object.fromEntries(Object.keys(NODE_TYPES).map((type) => [type, GeoNode])), [NOTE_TYPE]: StickyNote };
const isStep = (n) => Boolean(NODE_TYPES[n.type]);
// The public demo is built with VITE_DEMO_NOTICE=1, which shows a note that the free server is
// slower and less detailed.
const DEMO_NOTICE = import.meta.env.VITE_DEMO_NOTICE === '1';
const DEMO_NOTICE_KEY = 'geoflow:demo-notice-dismissed';

/** True if this visitor has already closed the demo note. */
function demoNoticeDismissed() {
  try {
    return localStorage.getItem(DEMO_NOTICE_KEY) === '1';
  } catch {
    return false;
  }
}
const TRANSIENT_STATUS = new Set(['queued', 'running']);

// Select by Location was merged into Cut with Outline. Each of its modes as the new settings.
const SELECT_MODES = {
  clip: { keep: 'inside', crossing: 'cut' },
  intersects: { keep: 'inside', crossing: 'whole' },
  within: { keep: 'inside', crossing: 'drop' },
  erase: { keep: 'outside', crossing: 'cut' },
  outside: { keep: 'outside', crossing: 'drop' },
};

/** Turns Select by Location nodes in an older workflow into Cut with Outline nodes. */
function upgradeSelectByLocation({ nodes = [], edges = [] }) {
  const old = new Set(nodes.filter((n) => n.type === 'SpatialFilterNode').map((n) => n.id));
  if (!old.size) return { nodes, edges };
  return {
    nodes: nodes.map((n) => {
      if (!old.has(n.id)) return n;
      const { mode, ...data } = n.data ?? {};
      // Its result came from the old node, so it's kept but marked out of date.
      const status = data.result ? 'stale' : 'idle';
      return { ...n, type: 'ClipRasterNode', data: { ...data, ...(SELECT_MODES[mode] ?? SELECT_MODES.intersects), status } };
    }),
    // Its Data input is called 'raster' on Cut with Outline
    edges: edges.map((e) => (old.has(e.target) && e.targetHandle === 'data' ? { ...e, targetHandle: 'raster' } : e)),
  };
}

/**
 * Tidies a saved or imported workflow so it's safe to load.
 *
 * Drops nodes of unknown types and connections to missing nodes. Nodes that were running when
 * the page closed can't still be running, and chosen files can't be saved, so those are reset.
 * Settings added since the workflow was saved get their default values.
 */
function sanitize(workflow) {
  const { nodes = [], edges = [] } = upgradeSelectByLocation(normaliseWorkflow(workflow));
  const notes = nodes.filter((n) => n.type === NOTE_TYPE);
  const valid = nodes.filter(isStep);
  const ids = new Set(valid.map((n) => n.id));
  const typeOf = new Map(valid.map((n) => [n.id, n.type]));
  const validEdges = edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  return {
    nodes: [
      ...placeNodes(valid, validEdges).map(({ id, type, position, data, width, height }) => {
        const { geoFiles, startedAt, ...rest } = data ?? {};
        if (type === 'DataStepsNode') rest.steps = JSON.stringify(parseSteps(rest.steps));
        const status = TRANSIENT_STATUS.has(rest.status) ? (rest.result ? 'stale' : 'idle') : rest.status ?? 'idle';
        const { resizable } = NODE_TYPES[type];
        // Resizable nodes keep their size. Older saves without one get the default size.
        const size = resizable
          ? { width: width ?? resizable.width, ...(rest.collapsed ? {} : { height: height ?? resizable.height }) }
          : {};
        return { id, type, position, ...size, data: { ...NODE_TYPES[type].defaults, ...rest, status } };
      }),
      // A note only keeps its place, size, text and colour
      ...notes.map(({ id, position, width, height, data }) => ({
        id,
        type: NOTE_TYPE,
        position: position ?? { x: 0, y: 0 },
        width: width ?? NOTE_SIZE.width,
        height: height ?? NOTE_SIZE.height,
        dragHandle: NOTE_DRAG_HANDLE,
        // Formatted text is cleaned, since a saved or imported file can hold any HTML
        // Markdown is kept as written and cleaned when it's shown
        data: {
          text: String(data?.text ?? ''),
          ...(data?.html != null ? { html: cleanNoteHtml(data.html) } : {}),
          ...(data?.mode === 'markdown' ? { mode: 'markdown', markdown: String(data.markdown ?? '') } : {}),
          color: data?.color ?? 'yellow',
        },
      })),
    ],
    edges: validEdges.map(({ id, source, target, targetHandle }) => {
      // Saved before this node type had named inputs, so connect it to the first one.
      const handle = targetHandle ?? NODE_TYPES[typeOf.get(target)].inputs?.[0]?.id;
      return { id: id ?? `e_${source}_${target}`, source, target, ...(handle ? { targetHandle: handle } : {}) };
    }),
  };
}

/** The workflow to start with: the one saved in the browser, or an empty canvas on a first visit. */
function loadInitial() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved?.nodes) return { ...sanitize(saved), firstVisit: false };
  } catch {
    /* fall through to an empty canvas */
  }
  // First visit, so start empty and open the Make a map assistant.
  return { nodes: [], edges: [], firstVisit: true };
}

/** Where to put newly added nodes: to the right of whatever is already on the canvas. */
function placeBeside(existing, added) {
  if (!existing.length) return added;
  const right = Math.max(...existing.map((n) => n.position.x + (n.measured?.width ?? n.width ?? 280)));
  const top = Math.min(...existing.map((n) => n.position.y));
  return added.map((n) => ({ ...n, position: { x: n.position.x + right + 160, y: n.position.y + top } }));
}

function Editor() {
  const [initial] = useState(loadInitial);
  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initial.edges);
  const { screenToFlowPosition, fitView, getEdges, getNode, getNodes } = useReactFlow();
  const { runAll, runNode, stop, running, markStale, log } = useWorkflow();
  const [quickMapOpen, setQuickMapOpen] = useState(initial.firstVisit);
  // The ring menu for adding a node: {x, y} on screen, `at` on the canvas, and `from` when a wire
  // was dropped on empty canvas ({nodeId, handleId, handleType} of the connector it came from)
  const [radial, setRadial] = useState(null);
  const [pendingRun, setPendingRun] = useState(null);

  // After the Make a map assistant adds its nodes, wait until they're on the canvas, then zoom
  // to them and run the final node (which runs everything it needs first).
  useEffect(() => {
    if (!pendingRun || running || !getNodes().some((n) => n.id === pendingRun.outputId)) return;
    const { outputId, nodeIds } = pendingRun;
    setPendingRun(null);
    fitView({ nodes: nodeIds.map((id) => ({ id })), padding: 0.15, duration: 600 });
    runNode(outputId);
  }, [pendingRun, nodes, running, getNodes, fitView, runNode]);

  // Builds the workflow for a Make a map choice next to anything already on the canvas,
  // selects its final node and queues it to run.
  const createQuickMap = useCallback(
    (recipe, place) => {
      const built = recipe.build(place);
      const added = placeBeside(getNodes(), built.nodes).map((n) => ({ ...n, selected: n.id === built.outputId }));
      setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), ...added]);
      setEdges((es) => [...es, ...built.edges]);
      setQuickMapOpen(false);
      setInspectorOpen(true);
      setReveal({ id: 'settings', n: Date.now() });
      setPendingRun({ outputId: built.outputId, nodeIds: added.map((n) => n.id) });
      log('info', `Making “${recipe.title}” for ${place.name}… (${recipe.time})`);
    },
    [getNodes, setNodes, setEdges, log],
  );
  const [inspectorOpen, setInspectorOpen] = useState(true);
  // Asks the right panel to open one of its windows (and scroll to it), like the Map for Show on map
  const [reveal, setReveal] = useState(null);
  const [mapFocus, setMapFocus] = useState(null);
  const [mapExpanded, setMapExpanded] = useState(false);
  const [outputId, setOutputId] = useState(null);   // the node whose output window is open
  const [mapNodeId, setMapNodeId] = useState(null); // the Interactive Map shown in the Map window, or null for every result
  // The Data steps node the Data tab works on: the one selected last, until it's deleted
  const [dataNodeId, setDataNodeId] = useState(null);
  const [openData, setOpenData] = useState({ n: 0 });
  const toggleMapExpanded = useCallback(() => setMapExpanded((e) => !e), []);
  // Shared with every node through UiContext
  const ui = useMemo(
    () => ({
      showOnMap: (bounds) => {
        setInspectorOpen(true);
        setReveal({ id: 'map', n: Date.now() });
        setMapFocus({ bounds, requestedAt: Date.now() });
      },
      openOutput: setOutputId,
      // Shows an Interactive Map node's map in the right panel's Map window
      openMap: (id) => {
        setInspectorOpen(true);
        setReveal({ id: 'map', n: Date.now() });
        setMapNodeId(id);
      },
      editSteps: (id) => {
        setDataNodeId(id);
        setOpenData({ n: Date.now() });
      },
    }),
    [],
  );
  const { theme, toggleTheme } = useTheme();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === 'collapsed';
    } catch {
      return false;
    }
  });
  const canvasRef = useRef(null);

  // Save the workflow in the browser. It waits half a second after the last change, so
  // dragging a node doesn't save on every frame.
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitize({ nodes, edges })));
      } catch {
        /* storage is full or not available; saving is a nice extra, so just carry on */
      }
    }, 500);
    return () => clearTimeout(t);
  }, [nodes, edges]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? 'collapsed' : 'expanded');
    } catch {
      /* storage isn't available, so the choice just won't be remembered */
    }
  }, [sidebarCollapsed]);

  // Keyboard shortcuts: Ctrl+Enter runs the workflow (add Shift to run everything again) and Esc stops it
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!running) runAll({ force: e.shiftKey });
      } else if (e.key === 'Escape' && running) {
        stop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [runAll, stop, running]);

  // What the map shows: an opened Interactive Map's inputs and settings, or else every result
  const mapNode = nodes.find((n) => n.id === mapNodeId && n.type === 'InteractiveMapNode') ?? null;
  const mapLayers = useMemo(() => {
    if (!mapNode) return collectMapLayers(nodes);
    const inputs = edges.filter((e) => e.target === mapNode.id).map((e) => nodes.find((n) => n.id === e.source)).filter(Boolean);
    return collectMapLayers(inputs);
  }, [nodes, edges, mapNode]);
  // Numbers from Data steps and Filter nodes feeding the map, for {name} in its title
  const mapValues = useMemo(() => {
    if (!mapNode) return {};
    const inputs = edges.filter((e) => e.target === mapNode.id).map((e) => nodes.find((n) => n.id === e.source)?.data.result);
    return Object.assign({}, ...inputs.map((r) => r?.values));
  }, [nodes, edges, mapNode]);
  const mapSettings = useMemo(
    () =>
      mapNode && {
        title: fillValues(mapNode.data.title?.trim() || 'Interactive Map', mapValues),
        tooltip: chosenColumns(mapNode.data.tooltipColumns),
        popup: chosenColumns(mapNode.data.popupColumns),
        basemap: mapNode.data.basemap,
        // Colour by a column: its colour scale and the range or values it covers on this map
        colourBy: mapNode.data.colourColumn
          ? {
              column: mapNode.data.colourColumn,
              stops: mapNode.data.reverse ? [...(COLORMAPS[mapNode.data.colormap] ?? COLORMAPS.viridis)].reverse() : COLORMAPS[mapNode.data.colormap] ?? COLORMAPS.viridis,
              info: mapNode.data.result?.columnInfo?.[mapNode.data.colourColumn] ?? null,
            }
          : null,
      },
    [mapNode, mapValues],
  );

  // Totals for the toolbar's progress bar
  const counts = useMemo(() => {
    const c = { total: nodes.length, done: 0, error: 0, collapsed: 0 };
    const steps = nodes.filter(isStep);
    c.total = steps.length;
    steps.forEach((n) => {
      if (n.data.status === 'done') c.done += 1;
      if (n.data.status === 'error') c.error += 1;
      if (n.data.collapsed) c.collapsed += 1;
    });
    return c;
  }, [nodes]);

  // Connections into a running node are animated. Moving a node changes `nodes` but not their
  // status, so the connections are only rebuilt when a status actually changes.
  const edgeStateKey = nodes.map((n) => `${n.id}:${n.data.status}`).join('|');
  // Each connection is coloured by the kind of data flowing along it, like the dots at its ends.
  const displayEdges = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return edges.map((e) => {
      const source = byId.get(e.source);
      const target = byId.get(e.target);
      const kind = source && target && edgeKind(NODE_TYPES[source.type], source.data.result, NODE_TYPES[target.type], e.targetHandle);
      return {
        ...e,
        type: 'smoothstep',   // right-angled lines with rounded corners, for saved connections too
        pathOptions: { borderRadius: 8 },
        animated: target?.data.status === 'running',
        // A variable rather than a stroke, so the selected style below can still change the line
        style: kind ? { '--edge-color': `var(--kind-${kind})` } : undefined,
      };
    });
  }, [edges, edgeStateKey]);

  const selectedNode = nodes.find((n) => n.selected && isStep(n));
  const selectedSteps = nodes.find((n) => n.selected && n.type === 'DataStepsNode')?.id;
  useEffect(() => {
    setDataNodeId((cur) => selectedSteps ?? (nodes.some((n) => n.id === cur) ? cur : null));
  }, [selectedSteps, nodes]);

  const isValidConnection = useCallback(
    (conn) => {
      const current = getEdges();
      const handle = conn.targetHandle ?? null;
      const incoming = current.filter((e) => e.target === conn.target);
      // A named input (like "Mask") takes one connection, while a node's plain input can take
      // several. The same two nodes can't be connected twice, and loops aren't allowed.
      if (handle && incoming.some((e) => e.targetHandle === handle)) return false;
      if (incoming.some((e) => e.source === conn.source && (e.targetHandle ?? null) === handle)) return false;
      if (createsCycle(conn.source, conn.target, current)) return false;
      // Only connect a node to an input that takes the kind of data it gives (see the dot colours)
      const source = getNode(conn.source);
      const target = getNode(conn.target);
      return canConnect(NODE_TYPES[source.type], source.data.result, NODE_TYPES[target.type], handle);
    },
    [getEdges, getNode],
  );

  // A new connection changes the target's inputs, so its old result no longer counts
  const onConnect = useCallback(
    (conn) => {
      setEdges((eds) => addEdge({ ...conn, id: `e_${conn.source}_${conn.target}${conn.targetHandle ? `_${conn.targetHandle}` : ''}` }, eds));
      markStale(conn.target);
    },
    [setEdges, markStale],
  );

  const onEdgesDelete = useCallback((deleted) => deleted.forEach((e) => markStale(e.target)), [markStale]);
  const onNodesDelete = useCallback((deleted) => deleted.forEach((n) => fileStore.delete(n.id)), []);
  // Deleting nodes (by button or the Delete key) asks first. Removing only a connection doesn't.
  const onBeforeDelete = useCallback(
    async ({ nodes: going }) => {
      if (!going.length) return true;
      const steps = going.filter(isStep).length;
      const notes = going.length - steps;
      const words = [steps && `${steps} node${steps === 1 ? '' : 's'}`, notes && `${notes} note${notes === 1 ? '' : 's'}`].filter(Boolean);
      // An empty note goes without asking
      if (!steps && going.every((n) => !n.data.text?.trim())) return true;
      return window.confirm(going.length === 1 ? `Delete this ${steps ? 'node' : 'note'}?` : `Delete ${words.join(' and ')}?`);
    },
    [],
  );

  // Adds a node at `position`, or near the middle of the canvas if none is given (when a
  // palette item is clicked rather than dragged).
  const addNode = useCallback(
    (type, position) => {
      let pos = position;
      if (!pos) {
        const rect = canvasRef.current?.getBoundingClientRect();
        const center = screenToFlowPosition({
          x: rect ? rect.left + rect.width / 2 : window.innerWidth / 2,
          y: rect ? rect.top + rect.height / 2 : window.innerHeight / 2,
        });
        pos = { x: center.x - 130 + (Math.random() - 0.5) * 60, y: center.y - 60 + (Math.random() - 0.5) * 60 };
      }
      const node = { ...(type === NOTE_TYPE ? createNote(pos) : createNode(type, pos)), selected: true };
      setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), node]);
      return node.id;
    },
    [screenToFlowPosition, setNodes],
  );

  const onDragOver = useCallback((e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  // A node dragged in from the palette lands with its title bar under the pointer
  const onDrop = useCallback(
    (e) => {
      e.preventDefault();
      const type = e.dataTransfer.getData(DRAG_MIME);
      if (!NODE_TYPES[type] && type !== NOTE_TYPE) return;
      const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addNode(type, { x: pos.x - 130, y: pos.y - 24 });
    },
    [screenToFlowPosition, addNode],
  );

  // Right-clicking empty canvas opens the ring menu there
  const onPaneContextMenu = useCallback(
    (e) => {
      e.preventDefault();
      setRadial({ x: e.clientX, y: e.clientY, at: screenToFlowPosition({ x: e.clientX, y: e.clientY }) });
    },
    [screenToFlowPosition],
  );

  // A wire dropped on empty canvas opens the menu with only the nodes it can connect to
  const onConnectEnd = useCallback(
    (e, state) => {
      if (state.isValid || state.toNode || !state.fromNode || !e.target?.classList?.contains('react-flow__pane')) return;
      const { clientX, clientY } = e.changedTouches?.[0] ?? e;
      setRadial({
        x: clientX,
        y: clientY,
        at: screenToFlowPosition({ x: clientX, y: clientY }),
        from: { nodeId: state.fromNode.id, handleId: state.fromHandle?.id ?? null, handleType: state.fromHandle?.type },
      });
    },
    [screenToFlowPosition],
  );

  // The node types the menu offers, by group, each with the input a dropped wire would plug into
  const radialGroups = useMemo(() => {
    if (!radial) return [];
    const from = radial.from && getNode(radial.from.nodeId);
    const fromDef = from && NODE_TYPES[from.type];
    // Where a wire from an output would plug into a node of this type: undefined if it can't
    const inputFor = (def) => {
      if (def.hasInput === false) return undefined;
      if (def.inputs) return def.inputs.find((i) => canConnect(fromDef, from.data.result, def, i.id))?.id;
      return canConnect(fromDef, from.data.result, def, null) ? null : undefined;
    };
    const fits = ([, def]) => {
      if (!from) return true;
      if (radial.from.handleType === 'source') return inputFor(def) !== undefined;
      return def.hasOutput !== false && canConnect(def, null, fromDef, radial.from.handleId);
    };
    return Object.entries(CATEGORIES)
      .map(([key, cat]) => ({ key, ...cat, types: Object.entries(NODE_TYPES).filter(([, def]) => def.category === key).filter(fits) }))
      .filter((g) => g.types.length)
      .map((g) => ({ ...g, inputFor }));
  }, [radial, getNode]);

  // Adds the picked node at the menu, connected to the wire it came from if there was one
  const onRadialPick = useCallback(
    (type) => {
      const { at, from } = radial;
      setRadial(null);
      const def = NODE_TYPES[type];
      // From an output the new node sits to the right of the drop, from an input to the left
      const x = !from ? at.x - 130 : from.handleType === 'source' ? at.x : at.x - 260;
      const id = addNode(type, { x, y: at.y - 24 });
      if (!from) return;
      if (from.handleType === 'source') {
        const handle = radialGroups[0].inputFor(def);
        onConnect({ source: from.nodeId, sourceHandle: from.handleId, target: id, targetHandle: handle ?? null });
      } else {
        onConnect({ source: id, sourceHandle: null, target: from.nodeId, targetHandle: from.handleId });
      }
    },
    [radial, radialGroups, addNode, onConnect],
  );

  // Swaps the whole canvas for another workflow (a template, an import or a clear)
  const replaceWorkflow = useCallback(
    (workflow) => {
      nodes.forEach((n) => fileStore.delete(n.id));
      setNodes(workflow.nodes);
      setEdges(workflow.edges);
      requestAnimationFrame(() => fitView({ padding: 0.2, duration: 400 }));
    },
    [nodes, setNodes, setEdges, fitView],
  );

  const onTemplate = useCallback(
    (template) => {
      if (nodes.length && !window.confirm(`Replace the current workflow with “${template.name}”?`)) return;
      replaceWorkflow(template.build());
      log('info', `Loaded template “${template.name}”. Press Run workflow to execute it.`);
    },
    [nodes.length, replaceWorkflow, log],
  );

  const onExport = useCallback(() => {
    downloadJson({ app: 'GeoFlow', version: 1, ...sanitize({ nodes, edges }) }, 'geoflow-workflow.json');
  }, [nodes, edges]);

  const onImport = useCallback(
    async (file) => {
      try {
        const parsed = JSON.parse(await file.text());
        const workflow = sanitize(parsed);
        const dropped = (parsed.nodes ?? []).filter((n) => n.type === 'DataStepsNode').reduce((t, n) => {
          let all = [];
          try { all = JSON.parse(n.data?.steps || '[]'); } catch { /* unreadable: counted as none */ }
          return t + (Array.isArray(all) ? all.length : 0) - parseSteps(n.data?.steps).length;
        }, 0);
        if (!workflow.nodes.length) throw new Error('No nodes found');
        replaceWorkflow(workflow);
        const skipped = (parsed.nodes ?? []).filter((n) => !NODE_TYPES[n.type] && n.type !== 'SpatialFilterNode' && n.type !== NOTE_TYPE);
        const note = skipped.length ? ` Skipped ${skipped.length} of an unknown type: ${[...new Set(skipped.map((n) => n.type))].join(', ')}.` : '';
        const lost = dropped ? ` Dropped ${dropped} data steps that couldn't be read.` : '';
        log('info', `Imported ${workflow.nodes.length} nodes from ${file.name}.${note}${lost}`);
      } catch (err) {
        log('error', `Import failed: ${err.message}`);
      }
    },
    [replaceWorkflow, log],
  );

  const [demoNoticeOpen, setDemoNoticeOpen] = useState(() => DEMO_NOTICE && !demoNoticeDismissed());
  const dismissDemoNotice = useCallback(() => {
    setDemoNoticeOpen(false);
    try {
      localStorage.setItem(DEMO_NOTICE_KEY, '1');
    } catch {
      /* storage isn't available, so it will show again next visit */
    }
  }, []);

  const onClear = useCallback(() => {
    if (nodes.length && window.confirm('Remove all nodes from the canvas?')) replaceWorkflow({ nodes: [], edges: [] });
  }, [nodes.length, replaceWorkflow]);

  return (
    <UiContext.Provider value={ui}>
    <div
      className={`gf-app ${inspectorOpen ? '' : 'is-inspector-closed'} ${sidebarCollapsed ? 'is-sidebar-collapsed' : ''}`}
    >
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((c) => !c)}
        onMakeMap={() => setQuickMapOpen(true)}
        onAdd={addNode} onTemplate={onTemplate} onExport={onExport} onImport={onImport} onClear={onClear} />

      <main className="gf-canvas" ref={canvasRef}>
        <div className="gf-canvas__flow">
          <ReactFlow
            nodes={nodes}
            edges={displayEdges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onConnectEnd={onConnectEnd}
            onPaneContextMenu={onPaneContextMenu}
            onEdgesDelete={onEdgesDelete}
            onNodesDelete={onNodesDelete}
            onBeforeDelete={onBeforeDelete}
            isValidConnection={isValidConnection}
            connectionLineType={ConnectionLineType.SmoothStep}
            onDrop={onDrop}
            onDragOver={onDragOver}
            colorMode={theme}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            minZoom={0.15}
            maxZoom={2}
            snapToGrid
            snapGrid={[10, 10]}
            deleteKeyCode={['Backspace', 'Delete']}
            attributionPosition="bottom-left"
          >
            <Background />
            {!mapExpanded && <Controls position="bottom-left" showInteractive={false} style={{ marginBottom: 32 }} />}
            {!mapExpanded && (
              <Panel position="bottom-right" className="gf-kinds" aria-label="Connector colours">
                {Object.entries(KIND_NAMES).map(([kind, name]) => (
                  <span key={kind}>
                    <i style={{ background: `var(--kind-${kind})` }} aria-hidden="true" />
                    {name}
                  </span>
                ))}
              </Panel>
            )}
            {mapExpanded && (
              // The expanded map covers the canvas. The nodes stay underneath, and the toolbar sits on top.
              <div className="gf-canvas__map nodrag nopan nowheel">
                <Suspense fallback={<div className="gf-map gf-map--loading">Loading map…</div>}>
                  <MapPreview layers={mapLayers} settings={mapSettings} theme={theme} focus={mapFocus} expanded onToggleExpand={toggleMapExpanded} />
                </Suspense>
              </div>
            )}
            <Panel position="top-center">
              <Toolbar
                counts={counts}
                inspectorOpen={inspectorOpen}
                onToggleInspector={() => setInspectorOpen((o) => !o)}
                theme={theme}
                onToggleTheme={toggleTheme}
                onAddNote={() => addNode(NOTE_TYPE)}
              />
            </Panel>
            {nodes.length === 0 && !mapExpanded && (
              <Panel position="top-center" className="gf-empty-canvas">
                <h2>What would you like to map?</h2>
                <p>Pick a place and what to see, and GeoFlow builds the map for you.</p>
                <button type="button" className="gf-btn gf-btn--primary gf-empty-canvas__main" onClick={() => setQuickMapOpen(true)}>
                  <Icon name="map" size={16} /> Make a map
                </button>
                <p className="gf-hint">Or start from an example, or add building blocks from the left or by right-clicking the canvas:</p>
                <div className="gf-empty-canvas__actions">
                  {TEMPLATES.map((t) => (
                    <button key={t.id} type="button" className="gf-btn gf-btn--ghost" onClick={() => onTemplate(t)}>
                      {t.name}
                    </button>
                  ))}
                </div>
              </Panel>
            )}
            {demoNoticeOpen && !mapExpanded && (
              <Panel position="top-center" className="gf-demo-notice" role="note">
                <span>
                  Free demo server: maps take a minute or two, large areas use less detail, and results are cleared
                  after a few hours. For full speed,{' '}
                  <a href="https://github.com/ian-kofi/Geoflow-V1#run-it-locally" target="_blank" rel="noreferrer">
                    run GeoFlow locally
                  </a>
                  .
                </span>
                <button type="button" className="gf-icon-btn" onClick={dismissDemoNotice} aria-label="Dismiss">
                  <Icon name="x" size={16} />
                </button>
              </Panel>
            )}
          </ReactFlow>
        </div>
        <LogPanel dataNodeId={dataNodeId} openData={openData} />
      </main>

      {inspectorOpen && (
        <Inspector
          reveal={reveal}
          selectedNode={selectedNode}
          counts={counts}
          theme={theme}
          mapFocus={mapFocus}
          mapExpanded={mapExpanded}
          onToggleMapExpanded={toggleMapExpanded}
          mapLayers={mapLayers}
          mapSettings={mapSettings}
          onShowAllResults={() => setMapNodeId(null)}
          onClose={() => setInspectorOpen(false)}
        />
      )}
      {radial && radialGroups.length > 0 && (
        <RadialMenu
          x={radial.x}
          y={radial.y}
          groups={radialGroups}
          title={radial.from ? 'Connect a node' : 'Add a node'}
          onPick={onRadialPick}
          onClose={() => setRadial(null)}
        />
      )}
      {quickMapOpen && <QuickMapDialog onClose={() => setQuickMapOpen(false)} onCreate={createQuickMap} />}
      {outputId && nodes.some((n) => n.id === outputId) && (
        <OutputWindow node={nodes.find((n) => n.id === outputId)} nodes={nodes} edges={edges} onClose={() => setOutputId(null)} />
      )}
    </div>
    </UiContext.Provider>
  );
}

/** The app, wrapped in the providers the editor needs: React Flow's and the workflow runner's. */
export default function App() {
  return (
    <ReactFlowProvider>
      <WorkflowProvider>
        <Editor />
      </WorkflowProvider>
    </ReactFlowProvider>
  );
}
