/**
 * Pure TypeScript QR Code SVG/matrix generator (Byte mode, ECC Level M).
 * Produces standard scannable QR codes with zero external dependencies or API calls.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecCodewordsPerBlock: number;
  blocks: number;
  alignmentCenters: number[];
}

// Version 1..6 ECC-M specifications (single or multi-block RS).
const QR_SPECS: QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecCodewordsPerBlock: 10, blocks: 1, alignmentCenters: [] },
  { version: 2, size: 25, dataCodewords: 28, ecCodewordsPerBlock: 16, blocks: 1, alignmentCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecCodewordsPerBlock: 26, blocks: 1, alignmentCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecCodewordsPerBlock: 18, blocks: 2, alignmentCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecCodewordsPerBlock: 24, blocks: 2, alignmentCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecCodewordsPerBlock: 16, blocks: 4, alignmentCenters: [6, 34] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function encodeBytesToCodewords(text: string): { spec: QrVersionSpec; codewords: Uint8Array } {
  const utf8 = new TextEncoder().encode(text);
  const spec =
    QR_SPECS.find((s) => utf8.length + 2 <= s.dataCodewords) ||
    QR_SPECS[QR_SPECS.length - 1];
  const bytes = utf8.slice(0, Math.max(0, spec.dataCodewords - 2));

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };

  // Mode indicator 0100 (Byte), 8-bit character count (valid for versions 1..9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }

  const maxBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let byteVal = 0;
    for (let b = 0; b < 8; b += 1) {
      byteVal = (byteVal << 1) | bits[i * 8 + b];
    }
    dataWords[i] = byteVal;
  }
  let padIdx = bits.length / 8;
  let toggle = true;
  while (padIdx < spec.dataCodewords) {
    dataWords[padIdx] = toggle ? 0xec : 0x11;
    toggle = !toggle;
    padIdx += 1;
  }

  // Split data codewords into RS blocks and interleave
  const blockSize = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b += 1) {
    const start = b * blockSize;
    const end = b === spec.blocks - 1 ? spec.dataCodewords : start + blockSize;
    const block = dataWords.slice(start, end);
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecCodewordsPerBlock));
  }

  const totalLen = spec.dataCodewords + spec.blocks * spec.ecCodewordsPerBlock;
  const finalWords = new Uint8Array(totalLen);
  let outIdx = 0;
  const maxDataBlockLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataBlockLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        finalWords[outIdx] = block[i];
        outIdx += 1;
      }
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      finalWords[outIdx] = ec[i];
      outIdx += 1;
    }
  }

  return { spec, codewords: finalWords };
}

function createMatrix(spec: QrVersionSpec, codewords: Uint8Array): boolean[][] {
  const n = spec.size;
  const modules: boolean[][] = Array.from({ length: n }, () => Array(n).fill(false));
  const reserved: boolean[][] = Array.from({ length: n }, () => Array(n).fill(false));

  const setModule = (r: number, c: number, dark: boolean, isFunc = true) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    modules[r][c] = dark;
    if (isFunc) reserved[r][c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const inOuter = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const onRing = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const inCenter = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        setModule(r, c, inOuter && (onRing || inCenter), true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Alignment patterns
  const centers = spec.alignmentCenters;
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dark = Math.max(Math.abs(dy), Math.abs(dx)) !== 1;
          setModule(r + dy, c + dx, dark, true);
        }
      }
    }
  }

  // Timing patterns & dark module
  for (let i = 8; i < n - 8; i += 1) {
    setModule(6, i, i % 2 === 0, true);
    setModule(i, 6, i % 2 === 0, true);
  }
  setModule(n - 8, 8, true, true);

  // Reserve format info cells (will be overwritten after choosing best mask)
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][n - 1 - i] = true;
  }
  for (let i = 0; i < 7; i += 1) {
    reserved[n - 1 - i][8] = true;
  }

  // Place data bits in zigzag
  const bitStream: number[] = [];
  for (let i = 0; i < codewords.length; i += 1) {
    const word = codewords[i];
    for (let b = 7; b >= 0; b -= 1) {
      bitStream.push((word >> b) & 1);
    }
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right -= 1;
    for (let vert = 0; vert < n; vert += 1) {
      const r = upward ? n - 1 - vert : vert;
      for (let colOffset = 0; colOffset < 2; colOffset += 1) {
        const c = right - colOffset;
        if (!reserved[r][c]) {
          const bit = bitIdx < bitStream.length ? bitStream[bitIdx] : 0;
          modules[r][c] = bit === 1;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  // Apply mask pattern 0..7 and choose lowest penalty
  const maskFns = [
    (r: number, c: number) => (r + c) % 2 === 0,
    (r: number) => r % 2 === 0,
    (_r: number, c: number) => c % 3 === 0,
    (r: number, c: number) => (r + c) % 3 === 0,
    (r: number, c: number) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r: number, c: number) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r: number, c: number) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r: number, c: number) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  // Format bits for ECC M (00) + mask (0..7) with BCH + XOR 0x5412
  const writeFormat = (grid: boolean[][], maskIdx: number) => {
    const data = (0b00 << 3) | maskIdx;
    let rem = data << 10;
    for (let i = 4; i >= 0; i -= 1) {
      if (rem & (1 << (i + 10))) {
        rem ^= 0b10100110111 << i;
      }
    }
    const format = ((data << 10) | rem) ^ 0b101010000010010;
    for (let i = 0; i < 6; i += 1) grid[8][i] = ((format >> (14 - i)) & 1) === 1;
    grid[8][7] = ((format >> 8) & 1) === 1;
    grid[8][8] = ((format >> 7) & 1) === 1;
    grid[7][8] = ((format >> 6) & 1) === 1;
    for (let i = 0; i < 6; i += 1) grid[5 - i][8] = ((format >> (5 - i)) & 1) === 1;

    for (let i = 0; i < 7; i += 1) grid[n - 1 - i][8] = ((format >> i) & 1) === 1;
    for (let i = 0; i < 8; i += 1) grid[8][n - 8 + i] = ((format >> (7 + i)) & 1) === 1;
  };

  let bestGrid = modules;
  let bestScore = Infinity;

  for (let m = 0; m < maskFns.length; m += 1) {
    const fn = maskFns[m];
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (reserved[r][c] ? val : fn(r, c) ? !val : val))
    );
    writeFormat(candidate, m);

    let score = 0;
    // Penalty 1: horizontal and vertical runs >= 5
    for (let r = 0; r < n; r += 1) {
      let runLen = 1;
      for (let c = 1; c < n; c += 1) {
        if (candidate[r][c] === candidate[r][c - 1]) {
          runLen += 1;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runLen = 1;
        }
      }
    }
    for (let c = 0; c < n; c += 1) {
      let runLen = 1;
      for (let r = 1; r < n; r += 1) {
        if (candidate[r][c] === candidate[r - 1][c]) {
          runLen += 1;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runLen = 1;
        }
      }
    }
    // Penalty 2: 2x2 blocks
    for (let r = 0; r < n - 1; r += 1) {
      for (let c = 0; c < n - 1; c += 1) {
        const b = candidate[r][c];
        if (candidate[r][c + 1] === b && candidate[r + 1][c] === b && candidate[r + 1][c + 1] === b) {
          score += 3;
        }
      }
    }
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}

export function generateQrMatrix(value: string): boolean[][] {
  const { spec, codewords } = encodeBytesToCodewords(value);
  return createMatrix(spec, codewords);
}

export function qrMatrixToSvgPath(matrix: boolean[][]): string {
  const parts: string[] = [];
  for (let r = 0; r < matrix.length; r += 1) {
    for (let c = 0; c < matrix[r].length; c += 1) {
      if (matrix[r][c]) {
        parts.push(`M${c},${r}h1v1h-1z`);
      }
    }
  }
  return parts.join('');
}
