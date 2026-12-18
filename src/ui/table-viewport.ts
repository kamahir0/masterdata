import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

export function useTableViewport(
  root: RefObject<HTMLElement | null>,
  table: RefObject<any>,
  sourceId?: string,
  hasRows = true,
) {
  const [height, setHeight] = useState(400);
  const syncedLeft = useRef(0);
  useLayoutEffect(() => {
    const element = root.current;
    const header =
      root.current?.querySelector<HTMLElement>(".ant-table-header");
    // AntD swaps the virtual holder for a native body when results become empty.
    // Rebind and remeasure across that transition, not just source changes.
    const body = root.current?.querySelector<HTMLElement>(
      ".ant-table-tbody-virtual-holder, .ant-table-body",
    );
    if (!element || !header || !body) return;
    syncedLeft.current = header.scrollLeft;
    const measure = () => {
      setHeight(Math.max(
        1,
        element.getBoundingClientRect().bottom - body.getBoundingClientRect().top,
      ));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(header);
    measure();
    let synchronizing = false;
    const scrollTo = (left: number) => {
      if (synchronizing) return;
      synchronizing = true;
      // AntD's virtual table forwards positional scroll configs to its virtual
      // list. Native focus/scrollIntoView instead scrolls the DOM holder, bypassing
      // that offset and separating body cells from headers. Fold the native delta
      // into the virtual offset before the next paint (covered by focus regression).
      try {
        // Imperative virtual scroll does not emit onVirtualScroll; synchronize
        // the native header explicitly as well as the virtual body.
        header.scrollLeft = left;
        syncedLeft.current = header.scrollLeft;
        if (body.matches(".ant-table-body")) body.scrollLeft = header.scrollLeft;
        else flushSync(() => table.current?.scrollTo({ left: header.scrollLeft }));
      } finally {
        synchronizing = false;
      }
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || synchronizing) return;
      if (target === header) {
        scrollTo(header.scrollLeft);
        return;
      }
      if (body.matches(".ant-table-body")) return;
      const row = body.querySelector("[data-row-key]");
      // The browser may choose the holder's anonymous overflow wrapper rather
      // than the holder itself. Capture ancestor scrolls, but leave text inputs
      // and other independently scrolling controls alone.
      const viewportScroll =
        target.contains(body) ||
        (row && body.contains(target) && target.contains(row));
      if (!viewportScroll || !target.scrollLeft) return;
      const left = header.scrollLeft + target.scrollLeft;
      target.scrollLeft = 0;
      scrollTo(left);
    };
    // Native scrollIntoView/focus on a header control updates header.scrollLeft
    // synchronously while deferring its scroll event to the next frame. Sync
    // before pointerdown/focusin so an async re-render (e.g. validation) cannot
    // snap header.scrollLeft back to the virtual body's stale offset mid-click.
    const syncHeaderBeforeInteraction = () => {
      if (!synchronizing && header.scrollLeft !== syncedLeft.current) {
        scrollTo(header.scrollLeft);
      }
    };
    element.addEventListener("scroll", onScroll, true);
    header.addEventListener("pointerdown", syncHeaderBeforeInteraction, true);
    header.addEventListener("focusin", syncHeaderBeforeInteraction, true);
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", onScroll, true);
      header.removeEventListener("pointerdown", syncHeaderBeforeInteraction, true);
      header.removeEventListener("focusin", syncHeaderBeforeInteraction, true);
    };
  }, [root, table, sourceId, hasRows]);
  // Re-sync before AntD Table's passive useEffect(triggerOnScroll) runs after
  // any re-render (such as async validation finishing right after scrollIntoView).
  useLayoutEffect(() => {
    const header =
      root.current?.querySelector<HTMLElement>(".ant-table-header");
    const body = root.current?.querySelector<HTMLElement>(
      ".ant-table-tbody-virtual-holder, .ant-table-body",
    );
    if (!header || !body || header.scrollLeft === syncedLeft.current) return;
    syncedLeft.current = header.scrollLeft;
    if (body.matches(".ant-table-body")) body.scrollLeft = header.scrollLeft;
    else table.current?.scrollTo({ left: header.scrollLeft });
  });
  return height;
}
