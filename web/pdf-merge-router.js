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
  if (options.pageRanges && (!Array.isArray(options.pageRanges) || options.pageRanges.length > 0)) {
    return { eligible: false, reason: 'advanced-option:pageRanges' };
  }
  if (Array.isArray(options.jobs)) {
    if (inputCount !== null && options.jobs.length !== inputCount) {
      return { eligible: false, reason: 'advanced-option:jobs' };
    }
    for (const job of options.jobs) {
      if (!job || job.rangeType !== 'all' || (job.rangeString && String(job.rangeString).trim())) {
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
      || error.status === 2
      || /not supported/i.test(String(error.message || ''))
    ),
  );
}

export function createMergeRouter({ rustMerge = null, fallbackMerge, optIn = false }) {
  if (typeof fallbackMerge !== 'function') {
    throw new Error('A fallbackMerge implementation is required.');
  }

  return async function mergeWithFallback(inputs, options = {}) {
    const enabled = options.optIn !== undefined ? Boolean(options.optIn) : Boolean(optIn);
    if (!enabled) {
      const bytes = await fallbackMerge(inputs, options);
      return { bytes, engine: 'fallback', reason: 'opt-in-disabled' };
    }

    const eligibility = canUseRustMerge(options, Array.isArray(inputs) ? inputs.length : null);
    if (!eligibility.eligible) {
      const bytes = await fallbackMerge(inputs, options);
      return { bytes, engine: 'fallback', reason: eligibility.reason };
    }

    if (typeof rustMerge !== 'function') {
      const bytes = await fallbackMerge(inputs, options);
      return { bytes, engine: 'fallback', reason: 'rust-unavailable' };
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
