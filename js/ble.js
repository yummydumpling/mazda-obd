// Web Bluetooth transport for ElmSession.
import { OBD_SERVICES, pickCharacteristics } from './obd/ble-pick.js';

const CHUNK = 20; // bytes per write: the largest payload every BLE adapter accepts
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Why Web Bluetooth cannot be used here, or null if it can. */
export function bluetoothProblem() {
  if (!window.isSecureContext) return 'Bluetooth needs a secure page. Open the app through its https:// address.';
  if (/iPhone|iPad|iPod/.test(navigator.userAgent)) return 'iPhones and iPads do not support Web Bluetooth. Use Chrome on an Android tablet or phone.';
  if (!navigator.bluetooth) return 'This browser does not support Web Bluetooth. Use Chrome on an Android tablet or phone.';
  return null;
}

export const requestAdapter = () => navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: OBD_SERVICES });

export class BleTransport {
  onData = null;
  onClose = null;
  #closed = false;

  constructor(device, log) {
    this.device = device;
    this.log = log;
    this.name = device.name || 'Unnamed adapter';
    this.handleDisconnect = () => this.#finish();
    this.handleData = (e) => this.onData?.(this.decoder.decode(e.target.value));
    this.decoder = new TextDecoder('latin1');
  }

  /** Connect and list the usable characteristic pairs in `picks`, best first. */
  async open() {
    this.device.addEventListener('gattserverdisconnected', this.handleDisconnect);
    let server;
    // The first GATT connection often fails on Android, so try a few times.
    for (let attempt = 1; !server; attempt++) {
      try {
        server = await this.device.gatt.connect();
      } catch (e) {
        this.log(`Bluetooth connection attempt ${attempt} failed: ${e.message}`);
        if (attempt >= 3) throw new Error('Could not connect to the adapter. Is it plugged in, and not in use by another app?');
        await sleep(800);
      }
    }
    this.byUuid = new Map();
    const services = [];
    for (const s of await server.getPrimaryServices()) {
      const chars = await s.getCharacteristics().catch(() => []);
      services.push({ uuid: s.uuid, characteristics: chars.map(({ uuid, properties: p }) => ({ uuid, notify: p.notify, indicate: p.indicate, write: p.write, writeWithoutResponse: p.writeWithoutResponse })) });
      for (const c of chars) this.byUuid.set(`${s.uuid}/${c.uuid}`, c);
    }
    this.picks = pickCharacteristics(services);
    this.log(`Services found: ${services.map((s) => s.uuid).join(', ') || 'none'}`);
    if (!this.picks.length) throw new Error('This device has no known OBD service. Was the right device chosen? A classic-Bluetooth (not BLE) adapter will not work.');
  }

  /** Start talking through one of `picks`. */
  async use(pick) {
    await this.notifyChar?.stopNotifications().catch(() => {});
    this.notifyChar?.removeEventListener('characteristicvaluechanged', this.handleData);
    this.notifyChar = this.byUuid.get(`${pick.service}/${pick.notify}`);
    this.writeChar = this.byUuid.get(`${pick.service}/${pick.write}`);
    this.notifyChar.addEventListener('characteristicvaluechanged', this.handleData);
    await this.notifyChar.startNotifications();
    this.log(`Using service ${pick.service}, notify ${pick.notify}, write ${pick.write}`);
  }

  async send(text) {
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const part = bytes.slice(i, i + CHUNK);
      if (this.writeChar.properties.writeWithoutResponse) await this.writeChar.writeValueWithoutResponse(part);
      else await this.writeChar.writeValueWithResponse(part);
    }
  }

  close() {
    if (this.device.gatt.connected) this.device.gatt.disconnect();
    this.#finish();
  }

  #finish() {
    if (this.#closed) return;
    this.#closed = true;
    this.device.removeEventListener('gattserverdisconnected', this.handleDisconnect);
    this.notifyChar?.removeEventListener('characteristicvaluechanged', this.handleData);
    this.onClose?.();
  }
}
