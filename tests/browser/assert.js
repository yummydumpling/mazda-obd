// Minimal stand-in for node:assert/strict, used only by tests/index.html.
const show = (v) => JSON.stringify(v);

function same(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

export default {
  ok(v, message) {
    if (!v) throw new Error(message ?? `expected a truthy value, got ${show(v)}`);
  },
  equal(a, b, message) {
    if (!Object.is(a, b)) throw new Error(`${message ? `${message}: ` : ''}expected ${show(b)}, got ${show(a)}`);
  },
  deepEqual(a, b, message) {
    if (!same(a, b)) throw new Error(`${message ? `${message}: ` : ''}expected ${show(b)}, got ${show(a)}`);
  },
  async rejects(promise, check) {
    let error;
    try {
      await promise;
    } catch (e) {
      error = e;
    }
    if (!error) throw new Error('expected a rejection');
    if (check && !check(error)) throw new Error(`rejected with the wrong error: ${error.stack ?? error}`);
  },
};
