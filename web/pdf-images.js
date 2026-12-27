import { filename, openPdf } from './pdf-operations.js';
import { convertPdfImages, selectedPages } from './image-conversion.js';
import { label, language } from './image-labels.js';

// Sharing is capped per request; saving to the gallery has no app-level count limit.
const shareImagesMax = 100;
// Bounds the PDF-derived part of each staged image name, in UTF-16 code units.
const fileStemCharsMax = 145;
const themeStorageKey = 'pdf-image-theme';

function assert(condition, message) {
    if (!condition) throw new Error(`assertion failed: ${message}`);
}

function byId(id) {
    const node = document.getElementById(id);
    assert(node !== null, `element #${id} exists`);
    return node;
}

const settings = byId('settings');
const fileInput = byId('files');
const actionStatus = byId('action-status');
const passwordDialog = byId('password');
const passwordInput = passwordDialog.querySelector('input');
const preview = byId('preview');
const bridge = window.LocalPdfExport;
const reader = new URLSearchParams(location.search).get('reader');
const fromReader = reader !== null;
const converted = [];
let busy = false;
assert(passwordInput !== null, 'password dialog has an input');
assert(preview.querySelector('img') !== null, 'preview dialog has an image');

document.documentElement.lang = language;
for (const node of document.querySelectorAll('[data-label]')) {
    node.textContent = label(node.dataset.label);
}
const theme = byId('theme');
const systemTheme = matchMedia('(prefers-color-scheme: light)');
theme.setAttribute('aria-label', label('theme'));
// The app passes its own appearance; the page's theme picker is only for other hosts.
const appTheme = document.documentElement.dataset.appTheme;
theme.hidden = appTheme === 'light' || appTheme === 'dark';
theme.value = theme.hidden ? appTheme : localStorage.getItem(themeStorageKey) || 'dark';

function setTheme() {
    const light = theme.value === 'light' || (theme.value === 'system' && systemTheme.matches);
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
}
theme.addEventListener('change', () => {
    localStorage.setItem(themeStorageKey, theme.value);
    setTheme();
});
systemTheme.addEventListener('change', setTheme);
setTheme();

async function showTab(saved) {
    assert(typeof saved === 'boolean', 'tab choice is a flag');
    byId('converter').hidden = saved;
    byId('saved').hidden = !saved;
    byId('show-saved').setAttribute('aria-pressed', saved);
    byId('show-converter').setAttribute('aria-pressed', !saved);
    actionStatus.textContent = '';
    if (!saved) return;
    try {
        const images = bridge ? JSON.parse(await bridge.savedImages()) : [];
        assert(Array.isArray(images), 'saved images are a list');
        byId('empty').hidden = images.length > 0;
        byId('saved-images').replaceChildren(...images.map(image => imageCard(image, true)));
    } catch {
        actionStatus.textContent = label('unavailable');
    }
}
byId('show-converter').onclick = () => showTab(false);
byId('show-saved').onclick = () => showTab(true);
showTab(false);
byId('source').hidden = !fromReader;
fileInput.onchange = () => {
    byId('source').hidden = !fromReader || fileInput.files.length > 0;
};

function button(key, action) {
    assert(typeof action === 'function', 'button has an action');
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label(key);
    node.onclick = action;
    return node;
}

function imageThumbnail(image, source) {
    const thumb = document.createElement('img');
    thumb.alt = '';
    thumb.loading = 'lazy';
    thumb.src = source;
    const enlarge = document.createElement('button');
    enlarge.type = 'button';
    enlarge.setAttribute('aria-label', label('preview', image));
    enlarge.append(thumb);
    enlarge.onclick = () => {
        const full = preview.querySelector('img');
        full.alt = image.name;
        full.src = source;
        preview.showModal();
    };
    return enlarge;
}

function imageCard(image, saved) {
    const box = document.createElement('article');
    const source = `/android-images/${saved ? 'saved' : 'converted'}/${image.id}`;
    const caption = document.createElement('p');
    caption.textContent = image.name;
    const actions = document.createElement('div');
    actions.className = 'toolbar';
    if (!saved) actions.append(button('save', () => imageAction('gallery', [image])));
    const share = saved ? 'share-saved' : 'share';
    actions.append(button('share', () => imageAction(share, [image])));
    box.append(imageThumbnail(image, source), caption, actions);
    if (image.effectiveDpi !== null && image.effectiveDpi !== undefined) {
        const detail = document.createElement('p');
        const dpi = Math.max(1, Math.round(image.effectiveDpi));
        detail.textContent = label('effectiveDpi', { dpi });
        box.insertBefore(detail, actions);
    }
    return box;
}
preview.addEventListener('close', () => preview.querySelector('img').removeAttribute('src'));
passwordInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    passwordDialog.close('open');
});

async function imageAction(action, images) {
    assert(Array.isArray(images), 'image action targets a list');
    if (busy) return;
    if (action !== 'gallery' && images.length > shareImagesMax) {
        actionStatus.textContent = label('shareLimit');
        return;
    }
    busy = true;
    byId('convert').disabled = true;
    actionStatus.textContent = label('processing');
    try {
        const ids = JSON.stringify(images.map(image => image.id));
        if (!await bridge?.imageAction(action, ids)) window.onImageAction('unavailable', 0, 0);
    } catch {
        window.onImageAction('unavailable', 0, 0);
    }
}
byId('save-all').onclick = () => imageAction('gallery', converted);
byId('share-all').onclick = () => imageAction('share', converted);

function actionSummary(saved, failed) {
    assert(saved >= 0 && failed >= 0, 'image counts are non-negative');
    const parts = [];
    if (saved) parts.push(label('saved', { count: saved }));
    if (failed) parts.push(label('failed', { count: failed }));
    return parts.join(' ');
}

// Called by the Android and iOS hosts when a save or share request finishes.
window.onImageAction = (status, saved, failed) => {
    busy = false;
    byId('convert').disabled = false;
    if (!byId('saved').hidden && saved) showTab(true);
    actionStatus.textContent = status === 'done' ? actionSummary(saved, failed) : label(status);
    if (actionStatus.textContent) actionStatus.scrollIntoView({ block: 'nearest' });
};

function askPassword(name, incorrect) {
    const key = incorrect ? 'wrongPassword' : 'password';
    byId('password-label').textContent = label(key, { name });
    passwordInput.value = '';
    return new Promise(resolve => {
        passwordDialog.returnValue = '';
        passwordDialog.addEventListener('close', () => {
            const password = passwordDialog.returnValue === 'open' ? passwordInput.value : null;
            // Clear the field so the password doesn't stay in the DOM after the dialog closes.
            passwordInput.value = '';
            resolve(password);
        }, { once: true });
        passwordDialog.showModal();
        passwordInput.focus();
    });
}

async function pickedFiles() {
    if (fileInput.files.length) return [...fileInput.files];
    if (!fromReader) return [];
    const query = encodeURIComponent(reader);
    const response = await fetch(`/android-conversion-source.pdf?reader=${query}`);
    if (!response.ok) throw new Error('unreadable');
    const header = response.headers.get('X-Local-PDF-Name');
    const name = decodeURIComponent(header || 'document.pdf');
    return [new File([await response.blob()], name, { type: 'application/pdf' })];
}

function addIssue(name, message) {
    assert(typeof message === 'string' && message.length > 0, 'issue has a message');
    const issue = document.createElement('li');
    issue.textContent = name ? `${name} · ${message}` : message;
    byId('issues').append(issue);
}

function imageName(file, page, format) {
    const stem = filename(file).slice(0, fileStemCharsMax) || 'document';
    assert(page === null || page >= 1, 'separate images name their page');
    return `${stem}-${page ?? 'long'}.${format}`;
}

async function stageImage(file, options, blob, page, effectiveDpi) {
    const name = imageName(file, page, options.format);
    let id;
    try {
        id = await window.stageLocalPdfImage(blob, name);
    } catch {
        throw new Error('storage');
    }
    converted.push({ id, name, effectiveDpi });
    if (effectiveDpi !== null) byId('scaled').hidden = false;
}

function conversionIssue(error, skipped) {
    if (skipped) return 'skipped';
    return error.message === 'tooManyPages' ? 'tooManyPages' : 'unreadable';
}

async function convert(file, options) {
    let skipped = false;
    let pdf;
    byId('progress').textContent = label('opening', file);
    try {
        pdf = await openPdf(file, async incorrect => {
            const password = await askPassword(file.name, incorrect);
            skipped = password === null;
            return password;
        });
        const pages = selectedPages(options.pages, pdf.numPages);
        if (pages === null) {
            return addIssue(file.name, label('invalidPages', { total: pdf.numPages }));
        }
        const progress = page => {
            const values = { name: file.name, page, total: pages.length };
            byId('progress').textContent = label('rendering', values);
        };
        await convertPdfImages(pdf, pages, options, progress, (blob, page, effectiveDpi) =>
            stageImage(file, options, blob, page, effectiveDpi));
    } catch (error) {
        // Running out of staging space stops the whole batch; other failures skip one PDF.
        if (error.message === 'storage') throw error;
        addIssue(file.name, label(conversionIssue(error, skipped)));
    } finally {
        if (pdf) await pdf.destroy();
    }
}

function resetResults() {
    byId('results').hidden = true;
    byId('scaled').hidden = true;
    byId('images').replaceChildren();
    byId('issues').replaceChildren();
    actionStatus.textContent = '';
    converted.length = 0;
}

function showResults() {
    byId('progress').textContent = '';
    if (!converted.length) return;
    byId('images').replaceChildren(...converted.map(image => imageCard(image, false)));
    byId('results').hidden = false;
    if (!byId('converter').hidden) byId('results').scrollIntoView({ block: 'start' });
}

settings.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    window.recordLocalPdfAnalytics?.('tool_start');
    busy = true;
    byId('convert').disabled = true;
    resetResults();
    try {
        await bridge?.clearImages();
        const files = await pickedFiles();
        if (!files.length) return addIssue('', label('noFiles'));
        const options = Object.fromEntries(new FormData(settings));
        for (const file of files) await convert(file, options);
    } catch (error) {
        addIssue('', label(error.message === 'storage' ? 'storage' : 'unreadable'));
    } finally {
        window.recordLocalPdfAnalytics?.(converted.length ? 'tool_complete' : 'tool_fail');
        showResults();
        busy = false;
        byId('convert').disabled = false;
    }
});
