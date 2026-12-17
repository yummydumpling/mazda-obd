// Picks the serial-style characteristics of a BLE OBD adapter. Pure logic, so it can be tested in Node.

const long = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;

// Known adapters: [service, notify, write]
const KNOWN = [
  [long('fff0'), long('fff1'), long('fff2')],
  [long('ffe0'), long('ffe1'), long('ffe1')],
  [long('18f0'), long('2af0'), long('2af1')],
  ['e7810a71-73ae-499d-8c15-faa9aef0c3f2', 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f'],
  ['6e400001-b5a3-f393-e0a9-e50e24dcca9e', '6e400003-b5a3-f393-e0a9-e50e24dcca9e', '6e400002-b5a3-f393-e0a9-e50e24dcca9e'],
];

/** Chrome only lets the page see services listed here when the device is requested. */
export const OBD_SERVICES = KNOWN.map(([service]) => service);

const canNotify = (c) => c.notify || c.indicate;
const canWrite = (c) => c.write || c.writeWithoutResponse;

/**
 * services: [{ uuid, characteristics: [{ uuid, notify, indicate, write, writeWithoutResponse }] }]
 * Returns every workable { service, notify, write } choice, best first.
 */
export function pickCharacteristics(services) {
  const picks = [];
  const add = (service, notify, write) => {
    if (!picks.some((p) => p.service === service && p.notify === notify && p.write === write)) picks.push({ service, notify, write });
  };
  for (const [su, nu, wu] of KNOWN) {
    const s = services.find((x) => x.uuid === su);
    const n = s?.characteristics.find((c) => c.uuid === nu && canNotify(c));
    const w = s?.characteristics.find((c) => c.uuid === wu && canWrite(c));
    if (n && w) add(su, nu, wu);
  }
  for (const s of services) {
    for (const n of s.characteristics.filter(canNotify)) {
      for (const w of s.characteristics.filter(canWrite)) add(s.uuid, n.uuid, w.uuid);
    }
  }
  return picks;
}
