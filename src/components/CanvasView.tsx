import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, GitBranch, Maximize2, Minimize2, Play, Plus, RotateCw, Sparkles } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import type { CanvasEdge, GatewayEngine, Project, Service, SystemStatus } from '../../shared/types';
import {
  CopyButton,
  engineName,
  engineVar,
  isGatewayRouted,
  isReachable,
  KIND_LABEL,
  KindIcon,
  LineBullet,
  livePublicUrl,
  ROUTE_STATE_LABEL,
  routeState,
  StatusText,
} from './ui';

interface CanvasViewProps {
  project: Project;
  services: Service[];
  edges: CanvasEdge[];
  status: SystemStatus | null;
  selectedServiceId: string | null;
  onSelectService: (id: string | null) => void;
  onMoveService: (id: string, posX: number, posY: number) => void;
  onOpenGateway: () => void;
  onDeployGateway: () => void;
  onQuickDeployService: (serviceId: string) => void;
  onOpenCreate: () => void;
  busyId: string | null;
}

/* ---------- Geometry ---------- */

const CARD_W = 284;
const CARD_H = 148;
const GW_X = 56;
const GW_Y = 175;
const GW_W = 288;
/** Wires attach at the station's title row, so card height never moves them. */
const ANCHOR_Y = 31;
/** Gap between a card edge and the station dot so the dot sits fully outside the card. */
const PORT_GAP = 7;
const STUB = 28;
const MIN_POS = 16;
const CANVAS_PAD = 160;
const GATEWAY = '__gateway__';
const LABEL_W = 64;

function middleTruncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const keep = Math.max(4, maxChars - 1);
  const tail = Math.max(4, Math.floor(keep * 0.45));
  const head = Math.max(3, keep - tail);
  return `${text.slice(0, head)}…${text.slice(-tail)}`;
}

type Pt = [number, number];
type WireKind = 'nitro' | 'nginx' | 'spawn' | 'link';

interface Wire {
  key: string;
  from: string;
  to: string;
  kind: WireKind;
}

/**
 * Transit-map routing: horizontal runs joined by 45° diagonals.
 * Returns the polyline; corners are rounded later.
 */
function routePoints(x1: number, y1: number, x2: number, y2: number): Pt[] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const ady = Math.abs(dy);
  const sy = dy < 0 ? -1 : 1;

  if (ady < 0.5 && dx > 0) return [[x1, y1], [x2, y2]];

  // Enough horizontal room: one diagonal centred between the two stations.
  if (dx >= 2 * STUB + ady) {
    const mx = (x1 + x2) / 2;
    return [[x1, y1], [mx - ady / 2, y1], [mx + ady / 2, y2], [x2, y2]];
  }

  // Tall and narrow: diagonal out, vertical run, diagonal in.
  if (dx >= 2 * STUB) {
    const h = dx / 2 - STUB;
    const mx = (x1 + x2) / 2;
    return [
      [x1, y1],
      [x1 + STUB, y1],
      [mx, y1 + sy * h],
      [mx, y2 - sy * h],
      [x2 - STUB, y2],
      [x2, y2],
    ];
  }

  // Close but still ahead: a compact right-angle S-bend.
  if (dx > 0) {
    const mx = (x1 + x2) / 2;
    return [[x1, y1], [mx, y1], [mx, y2], [x2, y2]];
  }

  // Target sits behind the source: loop around with right angles.
  const ox1 = x1 + STUB;
  const ox2 = Math.max(4, x2 - STUB);
  const my = ady < CARD_H ? Math.max(y1, y2) + CARD_H - ANCHOR_Y + 24 : (y1 + y2) / 2;
  return [[x1, y1], [ox1, y1], [ox1, my], [ox2, my], [ox2, y2], [x2, y2]];
}

const r1 = (n: number) => Math.round(n * 10) / 10;

function roundedPath(raw: Pt[], radius = 14): string {
  const pts: Pt[] = [];
  for (const p of raw) {
    const last = pts[pts.length - 1];
    if (!last || Math.abs(last[0] - p[0]) > 0.25 || Math.abs(last[1] - p[1]) > 0.25) pts.push(p);
  }
  let d = `M${r1(pts[0][0])} ${r1(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1];
    const [cx, cy] = pts[i];
    const [nx, ny] = pts[i + 1];
    const l1 = Math.hypot(cx - px, cy - py);
    const l2 = Math.hypot(nx - cx, ny - cy);
    const rr = Math.min(radius, l1 / 2, l2 / 2);
    const ax = cx - ((cx - px) / l1) * rr;
    const ay = cy - ((cy - py) / l1) * rr;
    const bx = cx + ((nx - cx) / l2) * rr;
    const by = cy + ((ny - cy) / l2) * rr;
    d += ` L${r1(ax)} ${r1(ay)} Q${r1(cx)} ${r1(cy)} ${r1(bx)} ${r1(by)}`;
  }
  const end = pts[pts.length - 1];
  d += ` L${r1(end[0])} ${r1(end[1])}`;
  return d;
}

type PosMap = Map<string, { x: number; y: number }>;

/** Each kind of line has its own port height so different lines never share a station dot. */
const PORT_Y: Record<WireKind, number> = {
  nitro: ANCHOR_Y,
  nginx: ANCHOR_Y,
  spawn: ANCHOR_Y + 36,
  link: ANCHOR_Y + 72,
};
/** Conservative card height for collision checks; cards grow when they show agent details. */
const OBSTACLE_H = 196;

type Rect = { x: number; y: number; w: number; h: number };

function pathHits(pts: Pt[], rects: Rect[]): Rect | null {
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 6));
    for (let k = 0; k <= steps; k++) {
      const x = ax + ((bx - ax) * k) / steps;
      const y = ay + ((by - ay) * k) / steps;
      for (const r of rects) {
        if (x > r.x - 4 && x < r.x + r.w + 4 && y > r.y - 4 && y < r.y + r.h + 4) return r;
      }
    }
  }
  return null;
}

function wireGeometry(w: Wire, posOf: PosMap) {
  let x1: number;
  let y1: number;
  if (w.from === GATEWAY) {
    x1 = GW_X + GW_W + PORT_GAP;
    y1 = GW_Y + ANCHOR_Y;
  } else {
    const p = posOf.get(w.from);
    if (!p) return null;
    x1 = p.x + CARD_W + PORT_GAP;
    y1 = p.y + PORT_Y[w.kind];
  }
  const q = posOf.get(w.to);
  if (!q) return null;
  const x2 = q.x - PORT_GAP;
  const y2 = q.y + PORT_Y[w.kind];
  let pts = routePoints(x1, y1, x2, y2);

  // Never run a line behind another station: detour through the gap above (or below) the target row.
  const obstacles: Rect[] = [];
  for (const [id, pos] of posOf) {
    if (id !== w.from && id !== w.to) obstacles.push({ x: pos.x, y: pos.y, w: CARD_W, h: OBSTACLE_H });
  }
  const hit = pathHits(pts, obstacles);
  if (hit && x2 > x1) {
    // Share the trunk with lines to the nearer station, so the detour reads as a branch.
    const trunkX = hit.x > x1 + 2 * STUB ? (x1 + hit.x - PORT_GAP) / 2 : x1 + STUB;
    const xb = x2 - STUB;
    // When stations are stacked in the way, the lanes next to the target row are blocked too,
    // so also try going around the whole stack.
    const blockers = obstacles.filter((r) => r.x + r.w > trunkX && r.x < x2);
    const top = Math.min(q.y, ...blockers.map((r) => r.y));
    const bottom = Math.max(q.y + OBSTACLE_H, ...blockers.map((r) => r.y + r.h));
    const lanes = [q.y - 18, q.y + OBSTACLE_H + 18, top - 18, bottom + 18];
    for (const laneY of lanes) {
      const detour: Pt[] = [
        [x1, y1],
        [trunkX, y1],
        [trunkX, laneY],
        [xb, laneY],
        [xb, y2],
        [x2, y2],
      ];
      if (!pathHits(detour, obstacles)) {
        pts = detour;
        break;
      }
    }
  }
  // Label sits on the longest segment of the route.
  let a = pts[0];
  let b = pts[1];
  let best = -1;
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    if (len > best) {
      best = len;
      a = pts[i];
      b = pts[i + 1];
    }
  }
  const segW = Math.abs(b[0] - a[0]);
  const segH = Math.abs(b[1] - a[1]);
  return {
    d: roundedPath(pts),
    mid: { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 },
    // Only label a route when the label leaves some of the line visible on both sides.
    labelFits: segW > LABEL_W + 40 || segH > 72,
  };
}

const labelTransform = (mid: { x: number; y: number }) =>
  `translate(${r1(mid.x - LABEL_W / 2)} ${r1(mid.y - 10)})`;

/* ---------- Narrow screens ---------- */

const NARROW_QUERY = '(max-width: 1023px)';
const PHONE_QUERY = '(max-width: 639px)';

function useMedia(query: string) {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setMatch(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);
  return match;
}

/* ---------- Presentation helpers ---------- */

/** Gateway routes share the gateway's host and port, so cards show only the path. */
function shortAddress(url: string, gatewayPort: number): string {
  const bare = url.replace(/^https?:\/\//, '');
  const marker = `:${gatewayPort}/`;
  const at = bare.indexOf(marker);
  return at >= 0 ? bare.slice(at + marker.length - 1) : bare;
}

const WIRE_STYLE: Record<WireKind, { color: string; width: number; dash?: string }> = {
  nitro: { color: 'var(--color-nitro)', width: 4 },
  nginx: { color: 'var(--color-nginx)', width: 4 },
  spawn: { color: 'var(--color-spawn)', width: 2.5, dash: '1 7' },
  link: { color: 'var(--color-rule-strong)', width: 2.5 },
};

function LineBadge({ svc, engine }: { svc: Service; engine: GatewayEngine }) {
  if (svc.exposureMode === 'tailscale-sidecar') return <LineBullet color="var(--color-sidecar)">Sidecar</LineBullet>;
  if (svc.kind === 'database')
    return (
      <LineBullet color="var(--color-ink-3)" hollow>
        Direct TCP
      </LineBullet>
    );
  return <LineBullet color={engineVar(engine)}>{engineName(engine)}</LineBullet>;
}

/* ---------- Drag state (kept outside React so moves never re-render) ---------- */

interface DragState {
  id: string;
  el: HTMLDivElement;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  origX: number;
  origY: number;
  scrollX0: number;
  scrollY0: number;
  rect: DOMRect;
  x: number;
  y: number;
  moved: boolean;
  sizerW: number;
  sizerH: number;
  lastTs: number;
}

/** Grow the scroll area in coarse steps so a drag past the edge relayouts rarely, not every frame. */
const SIZER_STEP = 400;
const quantize = (n: number) => Math.ceil(n / SIZER_STEP) * SIZER_STEP;

export function CanvasView({
  project,
  services,
  edges,
  status,
  selectedServiceId,
  onSelectService,
  onMoveService,
  onOpenGateway,
  onDeployGateway,
  onQuickDeployService,
  onOpenCreate,
  busyId,
}: CanvasViewProps) {
  // Phones open on a plain list of services; the full map is one tap away.
  const [phoneView, setPhoneView] = useState<'list' | 'map'>(() =>
    typeof window !== 'undefined' && window.matchMedia(NARROW_QUERY).matches ? 'list' : 'map',
  );
  const narrow = useMedia(NARROW_QUERY);
  // Phones are too small for a legible map, so they always get the line list.
  const phone = useMedia(PHONE_QUERY);
  const listActive = phone || (narrow && phoneView === 'list');
  // Fit-to-view shrinks the whole diagram into the viewport as a read-only overview.
  const [fitScale, setFitScale] = useState<{ k: number; dx: number; dy: number } | null>(null);
  const lastPointerRef = useRef<string>('mouse');
  // When the drawer closes, put focus back on the station that opened it.
  const prevSelectedRef = useRef<string | null>(selectedServiceId);
  useEffect(() => {
    const prev = prevSelectedRef.current;
    prevSelectedRef.current = selectedServiceId;
    if (!prev || selectedServiceId) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const target = document.querySelector<HTMLElement>(`[data-service-id="${prev}"]:not([inert] *)`);
      target?.focus({ preventScroll: true });
    });
  }, [selectedServiceId]);
  // The fitted overview starts at the top-left and follows window resizes.
  useEffect(() => {
    if (fitScale === null) return;
    containerRef.current?.scrollTo(0, 0);
    const onResize = () => setFitScale(computeFitRef.current());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fitScale !== null]);
  const containerRef = useRef<HTMLDivElement>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  const pathRefs = useRef(new Map<string, SVGPathElement>());
  const labelRefs = useRef(new Map<string, SVGGElement>());
  const dragRef = useRef<DragState | null>(null);
  const rafRef = useRef(0);
  const justDraggedRef = useRef(false);

  const isNitro = project.gatewayEngine === 'nitro';
  const tsIp = status?.tailscale.online ? status.tailscale.selfTailscaleIp : '127.0.0.1';

  // Positions for this render. An in-flight drag wins so a background refresh can't snap the card back.
  const positions: PosMap = new Map();
  for (const s of services) positions.set(s.id, { x: s.posX, y: s.posY });
  const live = dragRef.current;
  if (live?.moved) positions.set(live.id, { x: live.x, y: live.y });

  const wires: Wire[] = [];
  for (const s of services) {
    if (s.exposureMode === 'gateway' && s.kind !== 'database') {
      wires.push({ key: `gw-${s.id}`, from: GATEWAY, to: s.id, kind: isNitro ? 'nitro' : 'nginx' });
    }
  }
  for (const e of edges) {
    if (!positions.has(e.sourceServiceId) || !positions.has(e.targetServiceId)) continue;
    wires.push({
      key: e.id,
      from: e.sourceServiceId,
      to: e.targetServiceId,
      kind: e.relation === 'deployed_by' ? 'spawn' : 'link',
    });
  }

  const wiresRef = useRef(wires);
  wiresRef.current = wires;
  const positionsRef = useRef(positions);
  positionsRef.current = positions;

  const gwRoutesCount = wires.filter((w) => w.from === GATEWAY).length;
  const serviceById = new Map(services.map((s) => [s.id, s]));
  const gatewayUp = project.gatewayStatus === 'running';
  const isLiveRoute = (w: Wire) => {
    if (w.from !== GATEWAY) return false;
    const svc = serviceById.get(w.to);
    return !!svc && routeState(svc, project) === 'live';
  };
  const liveRoutesCount = wires.filter(isLiveRoute).length;
  const routeSummary = gatewayUp
    ? `${liveRoutesCount} of ${gwRoutesCount} ${gwRoutesCount === 1 ? 'route' : 'routes'} live`
    : `${gwRoutesCount} ${gwRoutesCount === 1 ? 'route' : 'routes'} configured`;

  let maxX = 1200;
  let maxY = 680;
  for (const p of positions.values()) {
    maxX = Math.max(maxX, p.x + CARD_W + CANVAS_PAD);
    maxY = Math.max(maxY, p.y + CARD_H + CANVAS_PAD);
  }
  const restingSize = { w: maxX, h: maxY };
  const restingSizeRef = useRef(restingSize);
  restingSizeRef.current = restingSize;
  // Keep any space a live drag has grown so a mid-drag re-render can't shrink it under the card.
  if (live?.moved) {
    maxX = Math.max(maxX, live.sizerW);
    maxY = Math.max(maxY, live.sizerH);
  }

  /* ----- Imperative drag pipeline ----- */

  const computeDragPos = (d: DragState, c: HTMLDivElement) => {
    const x = Math.max(MIN_POS, Math.round(d.origX + d.clientX - d.startX + c.scrollLeft - d.scrollX0));
    const y = Math.max(MIN_POS, Math.round(d.origY + d.clientY - d.startY + c.scrollTop - d.scrollY0));
    return { x, y };
  };

  /** Write a station position and its attached wires straight to the DOM. */
  const applyPos = (d: DragState, x: number, y: number) => {
    d.x = x;
    d.y = y;
    d.el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    const posOf = new Map(positionsRef.current);
    posOf.set(d.id, { x, y });
    for (const w of wiresRef.current) {
      if (w.from !== d.id && w.to !== d.id) continue;
      const g = wireGeometry(w, posOf);
      if (!g) continue;
      pathRefs.current.get(w.key)?.setAttribute('d', g.d);
      const label = labelRefs.current.get(w.key);
      if (label) {
        label.setAttribute('transform', labelTransform(g.mid));
        label.setAttribute('visibility', g.labelFits ? 'visible' : 'hidden');
      }
    }
  };

  const step = (autoScroll: boolean, now: number) => {
    const d = dragRef.current;
    const c = containerRef.current;
    if (!d || !c || !d.el.isConnected) return false;

    let scrolling = false;
    if (autoScroll) {
      // Edge auto-scroll: speed scales with depth into the 56px band (capped) and with frame time.
      const EDGE = 56;
      const MAX_SPEED = 18; // px per 60Hz frame
      const dt = Math.min(50, d.lastTs ? now - d.lastTs : 16.67);
      d.lastTs = now;
      const k = (MAX_SPEED * dt) / 16.67;
      const depth = (v: number) => Math.min(1, Math.max(0, v / EDGE));
      const r = d.rect;
      let sx = 0;
      let sy = 0;
      if (d.clientX > r.right - EDGE) sx = depth(d.clientX - (r.right - EDGE)) * k;
      else if (d.clientX < r.left + EDGE && c.scrollLeft > 0) sx = -depth(r.left + EDGE - d.clientX) * k;
      if (d.clientY > r.bottom - EDGE) sy = depth(d.clientY - (r.bottom - EDGE)) * k;
      else if (d.clientY < r.top + EDGE && c.scrollTop > 0) sy = -depth(r.top + EDGE - d.clientY) * k;
      sx = Math.round(sx);
      sy = Math.round(sy);
      if (sx || sy) {
        c.scrollBy(sx, sy);
        scrolling = true;
      }
    }

    const { x, y } = computeDragPos(d, c);
    if (x !== d.x || y !== d.y) {
      applyPos(d, x, y);
      const sizer = sizerRef.current;
      if (sizer) {
        const needW = x + CARD_W + CANVAS_PAD;
        const needH = y + CARD_H + CANVAS_PAD;
        if (needW > d.sizerW) {
          d.sizerW = quantize(needW);
          sizer.style.width = `${d.sizerW}px`;
        }
        if (needH > d.sizerH) {
          d.sizerH = quantize(needH);
          sizer.style.height = `${d.sizerH}px`;
        }
      }
    }
    return scrolling;
  };

  const tick = useCallback((now: number) => {
    rafRef.current = 0;
    if (stepRef.current(true, now)) rafRef.current = requestAnimationFrame(tick);
  }, []);
  const stepRef = useRef(step);
  stepRef.current = step;

  /**
   * Single, idempotent exit for every way a drag can end.
   * commit=false (cancel, lost capture, blur, card removed) puts the card back where it started.
   */
  const finishDrag = (commit: boolean) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    try {
      if (d.el.hasPointerCapture(d.pointerId)) d.el.releasePointerCapture(d.pointerId);
    } catch {
      // element gone or capture already released
    }
    delete d.el.dataset.dragging;
    containerRef.current?.classList.remove('canvas-dragging');

    const changed = d.moved && (d.x !== d.origX || d.y !== d.origY);
    if (d.moved) {
      // The pointer may be released over the empty canvas; don't let that click clear the selection.
      justDraggedRef.current = true;
      setTimeout(() => {
        justDraggedRef.current = false;
      }, 0);
    }
    if (!commit && d.moved && d.el.isConnected) applyPos(d, d.origX, d.origY);
    if (!commit || !changed) {
      // Nothing will re-render, so shrink any space the drag grew back to its resting size.
      const sizer = sizerRef.current;
      if (sizer) {
        sizer.style.width = `${restingSizeRef.current.w}px`;
        sizer.style.height = `${restingSizeRef.current.h}px`;
      }
    }

    if (!commit) return;
    if (changed) onMoveService(d.id, d.x, d.y);
    else if (!d.moved) onSelectService(d.id);
  };
  const finishDragRef = useRef(finishDrag);
  finishDragRef.current = finishDrag;

  const startDrag = (e: React.PointerEvent<HTMLDivElement>, id: string, pos: { x: number; y: number }) => {
    lastPointerRef.current = e.pointerType;
    if (dragRef.current) return; // one drag at a time (ignore a second finger)
    if (e.button !== 0) return;
    // Touch swipes pan the map, and the fitted overview is read-only; both select on tap instead.
    if (e.pointerType === 'touch' || fitScale !== null) return;
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    const c = containerRef.current;
    const sizer = sizerRef.current;
    if (!c || !sizer) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      id,
      el: e.currentTarget,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      scrollX0: c.scrollLeft,
      scrollY0: c.scrollTop,
      rect: c.getBoundingClientRect(),
      x: pos.x,
      y: pos.y,
      moved: false,
      sizerW: sizer.offsetWidth,
      sizerH: sizer.offsetHeight,
      lastTs: 0,
    };
  };

  const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    d.clientX = e.clientX;
    d.clientY = e.clientY;
    if (!d.moved) {
      if (Math.abs(e.clientX - d.startX) < 4 && Math.abs(e.clientY - d.startY) < 4) return;
      d.moved = true;
      d.el.dataset.dragging = 'true';
      containerRef.current?.classList.add('canvas-dragging');
    }
    if (!rafRef.current) rafRef.current = requestAnimationFrame(tick);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    if (d.moved) {
      // Land exactly under the cursor, without one more auto-scroll step.
      d.clientX = e.clientX;
      d.clientY = e.clientY;
      step(false, performance.now());
    }
    finishDrag(true);
  };

  const onPointerAbort = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    finishDrag(false);
  };

  // Abort a drag if the window loses focus mid-gesture or the dragged service disappears.
  useEffect(() => {
    const onBlur = () => finishDragRef.current(false);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      finishDragRef.current(false);
    };
  }, []);

  useEffect(() => {
    const d = dragRef.current;
    if (d && !services.some((s) => s.id === d.id)) finishDragRef.current(false);
  }, [services]);

  const handleCardKey = (e: React.KeyboardEvent, svc: Service, pos: { x: number; y: number }) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectService(svc.id);
      return;
    }
    if (fitScale !== null) return;
    const step = e.shiftKey ? 48 : 12;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const mv = delta[e.key];
    if (!mv) return;
    e.preventDefault();
    onMoveService(svc.id, Math.max(MIN_POS, pos.x + mv[0]), Math.max(MIN_POS, pos.y + mv[1]));
  };

  function computeFit() {
    const c = containerRef.current;
    if (!c) return { k: 1, dx: 0, dy: 0 };
    // Fit the stations' bounding box, centred below the floating controls with no dead grid above.
    let minX = GW_X;
    let minY = GW_Y;
    let maxX = GW_X + GW_W;
    let maxY = GW_Y + CARD_H;
    if (services.length === 0) {
      const addX = GW_X + GW_W + 120;
      const addY = GW_Y - 8;
      minX = Math.min(minX, addX);
      minY = Math.min(minY, addY);
      maxX = Math.max(maxX, addX + CARD_W);
      maxY = Math.max(maxY, addY + OBSTACLE_H);
    } else {
      for (const p of positions.values()) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x + CARD_W);
        maxY = Math.max(maxY, p.y + OBSTACLE_H);
      }
    }
    const pad = 24;
    const contentW = maxX - minX + pad * 2;
    const contentH = maxY - minY + pad * 2;
    const top = 64;
    const bottom = 72;
    const availW = Math.max(1, c.clientWidth - 16);
    const availH = Math.max(1, c.clientHeight - top - bottom);
    const k = Math.min(1, availW / contentW, availH / contentH);
    const originX = minX - pad;
    const originY = minY - pad;
    return {
      k,
      dx: (c.clientWidth - contentW * k) / 2 - originX * k,
      dy: top + (availH - contentH * k) / 2 - originY * k,
    };
  }
  const computeFitRef = useRef(computeFit);
  computeFitRef.current = computeFit;

  const engineLine = engineVar(project.gatewayEngine);
  const usedKinds = new Set(wires.map((w) => w.kind));
  const hasSidecar = services.some((s) => s.exposureMode === 'tailscale-sidecar');
  const gatewayBusy = busyId === 'gateway';
  const gatewayLive = project.gatewayStatus === 'running';

  const compact = fitScale !== null && fitScale.k < 0.9;
  const compactNamePx = compact ? Math.max(16, 14 / fitScale.k) : 16;
  const compactNameSize = compact ? `${compactNamePx}px` : undefined;
  const compactStatusSize = compact ? `${Math.max(13, 12.5 / fitScale.k)}px` : undefined;
  const compactMaxChars = compact
    ? Math.max(12, Math.floor(Math.max(8, Math.floor((CARD_W - 28) / (compactNamePx * 0.62))) * 1.6))
    : Infinity;

  const renderViewToggle = (floating: boolean) => (
    <SegmentedControl
      aria-label="Layout"
      value={phoneView}
      onValueChange={(v) => {
        if (!v) return;
        setPhoneView(v as 'list' | 'map');
        if (v === 'map') requestAnimationFrame(() => setFitScale(computeFit()));
      }}
      className={floating ? 'border border-rule shadow-sm' : undefined}
    >
      <SegmentedControlIndicator />
      <SegmentedControlItem value="list">List</SegmentedControlItem>
      <SegmentedControlItem value="map">Map</SegmentedControlItem>
    </SegmentedControl>
  );

  return (
    <div className="relative h-full w-full">
      {!listActive && (
        <div className="absolute top-3 right-3 z-40 hidden sm:block lg:hidden">
          {renderViewToggle(true)}
        </div>
      )}
      {listActive && (
        <PhoneServiceList
          project={project}
          services={services}
          gatewayLive={gatewayLive}
          gatewayBusy={gatewayBusy}
          routeSummary={routeSummary}
          busyId={busyId}
          headerAction={<div className="hidden sm:block">{renderViewToggle(false)}</div>}
          onSelectService={onSelectService}
          onDeployGateway={onDeployGateway}
          onQuickDeployService={onQuickDeployService}
          onOpenCreate={onOpenCreate}
        />
      )}
      <div
        ref={containerRef}
        onClick={() => {
          if (justDraggedRef.current) return;
          onSelectService(null);
        }}
        data-drawer-no-drag
        inert={listActive || undefined}
        className={`map-paper h-full w-full select-none ${fitScale !== null ? 'overflow-hidden' : 'overflow-auto'}`}
      >
        <div
          ref={sizerRef}
          style={{
            width: maxX,
            height: maxY,
            transform: fitScale ? `translate(${fitScale.dx}px, ${fitScale.dy}px) scale(${fitScale.k})` : undefined,
            transformOrigin: '0 0',
          }}
          className="relative"
        >
          <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
            <defs>
              {(Object.keys(WIRE_STYLE) as WireKind[]).map((k) => (
                <marker
                  key={k}
                  id={`stop-${k}`}
                  viewBox="0 0 14 14"
                  refX="7"
                  refY="7"
                  markerWidth="14"
                  markerHeight="14"
                  markerUnits="userSpaceOnUse"
                >
                  <circle
                    cx="7"
                    cy="7"
                    r="4.6"
                    style={{ fill: 'var(--color-sheet)', stroke: WIRE_STYLE[k].color }}
                    strokeWidth="2.75"
                  />
                </marker>
              ))}
            </defs>

            {wires.map((w) => {
              const g = wireGeometry(w, positions);
              if (!g) return null;
              const st = WIRE_STYLE[w.kind];
              return (
                <g key={w.key} opacity={w.from === GATEWAY && !isLiveRoute(w) ? 0.45 : 1}>
                  <path
                    ref={(el) => {
                      if (el) pathRefs.current.set(w.key, el);
                      else pathRefs.current.delete(w.key);
                    }}
                    d={g.d}
                    fill="none"
                    style={{ stroke: st.color }}
                    strokeWidth={st.width}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={st.dash}
                    markerStart={`url(#stop-${w.kind})`}
                    markerEnd={`url(#stop-${w.kind})`}
                  />
                  {w.kind === 'spawn' && (
                    <g
                      ref={(el) => {
                        if (el) labelRefs.current.set(w.key, el);
                        else labelRefs.current.delete(w.key);
                      }}
                      transform={labelTransform(g.mid)}
                      visibility={g.labelFits ? 'visible' : 'hidden'}
                    >
                      <rect
                        width={LABEL_W}
                        height="20"
                        rx="10"
                        style={{ fill: 'var(--color-sheet)', stroke: 'var(--color-spawn)' }}
                        strokeWidth="1.5"
                      />
                      <text
                        x={LABEL_W / 2}
                        y="14"
                        textAnchor="middle"
                        style={{ fill: 'var(--color-spawn)', fontFamily: 'var(--font-sans)' }}
                        fontSize="11.5"
                        fontWeight="700"
                      >
                        spawned
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          {compact ? (
            <button
              type="button"
              aria-label={`Tailnet gateway, ${gatewayLive ? 'running' : 'stopped'}. Open gateway settings.`}
              style={{
                transform: `translate3d(${GW_X}px, ${GW_Y}px, 0)`,
                width: GW_W,
                minHeight: CARD_H,
                borderColor: engineLine,
                boxShadow: `0 0 0 2px ${engineLine}`,
              }}
              onClick={(e) => {
                e.stopPropagation();
                onOpenGateway();
              }}
              className="station flex cursor-pointer flex-col justify-center gap-1.5 p-4 text-left"
            >
              <span
                className="line-clamp-2 font-display leading-tight font-semibold text-ink [overflow-wrap:anywhere]"
                style={{ fontSize: compactNameSize }}
              >
                Gateway
              </span>
              <StatusText
                status={gatewayLive ? 'running' : 'stopped'}
                style={{ fontSize: compactStatusSize }}
              />
            </button>
          ) : (
            <section
              aria-label="Tailnet gateway"
              style={{
                transform: `translate3d(${GW_X}px, ${GW_Y}px, 0)`,
                width: GW_W,
                borderColor: engineLine,
                boxShadow: `0 0 0 2px ${engineLine}`,
              }}
              onClick={(e) => {
                e.stopPropagation();
              }}
              className="station p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-display text-[1rem] leading-none font-semibold text-ink">Gateway</h3>
                  <div className="mt-1.5 font-mono text-[13px] text-ink-3">
                    {tsIp}:{project.gatewayPort}
                  </div>
                </div>
                <StatusText status={gatewayLive ? 'running' : 'stopped'} className="text-[13px]" />
              </div>

              <div className="mt-3.5 flex items-center gap-2">
                <LineBullet color={engineLine}>{engineName(project.gatewayEngine)}</LineBullet>
                <span className="text-[14px] text-ink-2">
                  {routeSummary}
                </span>
              </div>

              <div className="mt-3.5 flex items-center justify-between">
                <Button data-size="sm" data-variant="ghost" onClick={onOpenGateway}>
                  Gateway settings
                </Button>
                <Button data-size="sm" disabled={gatewayBusy} onClick={onDeployGateway}>
                  {gatewayLive ? <RotateCw aria-hidden="true" /> : <Play aria-hidden="true" />}
                  {gatewayBusy ? 'Applying' : gatewayLive ? 'Reload' : 'Start'}
                </Button>
              </div>
            </section>
          )}

          {services.map((svc) => {
            const pos = positions.get(svc.id)!;
            const selected = selectedServiceId === svc.id;
            const isBusy = busyId === svc.id;
            const canDeploy = svc.status === 'idle' || svc.status === 'stopped' || svc.status === 'failed';

            return (
              <div
                key={svc.id}
                role="group"
                aria-roledescription="service"
                data-service-id={svc.id}
                tabIndex={0}
                title={svc.name}
                aria-label={`${svc.name}, ${svc.status}. ${fitScale !== null ? 'Press Enter to inspect.' : 'Press Enter to inspect, arrow keys to move.'}`}
                data-selected={selected}
                style={{ transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`, width: CARD_W, minHeight: CARD_H }}
                onPointerDown={(e) => startDrag(e, svc.id, pos)}
                onPointerMove={moveDrag}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerAbort}
                onLostPointerCapture={onPointerAbort}
                onClick={(e) => {
                  e.stopPropagation();
                  if (lastPointerRef.current !== 'touch' && fitScale === null) return;
                  if ((e.target as HTMLElement).closest('button, a')) return;
                  onSelectService(svc.id);
                }}
                onKeyDown={(e) => handleCardKey(e, svc, pos)}
                className={`group station flex flex-col p-3.5 ${compact ? 'cursor-pointer justify-center gap-1.5' : 'cursor-grab'}`}
              >
                {compact ? (
                  (() => {
                    const shortName = middleTruncate(svc.name, compactMaxChars);
                    const truncated = shortName !== svc.name;
                    return (
                      <>
                        <div
                          className="font-display leading-tight font-semibold text-ink [overflow-wrap:anywhere]"
                          style={{ fontSize: compactNameSize }}
                          title={svc.name}
                        >
                          {/* Fixed size so focus never pushes the card over a route; the full name is in the label and title. */}
                          <span className="line-clamp-2">{truncated ? shortName : svc.name}</span>
                        </div>
                        <StatusText status={svc.status} style={{ fontSize: compactStatusSize }} />
                      </>
                    );
                  })()
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-display text-[1rem] leading-tight font-semibold text-ink">
                          {svc.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[13px] text-ink-3">
                          <KindIcon kind={svc.kind} className="h-3.5 w-3.5" />
                          <span>
                            {KIND_LABEL[svc.kind]} on <span className="font-mono">:{svc.internalPort}</span>
                          </span>
                        </div>
                      </div>
                      <LineBadge svc={svc} engine={project.gatewayEngine} />
                    </div>

                    {(() => {
                      const liveUrl = livePublicUrl(svc, project);
                      const displayUrl = liveUrl ?? svc.publicUrl;
                      if (!displayUrl) return null;
                      return (
                        <div className="mt-3 flex items-center gap-0.5 rounded-md border border-rule bg-well py-0.5 pr-0.5 pl-2.5">
                          <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink-2" title={displayUrl}>
                            {shortAddress(displayUrl, project.gatewayPort)}
                          </span>
                          <CopyButton text={displayUrl} label={`Copy ${svc.name} address`} />
                          {liveUrl && liveUrl.startsWith('http') && (
                            <a
                              href={liveUrl}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`Open ${svc.name}`}
                              className="flex h-[1.875rem] w-[1.875rem] items-center justify-center rounded-md text-ink-2 hover:bg-sheet hover:text-ink"
                            >
                              <ExternalLink className="h-4 w-4" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      );
                    })()}

                    {svc.agentConfig && (svc.agentConfig.canDeployAgents || svc.agentConfig.deployedByAgentName) && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                        {svc.agentConfig.canDeployAgents && (
                          <span className="inline-flex items-center gap-1 font-semibold text-spawn">
                            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                            Can deploy agents
                          </span>
                        )}
                        {svc.agentConfig.deployedByAgentName && (
                          <span className="inline-flex min-w-0 items-center gap-1 text-ink-3">
                            <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">from {svc.agentConfig.deployedByAgentName}</span>
                          </span>
                        )}
                      </div>
                    )}

                    <div className="mt-auto flex items-center justify-between pt-3">
                      <StatusText status={svc.status} className="text-[13px]" />
                      {canDeploy ? (
                        <Button data-size="sm" disabled={isBusy} onClick={() => onQuickDeployService(svc.id)}>
                          <Play aria-hidden="true" />
                          {isBusy ? 'Deploying' : 'Deploy'}
                        </Button>
                      ) : (
                        svc.containerId && (
                          <span className="font-mono text-[13px] text-ink-3" title="Container ID">
                            {svc.containerId.slice(0, 12)}
                          </span>
                        )
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}

          {services.length === 0 && (
            <div className="absolute" style={{ left: GW_X + GW_W + 120, top: GW_Y - 8 }}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenCreate();
                }}
                className="flex w-[284px] flex-col items-start gap-2 rounded-[0.625rem] border-2 border-dashed border-rule-strong bg-sheet/80 p-5 text-left transition-colors hover:border-ink"
              >
                <Plus className="h-5 w-5 text-ink" aria-hidden="true" />
                <span className="font-display text-[1rem] font-semibold text-ink">Add the first station</span>
                <span className="text-[14px] leading-snug text-ink-2">
                  Deploy an app, agent, MCP server or database. The gateway gives it a route automatically.
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {!listActive && (services.length > 0 || fitScale !== null) && (
        <div className="absolute right-4 bottom-4 z-20">
          <Button
            onClick={() => setFitScale((cur) => (cur === null ? computeFit() : null))}
            aria-pressed={fitScale !== null}
            className="bg-sheet"
          >
            {fitScale !== null ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
            {fitScale !== null ? 'Actual size' : 'Fit to view'}
          </Button>
        </div>
      )}

      {wires.length + (hasSidecar ? 1 : 0) > 0 && (
        <ul
          className="pointer-events-none absolute bottom-4 left-4 z-20 hidden flex-col gap-1.5 sm:flex rounded-lg border border-rule bg-sheet/95 px-3.5 py-3 text-[13px] text-ink-2 shadow-sm"
          aria-label="Map key"
        >
          {(usedKinds.has('nitro') || usedKinds.has('nginx')) && (
            <LegendRow color={engineLine} label={`${engineName(project.gatewayEngine)} route`} />
          )}
          {gwRoutesCount > liveRoutesCount && (
            <LegendRow color={engineLine} label="Route not live yet" faded />
          )}
          {hasSidecar && <LegendRow color="var(--color-sidecar)" label="Own tailnet address" dot />}
          {usedKinds.has('spawn') && <LegendRow color="var(--color-spawn)" label="Deployed by an agent" dashed />}
          {usedKinds.has('link') && <LegendRow color="var(--color-rule-strong)" label="Service connection" />}
        </ul>
      )}
    </div>
  );
}

function PhoneServiceList({
  project,
  services,
  gatewayLive,
  gatewayBusy,
  routeSummary,
  busyId,
  headerAction,
  onSelectService,
  onDeployGateway,
  onQuickDeployService,
  onOpenCreate,
}: {
  project: Project;
  services: Service[];
  gatewayLive: boolean;
  gatewayBusy: boolean;
  routeSummary: string;
  busyId: string | null;
  headerAction?: React.ReactNode;
  onSelectService: (id: string | null) => void;
  onDeployGateway: () => void;
  onQuickDeployService: (serviceId: string) => void;
  onOpenCreate: () => void;
}) {
  const line = engineVar(project.gatewayEngine);
  // Match ProjectLine: the engine rail only enters gateway-routed services; other rows hang off a grey spur.
  const segmentStyle = (svc: Service | undefined) => ({
    background: svc && isGatewayRouted(svc, project) ? line : 'var(--color-rule-strong)',
    opacity: svc && isReachable(svc, project) ? 1 : 0.45,
  });
  return (
    <div className="absolute inset-0 z-30 overflow-y-auto bg-paper px-4 pt-3 pb-8 lg:hidden">
      <div className="mx-auto max-w-2xl">
        <div className="mb-3 flex h-9 items-center justify-between gap-3">
          <h2 className="font-display text-[1.125rem] font-semibold text-ink">Services</h2>
          {headerAction}
        </div>
        <ol className="overflow-hidden rounded-xl border border-rule bg-sheet shadow-xs" aria-label="Gateway and services">
          <li className="relative flex gap-3 py-3.5 pr-3 pl-3">
            <span aria-hidden="true" className="relative w-4 shrink-0">
              <span
                className="absolute top-[1.15rem] left-1/2 z-10 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-[3px]"
                style={{ background: line }}
              />
              {services.length > 0 && (
                <span className="absolute top-[1.15rem] -bottom-3.5 left-1/2 w-1 -translate-x-1/2" style={segmentStyle(services[0])} />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-display text-[1rem] leading-[1.4] font-semibold text-ink">Gateway</h3>
                <StatusText status={gatewayLive ? 'running' : 'stopped'} className="text-[14px]" />
              </div>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-ink-2">
                  <LineBullet color={line}>{engineName(project.gatewayEngine)}</LineBullet>
                  {routeSummary}
                </span>
                <Button data-size="sm" disabled={gatewayBusy} onClick={onDeployGateway}>
                  {gatewayLive ? <RotateCw aria-hidden="true" /> : <Play aria-hidden="true" />}
                  {gatewayBusy ? 'Applying' : gatewayLive ? 'Reload' : 'Start'}
                </Button>
              </div>
            </div>
          </li>
          {services.map((svc, i) => {
            const canDeploy = svc.status === 'idle' || svc.status === 'stopped' || svc.status === 'failed';
            const last = i === services.length - 1;
            const onGateway = isGatewayRouted(svc, project);
            const dotColor = svc.exposureMode === 'tailscale-sidecar' ? 'var(--color-sidecar)' : onGateway ? line : 'var(--color-rule-strong)';
            const state = routeState(svc, project);
            const live = state === 'live';
            return (
              <li key={svc.id} className="relative flex gap-3 border-t border-rule py-3.5 pr-3 pl-3">
                <span aria-hidden="true" className="relative w-4 shrink-0">
                  <span className="absolute -top-3.5 left-1/2 h-[2.025rem] w-1 -translate-x-1/2" style={segmentStyle(svc)} />
                  {!last && (
                    <span
                      className="absolute top-[1.15rem] -bottom-3.5 left-1/2 w-1 -translate-x-1/2"
                      style={segmentStyle(services[i + 1])}
                    />
                  )}
                  <span
                    className="absolute top-[1.15rem] left-1/2 z-10 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                    style={{ background: live ? dotColor : 'var(--color-sheet)', boxShadow: `inset 0 0 0 3px ${dotColor}` }}
                  />
                </span>
                <button
                  type="button"
                  data-service-id={svc.id}
                  onClick={() => onSelectService(svc.id)}
                  className="flex min-w-0 flex-1 flex-col items-start gap-1.5 rounded-sm text-left"
                >
                  <span className="font-display text-[1rem] leading-[1.4] font-semibold break-words text-ink [overflow-wrap:anywhere]">
                    {svc.name}
                  </span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-ink-2">
                    <LineBadge svc={svc} engine={project.gatewayEngine} />
                    <span className="flex items-center gap-1.5">
                      <KindIcon kind={svc.kind} className="h-3.5 w-3.5" />
                      {KIND_LABEL[svc.kind]}
                    </span>
                    <StatusText status={svc.status} className="text-[14px]" />
                  </span>
                  {onGateway && state !== 'live' && (
                    <span className="text-[13px] text-ink-3">{ROUTE_STATE_LABEL[state]}</span>
                  )}
                </button>
                {canDeploy && (
                  <Button
                    data-size="sm"
                    className="self-start"
                    disabled={busyId === svc.id}
                    onClick={() => onQuickDeployService(svc.id)}
                  >
                    {busyId === svc.id ? 'Deploying' : 'Deploy'}
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
        {services.length === 0 && (
          <button
            type="button"
            onClick={onOpenCreate}
            className="mt-4 flex w-full flex-col items-start gap-1 rounded-xl border border-dashed border-rule-strong p-4 text-left"
          >
            <span className="font-display text-[1rem] font-semibold text-ink">Add the first station</span>
            <span className="text-[14px] text-ink-2">The gateway gives it a route automatically.</span>
          </button>
        )}
      </div>
    </div>
  );
}

function LegendRow({
  color,
  label,
  dashed,
  dot,
  faded,
}: {
  color: string;
  label: string;
  dashed?: boolean;
  dot?: boolean;
  faded?: boolean;
}) {
  return (
    <li className="flex items-center gap-2.5">
      <svg width="28" height="10" aria-hidden="true" opacity={faded ? 0.45 : 1}>
        {dot ? (
          <rect x="4" y="1" width="20" height="8" rx="4" style={{ fill: color }} />
        ) : (
          <line
            x1="2"
            y1="5"
            x2="26"
            y2="5"
            style={{ stroke: color }}
            strokeWidth={dashed ? 2.5 : 4}
            strokeLinecap="round"
            strokeDasharray={dashed ? '1 6' : undefined}
          />
        )}
      </svg>
      {label}
    </li>
  );
}
