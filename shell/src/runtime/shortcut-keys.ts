/**
 * Predicates for the window-level single-key shortcuts (`c`, `/`, `?`).
 * Shared by App.tsx and its keyboard test harness.
 */

/** Focus is somewhere the user types, so a letter is text, not a shortcut. */
export function isEditableElement(target: EventTarget | null): boolean {
  if (target === null || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

/** ⌘, Ctrl or Alt held: the key belongs to the browser or OS (⌘C is
 *  copy), not to a single-key shortcut. */
export function hasCommandModifier(event: KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey || event.altKey;
}

/** True when a bare-letter shortcut such as `c` should fire. */
export function isPlainShortcutKey(event: KeyboardEvent): boolean {
  return !isEditableElement(event.target) && !hasCommandModifier(event);
}
