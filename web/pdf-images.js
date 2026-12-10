import { filename, openPdf } from './pdf-operations.js';
import { convertPdfImages, selectedPages } from './image-conversion.js';
import { label, language } from './image-labels.js';

const byId = id => document.getElementById(id);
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

document.documentElement.lang = language;
for (const node of document.querySelectorAll('[data-label]')) node.textContent = label(node.dataset.label);
const theme = byId('theme');
const systemTheme = matchMedia('(prefers-color-scheme: light)');
theme.setAttribute('aria-label', label('theme'));
theme.value = localStorage.getItem('pdf-image-theme') || 'dark';
function setTheme() {
  document.documentElement.dataset.theme = theme.value === 'light' || (theme.value === 'system' && systemTheme.matches)
    ? 'light' : 'dark';
}
theme.addEventListener('change', () => {
  localStorage.setItem('pdf-image-theme', theme.value);
  setTheme();
});
systemTheme.addEventListener('change', setTheme);
setTheme();

async function showTab(saved) {
  byId('converter').hidden = saved;
  byId('saved').hidden = !saved;
  byId('show-saved').setAttribute('aria-pressed', saved);
  byId('show-converter').setAttribute('aria-pressed', !saved);
  actionStatus.textContent = '';
  if (!saved) return;
  try {
    const images = bridge ? JSON.parse(await bridge.savedImages()) : [];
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
fileInput.onchange = () => { byId('source').hidden = !fromReader || fileInput.files.length > 0; };

function button(key, action) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label(key);
  node.onclick = action;
  return node;
}

function imageCard(image, saved) {
  const box = document.createElement('article');
  const source = `/android-images/${saved ? 'saved' : 'converted'}/${image.id}`;
  const caption = document.createElement('p');
  caption.textContent = image.name;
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
  const actions = document.createElement('div');
  actions.className = 'toolbar';
  if (!saved) actions.append(button('save', () => imageAction('gallery', [image])));
  actions.append(button('share', () => imageAction(saved ? 'share-saved' : 'share', [image])));
  box.append(enlarge, caption, actions);
  if (image.effectiveDpi !== null && image.effectiveDpi !== undefined) {
    const detail = document.createElement('p');
    detail.textContent = label('effectiveDpi', { dpi: Math.max(1, Math.round(image.effectiveDpi)) });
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
  if (busy) return;
  if (action !== 'gallery' && images.length > 100) {
    actionStatus.textContent = label('shareLimit');
    return;
  }
  busy = true;
  byId('convert').disabled = true;
  actionStatus.textContent = label('processing');
  try {
    if (!await bridge?.imageAction(action, JSON.stringify(images.map(image => image.id)))) {
      window.onImageAction('unavailable', 0, 0);
    }
  } catch {
    window.onImageAction('unavailable', 0, 0);
  }
}
byId('save-all').onclick = () => imageAction('gallery', converted);
byId('share-all').onclick = () => imageAction('share', converted);
window.onImageAction = (status, saved, failed) => {
  busy = false;
  byId('convert').disabled = false;
  if (!byId('saved').hidden && saved) showTab(true);
  actionStatus.textContent = status === 'done'
    ? [saved ? label('saved', { count: saved }) : '', failed ? label('failed', { count: failed }) : ''].filter(Boolean).join(' ')
    : label(status);
  if (actionStatus.textContent) actionStatus.scrollIntoView({ block: 'nearest' });
};

function askPassword(name, incorrect) {
  byId('password-label').textContent = label(incorrect ? 'wrongPassword' : 'password', { name });
  passwordInput.value = '';
  return new Promise(resolve => {
    passwordDialog.returnValue = '';
    passwordDialog.addEventListener('close', () => {
      const password = passwordDialog.returnValue === 'open' ? passwordInput.value : null;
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
  const response = await fetch(`/android-conversion-source.pdf?reader=${encodeURIComponent(reader)}`);
  if (!response.ok) throw new Error('unreadable');
  const name = decodeURIComponent(response.headers.get('X-Local-PDF-Name') || 'document.pdf');
  return [new File([await response.blob()], name, { type: 'application/pdf' })];
}

function addIssue(name, message) {
  const issue = document.createElement('li');
  issue.textContent = name ? `${name} · ${message}` : message;
  byId('issues').append(issue);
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
    if (pages === null) return addIssue(file.name, label('invalidPages', { total: pdf.numPages }));
    await convertPdfImages(pdf, pages, options, page => {
      byId('progress').textContent = label('rendering', { name: file.name, page, total: pages.length });
    }, async (blob, page, effectiveDpi) => {
      const name = `${filename(file).slice(0, 145) || 'document'}-${page ?? 'long'}.${options.format}`;
      let id;
      try { id = await window.stageLocalPdfImage(blob, name); }
      catch { throw new Error('storage'); }
      converted.push({ id, name, effectiveDpi });
      if (effectiveDpi !== null) byId('scaled').hidden = false;
    });
  } catch (error) {
    if (error.message === 'storage') throw error;
    addIssue(file.name, label(skipped ? 'skipped' : error.message === 'tooManyPages' ? 'tooManyPages' : 'unreadable'));
  } finally {
    if (pdf) await pdf.destroy();
  }
}

settings.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  byId('convert').disabled = true;
  byId('results').hidden = true;
  byId('scaled').hidden = true;
  byId('images').replaceChildren();
  byId('issues').replaceChildren();
  actionStatus.textContent = '';
  converted.length = 0;
  try {
    await bridge?.clearImages();
    const files = await pickedFiles();
    if (!files.length) return addIssue('', label('noFiles'));
    const options = Object.fromEntries(new FormData(settings));
    for (const file of files) await convert(file, options);
  } catch (error) {
    addIssue('', label(error.message === 'storage' ? 'storage' : 'unreadable'));
  } finally {
    byId('progress').textContent = '';
    if (converted.length) {
      byId('images').replaceChildren(...converted.map(image => imageCard(image, false)));
      byId('results').hidden = false;
      if (!byId('converter').hidden) byId('results').scrollIntoView({ block: 'start' });
    }
    busy = false;
    byId('convert').disabled = false;
  }
});
