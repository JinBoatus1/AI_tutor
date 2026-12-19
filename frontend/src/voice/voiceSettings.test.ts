// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { writeSelectedTextbookId } from "../learningTextbooks";
import { readLastStudied, writeLastStudied } from "./lastStudied";
import { readVoiceSettings, spokenName, writeVoiceSettings } from "./voiceSettings";

beforeEach(() => localStorage.clear());

describe("voice settings", () => {
  it("is on by default and keeps each change", () => {
    expect(readVoiceSettings()).toEqual({ enabled: true, voice: "marin", name: "" });
    writeVoiceSettings({ voice: "coral" });
    writeVoiceSettings({ enabled: false });
    expect(readVoiceSettings()).toEqual({ enabled: false, voice: "coral", name: "" });
  });

  it("falls back when the stored value is broken", () => {
    localStorage.setItem("ai_tutor_voice_settings", '{"voice":"robot"}');
    expect(readVoiceSettings().voice).toBe("marin");
    localStorage.setItem("ai_tutor_voice_settings", "{");
    expect(readVoiceSettings().enabled).toBe(true);
  });

  it("uses the name from the profile, then the account's first name, never the email", () => {
    const s = readVoiceSettings();
    const user = { displayName: "Ada Lovelace", isAnonymous: false };
    expect(spokenName({ ...s, name: " Countess " }, user)).toBe("Countess");
    expect(spokenName(s, user)).toBe("Ada");
    expect(spokenName(s, { ...user, displayName: null })).toBe("");
    expect(spokenName(s, { ...user, isAnonymous: true })).toBe("");
    expect(spokenName(s, { ...user, displayName: "ada1@example.com" })).toBe("");
    expect(spokenName(s, null)).toBe("");
  });
});

describe("last studied", () => {
  const section = { bookId: "ieor4709", title: "Lecture 8", startBook: 3, endBook: 9 };

  it("offers nothing to a first-time visitor", () => expect(readLastStudied()).toBeNull());

  it("remembers the section, and drops it once another course is selected", () => {
    writeSelectedTextbookId("ieor4709");
    writeLastStudied(section);
    expect(readLastStudied()?.section).toEqual(section);
    writeSelectedTextbookId("focs");
    expect(readLastStudied()).toEqual({ bookId: "focs", label: "FOCS", section: null });
  });
});
