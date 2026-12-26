/** Real process helper. A selected checkpoint blocks on stdin until its parent resumes or kills it. */
import { readSync, writeSync } from "node:fs";
import { createDatabase } from "../state/database.js";
import { readSource } from "../economy/work/find.js";
import { rulesFor } from "./work-rules-fixture.js";

const [file, origin, clock, stop = ""] = process.argv.slice(2);
Date.now = () => Number(clock);
const state = createDatabase(file!);
let pending = "", page = 0;
function checkpoint(label: string) {
  if (stop !== label) return;
  writeSync(1, `CHECK ${label}\n`);
  readSync(0, Buffer.alloc(1), 0, 1, null);
}
const prepare = state.raw.prepare.bind(state.raw);
state.raw.prepare = new Proxy(prepare, {
  apply(target, receiver, args: [string]) {
    const statement: unknown = Reflect.apply(target, receiver, args);
    if (!args[0].startsWith("INSERT INTO work_")) return statement;
    return new Proxy(statement as object, {
      get(object, key) {
        const value: unknown = Reflect.get(object, key);
        if (key !== "run" || typeof value !== "function") return typeof value === "function" ? value.bind(object) : value;
        return (...bindings: unknown[]) => {
          const row = bindings[0] as { state?: string };
          if (args[0].startsWith("INSERT INTO work_reads")) {
            if (row.state === "started") pending = "start";
            if (row.state === "ended") { pending = "end"; checkpoint("before-end"); }
          }
          if (args[0].startsWith("INSERT INTO work_requests")) {
            pending = `page-${++page}`; checkpoint(`before-${pending}`);
          }
          return Reflect.apply(value, object, bindings);
        };
      },
    });
  },
});
const transaction = state.raw.transaction.bind(state.raw);
state.raw.transaction = new Proxy(transaction, {
  apply(target, receiver, args: unknown[]) {
    const wrapped = Reflect.apply(target, receiver, args) as object;
    return new Proxy(() => {}, {
      apply(_target, receiver, bindings: unknown[]) {
        return Reflect.apply(wrapped as (...args: unknown[]) => unknown, receiver, bindings);
      },
      get(_object, key) {
        const value: unknown = Reflect.get(wrapped, key);
        if (typeof value !== "function") return value;
        return (...bindings: unknown[]) => {
          const result: unknown = Reflect.apply(value, wrapped, bindings);
          if (pending) { const label = pending; pending = ""; checkpoint(`after-${label}`); }
          return result;
        };
      },
    });
  },
});
checkpoint("launch");
try {
  const result = await readSource(state.raw, () => rulesFor(origin!));
  writeSync(1, `RESULT ${JSON.stringify(result)}\n`);
} finally { state.close(); }
