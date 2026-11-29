/**
 * The small pill button both Sign Panel filter blocks render. The caller passes
 * its block's action class, so each block keeps its own styling hook.
 */
export function createActionButton(
  document: Document,
  label: string,
  className: string,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  return button;
}
