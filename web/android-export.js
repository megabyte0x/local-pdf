(() => {
    // Exports stream to the native side in base64 chunks. The chunk size is a multiple of
    // three bytes so each chunk encodes without padding and the chunks concatenate exactly.
    const exportChunkBytes = 196608;
    const base64GroupBytes = 3;
    if (exportChunkBytes % base64GroupBytes !== 0) {
        throw new Error('Export chunks must be whole base64 groups.');
    }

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

    async function appendChunks(blob) {
        let appendedBytes = 0;
        for (let start = 0; start < blob.size; start += exportChunkBytes) {
            const chunk = blob.slice(start, start + exportChunkBytes);
            const encoded = await base64(chunk);
            if (!await LocalPdfExport.append(encoded)) {
                throw new Error('The export was interrupted.');
            }
            appendedBytes += chunk.size;
        }
        if (appendedBytes !== blob.size) throw new Error('The export lost or repeated bytes.');
    }

    async function save(source, name, asImage = false) {
        if (exporting) throw new Error('A file is already being prepared.');
        exporting = true;
        let started = false;
        try {
            const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
            started = await LocalPdfExport.begin(name, blob.type || '', blob.size);
            if (!started) throw new Error('Finish the current save first, or try a smaller file.');
            await appendChunks(blob);
            const result = await (asImage
                ? LocalPdfExport.finishImage()
                : LocalPdfExport.finish());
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
    window.saveLocalPdfFile = (blob, name) => save(blob, name);

    // Sign and Fill PDF forms save from a viewer frame inside the page. On iOS only the page can
    // reach the app, so a frame hands the page its bytes.
    async function saveFile(source, name) {
        if (window === window.top) return save(source, name);
        const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
        return window.top.saveLocalPdfFile(blob, openedName(name));
    }

    // The viewers make up a name for the PDF they save. The page notes the opened file's name on
    // the frame, so the saved PDF keeps it.
    function openedName(name) {
        const opened = window.frameElement?.dataset.fileName;
        return opened && /\.pdf$/i.test(name) ? opened : name;
    }

    const reportFailure = (error) => alert(error.message || 'Could not export this file.');

    // FileSaver, which Add stamps bundles, uses a saveAs that is already there. Its own way clicks
    // a link outside the document, or opens a window, and neither reaches the app.
    window.saveAs = (source, name) => {
        saveFile(source, name || source.name || 'document').catch(reportFailure);
    };

    function isLocalHref(href) {
        return href.startsWith('blob:')
            || href.startsWith('data:')
            || href.startsWith(location.origin + '/');
    }

    function download(anchor) {
        if (!anchor?.hasAttribute('download') || !anchor.href) return false;
        const href = anchor.href;
        if (!isLocalHref(href)) return false;
        const name = anchor.download || new URL(href).pathname.split('/').pop() || 'document';
        saveFile(urls.get(href) ?? href, name).catch(reportFailure);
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
