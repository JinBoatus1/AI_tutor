import type { ComponentType, LazyExoticComponent } from "react";

export interface LessonProps {
  /** Switch to the lecture notes at this page of the lecture (1-based). */
  onOpenNotes?: (lecturePage: number) => void;
}

/** A full-page lesson for one chapter (lecture). Loaded lazily: the code downloads when it is opened. */
export interface LessonDef {
  chapter: string;
  title: string;
  Component: LazyExoticComponent<ComponentType<LessonProps>>;
}
