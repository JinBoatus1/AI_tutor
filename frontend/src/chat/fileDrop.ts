import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

/** True when a drag carries files from the desktop (not text or a link dragged inside the page). */
export function dragHasFiles(dt: DataTransfer | null | undefined): boolean {
  return !!dt && Array.from(dt.types ?? []).includes("Files");
}

/**
 * Drag-and-drop of files onto one element. `isDragging` drives a drop hint while files hover.
 * Enter/leave fire for every child the pointer crosses, so a depth counter decides when the
 * drag has really left the element.
 */
export function useFileDrop(onFiles: (files: File[]) => void, disabled = false) {
  const [isDragging, setIsDragging] = useState(false);
  const depth = useRef(0);

  const onDragEnter = useCallback(
    (e: DragEvent) => {
      if (disabled || !dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      depth.current += 1;
      setIsDragging(true);
    },
    [disabled],
  );

  const onDragOver = useCallback(
    (e: DragEvent) => {
      if (disabled || !dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    [disabled],
  );

  const onDragLeave = useCallback(
    (e: DragEvent) => {
      if (disabled || !dragHasFiles(e.dataTransfer)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setIsDragging(false);
    },
    [disabled],
  );

  const onDrop = useCallback(
    (e: DragEvent) => {
      if (!dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      depth.current = 0;
      setIsDragging(false);
      if (disabled) return;
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length) onFiles(files);
    },
    [disabled, onFiles],
  );

  return { isDragging, dropHandlers: { onDragEnter, onDragOver, onDragLeave, onDrop } };
}

/**
 * A file dropped anywhere else on the page would make the browser open it in place of the app,
 * losing the chat. Block that while this hook is mounted; drops the chat handles are unaffected.
 */
export function useBlockStrayFileDrops(): void {
  useEffect(() => {
    const block = (e: globalThis.DragEvent) => {
      if (dragHasFiles(e.dataTransfer)) e.preventDefault();
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);
}
