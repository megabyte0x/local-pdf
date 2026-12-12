import { analyzeSize, archiveSections, asBlob, excerpts, filename, flip, openPdf, pdfText, renderPage } from './pdf-operations.js';
import { loadPdfWasmTools } from './pdf-wasm-loader.js';
import { htmlPdf, imagesToPdf, pdfEpub, pdfHtml, pdfPptx, textToPdf, thumbprint } from './conversions.js';
import { autoRedact, redactionReport } from './privacy.js';
import { gstAnnexures, gstInvoice, pointOfSale, resume, whiteboard } from './creation-tools.js';

const form = document.querySelector('#settings');
const fields = document.querySelector('#fields');
const run = document.querySelector('#run');
const result = document.querySelector('#result');
const status = document.querySelector('#status');

const PDF = 'application/pdf,.pdf';
const field = (id, label, type, options = {}) => ({ id, label, type, ...options });
const file = (accept = PDF, options = {}) => field('file', options.multiple ? 'Choose PDFs' : 'Choose a file', 'file', {
  accept, required: true, ...options,
});
const area = (id, label, required = false, placeholder) => field(id, label, 'textarea', { required, placeholder });
const select = (id, label, choices) => field(id, label, 'select', { choices });
const out = (blob, name, message) => ({ blob, name, message });
const suffix = (filename, tail) => filename.replace(/\.[^.]*$/, '') + tail;
const decl = (title, description, action, inputs, process) => ({title, description, action, inputs, process});
const languageChoices = [['en', 'English'], ['hi', 'Hindi'], ['fr', 'French'], ['de', 'German'],
  ['es', 'Spanish'], ['it', 'Italian'], ['pt', 'Portuguese'], ['id', 'Indonesian']];

const tools = {
  flip: decl('Flip PDF', 'Mirror every page horizontally or vertically.', 'Flip pages',
    [file(), select('direction', 'Direction', [['horizontal', 'Horizontally'], ['vertical', 'Vertically']])],
    async f => out(await flip(f.file, f.direction), suffix(f.file.name, '_flipped.pdf'))),
  'split-size': split('Split by size', 'Put consecutive pages into PDFs under a size limit. A page larger than the limit is exported separately.',
    'size', field('option', 'Maximum size per file (KB)', 'number', { required: true, min: 1, value: 1000 })),
  'split-bookmarks': split('Split by bookmarks', 'Start a new PDF at every top-level bookmark.', 'bookmarks'),
  'split-text': split('Split by text', 'Start a new PDF on each page that contains a phrase. Run OCR first for image-only PDFs.',
    'text', field('option', 'Find this text', 'text', { required: true })),
  fingerprint: decl('Fingerprint PDF', 'Check file integrity using SHA-256, SHA-1, and MD5 hashes.', 'Calculate hashes', [file()],
    async f => {
      const bytes = await f.file.arrayBuffer();
      const hex = async alg => Array.from(new Uint8Array(await crypto.subtle.digest(alg, bytes)), n => n.toString(16).padStart(2, '0')).join('');
      const { md5Hex } = await loadPdfWasmTools();
      const message = `${f.file.name}\n\nSHA-256\n${await hex('SHA-256')}\n\nSHA-1\n${await hex('SHA-1')}\n\nMD5\n${md5Hex(new Uint8Array(bytes))}`;
      return out(asBlob(message, 'text/plain'), suffix(f.file.name, '_hashes.txt'), message);
    }),
  size: decl('PDF size analyzer', 'Estimate how much space images, fonts, and other streams use.', 'Analyze size', [file()],
    async f => ({ message: await analyzeSize(f.file) })),
  summary: decl('Summarize PDF', 'Pull out key sentences from the document. This works with selectable text.', 'Summarize', [file()],
    async f => {
      const text = excerpts(await getText(f.file));
      return out(asBlob(text, 'text/plain'), 'summary.txt', text);
    }),
  search: decl('Find answers in a PDF', 'Find passages relevant to a question and see which pages they come from.', 'Find passages',
    [file(), field('question', 'Question', 'text', { required: true, placeholder: 'When does the agreement end?' })],
    async f => ({ message: excerpts(await getText(f.file), f.question) })),
  create: decl('Create PDF', 'Start with a blank page and add your own text.', 'Create PDF',
    [field('title', 'Title', 'text'), area('text', 'Document text', true)],
    async f => out(await textToPdf(f.text, { title: f.title }), 'document.pdf')),
  handwriting: decl('Text to handwriting', 'Write on ruled paper using a handwritten typeface.', 'Create PDF',
    [area('text', 'Your text', true), ink()],
    async f => out(await textToPdf(f.text, { handwriting: true, ink: f.ink }), 'handwriting.pdf')),
  'pdf-handwriting': decl('PDF to handwriting', 'Put the PDF’s text on ruled pages using a handwritten typeface.', 'Create PDF',
    [file(), ink()],
    async f => out(await textToPdf((await getText(f.file)).join('\n\n'), { handwriting: true, ink: f.ink }), 'handwriting.pdf')),
  'handwriting-ocr': decl('Notes to typed PDF', 'Extract text from a picture or PDF and review the result before saving. Clear block lettering works best.',
    'Recognize text', [file('image/*,application/pdf,.pdf'), select('language', 'Language',
      [['eng', 'English'], ['hin', 'Hindi'], ['fra', 'French'], ['deu', 'German'], ['spa', 'Spanish'],
        ['ita', 'Italian'], ['por', 'Portuguese'], ['ind', 'Indonesian']])],
    async f => ({ editable: await recognizeNotes(f.file, f.language), name: 'typed-notes.pdf' })),
  'html-pdf': decl('HTML to PDF', 'Convert a local HTML file or pasted markup. Use embedded images and styles.',
    'Convert to PDF', [file('text/html,.htm,.html', { required: false, label: 'HTML file' }), area('markup', 'Or paste HTML')],
    async f => out(await htmlPdf(f.file ? await f.file.text() : f.markup), 'web-page.pdf')),
  'gif-pdf': imageConverter('GIF', 'The first frame of each GIF becomes one PDF page.', 'image/gif,.gif'),
  'jfif-pdf': imageConverter('JFIF', 'Each JPEG image becomes one PDF page without recompression.', 'image/jpeg,.jfif,.jpg,.jpeg'),
  'pdf-html': decl('PDF to HTML', 'Export the appearance of each page, selectable text, and links in a single HTML file.',
    'Export HTML', [file()], async f => out(await pdfHtml(f.file, update), suffix(f.file.name, '.html'))),
  'pdf-pptx': decl('PDF to PowerPoint', 'Keep the appearance as slide images or make an editable slide deck from selectable text.',
    'Export PowerPoint', [file(), select('mode', 'Slide content', [['image', 'Page images'], ['editable', 'Editable text']])],
    async f => out(await pdfPptx(f.file, f.mode, update), suffix(f.file.name, '.pptx'))),
  'pdf-epub': decl('PDF to EPUB', 'Create a reflowable ebook from selectable text.', 'Export EPUB', [file()],
    async f => out(await pdfEpub(f.file, update), suffix(f.file.name, '.epub'))),
  thumbmark: decl('Thumbprint maker', 'Make a transparent PNG from a photo of your inked thumbprint. Keep your image on this device.',
    'Create PNG', [file('image/*'), select('ink', 'Ink color', [['black', 'Black'], ['blue', 'Blue'], ['red', 'Red'], ['violet', 'Violet']]),
      field('threshold', 'Sensitivity (100–255)', 'number', { min: 100, max: 255, value: 195, required: true })],
    async f => out(await thumbprint(f.file, f.ink, f.threshold), 'thumbprint.png')),
  'auto-redact': decl('Auto-redact personal data', 'Mask detected email addresses, Indian phone and tax IDs, and long number patterns in selectable text.',
    'Redact and rasterize', [file()], async f => ({ ...await autoRedact(f.file, update), name: suffix(f.file.name, '_redacted.pdf') })),
  'redaction-check': decl('Redaction checker', 'Look for unapplied marks, text hidden under dark areas, and possible old revisions.',
    'Check redactions', [file()], async f => ({ message: await redactionReport(f.file, update) })),
  'audio-pdf': decl('Audio to PDF', 'Transcribe a local recording with the bundled speech model. Short recordings work best on mobile.',
    'Transcribe audio', [file('audio/*,.mp3,.m4a,.wav,.ogg,.flac')], async f => {
      const { transcribe } = await import('./speech-recognition.js');
      return { editable: await transcribe(f.file, update), name: suffix(f.file.name, '_transcript.pdf') };
    }),
  'pdf-audio': decl('PDF to audio', 'Play or export selectable text using an installed offline voice.',
    'Read PDF', [file(), select('language', 'Voice language', languageChoices),
      select('mode', 'Output', [['speak', 'Read aloud'], ['wav', 'Export WAV']])], async f => {
      const text = (await getText(f.file)).join('\n\n').trim();
      if (!text) throw new Error('No selectable text found. Run OCR first.');
      if (text.length > 150000) throw new Error('Split the PDF into shorter sections before converting to audio.');
      if (!window.LocalPdfExport) throw new Error('Open this tool in the Local PDF app.');
      await window.LocalPdfExport.voice(text, f.language, f.mode === 'wav');
      return { message: 'Preparing the installed offline voice…', stop: true };
    }),
  'gst-invoice': decl('GST invoice', 'Calculate CGST and SGST or IGST and export a tax invoice.',
    'Create invoice', [
      field('number', 'Invoice number', 'text', { required: true }),
      field('date', 'Invoice date', 'date', { required: true, value: new Date().toLocaleDateString('en-CA') }),
      field('seller', 'Supplier name', 'text', { required: true }),
      area('sellerAddress', 'Supplier address', true),
      field('gstin', 'Supplier GSTIN', 'text', { required: true, maxlength: 15 }),
      field('buyer', 'Buyer name', 'text', { required: true }),
      area('buyerAddress', 'Buyer address', true),
      field('buyerGstin', 'Buyer GSTIN (optional)', 'text', { maxlength: 15 }),
      field('place', 'Place of supply (two-digit state code)', 'text', { required: true, maxlength: 2 }),
      area('items', 'Items (description | HSN/SAC | quantity | unit price in INR | GST rate %)', true, 'Consulting | 9983 | 1 | 1000 | 18'),
      select('reverse', 'Reverse charge', [['no', 'No'], ['yes', 'Yes']]),
    ], async f => out(await gstInvoice(f), 'gst-invoice.pdf')),
  'gst-annexures': decl('GST filing prep', 'Label, merge, and check the file size of local annexures.', 'Create bundle',
    [file(PDF, { multiple: true })], async f => ({ ...await gstAnnexures(f.file, update), name: 'gst-annexures.pdf' })),
  resume: decl('Resume builder', 'Fill out a simple resume and save it as a PDF or editable LaTeX source.', 'Create resume',
    [field('name', 'Name', 'text', { required: true }), area('contact', 'Contact details', true), area('summary', 'Profile'),
      area('experience', 'Experience'), area('education', 'Education'), area('skills', 'Skills'),
      select('format', 'File format', [['pdf', 'PDF'], ['latex', 'LaTeX source']])], resume),
  whiteboard: { title: 'Whiteboard', description: 'Draw on this device and save the board as an image.', setup: whiteboard },
  pos: { title: 'POS billing', description: 'Manage products and save receipts from the local catalogue.', setup: pointOfSale },
};

function ink() { return select('ink', 'Ink color', [['blue', 'Blue'], ['black', 'Black']]); }
function imageConverter(format, description, accept) {
  return decl(format + ' to PDF', description, 'Create PDF', [file(accept, { multiple: true })],
    async f => out(await imagesToPdf(f.file, format.toLowerCase(), update), suffix(f.file[0].name, '.pdf')));
}

function split(title, description, mode, option) {
  return decl(title, description, 'Create ZIP', option ? [file(), option] : [file()],
    async f => out(await archiveSections(f.file, mode, f.option, update), suffix(f.file.name, '_parts.zip')));
}

function update(value, error = false) {
  status.textContent = value;
  status.classList.toggle('error', error);
}

async function getText(file) {
  const pdf = await openPdf(file);
  try { return await pdfText(pdf, update); }
  finally { await pdf.destroy(); }
}

function download(blob, name) {
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  URL.revokeObjectURL(anchor.href);
  anchor.remove();
}

function element(tag, text) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  return item;
}

function button(label, action) {
  const item = element('button', label);
  item.type = 'button';
  item.addEventListener('click', action);
  return item;
}

function addField(spec) {
  const label = element('label', spec.label);
  const input = document.createElement(['select', 'textarea'].includes(spec.type) ? spec.type : 'input');
  input.name = spec.id;
  if (input instanceof HTMLInputElement) input.type = spec.type;
  if (spec.choices) for (const [value, name] of spec.choices) {
    const option = element('option', name);
    option.value = value;
    input.append(option);
  }
  for (const setting of ['accept', 'min', 'max', 'value', 'placeholder', 'maxlength']) {
    if (spec[setting] != null) input.setAttribute(setting, spec[setting]);
  }
  if (spec.required) input.required = true;
  if (spec.multiple) input.multiple = true;
  label.append(input);
  fields.append(label);
}

window.onLocalSpeechStatus = message => update(message);

function renderOutput(output) {
  result.replaceChildren();
  if (output.message) result.append(element('pre', output.message));
  if (output.blob) result.append(button('Save ' + output.name, () => download(output.blob, output.name)));
  if (output.stop) result.append(button('Stop', () => {
    window.LocalPdfExport.stopVoice();
    update('Stopped.');
  }));
  if (output.editable != null) {
    const label = element('label', 'Review the recognized text');
    const text = element('textarea');
    text.value = output.editable;
    label.append(text);
    result.append(label, button('Save PDF', async () => {
      try { download(await textToPdf(text.value), output.name); }
      catch (error) { update(error.message, true); }
    }));
  }
  result.hidden = !result.children.length;
}

const key = new URLSearchParams(location.search).get('tool');
const tool = Object.hasOwn(tools, key) ? tools[key] : null;
document.querySelector('#title').textContent = tool?.title || 'Tool unavailable';
document.querySelector('#description').textContent = tool?.description || 'Open a tool from the Android tool picker.';
if (tool?.setup) {
  form.hidden = true;
  form.style.display = 'none';
  tool.setup(document.querySelector('main'), download, update);
} else if (tool) {
  for (const spec of tool.inputs) addField(spec);
  run.textContent = tool.action;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    result.hidden = true;
    run.disabled = true;
    update('Working on-device…');
    try {
      const values = Object.fromEntries(tool.inputs.map(spec => {
        const input = form.elements.namedItem(spec.id);
        return [spec.id, spec.type !== 'file' ? input.value : spec.multiple ? [...input.files] : input.files[0]];
      }));
      const output = await tool.process(values);
      update('');
      renderOutput(output);
    } catch (error) {
      update(error.message || 'Could not process this file.', true);
    } finally { run.disabled = false; }
  });
} else {
  form.style.display = 'none';
}

async function recognizeNotes(file, language) {
  if (!window.Tesseract) await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/ocr/tesseract.min.js';
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  const worker = await Tesseract.createWorker(language, 1, {
    workerPath: '/ocr/worker.min.js', corePath: '/ocr/core', langPath: '/ocr/lang', gzip: true,
    workerBlobURL: false,
  });
  try {
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      const text = (await worker.recognize(file)).data.text.trim();
      if (!text) throw new Error('No text recognized. Try a clearer image.');
      return text;
    }
    const pdf = await openPdf(file);
    try {
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        update(`Recognizing page ${i} of ${pdf.numPages}…`);
        const page = await pdf.getPage(i);
        const { canvas } = await renderPage(page, 1800);
        pages.push((await worker.recognize(canvas)).data.text.trim());
        canvas.width = 0;
        page.cleanup();
      }
      if (!pages.some(Boolean)) throw new Error('No text recognized. Try a clearer image.');
      return pages.join('\n\n');
    } finally { await pdf.destroy(); }
  } finally { await worker.terminate(); }
}
