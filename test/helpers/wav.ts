// A WAV file like AI Studio's: 24 kHz, mono, 16-bit, one 44-byte header, and
// the wrong bytes per second that AI Studio writes (96000; the real number is 48000).
export function wavOf(seconds: number): Buffer {
  const data = Buffer.alloc(Math.round(seconds * 24000) * 2, 1);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "latin1");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8, "latin1");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24);
  h.writeUInt32LE(96000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "latin1");
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
