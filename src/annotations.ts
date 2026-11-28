export interface NoteAnchor {
  sectionId: number;
  page: number;
  y: number;
}

export interface Annotation extends NoteAnchor {
  id: string;
  courseId: string;
  documentKey: string;
  text: string;
}

let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("lecture-study-annotations", 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      const annotations = db.createObjectStore("annotations", { keyPath: "id" });
      annotations.createIndex("document", ["courseId", "documentKey"]);

      if (oldVersion === 1) {
        // Copy and retire the section-keyed store in the same upgrade transaction.
        const migration = request.transaction!.objectStore("notes").openCursor();
        migration.onsuccess = () => {
          const cursor = migration.result;
          if (!cursor) {
            db.deleteObjectStore("notes");
            return;
          }
          annotations.add({ ...cursor.value, id: `legacy:${JSON.stringify(cursor.primaryKey)}` });
          cursor.continue();
        };
      }
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      db.onclose = () => { database = undefined; };
      resolve(db);
    };
  }).catch((error) => {
    database = undefined;
    throw error;
  });
  return database;
}

/** Load this browser's annotations for one course document. */
export async function loadAnnotations(courseId: string, documentKey: string): Promise<Annotation[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction("annotations").objectStore("annotations").index("document").getAll([courseId, documentKey]);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Upsert an annotation, or delete its record when requested. */
export async function writeAnnotation(note: Annotation, remove: boolean): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("annotations", "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    const store = transaction.objectStore("annotations");
    if (remove) store.delete(note.id);
    else store.put(note);
  });
}
