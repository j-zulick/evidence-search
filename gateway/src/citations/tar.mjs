// Minimal, deterministic POSIX ustar writer/reader (regular files only), so a research package is one file that
// standard tools can open (`tar -xf package.tar`) and our verifier can read without extracting.
const BLOCK = 512;
const enc = new TextEncoder();

function octal(n, width) { return n.toString(8).padStart(width - 1, '0') + '\0'; }
function putString(buf, off, len, s) { const b = enc.encode(s); if (b.length > len) throw new Error('tar_field_too_long'); buf.set(b, off); }

function header(name, size, mtime) {
  const h = Buffer.alloc(BLOCK);
  let prefix = '', base = name;
  if (enc.encode(name).length > 100) {          // split long paths at a slash into prefix (155) + name (100)
    const i = name.lastIndexOf('/', 155);
    if (i <= 0 || enc.encode(name.slice(i + 1)).length > 100) throw new Error(`tar_name_too_long:${name}`);
    prefix = name.slice(0, i); base = name.slice(i + 1);
  }
  putString(h, 0, 100, base);
  putString(h, 100, 8, octal(0o644, 8));
  putString(h, 108, 8, octal(0, 8)); putString(h, 116, 8, octal(0, 8));
  putString(h, 124, 12, octal(size, 12));
  putString(h, 136, 12, octal(mtime, 12));
  h.fill(0x20, 148, 156);                         // checksum field counts as spaces while summing
  h[156] = 0x30;                                  // '0' regular file
  putString(h, 257, 6, 'ustar\0'); putString(h, 263, 2, '00');
  putString(h, 265, 32, 'evidence-search'); putString(h, 297, 32, 'evidence-search');
  putString(h, 345, 155, prefix);
  let sum = 0; for (const b of h) sum += b;
  putString(h, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
  return h;
}

// files: { 'path/name': Buffer|string } -> Buffer. Sorted names, fixed mtime: same input, same bytes.
export function writeTar(files, { mtime = 0 } = {}) {
  const parts = [];
  for (const name of Object.keys(files).sort()) {
    if (!/^[A-Za-z0-9._-][A-Za-z0-9._/-]*$/.test(name) || name.split('/').includes('..')) throw new Error(`tar_bad_name:${name}`);
    const data = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(String(files[name]), 'utf8');
    parts.push(header(name, data.length, Math.floor(mtime)), data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

const str = (b, o, l) => { const s = b.subarray(o, o + l); const z = s.indexOf(0); return s.subarray(0, z < 0 ? l : z).toString('utf8'); };

// Buffer -> { name: Buffer }. Refuses anything but regular files, unsafe paths, bad checksums and duplicates.
export function readTar(buf, { maxFiles = 10000, maxBytes = 512 * 1024 * 1024 } = {}) {
  const out = {}; let off = 0, total = 0, n = 0;
  while (off + BLOCK <= buf.length) {
    const h = buf.subarray(off, off + BLOCK);
    if (h.every(b => b === 0)) break;
    let sum = 0; for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (parseInt(str(h, 148, 8).trim(), 8) !== sum) throw new Error('tar_bad_checksum');
    const type = String.fromCharCode(h[156] || 0x30);
    const size = parseInt(str(h, 124, 12).trim() || '0', 8);
    const prefix = str(h, 345, 155), name = prefix ? `${prefix}/${str(h, 0, 100)}` : str(h, 0, 100);
    off += BLOCK;
    if (type !== '0') throw new Error(`tar_unsupported_entry:${type}`);
    if (!name || name.startsWith('/') || name.split('/').includes('..')) throw new Error(`tar_unsafe_path:${name}`);
    if (Object.hasOwn(out, name)) throw new Error(`tar_duplicate:${name}`);
    if (++n > maxFiles || (total += size) > maxBytes || off + size > buf.length) throw new Error('tar_too_large_or_truncated');
    out[name] = Buffer.from(buf.subarray(off, off + size));
    off += size + ((BLOCK - (size % BLOCK)) % BLOCK);
  }
  return out;
}
