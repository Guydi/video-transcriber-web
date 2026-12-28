// Saving finished transcripts: a save dialog where the browser has one (Chrome,
// Edge), otherwise a regular download. Also builds the ZIP, without a library.

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// files: [{ name, blob }]. Stored without compression (the files are small).
export async function zip(files) {
  const d = new Date(), time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1;
  const date = (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate();
  const parts = [], central = [];
  let offset = 0;
  // 0x0800: names are UTF-8. The same 26 bytes appear in both kinds of header.
  const header = (sig, extra, h) => {
    const v = new DataView(new ArrayBuffer(4 + extra + 26));
    v.setUint32(0, sig, true); if (extra) v.setUint16(4, 20, true);
    [20, 0x0800, 0, time, date].forEach((x, i) => v.setUint16(4 + extra + i * 2, x, true));
    [h.crc, h.size, h.size].forEach((x, i) => v.setUint32(14 + extra + i * 4, x, true));
    v.setUint16(26 + extra, h.name.length, true);
    return v.buffer;
  };
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const h = { name: new TextEncoder().encode(f.name), crc: crc32(data), size: data.length };
    parts.push(header(0x04034b50, 0, h), h.name, data);
    const rest = new DataView(new ArrayBuffer(14)); rest.setUint32(10, offset, true);
    central.push(header(0x02014b50, 2, h), rest.buffer, h.name);
    offset += 30 + h.name.length + data.length;
  }
  const size = central.reduce((a, p) => a + p.byteLength, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// Call from a click. makeBlob() runs after the dialog, which must open right at the click.
// Returns the saved name, or null when the dialog was cancelled.
export async function saveFile(name, mime, makeBlob) {
  if (window.showSaveFilePicker) {
    let handle;
    try {
      const ext = name.slice(name.lastIndexOf('.'));
      handle = await window.showSaveFilePicker({ id: 'transcripts', startIn: 'downloads', suggestedName: name, types: [{ accept: { [mime.split(';')[0]]: [ext] } }] });
    } catch (e) {
      if (e.name === 'AbortError') return null;
      console.warn('no save dialog, downloading instead', e);
    }
    if (handle) {   // a failure here (such as a full disk) is reported to the user
      const blob = await makeBlob(), w = await handle.createWritable(); await w.write(blob); await w.close();
      return handle.name;
    }
  }
  download(await makeBlob(), name);
  return name;
}
