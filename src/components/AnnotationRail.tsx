import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Annotation } from "../annotations";

/** Render the note affordance used in the gutter and the section header. */
export function NoteIcon({ add = false }: { add?: boolean }) {
  return <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor"
    stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M4 3.5h12v9l-4 4H4zM12 16.5v-4h4" />
    <path d={add ? "M7 8h6m-3-3v6" : "M7 7h6m-6 3h4"} />
  </svg>;
}

type SaveNote = (note: Annotation, remove: boolean) => Promise<void>;

/** Lay out saved notes beside their PDF anchors, spacing out nearby cards. */
export function AnnotationRail({ notes, height, draftId, save, closeDraft }: {
  notes: Annotation[];
  height: number;
  draftId?: string;
  save: SaveNote;
  closeDraft: (restoreFocus: boolean) => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const ordered = [...notes].sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
  const layoutKey = JSON.stringify(ordered.map(({ id, y }) => [id, y]));
  useLayoutEffect(() => {
    const el = rail.current!;
    const page = el.parentElement!;
    const cards = [...el.children] as HTMLElement[];
    const layout = () => {
      const sizes = cards.map((card) => card.offsetHeight);
      const pageHeight = el.clientHeight;
      const gap = 6;
      let next = 0;
      const positions = cards.map((card, i) => {
        const anchor = Number(card.dataset.anchor) * pageHeight;
        const top = Math.max(next, anchor - Math.min(14, sizes[i] / 2));
        next = top + sizes[i] + gap;
        return top;
      });
      // When there is room on the page, keep the last card inside its bottom edge.
      const stackHeight = sizes.reduce((total, size) => total + size + gap, -gap);
      let bottom = Math.max(pageHeight, stackHeight);
      page.style.setProperty("--note-overflow", `${bottom - pageHeight}px`);
      for (let i = cards.length - 1; i >= 0; i--) {
        const top = Math.min(positions[i], bottom - sizes[i]);
        cards[i].style.top = `${top}px`;
        bottom = top - gap;
      }
    };
    const observer = new ResizeObserver(layout);
    observer.observe(el);
    cards.forEach((card) => observer.observe(card));
    layout();
    return () => {
      observer.disconnect();
      page.style.removeProperty("--note-overflow");
    };
  }, [layoutKey]);

  return <div class="annotation-rail" ref={rail}>
    {ordered.map((note) => <AnnotationCard key={note.id} note={note} height={height}
      draft={draftId === note.id} save={save} closeDraft={closeDraft} />)}
  </div>;
}

function AnnotationCard({ note, height, draft, save, closeDraft }: {
  note: Annotation;
  height: number;
  draft: boolean;
  save: SaveNote;
  closeDraft: (restoreFocus: boolean) => void;
}) {
  const [buffer, setBuffer] = useState<string | null>(draft ? "" : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
  const pendingBlur = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const pendingDrop = useRef(false);
  const drag = useRef<{ pointerId: number; offset: number; start: number } | null>(null);
  const editing = buffer !== null;

  useLayoutEffect(() => {
    if (editing) input.current?.focus({ preventScroll: true });
  }, [editing]);

  useLayoutEffect(() => {
    // The rail applies the saved anchor in this layout pass before the next paint.
    if (pendingDrop.current) clearDragPreview();
  }, [note.y]);

  function clearDragPreview() {
    pendingDrop.current = false;
    card.current?.style.removeProperty("transform");
    if (card.current) delete card.current.dataset.dragging;
  }

  useEffect(() => {
    if (!busy && pendingBlur.current) {
      pendingBlur.current = false;
      if (editing) void persist();
    }
  }, [busy]);

  async function persist(remove = false, y = note.y) {
    if (writing.current) {
      if (!remove && y === note.y) pendingBlur.current = true;
      return;
    }
    const moving = y !== note.y;
    const text = moving ? note.text : (buffer?.trim() ?? note.text);
    if (!remove && (!text || (text === note.text && y === note.y))) {
      if (draft) closeDraft(false);
      else setBuffer(null);
      return;
    }
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      await save({ ...note, text, y }, remove);
      if (!moving) setBuffer(null);
    } catch {
      if (pendingDrop.current) clearDragPreview();
      setError(remove ? "Couldn’t delete the note." : y !== note.y ? "Couldn’t move the note." : "Couldn’t save the note.");
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function moveTo(top: number, phase: "drag" | "drop" | "keyboard") {
    const el = card.current!;
    const pageHeight = el.parentElement!.clientHeight;
    if (!pageHeight) return;
    const position = Math.max(0, Math.min(top, pageHeight - el.offsetHeight));
    const delta = position - el.offsetTop;
    if (phase === "drag") {
      el.style.transform = `translateY(${delta}px)`;
      return;
    }
    if (Math.abs(delta) < 1) return;
    // Reverse the rail's marker offset and store the anchor in PDF coordinates.
    const y = (position + Math.min(14, el.offsetHeight / 2)) / pageHeight * height;
    if (y === note.y) return;
    if (phase === "drop") {
      pendingDrop.current = true;
      el.style.transform = `translateY(${delta}px)`;
    }
    void persist(false, y);
  }

  return (
    <div ref={card} class="annotation-card" data-anchor={note.y / height} data-editing={editing}>
      <div class="annotation-surface"
        onBlur={(event) => {
          // Replacing the display button with the textarea also blurs the button.
          if (editing && event.target instanceof HTMLElement &&
              !event.target.classList.contains("annotation-body") &&
              !event.currentTarget.contains(event.relatedTarget as Node | null)) void persist();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !editing || writing.current) return;
          event.preventDefault();
          event.stopPropagation();
          if (draft) closeDraft(true);
          else {
            setBuffer(null);
            setError("");
            requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
          }
        }}>
        {!draft && (
          <button class="annotation-drag" type="button" aria-label="Move note"
            aria-disabled={busy} title="Drag to move note, or use Up and Down"
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary || writing.current || drag.current) return;
              if (editing) event.preventDefault();
              const el = card.current!;
              drag.current = { pointerId: event.pointerId, offset: event.clientY - el.getBoundingClientRect().top, start: event.clientY };
              event.currentTarget.setPointerCapture(event.pointerId);
              el.dataset.dragging = "true";
            }}
            onPointerMove={(event) => {
              const active = drag.current;
              if (!active || active.pointerId !== event.pointerId) return;
              moveTo(event.clientY - active.offset - card.current!.parentElement!.getBoundingClientRect().top, "drag");
            }}
            onPointerUp={(event) => {
              const active = drag.current;
              if (!active || active.pointerId !== event.pointerId) return;
              const el = card.current!;
              const top = event.clientY - active.offset - el.parentElement!.getBoundingClientRect().top;
              if (Math.abs(event.clientY - active.start) >= 2 || Math.abs(top - el.offsetTop) >= 2) moveTo(top, "drop");
            }}
            onLostPointerCapture={(event) => {
              if (drag.current?.pointerId !== event.pointerId) return;
              drag.current = null;
              if (!pendingDrop.current) clearDragPreview();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && drag.current) {
                event.currentTarget.releasePointerCapture(drag.current.pointerId);
                return;
              }
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              if (writing.current || drag.current) return;
              const step = event.shiftKey ? 60 : 15;
              moveTo(card.current!.offsetTop + (event.key === "ArrowUp" ? -step : step), "keyboard");
            }}>
            <span aria-hidden="true" />
          </button>
        )}
        {!draft && <button class="annotation-delete" type="button" disabled={busy}
          aria-label="Delete note" title="Delete note"
          onPointerDown={(event) => { if (editing) event.preventDefault(); }}
          onClick={() => void persist(true)}><svg width="9" height="9" viewBox="0 0 9 9" fill="none" stroke="currentColor"
            stroke-width="1" stroke-linecap="round" aria-hidden="true">
            <path d="M1 1l7 7M8 1 1 8" />
          </svg></button>}
        {editing ? <textarea ref={input} aria-label="Personal note" placeholder="Add a note…" rows={3}
          value={buffer} readOnly={busy} onInput={(event) => setBuffer(event.currentTarget.value)} />
          : <button class="annotation-body" ref={trigger} type="button" onClick={() => setBuffer(note.text)}>
            <span class="annotation-text">{note.text}</span>
            <span class="annotation-glyph"><NoteIcon /><span class="annotation-visually-hidden">Open note: {note.text}</span></span>
          </button>}
        {error && <div class="annotation-error" role="alert">{error}
          {editing && <button type="button" onClick={() => void persist()}>Retry save</button>}
        </div>}
      </div>
    </div>
  );
}
