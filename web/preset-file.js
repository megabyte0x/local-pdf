// Fills a tool's PDF file input with the document the user already opened in the app.
// The native app adds `?preset=1&name=…` and serves the bytes at /preset-source.pdf.
(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('preset') !== '1') return;
    const waitMs = 15000;
    const nameCharsMax = 200;
    const raw = (params.get('name') || 'document.pdf').replace(/[\\/\u0000-\u001f]/g, '_');
    const trimmed = raw.slice(0, nameCharsMax).trim() || 'document.pdf';
    const name = /\.pdf$/i.test(trimmed) ? trimmed : trimmed + '.pdf';
    let filled = false;

    function acceptsPdf(input) {
        const accept = (input.getAttribute('accept') || '').toLowerCase();
        return !input.disabled && (accept === '' || accept.includes('pdf') || accept.includes('*'));
    }

    function findInput() {
        const preferred = document.getElementById('file-input');
        if (preferred instanceof HTMLInputElement && preferred.type === 'file'
                && acceptsPdf(preferred)) return preferred;
        for (const input of document.querySelectorAll('input[type="file"]')) {
            if (acceptsPdf(input)) return input;
        }
        return null;
    }

    async function fill(input) {
        console.assert(!filled, 'The opened PDF was already added');
        filled = true;
        const response = await fetch('/preset-source.pdf', { credentials: 'same-origin' });
        if (!response.ok) throw new Error('The opened PDF is unavailable: ' + response.status);
        const blob = await response.blob();
        const file = new File([blob], name, { type: 'application/pdf' });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        input.files = transfer.files;
        console.assert(input.files.length === 1, 'The opened PDF was not attached');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function start() {
        const deadline = Date.now() + waitMs;
        const observer = new MutationObserver(attempt);
        function attempt() {
            if (filled) return;
            const input = findInput();
            if (input) {
                observer.disconnect();
                // Give the tool's own scripts a moment to attach their listeners.
                setTimeout(() => fill(input).catch((error) => console.warn(error)), 300);
            } else if (Date.now() > deadline) {
                observer.disconnect();
            }
        }
        observer.observe(document.documentElement, { childList: true, subtree: true });
        setTimeout(() => observer.disconnect(), waitMs);
        attempt();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
