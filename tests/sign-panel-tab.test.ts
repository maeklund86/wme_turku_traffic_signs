import { describe, expect, it, vi } from "vite-plus/test";

import { openSignPanelTab } from "../src/sign-panel/tab";
import {
  SIGN_CATEGORY_LABEL_CLASS,
  SIGN_PANEL_CONTENT_CLASS,
  SIGN_ROW_CATEGORY_CLASS,
  SIGN_ROW_CODE_CLASS,
  SIGN_ROW_DISCLOSURE_CLASS,
  SIGN_ROW_ICON_CLASS,
  SIGN_ROW_NAME_CLASS,
  SIGN_ROW_NOTES_FULL_CLASS,
  SIGN_ROW_CLASS,
  SIGN_VISIBILITY_TOGGLE_CLASS,
} from "../src/constants";
import { buildSpatialIndex } from "../src/data/spatial-index";
import type { TrafficSign } from "../src/data/traffic-sign";
import { openSignSelection } from "../src/sign-selection";
import { officialSignIconUrl } from "../src/visual-overlay/sign-icon";
import { SIGN_PLATE_HEIGHT, SIGN_PLATE_WIDTH } from "../src/visual-overlay/marker-graphics";
import { SettingsRepository } from "../src/settings/settings-repository";
import { createMemoryStore } from "../src/storage/memory-store";
import { createFakeWmeSdk } from "./support/fake-wme-sdk";
import {
  buttonNamed,
  checkboxNamed,
  fullNotesOf,
  listHeaderOf,
  noticeOf,
  paneOf,
  rowDetailsOf,
  rowsOf,
  setCheckbox,
  toggleCheckbox,
  toggleOf,
} from "./support/sign-panel-pane";
import { silenceConsole } from "./support/silence-console";
import { sign } from "./support/turku-sign";

/** A viewport around central Turku: inside the coverage extent. */
const INSIDE_TURKU = [22.2, 60.4, 22.3, 60.5];
/** A viewport west of Turku that misses the coverage extent entirely. */
const OUTSIDE_TURKU = [21.5, 60.0, 22.0, 60.2];

/** Stands in for the Visual Overlay; the panel drives visibility and the filter. */
function createFakeLayer() {
  const setVisible = vi.fn(async (_visible: boolean): Promise<void> => undefined);
  const setCategoryFilter = vi.fn(
    async (_categoryFilter: readonly string[] | null): Promise<void> => undefined,
  );
  const setExcludedSignCodes = vi.fn(
    async (_excludedSignCodes: readonly string[]): Promise<void> => undefined,
  );
  return {
    setVisible,
    setCategoryFilter,
    setExcludedSignCodes,
    layer: { setVisible, setCategoryFilter, setExcludedSignCodes },
  };
}

async function openTab(
  options: {
    covered?: boolean;
    repository?: SettingsRepository;
    /** The active dataset's signs, indexed as the dataset source indexes them. */
    signs?: readonly TrafficSign[];
  } = {},
) {
  const fake = createFakeWmeSdk();
  fake.map.getMapExtent.mockResolvedValue(options.covered === false ? OUTSIDE_TURKU : INSIDE_TURKU);
  const repository = options.repository ?? new SettingsRepository(createMemoryStore());
  const layer = createFakeLayer();
  const selection = openSignSelection();
  const tab = await openSignPanelTab({
    sdk: fake.sdk,
    document: globalThis.document,
    settingsRepository: repository,
    layer: layer.layer,
    selection,
  });
  // The source can publish before the first ready; hand the index in first so
  // the first refresh renders it. Production publishes after refresh().
  await tab.applySignIndex(buildSpatialIndex(options.signs ?? []));
  return { fake, registerScriptTab: fake.registerScriptTab, repository, layer, selection, tab };
}

describe("Sign Panel tab shell", () => {
  it("does not call into WME before the first wme-ready", async () => {
    const fake = createFakeWmeSdk();
    const layer = createFakeLayer();

    await openSignPanelTab({
      sdk: fake.sdk,
      document: globalThis.document,
      settingsRepository: new SettingsRepository(createMemoryStore()),
      layer: layer.layer,
      selection: openSignSelection(),
    });

    expect(fake.registerScriptTab).not.toHaveBeenCalled();
    expect(fake.events.on).not.toHaveBeenCalled();
  });

  it("waits for async map bounds before disabling controls outside Turku", async () => {
    const { fake, registerScriptTab, tab } = await openTab({ covered: false });
    fake.map.getMapExtent.mockResolvedValue(OUTSIDE_TURKU);

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    expect(toggleOf(pane).disabled).toBe(true);
    expect(noticeOf(pane).hidden).toBe(false);
  });

  it("registers the script tab, its checkbox and the attribution footer on ready", async () => {
    const { registerScriptTab, tab } = await openTab();

    await tab.refresh();

    expect(registerScriptTab).toHaveBeenCalledTimes(1);
    const { tabLabel } = await registerScriptTab.mock.results[0]!.value;
    expect(tabLabel.textContent).toBe("Sign Panel");
    const pane = await paneOf(registerScriptTab);
    const toggle = toggleOf(pane);
    expect(toggle.type).toBe("checkbox");
    expect(toggle.checked).toBe(true);
    expect(toggle.closest("label")?.textContent).toBe("Show traffic signs");
    // The footer stays below the controls, permanent and last.
    expect(pane.lastElementChild?.textContent).toBe("Traffic sign data © City of Turku, CC BY 4.0");
  });

  it("has no control inside the permanent footer (nothing can dismiss it)", async () => {
    const { registerScriptTab, tab } = await openTab({ signs: [sign("1", 22.25, 60.45)] });

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    // Category chips and rows are controls above the inert, permanent footer.
    const footer = pane.querySelector("footer");
    expect(footer?.textContent).toBe("Traffic sign data © City of Turku, CC BY 4.0");
    expect(footer?.querySelector("button, a, select, textarea, [role='button']")).toBeNull();
    expect(pane.lastElementChild).toBe(footer);
    expect(pane.querySelectorAll("a, select, textarea, [role='button']")).toHaveLength(0);
    // The only input the tab owns is the visibility checkbox; list rows are
    // disclosure buttons, never inputs.
    expect(pane.querySelectorAll(`.${SIGN_VISIBILITY_TOGGLE_CLASS}`)).toHaveLength(1);
    expect(checkboxNamed(pane, "Warning signs").type).toBe("checkbox");
  });

  it("does not duplicate the controls or the footer when state is re-applied on a later ready", async () => {
    const { registerScriptTab, layer, tab } = await openTab();

    await tab.refresh();
    await tab.refresh();

    expect(registerScriptTab).toHaveBeenCalledTimes(1);
    const pane = await paneOf(registerScriptTab);
    expect(pane.querySelectorAll(`.${SIGN_VISIBILITY_TOGGLE_CLASS}`)).toHaveLength(1);
    expect(pane.lastElementChild?.textContent).toBe("Traffic sign data © City of Turku, CC BY 4.0");
    expect(layer.setVisible).toHaveBeenCalledTimes(2);
  });

  it("re-creates the controls and the footer when WME replaces the tab pane", async () => {
    const target = sign("nearby", 22.25, 60.45);
    const { registerScriptTab, selection, tab } = await openTab({ signs: [target] });

    await tab.refresh();
    // WME re-renders the pane: the memoized element is detached from the document.
    const oldPane = await paneOf(registerScriptTab);
    const [oldRow] = rowsOf(oldPane);
    oldPane.remove();
    await tab.refresh();

    expect(registerScriptTab).toHaveBeenCalledTimes(2);
    const freshPane = await paneOf(registerScriptTab, 1);
    expect(freshPane.querySelectorAll(`.${SIGN_VISIBILITY_TOGGLE_CLASS}`)).toHaveLength(1);
    expect(checkboxNamed(freshPane, "Warning signs").checked).toBe(true);
    expect(freshPane.lastElementChild?.textContent).toBe(
      "Traffic sign data © City of Turku, CC BY 4.0",
    );

    // The replaced pane's list no longer follows selection; the fresh one does.
    selection.select(target, "marker");
    expect(rowsOf(freshPane)[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(oldRow!.getAttribute("aria-pressed")).toBe("false");
  });

  it("switches to the script tab when the Visual Overlay selects a Traffic Sign", async () => {
    const target = sign("nearby", 22.25, 60.45);
    const { fake, registerScriptTab, selection, tab } = await openTab({ signs: [target] });

    await tab.refresh();
    const { tabLabel } = await registerScriptTab.mock.results[0]!.value;
    expect(fake.isScriptTabActive(tabLabel)).toBe(false);

    selection.select(target, "marker");

    expect(fake.isScriptTabActive(tabLabel)).toBe(true);
  });
});

describe("Sign Panel visibility control (AC-16)", () => {
  it("defaults the checkbox on and applies the flag to the overlay layer", async () => {
    const { registerScriptTab, layer, tab } = await openTab();

    await tab.refresh();

    expect(toggleOf(await paneOf(registerScriptTab)).checked).toBe(true);
    expect(layer.setVisible).toHaveBeenCalledWith(true);
  });

  it("re-reads the persisted flag on every ready and applies it", async () => {
    const { layer, repository, tab } = await openTab();

    await tab.refresh();
    await repository.save({ showSigns: false, categoryFilter: null, excludedSignCodes: [] });
    await tab.refresh();

    expect(layer.setVisible).toHaveBeenLastCalledWith(false);
  });

  it("re-applies the persisted flag for a freshly opened tab, as after a reload", async () => {
    const { registerScriptTab, repository, tab } = await openTab();

    await tab.refresh();
    await toggleCheckbox(await paneOf(registerScriptTab), false);
    expect((await repository.load()).showSigns).toBe(false);

    // A fresh page load: a new tab instance over the same storage reads the flag.
    const reloaded = await openTab({ repository });
    await reloaded.tab.refresh();

    expect(reloaded.layer.setVisible).toHaveBeenCalledWith(false);
    expect(toggleOf(await paneOf(reloaded.registerScriptTab)).checked).toBe(false);
  });

  it("writes the flag to storage and moves the layer", async () => {
    const { registerScriptTab, layer, repository, tab } = await openTab();

    await tab.refresh();
    await toggleCheckbox(await paneOf(registerScriptTab), false);

    expect(layer.setVisible).toHaveBeenLastCalledWith(false);
    expect((await repository.load()).showSigns).toBe(false);
  });

  it("keeps the category filter when the visibility flag changes", async () => {
    const { registerScriptTab, repository, tab } = await openTab();

    await repository.save({
      showSigns: true,
      categoryFilter: ["priority"],
      excludedSignCodes: [],
    });
    await tab.refresh();
    await toggleCheckbox(await paneOf(registerScriptTab), false);

    await expect(repository.load()).resolves.toEqual({
      showSigns: false,
      categoryFilter: ["priority"],
      excludedSignCodes: [],
    });
  });
});

describe("Sign Panel outside Turku coverage (AC-17)", () => {
  it("shows the notice, disables the toggle and leaves the map untouched", async () => {
    const { layer, registerScriptTab, tab } = await openTab({ covered: false });

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    expect(noticeOf(pane).hidden).toBe(false);
    expect(noticeOf(pane).textContent).toBe(
      "Outside Turku coverage — the sign registry only covers the City of Turku.",
    );
    expect(toggleOf(pane).disabled).toBe(true);
    expect(layer.setVisible).toHaveBeenCalledWith(true);
  });

  it("hides the notice and enables the toggle inside the coverage extent", async () => {
    const { registerScriptTab, tab } = await openTab({ covered: true });

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    expect(noticeOf(pane).hidden).toBe(true);
    expect(toggleOf(pane).disabled).toBe(false);
  });

  it("still shows the persisted flag, disabled, outside the coverage extent", async () => {
    const { registerScriptTab, repository, tab } = await openTab({ covered: false });

    await repository.save({ showSigns: false, categoryFilter: null, excludedSignCodes: [] });
    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    expect(toggleOf(pane).checked).toBe(false);
    expect(toggleOf(pane).disabled).toBe(true);
    expect(noticeOf(pane).hidden).toBe(false);
  });

  it("follows the map into coverage on a map move, without touching the layer", async () => {
    const { fake, layer, registerScriptTab, tab } = await openTab({ covered: false });

    await tab.refresh();
    const pane = await paneOf(registerScriptTab);
    expect(noticeOf(pane).hidden).toBe(false);

    // The user pans Helsinki → Turku: no wme-ready, just a finished map move.
    fake.map.getMapExtent.mockResolvedValue(INSIDE_TURKU);
    fake.emitMapMoveEnd();

    await vi.waitFor(() => expect(noticeOf(pane).hidden).toBe(true));
    expect(noticeOf(pane).hidden).toBe(true);
    expect(toggleOf(pane).disabled).toBe(false);
    // Coverage never drives the layer: only the ready applied the flag, once.
    expect(layer.setVisible).toHaveBeenCalledTimes(1);
  });

  it("re-disables the toggle when the map pans back out", async () => {
    const { fake, layer, registerScriptTab, tab } = await openTab();

    await tab.refresh();
    const pane = await paneOf(registerScriptTab);
    expect(toggleOf(pane).disabled).toBe(false);

    fake.map.getMapExtent.mockResolvedValue(OUTSIDE_TURKU);
    fake.emitMapMoveEnd();

    await vi.waitFor(() => expect(toggleOf(pane).disabled).toBe(true));
    expect(toggleOf(pane).disabled).toBe(true);
    expect(noticeOf(pane).hidden).toBe(false);
    expect(layer.setVisible).toHaveBeenCalledTimes(1);
  });

  it("skips a pane WME has already replaced, leaving it to the next ready", async () => {
    const { fake, registerScriptTab, tab } = await openTab();

    await tab.refresh();
    const stalePane = await paneOf(registerScriptTab);
    stalePane.remove();

    fake.map.getMapExtent.mockResolvedValue(OUTSIDE_TURKU);
    expect(() => fake.emitMapMoveEnd()).not.toThrow();

    // The detached pane keeps whatever the last ready left on it.
    expect(noticeOf(stalePane).hidden).toBe(true);
    expect(registerScriptTab).toHaveBeenCalledTimes(1);
  });

  it("subscribes to map moves once, however many readies fire", async () => {
    const { fake, tab } = await openTab();

    await tab.refresh();
    await tab.refresh();

    const mapMoves = fake.events.on.mock.calls.filter(
      ([args]) => (args as { eventName: string }).eventName === "wme-map-move-end",
    );
    expect(mapMoves).toHaveLength(1);
  });

  it("treats unusable viewport bounds as covered and warns once", async () => {
    silenceConsole();
    const { fake, registerScriptTab, tab } = await openTab();

    // Not four coordinates at all.
    fake.map.getMapExtent.mockResolvedValue([22.2]);
    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    expect(noticeOf(pane).hidden).toBe(true);
    expect(toggleOf(pane).disabled).toBe(false);
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);

    // The same invalid viewport bounds on a later move must not warn again.
    fake.emitMapMoveEnd();
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);
  });

  it("treats a non-finite coordinate as unusable viewport bounds", async () => {
    silenceConsole();
    const { fake, registerScriptTab, tab } = await openTab();

    fake.map.getMapExtent.mockResolvedValue([22.2, 60.4, 22.3, Number.NaN]);
    await tab.refresh();

    expect(toggleOf(await paneOf(registerScriptTab)).disabled).toBe(false);
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);
  });
});

describe("Viewport-driven sign list (AC-20, AC-21, AC-24)", () => {
  /** Inside the INSIDE_TURKU viewport. */
  const NEARBY = sign("nearby", 22.25, 60.45);
  /** Also inside the INSIDE_TURKU viewport. */
  const OTHER = sign("other", 22.28, 60.42);
  /** Well east of it, so no viewport this panel sees contains it. */
  const FAR_AWAY = sign("far", 23.5, 61.0);

  it("counts the signs inside the viewport and re-filters on a finished map move", async () => {
    const { fake, registerScriptTab, tab } = await openTab({ signs: [NEARBY, OTHER, FAR_AWAY] });

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    expect(listHeaderOf(pane).textContent).toBe("2 signs in view");
    expect(
      rowsOf(pane).map((row) => row.querySelector(`.${SIGN_ROW_NAME_CLASS}`)!.textContent),
    ).toEqual(["C38 Pysäköinti kielletty", "C38 Pysäköinti kielletty"]);

    // The user zooms in: no wme-ready, just a finished map move.
    fake.map.getMapExtent.mockResolvedValue([22.24, 60.44, 22.26, 60.46]);
    fake.emitMapMoveEnd();

    await vi.waitFor(() => expect(listHeaderOf(pane).textContent).toBe("1 sign in view"));
    expect(listHeaderOf(pane).textContent).toBe("1 sign in view");
    expect(rowsOf(pane)).toHaveLength(1);
    // The single row is still a row of this pane's list — nothing was replaced.
    expect(pane.contains(rowsOf(pane)[0]!)).toBe(true);
  });

  it("shows the zero count when the viewport misses every sign", async () => {
    const { registerScriptTab, tab } = await openTab({ signs: [FAR_AWAY] });

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    expect(listHeaderOf(pane).textContent).toBe("0 signs in view");
    expect(rowsOf(pane)).toHaveLength(0);
  });

  it("keeps the spatial list when the marker layer is hidden", async () => {
    const { layer, registerScriptTab, tab } = await openTab({ signs: [NEARBY] });

    await tab.refresh();
    const pane = await paneOf(registerScriptTab);
    await toggleCheckbox(pane, false);

    // The checkbox controls the Visual Overlay layer only; list membership is
    // still the set of signs inside the viewport (spec §4.5).
    expect(layer.setVisible).toHaveBeenLastCalledWith(false);
    expect(listHeaderOf(pane).textContent).toBe("1 sign in view");
    expect(rowsOf(pane)).toHaveLength(1);
  });

  it("re-reads the applied dataset on a map move", async () => {
    const { fake, registerScriptTab, tab } = await openTab({ signs: [NEARBY] });

    await tab.refresh();
    const pane = await paneOf(registerScriptTab);
    expect(listHeaderOf(pane).textContent).toBe("1 sign in view");

    await tab.applySignIndex(buildSpatialIndex([NEARBY, OTHER]));
    fake.emitMapMoveEnd();

    await vi.waitFor(() => expect(listHeaderOf(pane).textContent).toBe("2 signs in view"));
    expect(listHeaderOf(pane).textContent).toBe("2 signs in view");
  });

  it("refreshes the list after a dataset swap without a ready or a map move", async () => {
    const { registerScriptTab, tab } = await openTab();

    await tab.refresh();
    const pane = await paneOf(registerScriptTab);
    expect(listHeaderOf(pane).textContent).toBe("0 signs in view");

    // The dataset resolves after the ready rendered the list from an empty index.
    await tab.applySignIndex(buildSpatialIndex([NEARBY, OTHER]));

    expect(listHeaderOf(pane).textContent).toBe("2 signs in view");
    expect(rowsOf(pane)).toHaveLength(2);
  });

  it("renders the official icon, the code and the verbatim Finnish name (AC-24)", async () => {
    const { registerScriptTab, tab } = await openTab({
      signs: [sign("nearby", 22.25, 60.45, { signName: "C38 Pysäköinti kielletty" })],
    });

    await tab.refresh();

    const [row] = rowsOf(await paneOf(registerScriptTab));
    expect(row!.querySelector("img")!.src).toBe(officialSignIconUrl("C38"));
    expect(row!.querySelector(`.${SIGN_ROW_CODE_CLASS}`)!.textContent).toBe("C38");
    expect(row!.querySelector(`.${SIGN_ROW_NAME_CLASS}`)!.textContent).toBe(
      "C38 Pysäköinti kielletty",
    );
  });

  it("shows each sign's mapped category below its name", async () => {
    const signs = [
      sign("warning", 22.25, 60.45, { signCode: "A1" }),
      sign("priority", 22.251, 60.45, { signCode: "B1" }),
      sign("speed", 22.252, 60.45, { signCode: "C32_2", notes: "Speed note" }),
      sign("parking-c", 22.253, 60.45, { signCode: "C38" }),
      sign("restriction", 22.254, 60.45, { signCode: "C45" }),
      sign("mandatory", 22.255, 60.45, { signCode: "D1" }),
      sign("rules", 22.256, 60.45, { signCode: "E1" }),
      sign("parking-e", 22.257, 60.45, { signCode: "E2" }),
      sign("directions", 22.258, 60.45, { signCode: "F1" }),
      sign("parking-f", 22.259, 60.45, { signCode: "F46" }),
      sign("services", 22.26, 60.45, { signCode: "G1" }),
      sign("supplementary", 22.261, 60.45, { signCode: "H1" }),
      sign("other", 22.262, 60.45, { signCode: "ZZ99" }),
    ];
    const { registerScriptTab, tab } = await openTab({ signs });

    await tab.refresh();

    const rows = rowsOf(await paneOf(registerScriptTab));
    expect(
      rows.map((row) => row.querySelector(`.${SIGN_ROW_CATEGORY_CLASS}`)?.textContent),
    ).toEqual([
      "Warning signs",
      "Priority",
      "Speed limits",
      "Parking",
      "Other restrictions",
      "Mandatory signs",
      "Traffic rules",
      "Parking",
      "Direction signs",
      "Parking",
      "Service signs",
      "Supplementary signs",
      "Other",
    ]);

    const name = rows[2]!.querySelector(`.${SIGN_ROW_NAME_CLASS}`)!;
    const category = rows[2]!.querySelector(`.${SIGN_ROW_CATEGORY_CLASS}`)!;
    expect(name.nextElementSibling).toBe(category);
    expect(category.nextElementSibling).toBeNull();
    expect(rows[2]!.textContent).not.toContain("Speed note");
  });

  it("adds space between visible sign rows", async () => {
    const { registerScriptTab, tab } = await openTab({
      signs: [sign("first", 22.25, 60.45), sign("second", 22.26, 60.45)],
    });

    await tab.refresh();

    const rows = rowsOf(await paneOf(registerScriptTab));
    expect(getComputedStyle(rows[1]!.parentElement!).marginTop).toBe("8px");
  });

  it("keeps expanded sign rows content-sized against host styles", async () => {
    const { registerScriptTab, tab } = await openTab({
      signs: [sign("first", 22.25, 60.45, { notes: "Additional sign details" })],
    });
    const hostStyles = document.createElement("style");
    hostStyles.textContent = "button { height: 32px !important; }";
    document.head.prepend(hostStyles);

    try {
      await tab.refresh();
      const [row] = rowsOf(await paneOf(registerScriptTab));
      row!.click();

      expect(row!.getAttribute("aria-expanded")).toBe("true");
      const panelStyles = [...document.head.querySelectorAll("style")].find((style) =>
        style.textContent?.includes(`.${SIGN_PANEL_CONTENT_CLASS} .${SIGN_ROW_CLASS} {`),
      );
      expect(panelStyles?.textContent).toContain("height: auto !important;");
    } finally {
      hostStyles.remove();
    }
  });

  it("shows compact sign-code prefixes beside accessible category checkboxes", async () => {
    const { registerScriptTab, tab } = await openTab();

    await tab.refresh();

    const labels = [
      ...(await paneOf(registerScriptTab)).querySelectorAll(`.${SIGN_CATEGORY_LABEL_CLASS}`),
    ];
    expect(labels.map((label) => label.textContent?.trim())).toEqual([
      "C32–36.7 Speed limits",
      "B Priority",
      "C37–44, E2–4, F46 Parking",
      "A Warning signs",
      "C Other restrictions",
      "D Mandatory signs",
      "E Traffic rules",
      "F Direction signs",
      "G Service signs",
      "H Supplementary signs",
      "Other",
    ]);
  });

  it("draws the code plate for a code the pinned collection has no SVG for", async () => {
    const { registerScriptTab, tab } = await openTab({
      signs: [sign("nearby", 22.25, 60.45, { signCode: "ZZ99" })],
    });

    await tab.refresh();

    const [row] = rowsOf(await paneOf(registerScriptTab));
    const icon = row!.querySelector<HTMLImageElement>(`.${SIGN_ROW_ICON_CLASS}`)!;
    expect(icon.src).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(row!.closest(`.${SIGN_PANEL_CONTENT_CLASS}`)).not.toBeNull();
    expect(getComputedStyle(icon).width).toBe(`${SIGN_PLATE_WIDTH}px`);
    expect(getComputedStyle(icon).height).toBe(`${SIGN_PLATE_HEIGHT}px`);
    expect(getComputedStyle(icon).objectFit).toBe("contain");

    const outsidePanelIcon = document.createElement("img");
    outsidePanelIcon.className = SIGN_ROW_ICON_CLASS;
    document.body.append(outsidePanelIcon);
    try {
      expect(getComputedStyle(outsidePanelIcon).width).not.toBe(`${SIGN_PLATE_WIDTH}px`);
    } finally {
      outsidePanelIcon.remove();
    }
  });

  it("shows the extra note only after its list row is clicked", async () => {
    const note = "Pysäköinti kielletty — katualueella, poikkeus poliisin luvalla";
    const { registerScriptTab, tab } = await openTab({
      signs: [sign("nearby", 22.25, 60.45, { notes: note })],
    });

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    const [row] = rowsOf(pane);
    expect(row!.textContent).not.toContain(note);
    const indicator = row!.querySelector<HTMLElement>(`.${SIGN_ROW_DISCLOSURE_CLASS}`)!;
    expect(indicator.textContent).toBe("▸");
    expect(indicator.getAttribute("aria-hidden")).toBe("true");

    const fullNotes = fullNotesOf(row!);
    expect(fullNotes.textContent).toBe(note);
    expect(rowDetailsOf(row!).hidden).toBe(true);
    expect(row!.getAttribute("aria-expanded")).toBe("false");

    row!.click();

    expect(row!.getAttribute("aria-expanded")).toBe("true");
    expect(indicator.textContent).toBe("▾");
    expect(rowDetailsOf(row!).hidden).toBe(false);
    // The note lives in the row's detail area, beside the exclusion control.
    expect(row!.nextElementSibling?.contains(fullNotes)).toBe(true);
    // Inline disclosure: the list itself neither moves nor replaces itself.
    expect(pane.contains(fullNotes)).toBe(true);
    expect(rowsOf(pane)).toHaveLength(1);

    row!.click();

    expect(rowDetailsOf(row!).hidden).toBe(true);
    expect(row!.getAttribute("aria-expanded")).toBe("false");
    expect(indicator.textContent).toBe("▸");
  });

  it("selecting a sign from the map opens its extra note", async () => {
    const target = sign("nearby", 22.25, 60.45, { notes: "Additional sign details" });
    const { registerScriptTab, selection, tab } = await openTab({ signs: [target] });

    await tab.refresh();

    const [row] = rowsOf(await paneOf(registerScriptTab));
    const fullNotes = fullNotesOf(row!);
    selection.select(target, "marker");

    expect(row!.getAttribute("aria-pressed")).toBe("true");
    expect(row!.getAttribute("aria-expanded")).toBe("true");
    expect(rowDetailsOf(row!).hidden).toBe(false);
  });

  it("filters by sign-code category and restores choice after viewport moves and ready", async () => {
    const signs = [
      sign("speed", 22.25, 60.45, { signCode: "C32_2", signName: "Pysäköinti kielletty" }),
      sign("lane-speed", 22.255, 60.45, { signCode: "C36_7" }),
      sign("parking", 22.26, 60.45, { signCode: "C38" }),
      sign("priority", 22.27, 60.45, { signCode: "B1" }),
    ];
    const { fake, registerScriptTab, repository, tab } = await openTab({ signs });

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    const visibleCodes = () =>
      rowsOf(pane).map((row) => row.querySelector(`.${SIGN_ROW_CODE_CLASS}`)?.textContent);

    buttonNamed(pane, "Select none").click();
    await setCheckbox(pane, "Speed limits", true);

    await vi.waitFor(() => expect(visibleCodes()).toEqual(["C32_2", "C36_7"]));
    expect(visibleCodes()).toEqual(["C32_2", "C36_7"]);
    expect(checkboxNamed(pane, "Speed limits").checked).toBe(true);
    expect(checkboxNamed(pane, "Speed limits").indeterminate).toBe(false);
    fake.emitMapMoveEnd();
    await vi.waitFor(() => expect(visibleCodes()).toEqual(["C32_2", "C36_7"]));
    expect(visibleCodes()).toEqual(["C32_2", "C36_7"]);
    await vi.waitFor(async () => {
      expect(await repository.load()).toMatchObject({
        categoryFilter: [
          "speed-limits-general",
          "speed-limits-areas",
          "speed-limits-time-lane",
          "speed-limits-unclassified",
        ],
      });
    });

    await tab.refresh();

    expect(checkboxNamed(pane, "Parking").checked).toBe(false);
    expect(visibleCodes()).toEqual(["C32_2", "C36_7"]);
    buttonNamed(pane, "Select all").click();
    await vi.waitFor(() => expect(visibleCodes()).toEqual(["C32_2", "C36_7", "C38", "B1"]));
    expect(visibleCodes()).toEqual(["C32_2", "C36_7", "C38", "B1"]);
  });

  it("renders no note but keeps the exclusion control reachable (AC-21)", async () => {
    const { registerScriptTab, tab } = await openTab({ signs: [NEARBY] });

    await tab.refresh();

    const pane = await paneOf(registerScriptTab);
    const [row] = rowsOf(pane);
    expect(row!.parentElement!.querySelector(`.${SIGN_ROW_NOTES_FULL_CLASS}`)).toBeNull();
    row!.click();
    expect(row!.parentElement!.querySelector(`.${SIGN_ROW_NOTES_FULL_CLASS}`)).toBeNull();
    expect(row!.getAttribute("aria-expanded")).toBe("true");
    expect(buttonNamed(pane, "Exclude C38")).toBeDefined();
  });

  it("clears stale rows and the selection when viewport bounds are unusable", async () => {
    silenceConsole();
    const { fake, registerScriptTab, selection, tab } = await openTab({ signs: [NEARBY, OTHER] });

    await tab.refresh();
    const pane = await paneOf(registerScriptTab);
    expect(listHeaderOf(pane).textContent).toBe("2 signs in view");
    selection.select(NEARBY, "marker");
    expect(selection.current().sign).toBe(NEARBY);

    fake.map.getMapExtent.mockResolvedValue([22.2]);
    fake.emitMapMoveEnd();

    await vi.waitFor(() => expect(selection.current().sign).toBeNull());
    await vi.waitFor(() => expect(listHeaderOf(pane).textContent).toBe("Sign count unavailable"));
    expect(listHeaderOf(pane).textContent).toBe("Sign count unavailable");
    expect(rowsOf(pane)).toHaveLength(0);

    fake.map.getMapExtent.mockResolvedValue(INSIDE_TURKU);
    fake.emitMapMoveEnd();

    await vi.waitFor(() => expect(listHeaderOf(pane).textContent).toBe("2 signs in view"));
    expect(listHeaderOf(pane).textContent).toBe("2 signs in view");
    expect(rowsOf(pane)).toHaveLength(2);
  });
});
