import { describe, expect, it } from "vitest";
import { partReader, echoGate, resampler, toBase64, wavReader } from "./relayed-sound";

describe("the sound of a call through the daemon", () => {
  it.each([48_000, 44_100, 24_000, 16_000])("changes %i samples per second without a jump between parts", (rate) => {
    const convert = resampler(rate);
    const wave = Float32Array.from({ length: rate }, (_, index) => Math.sin((2 * Math.PI * 200 * index) / rate) / 2);
    const out: number[] = [];
    for (let at = 0; at < wave.length; at += 128) out.push(...convert(wave.subarray(at, at + 128)));
    expect(Math.abs(out.length - 24_000)).toBeLessThanOrEqual(1);
    const wrong = out.map((value, index) => Math.abs(value / 32_767 - Math.sin((2 * Math.PI * 200 * index) / 24_000) / 2));
    expect(Math.max(...wrong)).toBeLessThan(0.01);
  });

  it("finds the parts, however the stream cuts them", () => {
    const stream = Uint8Array.of(2, 0, 0, 0, 7, 8, 0, 0, 0, 0, 4, 0, 0, 0, 1, 2, 3, 4);
    for (const size of [1, 3, 5, 18]) {
      const parts: number[][] = [];
      const read = partReader((part) => parts.push([...part]));
      for (let at = 0; at < stream.length; at += size) read(stream.subarray(at, at + size));
      expect(parts).toEqual([[7, 8], [], [1, 2, 3, 4]]);
    }
  });

  it("takes the sound out of a WAV file without cutting a sample", () => {
    const file = Uint8Array.from([...new Array<number>(44).fill(9), 1, 2, 3, 4, 5, 6]);
    for (const size of [1, 7, 45, 50]) {
      const sound: number[] = [];
      const read = wavReader((part) => {
        expect(part.length % 2).toBe(0);
        sound.push(...part);
      });
      for (let at = 0; at < file.length; at += size) read(file.subarray(at, at + size));
      expect(sound).toEqual([1, 2, 3, 4, 5, 6]);
    }
  });

  it("writes little-endian base64", () => {
    expect(toBase64(Int16Array.of(1, -2))).toBe(Buffer.from([1, 0, 254, 255]).toString("base64"));
  });
});

describe("echoGate", () => {
  const part = (value: number) => Int16Array.from({ length: 64 }, (_, index) => (index % 2 ? value : -value));

  it("keeps the echo of an agent out, and lets you interrupt it", () => {
    const gate = echoGate();
    const through = (value: number, agentSpeaks: boolean, now: number) => {
      const parts = [part(value)];
      gate(parts, agentSpeaks, now);
      return parts[0].some((sample) => sample !== 0);
    };
    expect(through(200, false, 0)).toBe(true);
    expect(through(200, true, 100)).toBe(false);
    expect(through(3_000, true, 200)).toBe(true);
    // The quiet end of a word belongs to it.
    expect(through(200, true, 500)).toBe(true);
    expect(through(200, true, 900)).toBe(false);
  });
});
