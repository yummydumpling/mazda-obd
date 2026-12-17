// Minimal stand-in for node:test, used only by tests/index.html.
const tests = [];
export default function test(name, fn) {
  tests.push({ name, fn });
}

export async function run() {
  const list = document.getElementById('results');
  let failed = 0;
  for (const { name, fn } of tests) {
    const li = document.createElement('li');
    try {
      await fn();
      li.textContent = `ok: ${name}`;
    } catch (e) {
      failed++;
      li.className = 'fail';
      li.textContent = `FAILED: ${name}\n${e.stack ?? e}`;
    }
    list.append(li);
  }
  document.getElementById('summary').textContent = failed ? `${failed} of ${tests.length} tests failed` : `All ${tests.length} tests passed`;
}
