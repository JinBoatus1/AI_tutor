// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ token: "t", user: null, loading: false }) }));
vi.mock("../i18n/LocaleContext", () => ({ useLocale: () => ({ locale: "en", t: (k: string) => k }) }));
vi.mock("../learningTextbooks", () => ({ readSelectedTextbookId: () => "ieor4709", getTextbookLinkLabel: () => "IEOR 4709" }));

import { FocsTreeBranch } from "../LearningBarPanel";
import LectureReleasePage from "./LectureReleasePage";
import { useCourseRelease } from "./api";

const lecture = (id: string, title: string, open = true) => ({ id, title: `${id} ${title}`, state: open ? "open" : "closed", opens_at: null, open });
let canManage = true;
let lectures = [lecture("7", "Delta"), lecture("8", "LRT"), lecture("9", "p-Values")];
const puts: Record<string, { state: string; opens_at: string | null }>[] = [];

beforeEach(() => {
  canManage = true;
  puts.length = 0;
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const sent = JSON.parse(String(init.body)).lectures;
      puts.push(sent);
      lectures = lectures.map((l) => ({ ...l, ...sent[l.id], open: sent[l.id].state === "open" }));
    }
    return new Response(JSON.stringify({ book_id: "ieor4709", can_manage: canManage, lectures }));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  lectures = [lecture("7", "Delta"), lecture("8", "LRT"), lecture("9", "p-Values")];
});

const page = () => render(<MemoryRouter><LectureReleasePage /></MemoryRouter>);

describe("LectureReleasePage", () => {
  it("opens lectures up to one and closes the rest, only when saved", async () => {
    page();
    fireEvent.change(await screen.findByLabelText(/Open lectures 1 to/), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Set and close the rest" }));
    expect(puts).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Students see this now/);
    expect(Object.entries(puts[0]).map(([id, s]) => `${id}:${s.state}`)).toEqual(["7:open", "8:open", "9:closed"]);
  });

  it("asks for a date before saving a scheduled lecture", async () => {
    page();
    fireEvent.change(await screen.findByLabelText("Status: 9 p-Values"), { target: { value: "scheduled" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByText(/Choose a date and time/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Opening date and time: 9/), { target: { value: "2027-02-01T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]["9"]).toEqual({ state: "scheduled", opens_at: new Date("2027-02-01T10:00").toISOString() });
  });

  it("shows no controls to anyone else", async () => {
    canManage = false;
    page();
    expect(await screen.findByText(/Only this course's instructors/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  });
});

describe("locked lectures", () => {
  function Probe() {
    const { lockedFor } = useCourseRelease("ieor4709");
    return <p>{lockedFor("9.1 Part") ? "locked" : "open"}</p>;
  }
  it("are locked for students and open for the instructor", async () => {
    lectures = [lecture("8", "LRT"), lecture("9", "p-Values", false)];
    canManage = false;
    const { unmount } = render(<Probe />);
    expect(await screen.findByText("locked")).toBeTruthy();
    unmount();
    canManage = true;
    render(<Probe />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText("open")).toBeTruthy();
  });

  it("do not open from the course list, but do for instructors", () => {
    const open = vi.fn();
    const row = (blocked: boolean) => (
      <MemoryRouter>
        <ul>
          <FocsTreeBranch
            title="9 p-Values" node={{ _range: { start: 32, end: 35 } }} learnedSet={new Set()} onToggleToken={() => {}}
            expanded={{}} onToggleExpand={() => {}} path="9 p-Values" onOpenPages={open} currentPath={null}
            lock={{ text: "Not open yet", blocked }}
          />
        </ul>
      </MemoryRouter>
    );
    const { rerender } = render(row(true));
    fireEvent.click(screen.getByRole("button", { name: /9 p-Values.*Not open yet/ }));
    expect(open).not.toHaveBeenCalled();
    rerender(row(false));
    fireEvent.click(screen.getByRole("button", { name: /9 p-Values.*Not open yet/ }));
    expect(open).toHaveBeenCalledTimes(1);
  });
});
