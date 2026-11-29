import { SIGN_PANEL_SETTINGS_KEY } from "../constants";
import {
  filterKeysForCategory,
  isSignCategoryKey,
  isSignFilterKey,
  SIGN_FILTER_KEYS,
  type SignFilterKey,
} from "../data/sign-categories";
import { isPlainObject } from "../json";
import type { KeyValueStore } from "../storage/key-value-store";

export interface SignPanelSettings {
  /** Visibility flag for the Visual Overlay; re-applied on every wme-ready. */
  readonly showSigns: boolean;
  /** Selected terminal category/subcategory keys; null means the whole tree. */
  readonly categoryFilter: readonly SignFilterKey[] | null;
  /** Exact sign codes hidden from both views, sorted and unique. */
  readonly excludedSignCodes: readonly string[];
}

export const DEFAULT_SIGN_PANEL_SETTINGS: SignPanelSettings = {
  showSigns: true,
  categoryFilter: null,
  excludedSignCodes: [],
};

/** Drops non-codes, collapses duplicates, and sorts for a stable display order. */
export function normalizeSignExclusions(codes: readonly unknown[]): readonly string[] {
  const unique = new Set<string>();
  for (const code of codes) {
    if (typeof code === "string" && code.length > 0) unique.add(code);
  }
  return [...unique].sort();
}

export class SettingsRepository {
  constructor(
    private readonly store: KeyValueStore,
    private readonly key: string = SIGN_PANEL_SETTINGS_KEY,
  ) {}

  async load(): Promise<SignPanelSettings> {
    return parseSettings(await this.store.getItem(this.key));
  }

  async save(settings: SignPanelSettings): Promise<void> {
    await this.store.setItem(this.key, serializeSettings(settings));
  }
}

function serializeSettings(settings: SignPanelSettings): string {
  return JSON.stringify({
    showSigns: settings.showSigns,
    categoryFilter: settings.categoryFilter,
    excludedSignCodes: settings.excludedSignCodes,
  });
}

/** Corrupt or partial persisted state degrades to defaults, never throws. */
function parseSettings(raw: string | null): SignPanelSettings {
  if (raw === null) return DEFAULT_SIGN_PANEL_SETTINGS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_SIGN_PANEL_SETTINGS;
  }
  if (!isPlainObject(parsed)) return DEFAULT_SIGN_PANEL_SETTINGS;
  const { showSigns, categoryFilter, excludedSignCodes } = parsed;
  return {
    showSigns: typeof showSigns === "boolean" ? showSigns : DEFAULT_SIGN_PANEL_SETTINGS.showSigns,
    categoryFilter: parseCategoryFilter(categoryFilter),
    excludedSignCodes: parseExcludedSignCodes(excludedSignCodes),
  };
}

/** Entries are never validated against the dataset: an unknown code matches nothing. */
function parseExcludedSignCodes(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return DEFAULT_SIGN_PANEL_SETTINGS.excludedSignCodes;
  return normalizeSignExclusions(value);
}

function parseCategoryFilter(value: unknown): readonly SignFilterKey[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) return DEFAULT_SIGN_PANEL_SETTINGS.categoryFilter;
  const selected = new Set<SignFilterKey>();
  for (const entry of value) {
    if (isSignCategoryKey(entry)) {
      for (const key of filterKeysForCategory(entry)) selected.add(key);
    } else if (isSignFilterKey(entry)) {
      selected.add(entry);
    } else {
      return DEFAULT_SIGN_PANEL_SETTINGS.categoryFilter;
    }
  }
  return SIGN_FILTER_KEYS.filter((key) => selected.has(key));
}
