// Formatos admitidos y conversión de archivos a algo que el navegador pueda dibujar.

const IMAGE = 'jpg jpeg jpe jfif png apng gif webp avif bmp'.split(' ');
const HEIC = ['heic', 'heif', 'hif'];
const RAW = 'dng cr2 cr3 crw nef nrw arw srf sr2 raf orf rw2 raw pef ptx srw x3f 3fr fff erf mef mos kdc dcr rwl iiq gpr'.split(' ');
const VIDEO = 'mov mp4 m4v avi mkv webm mpg mpeg mts m2ts mxf 3gp 3g2 wmv flv ogv mod vob'.split(' ');

export const MAX_VIDEO_MB = 1000;
const HEIC_LIB = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';

export const extOf = (f) => (f.name.split('.').pop() || '').toLowerCase();

// 'image' | 'video' | null (no admitido)
export function kindOf(f) {
  const ext = extOf(f), t = f.type || '';
  if (VIDEO.includes(ext) || t.startsWith('video/')) return 'video';
  if (IMAGE.includes(ext) || HEIC.includes(ext) || RAW.includes(ext) || t.startsWith('image/')) return 'image';
  return null;
}

export const ACCEPT = ['image/*', 'video/*', ...[...HEIC, ...RAW, ...VIDEO].map((e) => '.' + e)].join(',');

// Tipo que se declara al subir el vídeo (los .mov de H.264 se reproducen mejor como mp4)
export function videoMime(f) {
  const map = { mov: 'video/mp4', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg' };
  return map[extOf(f)] || f.type || 'application/octet-stream';
}

const loaded = {};
function loadScript(src) {
  if (!loaded[src]) {
    loaded[src] = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => rej(new Error('No se pudo cargar el conversor de HEIC'));
      document.head.appendChild(s);
    });
  }
  return loaded[src];
}

// ---- foto (JPG, PNG, HEIC, RAW...) -> algo que se pueda dibujar en un canvas
export async function toSource(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) { /* seguimos */ }
  if (HEIC.includes(extOf(file)) || /hei[cf]/.test(file.type)) {
    await loadScript(HEIC_LIB);
    let out = await window.heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
    if (Array.isArray(out)) out = out[0];
    return await createImageBitmap(out);
  }
  const prev = await rawPreview(file);
  if (prev) return prev;
  throw new Error('Formato no compatible');
}

// ---- RAW: se usa la vista previa JPEG que el propio archivo lleva dentro
async function rawPreview(file) {
  const b = new Uint8Array(await file.arrayBuffer());
  const cands = [];
  let i = 0;
  while (i < b.length - 3) {
    if (b[i] === 0xFF && b[i + 1] === 0xD8 && b[i + 2] === 0xFF) {
      const e = jpegEnd(b, i);
      if (e > 0) { cands.push([i, e]); i = e; continue; }
    }
    i++;
  }
  cands.sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]));
  const o = tiffOrientation(b);
  for (const [s, e] of cands.slice(0, 6)) {
    const exif = hasExif(b, s, e);
    try {
      const bmp = await createImageBitmap(new Blob([b.subarray(s, e)], { type: 'image/jpeg' }), { imageOrientation: exif ? 'from-image' : 'none' });
      if (bmp.width * bmp.height < 160000) continue;      // miniatura demasiado pequeña
      return !exif && o > 1 ? applyOrientation(bmp, o) : bmp;
    } catch (_) { /* no decodificable (p. ej. datos RAW comprimidos): probamos el siguiente */ }
  }
  return null;
}

// Fin de un JPEG que empieza en s (recorre sus bloques; ignora miniaturas anidadas)
export function jpegEnd(b, s) {
  let i = s + 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xFF) return -1;
    const m = b[i + 1];
    if (m === 0xFF) { i++; continue; }
    if (m === 0xD9) return i + 2;
    if (m === 0x00 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return -1;
    i += 2 + len;
    if (m === 0xDA) {                       // datos comprimidos hasta el siguiente marcador real
      while (i + 1 < b.length) {
        if (b[i] === 0xFF) {
          const n = b[i + 1];
          if (n === 0xFF) { i++; continue; }
          if (n === 0x00 || (n >= 0xD0 && n <= 0xD7)) { i += 2; continue; }
          break;
        }
        i++;
      }
    }
  }
  return -1;
}

function hasExif(b, s, e) {
  const end = Math.min(e, s + 4096) - 4;
  for (let i = s; i < end; i++) {
    if (b[i] === 0x45 && b[i + 1] === 0x78 && b[i + 2] === 0x69 && b[i + 3] === 0x66) return true;
  }
  return false;
}

function tiffOrientation(b) {
  try {
    const le = b[0] === 0x49 && b[1] === 0x49, be = b[0] === 0x4D && b[1] === 0x4D;
    if (!le && !be) return 1;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const off = dv.getUint32(4, le);
    if (off + 2 > b.length) return 1;
    const n = dv.getUint16(off, le);
    for (let k = 0; k < n; k++) {
      const p = off + 2 + k * 12;
      if (p + 12 > b.length) break;
      if (dv.getUint16(p, le) === 0x0112) return dv.getUint16(p + 8, le);
    }
  } catch (_) { /* sin orientación */ }
  return 1;
}

function applyOrientation(src, o) {
  const w = src.width, h = src.height;
  const t = { 2: [-1, 0, 0, 1, w, 0], 3: [-1, 0, 0, -1, w, h], 4: [1, 0, 0, -1, 0, h], 5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, h, 0], 7: [0, -1, -1, 0, h, w], 8: [0, -1, 1, 0, 0, w] }[o];
  if (!t) return src;
  const c = document.createElement('canvas');
  c.width = o >= 5 ? h : w;
  c.height = o >= 5 ? w : h;
  const g = c.getContext('2d');
  g.transform(...t);
  g.drawImage(src, 0, 0);
  return c;
}

// ---- vídeo: un fotograma para la miniatura (si el navegador no lo decodifica, una imagen genérica)
export async function videoSource(file) {
  const url = URL.createObjectURL(file);
  try {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
    const wait = (ev) => new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('tiempo agotado')), 15000);
      v.addEventListener(ev, () => { clearTimeout(t); res(); }, { once: true });
      v.addEventListener('error', () => { clearTimeout(t); rej(new Error('no se puede leer')); }, { once: true });
    });
    await wait('loadedmetadata');
    v.currentTime = Math.min(1, (v.duration || 2) / 2);
    await wait('seeked');
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    return c;
  } catch (_) {
    const c = document.createElement('canvas');
    c.width = 1000; c.height = 562;
    const g = c.getContext('2d');
    g.fillStyle = '#2a1f2e'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#ffffff'; g.font = '600 64px Inter, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('VÍDEO', c.width / 2, c.height / 2 - 20);
    g.font = '400 26px Inter, Arial, sans-serif';
    g.fillText(file.name.slice(0, 40), c.width / 2, c.height / 2 + 40);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}
