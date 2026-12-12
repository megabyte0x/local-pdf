/* Set these URLs only once the public store listings exist. Null opens an
 * honest coming-soon dialog; it must never link to an unrelated app. */
const STORE_URLS = { android: null, ios: null };

// From pdf-common/docs/BENCHMARKS.md at 2d3032ec16d7e4d5c8508b2e77ff003256dc44ab.
// Values within a pair use the same units. These are library/desktop results,
// not mobile app measurements. Keep the source link and methodology with them.
const BENCHMARKS = {
    pdf: [
        {
            title: 'Open a 40-page PDF',
            ours: 24.07,
            reference: 67.03,
            unit: 'µs',
            library: 'lopdf',
            speedup: '2.78',
            key: 'load/text-40p',
        },
        {
            title: 'Merge two 40-page PDFs',
            ours: 270.3,
            reference: 613.1,
            unit: 'µs',
            library: 'lopdf',
            speedup: '2.27',
            key: 'merge-2x/text-40p',
        },
        {
            title: 'Rotate a 40-page PDF',
            ours: 77.80,
            reference: 193.5,
            unit: 'µs',
            library: 'lopdf',
            speedup: '2.49',
            key: 'rotate-90/text-40p',
        },
    ],
    compression: [
        {
            title: 'Compress PDF content · 2 MB, level 6',
            ours: 16.52,
            reference: 29.98,
            unit: 'ms',
            library: 'flate2',
            speedup: '1.81',
            key: 'zlib-compress/content-stream-2MB/6',
        },
        {
            title: 'Compress text · 4 MB, level 6',
            ours: 78.46,
            reference: 208.4,
            unit: 'ms',
            library: 'flate2',
            speedup: '2.66',
            key: 'zlib-compress/text-4MB/6',
        },
        {
            title: 'Decompress text · 4 MB',
            ours: 2.24,
            reference: 6.65,
            unit: 'ms',
            library: 'flate2',
            speedup: '2.96',
            key: 'zlib-decompress/text-4MB',
        },
    ],
    images: [
        {
            title: 'Encode a JPEG · 200 dpi, quality 85',
            ours: 25.94,
            reference: 72.47,
            unit: 'ms',
            library: 'jpeg-encoder',
            speedup: '2.79',
            key: 'jpeg-encode-letter-200dpi/85',
        },
        {
            title: 'Create a ZIP · level 6',
            ours: 81.34,
            reference: 221.4,
            unit: 'ms',
            library: 'zip',
            speedup: '2.72',
            key: 'zip-write-level6',
        },
        {
            title: 'Read a ZIP archive',
            ours: 2.57,
            reference: 7.79,
            unit: 'ms',
            library: 'zip',
            speedup: '3.03',
            key: 'zip-read-all',
        },
    ],
};

// Keep each category to three pairs so the comparison panel stays scannable.
const BENCHMARK_COUNT_MAX = 3;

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
        const chart = document.createElement('div');
        chart.className = 'benchmark-chart';
        chart.setAttribute('role', 'img');
        chart.setAttribute(
            'aria-label',
            `${item.title}: pdf-common ${item.ours} ${item.unit}, ` +
                `${item.library} ${item.reference} ${item.unit}. ${item.speedup} times as fast.`,
        );
        const title = document.createElement('div');
        title.className = 'chart-title';
        const label = document.createElement('span');
        label.textContent = item.title;
        const badge = document.createElement('strong');
        badge.textContent = `${item.speedup}× faster`;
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
