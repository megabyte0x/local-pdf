/* Set these URLs only once the public store listings exist. Null opens an
 * honest coming-soon dialog; it must never link to an unrelated app. */
const STORE_URLS = { android: null, ios: null };

// From pdf-common/docs/benchmarks/RESULTS-x86.md at tag 0.1.0.
// Values within a pair use the same units. These are library/desktop results,
// not mobile app measurements. Keep the source link and methodology with them.
const BENCHMARKS = {
    pdf: [
        {
            title: 'Merge two 40-page PDFs',
            ours: 369.4,
            reference: 1285,
            unit: 'µs',
            library: 'qpdf',
            speedup: '3.48',
            key: 'merge-2x/text-40p',
        },
        {
            title: 'Rotate a 40-page PDF',
            ours: 106.4,
            reference: 461.1,
            unit: 'µs',
            library: 'qpdf',
            speedup: '4.33',
            key: 'rotate-90/text-40p',
        },
        {
            title: 'Open a 40-page PDF',
            ours: 42.08,
            reference: 34.91,
            unit: 'µs',
            library: 'qpdf',
            speedup: '0.83',
            key: 'load/text-40p',
        },
    ],
    compression: [
        {
            title: 'Compress PDF content · 2 MB, level 6',
            ours: 21.42,
            reference: 32.13,
            unit: 'ms',
            library: 'zlib',
            speedup: '1.5',
            key: 'zlib-compress/content-stream-2MB/6',
        },
        {
            title: 'Compress text · 4 MB, level 6',
            ours: 100.5,
            reference: 237.4,
            unit: 'ms',
            library: 'zlib',
            speedup: '2.36',
            key: 'zlib-compress/text-4MB/6',
        },
        {
            title: 'Decompress text · 4 MB',
            ours: 2.746,
            reference: 11.01,
            unit: 'ms',
            library: 'zlib',
            speedup: '4.01',
            key: 'zlib-decompress/text-4MB',
        },
    ],
    images: [
        {
            title: 'Encode a JPEG · 200 dpi, quality 85',
            ours: 22.1,
            reference: 35.87,
            unit: 'ms',
            library: 'libjpeg-turbo',
            speedup: '1.62',
            key: 'jpeg-encode-letter-200dpi/85',
        },
        {
            title: 'Create a ZIP · level 6',
            ours: 103.9,
            reference: 186.7,
            unit: 'ms',
            library: 'zip',
            speedup: '1.8',
            key: 'zip-write-level6',
        },
        {
            title: 'Read a ZIP archive',
            ours: 3.021,
            reference: 6.315,
            unit: 'ms',
            library: 'zip',
            speedup: '2.09',
            key: 'zip-read-all',
        },
    ],
};

// Keep each category to three pairs so the comparison panel stays scannable.
const BENCHMARK_COUNT_MAX = 3;
// Published times and ratios are rounded separately.
const SPEEDUP_ERROR_MAX = 0.01;

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

function renderCharts(category) {
    assert(
        Object.prototype.hasOwnProperty.call(BENCHMARKS, category),
        `Unknown benchmark category: ${category}`,
    );
    const panel = document.getElementById('chart-results');
    assert(panel?.getAttribute('role') === 'tabpanel', 'Missing benchmark panel');
    const items = BENCHMARKS[category];
    assert(items.length > 0, `Empty benchmark category: ${category}`);
    assert(items.length <= BENCHMARK_COUNT_MAX, `Too many benchmarks in ${category}`);
    panel.replaceChildren();
    panel.setAttribute('aria-labelledby', `chart-${category}`);
    for (const item of items) {
        assert(Number.isFinite(item.ours) && item.ours > 0, `Invalid pdf-common time: ${item.key}`);
        assert(
            Number.isFinite(item.reference) && item.reference > 0,
            `Invalid reference time: ${item.key}`,
        );
        // The published ratio must agree with the times, so the badge can't claim the wrong winner.
        assert(
            Math.abs(item.reference / item.ours - Number(item.speedup)) < SPEEDUP_ERROR_MAX,
            `Speed-up does not match the times: ${item.key}`,
        );
        const isSlower = item.ours > item.reference;
        const chart = document.createElement('div');
        chart.className = 'benchmark-chart';
        chart.setAttribute('role', 'img');
        chart.setAttribute(
            'aria-label',
            `${item.title}: pdf-common ${item.ours} ${item.unit}, ` +
                `${item.library} ${item.reference} ${item.unit}. ` +
                `${item.speedup} times as fast${isSlower ? ', so pdf-common is slower' : ''}.`,
        );
        const title = document.createElement('div');
        title.className = 'chart-title';
        const label = document.createElement('span');
        label.textContent = item.title;
        const badge = document.createElement('strong');
        badge.textContent = `${item.speedup}× ${isSlower ? '· slower' : 'faster'}`;
        badge.classList.toggle('slower', isSlower);
        title.append(label, badge);
        chart.append(title);
        const timeMax = Math.max(item.ours, item.reference);
        const measurements = [
            ['pdf-common', item.ours, false],
            [item.library, item.reference, true],
        ];
        for (const [name, time, isReference] of measurements) {
            const row = document.createElement('div');
            row.className = `bar-row${isReference ? ' reference' : ''}`;
            row.setAttribute('aria-hidden', 'true');
            const nameLabel = document.createElement('span');
            nameLabel.className = 'bar-name';
            nameLabel.textContent = name;
            const track = document.createElement('div');
            track.className = 'bar-track';
            const bar = document.createElement('div');
            bar.className = 'bar';
            const widthPercent = (time / timeMax) * 100;
            bar.style.setProperty('--bar-width', `${widthPercent}%`);
            track.append(bar);
            const number = document.createElement('span');
            number.className = 'bar-value';
            number.textContent = `${time} ${item.unit}`;
            row.append(nameLabel, track, number);
            chart.append(row);
        }
        panel.append(chart);
    }
}

function activateTab(tab, tabs, isPlatform) {
    assert(tabs.includes(tab), 'Cannot activate a tab outside its own tablist');
    for (const sibling of tabs) {
        const selected = sibling === tab;
        sibling.setAttribute('aria-selected', String(selected));
        sibling.tabIndex = selected ? 0 : -1;
        if (isPlatform) {
            const panel = document.getElementById(sibling.getAttribute('aria-controls'));
            assert(
                panel?.getAttribute('aria-labelledby') === sibling.id,
                'Mismatched platform panel',
            );
            panel.hidden = !selected;
        }
    }
    if (!isPlatform) {
        renderCharts(tab.dataset.category);
    }
}

for (const tablist of document.querySelectorAll('[role="tablist"]')) {
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    const isPlatform = tablist.classList.contains('platform-tabs');
    assert(tabs.length > 0, 'A tablist must contain at least one tab');
    assert(
        tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true').length === 1,
        'A tablist must start with exactly one selected tab',
    );
    for (const tab of tabs) {
        tab.addEventListener('click', () => activateTab(tab, tabs, isPlatform));
        tab.addEventListener('keydown', (event) => {
            const tabIndex = tabs.indexOf(tab);
            const tabCount = tabs.length;
            let nextIndex;
            if (event.key === 'ArrowRight') nextIndex = (tabIndex + 1) % tabCount;
            if (event.key === 'ArrowLeft') nextIndex = (tabIndex + tabCount - 1) % tabCount;
            if (event.key === 'Home') nextIndex = 0;
            if (event.key === 'End') nextIndex = tabCount - 1;
            if (nextIndex === undefined) return;
            event.preventDefault();
            activateTab(tabs[nextIndex], tabs, isPlatform);
            tabs[nextIndex].focus();
        });
    }
}

const downloadDialog = document.getElementById('downloads');
assert(downloadDialog instanceof HTMLDialogElement, 'Missing native download dialog');
const downloadMessage = document.getElementById('download-message');
assert(downloadDialog.contains(downloadMessage), 'Download message must be inside the dialog');
const closeDownload = downloadDialog.querySelector('.dialog-close');
assert(closeDownload instanceof HTMLButtonElement, 'Missing download dialog close button');

for (const link of document.querySelectorAll('[data-store]')) {
    const platform = link.dataset.store;
    assert(
        Object.prototype.hasOwnProperty.call(STORE_URLS, platform),
        `Unknown download platform: ${platform}`,
    );
    if (STORE_URLS[platform]) {
        link.href = STORE_URLS[platform];
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.querySelector('small').textContent =
            platform === 'ios' ? 'DOWNLOAD ON THE' : 'GET IT ON';
    } else {
        link.setAttribute('aria-haspopup', 'dialog');
        link.addEventListener('click', (event) => {
            event.preventDefault();
            const storeName = platform === 'ios' ? 'App Store' : 'Google Play';
            downloadMessage.textContent =
                `The ${storeName} release is coming soon. ` +
                'In the meantime, explore the free, open-source project on GitHub.';
            downloadDialog.showModal();
        });
    }
}
closeDownload.addEventListener('click', () => downloadDialog.close());
downloadDialog.addEventListener('click', (event) => {
    if (event.target !== downloadDialog) return;
    const bounds = downloadDialog.getBoundingClientRect();
    const outsideX = event.clientX < bounds.left || event.clientX > bounds.right;
    const outsideY = event.clientY < bounds.top || event.clientY > bounds.bottom;
    if (outsideX || outsideY) downloadDialog.close();
});
renderCharts('pdf');
