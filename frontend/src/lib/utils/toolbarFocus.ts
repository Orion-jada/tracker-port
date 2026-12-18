/**
 * Svelte action implementing roving-tabindex fallback for role="toolbar"
 * only when native `focusgroup` is unsupported (e.g. WebKit / Safari).
 */
export function toolbarFocus(node: HTMLElement): { destroy(): void } {
  if ("focusGroup" in HTMLElement.prototype) {
    return { destroy() {} };
  }

  const getItems = (): HTMLElement[] =>
    Array.from(node.querySelectorAll<HTMLElement>("button:not([hidden])"));

  const syncInitial = () => {
    const items = getItems();
    const hasZero = items.some((el) => el.tabIndex === 0);
    if (!hasZero) {
      items.forEach((el, i) => {
        el.tabIndex = i === 0 ? 0 : -1;
      });
    }
  };

  syncInitial();

  const onFocusIn = (e: FocusEvent) => {
    const items = getItems();
    const target = e.target as HTMLElement | null;
    if (target && items.includes(target)) {
      items.forEach((el) => {
        el.tabIndex = el === target ? 0 : -1;
      });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const items = getItems();
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (current < 0) return;

    const vertical = node.getAttribute("aria-orientation") === "vertical";
    const rtl = getComputedStyle(node).direction === "rtl";
    let next = -1;

    if (e.key === "Home") {
      next = 0;
    } else if (e.key === "End") {
      next = items.length - 1;
    } else if (vertical) {
      if (e.key === "ArrowDown") next = (current + 1) % items.length;
      else if (e.key === "ArrowUp") next = (current - 1 + items.length) % items.length;
    } else {
      const step = rtl ? -1 : 1;
      if (e.key === "ArrowRight") next = (current + step + items.length) % items.length;
      else if (e.key === "ArrowLeft") next = (current - step + items.length) % items.length;
    }

    if (next >= 0) {
      e.preventDefault();
      items.forEach((el, i) => {
        el.tabIndex = i === next ? 0 : -1;
      });
      items[next]?.focus();
    }
  };

  node.addEventListener("focusin", onFocusIn);
  node.addEventListener("keydown", onKeyDown);

  return {
    destroy() {
      node.removeEventListener("focusin", onFocusIn);
      node.removeEventListener("keydown", onKeyDown);
    },
  };
}
