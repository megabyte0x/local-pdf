const STATUS_UNSUPPORTED = 2;

function hasAdvancedPageRanges(pageRanges) {
    return Boolean(pageRanges && (!Array.isArray(pageRanges) || pageRanges.length > 0));
}

function isWholeFileJob(job) {
    return Boolean(job && job.rangeType === 'all' &&
        (!job.rangeString || !String(job.rangeString).trim()));
}

export function canUseRustMerge(options = {}, inputCount = null) {
    if (!options || typeof options !== 'object') {
        return { eligible: true, reason: null };
    }
    if (options.retainPageLabels) {
        return { eligible: false, reason: 'advanced-option:retainPageLabels' };
    }
    if (options.removeDuplicateFonts) {
        return { eligible: false, reason: 'advanced-option:removeDuplicateFonts' };
    }
    if (options.preserveBookmarks || options.addBookmarks) {
        return { eligible: false, reason: 'advanced-option:bookmarks' };
    }
    if (options.preserveAcroForm) {
        return { eligible: false, reason: 'advanced-option:acroForm' };
    }
    if (hasAdvancedPageRanges(options.pageRanges)) {
        return { eligible: false, reason: 'advanced-option:pageRanges' };
    }
    if (Array.isArray(options.jobs)) {
        if (inputCount !== null && options.jobs.length !== inputCount) {
            return { eligible: false, reason: 'advanced-option:jobs' };
        }
        for (const job of options.jobs) {
            if (!isWholeFileJob(job)) {
                return { eligible: false, reason: 'advanced-option:jobs' };
            }
        }
    }
    return { eligible: true, reason: null };
}

function isUnsupportedRustError(error) {
    return Boolean(
        error && (
            error.code === 'UNSUPPORTED_PDF'
            || error.status === STATUS_UNSUPPORTED
            || /not supported/i.test(String(error.message || ''))
        ),
    );
}

function rustBypassReason(enabled, rustMerge, inputs, options) {
    if (!enabled) {
        return 'opt-in-disabled';
    }
    const { eligible, reason } = canUseRustMerge(
        options, Array.isArray(inputs) ? inputs.length : null,
    );
    if (!eligible) {
        return reason;
    }
    if (typeof rustMerge !== 'function') {
        return 'rust-unavailable';
    }
    return null;
}

export function createMergeRouter({ rustMerge = null, fallbackMerge, optIn = false }) {
    if (typeof fallbackMerge !== 'function') {
        throw new Error('A fallbackMerge implementation is required.');
    }

    return async function mergeWithFallback(inputs, options = {}) {
        const enabled = options.optIn !== undefined ? Boolean(options.optIn) : Boolean(optIn);
        const bypassReason = rustBypassReason(enabled, rustMerge, inputs, options);
        if (bypassReason !== null) {
            const bytes = await fallbackMerge(inputs, options);
            return { bytes, engine: 'fallback', reason: bypassReason };
        }

        try {
            const bytes = await rustMerge(inputs);
            return { bytes, engine: 'rust-wasm', reason: null };
        } catch (error) {
            const reason = isUnsupportedRustError(error) ? 'unsupported-pdf' : 'rust-error';
            const bytes = await fallbackMerge(inputs, options);
            return {
                bytes,
                engine: 'fallback',
                reason,
                rustError: error instanceof Error ? error.message : String(error),
            };
        }
    };
}
