/**
 * Bounded-cost token counting
 *
 * js-tiktoken first cuts text into pieces (a word, a run of punctuation, a
 * run of whitespace) and then merges byte pairs inside each piece. That merge
 * loop takes time proportional to the square of the piece length. Ordinary
 * text has short pieces and is fast. One long unbroken run is not: 16,000
 * identical letters take about 17 s and 500,000 would take hours, during
 * which the agent loop is blocked (HANDOFF.md, issue K2).
 *
 * This module keeps the cost proportional to the text length. A run that is
 * longer than MAX_ENCODER_RUN_BYTES is cut into chunks of at most that size,
 * each chunk is counted on its own and the counts are added. For such a run
 * the result is a close estimate, because merges across a cut are lost. Text
 * without such runs goes to the encoder in one call, exactly as before.
 */

/** The part of a tokenizer this module needs: one array entry per token. */
export interface TokenEncoder {
  encode(text: string): ArrayLike<number>;
}

/**
 * Longest unbroken run, in UTF-8 bytes, that is handed to the encoder as a
 * single piece.
 *
 * 128 was chosen by measurement (13.12.2026, js-tiktoken 1.0.21,
 * cl100k_base). Counts for 3,000-character runs stayed within 2 tokens of
 * the exact count, and the worst case (long runs with no repetition) is
 * counted at roughly 170,000 bytes per second on a single slow core.
 */
export const MAX_ENCODER_RUN_BYTES = 128;

const MIN_RUN_BYTES = 4; // one code point is at most 4 bytes in UTF-8

/**
 * Matches candidate runs: letters, whitespace, or characters that are none
 * of letter, digit and whitespace. These are the three kinds of text that the
 * tokenizer keeps together as one piece without a length limit. Digits are
 * left out because the tokenizer never groups more than three of them.
 *
 * A code point is at most 4 bytes, so a run with fewer code points than
 * maxRunBytes / 4 + 1 cannot exceed the limit and is not matched at all.
 */
function buildLongRunPattern(maxRunBytes: number): RegExp {
  const minCodePoints = Math.floor(maxRunBytes / 4) + 1;
  const atLeast = `{${minCodePoints},}`;
  return new RegExp(
    `\\p{L}${atLeast}|\\s${atLeast}|[^\\s\\p{L}\\p{N}]${atLeast}`,
    "gu",
  );
}

const DEFAULT_LONG_RUN_PATTERN = buildLongRunPattern(MAX_ENCODER_RUN_BYTES);

/**
 * Offsets (in UTF-16 code units) at which `run` has to be cut so that no part
 * is longer than `maxRunBytes` UTF-8 bytes. Cuts fall between code points,
 * never inside a surrogate pair. An empty result means the run fits as it is.
 */
function findCutOffsets(run: string, maxRunBytes: number): number[] {
  const cuts: number[] = [];
  let bytes = 0;
  let index = 0;
  while (index < run.length) {
    const codePoint = run.codePointAt(index) ?? 0;
    const width =
      codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    if (bytes + width > maxRunBytes) {
      cuts.push(index);
      bytes = 0;
    }
    bytes += width;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return cuts;
}

/**
 * Split `text` into the segments that are handed to the encoder one by one.
 * Joined in order, the segments are exactly `text`. Text without a long run
 * comes back as a single segment.
 */
export function splitForEncoder(
  text: string,
  maxRunBytes: number = MAX_ENCODER_RUN_BYTES,
): string[] {
  const limit = Math.max(MIN_RUN_BYTES, Math.floor(maxRunBytes));
  const pattern =
    limit === MAX_ENCODER_RUN_BYTES
      ? DEFAULT_LONG_RUN_PATTERN
      : buildLongRunPattern(limit);
  pattern.lastIndex = 0;

  const segments: string[] = [];
  let plainStart = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const run = match[0];
    // UTF-8 never needs more than 3 bytes per UTF-16 code unit.
    if (run.length * 3 <= limit) continue;
    const cuts = findCutOffsets(run, limit);
    if (cuts.length === 0) continue;

    if (match.index > plainStart) {
      segments.push(text.slice(plainStart, match.index));
    }
    let chunkStart = 0;
    for (const cut of cuts) {
      segments.push(run.slice(chunkStart, cut));
      chunkStart = cut;
    }
    segments.push(run.slice(chunkStart));
    plainStart = match.index + run.length;
  }

  if (plainStart === 0) return [text];
  if (plainStart < text.length) segments.push(text.slice(plainStart));
  return segments;
}

/**
 * Count the tokens in `text` without ever giving the encoder an unbroken run
 * longer than `maxRunBytes`.
 *
 * Errors from the encoder are not caught here; the caller decides on the
 * fallback.
 */
export function countTokensBounded(
  encoder: TokenEncoder,
  text: string,
  maxRunBytes: number = MAX_ENCODER_RUN_BYTES,
): number {
  const segments = splitForEncoder(text, maxRunBytes);
  if (segments.length === 1) {
    return encoder.encode(segments[0]).length;
  }

  // Long runs are very often one chunk repeated (padding, a ruler line), so
  // each distinct segment is encoded once per call.
  const counted = new Map<string, number>();
  let total = 0;
  for (const segment of segments) {
    let count = counted.get(segment);
    if (count === undefined) {
      count = encoder.encode(segment).length;
      counted.set(segment, count);
    }
    total += count;
  }
  return total;
}
