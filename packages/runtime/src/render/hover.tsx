// Clickable-area affordances and the resting outline, both drawn on a node's
// positioned wrapper.
//
// - A node whose click runs actions shows a pointer cursor; while hovered it
//   draws a layer over its box: a translucent accent fill, an accent outline
//   and, when the node carries `props.hoverLabel`, that label inside its box,
//   bottom-left unless `props.hoverLabelPlacement` names another corner or
//   `center`. The placement may also put the label outside the box (`above`,
//   `below`, `left-of`, `right-of`), so that a control keeps its caption or
//   its value in view. The layer and the label are inert to the pointer, so
//   clicks still reach the wrapper.
// - Every label is painted in one layer of the screen, above all its nodes
//   whatever their order, groups or nesting: the node holds the point the
//   label is anchored to, and the label is drawn there in the screen's layer,
//   upright, and moved only as far as it takes to stay in view.
// - A polygon carrying `props.hitArea: 'shape'` is met by the pointer on its
//   drawn shape and not on its box (the Polygon widget draws the target):
//   over the inside of a closed polygon, along an open one widened to
//   `props.hitWidth`. Its hover layer is the shape itself, outlined and
//   tinted, with one label. The label is centred on `props.hoverLabelAt`
//   (`[x, y]` in the node's own coordinates) or, without it, on a point
//   inside the shape.
// - Nodes that share a hover group (hoverGroups.ts) are highlighted together:
//   the same layer on every member, at half strength on the related ones, and
//   the label on the hovered node alone.
// - The label may show live values: `props.hoverLabelLines`, a list of short
//   lines under the optional `hoverLabel`, each fixed text (`{ text }`) or
//   the value of a channel (`{ label, pv, precision }`), formatted as a text
//   readout formats it. A channel is subscribed only while its label shows.
// - Any node may carry `props.outlineColor` (a color, after role resolution a
//   CSS string) and `props.outlineWidth` (authored px, default 2): an outline
//   drawn just inside its box. Being plain props, both are rule targets, so a
//   rule can tint the outline from live data.
//
// Colors come from scheme roles, so both themes work: the accent is
// `ActiveText`, the label chip uses `Background` and `Text`.

import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, ReactNode } from 'react';
import { usePV } from '@slaclab/canopy-react';
import type { ColorRole, FlatScheme } from '@slaclab/canopy-screen-ir';
import { displayText, readHitShape, shapeLabelPoint } from '@slaclab/canopy-screen-widgets';
import type { HitShape } from '@slaclab/canopy-screen-widgets';
import { resolveRole } from '../theme/resolveRoles.js';

const ACCENT: ColorRole = { $role: 'ActiveText', fallback: '#0f62fe', fallbackDark: '#78a9ff' };
const LABEL_BACKGROUND: ColorRole = {
  $role: 'Background',
  fallback: '#ffffff',
  fallbackDark: '#161616',
};
const LABEL_TEXT: ColorRole = { $role: 'Text', fallback: '#161616', fallbackDark: '#f4f4f4' };

/** Opacity of the accent fill over a hovered node. */
const FILL_OPACITY = 0.14;
const HOVER_OUTLINE_WIDTH = 2;
/** Opacity of the whole highlight on a node that is only related to the hovered one. */
const RELATED_OPACITY = 0.45;
/** Opacity factor of a node that steps back behind a hovered group. */
export const DIMMED_OPACITY = 0.35;

/** How strongly a node is highlighted: as the hovered node, or as one related to it. */
export type HoverLevel = 'strong' | 'related';

const levelOpacity = (level: HoverLevel) => (level === 'related' ? RELATED_OPACITY : undefined);
const DEFAULT_OUTLINE_WIDTH = 2;

/** The resting outline `props` asks for, as wrapper style, or null for none. */
export function restingOutline(
  props: Readonly<Record<string, unknown>>
): Pick<CSSProperties, 'outline' | 'outlineOffset'> | null {
  const color = props.outlineColor;
  if (typeof color !== 'string' || color === '') return null;
  const raw = props.outlineWidth;
  const width = typeof raw === 'number' && Number.isFinite(raw) ? raw : DEFAULT_OUTLINE_WIDTH;
  if (width <= 0) return null;
  return { outline: `${width}px solid ${color}`, outlineOffset: -width };
}

/** The `hoverLabel` of `props`, or null when it has none. */
export function hoverLabel(props: Readonly<Record<string, unknown>>): string | null {
  const label = props.hoverLabel;
  return typeof label === 'string' && label !== '' ? label : null;
}

/** One line of a hover label: fixed text, or the live value of a channel. */
export type HoverLabelLine =
  | { readonly text: string }
  | {
      /** What the value is, shown before it (`label: value`); absent: the value alone. */
      readonly label?: string;
      /** The channel whose value the line shows. */
      readonly pv: string;
      /** Decimals of a numeric value; absent: the channel's own precision. */
      readonly precision?: number;
      /** `false` leaves the unit out of a value formatted with `precision`. */
      readonly showUnits?: boolean;
    };

/**
 * The `hoverLabelLines` of `props`: every entry that names a channel (`pv`)
 * or carries a `text`, in order. Anything else is left out.
 */
export function hoverLabelLines(props: Readonly<Record<string, unknown>>): HoverLabelLine[] {
  const raw = props.hoverLabelLines;
  if (!Array.isArray(raw)) return [];
  const lines: HoverLabelLine[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { text, label, pv, precision, showUnits } = entry as Record<string, unknown>;
    if (typeof pv === 'string' && pv.trim() !== '') {
      lines.push({
        pv: pv.trim(),
        ...(typeof label === 'string' && label !== '' ? { label } : {}),
        ...(typeof precision === 'number' ? { precision } : {}),
        ...(showUnits === false ? { showUnits } : {}),
      });
    } else if (typeof text === 'string' && text !== '') {
      lines.push({ text });
    }
  }
  return lines;
}

/** What a line shows for a channel with no value to show, as a text readout does. */
const NO_VALUE = '---';

/**
 * The live value of one label line. Mounted only while the label shows, so
 * the channel is subscribed for that long; it starts from the value the
 * screen's PV service already holds, if any.
 */
function LineValue({ line }: { line: Extract<HoverLabelLine, { pv: string }> }) {
  const pv = usePV(line.pv);
  // A text readout's rule: the authored precision wins over the channel's.
  const text = pv.connected
    ? displayText(pv, {
        precisionFromPV: line.precision === undefined,
        precision: line.precision,
        showUnits: line.showUnits,
      })
    : NO_VALUE;
  return (
    <span
      data-pv={line.pv}
      {...(pv.connected ? {} : { 'data-pv-nostate': 'true' })}
      style={{ fontVariantNumeric: 'tabular-nums', opacity: pv.connected ? undefined : 0.6 }}
    >
      {text}
    </span>
  );
}

const LINE_STYLE: CSSProperties = { display: 'block', font: '400 13px/1.4 system-ui, sans-serif' };

/**
 * What a hover label shows: the `hoverLabel` and, under it, the
 * `hoverLabelLines`; null for a node with neither.
 */
export function hoverLabelContent(props: Readonly<Record<string, unknown>>): ReactNode | null {
  const title = hoverLabel(props);
  const lines = hoverLabelLines(props);
  if (lines.length === 0) return title;
  return (
    <>
      {title !== null && <span style={{ display: 'block' }}>{title}</span>}
      {lines.map((line, i) => (
        <span key={i} data-canopy-hover-line="" style={LINE_STYLE}>
          {'pv' in line ? (
            <>
              {line.label !== undefined && `${line.label}: `}
              <LineValue line={line} />
            </>
          ) : (
            line.text
          )}
        </span>
      ))}
    </>
  );
}

/** Gap between the hover label and the node's edges, authored px. */
const LABEL_INSET = 6;

/**
 * Where a hover label is anchored: `at` is a point in the node's own frame,
 * `align` the transform that hangs the label on it. An outside placement
 * names the side it takes when its own would cut the label off.
 */
interface LabelAnchor {
  readonly at: Pick<CSSProperties, 'left' | 'top'>;
  readonly align: string;
}

const far = `calc(100% - ${LABEL_INSET}px)`;
const beyond = `calc(100% + ${LABEL_INSET}px)`;

/** Inside the node: a corner of its box, a gap in, or its centre. */
const PLACEMENTS = {
  'bottom-left': { at: { left: LABEL_INSET, top: far }, align: 'translate(0, -100%)' },
  'bottom-right': { at: { left: far, top: far }, align: 'translate(-100%, -100%)' },
  'top-left': { at: { left: LABEL_INSET, top: LABEL_INSET }, align: '' },
  'top-right': { at: { left: far, top: LABEL_INSET }, align: 'translate(-100%, 0)' },
  center: { at: { left: '50%', top: '50%' }, align: 'translate(-50%, -50%)' },
} as const satisfies Record<string, LabelAnchor>;

/** Outside the node: against one edge of its box, a gap away and centred along it. */
const OUTSIDE_PLACEMENTS = {
  above: {
    at: { left: '50%', top: -LABEL_INSET },
    align: 'translate(-50%, -100%)',
    axis: 'y',
    opposite: 'below',
  },
  below: {
    at: { left: '50%', top: beyond },
    align: 'translate(-50%, 0)',
    axis: 'y',
    opposite: 'above',
  },
  'left-of': {
    at: { left: -LABEL_INSET, top: '50%' },
    align: 'translate(-100%, -50%)',
    axis: 'x',
    opposite: 'right-of',
  },
  'right-of': {
    at: { left: beyond, top: '50%' },
    align: 'translate(0, -50%)',
    axis: 'x',
    opposite: 'left-of',
  },
} as const satisfies Record<string, LabelAnchor & { axis: 'x' | 'y'; opposite: string }>;

type InsidePlacement = keyof typeof PLACEMENTS;
type OutsidePlacement = keyof typeof OUTSIDE_PLACEMENTS;
export type HoverLabelPlacement = InsidePlacement | OutsidePlacement;

const isOutside = (placement: HoverLabelPlacement): placement is OutsidePlacement =>
  Object.hasOwn(OUTSIDE_PLACEMENTS, placement);

/** The `hoverLabelPlacement` of `props`; bottom-left when absent or unknown. */
export function hoverLabelPlacement(props: Readonly<Record<string, unknown>>): HoverLabelPlacement {
  const placement = props.hoverLabelPlacement;
  return typeof placement === 'string' &&
    (Object.hasOwn(PLACEMENTS, placement) || Object.hasOwn(OUTSIDE_PLACEMENTS, placement))
    ? (placement as HoverLabelPlacement)
    : 'bottom-left';
}

/**
 * The element of a screen its hover labels are drawn in: one layer above all
 * the screen's nodes, embedded screens included. Null outside a screen, where
 * no label is drawn.
 */
export const HoverLabelLayerContext = createContext<HTMLElement | null>(null);

/** Keeps the label layer above the nodes, whose order is the document's. */
const LABEL_LAYER_Z = 1;

/** The style of a screen's hover label layer: over the whole screen, inert. */
export const HOVER_LABEL_LAYER_STYLE: CSSProperties = {
  position: 'absolute',
  inset: 0,
  pointerEvents: 'none',
  zIndex: LABEL_LAYER_Z,
};

/** Room kept between a hover label and the edge of what shows, authored px. */
const LABEL_EDGE_GAP = 4;

/** How much the transforms of `element` and of everything around it scale its content. */
function renderedScale(element: Element): number {
  if (typeof DOMMatrixReadOnly === 'undefined') return 1;
  let matrix = new DOMMatrixReadOnly();
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const transform = getComputedStyle(at).transform;
    if (!transform || transform === 'none') continue;
    matrix = new DOMMatrixReadOnly(transform).multiply(matrix);
  }
  return Math.hypot(matrix.a, matrix.b) || 1;
}

/** How far a span from `low` to `high` moves to lie between `min` and `max`. */
function shiftInto(low: number, high: number, min: number, max: number): number {
  if (high - low > max - min || low < min) return min - low;
  return high > max ? max - high : 0;
}

/**
 * The part of the display a label of the node around `mark` can show in: the
 * screen, cut to every container between the two that clips its content (an
 * embedded screen, a scrolling group). Null when the node is in no screen.
 */
function visibleRegion(
  mark: HTMLElement
): { left: number; top: number; right: number; bottom: number } | null {
  const screen = mark.closest('.canopy-screen');
  if (screen === null) return null;
  const { left, top, right, bottom } = screen.getBoundingClientRect();
  const region = { left, top, right, bottom };
  for (let at = mark.parentElement; at !== null && at !== screen; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    const clipsX = overflowX !== '' && overflowX !== 'visible';
    const clipsY = overflowY !== '' && overflowY !== 'visible';
    if (!clipsX && !clipsY) continue;
    const box = at.getBoundingClientRect();
    if (clipsX) {
      region.left = Math.max(region.left, box.left);
      region.right = Math.min(region.right, box.right);
    }
    if (clipsY) {
      region.top = Math.max(region.top, box.top);
      region.bottom = Math.min(region.bottom, box.bottom);
    }
  }
  return region;
}

/**
 * Draws the label of the node around `mark` in the screen's label layer: on
 * the point `mark` holds, at the node's scale, and moved back inside what
 * shows of the screen where an edge would cut it off. An outside placement
 * first takes the opposite side where its own would cut the label off and the
 * opposite one would not. Positions stay as they are where the layout cannot
 * be measured.
 */
function settleLabel(
  layer: HTMLElement,
  mark: HTMLElement,
  chip: HTMLElement,
  anchor: LabelAnchor,
  placement: OutsidePlacement | null
): void {
  const frame = layer.getBoundingClientRect();
  // The layer is as large as the screen, so the two give the screen's zoom.
  const zoom = layer.offsetWidth > 0 && frame.width > 0 ? frame.width / layer.offsetWidth : 1;
  const scale = renderedScale(mark) / renderedScale(layer);
  const sized = Math.abs(scale - 1) > 1e-3 ? `scale(${scale}) ` : '';
  const put = ({ at, align }: LabelAnchor) => {
    Object.assign(mark.style, {
      left: typeof at.left === 'number' ? `${at.left}px` : at.left,
      top: typeof at.top === 'number' ? `${at.top}px` : at.top,
    });
    const point = mark.getBoundingClientRect();
    chip.style.left = `${(point.left - frame.left) / zoom}px`;
    chip.style.top = `${(point.top - frame.top) / zoom}px`;
    chip.style.transform = `${sized}${align}`.trim();
  };
  put(anchor);
  const region = visibleRegion(mark);
  if (region === null || region.right <= region.left) return;
  if (placement !== null) {
    const { axis, opposite } = OUTSIDE_PLACEMENTS[placement];
    const isCut = () => {
      const box = chip.getBoundingClientRect();
      return axis === 'y'
        ? box.top < region.top || box.bottom > region.bottom
        : box.left < region.left || box.right > region.right;
    };
    if (isCut()) {
      put(OUTSIDE_PLACEMENTS[opposite]);
      if (isCut()) put(anchor);
    }
  }
  const box = chip.getBoundingClientRect();
  const gap = LABEL_EDGE_GAP * zoom;
  const dx = shiftInto(box.left, box.right, region.left + gap, region.right - gap);
  const dy = shiftInto(box.top, box.bottom, region.top + gap, region.bottom - gap);
  if (dx === 0 && dy === 0) return;
  chip.style.left = `${parseFloat(chip.style.left) + dx / zoom}px`;
  chip.style.top = `${parseFloat(chip.style.top) + dy / zoom}px`;
}

/**
 * The label of a hovered node: a mark in the node, on the point the label is
 * anchored to, and the label itself in the screen's label layer.
 */
function HoverLabel({
  anchor,
  placement = null,
  flat,
  children,
}: {
  anchor: LabelAnchor;
  /** The outside placement the anchor is of, which may take the opposite side. */
  placement?: OutsidePlacement | null;
  flat: FlatScheme;
  children: ReactNode;
}) {
  const layer = useContext(HoverLabelLayerContext);
  const markRef = useRef<HTMLSpanElement>(null);
  const chipRef = useRef<HTMLSpanElement>(null);
  // The node may be turned, nested or near an edge of the screen: the label
  // is settled on the rendered layout, before paint.
  useLayoutEffect(() => {
    if (layer === null || markRef.current === null || chipRef.current === null) return;
    settleLabel(layer, markRef.current, chipRef.current, anchor, placement);
  });
  const accent = resolveRole(ACCENT, flat);
  return (
    <>
      <span
        ref={markRef}
        data-canopy-hover-label-at=""
        style={{ position: 'absolute', ...anchor.at, width: 0, height: 0, pointerEvents: 'none' }}
      />
      {layer !== null &&
        createPortal(
          <span
            ref={chipRef}
            data-canopy-hover-label=""
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              transform: anchor.align,
              transformOrigin: '0 0',
              pointerEvents: 'none',
              padding: '4px 10px',
              borderRadius: 4,
              border: `1px solid ${accent}`,
              background: resolveRole(LABEL_BACKGROUND, flat),
              color: resolveRole(LABEL_TEXT, flat),
              font: '600 16px/1.2 system-ui, sans-serif',
              whiteSpace: 'nowrap',
              boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
            }}
          >
            {children}
          </span>,
          layer
        )}
    </>
  );
}

/** The layer a hovered clickable node draws over its box. */
export function HoverLayer({
  label,
  placement = 'bottom-left',
  level = 'strong',
  round = false,
  flat,
}: {
  label: ReactNode | null;
  placement?: HoverLabelPlacement;
  level?: HoverLevel;
  /** Draw the layer as the ellipse inscribed in the box. */
  round?: boolean;
  flat: FlatScheme;
}) {
  const accent = resolveRole(ACCENT, flat);
  const radius = round ? '50%' : undefined;
  return (
    <div
      data-canopy-hover=""
      data-canopy-hover-level={level}
      data-placement={placement}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        outline: `${HOVER_OUTLINE_WIDTH}px solid ${accent}`,
        outlineOffset: -HOVER_OUTLINE_WIDTH,
        borderRadius: radius,
        opacity: levelOpacity(level),
      }}
    >
      <div
        data-canopy-hover-fill=""
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: radius,
          background: accent,
          opacity: FILL_OPACITY,
        }}
      />
      {label !== null && (
        <HoverLabel
          anchor={isOutside(placement) ? OUTSIDE_PLACEMENTS[placement] : PLACEMENTS[placement]}
          placement={isOutside(placement) ? placement : null}
          flat={flat}
        >
          {label}
        </HoverLabel>
      )}
    </div>
  );
}

/**
 * The shape a polygon node is met on (`props.hitArea: 'shape'`), or null for
 * a node met on its box: every other node type, and a polygon without it.
 */
export function nodeHitShape(
  nodeType: string,
  props: Readonly<Record<string, unknown>>
): HitShape | null {
  return nodeType === 'polygon' ? readHitShape(props) : null;
}

/** The layer a hovered clickable shape draws: the shape itself, outlined and tinted, and its label. */
export function ShapeHoverLayer({
  shape,
  label,
  labelAt,
  level = 'strong',
  flat,
}: {
  shape: HitShape;
  label: ReactNode | null;
  /** `props.hoverLabelAt`, as authored. */
  labelAt?: unknown;
  level?: HoverLevel;
  flat: FlatScheme;
}) {
  const accent = resolveRole(ACCENT, flat);
  const points = shape.points.map((p) => `${p.x},${p.y}`).join(' ');
  const at = shapeLabelPoint(shape, labelAt);
  return (
    <div
      data-canopy-hover="shape"
      data-canopy-hover-level={level}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
    >
      <svg
        width="100%"
        height="100%"
        style={{
          position: 'absolute',
          inset: 0,
          overflow: 'visible',
          pointerEvents: 'none',
          opacity: levelOpacity(level),
        }}
      >
        {shape.closed ? (
          <polygon
            data-canopy-hover-fill=""
            points={points}
            fill={accent}
            fillOpacity={FILL_OPACITY}
            stroke={accent}
            strokeWidth={HOVER_OUTLINE_WIDTH}
            strokeLinejoin="round"
          />
        ) : (
          <>
            <polyline
              data-canopy-hover-fill=""
              points={points}
              fill="none"
              stroke={accent}
              strokeOpacity={FILL_OPACITY}
              strokeWidth={shape.strokeWidth}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <polyline
              points={points}
              fill="none"
              stroke={accent}
              strokeWidth={HOVER_OUTLINE_WIDTH}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </>
        )}
      </svg>
      {label !== null && (
        <HoverLabel
          anchor={{ at: { left: at.x, top: at.y }, align: 'translate(-50%, -50%)' }}
          flat={flat}
        >
          {label}
        </HoverLabel>
      )}
    </div>
  );
}
