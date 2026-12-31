const EN = {
  title: "Lecture release",
  intro: "Choose which lectures students can open. Closed lectures stay in the list, but their lesson, notes and tutor answers from the notes are off.",
  manage: "Manage lectures",
  back: "Back to the course",
  open: "Open",
  closed: "Closed",
  scheduled: "Open on a date",
  opensAt: (d: string) => `Opens ${d}`,
  notOpen: "Not open yet",
  closedForStudents: "Students cannot open this yet",
  openThrough: "Open lectures 1 to",
  apply: "Set and close the rest",
  save: "Save changes",
  saving: "Saving…",
  saved: "Saved. Students see this now.",
  unsaved: "You have unsaved changes.",
  needDate: "Choose a date and time for every scheduled lecture.",
  noAccess: "Only this course's instructors can manage lectures. Sign in with your instructor account.",
  loading: "Loading…",
  failed: "Could not load the lecture settings. Try again.",
  status: "Status",
  date: "Opening date and time",
};
const ZH: typeof EN = {
  title: "讲次开放设置",
  intro: "选择学生可以打开哪些讲次。未开放的讲次仍会列出，但互动课、讲义和基于讲义的答疑都不可用。",
  manage: "管理讲次",
  back: "返回课程",
  open: "开放",
  closed: "关闭",
  scheduled: "定时开放",
  opensAt: (d) => `${d} 开放`,
  notOpen: "尚未开放",
  closedForStudents: "学生暂时无法打开",
  openThrough: "开放第 1 讲至第",
  apply: "应用，其余关闭",
  save: "保存更改",
  saving: "保存中…",
  saved: "已保存，学生端已生效。",
  unsaved: "有未保存的更改。",
  needDate: "请为每个定时开放的讲次选择日期和时间。",
  noAccess: "只有本课程的教师可以管理讲次。请用教师账号登录。",
  loading: "加载中…",
  failed: "无法加载讲次设置，请重试。",
  status: "状态",
  date: "开放日期和时间",
};
const ES: typeof EN = {
  title: "Apertura de clases",
  intro: "Elige qué clases pueden abrir los estudiantes. Las cerradas siguen en la lista, pero su lección, sus apuntes y las respuestas basadas en ellos no están disponibles.",
  manage: "Gestionar clases",
  back: "Volver al curso",
  open: "Abierta",
  closed: "Cerrada",
  scheduled: "Abrir en una fecha",
  opensAt: (d) => `Abre el ${d}`,
  notOpen: "Aún no disponible",
  closedForStudents: "Los estudiantes aún no pueden abrirla",
  openThrough: "Abrir las clases 1 a",
  apply: "Aplicar y cerrar el resto",
  save: "Guardar cambios",
  saving: "Guardando…",
  saved: "Guardado. Los estudiantes ya lo ven.",
  unsaved: "Hay cambios sin guardar.",
  needDate: "Elige fecha y hora para cada clase programada.",
  noAccess: "Solo los profesores de este curso pueden gestionar las clases. Inicia sesión con tu cuenta de profesor.",
  loading: "Cargando…",
  failed: "No se pudo cargar la configuración. Inténtalo de nuevo.",
  status: "Estado",
  date: "Fecha y hora de apertura",
};

export function releaseText(locale: string): typeof EN {
  return locale === "zh" ? ZH : locale === "es" ? ES : EN;
}

export function formatOpensAt(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** What a student is told about a lecture they cannot open. */
export function lockedText(l: { state: string; opens_at: string | null }, locale: string): string {
  const s = releaseText(locale);
  return l.state === "scheduled" && l.opens_at ? s.opensAt(formatOpensAt(l.opens_at, locale)) : s.notOpen;
}
