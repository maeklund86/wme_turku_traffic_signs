import {
  SIGN_EXCLUSION_ACTIONS_CLASS,
  SIGN_EXCLUSION_ACTION_CLASS,
  SIGN_EXCLUSION_BLOCK_CLASS,
  SIGN_EXCLUSION_CODE_CLASS,
  SIGN_EXCLUSION_EMPTY_CLASS,
  SIGN_EXCLUSION_EMPTY_TEXT,
  SIGN_EXCLUSION_LABEL,
  SIGN_EXCLUSION_LIST_CLASS,
  SIGN_EXCLUSION_REMOVE_ALL_TEXT,
  SIGN_EXCLUSION_ROW_CLASS,
} from "../constants";
import { createActionButton } from "./action-button";

/**
 * The Sign Exclusion List block (spec §4.5): one removable entry per excluded
 * exact sign code, with a whole-list remove action. It renders the list it is
 * handed and reports edits; the Sign Panel tab owns persistence and the other
 * surfaces.
 */
export interface SignExclusionList {
  /** The collapsible block placed below the Sign Category filter. */
  element: HTMLDetailsElement;
  /** Applies persisted codes without emitting a change. */
  setExcluded(codes: readonly string[]): void;
  /** Opens the block and focuses the entry for a code, as after adding it. */
  focusEntry(code: string): void;
}

export function openSignExclusionList(
  document: Document,
  onChange: (codes: readonly string[]) => void,
): SignExclusionList {
  const details = document.createElement("details");
  details.className = SIGN_EXCLUSION_BLOCK_CLASS;
  details.open = true;

  const summary = document.createElement("summary");
  // An explicit tabindex keeps the summary focusable as the post-removal focus
  // target in every browser the script supports.
  summary.tabIndex = 0;

  const actions = document.createElement("div");
  actions.className = SIGN_EXCLUSION_ACTIONS_CLASS;
  const removeAll = createActionButton(
    document,
    SIGN_EXCLUSION_REMOVE_ALL_TEXT,
    SIGN_EXCLUSION_ACTION_CLASS,
  );
  removeAll.addEventListener("click", () => {
    setExcluded([]);
    summary.focus();
    onChange([]);
  });
  actions.append(removeAll);

  const empty = document.createElement("p");
  empty.className = SIGN_EXCLUSION_EMPTY_CLASS;
  empty.textContent = SIGN_EXCLUSION_EMPTY_TEXT;

  const list = document.createElement("ul");
  list.className = SIGN_EXCLUSION_LIST_CLASS;

  details.append(summary, actions, empty, list);
  let codes: readonly string[] = [];
  render();

  return { element: details, setExcluded, focusEntry };

  function setExcluded(next: readonly string[]): void {
    codes = next;
    render();
  }

  function render(): void {
    summary.textContent = `${SIGN_EXCLUSION_LABEL} (${codes.length})`;
    const isEmpty = codes.length === 0;
    actions.hidden = isEmpty;
    empty.hidden = !isEmpty;
    list.hidden = isEmpty;
    list.replaceChildren(...codes.map((code, index) => buildEntry(code, index)));
  }

  function buildEntry(code: string, index: number): HTMLLIElement {
    const item = document.createElement("li");
    item.className = SIGN_EXCLUSION_ROW_CLASS;

    const label = document.createElement("code");
    label.className = SIGN_EXCLUSION_CODE_CLASS;
    label.textContent = code;

    const remove = createActionButton(document, `Remove ${code}`, SIGN_EXCLUSION_ACTION_CLASS);
    remove.dataset.signCode = code;
    remove.addEventListener("click", () => {
      const next = codes.filter((_, position) => position !== index);
      // Render first: the pressed button disappears, so focus must land on the
      // surviving entry before the parent persists the change.
      setExcluded(next);
      if (next.length === 0) summary.focus();
      else focusRemoveAt(Math.min(index, next.length - 1));
      onChange(next);
    });

    item.append(label, remove);
    return item;
  }

  function focusRemoveAt(index: number): void {
    list.children[index]?.querySelector<HTMLButtonElement>("button")?.focus();
  }

  function focusEntry(code: string): void {
    details.open = true;
    const entry = [...list.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.dataset.signCode === code,
    );
    if (entry === undefined) summary.focus();
    else entry.focus();
  }
}
