import type { ComponentChildren } from "preact";
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { Doc } from "../db";
import { data, highlighted, query, scrollTarget, selectSection } from "../store";
import { loadAnnotations, writeAnnotation, type Annotation, type NoteAnchor } from "../annotations";
import { AnnotationRail, NoteIcon } from "./AnnotationRail";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const zoomLevels = [100, 125, 150, 175, 200, 250, 300];

interface AnnotationMenu {
  anchor: NoteAnchor;
  trigger: HTMLButtonElement;
  x: number;
  y: number;
}

/** Render a PDF with section navigation and locally stored annotations. */
export function PdfView({ doc, courseId, annotationSlot }: {
  doc: Doc;
  courseId: string;
  annotationSlot: HTMLSpanElement | null;
}) {
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [zoomIndex, setZoomIndex] = useState(0);
  const [pageWidth, setPageWidth] = useState(0);
  const [columnWidth, setColumnWidth] = useState(0);
  const zoomAnchor = useRef<{ page: HTMLElement; y: number; viewY: number } | null>(null);
  const [notes, setNotes] = useState<Map<string, Annotation> | null>(null);
  const [noteError, setNoteError] = useState(false);
  const [menu, setMenu] = useState<AnnotationMenu | null>(null);
  const [editor, setEditor] = useState<Annotation | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const editorTrigger = useRef<HTMLButtonElement>(null);
  const clickedAnchor = useRef<NoteAnchor | null>(null);
  const docData = data.value;
  const selection = query.value;
  const selectedId = selection?.kind === "section" ? selection.sectionId : null;
  const zoom = zoomLevels[zoomIndex];

  useLayoutEffect(() => {
    const documentBox = root.current;
    if (err || !documentBox || !toolbar.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const setWidth = entry.target === documentBox ? setPageWidth : setColumnWidth;
        setWidth(entry.contentRect.width);
      }
    });
    observer.observe(documentBox);
    observer.observe(toolbar.current);
    return () => observer.disconnect();
  }, [err]);

  /** Preserve the vertical reading position when zoom changes. */
  function changeZoom(nextIndex: number) {
    const scroller = root.current?.closest("main");
    if (!scroller || !toolbar.current || nextIndex === zoomIndex) return;
    const viewY = toolbar.current.getBoundingClientRect().bottom + 12;
    for (const page of root.current!.querySelectorAll<HTMLElement>(".page")) {
      const rect = page.getBoundingClientRect();
      if (rect.bottom <= viewY || !rect.width || !rect.height) continue;
      zoomAnchor.current = {
        page, viewY,
        y: (viewY - rect.top) / rect.height,
      };
      break;
    }
    setMenu(null);
    setZoomIndex(nextIndex);
  }

  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const scroller = root.current?.closest("main");
    if (!anchor || !scroller) return;
    const rect = anchor.page.getBoundingClientRect();
    scroller.scrollTop += rect.top + anchor.y * rect.height - anchor.viewY;
  }, [zoom]);

  useLayoutEffect(() => {
    const documentBox = root.current;
    const scroller = documentBox?.closest("main");
    if (!documentBox || !scroller) return;

    // The zoomed layout has equal gutters, so its midpoint is the page midpoint.
    scroller.scrollLeft = zoom === 100 ? 0 : (scroller.scrollWidth - scroller.clientWidth) / 2;
  }, [zoom, columnWidth, err]);

  useEffect(() => {
    let cancelled = false;
    loadAnnotations(courseId, doc.pdf_key).then(
      (records) => {
        if (!cancelled) setNotes(new Map(records.map((record) => [record.id, record])));
      },
      () => { if (!cancelled) setNoteError(true); },
    );
    return () => { cancelled = true; };
  }, [courseId, doc.pdf_key]);

  useLayoutEffect(() => {
    if (!menu) return;
    menuButton.current?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      if (event.target !== menuButton.current) setMenu(null);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menu]);

  function openEditor(anchor: NoteAnchor, trigger: HTMLButtonElement) {
    if (!notes || editor) return;
    editorTrigger.current = trigger;
    setMenu(null);
    const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
    setEditor({ ...anchor, id, courseId, documentKey: doc.pdf_key, text: "" });
  }

  function closeDraft(restoreFocus: boolean) {
    setEditor(null);
    if (restoreFocus) requestAnimationFrame(() => editorTrigger.current?.focus({ preventScroll: true }));
  }

  async function saveNote(note: Annotation, remove: boolean) {
    await writeAnnotation(note, remove);
    setNotes((current) => {
      const updated = new Map(current);
      if (remove) updated.delete(note.id);
      else updated.set(note.id, note);
      return updated;
    });
    if (editor?.id === note.id) closeDraft(false);
  }

  useEffect(() => {
    let cancelled = false;
    setPdf(null); setErr(null);
    const task = pdfjs.getDocument({ url: doc.pdf_url });
    task.promise.then((p) => !cancelled && setPdf(p), (e) => !cancelled && setErr(String(e)));
    return () => { cancelled = true; task.destroy(); };
  }, [doc.pdf_url]);

  const target = scrollTarget.value;
  useEffect(() => {
    if (!target || target.docId !== doc.id || scrollTarget.peek() !== target) return;
    // The overlay exists before the PDF page is painted.
    const el = root.current?.querySelector(`[data-section="${target.sectionId}"]`);
    if (!el) return;
    el.scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      block: "center",
    });
    scrollTarget.value = null;
  }, [target, doc.id]);

  // Search selection has no pointer anchor, so use the first region of that section.
  let selectedAnchor: NoteAnchor | null = null;
  if (selectedId !== null && docData?.sections.get(selectedId)?.doc_id === doc.id) {
    if (clickedAnchor.current?.sectionId === selectedId) {
      selectedAnchor = clickedAnchor.current;
    } else {
      for (let page = 0; page < doc.pages.length; page++) {
        const region = docData.regionsByDocPage.get(`${doc.id}:${page}`)?.find((r) => r.section_id === selectedId);
        if (!region) continue;
        selectedAnchor = { sectionId: selectedId, page, y: region.y0 };
        break;
      }
    }
  }

  const byPage = new Map<number, Annotation[]>();
  for (const note of notes?.values() ?? []) {
    if (!docData?.sections.has(note.sectionId)) continue;
    if (!byPage.has(note.page)) byPage.set(note.page, []);
    byPage.get(note.page)!.push(note);
  }

  if (editor) {
    if (!byPage.has(editor.page)) byPage.set(editor.page, []);
    byPage.get(editor.page)!.push(editor);
  }

  if (err) return <div class="pdf-error">Couldn't load {doc.title}: {err}</div>;
  return (
    <>
      <div class="pdf-zoom" ref={toolbar} role="group" aria-label="PDF zoom">
        <button class="icon-btn" type="button" aria-label="Zoom out" title="Zoom out"
          disabled={zoomIndex === 0} onClick={() => changeZoom(zoomIndex - 1)}>−</button>
        <button class="icon-btn pdf-zoom-reset" type="button" aria-label={`Fit to width (current zoom ${zoom}%)`}
          title="Fit to width" onClick={() => changeZoom(0)}>{zoom}%</button>
        <button class="icon-btn" type="button" aria-label="Zoom in" title="Zoom in"
          disabled={zoomIndex === zoomLevels.length - 1} onClick={() => changeZoom(zoomIndex + 1)}>+</button>
      </div>
      <div class="pdf" ref={root} data-zoomed={zoom > 100}
        style={{ "--pdf-scale": zoom / 100, "--pdf-column-width": `${columnWidth}px` }}>
        {noteError && <div class="annotation-error" role="status">Personal notes are unavailable in this browser.</div>}
        {doc.pages.map((p, i) => (
          <Page key={i} doc={doc} index={i} pdf={pdf} w={p.w} h={p.h} cssWidth={pageWidth}
            onSelect={(anchor) => { clickedAnchor.current = anchor; selectSection(anchor.sectionId); }}
            onMenu={notes && !editor ? (next) => {
              setMenu(next);
              return true;
            } : null}>
            {byPage.has(i) && <AnnotationRail notes={byPage.get(i)!} height={p.h}
              draftId={editor?.id} save={saveNote} closeDraft={closeDraft} />}
          </Page>
        ))}
        {annotationSlot && selectedAnchor && createPortal(
          <button class="excerpt-toggle" type="button" disabled={!notes || !!editor}
            aria-label="Add note" title="Add note"
            onClick={(event) => openEditor(selectedAnchor, event.currentTarget)}>
            <NoteIcon add />
          </button>, annotationSlot)}
        {menu && (
          <div class="annotation-menu" style={{ "--menu-x": `${menu.x}px`, "--menu-y": `${menu.y}px` }}>
            <button type="button" ref={menuButton}
              onBlur={() => setMenu(null)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                setMenu(null);
                menu.trigger.focus({ preventScroll: true });
              }}
              onClick={() => openEditor(menu.anchor, menu.trigger)}>
              Add note
            </button>
          </div>
        )}
      </div>
    </>
  );
}

function Page({ doc, index, pdf, w, h, cssWidth, children, onSelect, onMenu }: {
  doc: Doc;
  index: number;
  pdf: pdfjs.PDFDocumentProxy | null;
  w: number;
  h: number;
  cssWidth: number;
  children: ComponentChildren;
  onSelect: (anchor: NoteAnchor) => void;
  onMenu: ((menu: AnnotationMenu) => boolean) | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), {
      root: box.current!.closest("main"), rootMargin: "800px 0px",
    });
    io.observe(box.current!);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current!;
    if (!visible || !pdf || !cssWidth) {
      // Release offscreen bitmaps so zooming long documents stays within memory limits.
      c.width = 0;
      c.height = 0;
      return;
    }
    let task: ReturnType<pdfjs.PDFPageProxy["render"]> | undefined;
    let cancelled = false;
    pdf.getPage(index + 1).then((page) => {
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(
        cssWidth * Math.min(window.devicePixelRatio || 1, 2) / base.width,
        Math.sqrt(8_000_000 / (base.width * base.height)),
      );
      const viewport = page.getViewport({ scale });
      c.width = Math.floor(viewport.width);
      c.height = Math.floor(viewport.height);
      task = page.render({ canvas: c, viewport });
      return task.promise;
    }).catch((error) => { if (!cancelled) console.error("PDF page render failed", error); });
    return () => { cancelled = true; task?.cancel(); };
  }, [visible, pdf, cssWidth, index]);

  const regions = data.value?.regionsByDocPage.get(`${doc.id}:${index}`) ?? [];
  const hl = highlighted.value;
  const q = query.value;
  const selected = q?.kind === "section" ? q.sectionId : null;

  return (
    <div class="page" data-page={index} ref={box} style={{ aspectRatio: `${w} / ${h}` }}>
      <canvas ref={canvas} />
      {regions.map((r) => {
        const anchor = { sectionId: r.section_id, page: index, y: r.y0 };
        const sec = data.value!.sections.get(r.section_id)!;
        const cls = ["overlay",
          sec.title.startsWith("Equation (") && "equation",
          r.section_id === selected && "selected",
          hl.has(r.section_id) && r.section_id !== selected && "hit"].filter(Boolean).join(" ");
        return (
          <button
            key={`${r.section_id}:${r.y0}`}
            class={cls}
            data-section={r.section_id}
            title={`${sec.number} ${sec.title}`}
            style={{
              // Extend the overlay past the text so the inset highlight sits in the margin.
              left: `calc(${(100 * r.x0) / w}% - 5px)`, top: `${(100 * r.y0) / h}%`,
              width: `calc(${(100 * (r.x1 - r.x0)) / w}% + 10px)`, height: `${(100 * (r.y1 - r.y0)) / h}%`,
            }}
            type="button"
            onClick={() => onSelect(anchor)}
            onContextMenu={(event) => {
              if (!onMenu) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              const fraction = (event.clientY - bounds.top) / bounds.height;
              const y = event.clientY ? r.y0 + Math.min(1, Math.max(0, fraction)) * (r.y1 - r.y0) : r.y0;
              if (onMenu({
                anchor: { ...anchor, y }, trigger: event.currentTarget,
                x: event.clientX || bounds.left, y: event.clientY || Math.max(bounds.top, 8),
              })) event.preventDefault();
            }}
            onKeyDown={(event) => {
              if (!onMenu || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              if (onMenu({ anchor, trigger: event.currentTarget, x: bounds.left, y: Math.max(bounds.top, 8) })) {
                event.preventDefault();
              }
            }}
          />
        );
      })}
      {children}
    </div>
  );
}
