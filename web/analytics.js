(() => {
    const events = new Set(['screen_view', 'tool_start', 'tool_complete', 'tool_fail']);

    window.recordLocalPdfAnalytics = (event) => {
        if (!events.has(event)) return;
        try {
            Promise.resolve(window.LocalPdfExport?.analytics?.(event)).catch(() => {});
        } catch {}
    };

    window.recordLocalPdfAnalytics('screen_view');

    let working = false;
    let revision = 0;
    window.recordBentoPdfAnalytics = (phase) => {
        if (phase === 'start') {
            revision++;
            if (!working) {
                working = true;
                window.recordLocalPdfAnalytics('tool_start');
            }
        } else if (phase === 'hide') {
            const current = ++revision;
            queueMicrotask(() => {
                if (current === revision) working = false;
            });
        } else if (working && (phase === 'complete' || phase === 'fail')) {
            working = false;
            window.recordLocalPdfAnalytics('tool_' + phase);
        }
    };
})();
