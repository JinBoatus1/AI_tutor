// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const api = vi.hoisted(() => ({ list: vi.fn(), reorder: vi.fn(), upload: vi.fn() }));
vi.mock("../i18n/LocaleContext", () => ({ useLocale: () => ({ locale: "en", t: (k: string) => k }) }));
vi.mock("./api", async () => ({
  ...(await vi.importActual<typeof import("./api")>("./api")),
  useHomeworkApi: () => ({ api, ready: true, userKey: "" }),
}));
vi.mock("./Workspace", () => ({ default: () => null }));

import HomeworkPage from "./HomeworkPage";
import SidebarHomework from "./SidebarHomework";
import { inOrder, moveTo } from "./useDragOrder";

let server: string[];
beforeEach(() => {
  server = ["A", "B", "C"];
  api.list.mockImplementation(async () =>
    server.map((id) => ({ id, title: id, created_at: "", updated_at: "2026-12-18T00:00:00Z", total: 2, done: 0 })));
  api.reorder.mockImplementation(async (ids: string[]) => {
    server = ids;
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const dataTransfer = { types: ["application/x-homework"], setData: () => undefined, files: [] };
const cards = () => [...document.querySelectorAll<HTMLElement>(".hw-cards > li")];
const titles = () => cards().map((c) => c.querySelector(".hw-card-title")?.textContent);
const inSidebar = () => [...document.querySelectorAll(".sb-hw-item .sb-hist-title")].map((x) => x.textContent);

async function open() {
  render(
    <MemoryRouter initialEntries={["/homework"]}>
      <SidebarHomework />
      <Routes><Route path="/homework" element={<HomeworkPage />} /></Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(cards()).toHaveLength(3));
}

describe("ordering homework", () => {
  it("moves ids, and keeps unknown items in front", () => {
    expect(moveTo(["A", "B", "C"], "A", "C")).toEqual(["B", "C", "A"]);
    expect(moveTo(["A", "B", "C"], "C", "A")).toEqual(["C", "A", "B"]);
    expect(moveTo(["A", "B"], "A", "gone")).toEqual(["A", "B"]);
    expect(inOrder([{ id: "A" }, { id: "new" }, { id: "B" }], ["B", "A"]).map((x) => x.id)).toEqual(["new", "B", "A"]);
  });

  it("makes room while dragging, saves on drop, and updates the sidebar", async () => {
    await open();
    const [a, , c] = cards();
    fireEvent.dragStart(a, { dataTransfer });
    fireEvent.dragEnter(c, { dataTransfer });
    expect(titles()).toEqual(["B", "C", "A"]);
    expect(api.reorder).not.toHaveBeenCalled();
    fireEvent.drop(a, { dataTransfer });
    fireEvent.dragEnd(a, { dataTransfer });
    expect(titles()).toEqual(["B", "C", "A"]);
    await waitFor(() => expect(inSidebar()).toEqual(["B", "C", "A"]));
    expect(api.reorder).toHaveBeenCalledExactlyOnceWith(["B", "C", "A"]);
  });

  it("puts everything back when let go elsewhere, and never uploads a card", async () => {
    await open();
    const [a, b] = cards();
    const zone = document.querySelector(".hw-drop")!;
    fireEvent.dragStart(a, { dataTransfer });
    fireEvent.dragEnter(b, { dataTransfer });
    fireEvent.dragOver(zone, { dataTransfer });
    expect(zone).not.toHaveClass("is-over");
    fireEvent.dragEnd(a, { dataTransfer });
    expect(titles()).toEqual(["A", "B", "C"]);
    expect(api.reorder).not.toHaveBeenCalled();
    expect(api.upload).not.toHaveBeenCalled();
  });

  it("moves with Shift + arrow, and goes back with a message when saving fails", async () => {
    await open();
    fireEvent.keyDown(cards()[0].querySelector("a")!, { key: "ArrowRight", shiftKey: true });
    expect(titles()).toEqual(["B", "A", "C"]);
    await waitFor(() => expect(server).toEqual(["B", "A", "C"]));
    api.reorder.mockRejectedValueOnce(new Error("offline"));
    fireEvent.keyDown(cards()[0].querySelector("a")!, { key: "ArrowRight", shiftKey: true });
    expect(await screen.findByText("offline")).toBeInTheDocument();
    await waitFor(() => expect(titles()).toEqual(["B", "A", "C"]));
  });
});
