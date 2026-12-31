/**
 * FilePond Uploader: metadata dialog (title, ALT text, copyright, MetaInfo fields, AI suggestion,
 * image editor). Independent of the FilePond version; used by filepond_uploader.js.
 *
 * window.FilePondDialog.create(input) returns per widget input:
 *   ask(file, existing, originalName) -> Promise<{metadata, file}>, rejects with
 *   Error('Metadata input cancelled') on cancel. `file` is the edited image if the user edited it.
 */
(function () {
    'use strict';

    const assetsBase = (document.currentScript && document.currentScript.src)
        ? document.currentScript.src.replace(/[^/?#]*(\?.*)?$/, '')
        : '/assets/addons/filepond_uploader/';

    // One dialog at a time for all widgets on the page
    let metadataDialogQueue = Promise.resolve();

    // MetaInfo fields: loaded once for all widgets, on the first dialog
    let metaInfoFieldsPromise = null;

    // Type of the file shown in the dialog (image fields depend on it)
    let currentFileType = null;

        const translations = {
            de_de: {
                metaTitle: 'Metadaten für',
                titleLabel: 'Titel:',
                titleLangLabel: 'Titel (mehrsprachig):',
                titleInternalHint: '(nur für interne Verwaltung)',
                altLabel: 'Alt-Text:',
                altNotice: 'Alternativtext für Screenreader und SEO',
                decorativeLabel: 'Dekoratives Bild (kein Alt-Text erforderlich)',
                decorativeNotice: 'Nur für Bilder - alt-Text wird nicht benötigt',
                copyrightLabel: 'Copyright:',
                descriptionLabel: 'Beschreibung:',
                fileInfo: 'Datei',
                fileSize: 'Größe',
                saveBtn: 'Speichern',
                cancelBtn: 'Abbrechen',
                chunkStatus: 'Chunk {current} von {total} hochgeladen',
                retry: 'Erneut versuchen',
                resumeUpload: 'Upload fortsetzen',
                uploadButton: 'Dateien hochladen',
                aiSuggestBtn: 'AI-Vorschlag',
                editImage: 'Bild bearbeiten',
                invalidField: 'Bitte zuerst die abgelehnten Dateien entfernen.',
                aiSuggestBusy: 'Erzeuge Vorschlag...',
                aiSuggestError: 'AI-Vorschlag fehlgeschlagen',
                aiSuggestInvalidResponse: 'ungültige Server-Antwort',
                aiSuggestNoImage: 'AI-Vorschlag ist nur für Bilder verfügbar.',
                aiSuggestDecorative: 'Feld ist als dekorativ deaktiviert.',
                aiSuggestSkippedDirect: 'Direkte Generierung ausgelassen für: {langs} (Fallback: {fallback})'
            },
            en_gb: {
                metaTitle: 'Metadata for',
                titleLabel: 'Title:',
                titleLangLabel: 'Title (multilingual):',
                titleInternalHint: '(internal use only)',
                altLabel: 'Alt Text:',
                altNotice: 'Alternative text for screen readers and SEO',
                decorativeLabel: 'Decorative Image (no alt text required)',
                decorativeNotice: 'For images only - alt text not needed',
                copyrightLabel: 'Copyright:',
                descriptionLabel: 'Description:',
                fileInfo: 'File',
                fileSize: 'Size',
                saveBtn: 'Save',
                cancelBtn: 'Cancel',
                chunkStatus: 'Chunk {current} of {total} uploaded',
                retry: 'Retry',
                resumeUpload: 'Resume upload',
                uploadButton: 'Upload files',
                aiSuggestBtn: 'AI Suggest',
                editImage: 'Edit image',
                invalidField: 'Please remove the rejected files first.',
                aiSuggestBusy: 'Generating suggestion...',
                aiSuggestError: 'AI suggestion failed',
                aiSuggestInvalidResponse: 'invalid server response',
                aiSuggestNoImage: 'AI suggestion is only available for images.',
                aiSuggestDecorative: 'Field is disabled as decorative.',
                aiSuggestSkippedDirect: 'Direct generation skipped for: {langs} (fallback: {fallback})'
            }
        };

    // Images edited in the dialog, uploaded instead of the original
    const editedFiles = new WeakMap();

    const basePath = window.location.origin + window.location.pathname;
    const magicIconUrl = assetsBase + 'icons/magic.svg';

        const appendYcomAuthDefaults = (formData) => {
            const auth = document.getElementById('filepond-ycom-auth-type');
            if (!auth) {
                return; // Panel nicht vorhanden – Frontend-Upload, nichts zu tun.
            }
            formData.append('ycom_auth_type', auth.value || '0');
            const groupType = document.getElementById('filepond-ycom-group-type');
            if (groupType) {
                formData.append('ycom_group_type', groupType.value || '0');
            }
            const groups = document.getElementById('filepond-ycom-groups');
            if (groups && groups.options) {
                for (let i = 0; i < groups.options.length; i++) {
                    if (groups.options[i].selected) {
                        formData.append('ycom_groups[]', groups.options[i].value);
                    }
                }
            }
        };
        // Global verfügbar machen, damit auch externe Code-Pfade darauf zugreifen können.
        window.filepondAppendYcomAuthDefaults = appendYcomAuthDefaults;

    const create = (input) => {
        const csrfToken = () => input.dataset.filepondCsrf || (window.rex && window.rex.filepond_csrf) || '';
        const mediaUrl = input.dataset.filepondMediaUrl || '/media/';
        const lang = input.dataset.filepondLang || document.documentElement.lang || 'de_de';
        const t = translations[lang] || (String(lang).toLowerCase().startsWith('de') ? translations.de_de : translations.en_gb);
        const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const aiEnabled = input.dataset.filepondAiEnabled === 'true';
        const aiTargetFieldRaw = (input.dataset.filepondAiTargetField || 'med_alt').trim();
        const aiTargetField = aiTargetFieldRaw !== '' ? aiTargetFieldRaw : 'med_alt';
        const altRequiredByDefault = input.dataset.filepondAltRequired !== 'false';
        const imageEditor = window.FilePondImageEditor && input.dataset.filepondImageEditor !== 'false'
            ? window.FilePondImageEditor
            : null;
        const imageQuality = parseInt(input.dataset.filepondImageQuality || '90', 10) || 90;

            const createFilePreview = (file, container) => {
                // Clear container
                container.innerHTML = '';
                
                // Unterstütze sowohl File als auch Blob Objekte
                // Das Image Transform Plugin kann Blobs zurückgeben
                if (file instanceof File || file instanceof Blob) {
                    const fileName = file.name || '';
                    const fileType = file.type || '';
                    const isVideo = fileType.startsWith('video/') || 
                                  /\.(mp4|webm|ogg|mov|avi|wmv|flv|mkv)$/i.test(fileName);
                    
                    if (fileType.startsWith('image/')) {
                        const img = document.createElement('img');
                        img.alt = '';
                        img.style.maxWidth = '100%';
                        img.style.maxHeight = '300px';
                        img.style.objectFit = 'contain';
                        const objectURL = URL.createObjectURL(file);
                        img.src = objectURL;
                        img.onload = () => URL.revokeObjectURL(objectURL);
                        container.appendChild(img);
                    } else if (isVideo) {
                        const video = document.createElement('video');
                        video.controls = true;
                        video.muted = true;
                        video.preload = 'metadata';
                        video.style.maxWidth = '100%';
                        video.style.maxHeight = '300px';
                        video.style.objectFit = 'contain';
                        video.style.backgroundColor = '#000';
                        video.style.borderRadius = '4px';
                        
                        // Safari hat Probleme mit Blob URLs für Videos
                        // Verwende FileReader als Alternative für Safari
                        if (navigator.userAgent.includes('Safari') && !navigator.userAgent.includes('Chrome')) {
                            const reader = new FileReader();
                            reader.onload = function(e) {
                                video.src = e.target.result;
                            };
                            reader.onerror = function(e) {
                                console.error('FileReader error:', e);
                                createFileIcon(container, 'fa-file-video-o');
                            };
                            reader.readAsDataURL(file);
                        } else {
                            // Standard Blob URL für andere Browser
                            const objectURL = URL.createObjectURL(file);
                            video.src = objectURL;
                            
                            video.onloadedmetadata = () => {
                                URL.revokeObjectURL(objectURL);
                            };
                        }
                        
                        video.onerror = (e) => {
                            console.error('Video loading error:', e);
                            if (video.src.startsWith('blob:')) {
                                URL.revokeObjectURL(video.src);
                            }
                            createFileIcon(container, 'fa-file-video-o');
                        };
                        
                        container.appendChild(video);
                        
                        // Versuche das Video nach kurzer Zeit zu laden falls es nicht automatisch startet
                        setTimeout(() => {
                            if (video.readyState === 0) {
                                video.load();
                            }
                        }, 1000);
                    } else {
                        // Icon für andere Dateitypen basierend auf MIME-Type
                        createFileIconFromMimeType(container, fileType, fileName);
                    }
                } else if (typeof file.source === 'string') {
                    // Bereits hochgeladene Datei
                    const fileName = file.source || file.filename || 'unknown';
                    
                    if (/\.(jpe?g|png|gif|webp|bmp|svg)$/i.test(fileName)) {
                        const img = document.createElement('img');
                        img.alt = '';
                        img.style.maxWidth = '100%';
                        img.style.maxHeight = '300px';
                        img.style.objectFit = 'contain';
                        img.src = mediaUrl + fileName;
                        container.appendChild(img);
                    } else if (/\.(mp4|webm|ogg|mov|avi|wmv|flv|mkv)$/i.test(fileName)) {
                        const video = document.createElement('video');
                        video.controls = true;
                        video.muted = true;
                        video.preload = 'metadata';
                        video.style.maxWidth = '100%';
                        video.style.maxHeight = '300px';
                        video.style.objectFit = 'contain';
                        video.style.backgroundColor = '#000';
                        video.style.borderRadius = '4px';
                        video.crossOrigin = 'anonymous'; // Für CORS falls nötig
                        video.src = mediaUrl + fileName;
                        
                        video.onerror = (e) => {
                            console.error('Uploaded video loading error:', e);
                            createFileIcon(container, 'fa-file-video-o');
                        };
                        
                        container.appendChild(video);
                        
                        // Versuche das Video nach kurzer Zeit zu laden falls es nicht automatisch startet
                        setTimeout(() => {
                            if (video.readyState === 0) {
                                video.load();
                            }
                        }, 1000);
                    } else {
                        // Icon für andere Dateitypen basierend auf Dateiendung
                        createFileIconFromExtension(container, fileName);
                    }
                } else {
                    createFileIcon(container, 'fa-file');
                }
            };


            // Hilfsfunktion für File Icons
            const createFileIcon = (container, iconClass) => {
                // Container leeren, falls schon andere Inhalte drin sind
                container.innerHTML = '';
                
                const icon = document.createElement('div');
                icon.className = 'simple-modal-file-icon';
                // Icon Container
                icon.style.cssText = 'width: 120px; height: 120px; background: var(--modal-color-footer, #f8f9fa); border: 1px solid var(--modal-color-border, #ddd); border-radius: 4px; display: flex; flex-direction: column; align-items: center; justify-content: center; box-shadow: 0 2px 4px rgba(0,0,0,0.1); color: var(--modal-color-text, #666);';
                
                // Icon kleiner skalieren und line-height normalisieren
                icon.innerHTML = `<i class="fa ${iconClass}" style="font-size: 60px; line-height: 1; display: block; text-align: center;"></i>`;
                container.appendChild(icon);
            };

            // Icon basierend auf MIME-Type
            const createFileIconFromMimeType = (container, mimeType, fileName) => {
                let iconClass = 'fa-file';
                
                if (mimeType) {
                    if (mimeType.includes('pdf')) {
                        iconClass = 'fa-file-pdf';
                    } else if (mimeType.includes('excel') || mimeType.includes('spreadsheet') || mimeType.includes('csv')) {
                        iconClass = 'fa-file-excel';
                    } else if (mimeType.includes('word') || mimeType.includes('document')) {
                        iconClass = 'fa-file-word';
                    } else if (mimeType.includes('powerpoint') || mimeType.includes('presentation')) {
                        iconClass = 'fa-file-powerpoint';
                    } else if (mimeType.includes('zip') || mimeType.includes('archive') || mimeType.includes('compressed')) {
                        iconClass = 'fa-file-archive';
                    } else if (mimeType.includes('audio')) {
                        iconClass = 'fa-file-audio';
                    } else if (mimeType.includes('text') || mimeType.includes('plain')) {
                        iconClass = 'fa-file-alt';
                    } else if (mimeType.includes('code') || mimeType.includes('json') || mimeType.includes('javascript')) {
                        iconClass = 'fa-file-code';
                    }
                }
                
                // Fallback auf Dateiendung wenn MIME-Type nicht hilfreich ist
                if (iconClass === 'fa-file' && fileName) {
                    return createFileIconFromExtension(container, fileName);
                }
                
                createFileIcon(container, iconClass);
            };

            // Icon basierend auf Dateiendung
            const createFileIconFromExtension = (container, fileName) => {
                let iconClass = 'fa-file';
                const name = fileName.toLowerCase();
                
                if (name.endsWith('.pdf')) {
                    iconClass = 'fa-file-pdf';
                } else if (name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.csv')) {
                    iconClass = 'fa-file-excel';
                } else if (name.endsWith('.docx') || name.endsWith('.doc')) {
                    iconClass = 'fa-file-word';
                } else if (name.endsWith('.pptx') || name.endsWith('.ppt')) {
                    iconClass = 'fa-file-powerpoint';
                } else if (name.endsWith('.zip') || name.endsWith('.rar') || name.endsWith('.7z') || name.endsWith('.tar') || name.endsWith('.gz')) {
                    iconClass = 'fa-file-archive';
                } else if (name.endsWith('.mp3') || name.endsWith('.wav') || name.endsWith('.ogg') || name.endsWith('.flac')) {
                    iconClass = 'fa-file-audio';
                } else if (name.endsWith('.txt')) {
                    iconClass = 'fa-file-alt';
                } else if (name.endsWith('.json') || name.endsWith('.js') || name.endsWith('.html') || name.endsWith('.css') || name.endsWith('.php')) {
                    iconClass = 'fa-file-code';
                }
                
                createFileIcon(container, iconClass);
            };

            // Create metadata dialog with SimpleModal and MetaInfo integration
            const createMetadataDialog = (file, existingMetadata = null, originalFileName = null) => {
                // Einreihen in die Queue
                const dialogPromise = metadataDialogQueue.then(() => {
                    return new Promise(async (resolve, reject) => {
                        try {
                            // Lade MetaInfo-Felder über API
                            const metaInfoFields = await loadMetaInfoFields();
                            const result = await createEnhancedMetadataDialog(file, existingMetadata, metaInfoFields, originalFileName);
                            resolve(result);
                        } catch (error) {
                            // Wenn der Benutzer abgebrochen hat, Fehler weiterleiten
                            if (error.message === 'Metadata input cancelled') {
                                reject(error);
                                return;
                            }

                            console.error('MetaInfo integration failed:', error);
                            // Fallback auf Standard-Modal entfernt, da für komplexe/mehrsprachige Setups ungeeignet
                            reject(error);
                        }
                    });
                });
                
                // Queue aktualisieren, aber Fehler abfangen damit die Kette nicht bricht
                metadataDialogQueue = dialogPromise.catch(() => {});
                
                return dialogPromise;
            };
            
            // Lädt MetaInfo-Felder über API (geteilter Promise, siehe metaInfoFieldsPromise)
            const loadMetaInfoFields = () => {
                if (!metaInfoFieldsPromise) {
                    metaInfoFieldsPromise = fetch(basePath + '?rex-api-call=filepond_auto_metainfo&action=get_fields&_csrf_token=' + encodeURIComponent(csrfToken()), {
                        method: 'GET',
                        headers: { 'X-Requested-With': 'XMLHttpRequest' }
                    })
                        .then((response) => response.json())
                        .then((data) => {
                            if (!data.success) {
                                throw new Error(data.error || 'Fehler beim Laden der MetaInfo-Felder');
                            }
                            return data.fields;
                        })
                        .catch((err) => {
                            // Fehlschlag nicht cachen, naechster Dialog versucht es erneut
                            metaInfoFieldsPromise = null;
                            throw err;
                        });
                }
                return metaInfoFieldsPromise;
            };
            
            // Metainfo-Checkbox „Dekoratives Bild“ (z. B. von MediaPlace): gemeinsame Quelle für „dekorativ“
            const DECORATIVE_FIELD = 'med_alt_decorative';
            let dialogFieldNames = [];
            const isCheckedValue = (value) => {
                if (value === true) return true;
                const v = String(value ?? '').replace(/^\|+|\|+$/g, '').trim().toLowerCase();
                return v !== '' && !['0', 'false', 'off', 'no'].includes(v);
            };
            // Checkbox „Dekoratives Bild“ am Alt-Feld: wenn Alt-Text Pflicht ist oder das Metainfo-Feld existiert
            const showDecorativeCheckbox = (isImage) => isImage && (altRequiredByDefault || dialogFieldNames.includes(DECORATIVE_FIELD));
            // Pflichtfeld nach denselben Regeln wie in validateEnhancedMetadata(), damit der
            // Dialog kennzeichnet, woran „Speichern“ scheitern kann (auch Felder aus
            // „required_metadata_fields“, z. B. med_copyright)
            const isDialogFieldRequired = (field, isImage, widget) => {
                if (field.name === 'med_title_lang') return true;
                if (field.name === 'title') return widget?.getAttribute('data-filepond-title-required') === 'true';
                if (field.name === 'med_alt') return Boolean(isImage && altRequiredByDefault);
                return Boolean(field.required);
            };
            const requiredMarker = (required) => required ? ' <span class="simple-modal-required" aria-hidden="true">*</span>' : '';
            const decorativeCheckboxHTML = (existingMetadata, modalId) => {
                const checkboxId = `decorative_global_${esc(modalId || 'dialog')}`;
                const checked = isCheckedValue(existingMetadata?.[DECORATIVE_FIELD]) ? ' checked' : '';
                let html = `<div class="decorative-checkbox-group">`;
                html += `<label for="${checkboxId}" class="simple-modal-checkbox-label">`;
                html += `<input type="checkbox" id="${checkboxId}" class="decorative-checkbox-global"${checked}> `;
                html += esc(t.decorativeLabel);
                html += `</label>`;
                html += `</div>`;
                return html;
            };

            // Erweiterte MetaInfo-Dialog
            const createEnhancedMetadataDialog = (file, existingMetadata, fields, originalFileName = null) => {
                dialogFieldNames = (fields || []).map(f => f.name);
                return new Promise((resolve, reject) => {
                    // Generiere eindeutige Modal-ID für diese Instanz
                    const modalId = 'modal_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
                    
                    // Aktuellen Dateityp für die Feldlogik setzen
                    currentFileType = file.type || (file.file ? file.file.type : null);
                    
                    const form = document.createElement('div');
                    form.className = 'simple-modal-grid';

                    // Preview Container (verwendet neue Preview-Funktion)
                    const previewCol = document.createElement('div');
                    previewCol.className = 'simple-modal-col-4';
                    const previewContainer = document.createElement('div');
                    previewContainer.className = 'simple-modal-preview';
                    
                    // Verwende die neue wiederverwendbare Preview-Funktion
                    createFilePreview(editedFiles.get(file) || file, previewContainer);
                    
                    previewCol.appendChild(previewContainer);

                    if (imageEditor && imageEditor.isEditable(file)) {
                        const editButton = document.createElement('button');
                        editButton.type = 'button';
                        editButton.className = 'btn btn-default btn-sm simple-modal-edit-image';
                        editButton.innerHTML = '<i class="fa fa-crop" aria-hidden="true"></i> ';
                        editButton.appendChild(document.createTextNode(t.editImage));
                        editButton.addEventListener('click', async () => {
                            const previous = editedFiles.get(file);
                            const edited = await imageEditor.edit(file, {
                                lang,
                                quality: imageQuality,
                                filename: originalFileName || file.name,
                                initial: previous ? previous.fpEditorState : null
                            });
                            if (edited) {
                                editedFiles.set(file, edited);
                                createFilePreview(edited, previewContainer);
                            }
                        });
                        previewCol.appendChild(editButton);
                    }

                    // Form Container mit MetaInfo-Feldern
                    const formCol = document.createElement('div');
                    formCol.className = 'simple-modal-col-8';
                    
                    let formHTML = '';
                    
                    // Sortiere Felder: title, med_title_lang, med_alt, med_copyright, rest
                    const sortedFields = sortMetaInfoFields(fields);
                    
                    for (const field of sortedFields) {
                        formHTML += createFieldHTML(field, existingMetadata, input, modalId);
                    }
                    
                    formCol.innerHTML = formHTML;
                    
                    form.appendChild(previewCol);
                    form.appendChild(formCol);

                    const modal = new SimpleModal();
                    
                    // Setup nach DOM-Einfügung
                    setTimeout(() => {
                        setupEnhancedFieldEvents(form, fields, file, originalFileName);
                    }, 100);

                    // Blob-safe Dateiname für Dialog-Titel
                    const dialogFileName = originalFileName || file.filename || file.name || 'upload';
                    
                    modal.show({
                        title: `${t.metaTitle} ${dialogFileName}`,
                        content: form,
                        buttons: [
                            {
                                text: t.cancelBtn,
                                closeModal: true,
                                handler: () => reject(new Error('Metadata input cancelled'))
                            },
                            {
                            text: t.saveBtn,
                            primary: true,
                            handler: () => {
                                const metadata = collectEnhancedFormData(form, fields);
                                if (validateEnhancedMetadata(metadata, fields, form, input)) {
                                    // Erweiterte Metadaten - sende an unsere API
                                    saveEnhancedMetadata(file, metadata, modal, resolve, reject);
                                }
                            }
                        }
                        ]
                    });
                });
            };
            
            // MetaInfo-Integration Hilfsfunktionen
            
            // Sortiert Felder in gewünschter Reihenfolge
            const sortMetaInfoFields = (fields) => {
                const order = ['title', 'med_title_lang', 'med_alt', 'med_copyright', 'med_description'];
                const sorted = [];
                
                for (const fieldName of order) {
                    const field = fields.find(f => f.name === fieldName);
                    if (field) sorted.push(field);
                }
                
                for (const field of fields) {
                    if (!order.includes(field.name)) sorted.push(field);
                }
                
                return sorted;
            };
            
            const getFieldTranslation = (fieldName) => ({
                title: t.titleLabel,
                med_title_lang: t.titleLangLabel,
                med_alt: t.altLabel,
                med_copyright: t.copyrightLabel,
                med_description: t.descriptionLabel
            })[fieldName] || null;

            const getAiMagicButtonMarkup = (fieldName, isImage) => {
                if (!aiEnabled || fieldName !== aiTargetField || !isImage) {
                    return '';
                }

                return `<button type="button" class="btn btn-default btn-xs filepond-ai-magic-btn" data-ai-target="${esc(fieldName)}" style="margin-left:8px;"><img src="${magicIconUrl}" class="filepond-magic-icon" alt="" aria-hidden="true"> ${esc(t.aiSuggestBtn)}</button><span class="help-text" data-ai-status-for="${esc(fieldName)}" style="margin-left:8px;"></span>`;
            };
            
            // Erstellt HTML für ein MetaInfo-Feld
            const createFieldHTML = (field, existingMetadata, currentInput, modalId = '') => {
                const fieldName = esc(field.name);
                const fieldId = `field_${fieldName}`;
                const uniqueFieldId = modalId ? `${fieldName}_${modalId}` : fieldName;
                const isImage = currentFileType && currentFileType.startsWith('image/');
                let html = '';
                
                // Widget-Referenz für data-Attribute (verwende das übergebene Element)
                const widget = currentInput;
                
                // ALT-Felder nur bei Bildern anzeigen
                if (field.name === 'med_alt' && !isImage) {
                    return '';
                }

                // „Dekoratives Bild“ nur bei Bildern; mit Alt-Feld zusammen als Schalter am Alt-Feld
                if (field.name === DECORATIVE_FIELD && (!isImage || dialogFieldNames.includes('med_alt'))) {
                    return '';
                }

                // Metainfo-Checkbox (gespeichert wie im Medienpool: "|1|" oder leer)
                if (field.type === 'checkbox') {
                    const checked = isCheckedValue(existingMetadata?.[field.name]) ? ' checked' : '';
                    const label = esc(getFieldTranslation(field.name) || (field.name === DECORATIVE_FIELD ? t.decorativeLabel : field.label));
                    html += `<div class="simple-modal-form-group" data-field-group="${fieldName}">`;
                    html += `<label for="${fieldId}_${esc(modalId || 'dialog')}" class="simple-modal-checkbox-label">`;
                    html += `<input type="checkbox" id="${fieldId}_${esc(modalId || 'dialog')}" data-field="${fieldName}" data-checkbox="true"${checked}> ${label}`;
                    html += `</label>`;
                    html += `</div>`;
                    return html;
                }
                
                // Übersetztes Label verwenden
                const translatedLabel = esc(getFieldTranslation(field.name) || field.label);
                const fieldRequired = isDialogFieldRequired(field, isImage, widget);

                if (field.multilingual && field.languages && field.languages.length > 0) {
                    // Mehrsprachiges Feld mit Tabs
                    
                    html += `<div class="simple-modal-form-group" data-field="${fieldName}">`;
                    html += `<label class="simple-modal-label">`;
                    html += `<i class="fa fa-globe"></i> ${translatedLabel}${requiredMarker(fieldRequired)}`;
                    html += `</label>`;
                    html += `<div style="margin-bottom:6px;">${getAiMagicButtonMarkup(field.name, isImage)}</div>`;
                    
                    
                    // Tabs Container
                    html += `<div class="fp-tabs-container" style="border: 1px solid var(--modal-color-border, #ccc); border-radius: 4px; margin-top: 5px;">`;
                    
                    // Tabs Navigation
                    html += `<div class="fp-tabs-nav" style="display: flex; border-bottom: 1px solid var(--modal-color-border, #ccc); background: var(--modal-color-footer, rgba(0,0,0,0.05));">`;
                    
                    field.languages.forEach((lang, index) => {
                        const langCode = esc(lang.code);
                        const isActive = index === 0 ? 'active' : '';
                        // Inline styles für Buttons mit CSS Variables
                        const activeStyle = index === 0 ? 
                            'font-weight: bold; background: var(--modal-color-bg, #fff); border-bottom: 2px solid #4b9ad9; color: var(--modal-color-text, inherit); opacity: 1;' : 
                            'opacity: 0.7; border-bottom: 2px solid transparent; color: var(--modal-color-text, inherit);';
                        
                        html += `<button type="button" class="fp-tab-btn ${isActive}" data-group="${uniqueFieldId}" data-lang="${langCode}" style="border: none; background: transparent; padding: 8px 12px; cursor: pointer; font-size: 12px; margin-bottom: -1px; ${activeStyle}">`;
                        html += esc(lang.code.toUpperCase());
                        html += `</button>`;
                    });
                    
                    html += `</div>`; // .fp-tabs-nav
                    
                    // Tabs Content
                    html += `<div class="fp-tabs-content" style="padding: 10px;">`;
                    
                    for (const lang of field.languages) {
                        const displayStyle = field.languages.indexOf(lang) === 0 ? 'block' : 'none';
                        const langValue = esc(existingMetadata?.[field.name]?.[lang.code] || '');
                        const langCode = esc(lang.code);
                        
                        html += `<div class="fp-tab-pane" id="tab_${uniqueFieldId}_${langCode}" style="display: ${displayStyle};">`;
                        
                        const langRequired = fieldRequired ? 'required' : '';
                        const langDisabled = (field.name === 'med_alt' && showDecorativeCheckbox(isImage)) ? 'data-decorative-target="true"' : '';
                        
                        if (field.type === 'textarea') {
                            html += `<textarea class="simple-modal-input" name="${fieldName}[${langCode}]" `;
                            html += `data-field="${fieldName}" data-lang="${langCode}" rows="3" ${langRequired} ${langDisabled}>${langValue}</textarea>`;
                        } else {
                            html += `<input type="text" class="simple-modal-input" name="${fieldName}[${langCode}]" `;
                            html += `data-field="${fieldName}" data-lang="${langCode}" value="${langValue}" ${langRequired} ${langDisabled}>`;
                        }
                        html += `</div>`;
                    }
                    
                    html += `</div>`; // .fp-tabs-content
                    html += `</div>`; // .fp-tabs-container

                    // Dekorative Checkbox unter dem Alt-Feld
                    if (field.name === 'med_alt' && showDecorativeCheckbox(isImage)) {
                        html += decorativeCheckboxHTML(existingMetadata, modalId);
                    }
                    html += `</div>`; // .simple-modal-form-group

                } else {
                    // Standard-Feld
                    html += `<div class="simple-modal-form-group" data-field="${fieldName}">`;
                    html += `<label for="${fieldId}" class="simple-modal-label">${translatedLabel}${requiredMarker(fieldRequired)}`;
                    
                    if (field.name === 'title') {
                        html += ` <small class="text-muted">${esc(t.titleInternalHint)}</small>`;
                    }
                    
                    html += `</label>`;
                    html += `<div style="margin-bottom:6px;">${getAiMagicButtonMarkup(field.name, isImage)}</div>`;
                    
                    const fieldValue = esc(existingMetadata?.[field.name] || '');
                    
                    const isRequired = fieldRequired ? 'required' : '';
                    
                    const isDisabled = (field.name === 'med_alt' && showDecorativeCheckbox(isImage)) ? 'data-decorative-target="true"' : '';
                    
                    if (field.type === 'textarea') {
                        html += `<textarea id="${fieldId}" name="${fieldName}" class="simple-modal-input" `;
                        html += `data-field="${fieldName}" rows="3" ${isRequired} ${isDisabled}>${fieldValue}</textarea>`;
                    } else {
                        html += `<input type="text" id="${fieldId}" name="${fieldName}" class="simple-modal-input" `;
                        html += `data-field="${fieldName}" value="${fieldValue}" ${isRequired} ${isDisabled}>`;
                    }

                    // Dekorative Checkbox unter dem einsprachigen Alt-Feld
                    if (field.name === 'med_alt' && showDecorativeCheckbox(isImage)) {
                        html += decorativeCheckboxHTML(existingMetadata, modalId);
                    }

                    html += `</div>`;
                }
                
                return html;
            };
            
            // Setup Events für erweiterte Felder
            const setupEnhancedFieldEvents = (form, fields, file, originalFileName = null) => {
                // Auto-Titel-Generierung
                const titleField = form.querySelector('[data-field="title"]');
                if (titleField && !titleField.value) {
                    const filename = originalFileName || file.name || file.filename || '';
                    const nameWithoutExt = filename.replace(/\.[^/.]+$/, '');
                    titleField.value = nameWithoutExt;
                }
                

                // Tab-Switching Logic (Framework-unabhängig)
                form.querySelectorAll('.fp-tab-btn').forEach(button => {
                    button.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        
                        const group = button.getAttribute('data-group');
                        const lang = button.getAttribute('data-lang');
                        
                        // Active State
                        const tabsNav = button.closest('.fp-tabs-nav');
                        tabsNav.querySelectorAll('.fp-tab-btn').forEach(btn => {
                            btn.classList.remove('active');
                            // Reset styles for non-active
                            btn.style.fontWeight = 'normal';
                            btn.style.background = 'transparent';
                            btn.style.borderBottomColor = 'transparent';
                            btn.style.opacity = '0.7';
                        });
                        
                        button.classList.add('active');
                        // Set styles for active
                        button.style.fontWeight = 'bold';
                        button.style.background = 'var(--modal-color-bg, #fff)';
                        button.style.borderBottomColor = '#4b9ad9';
                        button.style.opacity = '1';
                        
                        // Switch Content
                        const tabsContainer = button.closest('.fp-tabs-container');
                        tabsContainer.querySelectorAll('.fp-tab-pane').forEach(pane => {
                            pane.style.display = 'none';
                        });
                        
                        const activePane = tabsContainer.querySelector(`#tab_${group}_${lang}`);
                        if (activePane) {
                            activePane.style.display = 'block';
                        }
                    });
                });

                
                // Globale dekorative Bild-Checkbox für ALT-Felder
                const globalDecorativeCheckbox = form.querySelector('.decorative-checkbox-global');
                if (globalDecorativeCheckbox) {
                    const applyDecorative = (isChecked) => {
                        // Alle ALT-Felder (mehrsprachig und einsprachig) finden und entsprechend aktivieren/deaktivieren
                        form.querySelectorAll('[data-field="med_alt"]').forEach(field => {
                            if (isChecked) {
                                field.disabled = true;
                                field.value = '';
                                field.removeAttribute('required');
                            } else {
                                field.disabled = false;
                                if (altRequiredByDefault) {
                                    field.setAttribute('required', 'required');
                                }
                            }
                        });
                    };
                    globalDecorativeCheckbox.addEventListener('change', function() {
                        applyDecorative(this.checked);
                    });
                    if (globalDecorativeCheckbox.checked) {
                        applyDecorative(true);
                    }
                }

                // AI-Zauberbutton für das konfigurierte Zielfeld
                form.querySelectorAll('.filepond-ai-magic-btn').forEach(button => {
                    button.addEventListener('click', async function() {
                        const targetField = this.getAttribute('data-ai-target');
                        const statusNode = form.querySelector(`[data-ai-status-for="${targetField}"]`);

                        const fileBlob = (file instanceof File || file instanceof Blob)
                            ? file
                            : (file && file.file instanceof File ? file.file : null);

                        if (!fileBlob) {
                            if (statusNode) {
                                statusNode.textContent = t.aiSuggestNoImage;
                            }
                            return;
                        }

                        const targetInputs = form.querySelectorAll(`[data-field="${targetField}"]`);
                        if (targetInputs.length === 0) {
                            if (statusNode) {
                                statusNode.textContent = t.aiSuggestError;
                            }
                            return;
                        }

                        const writableInputs = Array.from(targetInputs).filter((inputEl) => !inputEl.disabled);
                        if (writableInputs.length === 0) {
                            if (statusNode) {
                                statusNode.textContent = t.aiSuggestDecorative;
                            }
                            return;
                        }

                        // Mehrsprachiges Feld? Dann pro Sprache generieren (nur leere Felder).
                        const isMultilingual = writableInputs.some((inputEl) => !!inputEl.getAttribute('data-lang'))
                            && writableInputs.length > 1;

                        const originalButtonHtml = this.innerHTML;
                        this.disabled = true;
                        this.innerHTML = `<img src="${magicIconUrl}" class="filepond-magic-icon filepond-magic-icon--spin" alt="" aria-hidden="true"> ${t.aiSuggestBusy}`;
                        if (statusNode) {
                            statusNode.textContent = '';
                        }

                        // Originalname fuer {filename} im Prompt (Blob nach Image-Transform hat keinen Namen).
                        const sourceFileName = originalFileName || fileBlob.name || '';

                        const requestAiSuggestion = async (languageCode, regenerate = false) => {
                            const requestData = new FormData();
                            requestData.append('file', fileBlob, fileBlob.name || 'upload-file');
                            requestData.append('file_name', sourceFileName);
                            requestData.append('regenerate', regenerate ? '1' : '0');
                            requestData.append('language', languageCode);
                            requestData.append('rex-api-call', 'filepond_ai_generate');
                            requestData.append('_csrf_token', csrfToken());

                            const response = await fetch(basePath, {
                                method: 'POST',
                                body: requestData,
                                headers: {
                                    'X-Requested-With': 'XMLHttpRequest'
                                }
                            });

                            let data = null;
                            try {
                                data = await response.json();
                            } catch (jsonError) {
                                throw new Error(`${t.aiSuggestError} (${t.aiSuggestInvalidResponse})`);
                            }

                            if (!response.ok || !data.success || !data.alt_text) {
                                throw new Error(data.error || t.aiSuggestError);
                            }

                            const suggestion = String(data.alt_text).trim();
                            if ('' === suggestion) {
                                throw new Error(t.aiSuggestError);
                            }
                            return suggestion;
                        };

                        const requestAiSuggestions = async (languageCodes, regenerate = false) => {
                            const requestData = new FormData();
                            requestData.append('file', fileBlob, fileBlob.name || 'upload-file');
                            requestData.append('file_name', sourceFileName);
                            requestData.append('regenerate', regenerate ? '1' : '0');
                            languageCodes.forEach((code) => {
                                requestData.append('languages[]', code);
                            });
                            requestData.append('rex-api-call', 'filepond_ai_generate');
                            requestData.append('_csrf_token', csrfToken());

                            const response = await fetch(basePath, {
                                method: 'POST',
                                body: requestData,
                                headers: {
                                    'X-Requested-With': 'XMLHttpRequest'
                                }
                            });

                            let data = null;
                            try {
                                data = await response.json();
                            } catch (jsonError) {
                                throw new Error(`${t.aiSuggestError} (${t.aiSuggestInvalidResponse})`);
                            }

                            if (!response.ok || !data.success || !data.alt_texts || typeof data.alt_texts !== 'object') {
                                throw new Error(data.error || t.aiSuggestError);
                            }

                            const skippedLanguages = Array.isArray(data.blocked_languages_used)
                                ? data.blocked_languages_used.filter((code) => typeof code === 'string').map((code) => code.toLowerCase().slice(0, 2))
                                : [];
                            const fallbackLanguage = typeof data.fallback_language === 'string' && data.fallback_language.trim() !== ''
                                ? data.fallback_language.toLowerCase().slice(0, 2)
                                : 'en';

                            return {
                                altTexts: data.alt_texts,
                                skippedLanguages,
                                fallbackLanguage,
                            };
                        };

                        try {
                            if (isMultilingual) {
                                // Ein Vision-Call fuer alle benoetigten Sprachen, fehlende Werte optional einzeln nachziehen.
                                let successCount = 0;
                                let lastError = null;

                                // Erster Klick fuellt nur leere Sprachfelder; sind alle befuellt,
                                // erzeugt ein weiterer Klick alle Sprachen neu.
                                const regenerate = writableInputs.every((inputEl) => (inputEl.value || '').toString().trim() !== '');
                                const targetByLanguage = {};
                                writableInputs.forEach((inputEl) => {
                                    const currentVal = (inputEl.value || '').toString().trim();
                                    if (currentVal !== '' && !regenerate) {
                                        return;
                                    }

                                    const langAttr = inputEl.getAttribute('data-lang') || 'de';
                                    const languageCode = langAttr.split('_')[0] || 'de';

                                    if (!targetByLanguage[languageCode]) {
                                        targetByLanguage[languageCode] = [];
                                    }
                                    targetByLanguage[languageCode].push(inputEl);
                                });

                                const languageCodes = Object.keys(targetByLanguage);

                                if (languageCodes.length === 0) {
                                    if (statusNode) {
                                        statusNode.textContent = 'OK';
                                        setTimeout(() => {
                                            statusNode.textContent = '';
                                        }, 1800);
                                    }
                                    return;
                                }

                                let batchSuggestions = {};
                                let skippedLanguages = [];
                                let fallbackLanguage = 'en';
                                try {
                                    const batchResult = await requestAiSuggestions(languageCodes, regenerate);
                                    batchSuggestions = batchResult.altTexts || {};
                                    skippedLanguages = batchResult.skippedLanguages || [];
                                    fallbackLanguage = batchResult.fallbackLanguage || 'en';
                                } catch (batchError) {
                                    lastError = batchError;
                                }

                                for (const languageCode of languageCodes) {
                                    let suggestion = '';
                                    const batchValue = batchSuggestions && typeof batchSuggestions[languageCode] === 'string'
                                        ? batchSuggestions[languageCode].trim()
                                        : '';

                                    if (batchValue !== '') {
                                        suggestion = batchValue;
                                    } else {
                                        try {
                                            suggestion = await requestAiSuggestion(languageCode, regenerate);
                                        } catch (err) {
                                            lastError = err;
                                        }
                                    }

                                    if (suggestion !== '') {
                                        targetByLanguage[languageCode].forEach((inputEl) => {
                                            inputEl.value = suggestion;
                                            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                                            inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                                        });
                                        successCount++;
                                    }
                                }

                                if (successCount === 0 && lastError) {
                                    throw lastError;
                                }

                                if (statusNode) {
                                    if (skippedLanguages.length > 0) {
                                        statusNode.textContent = t.aiSuggestSkippedDirect
                                            .replace('{langs}', skippedLanguages.join(', '))
                                            .replace('{fallback}', fallbackLanguage);
                                    } else {
                                        statusNode.textContent = 'OK';
                                        setTimeout(() => {
                                            statusNode.textContent = '';
                                        }, 1800);
                                    }
                                }
                            } else {
                                // Einsprachig: aktuelles sichtbares Feld bevorzugen
                                let targetInput = null;
                                writableInputs.forEach((candidate) => {
                                    if (targetInput) {
                                        return;
                                    }
                                    const pane = candidate.closest('.fp-tab-pane');
                                    if (!pane || window.getComputedStyle(pane).display !== 'none') {
                                        targetInput = candidate;
                                    }
                                });
                                if (!targetInput) {
                                    targetInput = writableInputs[0];
                                }

                                const languageValue = targetInput.getAttribute('data-lang') || 'de';
                                const languageCode = languageValue.split('_')[0] || 'de';

                                const suggestion = await requestAiSuggestion(languageCode, (targetInput.value || '').toString().trim() !== '');

                                const destinationInputs = writableInputs.filter((inputEl) => {
                                    const langAttr = inputEl.getAttribute('data-lang');
                                    return !langAttr || langAttr === languageValue;
                                });
                                const finalInputs = destinationInputs.length > 0 ? destinationInputs : writableInputs;

                                finalInputs.forEach((inputEl) => {
                                    inputEl.value = suggestion;
                                    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                                    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                                });

                                if (statusNode) {
                                    statusNode.textContent = 'OK';
                                    setTimeout(() => {
                                        statusNode.textContent = '';
                                    }, 1800);
                                }
                            }
                        } catch (error) {
                            if (statusNode) {
                                statusNode.textContent = error.message || t.aiSuggestError;
                            }
                        } finally {
                            this.disabled = false;
                            this.innerHTML = originalButtonHtml;
                        }
                    });
                });
                
                // Alte individuelle Checkbox-Handler entfernt - nutze nur noch globale Checkbox
            };
            
            // Sammelt Daten aus erweitertem Formular
            const collectEnhancedFormData = (form, fields) => {
                const metadata = {};
                const inputs = form.querySelectorAll('input, textarea');
                
                inputs.forEach(input => {
                    const fieldName = input.getAttribute('data-field');
                    const langCode = input.getAttribute('data-lang');
                    
                    if (fieldName && input.dataset.checkbox === 'true') {
                        metadata[fieldName] = input.checked ? '|1|' : '';
                        return;
                    }

                    if (fieldName) {
                        if (langCode) {
                            // Mehrsprachiges Feld
                            if (!metadata[fieldName]) metadata[fieldName] = {};
                            metadata[fieldName][langCode] = input.value;
                        } else {
                            // Standard-Feld
                            metadata[fieldName] = input.value;
                        }
                    }
                });

                // Schalter „Dekoratives Bild“ am Alt-Feld
                const decorativeSwitch = form.querySelector('.decorative-checkbox-global');
                if (decorativeSwitch) {
                    metadata.decorative = decorativeSwitch.checked;
                    if (dialogFieldNames.includes(DECORATIVE_FIELD)) {
                        metadata[DECORATIVE_FIELD] = decorativeSwitch.checked ? '|1|' : '';
                    }
                }

                return metadata;
            };
            
            // Validiert erweiterte Metadaten
            const validateEnhancedMetadata = (metadata, fields, form, currentInput) => {
                let isValid = true;
                let firstInvalidField = null;
                
                // Alle vorherigen Fehlermeldungen entfernen
                form.querySelectorAll('.field-error, .field-error-message').forEach(el => el.remove());
                form.querySelectorAll('.simple-modal-input').forEach(el => {
                    el.classList.remove('error');
                    el.style.borderColor = '';
                });
                
                for (const field of fields) {
                    if (field.type === 'checkbox') {
                        continue;
                    }
                    let isFieldRequired = field.required;
                    
                    // ALT-Felder sind bei Bildern optional/required je nach Konfiguration
                    if (field.name === 'med_alt') {
                        const isImage = currentFileType && currentFileType.startsWith('image/');
                        if (!isImage) continue; // ALT-Feld nicht erforderlich bei Nicht-Bildern

                        if (!altRequiredByDefault) {
                            continue;
                        }

                        isFieldRequired = true; // ALT ist bei Bildern nur bei aktivierter Pflicht erforderlich
                        
                        // Prüfen ob die globale dekorative Checkbox aktiviert ist
                        const globalDecorativeCheckbox = form.querySelector('.decorative-checkbox-global');
                        let hasDecorativeOverride = false;
                        
                        if (globalDecorativeCheckbox && globalDecorativeCheckbox.checked) {
                            hasDecorativeOverride = true;
                        }
                        
                        if (hasDecorativeOverride) {
                            continue; // ALT-Feld nicht erforderlich wenn dekorativ markiert
                        }
                    }
                    
                    // med_title_lang ist standardmäßig Pflicht (kann per Attribut überschrieben werden)
                    if (field.name === 'med_title_lang') {
                        // Mehrsprachige Titel-Felder sind immer required
                        isFieldRequired = true;
                    }
                    
                    // Einfaches title Feld - basierend auf data-Attribut
                    if (field.name === 'title') {
                        const titleRequiredAttr = currentInput?.getAttribute('data-filepond-title-required');
                        isFieldRequired = titleRequiredAttr === 'true';
                    }
                    
                    // Validierung für required Felder (inkl. ALT bei Bildern)
                    if (isFieldRequired) {
                        let fieldIsValid = true;
                        
                        if (field.multilingual && field.languages) {
                            // Mehrsprachige Felder: mindestens eine Sprache muss ausgefüllt sein
                            let hasAnyValue = false;
                            let requiredLanguages = [...field.languages]; // Kopie für Manipulation
                            
                            // Bei ALT-Feldern: Sprachen mit dekorativen Checkboxen ausschließen
                            if (field.name === 'med_alt') {
                                requiredLanguages = field.languages.filter(lang => {
                                    const decorativeCheckbox = form.querySelector(`.decorative-checkbox[data-lang="${lang.code}"]`);
                                    const isDecorative = decorativeCheckbox && decorativeCheckbox.checked;
                                    return !isDecorative;
                                });
                                
                                // Wenn alle Sprachen als dekorativ markiert sind, ist das Feld gültig
                                if (requiredLanguages.length === 0) {
                                    hasAnyValue = true;
                                }
                            }
                            
                            // Prüfe nur die erforderlichen Sprachen
                            for (const lang of requiredLanguages) {
                                const value = metadata[field.name]?.[lang.code];
                                if (value && value.toString().trim() !== '') {
                                    hasAnyValue = true;
                                    break;
                                }
                            }
                            
                            if (!hasAnyValue && requiredLanguages.length > 0) {
                                fieldIsValid = false;
                                // Erste erforderliche Sprache als Fehlerfeld markieren
                                const firstLangInput = form.querySelector(`[data-field="${field.name}"][data-lang="${requiredLanguages[0].code}"]`);
                                if (firstLangInput && !firstInvalidField) {
                                    firstInvalidField = firstLangInput;
                                }
                                markFieldAsError(form, field.name, requiredLanguages[0].code);
                            }
                        } else {
                            // Einsprachige Felder
                            const value = metadata[field.name];
                            if (!value || value.toString().trim() === '') {
                                fieldIsValid = false;
                                const input = form.querySelector(`[data-field="${field.name}"]:not([data-lang])`);
                                if (input && !firstInvalidField) {
                                    firstInvalidField = input;
                                }
                                markFieldAsError(form, field.name);
                            }
                        }
                        
                        if (!fieldIsValid) {
                            isValid = false;
                        }
                    }
                }
                
                // Erstes ungültiges Feld fokussieren
                if (!isValid && firstInvalidField) {
                    firstInvalidField.focus();
                    firstInvalidField.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
                
                return isValid;
            };
            
            // Hilfsfunktion zum Markieren von Feldern als fehlerhaft
            const markFieldAsError = (form, fieldName, langCode = null) => {
                const selector = langCode 
                    ? `[data-field="${fieldName}"][data-lang="${langCode}"]`
                    : `[data-field="${fieldName}"]:not([data-lang])`;
                
                const input = form.querySelector(selector);
                if (input) {
                    input.classList.add('error');
                    input.style.borderColor = '#dc3545';
                    
                    // Fehlermeldung hinzufügen wenn noch nicht vorhanden
                    const fieldGroup = input.closest('.simple-modal-form-group');
                    if (fieldGroup && !fieldGroup.querySelector('.field-error-message')) {
                        const errorMsg = document.createElement('div');
                        errorMsg.className = 'field-error-message';
                        errorMsg.style.color = '#dc3545';
                        errorMsg.style.fontSize = '12px';
                        errorMsg.style.marginTop = '4px';
                        errorMsg.textContent = 'Dieses Feld ist erforderlich';
                        fieldGroup.appendChild(errorMsg);
                    }
                }
            };
            
            // Speichert erweiterte Metadaten über unsere API
            const saveEnhancedMetadata = async (file, metadata, modal, resolve, reject) => {
                try {
                    file.metaInfo = metadata;
                    modal.close();
                    resolve(metadata);
                } catch (error) {
                    console.error('Fehler beim Speichern der erweiterten Metadaten:', error);
                    alert('Fehler beim Speichern: ' + error.message);
                }
            };

        return {
            t,
            lang,
            ask(file, existing = null, originalName = null) {
                return createMetadataDialog(file, existing, originalName || file.name)
                    .then((metadata) => ({ metadata, file: editedFiles.get(file) || file }));
            }
        };
    };

    window.FilePondDialog = { create, translations, appendYcomAuthDefaults };
})();
