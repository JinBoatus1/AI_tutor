import type { ComponentType, LazyExoticComponent } from "react";

export interface LessonProps {
  /** Switch to the lecture notes at this page of the lecture (1-based). */
  onOpenNotes?: (lecturePage: number) => void;
  /** Send a question to the tutor chat beside the lesson, which answers from this lecture's notes. */
  onAskTutor?: (question: string) => void;
  /** The title of the lesson part now on screen. */
  onSectionChange?: (title: string) => void;
  /** Open every section without passing the quick checks (instructors, guided tour). */
  unlockAll?: boolean;
}

/** A full-page lesson for one chapter (lecture). Loaded lazily: the code downloads when it is opened. */
export interface LessonDef {
  chapter: string;
  title: string;
  Component: LazyExoticComponent<ComponentType<LessonProps>>;
}
