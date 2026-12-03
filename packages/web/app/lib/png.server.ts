// A PNG from RGBA pixels, with node:zlib alone, so nothing native can be
// dropped from the deployment. The masthead (lib/masthead.server.ts) and the
// profile share image (lib/heatmap-image.server.ts) are drawn with it.

import { crc32, deflateSync } from "node:zlib";

/** Encodes `rgba`, width × height pixels of four bytes each, row by row. */
export function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  // Each row opens with its filter, 0: none.
  for (let y = 0; y < height; y++)
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
