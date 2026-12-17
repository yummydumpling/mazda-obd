// Fault code (DTC) parsing, freeze frame parsing, and descriptions of common generic codes.
import { decodePid } from './pids.js';

/** Two raw bytes -> "P0171". */
export function decodeDtc(a, b) {
  const digits = ((a & 0x3f) << 8) | b;
  return 'PCBU'[a >> 6] + digits.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Codes from the messages of a mode 03 / 07 / 0A reply.
 * CAN: 43 <count> <2 bytes per code>. Older protocols: 43 + three codes per line, padded with 0000.
 * If the protocol is unknown (null), an odd number of data bytes means there is a count byte.
 */
export function parseDtcs(messages, mode, isCan = null) {
  const codes = [];
  for (const m of messages) {
    if (m[0] !== mode + 0x40) continue;
    let data = m.slice(1);
    if (isCan ?? data.length % 2 === 1) data = data.slice(1, 1 + 2 * (data[0] ?? 0));
    for (let i = 0; i + 1 < data.length; i += 2) {
      if (data[i] === 0 && data[i + 1] === 0) continue;
      const code = decodeDtc(data[i], data[i + 1]);
      if (!codes.includes(code)) codes.push(code);
    }
  }
  return codes;
}

/** PIDs read from the freeze frame besides 02 (the code that triggered it). */
export const FREEZE_PIDS = [0x0c, 0x05, 0x04, 0x06, 0x07, 0x0d, 0x10, 0x0f, 0x11, 0x03, 0x0b, 0x0e];

/** Data bytes of a mode 02 reply: 42 <pid> <frame> <data>. Null if no message matches. */
export function freezeData(messages, pid, frame = 0) {
  const m = messages.find((x) => x[0] === 0x42 && x[1] === pid && x[2] === frame && x.length > 3);
  return m ? m.slice(3) : null;
}

/** The code that stored the freeze frame, or null if there is none. */
export function freezeTrigger(messages) {
  const d = freezeData(messages, 0x02);
  return d && d.length >= 2 && (d[0] || d[1]) ? decodeDtc(d[0], d[1]) : null;
}

export const decodeFreeze = (messages, pid) => decodePid(pid, freezeData(messages, pid));

const DESCRIPTIONS = {
  P0010: 'Intake camshaft position actuator circuit (bank 1)',
  P0011: 'Intake camshaft timing over-advanced (bank 1)',
  P0012: 'Intake camshaft timing over-retarded (bank 1)',
  P0016: 'Crankshaft / camshaft position correlation (bank 1)',
  P0030: 'O2 sensor heater control circuit (bank 1 sensor 1)',
  P0031: 'O2 sensor heater circuit low (bank 1 sensor 1)',
  P0032: 'O2 sensor heater circuit high (bank 1 sensor 1)',
  P0036: 'O2 sensor heater control circuit (bank 1 sensor 2)',
  P0037: 'O2 sensor heater circuit low (bank 1 sensor 2)',
  P0038: 'O2 sensor heater circuit high (bank 1 sensor 2)',
  P0100: 'Mass air flow (MAF) circuit',
  P0101: 'Mass air flow (MAF) range / performance',
  P0102: 'Mass air flow (MAF) circuit low input',
  P0103: 'Mass air flow (MAF) circuit high input',
  P0104: 'Mass air flow (MAF) circuit intermittent',
  P0105: 'Intake pressure (MAP) sensor circuit',
  P0106: 'Intake pressure (MAP) sensor range / performance',
  P0107: 'Intake pressure (MAP) sensor circuit low input',
  P0108: 'Intake pressure (MAP) sensor circuit high input',
  P0109: 'Intake pressure (MAP) sensor circuit intermittent',
  P0110: 'Intake air temperature sensor circuit',
  P0111: 'Intake air temperature sensor range / performance',
  P0112: 'Intake air temperature sensor circuit low input',
  P0113: 'Intake air temperature sensor circuit high input',
  P0114: 'Intake air temperature sensor circuit intermittent',
  P0115: 'Coolant temperature sensor circuit',
  P0116: 'Coolant temperature sensor range / performance',
  P0117: 'Coolant temperature sensor circuit low input',
  P0118: 'Coolant temperature sensor circuit high input',
  P0119: 'Coolant temperature sensor circuit intermittent',
  P0120: 'Throttle position sensor A circuit',
  P0121: 'Throttle position sensor A range / performance',
  P0122: 'Throttle position sensor A circuit low input',
  P0123: 'Throttle position sensor A circuit high input',
  P0124: 'Throttle position sensor A circuit intermittent',
  P0125: 'Coolant too cold for closed-loop fuel control',
  P0126: 'Coolant too cold for stable operation',
  P0128: 'Coolant below thermostat regulating temperature (thermostat)',
  P0130: 'O2 sensor circuit (bank 1 sensor 1)',
  P0131: 'O2 sensor circuit low voltage (bank 1 sensor 1)',
  P0132: 'O2 sensor circuit high voltage (bank 1 sensor 1)',
  P0133: 'O2 sensor slow response (bank 1 sensor 1)',
  P0134: 'O2 sensor no activity detected (bank 1 sensor 1)',
  P0135: 'O2 sensor heater circuit (bank 1 sensor 1)',
  P0136: 'O2 sensor circuit (bank 1 sensor 2)',
  P0137: 'O2 sensor circuit low voltage (bank 1 sensor 2)',
  P0138: 'O2 sensor circuit high voltage (bank 1 sensor 2)',
  P0139: 'O2 sensor slow response (bank 1 sensor 2)',
  P0140: 'O2 sensor no activity detected (bank 1 sensor 2)',
  P0141: 'O2 sensor heater circuit (bank 1 sensor 2)',
  P0170: 'Fuel trim (bank 1)',
  P0171: 'System too lean (bank 1)',
  P0172: 'System too rich (bank 1)',
  P0173: 'Fuel trim (bank 2)',
  P0174: 'System too lean (bank 2)',
  P0175: 'System too rich (bank 2)',
  P0201: 'Injector circuit, cylinder 1',
  P0202: 'Injector circuit, cylinder 2',
  P0203: 'Injector circuit, cylinder 3',
  P0204: 'Injector circuit, cylinder 4',
  P0222: 'Throttle position sensor B circuit low input',
  P0223: 'Throttle position sensor B circuit high input',
  P0230: 'Fuel pump primary circuit',
  P0300: 'Random / multiple cylinder misfire',
  P0301: 'Misfire, cylinder 1',
  P0302: 'Misfire, cylinder 2',
  P0303: 'Misfire, cylinder 3',
  P0304: 'Misfire, cylinder 4',
  P0325: 'Knock sensor 1 circuit',
  P0327: 'Knock sensor 1 circuit low input',
  P0328: 'Knock sensor 1 circuit high input',
  P0335: 'Crankshaft position sensor circuit',
  P0336: 'Crankshaft position sensor range / performance',
  P0337: 'Crankshaft position sensor low input',
  P0338: 'Crankshaft position sensor high input',
  P0340: 'Camshaft position sensor circuit',
  P0341: 'Camshaft position sensor range / performance',
  P0342: 'Camshaft position sensor low input',
  P0343: 'Camshaft position sensor high input',
  P0351: 'Ignition coil A circuit',
  P0352: 'Ignition coil B circuit',
  P0353: 'Ignition coil C circuit',
  P0354: 'Ignition coil D circuit',
  P0400: 'EGR flow',
  P0401: 'EGR flow insufficient',
  P0402: 'EGR flow excessive',
  P0403: 'EGR control circuit',
  P0404: 'EGR control range / performance',
  P0420: 'Catalyst efficiency below threshold (bank 1)',
  P0421: 'Warm-up catalyst efficiency below threshold (bank 1)',
  P0440: 'Evaporative emission (EVAP) system',
  P0441: 'EVAP incorrect purge flow',
  P0442: 'EVAP small leak detected',
  P0443: 'EVAP purge control valve circuit',
  P0444: 'EVAP purge control valve circuit open',
  P0445: 'EVAP purge control valve circuit shorted',
  P0446: 'EVAP vent control circuit',
  P0447: 'EVAP vent control circuit open',
  P0448: 'EVAP vent control circuit shorted',
  P0449: 'EVAP vent valve / solenoid circuit',
  P0450: 'EVAP pressure sensor',
  P0451: 'EVAP pressure sensor range / performance',
  P0452: 'EVAP pressure sensor low input',
  P0453: 'EVAP pressure sensor high input',
  P0454: 'EVAP pressure sensor intermittent',
  P0455: 'EVAP large leak detected',
  P0456: 'EVAP very small leak detected',
  P0460: 'Fuel level sensor circuit',
  P0480: 'Cooling fan 1 control circuit',
  P0481: 'Cooling fan 2 control circuit',
  P0500: 'Vehicle speed sensor',
  P0501: 'Vehicle speed sensor range / performance',
  P0505: 'Idle control system',
  P0506: 'Idle speed lower than expected',
  P0507: 'Idle speed higher than expected',
  P0511: 'Idle air control circuit',
  P0550: 'Power steering pressure sensor circuit',
  P0560: 'System voltage',
  P0561: 'System voltage unstable',
  P0562: 'System voltage low',
  P0563: 'System voltage high',
  P0571: 'Brake switch A circuit',
  P0600: 'Serial communication link',
  P0601: 'ECU memory checksum error',
  P0602: 'ECU programming error',
  P0603: 'ECU keep-alive memory error (power interrupted)',
  P0604: 'ECU RAM error',
  P0605: 'ECU ROM error',
  P0606: 'ECU processor fault',
  P0610: 'ECU vehicle options error',
  P0620: 'Alternator control circuit',
  P0638: 'Throttle actuator range / performance',
  P0660: 'Intake manifold tuning valve circuit (bank 1)',
  P0661: 'Intake manifold tuning valve circuit low (bank 1)',
  P0662: 'Intake manifold tuning valve circuit high (bank 1)',
  P0703: 'Brake switch B circuit',
  P0704: 'Clutch switch input circuit',
  P0850: 'Park / neutral switch input circuit',
  P2006: 'Intake runner control stuck closed (bank 1)',
  P2096: 'Post-catalyst fuel trim too lean (bank 1)',
  P2097: 'Post-catalyst fuel trim too rich (bank 1)',
  P2177: 'System too lean off idle (bank 1)',
  P2178: 'System too rich off idle (bank 1)',
  P2187: 'System too lean at idle (bank 1)',
  P2188: 'System too rich at idle (bank 1)',
  P2195: 'O2 sensor signal stuck lean (bank 1 sensor 1)',
  P2196: 'O2 sensor signal stuck rich (bank 1 sensor 1)',
  U0001: 'High-speed CAN communication bus',
  U0073: 'CAN communication bus off',
  U0100: 'Lost communication with engine ECU',
  U0121: 'Lost communication with ABS module',
  U0155: 'Lost communication with instrument cluster',
};

export function describeDtc(code) {
  if (DESCRIPTIONS[code]) return DESCRIPTIONS[code];
  const makerSpecific = /^[PCBU]1/.test(code) || /^P3[0-3]/.test(code) || /^[CBU]2/.test(code);
  return makerSpecific ? 'Manufacturer-specific code: look it up for Mazda' : 'No built-in description';
}
