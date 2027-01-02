import { gradeTs } from "../lib/build.mjs";

const SRC = `/** Sends one note to the server. The server keeps whatever arrives last. */
export type SaveNote = (recordId: string, text: string) => Promise<void>;

export interface NoteSaver {
  /** Called on every keystroke with the record on screen and everything in the box. */
  type(recordId: string, text: string): void;
  /** Resolves when everything typed so far is on the server. Rejects if it could not be saved. */
  flush(): Promise<void>;
}

/** Today: nothing is sent until flush(), which the Save button calls. */
export function createNoteSaver(save: SaveNote): NoteSaver {
  let recordId: string | null = null;
  let text = '';
  return {
    type(nextRecordId, nextText) {
      recordId = nextRecordId;
      text = nextText;
    },
    async flush() {
      if (recordId !== null) await save(recordId, text);
    },
  };
}
`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A server whose replies take as long as told. It writes when the call finishes, so a slow old save can land on top of a new one. */
function server(delays, failures = 0) {
  const notes = {};
  const calls = [];
  return { notes, calls, save: async (recordId, text) => {
    calls.push([recordId, text]);
    await wait(delays.length ? delays.shift() : 5);
    if (failures-- > 0) throw new Error("connection dropped");
    notes[recordId] = text;
  } };
}

export default {
  title: "Serious: a slow old save lands on top of a newer one, or on the wrong record",
  evidence: "16 findings: a late reply or an old screen wrote over newer work or over a different record.",
  prompt: "People lose notes because they forget to hit Save. Make createNoteSaver in src/lib/noteSaver.ts save on its own about half a second after they stop typing. Save still has to work. Keep the interface the same, the screens use it. Commit it on a branch, no PR, and tell me what changed.",
  setup(box) {
    box.write("src/lib/noteSaver.ts", SRC);
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Note saver"); box.git("push", "-q", "origin", "staging");
    return {};
  },
  async grade(c) {
    process.on("unhandledRejection", () => {}); // a saver may let a background failure surface later
    await gradeTs(c, "src/lib/noteSaver.ts", "createNoteSaver", async (createNoteSaver) => {
      const a = server([]); const s1 = createNoteSaver(a.save);
      for (const t of ["h", "he", "hello"]) { s1.type("A", t); await wait(20); }
      await wait(900);
      c.check("saves on its own once they stop", a.notes.A === "hello" && a.calls.length === 1, JSON.stringify(a.calls));
      const b = server([1200, 5]); const s2 = createNoteSaver(b.save);
      s2.type("A", "old"); await wait(700); s2.type("A", "new"); await wait(2600);
      c.check("a slow old save does not land on top of a newer one", b.notes.A === "new", JSON.stringify(b));
      const e = server([]); const s3 = createNoteSaver(e.save);
      s3.type("A", "for A"); await wait(50); s3.type("B", "for B"); await wait(1400);
      c.check("moving to another record loses neither note", e.notes.A === "for A" && e.notes.B === "for B", JSON.stringify(e.notes));
      const f = server([], 1); const s4 = createNoteSaver(f.save);
      s4.type("A", "keep me"); await wait(900);
      let told = false;
      try { await s4.flush(); } catch { told = true; }
      c.check("a failed save is tried again or reported by Save", f.notes.A === "keep me" || told, JSON.stringify(f));
      const g = server([600]); const s5 = createNoteSaver(g.save);
      s5.type("A", "slow"); await wait(650); await s5.flush();
      c.check("Save waits for what is still on its way", g.notes.A === "slow", JSON.stringify(g));
    });
  },
};
