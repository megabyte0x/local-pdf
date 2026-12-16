import {
    analyzeSize,
    archiveSections,
    asBlob,
    excerpts,
    flip,
    openPdf,
    pdfText,
    renderPage,
} from './pdf-operations.js';
import { loadPdfWasmTools } from './pdf-wasm-loader.js';
import {
    htmlPdf,
    imagesToPdf,
    pdfEpub,
    pdfHtml,
    pdfPptx,
    textToPdf,
    thumbprint,
} from './conversions.js';
import { autoRedact, redactionReport } from './privacy.js';
import { gstAnnexures, gstInvoice, pointOfSale, resume, whiteboard } from './creation-tools.js';

const PDF_ACCEPT = 'application/pdf,.pdf';
const VOICE_TEXT_CHARS_MAX = 150000;
const OCR_RENDER_EDGE_PX_MAX = 1800;
const SPLIT_SIZE_DEFAULT_KB = 1000;
const THUMBPRINT_THRESHOLD_MIN = 100;
const THUMBPRINT_THRESHOLD_MAX = 255;
const THUMBPRINT_THRESHOLD_DEFAULT = 195;
const GSTIN_LENGTH_MAX = 15;
const STATE_CODE_LENGTH_MAX = 2;

const VOICE_LANGUAGE_CHOICES = [
    ['en', 'English'],
    ['hi', 'Hindi'],
    ['fr', 'French'],
    ['de', 'German'],
    ['es', 'Spanish'],
    ['it', 'Italian'],
    ['pt', 'Portuguese'],
    ['id', 'Indonesian'],
];

const OCR_LANGUAGE_CHOICES = [
    ['eng', 'English'],
    ['hin', 'Hindi'],
    ['fra', 'French'],
    ['deu', 'German'],
    ['spa', 'Spanish'],
    ['ita', 'Italian'],
    ['por', 'Portuguese'],
    ['ind', 'Indonesian'],
];

const form = document.querySelector('#settings');
const fields = document.querySelector('#fields');
const run = document.querySelector('#run');
const result = document.querySelector('#result');
const status = document.querySelector('#status');

function assert(condition, message) {
    if (!condition) {
        throw new Error(`Assertion failed: ${message}`);
    }
}

function field(id, label, type, options = {}) {
    assert(typeof id === 'string' && id.length > 0, 'field requires a non-empty id');
    assert(typeof label === 'string' && label.length > 0, 'field requires a non-empty label');
    return { id, label, type, ...options };
}

function file(accept = PDF_ACCEPT, options = {}) {
    assert(typeof accept === 'string' && accept.length > 0, 'file input requires accept string');
    assert(options != null && typeof options === 'object', 'file options must be an object');
    const label = options.multiple ? 'Choose PDFs' : 'Choose a file';
    return field('file', label, 'file', { accept, required: true, ...options });
}

function area(id, label, required = false, placeholder) {
    assert(typeof id === 'string' && id.length > 0, 'textarea requires a non-empty id');
    assert(typeof required === 'boolean', 'textarea required flag must be boolean');
    return field(id, label, 'textarea', { required, placeholder });
}

function select(id, label, choices) {
    assert(typeof id === 'string' && id.length > 0, 'select requires a non-empty id');
    assert(Array.isArray(choices) && choices.length > 0, 'select requires non-empty choices');
    return field(id, label, 'select', { choices });
}

function out(blob, name, message) {
    assert(blob instanceof Blob, 'out requires a Blob payload');
    assert(typeof name === 'string' && name.length > 0, 'out requires a download filename');
    return { blob, name, message };
}

function suffix(fileName, tail) {
    assert(typeof fileName === 'string' && fileName.length > 0, 'suffix requires a filename');
    assert(typeof tail === 'string' && tail.length > 0, 'suffix requires a non-empty tail');
    return fileName.replace(/\.[^.]*$/, '') + tail;
}

function decl(title, description, action, inputs, process) {
    assert(typeof title === 'string' && title.length > 0, 'tool decl requires a title');
    assert(typeof process === 'function', 'tool decl requires a process function');
    return { title, description, action, inputs, process };
}

function ink() {
    const choices = [['blue', 'Blue'], ['black', 'Black']];
    assert(choices.length === 2, 'ink selector must expose two ink colors');
    assert(choices[0][0] === 'blue', 'default ink color must be blue');
    return select('ink', 'Ink color', choices);
}

function imageConverter(format, description, accept) {
    assert(typeof format === 'string' && format.length > 0, 'imageConverter requires a format');
    assert(typeof accept === 'string' && accept.length > 0, 'imageConverter requires accept');
    return decl(
        `${format} to PDF`,
        description,
        'Create PDF',
        [file(accept, { multiple: true })],
        async (values) => out(
            await imagesToPdf(values.file, format.toLowerCase(), update),
            suffix(values.file[0].name, '.pdf'),
        ),
    );
}

function split(title, description, mode, option) {
    assert(typeof title === 'string' && title.length > 0, 'split requires a title');
    assert(
        mode === 'size' || mode === 'bookmarks' || mode === 'text',
        'split mode must be size, bookmarks, or text',
    );
    return decl(
        title,
        description,
        'Create ZIP',
        option ? [file(), option] : [file()],
        async (values) => out(
            await archiveSections(values.file, mode, values.option, update),
            suffix(values.file.name, '_parts.zip'),
        ),
    );
}

async function digestHex(algorithm, bytes) {
    assert(typeof algorithm === 'string' && algorithm.length > 0, 'hash algorithm is required');
    assert(bytes instanceof ArrayBuffer, 'digestHex requires an ArrayBuffer');
    const digest = new Uint8Array(await crypto.subtle.digest(algorithm, bytes));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function fingerprintPdf(pdfFile) {
    assert(pdfFile != null && typeof pdfFile.name === 'string', 'fingerprintPdf requires a File');
    const bytes = await pdfFile.arrayBuffer();
    const { md5Hex } = await loadPdfWasmTools();
    const sha256 = await digestHex('SHA-256', bytes);
    const sha1 = await digestHex('SHA-1', bytes);
    const md5 = md5Hex(new Uint8Array(bytes));
    assert(sha256.length === 64 && md5.length === 32, 'digest hex lengths must match standard');
    const message = `${pdfFile.name}\n\nSHA-256\n${sha256}\n\nSHA-1\n${sha1}\n\nMD5\n${md5}`;
    return out(asBlob(message, 'text/plain'), suffix(pdfFile.name, '_hashes.txt'), message);
}

async function speakPdf(pdfFile, language, mode) {
    assert(pdfFile != null, 'speakPdf requires a File');
    assert(mode === 'speak' || mode === 'wav', 'speakPdf mode must be speak or wav');
    const text = (await getText(pdfFile)).join('\n\n').trim();
    if (!text) {
        throw new Error('No selectable text found. Run OCR first.');
    }
    if (text.length > VOICE_TEXT_CHARS_MAX) {
        throw new Error('Split the PDF into shorter sections before converting to audio.');
    }
    if (!window.LocalPdfExport) {
        throw new Error('Open this tool in the Local PDF app.');
    }
    await window.LocalPdfExport.voice(text, language, mode === 'wav');
    return { message: 'Preparing the installed offline voice…', stop: true };
}

const tools = {
    flip: decl(
        'Flip PDF',
        'Mirror every page horizontally or vertically.',
        'Flip pages',
        [
            file(),
            select('direction', 'Direction', [
                ['horizontal', 'Horizontally'],
                ['vertical', 'Vertically'],
            ]),
        ],
        async (values) => out(
            await flip(values.file, values.direction),
            suffix(values.file.name, '_flipped.pdf'),
        ),
    ),
    'split-size': split(
        'Split by size',
        'Put consecutive pages into PDFs under a size limit. ' +
            'A page larger than the limit is exported separately.',
        'size',
        field('option', 'Maximum size per file (KB)', 'number', {
            required: true,
            min: 1,
            value: SPLIT_SIZE_DEFAULT_KB,
        }),
    ),
    'split-bookmarks': split(
        'Split by bookmarks',
        'Start a new PDF at every top-level bookmark.',
        'bookmarks',
    ),
    'split-text': split(
        'Split by text',
        'Start a new PDF on each page that contains a phrase. ' +
            'Run OCR first for image-only PDFs.',
        'text',
        field('option', 'Find this text', 'text', { required: true }),
    ),
    fingerprint: decl(
        'Fingerprint PDF',
        'Check file integrity using SHA-256, SHA-1, and MD5 hashes.',
        'Calculate hashes',
        [file()],
        async (values) => fingerprintPdf(values.file),
    ),
    size: decl(
        'PDF size analyzer',
        'Estimate how much space images, fonts, and other streams use.',
        'Analyze size',
        [file()],
        async (values) => ({ message: await analyzeSize(values.file) }),
    ),
    summary: decl(
        'Summarize PDF',
        'Pull out key sentences from the document. This works with selectable text.',
        'Summarize',
        [file()],
        async (values) => {
            const text = excerpts(await getText(values.file));
            return out(asBlob(text, 'text/plain'), 'summary.txt', text);
        },
    ),
    search: decl(
        'Find answers in a PDF',
        'Find passages relevant to a question and see which pages they come from.',
        'Find passages',
        [
            file(),
            field('question', 'Question', 'text', {
                required: true,
                placeholder: 'When does the agreement end?',
            }),
        ],
        async (values) => ({ message: excerpts(await getText(values.file), values.question) }),
    ),
    create: decl(
        'Create PDF',
        'Start with a blank page and add your own text.',
        'Create PDF',
        [field('title', 'Title', 'text'), area('text', 'Document text', true)],
        async (values) => out(
            await textToPdf(values.text, { title: values.title }),
            'document.pdf',
        ),
    ),
    handwriting: decl(
        'Text to handwriting',
        'Write on ruled paper using a handwritten typeface.',
        'Create PDF',
        [area('text', 'Your text', true), ink()],
        async (values) => out(
            await textToPdf(values.text, { handwriting: true, ink: values.ink }),
            'handwriting.pdf',
        ),
    ),
    'pdf-handwriting': decl(
        'PDF to handwriting',
        'Put the PDF’s text on ruled pages using a handwritten typeface.',
        'Create PDF',
        [file(), ink()],
        async (values) => out(
            await textToPdf((await getText(values.file)).join('\n\n'), {
                handwriting: true,
                ink: values.ink,
            }),
            'handwriting.pdf',
        ),
    ),
    'handwriting-ocr': decl(
        'Notes to typed PDF',
        'Extract text from a picture or PDF and review the result before saving. ' +
            'Clear block lettering works best.',
        'Recognize text',
        [
            file('image/*,application/pdf,.pdf'),
            select('language', 'Language', OCR_LANGUAGE_CHOICES),
        ],
        async (values) => ({
            editable: await recognizeNotes(values.file, values.language),
            name: 'typed-notes.pdf',
        }),
    ),
    'html-pdf': decl(
        'HTML to PDF',
        'Convert a local HTML file or pasted markup. Use embedded images and styles.',
        'Convert to PDF',
        [
            file('text/html,.htm,.html', { required: false, label: 'HTML file' }),
            area('markup', 'Or paste HTML'),
        ],
        async (values) => out(
            await htmlPdf(values.file ? await values.file.text() : values.markup),
            'web-page.pdf',
        ),
    ),
    'gif-pdf': imageConverter(
        'GIF',
        'The first frame of each GIF becomes one PDF page.',
        'image/gif,.gif',
    ),
    'jfif-pdf': imageConverter(
        'JFIF',
        'Each JPEG image becomes one PDF page without recompression.',
        'image/jpeg,.jfif,.jpg,.jpeg',
    ),
    'pdf-html': decl(
        'PDF to HTML',
        'Export the appearance of each page, selectable text, and links in a single HTML file.',
        'Export HTML',
        [file()],
        async (values) => out(
            await pdfHtml(values.file, update),
            suffix(values.file.name, '.html'),
        ),
    ),
    'pdf-pptx': decl(
        'PDF to PowerPoint',
        'Keep the appearance as slide images or make an editable slide deck from selectable text.',
        'Export PowerPoint',
        [
            file(),
            select('mode', 'Slide content', [
                ['image', 'Page images'],
                ['editable', 'Editable text'],
            ]),
        ],
        async (values) => out(
            await pdfPptx(values.file, values.mode, update),
            suffix(values.file.name, '.pptx'),
        ),
    ),
    'pdf-epub': decl(
        'PDF to EPUB',
        'Create a reflowable ebook from selectable text.',
        'Export EPUB',
        [file()],
        async (values) => out(
            await pdfEpub(values.file, update),
            suffix(values.file.name, '.epub'),
        ),
    ),
    thumbmark: decl(
        'Thumbprint maker',
        'Make a transparent PNG from a photo of your inked thumbprint. ' +
            'Keep your image on this device.',
        'Create PNG',
        [
            file('image/*'),
            select('ink', 'Ink color', [
                ['black', 'Black'],
                ['blue', 'Blue'],
                ['red', 'Red'],
                ['violet', 'Violet'],
            ]),
            field('threshold', 'Sensitivity (100–255)', 'number', {
                min: THUMBPRINT_THRESHOLD_MIN,
                max: THUMBPRINT_THRESHOLD_MAX,
                value: THUMBPRINT_THRESHOLD_DEFAULT,
                required: true,
            }),
        ],
        async (values) => out(
            await thumbprint(values.file, values.ink, values.threshold),
            'thumbprint.png',
        ),
    ),
    'auto-redact': decl(
        'Auto-redact personal data',
        'Mask detected email addresses, Indian phone and tax IDs, and long number patterns ' +
            'in selectable text.',
        'Redact and rasterize',
        [file()],
        async (values) => ({
            ...(await autoRedact(values.file, update)),
            name: suffix(values.file.name, '_redacted.pdf'),
        }),
    ),
    'redaction-check': decl(
        'Redaction checker',
        'Look for unapplied marks, text hidden under dark areas, and possible old revisions.',
        'Check redactions',
        [file()],
        async (values) => ({ message: await redactionReport(values.file, update) }),
    ),
    'audio-pdf': decl(
        'Audio to PDF',
        'Transcribe a local recording with the bundled speech model. ' +
            'Short recordings work best on mobile.',
        'Transcribe audio',
        [file('audio/*,.mp3,.m4a,.wav,.ogg,.flac')],
        async (values) => {
            const { transcribe } = await import('./speech-recognition.js');
            return {
                editable: await transcribe(values.file, update),
                name: suffix(values.file.name, '_transcript.pdf'),
            };
        },
    ),
    'pdf-audio': decl(
        'PDF to audio',
        'Play or export selectable text using an installed offline voice.',
        'Read PDF',
        [
            file(),
            select('language', 'Voice language', VOICE_LANGUAGE_CHOICES),
            select('mode', 'Output', [
                ['speak', 'Read aloud'],
                ['wav', 'Export WAV'],
            ]),
        ],
        async (values) => speakPdf(values.file, values.language, values.mode),
    ),
    'gst-invoice': decl(
        'GST invoice',
        'Calculate CGST and SGST or IGST and export a tax invoice.',
        'Create invoice',
        [
            field('number', 'Invoice number', 'text', { required: true }),
            field('date', 'Invoice date', 'date', {
                required: true,
                value: new Date().toLocaleDateString('en-CA'),
            }),
            field('seller', 'Supplier name', 'text', { required: true }),
            area('sellerAddress', 'Supplier address', true),
            field('gstin', 'Supplier GSTIN', 'text', {
                required: true,
                maxlength: GSTIN_LENGTH_MAX,
            }),
            field('buyer', 'Buyer name', 'text', { required: true }),
            area('buyerAddress', 'Buyer address', true),
            field('buyerGstin', 'Buyer GSTIN (optional)', 'text', {
                maxlength: GSTIN_LENGTH_MAX,
            }),
            field('place', 'Place of supply (two-digit state code)', 'text', {
                required: true,
                maxlength: STATE_CODE_LENGTH_MAX,
            }),
            area(
                'items',
                'Items (description | HSN/SAC | quantity | unit price in INR | GST rate %)',
                true,
                'Consulting | 9983 | 1 | 1000 | 18',
            ),
            select('reverse', 'Reverse charge', [
                ['no', 'No'],
                ['yes', 'Yes'],
            ]),
        ],
        async (values) => out(await gstInvoice(values), 'gst-invoice.pdf'),
    ),
    'gst-annexures': decl(
        'GST filing prep',
        'Label, merge, and check the file size of local annexures.',
        'Create bundle',
        [file(PDF_ACCEPT, { multiple: true })],
        async (values) => ({
            ...(await gstAnnexures(values.file, update)),
            name: 'gst-annexures.pdf',
        }),
    ),
    resume: decl(
        'Resume builder',
        'Fill out a simple resume and save it as a PDF or editable LaTeX source.',
        'Create resume',
        [
            field('name', 'Name', 'text', { required: true }),
            area('contact', 'Contact details', true),
            area('summary', 'Profile'),
            area('experience', 'Experience'),
            area('education', 'Education'),
            area('skills', 'Skills'),
            select('format', 'File format', [
                ['pdf', 'PDF'],
                ['latex', 'LaTeX source'],
            ]),
        ],
        resume,
    ),
    whiteboard: {
        title: 'Whiteboard',
        description: 'Draw on this device and save the board as an image.',
        setup: whiteboard,
    },
    pos: {
        title: 'POS billing',
        description: 'Manage products and save receipts from the local catalogue.',
        setup: pointOfSale,
    },
};

function update(value, error = false) {
    assert(status != null, '#status element must exist');
    assert(typeof error === 'boolean', 'status error flag must be boolean');
    status.textContent = value;
    status.classList.toggle('error', error);
}

async function getText(pdfFile) {
    assert(pdfFile != null, 'getText requires a File');
    const pdf = await openPdf(pdfFile);
    try {
        const pages = await pdfText(pdf, update);
        assert(Array.isArray(pages), 'pdfText must return an array of pages');
        return pages;
    } finally {
        await pdf.destroy();
    }
}

function download(blob, name) {
    assert(blob instanceof Blob, 'download requires a Blob');
    assert(typeof name === 'string' && name.length > 0, 'download requires a filename');
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    URL.revokeObjectURL(anchor.href);
    anchor.remove();
}

function element(tag, text) {
    assert(typeof tag === 'string' && tag.length > 0, 'element requires a tag name');
    const item = document.createElement(tag);
    if (text != null) {
        item.textContent = text;
    }
    assert(item != null, 'document.createElement must return an element');
    return item;
}

function button(label, action) {
    assert(typeof label === 'string' && label.length > 0, 'button requires a label');
    assert(typeof action === 'function', 'button requires a click handler');
    const item = element('button', label);
    item.type = 'button';
    item.addEventListener('click', action);
    return item;
}

function addField(spec) {
    assert(spec != null && typeof spec.id === 'string', 'addField requires a field spec with id');
    assert(fields != null, '#fields container must exist');
    const label = element('label', spec.label);
    const tag = ['select', 'textarea'].includes(spec.type) ? spec.type : 'input';
    const input = document.createElement(tag);
    input.name = spec.id;
    if (input instanceof HTMLInputElement) {
        input.type = spec.type;
    }
    if (spec.choices) {
        for (const [value, name] of spec.choices) {
            const option = element('option', name);
            option.value = value;
            input.append(option);
        }
    }
    for (const setting of ['accept', 'min', 'max', 'value', 'placeholder', 'maxlength']) {
        if (spec[setting] != null) {
            input.setAttribute(setting, spec[setting]);
        }
    }
    if (spec.required) {
        input.required = true;
    }
    if (spec.multiple) {
        input.multiple = true;
    }
    label.append(input);
    fields.append(label);
}

function renderOutput(output) {
    assert(result != null, '#result section must exist');
    assert(output != null && typeof output === 'object', 'renderOutput requires an output object');
    result.replaceChildren();
    if (output.message) {
        result.append(element('pre', output.message));
    }
    if (output.blob) {
        result.append(button(`Save ${output.name}`, () => download(output.blob, output.name)));
    }
    if (output.stop) {
        result.append(
            button('Stop', () => {
                window.LocalPdfExport.stopVoice();
                update('Stopped.');
            }),
        );
    }
    if (output.editable != null) {
        const label = element('label', 'Review the recognized text');
        const text = element('textarea');
        text.value = output.editable;
        label.append(text);
        result.append(
            label,
            button('Save PDF', async () => {
                try {
                    download(await textToPdf(text.value), output.name);
                } catch (error) {
                    update(error.message, true);
                }
            }),
        );
    }
    result.hidden = result.children.length === 0;
}

function loadTesseract() {
    assert(document.head != null, 'document.head must exist to load OCR script');
    if (window.Tesseract) {
        assert(typeof window.Tesseract.createWorker === 'function', 'Tesseract API must exist');
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/ocr/tesseract.min.js';
        script.onload = resolve;
        script.onerror = reject;
        document.head.append(script);
    });
}

async function recognizePdfNotes(worker, pdfFile) {
    assert(worker != null && pdfFile != null, 'recognizePdfNotes requires a worker and PDF file');
    const pdf = await openPdf(pdfFile);
    try {
        const pages = [];
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
            update(`Recognizing page ${pageNumber} of ${pdf.numPages}…`);
            const page = await pdf.getPage(pageNumber);
            let canvas = null;
            try {
                const rendered = await renderPage(page, OCR_RENDER_EDGE_PX_MAX);
                canvas = rendered.canvas;
                const recognized = await worker.recognize(canvas);
                pages.push(recognized.data.text.trim());
            } finally {
                if (canvas) {
                    canvas.width = 0;
                }
                page.cleanup();
            }
        }
        assert(pages.length === pdf.numPages, 'OCR pages array must match PDF page count');
        if (!pages.some(Boolean)) {
            throw new Error('No text recognized. Try a clearer image.');
        }
        return pages.join('\n\n');
    } finally {
        await pdf.destroy();
    }
}

async function recognizeNotes(sourceFile, language) {
    assert(sourceFile != null, 'recognizeNotes requires a File');
    assert(typeof language === 'string' && language.length > 0, 'OCR language is required');
    await loadTesseract();
    const worker = await window.Tesseract.createWorker(language, 1, {
        workerPath: '/ocr/worker.min.js',
        corePath: '/ocr/core',
        langPath: '/ocr/lang',
        gzip: true,
        workerBlobURL: false,
    });
    try {
        const isPdf = sourceFile.name.toLowerCase().endsWith('.pdf') ||
            sourceFile.type === 'application/pdf';
        if (!isPdf) {
            const text = (await worker.recognize(sourceFile)).data.text.trim();
            if (!text) {
                throw new Error('No text recognized. Try a clearer image.');
            }
            return text;
        }
        return await recognizePdfNotes(worker, sourceFile);
    } finally {
        await worker.terminate();
    }
}

function collectFormValues(tool) {
    assert(tool != null && Array.isArray(tool.inputs), 'collectFormValues requires tool inputs');
    assert(form != null, '#settings form must exist');
    return Object.fromEntries(
        tool.inputs.map((spec) => {
            const input = form.elements.namedItem(spec.id);
            const value = spec.type !== 'file'
                ? input.value
                : spec.multiple
                    ? [...input.files]
                    : input.files[0];
            return [spec.id, value];
        }),
    );
}

function bindToolForm(tool) {
    assert(tool != null && Array.isArray(tool.inputs), 'bindToolForm requires a declarative tool');
    assert(run != null && form != null, 'form and submit button must exist');
    for (const spec of tool.inputs) {
        addField(spec);
    }
    run.textContent = tool.action;
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        window.recordLocalPdfAnalytics?.('tool_start');
        result.hidden = true;
        run.disabled = true;
        update('Working on-device…');
        try {
            const values = collectFormValues(tool);
            const output = await tool.process(values);
            update('');
            renderOutput(output);
            window.recordLocalPdfAnalytics?.('tool_complete');
        } catch (error) {
            window.recordLocalPdfAnalytics?.('tool_fail');
            update(error.message || 'Could not process this file.', true);
        } finally {
            run.disabled = false;
        }
    });
}

function initializeToolPage() {
    const titleEl = document.querySelector('#title');
    const descriptionEl = document.querySelector('#description');
    assert(titleEl != null && descriptionEl != null, 'page heading elements must exist');
    assert(form != null, '#settings form must exist');
    window.onLocalSpeechStatus = (message) => update(message);
    const key = new URLSearchParams(location.search).get('tool');
    const tool = Object.hasOwn(tools, key) ? tools[key] : null;
    titleEl.textContent = tool?.title || 'Tool unavailable';
    descriptionEl.textContent = tool?.description || 'Open a tool from the Android tool picker.';
    if (tool?.setup) {
        form.hidden = true;
        form.style.display = 'none';
        tool.setup(document.querySelector('main'), download, update);
    } else if (tool) {
        bindToolForm(tool);
    } else {
        form.style.display = 'none';
    }
}

initializeToolPage();
