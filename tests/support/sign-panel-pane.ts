import { vi } from "vite-plus/test";

import {
  OUTSIDE_TURKU_COVERAGE_CLASS,
  SIGN_LIST_HEADER_CLASS,
  SIGN_LIST_CLASS,
  SIGN_ROW_CLASS,
  SIGN_ROW_DETAIL_CLASS,
  SIGN_ROW_NOTES_FULL_CLASS,
  SIGN_VISIBILITY_TOGGLE_CLASS,
} from "../../src/constants";

/** The `registerScriptTab` spy `createFakeWmeSdk` hands out. */
type RegisterScriptTab = ReturnType<typeof vi.fn>;

/** The pane WME handed the script, read from the spy's Nth registered tab. */
export async function paneOf(
  registerScriptTab: RegisterScriptTab,
  index = 0,
): Promise<HTMLElement> {
  const result = registerScriptTab.mock.results[index];
  if (!result) throw new Error("registerScriptTab was never called");
  return (await result.value).tabPane as HTMLElement;
}

/** Finds a Sign Panel button by its visible label. */
export function buttonNamed(pane: HTMLElement, label: string): HTMLButtonElement {
  const button = [...pane.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => {
    const text = candidate.textContent?.trim();
    return text === label || text?.endsWith(label);
  });
  if (!button) throw new Error(`Sign Panel button "${label}" was not rendered`);
  return button;
}

/** A Sign Category or Sign Subcategory checkbox by its accessible name. */
export function checkboxNamed(pane: HTMLElement, name: string): HTMLInputElement {
  const checkbox = [...pane.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
    (candidate) => candidate.getAttribute("aria-label") === name,
  );
  if (!checkbox) throw new Error(`Sign Panel checkbox "${name}" was not rendered`);
  return checkbox;
}

/** The separate disclosure control for one category's subcategories. */
export function expansionButtonNamed(pane: HTMLElement, label: string): HTMLButtonElement {
  const button = [...pane.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.getAttribute("aria-label") === label,
  );
  if (!button) throw new Error(`Sign Panel disclosure "${label}" was not rendered`);
  return button;
}

/** Changes a filter checkbox as a user does and waits for storage to settle. */
export function setCheckbox(pane: HTMLElement, name: string, checked: boolean): Promise<void>;
export function setCheckbox(checkbox: HTMLInputElement, checked: boolean): Promise<void>;
export async function setCheckbox(
  paneOrCheckbox: HTMLElement | HTMLInputElement,
  nameOrChecked: string | boolean,
  checked?: boolean,
): Promise<void> {
  const checkbox =
    typeof nameOrChecked === "string"
      ? checkboxNamed(paneOrCheckbox, nameOrChecked)
      : (paneOrCheckbox as HTMLInputElement);
  checkbox.checked = typeof nameOrChecked === "boolean" ? nameOrChecked : checked!;
  checkbox.dispatchEvent(new Event("change", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The visibility checkbox the Sign Panel renders into its pane. */
export function toggleOf(pane: HTMLElement): HTMLInputElement {
  const toggle = pane.querySelector<HTMLInputElement>(`.${SIGN_VISIBILITY_TOGGLE_CLASS}`);
  if (!toggle) throw new Error("the visibility checkbox was never rendered");
  return toggle;
}

/** The one-line notice shown in place of a usable toggle outside coverage. */
export function noticeOf(pane: HTMLElement): HTMLElement {
  const notice = pane.querySelector<HTMLElement>(`.${OUTSIDE_TURKU_COVERAGE_CLASS}`);
  if (!notice) throw new Error("the coverage notice was never rendered");
  return notice;
}

/** Clicks the checkbox the way a user does: set the state, fire the change. */
export async function toggleCheckbox(pane: HTMLElement, checked: boolean): Promise<void> {
  const toggle = toggleOf(pane);
  toggle.checked = checked;
  toggle.dispatchEvent(new Event("change", { bubbles: true }));
  // The handler persists asynchronously; let it settle before asserting.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The viewport list's count header ("N signs in view"). */
export function listHeaderOf(pane: HTMLElement): HTMLElement {
  const header = pane.querySelector<HTMLElement>(`.${SIGN_LIST_HEADER_CLASS}`);
  if (!header) throw new Error("the sign list header was never rendered");
  return header;
}

/** The detail area a row expands to: notes when present, plus the exclusion control. */
export function rowDetailsOf(row: HTMLButtonElement): HTMLElement {
  const detail = row.nextElementSibling;
  if (!(detail instanceof HTMLElement) || !detail.classList.contains(SIGN_ROW_DETAIL_CLASS)) {
    throw new Error("the row has no detail area");
  }
  return detail;
}

/** The rendered list rows (the expand/disclosure buttons), in display order. */
export function rowsOf(pane: HTMLElement): HTMLButtonElement[] {
  return [...pane.querySelectorAll<HTMLButtonElement>(`.${SIGN_LIST_CLASS} .${SIGN_ROW_CLASS}`)];
}

/** The full-note block a row expands to; throws when the row has no note. */
export function fullNotesOf(row: HTMLButtonElement): HTMLElement {
  const notes = row.parentElement?.querySelector<HTMLElement>(`.${SIGN_ROW_NOTES_FULL_CLASS}`);
  if (!notes) throw new Error("the row has no full-notes block");
  return notes;
}
