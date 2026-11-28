import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { asBlob, pdfBlob } from './pdf-operations.js';
import { textToPdf } from './conversions.js';

const gstFormat = /^(?:0[1-9]|[1-3]\d|97|99)[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const currency = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (paise) => 'INR ' + currency.format(paise / 100);
const GST_RATES = [0, .25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

function getLines(text) {
  const rows = text.split('\n').filter(row => row.trim());
  if (!rows.length) throw new Error('Enter at least one item.');
  return rows.map((row, index) => {
    const [name, code, quantity, price, rate, ...extra] = row.split('|').map(cell => cell.trim());
    if (extra.length || !name || !quantity || !price || !rate || !Number.isFinite(Number(quantity))
      || Number(quantity) <= 0 || !Number.isFinite(Number(price)) || Number(price) < 0 || !GST_RATES.includes(Number(rate))) {
      throw new Error(`Item ${index + 1} needs a description, HSN/SAC, positive quantity, price, and supported GST rate.`);
    }
    return { name, code, quantity: Number(quantity), unit: Math.round(Number(price) * 100), rate: Number(rate) };
  });
}

export async function gstInvoice(fields) {
  const sellerGstin = fields.gstin.trim().toUpperCase();
  const buyerGstin = (fields.buyerGstin || '').trim().toUpperCase();
  if (!gstFormat.test(sellerGstin) || (buyerGstin && !gstFormat.test(buyerGstin))) {
    throw new Error('Enter a GSTIN in the valid 15-character format.');
  }
  const items = getLines(fields.items);
  const place = fields.place.trim();
  if (!/^\d{2}$/.test(place)) throw new Error('Enter a two-digit place-of-supply state code.');
  const interstate = sellerGstin.slice(0, 2) !== place;
  const totals = totalsText(items, interstate);
  const content = [
    `Invoice number: ${fields.number}   Date: ${fields.date}`,
    `Place of supply: ${place}`,
    '',
    `Supplier: ${fields.seller}\n${fields.sellerAddress}\nGSTIN: ${sellerGstin}`,
    '',
    `Bill to: ${fields.buyer}\n${fields.buyerAddress}${buyerGstin ? '\nGSTIN: ' + buyerGstin : ''}`,
    '', ...totals.lines, '',
    'Reverse charge: ' + (fields.reverse === 'yes' ? 'Yes' : 'No'), '',
    'Authorised signatory ______________________',
  ];
  return textToPdf(content.join('\n'), { title: 'Tax invoice' });
}

function totalsText(items, interstate) {
  let subtotal = 0, central = 0, state = 0, integrated = 0;
  const lines = [];
  const codes = new Map();
  for (const { name, code, quantity, unit, rate } of items) {
    const net = Math.round(quantity * unit);
    const tax = Math.round(net * rate / 100);
    subtotal += net;
    if (interstate) integrated += tax;
    else { const half = Math.round(tax / 2); central += half; state += tax - half; }
    lines.push(`${name}${code ? ' (HSN/SAC ' + code + ')' : ''} · ${quantity} × ${money(unit)} · GST ${rate}%`,
      `Taxable: ${money(net)} · GST: ${money(tax)} · Line total: ${money(net + tax)}`);
    if (code) {
      const current = codes.get(code) ?? [0, 0];
      current[0] += net; current[1] += tax;
      codes.set(code, current);
    }
  }
  lines.push('', `Subtotal: ${money(subtotal)}`);
  if (interstate) lines.push(`IGST: ${money(integrated)}`);
  else lines.push(`CGST: ${money(central)}`, `SGST: ${money(state)}`);
  const total = subtotal + central + state + integrated;
  lines.push(`Total: ${money(total)}`);
  if (codes.size) {
    lines.push('', 'HSN/SAC summary');
    for (const [code, [net, tax]] of codes) lines.push(`${code} · Taxable ${money(net)} · GST ${money(tax)}`);
  }
  return { total, lines };
}

export async function gstAnnexures(files, update) {
  const output = await PDFDocument.create();
  const font = await output.embedFont(StandardFonts.Helvetica);
  for (const [index, file] of [...files].entries()) {
    update(`Adding annexure ${index + 1} of ${files.length}…`);
    const input = await PDFDocument.load(await file.arrayBuffer());
    const bucket = await output.copyPages(input, input.getPageIndices());
    for (let pageIndex = 0; pageIndex < bucket.length; pageIndex++) {
      const page = output.addPage(bucket[pageIndex]);
      const label = `Annexure ${index + 1} - ${pageIndex + 1}/${bucket.length}`;
      const width = font.widthOfTextAtSize(label, 9);
      page.drawRectangle({ x: 10, y: 10, width: width + 10, height: 17, color: rgb(1, 1, 1) });
      page.drawText(label, { x: 15, y: 15, font, size: 9, color: rgb(.1, .15, .2) });
    }
  }
  const blob = pdfBlob(await output.save({ useObjectStreams: true }));
  return { blob, message: blob.size > 5 * 1024 * 1024
    ? 'This bundle is over 5 MB. Use Compress PDF before filing.' : 'This bundle is under 5 MB.' };
}

const latex = (text) => String(text).replace(/[\\{}$%&#_^~]/g, c => ({
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '%': '\\%',
  '&': '\\&', '#': '\\#', '_': '\\_', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}',
})[c]).replace(/\r?\n/g, '\\\\' + '\n');

export async function resume(fields) {
  const sections = [['Profile', fields.summary], ['Experience', fields.experience],
    ['Education', fields.education], ['Skills', fields.skills]].filter(([, value]) => value.trim());
  if (fields.format === 'latex') {
    const source = ['\\documentclass[11pt,a4paper]{article}', '\\usepackage[a4paper,margin=0.8in]{geometry}',
      '\\usepackage[T1]{fontenc}', '\\usepackage[utf8]{inputenc}', '\\pagestyle{empty}', '\\begin{document}',
      `{\\Huge ${latex(fields.name)}}\\par`, latex(fields.contact),
      ...sections.flatMap(([title, value]) => [`\\section*{${title}}`, latex(value)]), '\\end{document}'];
    return { blob: asBlob(source.join('\n'), 'text/plain'), name: 'resume.tex' };
  }
  const doc = [fields.contact, ...sections.map(([title, value]) => title.toUpperCase() + '\n' + value)].join('\n\n');
  return { blob: await textToPdf(doc, { title: fields.name }), name: 'resume.pdf' };
}

function el(tag, text, type) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (type) element.type = type;
  return element;
}

export function whiteboard(root, download) {
  const board = el('canvas');
  board.className = 'board';
  board.width = 1000;
  board.height = 1200;
  board.setAttribute('aria-label', 'Drawing canvas');
  const brush = board.getContext('2d');
  const color = el('input', '', 'color');
  color.value = '#173b3e';
  const tools = el('div');
  tools.className = 'actions';
  const label = el('label', 'Ink');
  label.append(color);
  tools.append(label);
  const erase = el('button', 'Clear', 'button');
  const save = el('button', 'Save PNG', 'button');
  tools.append(erase, save);
  root.append(tools, board);
  const clear = () => { brush.fillStyle = '#ffffff'; brush.fillRect(0, 0, board.width, board.height); };
  clear();
  erase.addEventListener('click', () => { if (confirm('Clear this drawing?')) clear(); });
  save.addEventListener('click', () => board.toBlob(blob => {
    if (blob) download(blob, 'whiteboard.png');
  }, 'image/png'));
  let last, pointer;
  function point(event) {
    const rect = board.getBoundingClientRect();
    return [(event.clientX - rect.left) * board.width / rect.width, (event.clientY - rect.top) * board.height / rect.height];
  }
  board.addEventListener('pointerdown', (event) => {
    if (pointer != null) return;
    pointer = event.pointerId;
    board.setPointerCapture(pointer);
    last = point(event);
    brush.fillStyle = color.value;
    brush.beginPath(); brush.arc(...last, 4, 0, 2 * Math.PI); brush.fill();
  });
  board.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointer || !last) return;
    const next = point(event);
    brush.strokeStyle = color.value;
    brush.lineWidth = 8;
    brush.lineCap = 'round';
    brush.beginPath(); brush.moveTo(...last); brush.lineTo(...next); brush.stroke();
    last = next;
  });
  const stop = (event) => {
    if (event.pointerId === pointer) { pointer = undefined; last = undefined; }
  };
  board.addEventListener('pointerup', stop);
  board.addEventListener('pointercancel', stop);
}

export function pointOfSale(root, download, status) {
  let products;
  try { products = JSON.parse(localStorage.getItem('localpdf-pos-products') || '[]'); }
  catch { products = []; }
  const cart = new Map();
  const productForm = el('form'), catalog = el('div'), sale = el('div');
  catalog.className = sale.className = 'items';
  const name = el('input', '', 'text'), price = el('input', '', 'number'), code = el('input', '', 'text'), rate = el('select');
  price.min = '0'; price.step = '.01'; price.required = name.required = true;
  for (const value of GST_RATES) {
    const choice = el('option', `${value}%`); choice.value = value; rate.append(choice);
  }
  for (const [field, input] of [['Product name', name], ['Price before GST (INR)', price], ['HSN/SAC', code], ['GST rate', rate]]) {
    const label = el('label', field); label.append(input); productForm.append(label);
  }
  productForm.append(el('button', 'Add product', 'submit'));
  root.append(productForm, el('h2', 'Products'), catalog, el('h2', 'Current sale'), sale);
  productForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!name.value.trim()) return;
    products.push({ id: crypto.randomUUID(), name: name.value.trim(), code: code.value.trim(),
      unit: Math.round(Number(price.value) * 100), rate: Number(rate.value) });
    persist();
    productForm.reset();
    redraw();
  });
  const action = (text, fn) => {
    const item = el('button', text, 'button'); item.addEventListener('click', fn); return item;
  };
  function persist() {
    try { localStorage.setItem('localpdf-pos-products', JSON.stringify(products)); }
    catch { status('Product storage is unavailable.', true); }
  }
  function redraw() {
    catalog.replaceChildren();
    sale.replaceChildren();
    for (const product of products) {
      const row = el('div');
      row.append(el('p', `${product.name} · ${money(product.unit)} · GST ${product.rate}%`));
      const controls = el('div'); controls.className = 'actions';
      controls.append(action('Add', () => { cart.set(product.id, (cart.get(product.id) || 0) + 1); redraw(); }),
        action('Delete', () => {
          if (!confirm('Delete this product from the catalogue?')) return;
          products = products.filter(entry => entry.id !== product.id); cart.delete(product.id); persist(); redraw();
        }));
      row.append(controls);
      catalog.append(row);
    }
    if (!products.length) catalog.append(el('p', 'Add your first product above.'));
    const items = products.filter(product => cart.has(product.id)).map(product => ({ ...product, quantity: cart.get(product.id) }));
    for (const item of items) {
      const row = el('div');
      row.append(el('p', `${item.quantity} × ${item.name}`),
        action('Remove one', () => {
          if (item.quantity <= 1) cart.delete(item.id); else cart.set(item.id, item.quantity - 1);
          redraw();
        }));
      sale.append(row);
    }
    if (!items.length) { sale.append(el('p', 'The cart is empty.')); return; }
    const totals = totalsText(items, false);
    sale.append(el('p', 'Total · ' + money(totals.total)),
      action('Save receipt PDF', async () => {
        try {
          const stamp = new Date().toLocaleString('en-IN');
          download(await textToPdf([stamp, '', ...totals.lines].join('\n'), { title: 'Sales receipt' }), 'receipt.pdf');
        } catch (error) { status(error.message, true); }
      }),
      action('Clear cart', () => { cart.clear(); redraw(); }));
  }
  redraw();
}
