import {
  ATTRIBUTION_FOOTER_CLASS,
  ATTRIBUTION_TEXT,
  OUTSIDE_TURKU_COVERAGE_CLASS,
  OUTSIDE_TURKU_COVERAGE_TEXT,
  SIGN_PANEL_CONTENT_CLASS,
  SIGN_PANEL_TAB_LABEL,
  SIGN_VISIBILITY_CLASS,
  SIGN_VISIBILITY_LABEL_TEXT,
  SIGN_VISIBILITY_TOGGLE_CLASS,
} from "../constants";
import type { BoundingBox } from "../data/bounding-box";
import type { TrafficSign } from "../data/traffic-sign";
import { filterSignsForDisplay, type SignFilterKey } from "../data/sign-categories";
import { buildSpatialIndex, type SpatialIndex } from "../data/spatial-index";
import { overlapsTurkuCoverage } from "../data/turku-coverage";
import {
  DEFAULT_SIGN_PANEL_SETTINGS,
  normalizeSignExclusions,
  type SettingsRepository,
  type SignPanelSettings,
} from "../settings/settings-repository";
import type { SignSelection } from "../sign-selection";
import { openSignCategoryFilter, type SignCategoryFilter } from "./category-filter";
import { openSignExclusionList, type SignExclusionList } from "./sign-exclusion-list";
import { openSignList, type SignList } from "./sign-list";
import { ensureSignPanelStyles } from "./styles";

export interface SignPanelTabHost {
  registerScriptTab(): Promise<{ tabLabel: HTMLElement; tabPane: HTMLElement }>;
}

export interface SignPanelTabDeps {
  /**
   * The three SDK surfaces the panel touches: its own tab, the map-move event
   * that re-checks coverage, and the viewport bounds.
   */
  sdk: {
    Sidebar: SignPanelTabHost;
    Events: {
      /** Re-checks coverage when the user finishes moving the map. */
      on(args: { eventName: "wme-map-move-end"; eventHandler: () => void }): unknown;
    };
    Map: {
      getMapExtent(): Promise<number[]>;
      setMapCenter(args: { lonLat: { lon: number; lat: number } }): Promise<void>;
    };
  };
  /** The WME page document (userscript sandboxes run in an isolated world — pass the page's). */
  document: Document;
  settingsRepository: SettingsRepository;
  /** The Visual Overlay state driven by Sign Panel controls (spec §4.5). */
  layer: {
    setVisible(visible: boolean): Promise<void>;
    setCategoryFilter(categoryFilter: readonly SignFilterKey[] | null): Promise<void>;
    setExcludedSignCodes(excludedSignCodes: readonly string[]): Promise<void>;
  };
  /** The selected Traffic Sign shared with the Visual Overlay. */
  selection: SignSelection;
}

export interface SignPanelTab {
  /**
   * WME state (layers, flags) does not survive reload/logout: re-apply the
   * persisted visibility and Sign Category/Subcategory filters after every wme-ready.
   * Registers the tab on the first ready, re-reads coverage, and keeps coverage
   * current on map moves. Idempotent: extra calls neither re-register nor
   * duplicate controls or the permanent attribution footer.
   */
  refresh(): Promise<void>;
  /**
   * Applies the active dataset's spatial index to the viewport-driven list
   * (spec §4.5, AC-20). The dataset source calls this whenever its index
   * swaps, including the background revalidation that resolves after a ready.
   */
  applySignIndex(index: SpatialIndex): Promise<void>;
}

/** The tab's own controls, created once per registered pane. */
interface SignPanelControls {
  /** The pane holding the controls; WME can replace it between readies. */
  pane: HTMLElement;
  tabLabel: HTMLElement;
  toggle: HTMLInputElement;
  notice: HTMLElement;
  categoryFilter: SignCategoryFilter;
  exclusions: SignExclusionList;
  list: SignList;
}

export async function openSignPanelTab(deps: SignPanelTabDeps): Promise<SignPanelTab> {
  let controls: SignPanelControls | null = null;
  let subscribedToMapMoves = false;
  let invalidViewportWarned = false;
  let currentSettings: SignPanelSettings = DEFAULT_SIGN_PANEL_SETTINGS;
  let settingsWriteQueue: Promise<void> = Promise.resolve();
  let activeIndex: SpatialIndex = buildSpatialIndex([]);

  deps.selection.subscribe((change) => {
    // A marker click is the one selection change that pulls the user into the
    // script's tab. Row clicks happen there already; dataset reconciliation and
    // viewport clears must not move the sidebar.
    if (change.source !== "marker" || change.sign === null) return;
    attachedControls()?.tabLabel.click();
  });

  return { refresh, applySignIndex };

  async function refresh(): Promise<void> {
    // Spec order (§4.1): register the sidebar tab on wme-ready, then re-apply
    // persisted state. If WME re-rendered the pane, registerScriptTab throws
    // InvalidStateError for this scriptId — bootstrap surfaces it.
    const tabControls = await ensureControls();
    ensureAttributionFooter(deps.document, tabControls.pane);

    currentSettings = await deps.settingsRepository.load();
    await applyFlag(tabControls, currentSettings.showSigns);
    await applyCategoryFilter(tabControls, currentSettings.categoryFilter);
    await applyExcludedSignCodes(tabControls, currentSettings.excludedSignCodes);
    await applyCoverage(tabControls);
    await applySignList(tabControls);
  }

  async function applySignIndex(index: SpatialIndex): Promise<void> {
    activeIndex = index;
    await withAttachedControls(applySignList);
  }

  /** Registers the tab on the first ready, and again whenever WME replaces its pane. */
  async function ensureControls(): Promise<SignPanelControls> {
    const paneDetached = controls !== null && !deps.document.contains(controls.pane);
    if (controls === null || paneDetached) {
      // The replaced pane's list must stop following the shared selection;
      // otherwise it keeps rendering into a document nobody is looking at.
      if (controls !== null) controls.list.close();
      ensureSignPanelStyles(deps.document);
      const registeredTab = await deps.sdk.Sidebar.registerScriptTab();
      registeredTab.tabLabel.textContent = SIGN_PANEL_TAB_LABEL;
      controls = buildControls(
        deps.document,
        registeredTab.tabLabel,
        registeredTab.tabPane,
        deps.selection,
        persistVisibility,
        persistCategoryFilter,
        persistExclusions,
        excludeSign,
        centerMapOnSign,
      );
    }
    if (!subscribedToMapMoves) {
      // One subscription for the page's life: coverage follows the viewport, and
      // so does the sign list — both re-filter off the finished map move, with
      // zero requests and no debounce (spec §4.5, AC-20).
      deps.sdk.Events.on({ eventName: "wme-map-move-end", eventHandler: onMapMoved });
      subscribedToMapMoves = true;
    }
    return controls;
  }

  function onMapMoved(): void {
    // A pane WME replaced is rebuilt by the next ready; updating a detached one
    // would only write into a document nobody is looking at.
    void withAttachedControls(async (panelControls) => {
      await applyCoverage(panelControls);
      await applySignList(panelControls);
    }).catch((error: unknown) => {
      console.error("[turku-signs] Failed to update the Sign Panel after map move", error);
    });
  }

  function centerMapOnSign(sign: TrafficSign): void {
    const [longitude, latitude] = sign.coordinates;
    void deps.sdk.Map.setMapCenter({ lonLat: { lon: longitude, lat: latitude } }).catch(
      (error: unknown) => {
        console.error("[turku-signs] Failed to center the map on the selected Traffic Sign", error);
      },
    );
  }

  /** The current pane, but only while WME has left it attached. */
  function attachedControls(): SignPanelControls | null {
    const panelControls = controls;
    return panelControls !== null && deps.document.contains(panelControls.pane)
      ? panelControls
      : null;
  }

  /** Runs an update only while WME's current tab pane remains attached. */
  async function withAttachedControls(
    update: (panelControls: SignPanelControls) => void | Promise<void>,
  ): Promise<void> {
    const panelControls = attachedControls();
    if (panelControls !== null) await update(panelControls);
  }

  /**
   * The persisted flag, as the user last left it. Applied on every ready, and
   * on every click — never on coverage changes: while the toggle is disabled
   * the flag cannot change, so re-reading storage per map move would only
   * widen the window in which a click's save could be clobbered.
   */
  async function applyFlag(panelControls: SignPanelControls, visible: boolean): Promise<void> {
    panelControls.toggle.checked = visible;
    await deps.layer.setVisible(visible);
  }

  async function applyCategoryFilter(
    panelControls: SignPanelControls,
    categoryFilter: readonly SignFilterKey[] | null,
  ): Promise<void> {
    panelControls.categoryFilter.setSelected(categoryFilter);
    await deps.layer.setCategoryFilter(categoryFilter);
  }

  async function applyExcludedSignCodes(
    panelControls: SignPanelControls,
    excludedSignCodes: readonly string[],
  ): Promise<void> {
    panelControls.exclusions.setExcluded(excludedSignCodes);
    await deps.layer.setExcludedSignCodes(excludedSignCodes);
  }

  /**
   * Coverage decides the panel's controls and nothing else: the toggle's
   * enabled state and the notice. It never touches the layer or its markers
   * (spec §4.5, AC-17) — see the render site in bootstrap for why that is
   * enough.
   */
  async function applyCoverage(panelControls: SignPanelControls): Promise<void> {
    const covered = await isCovered();
    panelControls.toggle.disabled = !covered;
    panelControls.notice.hidden = covered;
  }

  /**
   * The viewport-driven list: exactly the signs inside the current viewport,
   * counted in the header (spec §4.5, AC-20). The query runs against the
   * active in-memory spatial index, so a re-filter costs no request and is
   * never debounced — the viewport is the only spatial input. The same
   * code-based tree selection filters the list and the Visual Overlay.
   */
  async function applySignList(panelControls: SignPanelControls): Promise<void> {
    const viewport = await viewportOrNull();
    // An unusable viewport was already warned about, once, by the coverage read
    // on the same event. Clear stale rows and the selection rather than
    // claiming either belongs to the current viewport.
    if (viewport === null) {
      panelControls.list.markUnavailable();
      deps.selection.clear();
      return;
    }
    const display = filterSignsForDisplay(
      activeIndex.query(viewport),
      currentSettings.categoryFilter,
      currentSettings.excludedSignCodes,
    );
    panelControls.list.render(display.visible, display.excludedCount);
  }

  /**
   * Whether the viewport overlaps the Turku coverage extent. Bounds the SDK
   * cannot hand back as four finite numbers count as covered: every sign in
   * the registry lies inside the coverage extent, so the worst a broken read can do is
   * show an enabled toggle, while counting it as uncovered would park the
   * panel behind a notice the user cannot act on. Warned once per page load.
   */
  async function isCovered(): Promise<boolean> {
    const viewport = await viewportOrNull();
    return viewport === null ? true : overlapsTurkuCoverage(viewport);
  }

  /** The viewport as a Bounding Box, or null when the SDK's bounds are unusable. */
  async function viewportOrNull(): Promise<BoundingBox | null> {
    const [left, bottom, right, top] = await deps.sdk.Map.getMapExtent();
    if (
      isFiniteCoordinate(left) &&
      isFiniteCoordinate(bottom) &&
      isFiniteCoordinate(right) &&
      isFiniteCoordinate(top)
    ) {
      return [left, bottom, right, top];
    }
    if (!invalidViewportWarned) {
      invalidViewportWarned = true;
      console.warn(
        "[turku-signs] Map viewport bounds are not four finite coordinates — treating the map as covered by Turku.",
      );
    }
    return null;
  }

  /** Queues whole-settings writes so rapid control changes cannot overwrite each other. */
  function saveSettings(settings: SignPanelSettings): Promise<void> {
    const snapshot: SignPanelSettings = {
      ...settings,
      categoryFilter: settings.categoryFilter === null ? null : [...settings.categoryFilter],
      excludedSignCodes: [...settings.excludedSignCodes],
    };
    settingsWriteQueue = settingsWriteQueue
      .catch(() => undefined)
      .then(() => deps.settingsRepository.save(snapshot));
    return settingsWriteQueue;
  }

  /** Persists the visibility flag while preserving current category selection. */
  function persistVisibility(visible: boolean): Promise<void> {
    currentSettings = { ...currentSettings, showSigns: visible };
    return saveSettings(currentSettings).then(() => deps.layer.setVisible(visible));
  }

  /** Applies category selection immediately, then persists it with visibility state. */
  function persistCategoryFilter(categoryFilter: readonly SignFilterKey[] | null): void {
    currentSettings = { ...currentSettings, categoryFilter };
    void deps.layer.setCategoryFilter(categoryFilter).catch((error: unknown) => {
      console.error("[turku-signs] Failed to apply Sign Category filter", error);
    });
    void withAttachedControls(applySignList).catch((error: unknown) => {
      console.error("[turku-signs] Failed to update the Sign Panel list", error);
    });
    void saveSettings(currentSettings).catch((error: unknown) => {
      console.error("[turku-signs] Failed to persist Sign Category filter", error);
    });
  }

  /** Persists the Sign Exclusion List and applies it to the overlay and the list. */
  function persistExclusions(excludedSignCodes: readonly string[]): void {
    currentSettings = { ...currentSettings, excludedSignCodes };
    void deps.layer.setExcludedSignCodes(excludedSignCodes).catch((error: unknown) => {
      console.error("[turku-signs] Failed to apply Sign Exclusions", error);
    });
    void withAttachedControls(applySignList).catch((error: unknown) => {
      console.error("[turku-signs] Failed to update the Sign Panel list", error);
    });
    void saveSettings(currentSettings).catch((error: unknown) => {
      console.error("[turku-signs] Failed to persist Sign Exclusions", error);
    });
  }

  /**
   * Excludes the selected sign's exact code from both views, then clears the
   * selection and leaves focus on the new entry's Remove control, where the
   * pressed button used to be.
   */
  function excludeSign(sign: TrafficSign): void {
    const excludedSignCodes = normalizeSignExclusions([
      ...currentSettings.excludedSignCodes,
      sign.signCode,
    ]);
    persistExclusions(excludedSignCodes);
    deps.selection.clear();
    const panelControls = attachedControls();
    panelControls?.exclusions.setExcluded(excludedSignCodes);
    panelControls?.exclusions.focusEntry(sign.signCode);
  }
}

function isFiniteCoordinate(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function buildControls(
  document: Document,
  tabLabel: HTMLElement,
  pane: HTMLElement,
  selection: SignSelection,
  onVisibilityChange: (visible: boolean) => Promise<void>,
  onCategoryFilterChange: (categoryFilter: readonly SignFilterKey[] | null) => void,
  onExcludedChange: (excludedSignCodes: readonly string[]) => void,
  onExcludeSign: (sign: TrafficSign) => void,
  onRowActivate: (sign: TrafficSign) => void,
): SignPanelControls {
  const content = document.createElement("div");
  content.className = SIGN_PANEL_CONTENT_CLASS;

  const categoryFilter = openSignCategoryFilter(document, onCategoryFilterChange);
  const exclusions = openSignExclusionList(document, onExcludedChange);

  const container = document.createElement("div");
  container.className = SIGN_VISIBILITY_CLASS;

  const label = document.createElement("label");
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.className = SIGN_VISIBILITY_TOGGLE_CLASS;
  label.append(toggle, document.createTextNode(SIGN_VISIBILITY_LABEL_TEXT));

  const notice = document.createElement("p");
  notice.className = OUTSIDE_TURKU_COVERAGE_CLASS;
  notice.textContent = OUTSIDE_TURKU_COVERAGE_TEXT;
  notice.hidden = true;

  container.append(label, notice);
  content.append(categoryFilter.element, exclusions.element, container);

  // Below the visibility block, above the permanent footer (which refresh()
  // appends last): the list is the tab's main content, not a control of its own.
  const list = openSignList(document, content, selection, onRowActivate, onExcludeSign);
  pane.append(content);

  toggle.addEventListener("change", () => {
    void onVisibilityChange(toggle.checked).catch((error: unknown) => {
      console.error("[turku-signs] Failed to persist the visibility flag", error);
    });
  });

  return { pane, tabLabel, toggle, notice, categoryFilter, exclusions, list };
}

/**
 * The CC BY 4.0 attribution footer is permanent and non-dismissible: it holds
 * no interactive control, and refresh() re-creates it whenever the tab pane
 * is (re-)registered after a wme-ready.
 */
function ensureAttributionFooter(document: Document, pane: HTMLElement): void {
  const existing = pane.querySelector<HTMLElement>(`.${ATTRIBUTION_FOOTER_CLASS}`);
  if (existing) {
    existing.textContent = ATTRIBUTION_TEXT;
    return;
  }
  const footer = document.createElement("footer");
  footer.className = ATTRIBUTION_FOOTER_CLASS;
  footer.textContent = ATTRIBUTION_TEXT;
  pane.appendChild(footer);
}
