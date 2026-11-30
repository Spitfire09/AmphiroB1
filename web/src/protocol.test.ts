import { describe, expect, it } from "vitest";
import {
  checksum,
  createHistoryRequest,
  decodePacket,
  encryptPacket,
  keyFromMac,
  keyFromPairingCode,
  parsePlaintext,
  restoreManufacturerBytes,
} from "./protocol";

function makeLivePacket(): Uint8Array {
  const plaintext = new Uint8Array(18);
  plaintext[0] = 0x11;
  plaintext[1] = 1;
  plaintext[3] = 0x0f;
  plaintext[4] = 0xac;
  plaintext[7] = 0;
  plaintext[8] = 25;
  plaintext[13] = 26;
  plaintext[14] = 31;
  plaintext[16] = 21;
  plaintext[2] = checksum(plaintext, 3);
  return plaintext;
}

describe("B1 protocol", () => {
  const key = keyFromMac("00:11:22:33:44:55");

  it("round-trips an independently generated synthetic live packet", () => {
    const plaintext = makeLivePacket();
    const wire = encryptPacket(key, plaintext);
    expect(decodePacket(key, wire)).toMatchObject({
      id: 4012,
      kind: "live",
      litres: 2.5,
      tempC: 26,
      flowLpm: 3.1,
      durationSeconds: 21,
      energyKwh: 0,
      energySource: "measured",
    });
  });

  it("matches an independent pairing-code key and packet vector", () => {
    const pairingKey = keyFromPairingCode("ABCD1234");
    expect(Array.from(pairingKey, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "6a629017c4bf78abafda2b39ba7c0cdf",
    );
    expect(keyFromPairingCode("585")).toEqual(keyFromPairingCode("AAAA0585"));
    expect(keyFromMac("11:22:33:44:55:66")).toEqual(keyFromPairingCode("AAAA0611"));
    expect(() => keyFromPairingCode("wrong")).toThrow("parringskode");
    const plaintext = Uint8Array.from(
      "1104ff002a00000107000003e8265f012c7b".match(/../g)!.map((byte) => Number.parseInt(byte, 16)),
    );
    const wire = encryptPacket(pairingKey, plaintext);
    expect(Array.from(wire, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "2060ebd25d6a5085775a7208c408f83069a2",
    );
    expect(decodePacket(pairingKey, wire)).toMatchObject({
      id: 42,
      litres: 26.3,
      energyKwh: 1,
      tempC: 38,
      flowLpm: 9.5,
      durationSeconds: 300,
    });
  });

  it("decodes the documented historical layout and estimates energy only with valid fields", () => {
    const plaintext = new Uint8Array(18);
    plaintext[0] = 0x12;
    plaintext[3] = 0x0f;
    plaintext[4] = 0xac;
    plaintext[8] = 44;
    plaintext[9] = 39;
    plaintext[10] = 10;
    plaintext[11] = 65;
    plaintext[12] = 80;
    plaintext[13] = 4;
    plaintext[2] = checksum(plaintext, 3);
    const reading = decodePacket(key, encryptPacket(key, plaintext));
    expect(reading).toMatchObject({
      id: 4012,
      kind: "history",
      litres: 4.4,
      tempC: 39,
      flowLpm: 8,
      durationSeconds: null,
      energySource: "estimated",
      maxBreakRaw: 4,
    });

    plaintext[11] = 0;
    plaintext[2] = checksum(plaintext, 3);
    expect(parsePlaintext(plaintext)?.energyKwh).toBeNull();
    expect(parsePlaintext(plaintext)?.energySource).toBeNull();
  });

  it("builds a checksummed, encrypted read-only request for at most nine IDs", () => {
    const wire = createHistoryRequest(key, 4011, 4011, 42);
    expect(wire).toHaveLength(18);
    expect(Array.from(wire, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "96a60c4747da232220b37494d44c021b1735",
    );
    expect(decodePacket(key, wire)).toBeNull();
    expect(() => createHistoryRequest(key, 1, 10, 42)).toThrow(RangeError);
    expect(() => createHistoryRequest(key, 1, 1, 256)).toThrow(RangeError);
  });

  it("rejects malformed length, suffix, checksum, and unsupported packet types", () => {
    expect(decodePacket(key, new Uint8Array(17))).toBeNull();
    expect(decodePacket(key, new Uint8Array(20))).toBeNull();
    const valid = encryptPacket(key, makeLivePacket());
    const badChecksum = valid.slice();
    badChecksum[0] ^= 0x01;
    expect(decodePacket(key, badChecksum)).toBeNull();
    const unsupported = makeLivePacket();
    unsupported[0] = 0x99;
    unsupported[2] = checksum(unsupported, 3);
    expect(parsePlaintext(unsupported)).toBeNull();
  });

  it("restores the little-endian manufacturer ID without losing a DataView offset", () => {
    const backing = new Uint8Array([99, 0xaa, 0xbb, 88]);
    const view = new DataView(backing.buffer, 1, 2);
    expect(Array.from(restoreManufacturerBytes(0x1234, view))).toEqual([0x34, 0x12, 0xaa, 0xbb]);
  });

  it("validates the manual MAC format and checksum ranges", () => {
    expect(() => keyFromMac("00-11-22-33-44-55")).toThrow("MAC");
    expect(() => checksum(new Uint8Array(2), 1, 3)).toThrow(RangeError);
  });
});
