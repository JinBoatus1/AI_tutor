// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { dragHasFiles, useBlockStrayFileDrops, useFileDrop } from "./fileDrop";

function fileTransfer(files: File[]) {
  return { types: ["Files"], files, dropEffect: "none" };
}

function Zone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const { isDragging, dropHandlers } = useFileDrop(onFiles);
  return (
    <div data-testid="zone" {...dropHandlers}>
      <span data-testid="child">inside</span>
      {isDragging && <span>drop here</span>}
    </div>
  );
}

function Guard() {
  useBlockStrayFileDrops();
  return null;
}

afterEach(cleanup);

describe("dragHasFiles", () => {
  it("is true only for drags that carry files", () => {
    expect(dragHasFiles({ types: ["Files"] } as unknown as DataTransfer)).toBe(true);
    expect(dragHasFiles({ types: ["text/plain"] } as unknown as DataTransfer)).toBe(false);
    expect(dragHasFiles(null)).toBe(false);
  });
});

describe("useFileDrop", () => {
  it("shows the hint while files hover and hands the dropped files over", () => {
    const onFiles = vi.fn();
    render(<Zone onFiles={onFiles} />);
    const zone = screen.getByTestId("zone");
    const pdf = new File(["%PDF-1.4"], "hw.pdf", { type: "application/pdf" });

    fireEvent.dragEnter(zone, { dataTransfer: fileTransfer([pdf]) });
    expect(screen.getByText("drop here")).toBeInTheDocument();

    fireEvent.drop(zone, { dataTransfer: fileTransfer([pdf]) });
    expect(onFiles).toHaveBeenCalledWith([pdf]);
    expect(screen.queryByText("drop here")).toBeNull();
  });

  it("keeps the hint while the pointer crosses children, and hides it once the drag leaves", () => {
    render(<Zone onFiles={() => {}} />);
    const zone = screen.getByTestId("zone");
    const child = screen.getByTestId("child");
    const dt = fileTransfer([]);

    fireEvent.dragEnter(zone, { dataTransfer: dt });
    fireEvent.dragEnter(child, { dataTransfer: dt });
    fireEvent.dragLeave(child, { dataTransfer: dt });
    expect(screen.getByText("drop here")).toBeInTheDocument();

    fireEvent.dragLeave(zone, { dataTransfer: dt });
    expect(screen.queryByText("drop here")).toBeNull();
  });

  it("ignores drags that carry no files, such as selected text", () => {
    const onFiles = vi.fn();
    render(<Zone onFiles={onFiles} />);
    const zone = screen.getByTestId("zone");
    const text = { types: ["text/plain"], files: [] };

    fireEvent.dragEnter(zone, { dataTransfer: text });
    expect(screen.queryByText("drop here")).toBeNull();
    fireEvent.drop(zone, { dataTransfer: text });
    expect(onFiles).not.toHaveBeenCalled();
  });
});

describe("useBlockStrayFileDrops", () => {
  it("stops a file dropped elsewhere on the page from replacing the app", () => {
    render(<Guard />);
    const stray = createEvent.drop(document.body, { dataTransfer: fileTransfer([]) });
    fireEvent(document.body, stray);
    expect(stray.defaultPrevented).toBe(true);

    const textDrop = createEvent.drop(document.body, { dataTransfer: { types: ["text/plain"], files: [] } });
    fireEvent(document.body, textDrop);
    expect(textDrop.defaultPrevented).toBe(false);
  });
});
