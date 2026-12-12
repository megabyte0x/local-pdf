/* Set these URLs only once the public store listings exist. Null opens an
 * honest coming-soon dialog; it must never link to an unrelated app. */
const STORE_URLS = { android: null, ios: null };

// From pdf-common/docs/BENCHMARKS.md at 2d3032ec16d7e4d5c8508b2e77ff003256dc44ab.
// Values within a pair use the same units. These are library/desktop results,
// not mobile app measurements. Keep the source link and methodology with them.
const BENCHMARKS = {
  pdf: [
    { title: 'Open a 40-page PDF', ours: 24.07, reference: 67.03, unit: 'µs', library: 'lopdf', speedup: '2.78', key: 'load/text-40p' },
    { title: 'Merge two 40-page PDFs', ours: 270.3, reference: 613.1, unit: 'µs', library: 'lopdf', speedup: '2.27', key: 'merge-2x/text-40p' },
    { title: 'Rotate a 40-page PDF', ours: 77.80, reference: 193.5, unit: 'µs', library: 'lopdf', speedup: '2.49', key: 'rotate-90/text-40p' },
  ],
  compression: [
    { title: 'Compress PDF content · 2 MB, level 6', ours: 16.52, reference: 29.98, unit: 'ms', library: 'flate2', speedup: '1.81', key: 'zlib-compress/content-stream-2MB/6' },
    { title: 'Compress text · 4 MB, level 6', ours: 78.46, reference: 208.4, unit: 'ms', library: 'flate2', speedup: '2.66', key: 'zlib-compress/text-4MB/6' },
    { title: 'Decompress text · 4 MB', ours: 2.24, reference: 6.65, unit: 'ms', library: 'flate2', speedup: '2.96', key: 'zlib-decompress/text-4MB' },
  ],
  images: [
    { title: 'Encode a JPEG · 200 dpi, quality 85', ours: 25.94, reference: 72.47, unit: 'ms', library: 'jpeg-encoder', speedup: '2.79', key: 'jpeg-encode-letter-200dpi/85' },
    { title: 'Create a ZIP · level 6', ours: 81.34, reference: 221.4, unit: 'ms', library: 'zip', speedup: '2.72', key: 'zip-write-level6' },
    { title: 'Read a ZIP archive', ours: 2.57, reference: 7.79, unit: 'ms', library: 'zip', speedup: '3.03', key: 'zip-read-all' },
  ],
};

function renderCharts(category) {
  const panel = document.getElementById('chart-results');
  panel.replaceChildren();
  panel.setAttribute('aria-labelledby', `chart-${category}`);
  for (const item of BENCHMARKS[category]) {
    const chart = document.createElement('div');
    chart.className = 'benchmark-chart';
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', `${item.title}: pdf-common ${item.ours} ${item.unit}, ${item.library} ${item.reference} ${item.unit}. ${item.speedup} times as fast.`);
    const title = document.createElement('div');
    title.className = 'chart-title';
    const label = document.createElement('span');
    label.textContent = item.title;
    const badge = document.createElement('strong');
    badge.textContent = `${item.speedup}× faster`;
    title.append(label, badge);
    chart.append(title);
    const maximum = Math.max(item.ours, item.reference);
    for (const [name, value, isReference] of [['pdf-common', item.ours, false], [item.library, item.reference, true]]) {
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
      bar.style.setProperty('--bar-width', `${value / maximum * 100}%`);
      track.append(bar);
      const number = document.createElement('span');
      number.className = 'bar-value';
      number.textContent = `${value} ${item.unit}`;
      row.append(nameLabel, track, number);
      chart.append(row);
    }
    panel.append(chart);
  }
}

function activateTab(tab) {
  const tablist = tab.closest('[role="tablist"]');
  const isPlatform = tablist.classList.contains('platform-tabs');
  for (const sibling of tablist.querySelectorAll('[role="tab"]')) {
    const selected = sibling === tab;
    sibling.setAttribute('aria-selected', String(selected));
    sibling.tabIndex = selected ? 0 : -1;
    if (isPlatform) document.getElementById(sibling.getAttribute('aria-controls')).hidden = !selected;
  }
  if (!isPlatform) renderCharts(tab.dataset.category);
}

for (const tablist of document.querySelectorAll('[role="tablist"]')) {
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
  for (const tab of tabs) {
    tab.addEventListener('click', () => activateTab(tab));
    tab.addEventListener('keydown', event => {
      const index = tabs.indexOf(tab);
      let next;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = tabs.length - 1;
      if (next === undefined) return;
      event.preventDefault();
      activateTab(tabs[next]);
      tabs[next].focus();
    });
  }
}

const downloadDialog = document.getElementById('downloads');
for (const link of document.querySelectorAll('[data-store]')) {
  const platform = link.dataset.store;
  if (STORE_URLS[platform]) {
    link.href = STORE_URLS[platform];
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.querySelector('small').textContent = platform === 'ios' ? 'DOWNLOAD ON THE' : 'GET IT ON';
  } else {
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', event => {
      event.preventDefault();
      document.getElementById('download-message').textContent = platform === 'ios'
        ? 'The App Store release is coming soon. In the meantime, explore the free, open-source project on GitHub.'
        : 'The Google Play release is coming soon. In the meantime, explore the free, open-source project on GitHub.';
      downloadDialog.showModal();
    });
  }
}
downloadDialog.querySelector('.dialog-close').addEventListener('click', () => downloadDialog.close());
downloadDialog.addEventListener('click', event => {
  if (event.target !== downloadDialog) return;
  const bounds = downloadDialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) downloadDialog.close();
});
renderCharts('pdf');
