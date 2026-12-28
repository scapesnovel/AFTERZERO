/** The questions AFTERZERO may put to the one local model in a round (E4c.3, rule two), shared out so that no source, no ad and no model that
 * is away keeps it from the others. What they are and what becomes of an answer is in judge.ts. */
import { readJudgment, type Ask } from "./judge.js";
import type { WorkRegistry } from "./protected-store.js";

/** The most questions to the model in one round. The next round goes on with the others. */
export const QUESTIONS_PER_ROUND = 24;
/** A call that fails may have lasted a minute and a half, so it counts for four: a model that is away is asked six times in a round at most. */
const FAILED_CALL = 4;
const MINUTE = 60_000;
/** Words the model could not answer: how many of them one source may ask about again in a round without a readable answer in between, and how
 * long they wait: 15 minutes, then twice as long each time, at most four hours. A wait ends ten minutes early, because the question came some
 * minutes after its round began. */
const AGAIN = 3, pause = (times: number) => (Math.min(15 * 2 ** (times - 1), 240) - 10) * MINUTE;

/** Kept while the program runs: the turn each source last had, and that of words without an answer because the model was away. */
const turns = new WeakMap<WorkRegistry, Map<string, number>>();
/** Kept with it: the words blamed in a round in which something was readable, and when that last was so. A blame from a round of pure nonsense
 * says nothing about the words once the model makes sense again, and after a restart every blame counts as one of those. */
const recovery = new WeakMap<WorkRegistry, { firm: Set<string>; senseMs: number }>();
let turn = 0;

export class Questions {
  asked = 0;
  readonly #memory: WorkRegistry["memory"];
  readonly #call: Ask;
  readonly #turns: Map<string, number>;
  readonly #recovery: { firm: Set<string>; senseMs: number };
  /** The words asked about in this round. */
  readonly #words = new Set<string>();
  #used = 0; #start = 0; #share = 0; #again = 0; #last = ""; #answered = false; #sense = false; #away = false;
  constructor(registry: WorkRegistry, call: Ask) {
    this.#memory = registry.memory; this.#call = call; this.#turns = turns.get(registry) ?? new Map<string, number>();
    turns.set(registry, this.#turns);
    this.#recovery = recovery.get(registry) ?? { firm: new Set<string>(), senseMs: 0 };
    recovery.set(registry, this.#recovery);
  }

  /** The source whose turn is longest ago comes first. */
  order<T extends { readonly source: string }>(due: readonly T[]): T[] {
    const last = ({ source }: T) => this.#turns.get(source) ?? 0;
    return [...due].sort((a, b) => last(a) - last(b));
  }
  /** Each source gets its share of the questions, and what one leaves goes to the next. One that finds none left keeps its place in the row. */
  begin(source: string, sources: number): void {
    this.#start = this.#used; this.#share = this.#used + Math.ceil((QUESTIONS_PER_ROUND - this.#used) / sources); this.#again = 0;
    if (this.#used < QUESTIONS_PER_ROUND) this.#turns.set(source, ++turn);
  }
  /** Words nobody has asked about come first, then those that waited for the model, the longest first, then those that it could not answer. */
  sort<T>(page: readonly T[], keyOf: (each: T) => string): T[] {
    return page.map(each => { const key = keyOf(each); return { each, missed: Math.sign(this.#memory.misses(key).times), last: this.#turns.get(key) ?? 0 }; })
      .sort((a, b) => a.missed - b.missed || a.last - b.last).map(({ each }) => each);
  }
  /** Whether there is a question for these words at this moment. */
  may(key: string): boolean {
    if (this.#away || this.#used >= this.#share || this.#words.has(key)) return false;
    const { times, lastMs } = this.#memory.misses(key);
    if (times || this.#turns.has(key)) {
      // Not the first try. It leaves room for a question further down, and until the model has answered something a few show whether it is back.
      if (this.#used > this.#start && this.#used + FAILED_CALL >= this.#share) return false;
      if (times && (this.#recovery.firm.has(key) || lastMs >= this.#recovery.senseMs) && Date.now() < lastMs + pause(times)) return false;
      if ((times || !this.#answered) && ++this.#again > AGAIN) return false;
    }
    this.#used++; this.asked++; this.#last = key; this.#words.add(key);
    return true;
  }
  readonly ask: Ask = async (messages, signal) => {
    try {
      const text = await this.#call(messages, signal);
      this.#answered = true;
      if (readJudgment(text)) {
        this.#sense = true; this.#recovery.senseMs = Date.now(); this.#again = 0;
      }
      return text;
    } catch (error) {
      this.#used += FAILED_CALL - 1;
      this.#away = (error as NodeJS.ErrnoException).code === "ECONNREFUSED"; // Nothing runs there, and no other question helps.
      if (this.#away || signal?.aborted) this.#words.delete(this.#last); // The words have nothing to do with it.
      throw error;
    }
  };
  /** Words without an answer are to blame when the model was there in this round. Otherwise they keep their place in the row. */
  end(): void {
    for (const key of this.#words) {
      if (this.#memory.get(key)) continue;
      if (this.#answered) {
        this.#memory.missed(key);
        if (this.#sense) this.#recovery.firm.add(key); else this.#recovery.firm.delete(key);
      } else this.#turns.set(key, ++turn);
    }
  }
}
