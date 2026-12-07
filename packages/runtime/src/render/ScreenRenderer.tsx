// The Canopy screen renderer: ScreenJSON in, live screen out.
//
// Geometry model (prior art: the builder's LivePreview renderWidget walk):
// IR geometry is absolute canvas coordinates; children render nested inside
// their parent's wrapper, so the parent's absolute origin is subtracted to
// cancel the nesting offset. Z-order is the IR contract itself — array order
// of `children`, later siblings on top — which nested absolutely-positioned
// DOM siblings already honor, so no sorting or z-index is applied.
//
// Containment: every widget renders inside its own error boundary (a broken
// widget becomes a labeled red box, never a blank screen); unknown widget
// types render a labeled placeholder; embedded screens are resolved via the
// caller's `resolveScreen` with a depth cap and a ref-chain cycle guard.
//
// The renderer is service-agnostic: widgets consume live PVs through
// @slaclab/canopy-react context, rules consume the Formula Engine through the
// FormulaSubscriberContext — the composition root provides both. Each
// rendered screen (root and every embedded screen) wraps the PV context in a
// ScreenPVScope so `formula://<name>` widget channels evaluate that screen's own
// formulas with its own macros.
//
// Presentation: `renderMode` (edm | carbon) is provided to every widget —
// embedded screens included — through the widget set's RenderModeContext;
// without the prop an enclosing provider (or the 'edm' default) applies.

import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import {
  canopyDefaultFlat,
  isSupportedSchemaVersion,
  SUPPORTED_SCHEMA_VERSIONS,
} from '@slaclab/canopy-screen-ir';
import type { ColorRole, FlatScheme } from '@slaclab/canopy-screen-ir';
import type {
  Geometry,
  MacroValues,
  PropertyValue,
  ScreenJSON,
  WidgetNode,
} from '@slaclab/canopy-screen-ir';
import type { FormulaDeclaration } from '@slaclab/canopy-screen-ir';
import {
  AssetResolverContext,
  CONFIRM_WRITES_PROP,
  asksToConfirm,
  dialogText,
  PVServiceContext,
  RenderModeContext,
  Staging,
  WRITES_INERT_PROP,
  createStagingStore,
  useWriteGate,
  widgetRegistry,
} from '@slaclab/canopy-screen-widgets';
import type {
  RenderMode,
  ResolveAsset,
  StagingStore,
  WriteGateService,
} from '@slaclab/canopy-screen-widgets';
import { isStagingAction, readNodeActions } from '../actions/staged.js';
import { readPVValue } from '../actions/readValue.js';
import type { RuntimeAction } from '../actions/staged.js';
import { isGateBypass } from '../channels.js';
import { childMacros, resolveScreenMacros, substituteMacros, substituteProps } from '../macros.js';
import { applyRuleOutputs } from '../rules/applyRules.js';
import { useWidgetRulesState } from '../rules/useWidgetRules.js';
import { ActionHostContext } from '../actions/ActionHostContext.js';
import { dispatchActions } from '../actions/dispatch.js';
import { usePVLinkState } from '../pv/usePVLinkState.js';
import type { PVLinkState } from '../pv/usePVLinkState.js';
import { combineLinkStates, drawsCue, nodeLinkChannels, ruleLinkState } from './linkState.js';
import {
  DIMMED_OPACITY,
  HOVER_LABEL_LAYER_STYLE,
  HoverLabelLayerContext,
  HoverLayer,
  ShapeHoverLayer,
  hoverLabelContent,
  hoverLabelPlacement,
  nodeHitShape,
  restingOutline,
} from './hover.js';
import type { HoverLevel } from './hover.js';
import { HoverGroupStore, HoverGroupStoreContext, useHoverGroup } from './hoverGroups.js';
import { reportOf, useFormulaChannelReport, vectorInputsText } from './vectorInputs.js';
import { mapIRWidget } from './irMap.js';
import { ScreenPVScope } from './ScreenPVScope.js';
import { resolveRole, resolveRoles } from '../theme/resolveRoles.js';
import { TEXT_ROLE, withDefaultRoles } from '../theme/defaultRoles.js';
import { SchemeContext } from '../theme/schemeContext.js';
import { getMode, subscribe as subscribeMode } from '../theme/modeStore.js';
import { useSchemeStyleSheet } from '../theme/schemeStyleSheet.js';
import { rebaseThroughEmbed, resolveAgainstChain } from './resolveRef.js';
import {
  DeviceMenu,
  DeviceStore,
  DeviceStoreContext,
  InheritedDeviceContext,
  deviceOf,
  linkedOutline,
  useDeviceFocused,
  useDeviceHover,
  useRegisterDeviceChannels,
} from './device.js';
import { actionName, offersMenu } from './actionMenu.js';
import { PopupMenu } from './popupMenu.js';
import type { MenuAnchor } from './popupMenu.js';
import {
  HoverDetailsContext,
  ScreenMenu,
  ScreenMenuStore,
  hoverLabelShows,
  isEditable,
} from './hoverDetails.js';
import { PvMenu, pvMenuChannels } from './pvMenu.js';
import { ComputedMenu, InputsPanel, computedValueOf } from './computedMenu.js';
import type { ComputedValue } from './computedMenu.js';
import type { PvMenuChannel } from './pvMenu.js';
import {
  embedFile,
  embedInstanceKey,
  embedNodeMacros,
  embedOrder,
  isBaseHidden,
  pvRoleOf,
  ruleChannels,
} from './collectPVs.js';

/**
 * Resolves an embedded screen reference. The runtime passes the node's `file`
 * prop already resolved against its declaring document (see `screenPath`).
 */
export type ResolveScreen = (ref: string) => Promise<ScreenJSON>;

export interface ScreenRendererProps {
  screen: ScreenJSON;
  /** Caller macro values; merged over the screen's declared defaults. */
  macros?: Record<string, string>;
  /** Required for `embedded-display` nodes; without it they show an error box. */
  resolveScreen?: ResolveScreen;
  /**
   * Maps asset references (image filenames) to fetchable URLs. Without it
   * filenames are used as-is, so only already-URL references render.
   */
  resolveAsset?: ResolveAsset;
  /** Embedding depth cap (default 8). */
  maxDepth?: number;
  /**
   * Presentation mode for every widget of the screen (alarm presentation,
   * text metrics; see the widget set's RENDER_PROFILES). Default: an
   * enclosing RenderModeContext, else 'edm'.
   */
  renderMode?: RenderMode;
  /**
   * Root-relative path of this document. Embedded refs are resolved against
   * the document that declares them and handed to `resolveScreen` in
   * root-relative form. Omitted, paths come out relative to this document's
   * directory, which is what a top-document-relative resolver expects.
   */
  screenPath?: string;
  /**
   * Flat color scheme that color roles in props resolve against (default:
   * `canopyDefaultFlat`). Read by this top root only; embedded screens
   * inherit it.
   */
  colorScheme?: FlatScheme;
}

interface EmbedContextValue {
  resolveScreen?: ResolveScreen;
  depth: number;
  /** Path of the top document the embed chain is folded from. */
  topScreenPath?: string;
  /** Authored refs of every embedded screen on the path, outermost first. */
  chain: readonly string[];
  /** Resolved paths of every screen on the embedding path (cycle guard). */
  ancestors: readonly string[];
  maxDepth: number;
  /**
   * This screen instance's key (`''` for the top screen): the
   * `expandScreen` / `collectScreenPVs` instance key of the same screen.
   */
  instanceKey: string;
  /**
   * This instance's indexed embeds (`embedOrder`, from base props, so a rule
   * never shifts a key): node -> its index in the child instance key.
   */
  embedIndex: ReadonlyMap<WidgetNode, number>;
}

const NO_EMBEDS: ReadonlyMap<WidgetNode, number> = new Map();

const EmbedContext = createContext<EmbedContextValue>({
  depth: 0,
  chain: [],
  ancestors: [],
  maxDepth: 8,
  instanceKey: '',
  embedIndex: NO_EMBEDS,
});

/** The indexed embeds of one screen instance, keyed by node. */
function embedIndexOf(screen: ScreenJSON, macros: MacroValues): ReadonlyMap<WidgetNode, number> {
  const slots = embedOrder(screen, macros);
  if (slots.length === 0) return NO_EMBEDS;
  return new Map(slots.map((slot) => [slot.node, slot.index]));
}

// ── Small labeled boxes (placeholder / error) ───────────────────────────────

const BOX_BASE: CSSProperties = {
  width: '100%',
  height: '100%',
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 2,
  fontSize: 11,
  textAlign: 'center',
  overflow: 'hidden',
  padding: 4,
  userSelect: 'none',
};

function PlaceholderBox({ title, detail }: { title: string; detail?: string }) {
  return (
    <div
      data-testid="widget-placeholder"
      style={{ ...BOX_BASE, border: '1px dashed #8d8d8d', color: '#8d8d8d' }}
      title={detail ?? title}
    >
      <span>{title}</span>
      {detail && <span style={{ wordBreak: 'break-all' }}>{detail}</span>}
    </div>
  );
}

function ErrorBox({ title, detail }: { title: string; detail?: string }) {
  return (
    <div
      data-testid="widget-error"
      style={{ ...BOX_BASE, border: '1px solid #da1e28', color: '#da1e28' }}
      title={detail ?? title}
    >
      <span>⚠ {title}</span>
      {detail && <span style={{ wordBreak: 'break-all' }}>{detail}</span>}
    </div>
  );
}

// ── Per-widget error boundary ───────────────────────────────────────────────

interface BoundaryProps {
  widgetId: string;
  widgetType: string;
  children: ReactNode;
}

class WidgetErrorBoundary extends Component<BoundaryProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(`widget '${this.props.widgetId}' (${this.props.widgetType}) crashed:`, error);
  }

  render() {
    if (this.state.error) {
      return (
        <ErrorBox title={`${this.props.widgetType} failed`} detail={this.state.error.message} />
      );
    }
    return this.props.children;
  }
}

// ── Widget node rendering ───────────────────────────────────────────────────

interface NodeViewProps {
  node: WidgetNode;
  macros: MacroValues;
  formulas: readonly FormulaDeclaration[] | undefined;
  /** Parent's absolute origin, subtracted to cancel the nesting offset. */
  parentOrigin?: { x: number; y: number };
  /** Widget-id chain from the root (defensive cycle guard for aliased nodes). */
  idChain: readonly string[];
}

// EDM/PyDM mouse semantics: graphics and static text NEVER intercept clicks,
// and container rectangles are hit-transparent outside their children —
// converted screens routinely draw frame/underline graphics OVER buttons
// (document order = z-order), and without this the topmost drawing swallows
// every real click (e.g. tab-selector rows under their decorative underline).
// Interactive wrappers set pointerEvents 'auto' explicitly so they stay
// clickable inside a pointer-transparent container.
const POINTER_TRANSPARENT_TYPES = new Set([
  // drawings + static content (no children, never interactive)
  'rectangle',
  'ellipse',
  'arc',
  'line',
  'polygon',
  'text-label',
  'image-view',
  // containers: the wrapper is transparent, the children re-enable themselves
  'group',
  'frame',
  'group-box',
  'qwidget-container',
  'scroll-area',
  'tabs',
]);

/**
 * The colour of the cue a `partial` / `disconnected` node draws (an inset
 * dashed outline): the scheme's DISCONNECTED role.
 */
const CUE_COLOR: ColorRole = { $role: 'DISCONNECTED', fallback: '#da1e28' };

/**
 * The wrapper attributes of every node: `data-node-id`, `data-instance` (the
 * screen instance's key, `''` for the top screen), on a node with prop
 * channels `data-pv` (the channels as subscribed, space-separated) and, on a
 * machine-bound node only, `data-pv-state`.
 */
function wrapperAttributes(
  nodeId: string,
  instance: string,
  channels: readonly string[],
  pvState: PVLinkState | null
): Record<string, string> {
  const attrs: Record<string, string> = { 'data-node-id': nodeId, 'data-instance': instance };
  if (channels.length > 0) attrs['data-pv'] = channels.join(' ');
  if (pvState !== null) attrs['data-pv-state'] = pvState;
  return attrs;
}

/**
 * Whether an action list holds a write that goes to the machine: a `write_pv`
 * to a machine channel, an `apply_staged` (staged values are machine
 * channels' only), a `restore_values` with a machine channel, or a
 * `queue_plan` (a plan moves the machine).
 */
function hasMachineWrite(actions: readonly RuntimeAction[], macros: MacroValues): boolean {
  return actions.some(
    (a) =>
      a.type === 'apply_staged' ||
      a.type === 'queue_plan' ||
      (a.type === 'write_pv' && !isGateBypass(substituteMacros(a.pvName, macros))) ||
      (a.type === 'restore_values' &&
        a.pvs.some((pv) => !isGateBypass(substituteMacros(pv, macros))))
  );
}

/** The hover of a node whose staging actions have nothing to act on. */
const NOTHING_STAGED = 'nothing staged';
/** The hover of a node whose staging scope a run is writing now. */
const STAGED_BEING_WRITTEN = 'the staged values are being written';

/** The count badge of a node with staging actions: its top right corner. */
const STAGED_COUNT_STYLE: CSSProperties = {
  position: 'absolute',
  top: 2,
  right: 2,
  minWidth: 16,
  height: 16,
  padding: '0 4px',
  boxSizing: 'border-box',
  borderRadius: 8,
  font: '600 11px/16px var(--canopy-font-mono, monospace)',
  textAlign: 'center',
  color: 'var(--cds-text-inverse)',
  background: 'var(--cds-background-inverse)',
  pointerEvents: 'none',
};

/** Re-renders the caller on every change of `store` (never, when null). */
function useStagingChanges(store: StagingStore | null): void {
  const subscribe = useCallback(
    (listener: () => void) => store?.subscribe(listener) ?? NO_SUBSCRIPTION,
    [store]
  );
  const version = useCallback(() => store?.version() ?? 0, [store]);
  useSyncExternalStore(subscribe, version, version);
}

/** The scopes of `actions`' staging actions, each once, macros substituted. */
function stagingScopes(actions: readonly RuntimeAction[], macros: MacroValues): string[] {
  return [
    ...new Set(actions.filter(isStagingAction).map((a) => substituteMacros(a.scope, macros))),
  ];
}

/**
 * The staging store of one screen instance: a new one for each screen
 * document and each set of macro values, answering to the store of the screen
 * embedding it (the one in context) while mounted. Values staged on a screen
 * go when the screen is reloaded, replaced or re-targeted.
 */
function useStagingInstance(screen: ScreenJSON, macros: MacroValues): StagingStore {
  const parent = useContext(Staging);
  const key = JSON.stringify(macros);
  const [held, setHeld] = useState(() => ({
    screen,
    key,
    parent,
    store: createStagingStore(parent),
  }));
  if (held.screen !== screen || held.key !== key || held.parent !== parent) {
    setHeld({ screen, key, parent, store: createStagingStore(parent) });
  }
  const store = held.store;
  useEffect(() => store.link(), [store]);
  return store;
}

const NO_SUBSCRIPTION = () => {};

/**
 * Why the gate does not accept machine writes now, or null while it does —
 * always null with no gate, or a gate that makes no statement.
 */
function useWritesInertReason(gate: WriteGateService | null): string | null {
  const subscribe = useCallback(
    (listener: () => void) => gate?.subscribeWrites?.(listener) ?? NO_SUBSCRIPTION,
    [gate]
  );
  const snapshot = useCallback(() => {
    const writes = gate?.writes?.();
    return writes?.disabled ? (writes.reason ?? '') : null;
  }, [gate]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

function positionStyle(
  geometry: Geometry,
  parentOrigin: { x: number; y: number } | undefined,
  nodeType: string
): CSSProperties {
  return {
    position: 'absolute',
    left: geometry.x - (parentOrigin?.x ?? 0),
    top: geometry.y - (parentOrigin?.y ?? 0),
    width: geometry.width,
    height: geometry.height,
    pointerEvents: POINTER_TRANSPARENT_TYPES.has(nodeType) ? 'none' : 'auto',
  };
}

function renderChildren(
  node: WidgetNode,
  macros: MacroValues,
  formulas: readonly FormulaDeclaration[] | undefined,
  idChain: readonly string[]
): ReactNode[] | undefined {
  if (!node.children || node.children.length === 0) return undefined;
  const origin = { x: node.geometry.x, y: node.geometry.y };
  // IR z-order = array order; DOM order preserves it.
  return node.children.map((child) => (
    <WidgetNodeView
      key={child.id}
      node={child}
      macros={macros}
      formulas={formulas}
      parentOrigin={origin}
      idChain={idChain}
    />
  ));
}

/** Test seam: called with the node on every render of a mounted (not base-hidden) node. */
let widgetRenderProbe: ((node: WidgetNode) => void) | null = null;

/**
 * Installs (or, with `null`, removes) a function every mounted node's view
 * calls on each render. A no-op when unset; render-count tests use it.
 */
export function __setWidgetRenderProbe(fn: ((node: WidgetNode) => void) | null): void {
  widgetRenderProbe = fn;
}

/**
 * A node of the screen. A base-hidden node (`isBaseHidden`, the test
 * `walkMounted` uses) renders nothing and runs none of the mounted view's
 * hooks: no PV subscription, no rule compiled or subscribed, no children.
 */
function WidgetNodeView(props: NodeViewProps) {
  const { node, macros } = props;
  // Memoized so a node whose props and macros are unchanged keeps one props
  // identity.
  const baseProps = useMemo(() => substituteProps(node.props, macros), [node.props, macros]);
  if (isBaseHidden(baseProps)) return null;
  return <MountedNodeView {...props} baseProps={baseProps} />;
}

interface MountedNodeViewProps extends NodeViewProps {
  /** The node's macro-substituted base props. */
  baseProps: Record<string, PropertyValue>;
}

function MountedNodeView({
  node,
  macros,
  formulas,
  parentOrigin,
  idChain,
  baseProps,
}: MountedNodeViewProps) {
  widgetRenderProbe?.(node);
  // Rules compile with the owning screen's macros and patch the node's
  // effective props/geometry/visibility (base < rule; `visible` ANDs).
  const rulesLink = useWidgetRulesState(node.rules, formulas, macros);
  const outputs = rulesLink.outputs;
  // Action wiring inputs; read before the early returns (rules of hooks).
  const embed = useContext(EmbedContext);
  const host = useContext(ActionHostContext);
  const pvService = useContext(PVServiceContext);
  // The screen's write gate (the viewer's, per screen), or null: machine
  // writes of a click's actions then go straight through pvService.
  const gate = useWriteGate();
  // The screen's staged values, for `apply_staged` / `clear_staged`.
  const staging = useContext(Staging);
  const writesInert = useWritesInertReason(gate);
  const [hovered, setHovered] = useState(false);
  // The open menu of a click whose actions are alternatives (actionMenu.tsx).
  const [menuAt, setMenuAt] = useState<MenuAnchor | null>(null);
  const closeMenu = useCallback(() => setMenuAt(null), []);
  // The open right-click menu of the node's channels (pvMenu.tsx).
  const [pvMenu, setPvMenu] = useState<{ at: MenuAnchor; channels: PvMenuChannel[] } | null>(null);
  const closePvMenu = useCallback(() => setPvMenu(null), []);
  // The same for a value the screen computes (computedMenu.tsx), and the
  // window that lists its inputs, which stays after the menu has closed.
  const [computedMenu, setComputedMenu] = useState<{ at: MenuAnchor; value: ComputedValue } | null>(
    null
  );
  const closeComputedMenu = useCallback(() => setComputedMenu(null), []);
  const [inputsOf, setInputsOf] = useState<ComputedValue | null>(null);
  const closeInputs = useCallback(() => setInputsOf(null), []);
  // Device link: an authored `device` makes the node a link target; the
  // node's channels register under it, or under the device of the embedded
  // tile it sits in.
  const inherited = useContext(InheritedDeviceContext);
  const ownDevice = deviceOf(baseProps);
  const linked = useDeviceFocused(ownDevice);
  // Color roles -> CSS strings over the substituted props, with the type's
  // default roles filled in first. Memoized so a node whose props, macros and
  // scheme are unchanged keeps one props identity.
  const flat = useContext(SchemeContext);
  const irProps = useMemo(
    () => resolveRoles(withDefaultRoles(node.type, baseProps), flat),
    [node.type, baseProps, flat]
  );
  // Live-data cue: the link state of the node's machine channels, from base
  // (un-rule-patched) props and the rules' own delivery state.
  const linkChannels = useMemo(
    () => nodeLinkChannels(node, baseProps, formulas, macros),
    [node, baseProps, formulas, macros]
  );
  const propLink = usePVLinkState(linkChannels.propChannels);
  const pvState = combineLinkStates(
    propLink,
    linkChannels.ruleBound ? ruleLinkState(rulesLink) : null
  );
  const deviceRuleChannels = useMemo(
    () => ruleChannels(node.rules, formulas, macros),
    [node.rules, formulas, macros]
  );
  useRegisterDeviceChannels(ownDevice ?? inherited, linkChannels.channels, pvRoleOf(node.type));
  useRegisterDeviceChannels(ownDevice ?? inherited, deviceRuleChannels, 'rule');
  // A formula over many channels that feeds the node, through a rule or a
  // channel: its members summary is the node's hover text.
  const formulaReport = reportOf(rulesLink, useFormulaChannelReport(linkChannels.channels));
  const effective = applyRuleOutputs(irProps, node.geometry, node.rules, outputs);
  const deviceHover = useDeviceHover(ownDevice, effective.visible);
  // Hover groups: the node's part in what the pointer is on, anywhere on the
  // screen (hoverGroups.ts).
  const hoverGroup = useHoverGroup(effective.props, effective.visible);
  const hoverDetails = useContext(HoverDetailsContext);
  // A node carrying a staging action (in its rule-patched props, as its
  // click reads them) follows the store: it is inert while its scopes hold
  // nothing or are being written, and shows how many values they hold.
  const followsStaging =
    staging !== null &&
    Array.isArray(effective.props.actions) &&
    readNodeActions(effective.props).some(isStagingAction);
  useStagingChanges(followsStaging ? staging : null);

  if (idChain.includes(node.id)) {
    console.warn(`widget '${node.id}' appears in its own ancestor chain; skipping (cycle)`);
    return null;
  }
  const chain = [...idChain, node.id];

  if (!effective.visible) {
    // A menu left open would come back with the node.
    if (menuAt !== null) setMenuAt(null);
    if (pvMenu !== null) setPvMenu(null);
    return null;
  }

  const style = positionStyle(effective.geometry, parentOrigin, node.type);
  const attrs = wrapperAttributes(node.id, embed.instanceKey, linkChannels.channels, pvState);

  // Widget actions (reserved `props.actions`, macro-substituted): a click on
  // the positioned wrapper runs them. Clicks from the inner widget bubble up.
  // A list with a machine write is inert while the gate refuses machine
  // writes: no click handler, so nothing in it runs (no navigation, no
  // toast); the reason is its hover and reaches the widget for its button.
  const actions = readNodeActions(effective.props);
  // The values staged in the scopes of the node's staging actions, or null
  // on a node with none. A node whose every action is a staging action can do
  // nothing while that is zero: it is inert, as under a gate that refuses.
  const scopes = stagingScopes(actions, macros);
  const stagedCount =
    scopes.length === 0 ? null : scopes.reduce((n, s) => n + (staging?.count(s) ?? 0), 0);
  if (stagedCount !== null) attrs['data-staged-count'] = String(stagedCount);
  const nothingStaged = stagedCount === 0 && actions.every(isStagingAction);
  // A scope a run is writing takes no second Apply and no Clear.
  const beingWritten = staging !== null && scopes.some((s) => staging.busy(s));
  const inertReason =
    writesInert !== null && hasMachineWrite(actions, macros)
      ? writesInert
      : beingWritten
        ? STAGED_BEING_WRITTEN
        : nothingStaged
          ? NOTHING_STAGED
          : null;
  // The hover says what failed, else the members summary. It does not make
  // the node take the pointer: a shape that takes none shows no hover.
  const { problem, vectorInputs } = formulaReport;
  if (problem !== undefined) {
    attrs['data-formula-problem'] = problem;
    attrs.title = problem;
  } else if (vectorInputs !== undefined) {
    attrs['data-vector-count'] = String(vectorInputs.count);
    attrs['data-vector-missing'] = String(vectorInputs.missing.length + vectorInputs.more);
    attrs.title = vectorInputsText(vectorInputs);
  }
  if (inertReason !== null) {
    attrs['aria-disabled'] = 'true';
    attrs.title = inertReason;
  }
  let onClick: ((e: { clientX: number; clientY: number }) => void) | undefined;
  // A polygon met on its shape (`hitArea: 'shape'`) leaves its box to what
  // lies under it: the widget's own target takes the pointer, and its events
  // reach this wrapper as a box's do. A shape with nothing to click or link
  // takes no pointer at all. A node with hover groups takes the pointer as a
  // node with actions does, clickable or not.
  const grouped = hoverGroup.pointer !== null;
  const takesPointer = actions.length > 0 || ownDevice !== null || grouped;
  const hitShape = takesPointer ? nodeHitShape(node.type, effective.props) : null;
  if ((actions.length > 0 || grouped) && hitShape === null) style.pointerEvents = 'auto';
  // A clickable node: pointer cursor, and a highlight layer while hovered.
  // The link cue outranks the hover outline, which outranks the resting one.
  const clickable = actions.length > 0 && inertReason === null;
  // A node with hover groups is highlighted with its group, wherever the
  // pointer is on it; the node the pointer is on alone shows the label.
  const isHovered = grouped ? hoverGroup.role === 'hovered' : clickable && hovered;
  const hoverLevel: HoverLevel | null =
    isHovered || hoverGroup.role === 'member'
      ? 'strong'
      : hoverGroup.role === 'related'
        ? 'related'
        : null;
  const showHover = hoverLevel !== null;
  if (hoverGroup.role === 'dimmed') attrs['data-canopy-hover-dimmed'] = '';
  const resting = restingOutline(effective.props);
  if (drawsCue(pvState)) {
    // On a no-state fill the cue takes the theme's text colour: the
    // DISCONNECTED role is the fill itself there.
    const cue = rulesLink.noStateColor ? TEXT_ROLE : CUE_COLOR;
    style.outline = `1px dashed ${resolveRole(cue, flat)}`;
    style.outlineOffset = -1;
  } else if (linked && !showHover) {
    Object.assign(style, linkedOutline(flat));
  } else if (resting !== null && !showHover) {
    Object.assign(style, resting);
  }
  let pointerHandlers:
    | {
        onMouseEnter: () => void;
        onMouseLeave: () => void;
        onContextMenu?: (e: MouseEvent<HTMLDivElement>) => void;
      }
    | undefined;
  if (clickable || deviceHover !== null || grouped) {
    pointerHandlers = {
      onMouseEnter: () => {
        if (clickable && !grouped) setHovered(true);
        hoverGroup.pointer?.enter();
        deviceHover?.enter();
      },
      onMouseLeave: () => {
        if (clickable && !grouped) setHovered(false);
        hoverGroup.pointer?.leave();
        deviceHover?.leave();
      },
    };
  }
  // A right click on a node with machine channels opens their menu; on any
  // other node of a device, the device's, where the host can plot. With
  // Shift the browser's own menu opens (a text field's copy and paste).
  if (linkChannels.channels.length > 0) {
    pointerHandlers ??= { onMouseEnter: () => {}, onMouseLeave: () => {} };
    pointerHandlers.onContextMenu = (e) => {
      if (e.shiftKey) return;
      const at = { x: e.clientX, y: e.clientY };
      const channels = pvMenuChannels(node.type, baseProps);
      if (channels.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        setPvMenu({ at, channels });
        return;
      }
      // No machine channel of its own: a value the screen computes from some.
      const value = computedValueOf(node.type, baseProps, formulas, macros);
      if (value === null) return;
      e.preventDefault();
      e.stopPropagation();
      if (value.inputs.length === 1) {
        setPvMenu({
          at,
          channels: [{ name: value.inputs[0]!, label: 'Value', shownAs: value.expression }],
        });
      } else setComputedMenu({ at, value });
    };
  } else if (pointerHandlers !== undefined && deviceHover !== null && host.plotPVs !== undefined) {
    pointerHandlers.onContextMenu = (e) => {
      if (e.shiftKey) return;
      if (!deviceHover.openMenu(e.clientX, e.clientY)) return;
      e.preventDefault();
      e.stopPropagation();
    };
  }
  if (ownDevice !== null && hitShape === null) style.pointerEvents = 'auto';
  if (clickable) style.cursor = 'pointer';
  // `label`: what was clicked, when it is not the node itself (a menu item).
  const run = (chosen: readonly RuntimeAction[], label?: string) => {
    const dialog = dialogText(effective.props, {
      label: label ?? effective.props.label ?? effective.props.text,
      action: 'press',
    });
    void dispatchActions(chosen, {
      ...host,
      macros,
      pvService: pvService ?? {
        put: (pv: string) =>
          console.warn(`[canopy-screen-runtime] no PV service; write to '${pv}' ignored`),
      },
      // What a save_values reads: the instance's channels, local ones included.
      ...(pvService ? { readValue: (pv: string) => readPVValue(pvService, pv) } : {}),
      // Relative display files resolve against the declaring document.
      resolveManifest: (file) =>
        host.resolveManifest(resolveAgainstChain(embed.topScreenPath, embed.chain, file)),
      gate,
      // The node asks for the dialog before its click's machine writes.
      confirm: asksToConfirm(effective.props[CONFIRM_WRITES_PROP]),
      // What the node says in that dialog, and its label for a built title.
      ...(dialog === undefined ? {} : { dialog }),
      staging,
    }).catch((err: unknown) => {
      host.showError(err instanceof Error ? err.message : String(err));
    });
  };
  // Alternatives (props.actionsAsMenu): the click opens a menu, the pick runs.
  const asMenu = clickable && offersMenu(effective.props, actions);
  // A menu stays only while it can run: writes turned off close it.
  if (menuAt !== null && !asMenu) setMenuAt(null);
  if (clickable) {
    onClick = asMenu ? (e) => setMenuAt({ x: e.clientX, y: e.clientY }) : () => run(actions);
  }
  // Carrier props the wrapper applies (parity with the builder's preview).
  const rotation = typeof effective.props.rotation === 'number' ? effective.props.rotation : 0;
  // The highlight is the node's in every case; the label is the host's
  // hover details setting, or the node's own `hoverLabelAlways`.
  const label =
    isHovered && hoverLabelShows(hoverDetails, effective.props)
      ? hoverLabelContent(effective.props)
      : null;
  const hoverLayer = (
    <>
      {hoverLevel !== null && hitShape !== null && (
        <ShapeHoverLayer
          shape={hitShape}
          label={label}
          labelAt={effective.props.hoverLabelAt}
          level={hoverLevel}
          flat={flat}
        />
      )}
      {hoverLevel !== null && hitShape === null && (
        <HoverLayer
          label={label}
          placement={hoverLabelPlacement(effective.props)}
          level={hoverLevel}
          round={grouped && node.type === 'ellipse'}
          flat={flat}
        />
      )}
      {stagedCount !== null && stagedCount > 0 && (
        <span data-testid="canopy-staged-count" style={STAGED_COUNT_STYLE}>
          {stagedCount}
        </span>
      )}
      {pvMenu !== null && (
        <PvMenu
          anchor={pvMenu.at}
          channels={pvMenu.channels}
          host={host}
          deviceChannels={deviceHover?.channels}
          close={closePvMenu}
        />
      )}
      {computedMenu !== null && (
        <ComputedMenu
          anchor={computedMenu.at}
          value={computedMenu.value}
          host={host}
          openInputs={() => setInputsOf(computedMenu.value)}
          close={closeComputedMenu}
        />
      )}
      {inputsOf !== null && <InputsPanel value={inputsOf} host={host} close={closeInputs} />}
      {menuAt !== null && asMenu && (
        <PopupMenu
          anchor={menuAt}
          close={closeMenu}
          items={actions.map((action) => ({
            label: actionName(action, macros),
            run: () => run([action], actionName(action, macros)),
          }))}
        />
      )}
    </>
  );

  const transparency = Math.min(100, Math.max(0, Number(effective.props.opacity ?? 0) || 0));
  if (rotation) style.transform = `rotate(${rotation}deg)`;
  style.opacity = 1 - transparency / 100;
  // A part of the hovered drawing with no highlight steps back.
  if (hoverGroup.role === 'dimmed') style.opacity *= DIMMED_OPACITY;

  // The IR root container: a chrome-less positioned box; children only.
  // The converter carries the EDM screen background on the canvas so the page
  // matches the legacy display's field color instead of the app theme.
  if (node.type === 'absolute-canvas') {
    if (typeof effective.props.backgroundColor === 'string') {
      style.backgroundColor = effective.props.backgroundColor;
    }
    return (
      <div {...attrs} {...pointerHandlers} style={style} onClick={onClick}>
        {renderChildren(node, macros, formulas, chain)}
        {hoverLayer}
      </div>
    );
  }

  if (node.type === 'embedded-display') {
    const embedded = (
      <EmbeddedScreenNode
        node={node}
        authored={embedFile(effective.props, macros)}
        nodeMacros={embedNodeMacros(effective.props)}
        parentMacros={macros}
      />
    );
    return (
      <div {...attrs} {...pointerHandlers} style={style} onClick={onClick}>
        <WidgetErrorBoundary widgetId={node.id} widgetType={node.type}>
          {ownDevice !== null ? (
            <InheritedDeviceContext.Provider value={ownDevice}>
              {embedded}
            </InheritedDeviceContext.Provider>
          ) : (
            embedded
          )}
        </WidgetErrorBoundary>
        {hoverLayer}
      </div>
    );
  }

  const mapped =
    node.type === 'unknown-widget' ? undefined : mapIRWidget(node.type, effective.props);
  const definition = mapped ? widgetRegistry.get(mapped.type) : undefined;

  if (!mapped || !definition) {
    const original =
      typeof effective.props.originalClass === 'string' ? effective.props.originalClass : node.type;
    return (
      <div {...attrs} {...pointerHandlers} style={style} onClick={onClick}>
        <PlaceholderBox title="Unknown widget" detail={original} />
        {hoverLayer}
      </div>
    );
  }

  const WidgetComponent = definition.component;
  let widgetProps = mapped.props;
  if (inertReason !== null) widgetProps = { ...widgetProps, [WRITES_INERT_PROP]: inertReason };
  // A polygon with nothing to click or link draws no pointer target.
  if (node.type === 'polygon' && !takesPointer && widgetProps.hitArea !== undefined) {
    widgetProps = { ...widgetProps, hitArea: undefined };
  }
  const rendered = renderChildren(node, macros, formulas, chain);
  const children =
    ownDevice !== null && rendered !== undefined ? (
      <InheritedDeviceContext.Provider value={ownDevice}>
        {rendered}
      </InheritedDeviceContext.Provider>
    ) : (
      rendered
    );

  return (
    <div {...attrs} {...pointerHandlers} style={style} onClick={onClick}>
      <WidgetErrorBoundary widgetId={node.id} widgetType={node.type}>
        <WidgetComponent
          id={node.id}
          type={mapped.type}
          layout={{
            x: effective.geometry.x,
            y: effective.geometry.y,
            width: effective.geometry.width,
            height: effective.geometry.height,
          }}
          props={widgetProps}
          isSelected={false}
          isEditing={false}
        >
          {children}
        </WidgetComponent>
      </WidgetErrorBoundary>
      {hoverLayer}
    </div>
  );
}

// ── Embedded screens ────────────────────────────────────────────────────────

type EmbedState = { status: 'error'; message: string } | { status: 'ready'; screen: ScreenJSON };

function EmbeddedScreenNode({
  node,
  authored,
  nodeMacros,
  parentMacros,
}: {
  node: WidgetNode;
  /** The `file` prop as `embedFile` substitutes it (shared with `expandScreen`). */
  authored: string | undefined;
  nodeMacros: Record<string, string> | undefined;
  parentMacros: MacroValues;
}) {
  const embed = useContext(EmbedContext);
  const { resolveScreen, depth, ancestors, maxDepth, topScreenPath, chain } = embed;
  // The key comes from the base props' embed order; a rule that retargets
  // `file` renders the retargeted screen under the same key. An embed whose
  // base `file` is empty takes no index (`expandScreen` never expands it).
  const index = embed.embedIndex.get(node);
  const instanceKey =
    index === undefined
      ? `${embed.instanceKey}/-:${node.id}`
      : embedInstanceKey(embed.instanceKey, index, node.id);
  // Resolve against the declaring document, not the top one.
  const ref =
    authored !== undefined ? resolveAgainstChain(topScreenPath, chain, authored) : undefined;
  // Resolution state is tagged with the ref it belongs to; a ref change
  // makes it stale, so "loading" is derived rather than reset in the effect.
  const [resolved, setResolved] = useState<{ ref: string; state: EmbedState } | null>(null);

  const cycle = ref !== undefined && ancestors.includes(ref);
  const blocked = !ref || !resolveScreen || cycle || depth >= maxDepth;

  useEffect(() => {
    if (blocked || !ref || !resolveScreen) return;
    let cancelled = false;
    resolveScreen(ref).then(
      (screen) => {
        if (!cancelled) setResolved({ ref, state: { status: 'ready', screen } });
      },
      (err: unknown) => {
        if (!cancelled)
          setResolved({
            ref,
            state: { status: 'error', message: err instanceof Error ? err.message : String(err) },
          });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [ref, resolveScreen, blocked]);

  if (!ref) return <ErrorBox title="Embedded screen" detail="missing 'file' reference" />;
  if (!resolveScreen)
    return <ErrorBox title="Embedded screen" detail="no resolveScreen provided" />;
  if (cycle) return <ErrorBox title="Embedded screen cycle" detail={ref} />;
  if (depth >= maxDepth)
    return <ErrorBox title="Embedding too deep" detail={`depth limit ${maxDepth} at ${ref}`} />;

  const state = resolved && resolved.ref === ref ? resolved.state : null;
  if (state === null) return <div data-testid="embed-loading" />;
  if (state.status === 'error')
    return <ErrorBox title={`Failed to load ${ref}`} detail={state.message} />;

  const child = state.screen;
  if (!isSupportedSchemaVersion(child.schemaVersion)) {
    return (
      <ErrorBox
        title="Schema version mismatch"
        detail={`${ref} declares ${String(child.schemaVersion)}, runtime speaks ${SUPPORTED_SCHEMA_VERSIONS.join(', ')}`}
      />
    );
  }

  return (
    <EmbeddedScreenView
      screen={child}
      screenRef={ref}
      instanceKey={instanceKey}
      authoredRef={authored ?? ref}
      nodeMacros={nodeMacros}
      parentMacros={parentMacros}
      embed={embed}
    />
  );
}

function EmbeddedScreenView({
  screen,
  screenRef,
  instanceKey,
  authoredRef,
  nodeMacros,
  parentMacros,
  embed,
}: {
  screen: ScreenJSON;
  screenRef: string;
  instanceKey: string;
  authoredRef: string;
  nodeMacros: Record<string, string> | undefined;
  parentMacros: MacroValues;
  embed: EmbedContextValue;
}) {
  // Parent macros ⊕ node overrides (values resolved against the parent),
  // with the child's own declared defaults as the weakest layer. Memoized on
  // the serialized node macros — the props bag is re-built by the parent's
  // render, but rule subscriptions downstream need a stable identity.
  const nodeMacrosKey = JSON.stringify(nodeMacros ?? null);
  const macros = useMemo(
    () => resolveScreenMacros(screen, childMacros(parentMacros, nodeMacros)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nodeMacrosKey stands in for nodeMacros
    [screen, parentMacros, nodeMacrosKey]
  );
  const childEmbed = useMemo<EmbedContextValue>(
    () => ({
      resolveScreen: embed.resolveScreen,
      depth: embed.depth + 1,
      topScreenPath: embed.topScreenPath,
      chain: [...embed.chain, authoredRef],
      ancestors: [...embed.ancestors, screenRef],
      maxDepth: embed.maxDepth,
      instanceKey,
      embedIndex: embedIndexOf(screen, macros),
    }),
    [embed, screenRef, authoredRef, instanceKey, screen, macros]
  );
  // Asset refs inside this document are relative to it: fold only this
  // embed's own link and hand the result to the parent's resolver, so nested
  // embeds compose link by link up to the top-level resolver.
  const parentResolve = useContext(AssetResolverContext);
  const resolveAsset = useMemo<ResolveAsset>(
    () => (ref) => parentResolve(rebaseThroughEmbed(authoredRef, ref)),
    [parentResolve, authoredRef]
  );

  // This instance's own staged values, answering to the embedding screen's.
  const stagingStore = useStagingInstance(screen, macros);

  return (
    <AssetResolverContext.Provider value={resolveAsset}>
      <EmbedContext.Provider value={childEmbed}>
        <Staging.Provider value={stagingStore}>
          <div
            data-testid="embedded-screen"
            data-screen-id={screen.id}
            style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}
          >
            <ScreenPVScope formulas={screen.formulas} macros={macros}>
              <WidgetNodeView
                node={screen.root}
                macros={macros}
                formulas={screen.formulas}
                idChain={[]}
              />
            </ScreenPVScope>
          </div>
        </Staging.Provider>
      </EmbedContext.Provider>
    </AssetResolverContext.Provider>
  );
}

// ── Top-level renderer ──────────────────────────────────────────────────────

/**
 * Render a Screen IR document.
 *
 * Macro semantics: the screen's declared defaults, overridden by the caller's
 * `macros`, substituted across ALL string props (`${NAME}` and legacy
 * `$(NAME)`); embedded screens receive the parent's effective macros plus the
 * embedding node's overrides. Unresolved macros stay visible verbatim.
 */
export function ScreenRenderer({
  screen,
  macros,
  resolveScreen,
  resolveAsset,
  maxDepth = 8,
  screenPath,
  colorScheme = canopyDefaultFlat,
  renderMode,
}: ScreenRendererProps) {
  const inheritedMode = useContext(RenderModeContext);
  const mode = renderMode ?? inheritedMode;
  const effectiveMacros = useMemo(() => resolveScreenMacros(screen, macros), [screen, macros]);
  const embed = useMemo<EmbedContextValue>(
    () => ({
      resolveScreen,
      depth: 0,
      topScreenPath: screenPath,
      chain: [],
      // The top document is on the path too, so a screen embedding itself is a cycle.
      ancestors: screenPath ? [resolveAgainstChain(undefined, [], screenPath)] : [],
      maxDepth,
      instanceKey: '',
      embedIndex: embedIndexOf(screen, effectiveMacros),
    }),
    [resolveScreen, maxDepth, screenPath, screen, effectiveMacros]
  );

  // The scheme's stylesheet, scoped to this root by data-scheme; the mode is
  // mirrored onto data-theme imperatively, so a mode flip renders nothing.
  useSchemeStyleSheet(colorScheme);
  // One device store, one hover-group store and one screen menu per screen
  // document: a screen opened in place of this one starts with no focus, menu
  // or hover left over.
  const [devices, setDevices] = useState(() => ({
    screen,
    store: new DeviceStore(),
    hoverGroups: new HoverGroupStore(),
    menu: new ScreenMenuStore(),
  }));
  if (devices.screen !== screen) {
    setDevices({
      screen,
      store: new DeviceStore(),
      hoverGroups: new HoverGroupStore(),
      menu: new ScreenMenuStore(),
    });
  }
  // A right click no node's menu took opens the screen's own, where the host
  // offers the hover details switch. A menu drawn over the screen is not the
  // screen, and with Shift, or in a field, the browser's own menu opens.
  const offersSwitch = useContext(HoverDetailsContext).setShown !== undefined;
  const screenMenu = devices.menu;
  const onContextMenu = useMemo(
    () =>
      offersSwitch
        ? (e: MouseEvent<HTMLDivElement>) => {
            if (e.shiftKey || isEditable(e.target)) return;
            if (!e.currentTarget.contains(e.target as Node)) return;
            e.preventDefault();
            screenMenu.open({ x: e.clientX, y: e.clientY });
          }
        : undefined,
    [offersSwitch, screenMenu]
  );
  const deviceStore = devices.store;
  const stagingStore = useStagingInstance(screen, effectiveMacros);
  const host = useContext(ActionHostContext);
  const rootRef = useRef<HTMLDivElement>(null);
  // The layer every hover label of the screen is drawn in, above its nodes.
  const [labelLayer, setLabelLayer] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const apply = () => {
      const theme = getMode();
      el.dataset.theme = theme;
      el.style.colorScheme = theme;
    };
    apply();
    return subscribeMode(apply);
  }, []);

  const tree = (
    <RenderModeContext.Provider value={mode}>
      <SchemeContext.Provider value={colorScheme}>
        <EmbedContext.Provider value={embed}>
          <DeviceStoreContext.Provider value={deviceStore}>
            <HoverGroupStoreContext.Provider value={devices.hoverGroups}>
              <Staging.Provider value={stagingStore}>
                <div
                  ref={rootRef}
                  className="canopy-screen"
                  data-testid="screen-root"
                  data-screen-id={screen.id}
                  data-scheme={colorScheme.meta.flatHash}
                  data-render-mode={mode}
                  onContextMenu={onContextMenu}
                  style={{
                    position: 'relative',
                    width: screen.metadata.size.width,
                    height: screen.metadata.size.height,
                    overflow: 'hidden',
                  }}
                >
                  <ScreenPVScope formulas={screen.formulas} macros={effectiveMacros}>
                    <HoverLabelLayerContext.Provider value={labelLayer}>
                      <WidgetNodeView
                        node={screen.root}
                        macros={effectiveMacros}
                        formulas={screen.formulas}
                        idChain={[]}
                      />
                    </HoverLabelLayerContext.Provider>
                    <div
                      ref={setLabelLayer}
                      data-canopy-hover-labels=""
                      style={HOVER_LABEL_LAYER_STYLE}
                    />
                    {host.plotPVs !== undefined && <DeviceMenu plotPVs={host.plotPVs} />}
                    <ScreenMenu store={screenMenu} />
                  </ScreenPVScope>
                </div>
              </Staging.Provider>
            </HoverGroupStoreContext.Provider>
          </DeviceStoreContext.Provider>
        </EmbedContext.Provider>
      </SchemeContext.Provider>
    </RenderModeContext.Provider>
  );

  // Without a resolver the context's identity default applies.
  if (!resolveAsset) return tree;
  return <AssetResolverContext.Provider value={resolveAsset}>{tree}</AssetResolverContext.Provider>;
}
