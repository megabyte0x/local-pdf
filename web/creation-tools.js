import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { asBlob, pdfBlob } from './pdf-operations.js';
import { tryPdfEngine } from './pdf-wasm-loader.js';
import { textToPdf } from './conversions.js';

const GSTIN_PATTERN = /^(?:0[1-9]|[1-3]\d|97|99)[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const STATE_CODE_PATTERN = /^\d{2}$/;
const GST_RATES = [0, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

const PAISE_PER_INR = 100;
const ANNEXURE_WARNING_BYTES_MAX = 5 * 1024 * 1024;
const ANNEXURE_LABEL_FONT_PT = 9;
const WHITEBOARD_WIDTH_PX = 1000;
const WHITEBOARD_HEIGHT_PX = 1200;
const WHITEBOARD_BRUSH_RADIUS_PX = 4;
const WHITEBOARD_STROKE_WIDTH_PX = 8;
const POS_STORAGE_KEY = 'localpdf-pos-products';

const INR_FORMATTER = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
});

const LATEX_ESCAPES = {
    '\\': '\\textbackslash{}',
    '{': '\\{',
    '}': '\\}',
    '$': '\\$',
    '%': '\\%',
    '&': '\\&',
    '#': '\\#',
    '_': '\\_',
    '^': '\\textasciicircum{}',
    '~': '\\textasciitilde{}',
};

function assert(condition, message) {
    if (!condition) {
        throw new Error(`Assertion failed: ${message}`);
    }
}

function money(paise) {
    assert(Number.isFinite(paise), 'money requires a finite paise amount');
    assert(paise >= 0, 'money requires a non-negative paise amount');
    return `INR ${INR_FORMATTER.format(paise / PAISE_PER_INR)}`;
}

function getLines(text) {
    assert(typeof text === 'string', 'getLines requires a string');
    const rows = text.split('\n').filter((row) => row.trim());
    if (rows.length === 0) {
        throw new Error('Enter at least one item.');
    }
    const items = rows.map((row, index) => {
        const [name, code, quantity, price, rate, ...extra] = row
            .split('|')
            .map((cell) => cell.trim());
        const quantityNum = Number(quantity);
        const priceNum = Number(price);
        const rateNum = Number(rate);
        const valid = extra.length === 0 &&
            Boolean(name) &&
            Boolean(quantity) &&
            Boolean(price) &&
            Boolean(rate) &&
            Number.isFinite(quantityNum) &&
            quantityNum > 0 &&
            Number.isFinite(priceNum) &&
            priceNum >= 0 &&
            GST_RATES.includes(rateNum);
        if (!valid) {
            throw new Error(
                `Item ${index + 1} needs a description, HSN/SAC, positive quantity, ` +
                    'price, and supported GST rate.',
            );
        }
        return {
            name,
            code,
            quantity: quantityNum,
            unit: Math.round(priceNum * PAISE_PER_INR),
            rate: rateNum,
        };
    });
    assert(items.length === rows.length, 'parsed item count must match non-empty row count');
    return items;
}

export async function gstInvoice(fields) {
    assert(fields != null && typeof fields === 'object', 'gstInvoice requires a fields object');
    const sellerGstin = fields.gstin.trim().toUpperCase();
    const buyerGstin = (fields.buyerGstin || '').trim().toUpperCase();
    if (!GSTIN_PATTERN.test(sellerGstin) || (buyerGstin && !GSTIN_PATTERN.test(buyerGstin))) {
        throw new Error('Enter a GSTIN in the valid 15-character format.');
    }
    const items = getLines(fields.items);
    const place = fields.place.trim();
    if (!STATE_CODE_PATTERN.test(place)) {
        throw new Error('Enter a two-digit place-of-supply state code.');
    }
    const interstate = sellerGstin.slice(0, 2) !== place;
    const totals = totalsText(items, interstate);
    assert(totals.total >= 0, 'invoice total must be non-negative');
    const buyerBlock = buyerGstin
        ? `${fields.buyerAddress}\nGSTIN: ${buyerGstin}`
        : fields.buyerAddress;
    const content = [
        `Invoice number: ${fields.number}   Date: ${fields.date}`,
        `Place of supply: ${place}`,
        '',
        `Supplier: ${fields.seller}\n${fields.sellerAddress}\nGSTIN: ${sellerGstin}`,
        '',
        `Bill to: ${fields.buyer}\n${buyerBlock}`,
        '',
        ...totals.lines,
        '',
        `Reverse charge: ${fields.reverse === 'yes' ? 'Yes' : 'No'}`,
        '',
        'Authorised signatory ______________________',
    ];
    return textToPdf(content.join('\n'), { title: 'Tax invoice' });
}

function totalsText(items, interstate) {
    assert(Array.isArray(items) && items.length > 0, 'totalsText requires non-empty items');
    assert(typeof interstate === 'boolean', 'interstate must be a boolean');
    let subtotalPaise = 0;
    let centralPaise = 0;
    let statePaise = 0;
    let integratedPaise = 0;
    const lines = [];
    const codes = new Map();
    for (const { name, code, quantity, unit, rate } of items) {
        const netPaise = Math.round(quantity * unit);
        const taxPaise = Math.round((netPaise * rate) / 100);
        assert(netPaise >= 0 && taxPaise >= 0, 'line net and tax amounts must be non-negative');
        subtotalPaise += netPaise;
        if (interstate) {
            integratedPaise += taxPaise;
        } else {
            const halfPaise = Math.round(taxPaise / 2);
            centralPaise += halfPaise;
            statePaise += taxPaise - halfPaise;
        }
        const codeTag = code ? ` (HSN/SAC ${code})` : '';
        lines.push(
            `${name}${codeTag} · ${quantity} × ${money(unit)} · GST ${rate}%`,
            `Taxable: ${money(netPaise)} · GST: ${money(taxPaise)} · ` +
                `Line total: ${money(netPaise + taxPaise)}`,
        );
        if (code) {
            const current = codes.get(code) ?? [0, 0];
            current[0] += netPaise;
            current[1] += taxPaise;
            codes.set(code, current);
        }
    }
    lines.push('', `Subtotal: ${money(subtotalPaise)}`);
    if (interstate) {
        lines.push(`IGST: ${money(integratedPaise)}`);
    } else {
        lines.push(`CGST: ${money(centralPaise)}`, `SGST: ${money(statePaise)}`);
    }
    const totalPaise = subtotalPaise + centralPaise + statePaise + integratedPaise;
    assert(totalPaise >= subtotalPaise, 'total paise must be at least subtotal');
    lines.push(`Total: ${money(totalPaise)}`);
    if (codes.size > 0) {
        lines.push('', 'HSN/SAC summary');
        for (const [code, [net, tax]] of codes) {
            lines.push(`${code} · Taxable ${money(net)} · GST ${money(tax)}`);
        }
    }
    return { total: totalPaise, lines };
}

async function bundleAnnexuresWithPdfLib(fileList, update) {
    assert(fileList.length > 0, 'an annexure bundle needs at least one file');
    const output = await PDFDocument.create();
    const font = await output.embedFont(StandardFonts.Helvetica);
    for (const [index, file] of fileList.entries()) {
        update(`Adding annexure ${index + 1} of ${fileList.length}…`);
        const input = await PDFDocument.load(await file.arrayBuffer());
        const bucket = await output.copyPages(input, input.getPageIndices());
        for (let pageIndex = 0; pageIndex < bucket.length; pageIndex++) {
            const page = output.addPage(bucket[pageIndex]);
            const label = `Annexure ${index + 1} - ${pageIndex + 1}/${bucket.length}`;
            const widthPt = font.widthOfTextAtSize(label, ANNEXURE_LABEL_FONT_PT);
            page.drawRectangle({
                x: 10,
                y: 10,
                width: widthPt + 10,
                height: 17,
                color: rgb(1, 1, 1),
            });
            page.drawText(label, {
                x: 15,
                y: 15,
                font,
                size: ANNEXURE_LABEL_FONT_PT,
                color: rgb(0.1, 0.15, 0.2),
            });
        }
    }
    return output.save({ useObjectStreams: true });
}

export async function gstAnnexures(files, update) {
    const fileList = [...files];
    assert(fileList.length > 0, 'gstAnnexures requires at least one file');
    assert(typeof update === 'function', 'gstAnnexures update callback must be a function');
    const inputs = [];
    for (const file of fileList) {
        inputs.push(new Uint8Array(await file.arrayBuffer()));
    }
    const bundle = await tryPdfEngine(engine => engine.mergePdfs(
        inputs.map((bytes, index) => engine.labelAnnexure(bytes, index + 1)),
    )) ?? await bundleAnnexuresWithPdfLib(fileList, update);
    const blob = pdfBlob(bundle);
    const message = blob.size > ANNEXURE_WARNING_BYTES_MAX
        ? 'This bundle is over 5 MB. Use Compress PDF before filing.'
        : 'This bundle is under 5 MB.';
    return { blob, message };
}

function escapeLatex(text) {
    const raw = String(text);
    const escaped = raw
        .replace(/[\\{}$%&#_^~]/g, (char) => LATEX_ESCAPES[char])
        .replace(/\r?\n/g, '\\\\\n');
    assert(typeof escaped === 'string', 'escapeLatex must return a string');
    assert(escaped.length >= raw.length, 'escapeLatex cannot shorten input');
    return escaped;
}

export async function resume(fields) {
    assert(fields != null && typeof fields === 'object', 'resume requires a fields object');
    assert(
        fields.format === 'pdf' || fields.format === 'latex',
        'resume format must be pdf or latex',
    );
    const sections = [
        ['Profile', fields.summary],
        ['Experience', fields.experience],
        ['Education', fields.education],
        ['Skills', fields.skills],
    ].filter(([, value]) => value.trim());
    if (fields.format === 'latex') {
        const source = [
            '\\documentclass[11pt,a4paper]{article}',
            '\\usepackage[a4paper,margin=0.8in]{geometry}',
            '\\usepackage[T1]{fontenc}',
            '\\usepackage[utf8]{inputenc}',
            '\\pagestyle{empty}',
            '\\begin{document}',
            `{\\Huge ${escapeLatex(fields.name)}}\\par`,
            escapeLatex(fields.contact),
            ...sections.flatMap(([title, value]) => [`\\section*{${title}}`, escapeLatex(value)]),
            '\\end{document}',
        ];
        return { blob: asBlob(source.join('\n'), 'text/plain'), name: 'resume.tex' };
    }
    const doc = [
        fields.contact,
        ...sections.map(([title, value]) => `${title.toUpperCase()}\n${value}`),
    ].join('\n\n');
    return { blob: await textToPdf(doc, { title: fields.name }), name: 'resume.pdf' };
}

function el(tag, text, type) {
    assert(typeof tag === 'string' && tag.length > 0, 'el requires a non-empty tag name');
    const element = document.createElement(tag);
    if (text) {
        element.textContent = text;
    }
    if (type) {
        element.type = type;
    }
    assert(element != null, 'document.createElement must return an element');
    return element;
}

function actionButton(text, handler) {
    assert(typeof text === 'string' && text.length > 0, 'actionButton requires a label');
    assert(typeof handler === 'function', 'actionButton requires a click handler');
    const button = el('button', text, 'button');
    button.addEventListener('click', handler);
    return button;
}

function attachWhiteboardDrawing(board, brush, colorInput) {
    assert(board != null && brush != null, 'whiteboard drawing requires canvas and 2D context');
    assert(colorInput != null, 'whiteboard drawing requires a color input');
    let lastPoint;
    let activePointerId;
    function canvasPoint(event) {
        const rect = board.getBoundingClientRect();
        assert(rect.width > 0 && rect.height > 0, 'whiteboard bounding rect must be positive');
        return [
            ((event.clientX - rect.left) * board.width) / rect.width,
            ((event.clientY - rect.top) * board.height) / rect.height,
        ];
    }
    board.addEventListener('pointerdown', (event) => {
        if (activePointerId != null) {
            return;
        }
        activePointerId = event.pointerId;
        board.setPointerCapture(activePointerId);
        lastPoint = canvasPoint(event);
        brush.fillStyle = colorInput.value;
        brush.beginPath();
        brush.arc(lastPoint[0], lastPoint[1], WHITEBOARD_BRUSH_RADIUS_PX, 0, 2 * Math.PI);
        brush.fill();
    });
    board.addEventListener('pointermove', (event) => {
        if (event.pointerId !== activePointerId || !lastPoint) {
            return;
        }
        const nextPoint = canvasPoint(event);
        brush.strokeStyle = colorInput.value;
        brush.lineWidth = WHITEBOARD_STROKE_WIDTH_PX;
        brush.lineCap = 'round';
        brush.beginPath();
        brush.moveTo(lastPoint[0], lastPoint[1]);
        brush.lineTo(nextPoint[0], nextPoint[1]);
        brush.stroke();
        lastPoint = nextPoint;
    });
    const stopStroke = (event) => {
        if (event.pointerId === activePointerId) {
            activePointerId = undefined;
            lastPoint = undefined;
        }
    };
    board.addEventListener('pointerup', stopStroke);
    board.addEventListener('pointercancel', stopStroke);
}

export function whiteboard(root, download) {
    assert(root != null, 'whiteboard requires a root container');
    assert(typeof download === 'function', 'whiteboard requires a download callback');
    const board = el('canvas');
    board.className = 'board';
    board.width = WHITEBOARD_WIDTH_PX;
    board.height = WHITEBOARD_HEIGHT_PX;
    board.setAttribute('aria-label', 'Drawing canvas');
    const brush = board.getContext('2d');
    assert(brush != null, 'whiteboard 2D context must be available');
    const color = el('input', '', 'color');
    color.value = '#173b3e';
    const tools = el('div');
    tools.className = 'actions';
    const label = el('label', 'Ink');
    label.append(color);
    const clear = () => {
        brush.fillStyle = '#ffffff';
        brush.fillRect(0, 0, board.width, board.height);
    };
    const erase = actionButton('Clear', () => {
        if (confirm('Clear this drawing?')) {
            clear();
        }
    });
    const save = actionButton('Save PNG', () => {
        window.recordLocalPdfAnalytics?.('tool_start');
        board.toBlob((blob) => {
            window.recordLocalPdfAnalytics?.(blob ? 'tool_complete' : 'tool_fail');
            if (blob) {
                download(blob, 'whiteboard.png');
            }
        }, 'image/png');
    });
    tools.append(label, erase, save);
    root.append(tools, board);
    clear();
    attachWhiteboardDrawing(board, brush, color);
}

function loadPosProducts() {
    let parsed;
    try {
        parsed = JSON.parse(localStorage.getItem(POS_STORAGE_KEY) || '[]');
    } catch {
        // Recover cleanly when storage is disabled or corrupted.
        parsed = [];
    }
    const products = Array.isArray(parsed) ? parsed : [];
    assert(Array.isArray(products), 'loadPosProducts must return an array');
    assert(products.length >= 0, 'product list length must be non-negative');
    return products;
}

function savePosProducts(products, status) {
    assert(Array.isArray(products), 'savePosProducts requires a product array');
    assert(typeof status === 'function', 'savePosProducts requires a status callback');
    try {
        localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(products));
    } catch {
        status('Product storage is unavailable.', true);
    }
}

function buildPosProductForm(onAddProduct) {
    assert(typeof onAddProduct === 'function', 'buildPosProductForm requires an onAddProduct fn');
    const productForm = el('form');
    const name = el('input', '', 'text');
    const price = el('input', '', 'number');
    const code = el('input', '', 'text');
    const rate = el('select');
    price.min = '0';
    price.step = '.01';
    price.required = true;
    name.required = true;
    for (const value of GST_RATES) {
        const choice = el('option', `${value}%`);
        choice.value = String(value);
        rate.append(choice);
    }
    const fields = [
        ['Product name', name],
        ['Price before GST (INR)', price],
        ['HSN/SAC', code],
        ['GST rate', rate],
    ];
    for (const [fieldLabel, input] of fields) {
        const label = el('label', fieldLabel);
        label.append(input);
        productForm.append(label);
    }
    productForm.append(el('button', 'Add product', 'submit'));
    productForm.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!name.value.trim()) {
            return;
        }
        onAddProduct({
            id: crypto.randomUUID(),
            name: name.value.trim(),
            code: code.value.trim(),
            unit: Math.round(Number(price.value) * PAISE_PER_INR),
            rate: Number(rate.value),
        });
        productForm.reset();
    });
    assert(productForm.tagName === 'FORM', 'buildPosProductForm must return a form');
    return productForm;
}

function renderPosCatalog(catalog, products, onAddToCart, onDeleteProduct) {
    assert(catalog != null && Array.isArray(products), 'renderPosCatalog requires container/items');
    assert(typeof onAddToCart === 'function', 'onAddToCart must be a function');
    catalog.replaceChildren();
    for (const product of products) {
        const row = el('div');
        row.append(el('p', `${product.name} · ${money(product.unit)} · GST ${product.rate}%`));
        const controls = el('div');
        controls.className = 'actions';
        controls.append(
            actionButton('Add', () => onAddToCart(product.id)),
            actionButton('Delete', () => {
                if (confirm('Delete this product from the catalogue?')) {
                    onDeleteProduct(product.id);
                }
            }),
        );
        row.append(controls);
        catalog.append(row);
    }
    if (products.length === 0) {
        catalog.append(el('p', 'Add your first product above.'));
    }
}

function renderPosSale(sale, items, download, status, onRemoveOne, onClearCart) {
    assert(sale != null && Array.isArray(items), 'renderPosSale requires container and items');
    assert(typeof download === 'function', 'renderPosSale requires a download callback');
    sale.replaceChildren();
    for (const item of items) {
        const row = el('div');
        row.append(
            el('p', `${item.quantity} × ${item.name}`),
            actionButton('Remove one', () => onRemoveOne(item.id, item.quantity)),
        );
        sale.append(row);
    }
    if (items.length === 0) {
        sale.append(el('p', 'The cart is empty.'));
        return;
    }
    const totals = totalsText(items, false);
    sale.append(
        el('p', `Total · ${money(totals.total)}`),
        actionButton('Save receipt PDF', async () => {
            window.recordLocalPdfAnalytics?.('tool_start');
            try {
                const stamp = new Date().toLocaleString('en-IN');
                const receipt = await textToPdf([stamp, '', ...totals.lines].join('\n'), {
                    title: 'Sales receipt',
                });
                download(receipt, 'receipt.pdf');
                window.recordLocalPdfAnalytics?.('tool_complete');
            } catch (error) {
                window.recordLocalPdfAnalytics?.('tool_fail');
                status(error.message, true);
            }
        }),
        actionButton('Clear cart', onClearCart),
    );
}

export function pointOfSale(root, download, status) {
    assert(root != null, 'pointOfSale requires a root container');
    assert(typeof download === 'function' && typeof status === 'function', 'callbacks required');
    let products = loadPosProducts();
    const cart = new Map();
    const catalog = el('div');
    const sale = el('div');
    catalog.className = 'items';
    sale.className = 'items';

    const redraw = () => {
        renderPosCatalog(
            catalog,
            products,
            (productId) => {
                cart.set(productId, (cart.get(productId) || 0) + 1);
                redraw();
            },
            (productId) => {
                products = products.filter((entry) => entry.id !== productId);
                cart.delete(productId);
                savePosProducts(products, status);
                redraw();
            },
        );
        const items = products
            .filter((product) => cart.has(product.id))
            .map((product) => ({ ...product, quantity: cart.get(product.id) }));
        renderPosSale(
            sale,
            items,
            download,
            status,
            (productId, quantity) => {
                if (quantity <= 1) {
                    cart.delete(productId);
                } else {
                    cart.set(productId, quantity - 1);
                }
                redraw();
            },
            () => {
                cart.clear();
                redraw();
            },
        );
    };

    const productForm = buildPosProductForm((product) => {
        products.push(product);
        savePosProducts(products, status);
        redraw();
    });
    root.append(productForm, el('h2', 'Products'), catalog, el('h2', 'Current sale'), sale);
    redraw();
}
