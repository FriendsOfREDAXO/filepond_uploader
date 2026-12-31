/**
 * FilePond Uploader widget on FilePond 5 (ES module, loaded by filepond_widget.js).
 *
 * Turns every <input type="hidden" data-widget="filepond"> into a <file-pond> element. The hidden
 * input keeps the comma-separated media filenames (form value, YForm, modules), all options come
 * from its data-filepond-* attributes (see README, Helper::configAttributes()).
 *
 * Uploads go through our own store extension (RexStore) to the addon API (rex-api-call=filepond_uploader):
 * prepare -> upload, or prepare -> chunk-upload (n times) -> finalize-upload; cancel and delete.
 * The metadata dialog (filepond_dialog.js) is awaited inside the store, so a cancelled dialog or a
 * removed entry aborts cleanly.
 *
 * Public API: window.FilePondUploader = { init(root), element(input), addFiles(input, files, { clear }) }
 */
import {
    defineFilePond,
    createStoreExtension,
    FileSizeValidator,
    ImageBitmapTransform,
    createFilePondEntryList,
    appendEntryImageView,
    withNodeTree,
} from './filepond5/main.js';
import { locale as localeDe } from './filepond5/locales/de-de.js';
import { locale as localeEn } from './filepond5/locales/en-gb.js';

const BASE = new URL('./', import.meta.url).href;
const API_URL = window.location.origin + window.location.pathname;
const LAYOUTS = ['grid', 'list', 'compact', 'circle'];
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg'];

const TEXTS = {
    de: {
        uploadButton: 'Dateien hochladen',
        uploadFailed: 'Upload fehlgeschlagen',
        browseDrop: 'Dateien hierher ziehen oder [durchsuchen]',
    },
    en: {
        uploadButton: 'Upload files',
        uploadFailed: 'Upload failed',
        browseDrop: 'Drag & drop files or [browse]',
    },
};

const MIME_BY_EXTENSION = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
    avif: 'image/avif', svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic',
    pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain', csv: 'text/csv',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav',
    doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** Short labels for MIME subtypes in messages (FilePond shows e.g. "VND.OPENXMLFORMATS-…DOCUMENT"). */
const TYPE_LABELS = Object.fromEntries(Object.entries(MIME_BY_EXTENSION)
    .filter(([, mime]) => mime.includes('vnd.') || mime.includes('msword'))
    .map(([ext, mime]) => [mime.split('/')[1].toUpperCase(), ext.toUpperCase()]));

/** Readable name of an accepted type: "image/*" -> "Bild", vnd. types -> "DOCX", others -> "PDF". */
const typeLabel = (mime, locale) => {
    const [main, sub = ''] = String(mime).split('/');
    if ('*' === sub) {
        const key = 'fileMainType' + main.charAt(0).toUpperCase() + main.slice(1);
        return typeof locale[key] === 'string' ? locale[key] : main;
    }
    return TYPE_LABELS[sub.toUpperCase()] || sub.toUpperCase();
};

const isGerman = (lang) => String(lang || '').toLowerCase().startsWith('de');
const extensionOf = (name) => (String(name).split('.').pop() || '').toLowerCase();

/**
 * FilePond 5 checks MIME types and extensions separately (both must match), so mixed lists like
 * "image/*,.pdf" are converted to MIME types only. The server checks the real file type anyway.
 */
const toMimeList = (types) => String(types || '')
    .split(',')
    .map((type) => type.trim())
    .filter(Boolean)
    .map((type) => (type.startsWith('.') ? MIME_BY_EXTENSION[type.slice(1).toLowerCase()] || null : type))
    .filter(Boolean);

/** POST to the addon API; rejects with signal.reason on abort (required by FilePond's store). */
const post = (fields, { signal, onprogress } = {}) => new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('rex-api-call', 'filepond_uploader');
    for (const [key, value, filename] of fields) {
        if (value === undefined || value === null) {
            continue;
        }
        if (filename) {
            formData.append(key, value, filename);
        } else {
            formData.append(key, value);
        }
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', API_URL);
    xhr.responseType = 'json';
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    if (onprogress) {
        xhr.upload.onprogress = onprogress;
    }
    xhr.onload = () => {
        const body = xhr.response;
        if (xhr.status >= 200 && xhr.status < 300 && !(body && body.error)) {
            resolve(body);
        } else {
            reject(new Error((body && (body.error || body.message)) || 'HTTP ' + xhr.status));
        }
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.onabort = () => reject(signal ? signal.reason : new Error('Aborted'));
    if (signal) {
        if (signal.aborted) {
            reject(signal.reason);
            return;
        }
        signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(formData);
});

/** Security and context fields of a widget (CSRF, signed category and limits, YCom defaults). */
const securityFields = (input) => {
    const d = input.dataset;
    const fields = [
        ['_csrf_token', d.filepondCsrf || (window.rex && window.rex.filepond_csrf) || ''],
        ['category_sig', d.filepondCatSig || ''],
        ['policy_types', d.filepondPolicyTypes || ''],
        ['policy_maxsize', d.filepondPolicyMaxsize || '0'],
        ['policy_expires', d.filepondPolicyExpires || '0'],
        ['policy_context', d.filepondPolicyContext || ''],
    ];
    if (/^\d+$/.test(d.filepondReplaceFileId || '') && parseInt(d.filepondReplaceFileId, 10) > 0) {
        fields.push(['replace_file_id', d.filepondReplaceFileId]);
    }
    return fields;
};

const ycomFields = () => {
    const formData = new FormData();
    if (window.FilePondDialog && window.FilePondDialog.appendYcomAuthDefaults) {
        window.FilePondDialog.appendYcomAuthDefaults(formData);
    }
    return [...formData.entries()];
};

/** Per element state: the widget input, its dialog and metadata entered for retries. */
const contexts = new Map();
const elementOf = (entry) => [...contexts.keys()].find((el) => el.isConnected && el.currentEntries.some((e) => e.id === entry.id)) || null;
const hasError = (entry) => Object.values(entry.extensionState || {}).some((state) => state && state.status && state.status.type === 'error');
const metadataByFile = new WeakMap();

const RexStore = createStoreExtension({
    name: 'RexStore',
    props: {},
    factory: () => ({
        async storeEntry(entry, { onprogress, signal }) {
            const element = elementOf(entry);
            const ctx = element ? contexts.get(element) : null;
            if (!ctx || !(entry.file instanceof Blob)) {
                return undefined;
            }
            const { input, dialog, skipMeta, chunkEnabled, chunkSize } = ctx;
            const originalName = entry.file.name || entry.name || 'upload';

            // Metadata first; cancel removes the entry
            let metadata = { title: originalName, alt: originalName, copyright: '' };
            let file = entry.file;
            if (!skipMeta && dialog) {
                try {
                    const result = await dialog.ask(entry.file, metadataByFile.get(entry.file) || null, originalName);
                    metadata = result.metadata;
                    file = result.file;
                    metadataByFile.set(entry.file, metadata);
                } catch (error) {
                    element.removeEntries(entry.id);
                    throw signal.aborted ? signal.reason : error;
                }
            }

            const base = [
                ...securityFields(input),
                ['fieldName', 'filepond'],
                ['fileName', originalName],
                ['category_id', input.dataset.filepondCat || '0'],
                ['skipMeta', skipMeta ? '1' : '0'],
            ];
            const prepared = await post([...base, ['func', 'prepare'], ['metadata', JSON.stringify(metadata)]], { signal });
            const fileId = prepared && prepared.fileId;

            let result;
            if (!chunkEnabled || file.size <= chunkSize) {
                result = await post([...base, ...ycomFields(), ['func', 'upload'], ['fileId', fileId], ['filepond', file, originalName]], { signal, onprogress });
            } else {
                const total = Math.ceil(file.size / chunkSize);
                try {
                    for (let index = 0; index < total; index++) {
                        const chunk = file.slice(index * chunkSize, (index + 1) * chunkSize);
                        await post([...base, ['func', 'chunk-upload'], ['fileId', fileId], ['chunkIndex', String(index)], ['totalChunks', String(total)], ['filepond', chunk, originalName]], {
                            signal,
                            onprogress: (event) => onprogress({ lengthComputable: true, loaded: index * chunkSize + event.loaded, total: file.size }),
                        });
                    }
                    result = await post([...base, ...ycomFields(), ['func', 'finalize-upload'], ['fileId', fileId], ['totalChunks', String(total)]], { signal });
                } catch (error) {
                    if (fileId) {
                        // Discard chunks already on the server (own uploads only, see func=cancel)
                        post([...securityFields(input), ['func', 'cancel'], ['fileId', fileId]]).catch(() => {});
                    }
                    throw error;
                }
            }

            const filename = result && (result.filename || (typeof result === 'string' ? result : null));
            if (!filename) {
                throw new Error(ctx.texts.uploadFailed);
            }
            if (ctx.reloadOnSuccess) {
                window.setTimeout(() => { window.location.href = ctx.redirectUrl; }, 250);
            }
            return filename;
        },

        // Revert or remove: delete only files uploaded here, never media that were already in the field
        async releaseEntry(value, entry) {
            const element = elementOf(entry);
            const ctx = element ? contexts.get(element) : null;
            if (!ctx || (entry.state && entry.state.existing)) {
                return true;
            }
            await post([...securityFields(ctx.input), ['func', 'delete'], ['filename', String(value)]]).catch(() => {});
            return true;
        },
    }),
});

/**
 * Entry list tweaks: removing an entry already deletes uploads made here, so there is no separate
 * "undo" button, and media that were already in the field show no upload status at all.
 */
const COMPLETE_CODES = ['STORE_COMPLETE', 'STORE_RESTORE_COMPLETE', 'STORE_RELEASE_ABORT'];
const adaptTemplate = (template) => {
    const tree = withNodeTree(template);
    tree.update('entry-store-state', (node) => {
        const props = node.props;
        node.props = (...args) => {
            const result = props(...args);
            return { ...result, states: result.states.filter((state) => !state.codes.some((code) => COMPLETE_CODES.includes(code))) };
        };
    });
    // No upload status text next to the name (too wide for tiles): progress shows as ring around
    // the abort button, errors below the entry
    tree.remove('file-store-spring');
    // Upload progress as a thin bar along the bottom edge of the entry (replaces the abort square)
    tree.update('entry', (node) => {
        node.children.push({
            key: 'rex-store-progress',
            tag: 'div',
            data: ({ entry } = {}) => {
                const status = entry && entry.extensionState && entry.extensionState.RexStore && entry.extensionState.RexStore.status;
                const busy = !!status && (status.code === 'STORE_BUSY' || status.code === 'STORE_QUEUED');
                const progress = busy && Number.isFinite(status.progress) ? Math.max(0.03, status.progress) : null;
                return { busy, progress };
            },
            attrs: ({ busy, progress }) => ({
                'aria-hidden': 'true',
                // Position per layout via inherited custom properties (see filepond_widget.css)
                style: 'grid-column:var(--fp5-bar-col,1/-1);grid-row:var(--fp5-bar-row,1/-1);align-self:end;justify-self:start;z-index:2;pointer-events:none;'
                    + 'margin-inline:var(--fp5-bar-start,0px) var(--fp5-bar-end,0px);max-width:calc(100% - var(--fp5-bar-start,0px) - var(--fp5-bar-end,0px));'
                    + 'height:4px;border-radius:0;background:var(--default-accent-color,#3bb594);transition:width .2s ease-out,opacity .3s;'
                    + 'width:' + (progress === null ? 100 : Math.round(progress * 100)) + '%;'
                    + 'opacity:' + (busy ? (progress === null ? 0.6 : 1) : 0) + ';',
            }),
        });
    });
};

let defined = false;
const define = () => {
    if (defined) {
        return;
    }
    defined = true;
    const template = createFilePondEntryList();
    appendEntryImageView(template, { enableEdit: false, enableReset: false, objectFit: 'cover' });
    adaptTemplate(template);
    defineFilePond({
        locale: isGerman(document.documentElement.lang) ? localeDe : localeEn,
        extensions: [FileSizeValidator, ImageBitmapTransform, RexStore],
        workersURL: BASE + 'filepond5/workers',
        // Dragging an entry out of the list must not remove it
        EntryListView: { template, dragSafetyMargin: Infinity },
    });
};

/**
 * Poster for files without image preview: document symbol with the file extension as PNG blob
 * (FilePond decodes posters as bitmaps, SVG does not work there). One blob per extension.
 */
const ICON_COLORS = { pdf: '#d9534f', doc: '#2b6cb0', docx: '#2b6cb0', xls: '#2f855a', xlsx: '#2f855a', csv: '#2f855a', ppt: '#dd6b20', pptx: '#dd6b20', zip: '#718096', mp4: '#6b46c1', webm: '#6b46c1', mov: '#6b46c1', mp3: '#b83280', wav: '#b83280' };
const iconCache = new Map();
const fileIcon = (name) => {
    const ext = (extensionOf(name).replace(/[^a-z0-9]/g, '') || 'file').slice(0, 5);
    if (!iconCache.has(ext)) {
        const canvas = document.createElement('canvas');
        canvas.width = 400;
        canvas.height = 300;
        const ctx = canvas.getContext('2d');
        // Transparent background: the tile colour comes from the theme (light/dark)
        ctx.lineJoin = 'round';
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#c5ccd3';
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.moveTo(160, 60); ctx.lineTo(220, 60); ctx.lineTo(260, 100); ctx.lineTo(260, 240); ctx.lineTo(160, 240); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#e2e6ea';
        ctx.beginPath();
        ctx.moveTo(220, 60); ctx.lineTo(220, 100); ctx.lineTo(260, 100); ctx.closePath();
        ctx.fill(); ctx.stroke();
        const label = ext.toUpperCase();
        ctx.font = '700 26px system-ui, sans-serif';
        const width = Math.max(80, ctx.measureText(label).width + 32);
        ctx.fillStyle = ICON_COLORS[ext] || '#4a5568';
        ctx.beginPath();
        ctx.roundRect(210 - width / 2 - 20, 150, width, 44, 6);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 210 - 20, 173);
        iconCache.set(ext, new Promise((resolve) => canvas.toBlob(resolve, 'image/png')));
    }
    return iconCache.get(ext);
};

/** Entries without image preview (documents, videos …) get the file symbol as poster. */
const iconPending = new Set();
const addFileIcons = (element) => {
    element.currentEntries.forEach((entry) => {
        const view = entry.extensionState && entry.extensionState.EntryListView;
        const type = String(entry.type || '');
        if (type.startsWith('image/') || (view && view.poster) || !entry.name || iconPending.has(entry.id)) {
            return;
        }
        iconPending.add(entry.id);
        fileIcon(entry.name).then((blob) => {
            iconPending.delete(entry.id);
            if (blob && element.currentEntries.some((e) => e.id === entry.id)) {
                // Own copy per entry: FilePond caches decoded posters per blob
                element.updateEntry(entry.id, { extensionState: { EntryListView: { poster: new Blob([blob], { type: blob.type }) } } });
            }
        });
    });
};

const existingEntries = (input, mediaUrl) => input.value
    .split(',')
    .map((name) => name.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
    .map((name) => {
        const ext = extensionOf(name);
        const entry = {
            name,
            type: MIME_BY_EXTENSION[ext] || '',
            state: { value: name, existing: true },
        };
        if (IMAGE_EXTENSIONS.includes(ext)) {
            entry.extensionState = { EntryListView: { poster: new URL(mediaUrl + encodeURIComponent(name), window.location.href).href } };
        }
        return entry;
    });

/** File sizes of existing media (shown in the list) via HEAD requests on the media URL. */
const loadSizes = (element, mediaUrl) => {
    element.currentEntries.filter((entry) => entry.state && entry.state.existing && typeof entry.size !== 'number').forEach((entry) => {
        fetch(new URL(mediaUrl + encodeURIComponent(entry.state.value), window.location.href), { method: 'HEAD', credentials: 'same-origin' })
            .then((response) => {
                const size = parseInt(response.headers.get('Content-Length') || '', 10);
                if (response.ok && size > 0 && element.currentEntries.some((e) => e.id === entry.id)) {
                    element.updateEntry(entry.id, { size });
                }
            })
            .catch(() => {});
    });
};

const valuesOf = (element) => element.currentEntries
    .map((entry) => entry.state && entry.state.value)
    .filter((value) => typeof value === 'string' && value !== '');

const isPending = (entry) => entry.file instanceof Blob && !(entry.state && entry.state.value);

const storeAll = (element) => {
    element.currentEntries.filter(isPending).forEach((entry) => {
        element.updateEntry(entry.id, { state: { store: true } });
    });
};

/** Resolves when no entry is waiting or uploading anymore; true if all have a server value. */
const whenSettled = (element) => new Promise((resolve) => {
    const check = () => {
        const busy = element.currentEntries.some((entry) => isPending(entry) && !hasError(entry));
        if (!busy) {
            element.removeEventListener('entrieschange', check);
            resolve(!element.currentEntries.some(isPending));
        }
    };
    element.addEventListener('entrieschange', check);
    check();
});

const initInput = (input) => {
    if (input.dataset.filepondInitialized === 'true') {
        return;
    }
    input.dataset.filepondInitialized = 'true';
    define();

    const d = input.dataset;
    const lang = d.filepondLang || document.documentElement.lang || 'de_de';
    const texts = isGerman(lang) ? TEXTS.de : TEXTS.en;
    const maxFiles = parseInt(d.filepondMaxfiles, 10) || 0;
    let layout = LAYOUTS.includes(d.filepondLayout) ? d.filepondLayout : 'grid';
    if (layout === 'circle' && maxFiles !== 1) {
        layout = 'grid';
    }
    const chunkSizeAttr = parseInt(d.filepondChunkSize || '0', 10) || 0;
    const delayed = d.filepondDelayedUpload === 'true';
    const delayedType = d.filepondDelayedType === '2' ? 2 : 1;
    const clientResize = d.filepondClientResize === 'true';
    const maxPixel = parseInt(d.filepondMaxPixel || '2100', 10) || 2100;
    const quality = Math.min(100, Math.max(10, parseInt(d.filepondImageQuality || '90', 10) || 90));
    const mediaUrl = d.filepondMediaUrl || '/media/';

    const element = document.createElement('file-pond');
    element.className = 'fp5 fp5-layout-' + layout;
    element.setAttribute('noattribution', '');
    const locale = {
        ...(isGerman(lang) ? localeDe : localeEn),
        descriptionBrowseDrop: texts.browseDrop,
    };
    element.locale = locale;
    if (maxFiles > 0) {
        element.maxFiles = maxFiles;
    }
    element.maxSize = (parseInt(d.filepondMaxsize || '10', 10) || 10) + 'MB';
    element.FileMimeTypeValidator = {
        accept: toMimeList(d.filepondTypes || 'image/*'),
        // Tile message lists readable names instead of locale keys ("fileMainTypeImage")
        format: (types) => types.map((mime) => typeLabel(mime, locale)).join(', '),
    };
    element.FileExtensionValidator = { accept: [] };
    // The hidden input carries the form value, the element itself submits nothing
    element.ValueCallbackStore = { entryToValue: () => undefined };
    element.ImageBitmapTransform = {
        width: maxPixel,
        height: maxPixel,
        fit: 'contain',
        upscale: false,
        compression: quality / 100,
        shouldTransform: () => clientResize,
    };
    element.RexStore = delayed ? {} : { shouldStore: () => true };

    contexts.set(element, {
        input,
        texts,
        locale,
        dialog: d.filepondSkipMeta === 'true' || !window.FilePondDialog ? null : window.FilePondDialog.create(input),
        skipMeta: d.filepondSkipMeta === 'true',
        chunkEnabled: d.filepondChunkEnabled !== 'false',
        chunkSize: chunkSizeAttr > 1024 ? chunkSizeAttr : (chunkSizeAttr > 0 ? chunkSizeAttr : 5) * 1024 * 1024,
        reloadOnSuccess: d.filepondReloadOnSuccess === 'true',
        redirectUrl: d.filepondRedirectUrl || window.location.href,
    });

    input.type = 'hidden';
    input.insertAdjacentElement('afterend', element);
    input.filepond = element;
    element.entries = existingEntries(input, mediaUrl);
    loadSizes(element, mediaUrl);
    addFileIcons(element);

    // Keep the hidden input in sync (order follows drag sorting)
    const known = new Set(valuesOf(element));
    element.addEventListener('entrieschange', () => {
        addFileIcons(element);
        const values = valuesOf(element);
        const next = maxFiles === 1 ? values.slice(-1).join(',') : values.join(',');
        if (input.value !== next) {
            input.value = next;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }
        values.filter((value) => !known.has(value)).forEach((filename) => {
            input.dispatchEvent(new CustomEvent('filepond:uploaded', { bubbles: true, detail: { filename } }));
            document.dispatchEvent(new CustomEvent('media:changed', { detail: { filename } }));
        });
        known.clear();
        values.forEach((value) => known.add(value));
    });

    if (delayed && delayedType === 1) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'filepond-upload-btn';
        button.textContent = texts.uploadButton;
        button.addEventListener('click', () => storeAll(element));
        const wrap = document.createElement('div');
        wrap.className = 'filepond-upload-button-container';
        wrap.append(button);
        element.insertAdjacentElement('afterend', wrap);
    }

    // Unfinished uploads make the element invalid, which blocks native submit before the submit
    // event. Upload on submit (delayed type 2) therefore hooks the submit button click.
    const form = input.form || element.closest('form');
    if (form && delayed && delayedType === 2) {
        form.addEventListener('click', (event) => {
            const submitter = event.target.closest('button[type="submit"], input[type="submit"], button:not([type])');
            if (!submitter || submitter.form !== form || !element.currentEntries.some(isPending)) {
                return;
            }
            event.preventDefault();
            storeAll(element);
            whenSettled(element).then((ok) => {
                if (ok) {
                    form.requestSubmit(submitter);
                }
            });
        }, true);
    }
};

const init = (root = document) => {
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll('input[data-widget="filepond"]').forEach(initInput);
};

/** Locale text for an entry status code (e.g. VALIDATION_FILE_SIZE_OVERFLOW -> validationFileSizeOverflow). */
const statusText = (element, status) => {
    if (status.values && status.values.error instanceof Error) {
        return status.values.error.message;
    }
    // The element has no locale getter, so the locale is kept in the widget context
    const locale = (contexts.get(element) || {}).locale || {};
    const key = String(status.subcode || status.code || '').toLowerCase().replace(/_([a-z])/g, (m, c) => c.toUpperCase());
    const values = { ...(status.values || {}) };
    // Values may contain locale keys, also in lists ("fileMainTypeImage, PDF")
    const translate = (value) => String(value).split(', ').map((part) => (typeof locale[part] === 'string' ? locale[part] : (TYPE_LABELS[part] || part))).join(', ');
    const fill = (text) => String(text).replace(/\{\{(\w+)\}\}/g, (m, name) => (values[name] === undefined ? '' : translate(values[name])));
    let entry = locale[key];
    if (entry && typeof entry === 'object' && entry.template) {
        Object.entries(entry.variables || {}).forEach(([name, variable]) => {
            const map = variable.map || {};
            values[name] = fill(map[values[variable.context]] || map.else || '');
        });
        entry = entry.template;
    }
    return typeof entry === 'string' ? fill(entry) : (status.code || 'Error');
};

const errorOf = (element, entry) => {
    const status = Object.values(entry.extensionState || {}).map((state) => state && state.status).find((st) => st && st.type === 'error');
    return status ? statusText(element, status) : null;
};

/**
 * Adds files programmatically (e.g. MediaPlace provider). Resolves once every file is uploaded,
 * rejected, failed or cancelled: { filenames, errors: [{ name, message }] }. With { clear: true }
 * the files are removed from the widget afterwards (uploads stay in the media pool).
 */
const addFiles = async (input, files, { clear = false } = {}) => {
    initInput(input);
    const element = input.filepond;
    const before = new Set(element.currentEntries.map((entry) => entry.id));
    element.insertEntries([...files]);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    const ids = element.currentEntries.filter((entry) => !before.has(entry.id)).map((entry) => entry.id);
    if (input.dataset.filepondDelayedUpload === 'true') {
        storeAll(element);
    }
    const added = () => element.currentEntries.filter((entry) => ids.includes(entry.id));
    await new Promise((resolve) => {
        const check = () => {
            if (added().every((entry) => (entry.state && entry.state.value) || hasError(entry))) {
                element.removeEventListener('entrieschange', check);
                resolve();
            }
        };
        element.addEventListener('entrieschange', check);
        check();
    });
    const entries = added();
    const result = {
        filenames: entries.map((entry) => entry.state && entry.state.value).filter(Boolean),
        errors: entries.filter(hasError).map((entry) => ({ name: entry.name, message: errorOf(element, entry) })),
    };
    if (clear && entries.length) {
        // Keep uploaded media: mark as existing so releaseEntry does not delete them
        entries.forEach((entry) => element.updateEntry(entry.id, { state: { existing: true } }));
        element.removeEntries(...entries.map((entry) => entry.id));
    }
    return result;
};

window.FilePondUploader = { init, element: (input) => input.filepond || null, addFiles };

init();
document.addEventListener('filepond:init', () => init());
if (window.jQuery) {
    window.jQuery(document).on('rex:ready', (event, container) => init(container && container[0] ? container[0] : document));
}
