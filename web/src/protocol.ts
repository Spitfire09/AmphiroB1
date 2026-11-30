import { ecb } from "@noble/ciphers/aes.js";

export type EnergySource = "measured" | "estimated" | null;

export interface Reading {
  id: number;
  kind: "live" | "history";
  litres: number;
  tempC: number;
  flowLpm: number;
  durationSeconds: number | null;
  energyKwh: number | null;
  energySource: EnergySource;
  coldTempC: number | null;
  efficiencyPercent: number | null;
  maxBreakRaw: number | null;
  rawPlainHex: string;
}

export function checksum(bytes: Uint8Array, start = 0, end = bytes.length): number {
  if (start < 0 || end < start || end > bytes.length) throw new RangeError("Invalid checksum range");
  let value = 0;
  for (let index = start; index < end; index += 1) {
    value = (((value >>> 1) | (value << 7)) + bytes[index]!) & 0xff;
  }
  return value;
}

export function keyFromMac(mac: string): Uint8Array {
  if (!/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(mac)) throw new Error("MAC skal bestå af seks hex-byte.");
  const octets = mac.split(":").map((part) => Number.parseInt(part, 16));
  const raw = (octets[2]! | (octets[3]! << 8) | (octets[4]! << 16) | (octets[5]! << 24)) >>> 0 & 0x1fffffff;
  const seed = (Math.floor(raw / 456976) % 2000) * 456976;
  const key = new Uint8Array(16);
  key[0] = seed & 0xff;
  key[1] = (seed >>> 8) & 0xff;
  key[2] = (seed >>> 16) & 0xff;
  key[3] = (seed >>> 24) & 0xff;
  for (let index = 4; index < key.length; index += 1) {
    key[index] = checksum(key, index - 4, index);
  }
  return key;
}

export function keyFromPairingCode(value: string): Uint8Array {
  const match = /^([A-Z]{0,4})([0-9]{1,4})$/i.exec(value.trim());
  if (!match) throw new Error("Indtast en parringskode med op til fire bogstaver og 1–4 cifre.");
  const letters = match[1]!.toUpperCase().padStart(4, "A");
  const digits = match[2]!.padStart(4, "0").split("").map(Number);
  let seed = (digits[3]! * 100 + digits[2]! * 10 + digits[1]!) * 2 + digits[0]!;
  for (const letter of [...letters].reverse()) seed = seed * 26 + letter.charCodeAt(0) - 65;
  const key = new Uint8Array(16);
  key[0] = seed & 0xff;
  key[1] = (seed >>> 8) & 0xff;
  key[2] = (seed >>> 16) & 0xff;
  key[3] = (seed >>> 24) & 0xff;
  for (let index = 4; index < key.length; index += 1) {
    key[index] = checksum(key, index - 4, index);
  }
  return key;
}

function aesBlock(key: Uint8Array, block: Uint8Array, decrypt = false): Uint8Array {
  if (key.length !== 16 || block.length !== 16) throw new Error("AES-128 requires a 16-byte key and block.");
  const cipher = ecb(key, { disablePadding: true });
  return decrypt ? cipher.decrypt(block) : cipher.encrypt(block);
}

export function encryptPacket(key: Uint8Array, plaintext: Uint8Array): Uint8Array {
  if (key.length !== 16 || plaintext.length !== 18) throw new Error("Forventede AES-128-nøgle og 18-byte datapakke.");
  const firstBlock = aesBlock(key, plaintext.subarray(0, 16));
  const secondInput = new Uint8Array(16);
  secondInput.set(firstBlock.subarray(2, 16), 0);
  secondInput.set(plaintext.subarray(16, 18), 14);
  const secondBlock = aesBlock(key, secondInput);
  const packet = new Uint8Array(18);
  packet.set(firstBlock.subarray(0, 2), 0);
  packet.set(secondBlock, 2);
  return packet;
}

function decryptPacket(key: Uint8Array, wire: Uint8Array): Uint8Array | null {
  if (key.length !== 16) throw new Error("AES-128-nøglen skal være 16 byte.");
  if (wire.length !== 18 && wire.length !== 20) return null;
  if (wire.length === 20 && (wire[18] !== 0x42 || wire[19] !== 0x31)) return null;

  const secondPlain = aesBlock(key, wire.subarray(2, 18), true);
  const firstCipher = new Uint8Array(16);
  firstCipher.set(wire.subarray(0, 2), 0);
  firstCipher.set(secondPlain.subarray(0, 14), 2);
  const firstPlain = aesBlock(key, firstCipher, true);
  const plaintext = new Uint8Array(18);
  plaintext.set(firstPlain, 0);
  plaintext.set(secondPlain.subarray(14, 16), 16);
  if (checksum(plaintext, 3) !== plaintext[2]) return null;
  return plaintext;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return readU16(bytes, offset) * 65536 + readU16(bytes, offset + 2);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function parsePlaintext(plaintext: Uint8Array): Reading | null {
  if (plaintext.length !== 18 || checksum(plaintext, 3) !== plaintext[2]) return null;
  const id = readU16(plaintext, 3);
  if (id === 0) return null;

  const type = plaintext[0];
  if (type === 0x11 || type === 0x41) {
    const tempC = plaintext[13]!;
    const flowLpm = plaintext[14]! / 10;
    if (tempC > 100 || flowLpm > 100) return null;
    return {
      id,
      kind: "live",
      litres: readU32(plaintext, 5) / 10,
      tempC,
      flowLpm,
      durationSeconds: readU16(plaintext, 15),
      energyKwh: readU32(plaintext, 9) / 1000,
      energySource: "measured",
      coldTempC: null,
      efficiencyPercent: null,
      maxBreakRaw: null,
      rawPlainHex: toHex(plaintext),
    };
  }

  if (type === 0x12 || type === 0x42) {
    const litres = readU16(plaintext, 7) / 10;
    const tempC = plaintext[9]!;
    const coldTempC = plaintext[10]!;
    const efficiencyPercent = plaintext[11]!;
    const flowLpm = plaintext[12]! / 10;
    if (tempC > 100 || coldTempC > 100 || flowLpm > 100) return null;
    const energyKwh =
      efficiencyPercent > 0 && efficiencyPercent <= 100 && tempC >= coldTempC
        ? (litres * (tempC - coldTempC) * 4.182 * 100) / (3600 * efficiencyPercent)
        : null;
    return {
      id,
      kind: "history",
      litres,
      tempC,
      flowLpm,
      durationSeconds: null,
      energyKwh,
      energySource: energyKwh === null ? null : "estimated",
      coldTempC,
      efficiencyPercent,
      maxBreakRaw: plaintext[13]!,
      rawPlainHex: toHex(plaintext),
    };
  }
  return null;
}

export function decodePacket(key: Uint8Array, wire: Uint8Array): Reading | null {
  const plaintext = decryptPacket(key, wire);
  return plaintext ? parsePlaintext(plaintext) : null;
}

export function createHistoryRequest(
  key: Uint8Array,
  startId: number,
  endId: number,
  nonce: number,
): Uint8Array {
  if (
    !Number.isInteger(startId) ||
    !Number.isInteger(endId) ||
    !Number.isInteger(nonce) ||
    startId < 1 ||
    endId < startId ||
    endId > 65535 ||
    endId - startId > 8 ||
    nonce < 0 ||
    nonce > 255
  ) {
    throw new RangeError("Historikintervallet skal være 1–9 gyldige bade-ID'er.");
  }
  const plaintext = new Uint8Array(18);
  plaintext[0] = 0x22;
  plaintext[1] = 1;
  plaintext[3] = startId >>> 8;
  plaintext[4] = startId & 0xff;
  plaintext[5] = endId >>> 8;
  plaintext[6] = endId & 0xff;
  plaintext[17] = nonce;
  plaintext[2] = checksum(plaintext, 3);
  return encryptPacket(key, plaintext);
}

export function restoreManufacturerBytes(companyId: number, data: DataView): Uint8Array {
  if (!Number.isInteger(companyId) || companyId < 0 || companyId > 0xffff) {
    throw new RangeError("Ugyldigt Bluetooth-producent-ID.");
  }
  const wire = new Uint8Array(data.byteLength + 2);
  wire[0] = companyId & 0xff;
  wire[1] = companyId >>> 8;
  wire.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 2);
  return wire;
}
