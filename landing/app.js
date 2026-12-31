const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/* Set these URLs only once the public store listings exist. Null opens an
 * honest coming-soon dialog; it must never link to an unrelated app.
 * The App Store URL has no country, so Apple opens the visitor's own store. */
const STORE_URLS = {
    android: null,
    ios: 'https://apps.apple.com/app/local-pdf-offline-toolkit/id6840403845',
};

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

// Keep each category to at most three pairs so the comparison panel stays scannable.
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
        // The badge says "faster". Slower results are named in the methodology text instead.
        assert(item.ours < item.reference, `Not faster than the reference: ${item.key}`);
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
            bar.dataset.share = String(time / timeMax);
            track.append(bar);
            const number = document.createElement('span');
            number.className = 'bar-value';
            number.textContent = `${time} ${item.unit}`;
            row.append(nameLabel, track, number);
            chart.append(row);
        }
        panel.append(chart);
    }
    race();
}

/* Every bar grows at the same speed, so the shorter time finishes first: the picture is the race
 * itself. Bars wait for the panel to be on screen the first time. */
const RACE_MS = 1800;
let raceSeen = false;
let raceBars = [];

function race() {
    if (reducedMotion.matches) return;
    raceBars = Array.from(document.querySelectorAll('#chart-results .bar'), (bar) =>
        bar.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0)' }], {
            duration: RACE_MS * Number(bar.dataset.share),
            easing: 'linear',
            fill: 'backwards',
        }),
    );
    if (!raceSeen) raceBars.forEach((animation) => animation.pause());
}

function activateTab(tab, tabs) {
    assert(tabs.includes(tab), 'Cannot activate a tab outside its own tablist');
    for (const sibling of tabs) {
        const selected = sibling === tab;
        sibling.setAttribute('aria-selected', String(selected));
        sibling.tabIndex = selected ? 0 : -1;
    }
    renderCharts(tab.dataset.category);
}

for (const tablist of document.querySelectorAll('[role="tablist"]')) {
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    assert(tabs.length > 0, 'A tablist must contain at least one tab');
    assert(
        tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true').length === 1,
        'A tablist must start with exactly one selected tab',
    );
    for (const tab of tabs) {
        tab.addEventListener('click', () => activateTab(tab, tabs));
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
            activateTab(tabs[nextIndex], tabs);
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
    } else {
        link.setAttribute('aria-haspopup', 'dialog');
        link.addEventListener('click', (event) => {
            event.preventDefault();
            const storeName = platform === 'ios' ? 'App Store' : 'Google Play';
            downloadMessage.textContent =
                `The ${storeName} release is coming soon. ` +
                'Until then, you can build the app yourself from its source.';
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
document.getElementById('chart-replay').addEventListener('click', race);
new IntersectionObserver(
    (entries, observer) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        raceSeen = true;
        raceBars.forEach((animation) => animation.play());
        observer.disconnect();
    },
    { threshold: 0.35 },
).observe(document.getElementById('chart-results'));

setUpFan(document.getElementById('stage'));
setUpDemo(document.getElementById('tray'));
setUpJobs(document.querySelector('.job-list'), document.querySelector('.job-stage'));

/* The hero: sample pages fan out from behind the phone, follow a sideways drag, and fold back
 * into it as the page scrolls on. Each page is a small spring, so a drag can interrupt it. */
function setUpFan(stage) {
    const SPREAD_MAX = 1.3;
    const STIFFNESS = 130;
    const DAMPING = 19;
    const STEP_S = 1 / 120;
    const pages = Array.from(stage.querySelectorAll('.fan-page'), (element) => ({
        element,
        value: 0,
        speed: 0,
        // The outer pages leave first, and the gaps shrink towards the phone.
        startsAt: [0, 210, 150, 80, 0][Math.abs(Number(element.dataset.offset))],
    }));
    assert(pages.length > 0, 'The hero needs its pages');
    let open = 1;
    let fold = 1;
    let drag = null;
    let frame = 0;
    let last = 0;
    let introStart = null;

    const place = (page) => page.element.style.setProperty('--spread', page.value.toFixed(4));

    function tick(now) {
        introStart ??= now;
        let elapsed = Math.min((now - (last || now)) / 1000, 0.05);
        last = now;
        const target = open * fold;
        let moving = false;
        for (; elapsed > 0; elapsed -= STEP_S) {
            for (const page of pages) {
                if (now - introStart < page.startsAt) continue;
                page.speed += (STIFFNESS * (target - page.value) - DAMPING * page.speed) * STEP_S;
                page.value += page.speed * STEP_S;
            }
        }
        for (const page of pages) {
            const waiting = now - introStart < page.startsAt;
            if (waiting || Math.abs(target - page.value) > 0.001 || Math.abs(page.speed) > 0.01) {
                moving = true;
            } else {
                page.value = target;
                page.speed = 0;
            }
            place(page);
        }
        frame = moving ? requestAnimationFrame(tick) : 0;
        if (!moving) last = 0;
    }

    function wake() {
        if (reducedMotion.matches) {
            for (const page of pages) {
                page.value = open;
                place(page);
            }
        } else if (!frame) {
            frame = requestAnimationFrame(tick);
        }
    }

    function followScroll() {
        const bounds = stage.getBoundingClientRect();
        if (bounds.bottom < -200) return;
        const middle = bounds.top + bounds.height * 0.6;
        const next = Math.min(Math.max(middle / (innerHeight * 0.45), 0), 1);
        if (next === fold) return;
        fold = next;
        wake();
    }

    stage.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        const bounds = stage.getBoundingClientRect();
        // Pulling away from the phone opens the fan, on either side of it.
        const side = event.clientX < bounds.left + bounds.width / 2 ? -1 : 1;
        drag = { x: event.clientX, open, side, reach: bounds.width * 0.4 };
        stage.setPointerCapture(event.pointerId);
        stage.classList.add('is-dragging');
    });
    stage.addEventListener('pointermove', (event) => {
        if (!drag) return;
        const pulled = ((event.clientX - drag.x) * drag.side) / drag.reach;
        open = Math.min(Math.max(drag.open + pulled, 0), SPREAD_MAX);
        wake();
    });
    const release = () => {
        drag = null;
        stage.classList.remove('is-dragging');
    };
    stage.addEventListener('pointerup', release);
    stage.addEventListener('pointercancel', release);
    addEventListener('scroll', followScroll, { passive: true });
    followScroll();
    wake();
}

/* The demo: put sample pages in order and save them as a real PDF, built here from the pictures
 * that the page already loaded. */
function setUpDemo(tray) {
    const save = document.getElementById('demo-save');
    const reset = document.getElementById('demo-reset');
    const status = document.getElementById('demo-status');
    const sheets = Array.from(tray.querySelectorAll('.sheet'));
    const BIND_MS = 700;
    let order = [...sheets];
    let bound = false;

    const kept = () => order.filter((sheet) => !sheet.classList.contains('is-out'));
    const pitch = () => (tray.clientWidth - sheets[0].offsetWidth) / (sheets.length - 1);
    const count = (total) => `${total} ${total === 1 ? 'page' : 'pages'}`;

    function layout() {
        const step = pitch();
        const pages = kept();
        order.forEach((sheet, index) => {
            const isOut = sheet.classList.contains('is-out');
            const number = pages.indexOf(sheet) + 1;
            const { name } = sheet.dataset;
            sheet.style.zIndex = String(bound ? order.length - index : index + 1);
            if (!sheet.classList.contains('is-held')) {
                sheet.style.transform = bound
                    ? `translate(${Math.max(number - 1, 0) * 5}px, ${Math.max(number - 1, 0) * 3}px)`
                    : `translate(${index * step}px, ${isOut ? 14 : 0}px)`;
            }
            sheet.querySelector('.sheet-number').textContent = isOut ? 'Left out' : String(number);
            sheet
                .querySelector('.sheet-page')
                .setAttribute('aria-label', isOut ? `${name}, left out` : `Page ${number}, ${name}`);
        });
        save.disabled = pages.length === 0;
    }

    function move(sheet, index) {
        const from = order.indexOf(sheet);
        const to = Math.min(Math.max(index, 0), order.length - 1);
        if (from === to) return false;
        order.splice(from, 1);
        order.splice(to, 0, sheet);
        layout();
        return true;
    }

    for (const sheet of sheets) {
        const { name } = sheet.dataset;
        const page = sheet.querySelector('.sheet-page');
        const toggle = sheet.querySelector('.sheet-toggle');
        let hold = null;

        page.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            hold = { x: event.clientX, y: event.clientY, left: order.indexOf(sheet) * pitch() };
            page.setPointerCapture(event.pointerId);
        });
        page.addEventListener('pointermove', (event) => {
            if (!hold) return;
            const x = event.clientX - hold.x;
            if (!sheet.classList.contains('is-held') && Math.abs(x) < 4) return;
            sheet.classList.add('is-held');
            const left = Math.min(Math.max(hold.left + x, -20), pitch() * (order.length - 1) + 20);
            const lift = Math.min(Math.max((event.clientY - hold.y) * 0.3, -28), 28);
            sheet.style.transform = `translate(${left}px, ${lift}px)`;
            move(sheet, Math.round(left / pitch()));
        });
        const drop = () => {
            if (!hold) return;
            hold = null;
            if (!sheet.classList.contains('is-held')) return;
            sheet.classList.remove('is-held');
            layout();
            status.textContent = `${name} is now in place ${order.indexOf(sheet) + 1}`;
        };
        page.addEventListener('pointerup', drop);
        page.addEventListener('pointercancel', drop);
        page.addEventListener('keydown', (event) => {
            const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
            if (!direction) return;
            event.preventDefault();
            if (move(sheet, order.indexOf(sheet) + direction)) {
                status.textContent = `${name} is now in place ${order.indexOf(sheet) + 1}`;
            }
        });
        toggle.addEventListener('click', () => {
            const isOut = sheet.classList.toggle('is-out');
            label(toggle, name, isOut);
            layout();
            const total = kept().length;
            status.textContent = total > 0 ? count(total) : 'Put back at least one page to save';
        });
    }

    function label(toggle, name, isOut) {
        const action = isOut ? 'Put back' : 'Leave out';
        toggle.setAttribute('aria-pressed', String(isOut));
        toggle.setAttribute('aria-label', `${action} ${name}`);
        toggle.title = action;
        toggle.querySelector('use').setAttribute('href', isOut ? '#icon-put-back' : '#icon-leave-out');
    }

    async function build() {
        const pages = kept().map((sheet) => sheet.querySelector('img'));
        bound = true;
        tray.classList.add('is-bound');
        tray.inert = true;
        save.disabled = true;
        layout();
        save.disabled = true;
        status.textContent = 'Building your PDF';
        try {
            const [pictures] = await Promise.all([
                Promise.all(pages.map(readPicture)),
                new Promise((resolve) => setTimeout(resolve, reducedMotion.matches ? 0 : BIND_MS)),
            ]);
            const pdf = pdfFromJpegs(pictures);
            const link = document.createElement('a');
            link.href = URL.createObjectURL(pdf);
            link.download = 'local-pdf-demo.pdf';
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 60000);
            const size = `${Math.round(pdf.size / 1000)} KB`;
            status.textContent = `Saved local-pdf-demo.pdf: ${count(pages.length)}, ${size}, no upload.`;
        } catch {
            status.textContent = 'The sample pages didn’t load. Reload this page and try again.';
        }
        reset.hidden = false;
        save.hidden = true;
        reset.focus({ preventScroll: true });
    }

    save.addEventListener('click', build);
    reset.addEventListener('click', () => {
        bound = false;
        order = [...sheets];
        tray.classList.remove('is-bound');
        tray.inert = false;
        for (const sheet of sheets) {
            sheet.classList.remove('is-out');
            label(sheet.querySelector('.sheet-toggle'), sheet.dataset.name, false);
        }
        layout();
        save.hidden = false;
        reset.hidden = true;
        status.textContent = `${sheets.length} sample pages`;
        save.focus({ preventScroll: true });
    });
    new ResizeObserver(layout).observe(tray);
    layout();
}

async function readPicture(image) {
    const response = await fetch(image.src, { cache: 'force-cache' });
    if (!response.ok) throw new Error(`Could not read ${image.src}`);
    const width = Number(image.getAttribute('width'));
    const height = Number(image.getAttribute('height'));
    return { bytes: new Uint8Array(await response.arrayBuffer()), width, height };
}

/* A PDF can hold JPEG data as it is, so each page is one picture drawn to fill an A4 sheet. */
function pdfFromJpegs(pictures) {
    assert(pictures.length > 0, 'A PDF needs at least one page');
    const A4 = [595, 842];
    const encoder = new TextEncoder();
    const parts = [];
    const offsets = [];
    let length = 0;
    const write = (part) => {
        const bytes = typeof part === 'string' ? encoder.encode(part) : part;
        parts.push(bytes);
        length += bytes.length;
    };
    const object = (...content) => {
        offsets.push(length);
        write(`${offsets.length} 0 obj\n`);
        content.forEach(write);
        write('\nendobj\n');
    };
    const pageId = (index) => 3 + index * 3;

    write('%PDF-1.4\n');
    object('<< /Type /Catalog /Pages 2 0 R >>');
    const kids = pictures.map((_, index) => `${pageId(index)} 0 R`).join(' ');
    object(`<< /Type /Pages /Count ${pictures.length} /Kids [${kids}] >>`);
    pictures.forEach(({ bytes, width, height }, index) => {
        const id = pageId(index);
        const draw = `q ${A4[0]} 0 0 ${A4[1]} 0 0 cm /Im0 Do Q`;
        object(
            `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4[0]} ${A4[1]}] ` +
                `/Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
        );
        object(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
        object(
            `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
                '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ' +
                `/Length ${bytes.length} >>\nstream\n`,
            bytes,
            '\nendstream',
        );
    });
    const tableStart = length;
    write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
    offsets.forEach((offset) => write(`${String(offset).padStart(10, '0')} 00000 n \n`));
    write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${tableStart}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
}

/* Five jobs: the phone keeps still, and the next screen wipes in from the side it scrolled from. */
function setUpJobs(list, stage) {
    const jobs = Array.from(list.children);
    const screens = Array.from(stage.querySelectorAll('img'));
    assert(
        jobs.every((job, index) => job.dataset.job === screens[index]?.dataset.job),
        'Each job needs its screen, in the same order',
    );
    let current = -1;

    function show(next) {
        if (next === current) return;
        const forward = next > current;
        screens.forEach((screen, index) => {
            screen.classList.toggle('is-below', index === current);
            screen.classList.toggle('is-current', index === next);
        });
        jobs.forEach((job, index) => job.classList.toggle('is-current', index === next));
        if (current >= 0 && !reducedMotion.matches) {
            const from = forward ? 'inset(100% 0 0 0)' : 'inset(0 0 100% 0)';
            screens[next].animate([{ clipPath: from }, { clipPath: 'inset(0)' }], {
                duration: 560,
                easing: 'cubic-bezier(0.77, 0, 0.175, 1)',
            });
        }
        current = next;
    }

    const observer = new IntersectionObserver(
        (entries) => {
            const entry = entries.find((candidate) => candidate.isIntersecting);
            if (entry) show(jobs.indexOf(entry.target));
        },
        { rootMargin: '-50% 0px -50% 0px' },
    );
    jobs.forEach((job) => observer.observe(job));
    show(0);
}
