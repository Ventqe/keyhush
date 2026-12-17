/**
 * Tiny built-in QR Code generator for terminal display.
 *
 * Scope: byte mode, error correction level L, versions 1 to 5 (up to 106
 * bytes). That is enough for a local URL such as http://192.168.1.20:7575/.
 * No runtime dependency is needed.
 */

interface VersionInfo {
  version: number;
  size: number;
  dataCodewords: number;
  ecCodewords: number;
  alignmentCenter: number | null;
}

const VERSIONS: readonly VersionInfo[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewords: 7, alignmentCenter: null },
  { version: 2, size: 25, dataCodewords: 34, ecCodewords: 10, alignmentCenter: 18 },
  { version: 3, size: 29, dataCodewords: 55, ecCodewords: 15, alignmentCenter: 22 },
  { version: 4, size: 33, dataCodewords: 80, ecCodewords: 20, alignmentCenter: 26 },
  { version: 5, size: 37, dataCodewords: 108, ecCodewords: 26, alignmentCenter: 30 },
];

const EC_LEVEL_L_BITS = 0b01;

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

/** Reed-Solomon generator polynomial of the given degree, highest term first. */
function rsGeneratorPoly(degree: number): number[] {
  let poly = [1];
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      const coefficient = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coefficient;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coefficient, root);
    }
    poly = next;
    root = gfMul(root, 2);
  }
  return poly;
}

function rsRemainder(data: readonly number[], ecCodewords: number): number[] {
  const poly = rsGeneratorPoly(ecCodewords);
  const remainder = new Array<number>(ecCodewords).fill(0);
  for (const byte of data) {
    const factor = byte ^ (remainder[0] ?? 0);
    remainder.shift();
    remainder.push(0);
    for (let i = 0; i < ecCodewords; i++) {
      remainder[i] = (remainder[i] ?? 0) ^ gfMul(poly[i + 1] ?? 0, factor);
    }
  }
  return remainder;
}

function encodeCodewords(bytes: Buffer, info: VersionInfo): number[] {
  const capacityBits = info.dataCodewords * 8;
  const bits: number[] = [];
  const appendBits = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };

  appendBits(0b0100, 4); // byte mode
  appendBits(bytes.length, 8); // versions 1-5 use an 8-bit character count
  for (const byte of bytes) appendBits(byte, 8);

  const terminator = Math.min(4, capacityBits - bits.length);
  appendBits(0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | (bits[i + j] ?? 0);
    dataBytes.push(value);
  }
  const padBytes = [0xec, 0x11];
  let padIndex = 0;
  while (dataBytes.length < info.dataCodewords) {
    dataBytes.push(padBytes[padIndex % 2] ?? 0xec);
    padIndex += 1;
  }

  const ecBytes = rsRemainder(dataBytes, info.ecCodewords);
  return [...dataBytes, ...ecBytes];
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function formatBits(mask: number): number {
  const data = (EC_LEVEL_L_BITS << 3) | (mask & 0b111);
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

interface Matrix {
  size: number;
  modules: boolean[][];
  isFunction: boolean[][];
}

function createMatrix(info: VersionInfo): Matrix {
  const size = info.size;
  return {
    size,
    modules: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    isFunction: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
  };
}

function setFunction(matrix: Matrix, x: number, y: number, dark: boolean): void {
  if (y < 0 || y >= matrix.size || x < 0 || x >= matrix.size) return;
  const row = matrix.modules[y];
  const fnRow = matrix.isFunction[y];
  if (!row || !fnRow) return;
  row[x] = dark;
  fnRow[x] = true;
}

function drawFinder(matrix: Matrix, centerX: number, centerY: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = centerX + dx;
      const y = centerY + dy;
      if (x < 0 || x >= matrix.size || y < 0 || y >= matrix.size) continue;
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFunction(matrix, x, y, dist !== 2 && dist !== 4);
    }
  }
}

function drawAlignment(matrix: Matrix, centerX: number, centerY: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const x = centerX + dx;
      const y = centerY + dy;
      if (x < 0 || x >= matrix.size || y < 0 || y >= matrix.size) continue;
      if (matrix.isFunction[y]?.[x]) continue;
      setFunction(matrix, x, y, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
}

function drawFormatBits(matrix: Matrix, bits: number): void {
  const size = matrix.size;
  const bit = (index: number): boolean => ((bits >>> index) & 1) !== 0;

  for (let i = 0; i <= 5; i++) setFunction(matrix, 8, i, bit(i));
  setFunction(matrix, 8, 7, bit(6));
  setFunction(matrix, 8, 8, bit(7));
  setFunction(matrix, 7, 8, bit(8));
  for (let i = 9; i < 15; i++) setFunction(matrix, 14 - i, 8, bit(i));

  for (let i = 0; i < 8; i++) setFunction(matrix, size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) setFunction(matrix, 8, size - 15 + i, bit(i));
  setFunction(matrix, 8, size - 8, true);
}

function drawFunctionPatterns(matrix: Matrix, info: VersionInfo): void {
  const size = matrix.size;

  drawFinder(matrix, 3, 3);
  drawFinder(matrix, size - 4, 3);
  drawFinder(matrix, 3, size - 4);

  for (let i = 0; i < size; i++) {
    if (matrix.isFunction[6]?.[i] !== true) setFunction(matrix, i, 6, i % 2 === 0);
    if (matrix.isFunction[i]?.[6] !== true) setFunction(matrix, 6, i, i % 2 === 0);
  }

  if (info.alignmentCenter !== null) {
    drawAlignment(matrix, info.alignmentCenter, info.alignmentCenter);
  }

  // Reserve format info areas so data placement skips them.
  for (let i = 0; i <= 8; i++) {
    if (!matrix.isFunction[8]?.[i] || i === 6) {
      if (i !== 6) setFunction(matrix, i, 8, false);
    }
    if (i !== 6) setFunction(matrix, 8, i, false);
  }
  for (let i = 0; i < 8; i++) setFunction(matrix, size - 1 - i, 8, false);
  for (let i = 0; i < 8; i++) setFunction(matrix, 8, size - 1 - i, false);
  setFunction(matrix, 8, size - 8, true);
}

function drawCodewords(matrix: Matrix, codewords: readonly number[]): void {
  const size = matrix.size;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (matrix.isFunction[y]?.[x]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const codeword = codewords[Math.floor(bitIndex / 8)] ?? 0;
          dark = ((codeword >>> (7 - (bitIndex % 8))) & 1) !== 0;
          bitIndex += 1;
        }
        const row = matrix.modules[y];
        if (row) row[x] = dark;
      }
    }
  }
}

function applyMask(matrix: Matrix, mask: number): void {
  for (let y = 0; y < matrix.size; y++) {
    for (let x = 0; x < matrix.size; x++) {
      if (matrix.isFunction[y]?.[x]) continue;
      if (maskBit(mask, x, y)) {
        const row = matrix.modules[y];
        if (row) row[x] = !row[x];
      }
    }
  }
}

function penaltyScore(modules: readonly boolean[][]): number {
  const size = modules.length;
  let score = 0;

  const runPenalty = (run: number): number => (run >= 5 ? 3 + (run - 5) : 0);

  // Rule 1: runs of five or more same-colour modules in a row or column.
  for (let y = 0; y < size; y++) {
    let run = 1;
    for (let x = 1; x < size; x++) {
      if (modules[y]?.[x] === modules[y]?.[x - 1]) run += 1;
      else {
        score += runPenalty(run);
        run = 1;
      }
    }
    score += runPenalty(run);
  }
  for (let x = 0; x < size; x++) {
    let run = 1;
    for (let y = 1; y < size; y++) {
      if (modules[y]?.[x] === modules[y - 1]?.[x]) run += 1;
      else {
        score += runPenalty(run);
        run = 1;
      }
    }
    score += runPenalty(run);
  }

  // Rule 2: 2x2 blocks of the same colour.
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const color = modules[y]?.[x];
      if (color === modules[y]?.[x + 1] && color === modules[y + 1]?.[x] && color === modules[y + 1]?.[x + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with four light modules on one side.
  const patterns: readonly (readonly boolean[])[] = [
    [true, false, true, true, true, false, true, false, false, false, false],
    [false, false, false, false, true, false, true, true, true, false, true],
  ];
  const matchesPattern = (line: readonly boolean[], start: number, pattern: readonly boolean[]): boolean => {
    for (let i = 0; i < pattern.length; i++) {
      if (line[start + i] !== pattern[i]) return false;
    }
    return true;
  };
  for (let y = 0; y < size; y++) {
    const row = modules[y] ?? [];
    for (let x = 0; x <= size - 11; x++) {
      for (const pattern of patterns) {
        if (matchesPattern(row, x, pattern)) score += 40;
      }
    }
  }
  for (let x = 0; x < size; x++) {
    const column = Array.from({ length: size }, (_unused, y) => modules[y]?.[x] === true);
    for (let y = 0; y <= size - 11; y++) {
      for (const pattern of patterns) {
        if (matchesPattern(column, y, pattern)) score += 40;
      }
    }
  }

  // Rule 4: dark module ratio close to 50%.
  let dark = 0;
  for (const row of modules) {
    for (const cell of row) if (cell) dark += 1;
  }
  const percent = (dark * 100) / (size * size);
  const deviation = Math.floor(Math.abs(percent - 50) / 5);
  score += deviation * 10;

  return score;
}

/**
 * Encode text as a QR Code matrix. Returns rows of booleans where true is a
 * dark module, without the quiet zone. Returns null when the text is too long
 * for the supported versions (106 bytes).
 */
export function encodeQr(text: string): boolean[][] | null {
  const bytes = Buffer.from(text, 'utf8');
  const info = VERSIONS.find((candidate) => 4 + 8 + bytes.length * 8 <= candidate.dataCodewords * 8);
  if (!info) return null;

  const codewords = encodeCodewords(bytes, info);

  let best: Matrix | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestMask = 0;
  for (let mask = 0; mask < 8; mask++) {
    const matrix = createMatrix(info);
    drawFunctionPatterns(matrix, info);
    drawCodewords(matrix, codewords);
    applyMask(matrix, mask);
    drawFormatBits(matrix, formatBits(mask));
    const score = penaltyScore(matrix.modules);
    if (score < bestScore) {
      bestScore = score;
      best = matrix;
      bestMask = mask;
    }
  }

  if (!best) return null;
  // The winning matrix already has its format bits drawn only if the mask
  // matches; redraw to be explicit (no-op for correctness, cheap).
  drawFormatBits(best, formatBits(bestMask));
  return best.modules;
}

/**
 * Render a QR code for a terminal with ANSI colours (dark modules on white).
 * Uses half-block characters so each module is roughly square. Returns null
 * when the text is too long for the built-in encoder.
 */
export function renderQrTerminal(text: string, quietZone = 4): string | null {
  const matrix = encodeQr(text);
  if (!matrix) return null;
  const size = matrix.length;
  const total = size + quietZone * 2;
  const dark = (x: number, y: number): boolean => {
    const mx = x - quietZone;
    const my = y - quietZone;
    if (mx < 0 || my < 0 || mx >= size || my >= size) return false;
    return matrix[my]?.[mx] === true;
  };

  const lines: string[] = [];
  for (let y = 0; y < total; y += 2) {
    let line = '';
    for (let x = 0; x < total; x++) {
      const top = dark(x, y);
      const bottom = y + 1 < total ? dark(x, y + 1) : false;
      const fg = top ? 30 : 37;
      const bg = bottom ? 40 : 47;
      line += `\x1b[${fg};${bg}m▀`;
    }
    lines.push(`${line}\x1b[0m`);
  }
  return lines.join('\n');
}
