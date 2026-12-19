import { useState, type DragEvent, type KeyboardEvent } from "react";

/** `ids` with `id` moved to where `target` is now. */
export function moveTo(ids: string[], id: string, target: string): string[] {
  const to = ids.indexOf(target);
  if (id === target || to < 0 || !ids.includes(id)) return ids;
  const rest = ids.filter((x) => x !== id);
  rest.splice(to, 0, id);
  return rest;
}

/** Items in the order of `ids`; ones it doesn't know (added meanwhile) stay in front. */
export function inOrder<T extends { id: string }>(items: T[], ids: string[]): T[] {
  const rank = new Map(ids.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
}

/**
 * Drag items to reorder them: the others make room while one is dragged over them. `onReorder` gets
 * the new order on drop; letting go outside the list puts everything back. Shift + arrow keys do the
 * same from the keyboard.
 */
export function useDragOrder<T extends { id: string }>(items: T[], onReorder: (ids: string[]) => void) {
  const [drag, setDrag] = useState<{ id: string; ids: string[] } | null>(null);
  const shown = drag ? inOrder(items, drag.ids) : items;

  const listProps = {
    // Also the gaps between items, so a drop there counts.
    onDragOver: (e: DragEvent) => {
      if (drag) e.preventDefault();
    },
    onDrop: (e: DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      setDrag(null);
      if (drag.ids.some((id, i) => id !== items[i]?.id)) onReorder(drag.ids);
    },
  };

  const itemProps = (id: string) => ({
    draggable: true,
    "data-dragging": drag?.id === id || undefined,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-homework", id); // Firefox starts no drag without data
      setDrag({ id, ids: items.map((x) => x.id) });
    },
    onDragEnter: () => setDrag((d) => (d && d.id !== id ? { ...d, ids: moveTo(d.ids, d.id, id) } : d)),
    onDragEnd: () => setDrag(null),
    onKeyDown: (e: KeyboardEvent) => {
      if (!e.shiftKey) return;
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
      const target = step && items[items.findIndex((x) => x.id === id) + step];
      if (!target) return;
      e.preventDefault();
      onReorder(moveTo(items.map((x) => x.id), id, target.id));
    },
  });

  return { shown, listProps, itemProps };
}
