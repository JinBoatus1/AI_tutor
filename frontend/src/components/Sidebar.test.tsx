// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { MessageKey } from "../i18n/messages";
import type { CurrentSection } from "../utils/currentSection";

const state = vi.hoisted(() => ({
  user: null as null | { displayName: string; email: string; photoURL: null; isAnonymous: boolean },
  currentSection: null as CurrentSection | null,
  outlineProps: [] as Record<string, unknown>[],
  tourActive: false,
}));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ user: state.user, loading: false, logout: vi.fn(), setShowSignIn: vi.fn() }),
}));
vi.mock("../i18n/LocaleContext", async () => {
  const { formatMessage, MESSAGES } = await vi.importActual<typeof import("../i18n/messages")>("../i18n/messages");
  return {
    useLocale: () => ({
      locale: "en",
      t: (key: MessageKey, vars?: Record<string, string>) => formatMessage(MESSAGES.en[key], vars),
    }),
  };
});
vi.mock("../feedback/FeedbackContext", () => ({ useFeedback: () => ({ openFeedback: vi.fn() }) }));
vi.mock("../context/SessionBridge", () => ({
  useSessionBridge: () => ({
    activeSessionId: null,
    refreshTrigger: 0,
    previewSection: vi.fn(),
    select: vi.fn(),
    newChat: vi.fn(),
    currentSection: state.currentSection,
  }),
}));
vi.mock("../context/OnboardingContext", () => ({
  useOnboarding: () => ({ startOnboarding: vi.fn(), active: state.tourActive }),
}));
vi.mock("./SidebarHistory", () => ({ default: () => null }));
vi.mock("../LearningBarPanel", () => ({
  default: (props: Record<string, unknown>) => {
    state.outlineProps.push(props);
    return null;
  },
}));

import Sidebar from "./Sidebar";
import { loadAppStyleSheets, resolveInBothOrders } from "../test/cssCascade";

function renderSidebar() {
  return render(
    <MemoryRouter initialEntries={["/learning"]}>
      <Sidebar />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  state.user = null;
  state.currentSection = null;
  state.outlineProps = [];
  state.tourActive = false;
  localStorage.clear();
});

/** Click a section title in the outline, the way LearningBarPanel reports it. */
function openSection() {
  const open = state.outlineProps[state.outlineProps.length - 1]?.onOutlineSectionPreview as (d: unknown) => void;
  act(() =>
    open({ sectionTitle: "8 Likelihood Ratio Tests", path: "8", startBook: 27, endBook: 31, sectionHint: "8" }),
  );
}

describe("Sidebar", () => {
  it("passes the bridge's current section to the outline", () => {
    state.currentSection = { bookId: "focs", title: "1.1 Modeling Epidemics", startBook: 7, endBook: 7 };
    renderSidebar();
    expect(state.outlineProps[state.outlineProps.length - 1]?.currentSection).toEqual(state.currentSection);
  });

  it("collapses when a section is opened, without saving that as the reader's preference", () => {
    const { container } = renderSidebar();
    const aside = container.querySelector("aside")!;
    expect(aside).not.toHaveClass("sb--collapsed");
    openSection();
    expect(aside).toHaveClass("sb--collapsed");
    expect(localStorage.getItem("sidebar-collapsed")).toBeNull();
  });

  it("opens from anywhere on the collapsed rail, and remembers it", () => {
    localStorage.setItem("sidebar-collapsed", "1");
    const { container } = renderSidebar();
    const aside = container.querySelector("aside")!;
    const collapse = () => fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    for (const target of [".sb-expand", ".sb-shell", ".sb-link"]) {
      expect(aside).toHaveClass("sb--collapsed");
      fireEvent.click(container.querySelector(target)!);
      expect(aside).not.toHaveClass("sb--collapsed");
      expect(localStorage.getItem("sidebar-collapsed")).toBe("0");
      collapse();
    }
    // The Course Materials icon opens the list, even if it was open before the sidebar was collapsed.
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByRole("button", { name: /Course Materials/ }));
      expect(container.querySelector(".sb-section--progress")).toHaveClass("is-open");
      collapse();
    }
  });

  it("stays open when a section is opened during the tour", () => {
    state.tourActive = true;
    const { container } = renderSidebar();
    openSection();
    expect(container.querySelector("aside")).not.toHaveClass("sb--collapsed");
  });

  it("shows the sign-in prompt above Sign in when signed out", () => {
    renderSidebar();
    const prompt = screen.getByText("Sign in to save chats & track progress");
    expect(prompt).toHaveClass("sb-signin-prompt");
    expect(prompt.nextElementSibling).toHaveClass("sb-signin");
  });

  it("floats Sign in into the empty strip beside the phone's clipped sidebar box", () => {
    const { container } = renderSidebar();
    const sheets = loadAppStyleSheets();
    const button = container.querySelector(".sb-signin")!;
    expect(resolveInBothOrders(button, "position", sheets, { width: 390 })).toEqual(["fixed", "fixed"]);
    expect(resolveInBothOrders(button.querySelector(".sb-link-label")!, "display", sheets, { width: 390 })).toEqual([
      "inline",
      "inline",
    ]);
    expect(resolveInBothOrders(button, "position", sheets, { width: 1280 })).toEqual([undefined, undefined]);
  });

  it("hides the prompt when signed in", () => {
    state.user = { displayName: "Student", email: "s@example.com", photoURL: null, isAnonymous: false };
    renderSidebar();
    expect(screen.queryByText("Sign in to save chats & track progress")).toBeNull();
  });
});
