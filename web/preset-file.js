// Fills a tool's PDF file input with the document the user already opened in the app.
// The native app adds `?preset=1&name=…` and serves the bytes at /preset-source.pdf.
(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('preset') !== '1') return;
    // Once the page has loaded, a tool that hides its listener still gets the file after this.
    const waitMs = 5000;
    const nameCharsMax = 200;
    const raw = (params.get('name') || 'document.pdf').replace(/[\\/\u0000-\u001f]/g, '_');
    const trimmed = raw.slice(0, nameCharsMax).trim() || 'document.pdf';
    const name = /\.pdf$/i.test(trimmed) ? trimmed : trimmed + '.pdf';
    let filled = false;

    // A tool sees the file only if its own script already listens, and on a slow device that can be
    // well after the input appears. So note which inputs have a listener.
    const heard = new WeakSet();
    const addListener = EventTarget.prototype.addEventListener;
    let onHeard = () => {};
    EventTarget.prototype.addEventListener = function (type, ...rest) {
        addListener.call(this, type, ...rest);
        if (type === 'change' && this instanceof HTMLInputElement && this.type === 'file') {
            heard.add(this);
            onHeard();
        }
    };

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
        const observer = new MutationObserver(attempt);
        function stop() {
            observer.disconnect();
            EventTarget.prototype.addEventListener = addListener;
        }
        function attempt(last) {
            if (filled) return;
            const input = findInput();
            if (!input || (last !== true && !heard.has(input))) return;
            filled = true;
            stop();
            // Let the script that added the listener finish its own set-up first.
            setTimeout(() => fill(input).catch((error) => console.warn(error)), 0);
        }
        window.addEventListener('load', () => setTimeout(() => {
            attempt(true);
            stop();
        }, waitMs), { once: true });
        onHeard = attempt;
        observer.observe(document.documentElement, { childList: true, subtree: true });
        attempt();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
