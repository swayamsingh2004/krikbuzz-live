// The guardrail that stops generated text from inventing stats.
//
// Every number in a model's output must appear in the facts it was given
// (or in the user's own question). If one does not, the output is thrown
// away and the caller uses its deterministic answer instead. This is a
// mechanical check, not a prompt request, so it holds even when the model
// ignores its instructions.

// Any run of digits counts, even glued to letters ("999th", "4s", "T20"),
// so ordinals or suffixes cannot smuggle a number past the check.
const NUM_RE = /(?<![\d.])\d+(?:\.\d+)?/g;

const WORD_NUMBERS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
};

export function numbersIn(text) {
  const out = [];
  const s = String(text ?? '');
  for (const m of s.matchAll(NUM_RE)) out.push(m[0]);
  for (const m of s.toLowerCase().matchAll(/\b[a-z]+\b/g)) if (m[0] in WORD_NUMBERS) out.push(String(WORD_NUMBERS[m[0]]));
  return out;
}

function canon(n) {
  const x = Number(n);
  return Number.isFinite(x) ? String(Math.round(x * 100) / 100) : String(n);
}

/** Every number reachable in a facts object, in the forms a sentence would use. */
export function allowedNumbers(facts, extraText = '') {
  const set = new Set();
  const add = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      set.add(canon(v));
      set.add(canon(Math.round(v * 10) / 10));
      set.add(canon(Math.round(v)));
    } else if (typeof v === 'string') {
      for (const n of numbersIn(v)) set.add(canon(n));
    }
  };
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    else add(v);
  };
  walk(facts);
  for (const n of numbersIn(extraText)) set.add(canon(n));
  return set;
}

/** { ok, invented: [...] } — ok only if no number is unsupported by the facts. */
export function checkGrounded(text, facts, extraText = '') {
  const allowed = allowedNumbers(facts, extraText);
  const invented = numbersIn(text).filter((n) => !allowed.has(canon(n)));
  return { ok: invented.length === 0, invented };
}
