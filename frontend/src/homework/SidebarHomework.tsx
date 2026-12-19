import { Link, useLocation, useNavigate } from "react-router-dom";
import { useLocale } from "../i18n/LocaleContext";
import { homeworkStrings } from "./strings";
import { useDragOrder } from "./useDragOrder";
import { useHomeworkList } from "./useHomeworkList";

/** The saved homework sessions, nested under the sidebar's Homework item. */
export default function SidebarHomework() {
  const { locale } = useLocale();
  const s = homeworkStrings(locale);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const activeId = pathname.split("/")[2] ?? "";
  const { items, remove, reorder } = useHomeworkList();
  const { shown, listProps, itemProps } = useDragOrder(items ?? [], (ids) => {
    reorder(ids).catch((e: unknown) => window.alert(e instanceof Error ? e.message : String(e)));
  });

  const onRemove = async (id: string, title: string) => {
    if (!window.confirm(s.confirmRemove(title))) return;
    try {
      await remove(id);
      if (id === activeId) navigate("/homework");
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="sb-hw" {...listProps}>
      <button type="button" className="sb-newchat" onClick={() => navigate("/homework")}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
        </svg>
        <span>{s.newHomework}</span>
      </button>
      {shown.map((h) => (
        <div key={h.id} {...itemProps(h.id)} className={`sb-hist-item sb-hw-item${h.id === activeId ? " is-active" : ""}`}>
          <Link
            className="sb-hw-open"
            to={`/homework/${h.id}`}
            draggable={false}
            aria-current={h.id === activeId ? "page" : undefined}
            title={h.title}
          >
            <span className="sb-hist-title">{h.title}</span>
            <span className="sb-hist-time" title={s.solvedOf(h.done, h.total)}>{`${h.done}/${h.total}`}</span>
          </Link>
          <button
            type="button"
            className="sb-hist-del"
            onClick={() => void onRemove(h.id, h.title)}
            title={s.remove}
            aria-label={`${s.remove}: ${h.title}`}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}
