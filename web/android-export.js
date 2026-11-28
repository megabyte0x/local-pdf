(() => {
  const urls = new Map();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  const click = HTMLAnchorElement.prototype.click;
  let exporting = false;

  URL.createObjectURL = (value) => {
    const url = create(value);
    if (value instanceof Blob) urls.set(url, value);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    urls.delete(url);
    revoke(url);
  };

  const base64 = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

  async function save(source, name, asImage = false) {
    if (exporting) throw new Error('A file is already being prepared.');
    exporting = true;
    let started = false;
    try {
      const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
      started = await LocalPdfExport.begin(name, blob.type || '', blob.size);
      if (!started) throw new Error('Finish the current save first, or try a smaller file.');
      for (let start = 0; start < blob.size; start += 196608) {
        const encoded = await base64(blob.slice(start, start + 196608));
        if (!await LocalPdfExport.append(encoded)) throw new Error('The export was interrupted.');
      }
      const result = await (asImage ? LocalPdfExport.finishImage() : LocalPdfExport.finish());
      if (!result) throw new Error('The export was interrupted.');
      return result;
    } finally {
      try {
        if (started) await LocalPdfExport.abort();
      } finally {
        exporting = false;
      }
    }
  }

  window.stageLocalPdfImage = (blob, name) => save(blob, name, true);

  function download(anchor) {
    if (!anchor?.hasAttribute('download') || !anchor.href) return false;
    const href = anchor.href;
    if (!(href.startsWith('blob:') || href.startsWith('data:') || href.startsWith(location.origin + '/'))) return false;
    const name = anchor.download || new URL(href).pathname.split('/').pop() || 'document';
    save(urls.get(href) ?? href, name).catch((error) => alert(error.message || 'Could not export this file.'));
    return true;
  }

  HTMLAnchorElement.prototype.click = function () {
    if (!download(this)) click.call(this);
  };
  document.addEventListener('click', (event) => {
    if (download(event.target.closest?.('a[download]'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
})();
