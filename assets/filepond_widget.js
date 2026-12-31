(function() {
    // Asset-Basis aus der eigenen Script-URL (funktioniert auch mit Unterverzeichnis-Installationen)
    const assetsBase = (document.currentScript && document.currentScript.src)
        ? document.currentScript.src.replace(/[^/?#]*(\?.*)?$/, '')
        : '/assets/addons/filepond_uploader/';

    // Tracking für bereits initialisierte Elemente (WeakSet: entfernte Knoten werden freigegeben)
    const initializedElements = new WeakSet();
    
    // Globale Variable für den aktuellen Dateityp
    let currentFileType = null;
    
    // Queue für Metadaten-Dialoge
    let metadataDialogQueue = Promise.resolve();

    // MetaInfo-Felder: erst beim ersten Metadaten-Dialog laden, einmal fuer alle
    // Widget-Instanzen der Seite (frueher Prefetch pro Instanz auf jeder Seite).
    let metaInfoFieldsPromise = null;

    const initFilePond = () => {

        // Translations
        const translations = {
            de_de: {
                // FilePond-eigene Texte (aus filepond/locale/de-de.js)
                filepondLabels: {
                    labelFileWaitingForSize: 'Dateigröße berechnen',
                    labelFileSizeNotAvailable: 'Dateigröße nicht verfügbar',
                    labelFileLoading: 'Laden',
                    labelFileLoadError: 'Fehler beim Laden',
                    labelFileProcessing: 'Upload läuft',
                    labelFileProcessingComplete: 'Upload abgeschlossen',
                    labelFileProcessingAborted: 'Upload abgebrochen',
                    labelFileProcessingError: 'Fehler beim Upload',
                    labelFileProcessingRevertError: 'Fehler beim Wiederherstellen',
                    labelFileRemoveError: 'Fehler beim Löschen',
                    labelTapToCancel: 'abbrechen',
                    labelTapToRetry: 'erneut versuchen',
                    labelTapToUndo: 'rückgängig',
                    labelButtonRemoveItem: 'Entfernen',
                    labelButtonAbortItemLoad: 'Verwerfen',
                    labelButtonRetryItemLoad: 'Erneut versuchen',
                    labelButtonAbortItemProcessing: 'Abbrechen',
                    labelButtonUndoItemProcessing: 'Rückgängig',
                    labelButtonRetryItemProcessing: 'Erneut versuchen',
                    labelButtonProcessItem: 'Upload',
                    labelMaxFileSizeExceeded: 'Datei ist zu groß',
                    labelMaxFileSize: 'Maximale Dateigröße: {filesize}',
                    labelMaxTotalFileSizeExceeded: 'Maximale gesamte Dateigröße überschritten',
                    labelMaxTotalFileSize: 'Maximale gesamte Dateigröße: {filesize}',
                    labelFileTypeNotAllowed: 'Dateityp ungültig',
                    fileValidateTypeLabelExpectedTypes: 'Erwartet {allButLastType} oder {lastType}'
                },
                labelIdle: 'Dateien hierher ziehen oder <span class="filepond--label-action">durchsuchen</span>',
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
                labelIdle: 'Drag & Drop your files or <span class="filepond--label-action">Browse</span>',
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

        // Register FilePond plugins
        // WICHTIG: EXIF-Orientierung muss zuerst registriert werden!
        FilePond.registerPlugin(
            FilePondPluginImageExifOrientation,
            FilePondPluginFileValidateType,
            FilePondPluginFileValidateSize,
            FilePondPluginImagePreview,
            FilePondPluginImageResize,
            FilePondPluginImageTransform
        );
        if (typeof FilePondPluginImageEdit !== 'undefined') {
            FilePond.registerPlugin(FilePondPluginImageEdit);
        }

        // Bearbeitete Dateien aus dem Metadaten-Dialog, werden statt des Originals hochgeladen
        const editedFiles = new WeakMap();

        // Funktion zum Konvertieren von Dateiendungen zu MIME-Types
        const extensionToMimeType = (extension) => {
            // Entferne den führenden Punkt, falls vorhanden
            const ext = extension.toLowerCase().replace(/^\./, '');
            
            const mimeMap = {
                // Bilder
                'jpg': 'image/jpeg',
                'jpeg': 'image/jpeg',
                'png': 'image/png',
                'gif': 'image/gif',
                'webp': 'image/webp',
                'avif': 'image/avif',
                'svg': 'image/svg+xml',
                'bmp': 'image/bmp',
                'tiff': 'image/tiff',
                'tif': 'image/tiff',
                'ico': 'image/x-icon',
                
                // Videos
                'mp4': 'video/mp4',
                'webm': 'video/webm',
                'ogg': 'video/ogg',
                'ogv': 'video/ogg',
                'avi': 'video/x-msvideo',
                'mov': 'video/quicktime',
                'wmv': 'video/x-ms-wmv',
                'flv': 'video/x-flv',
                'mkv': 'video/x-matroska',
                
                // Audio
                'mp3': 'audio/mpeg',
                'wav': 'audio/wav',
                'ogg': 'audio/ogg',
                'oga': 'audio/ogg',
                'flac': 'audio/flac',
                'm4a': 'audio/mp4',
                'aac': 'audio/aac',
                
                // Dokumente
                'pdf': 'application/pdf',
                'doc': 'application/msword',
                'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'xls': 'application/vnd.ms-excel',
                'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'ppt': 'application/vnd.ms-powerpoint',
                'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
                'odt': 'application/vnd.oasis.opendocument.text',
                'ods': 'application/vnd.oasis.opendocument.spreadsheet',
                'odp': 'application/vnd.oasis.opendocument.presentation',
                
                // Text
                'txt': 'text/plain',
                'csv': 'text/csv',
                'rtf': 'application/rtf',
                'html': 'text/html',
                'htm': 'text/html',
                'xml': 'application/xml',
                'json': 'application/json',
                
                // Archive
                'zip': 'application/zip',
                'rar': 'application/x-rar-compressed',
                '7z': 'application/x-7z-compressed',
                'tar': 'application/x-tar',
                'gz': 'application/gzip',
                'bz2': 'application/x-bzip2'
            };
            
            return mimeMap[ext] || null;
        };

        // Funktion zum Normalisieren von acceptedFileTypes
        // Konvertiert Dateiendungen (.pdf, .doc) in MIME-Types (application/pdf, application/msword)
        // Behält MIME-Types und Wildcards (image/*, video/*) bei
        const normalizeFileTypes = (typesString) => {
            if (!typesString) return [];
            
            const types = typesString.split(',').map(type => type.trim()).filter(Boolean);
            const normalized = [];
            
            types.forEach(type => {
                // Wenn es ein MIME-Type oder Wildcard ist (enthält '/'), direkt übernehmen
                if (type.includes('/')) {
                    normalized.push(type);
                }
                // Wenn es eine Dateiendung ist (beginnt mit '.'), konvertieren
                else if (type.startsWith('.')) {
                    const mimeType = extensionToMimeType(type);
                    if (mimeType) {
                        normalized.push(mimeType);
                    } else {
                        // Fallback: Behalte die Endung für FilePond's eigene Validierung
                        console.warn(`Unknown file extension: ${type}, keeping as-is`);
                        normalized.push(type);
                    }
                }
                // Wenn es weder '/' noch '.' enthält, versuche es als Endung
                else {
                    const mimeType = extensionToMimeType(type);
                    if (mimeType) {
                        normalized.push(mimeType);
                    } else {
                        console.warn(`Could not convert type: ${type}, keeping as-is`);
                        normalized.push(type);
                    }
                }
            });
            
            return normalized;
        };

        // API-Endpunkt: die aktuelle Seite selbst (Backend: /redaxo/index.php,
        // Frontend: die aktuelle Artikel-URL). REDAXO verarbeitet rex-api-call auf
        // jeder URL. Frueher Domain-Root bzw. <base href> -- dort leitet z. B. YRewrite
        // mit "Startsprache gemaess Browser" per 302 um und der Upload bekam HTML statt JSON.
        const getBasePath = () => window.location.origin + window.location.pathname;
        const basePath = getBasePath();
        const magicIconUrl = assetsBase + 'icons/magic.svg';
        // console.log('Basepath ermittelt:', basePath);

        // Hilfsfunktion: hängt – sofern auf der Seite vorhanden – die YCom-Media-Auth-Defaults
        // an jede Upload-FormData. Backend-Upload-Seite (filepond_uploader/upload bzw.
        // mediapool/upload bei replace_mediapool=true) rendert dafür ein Panel mit
        // den Feld-IDs filepond-ycom-auth-type / filepond-ycom-group-type / filepond-ycom-groups.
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

        document.querySelectorAll('input[data-widget="filepond"]').forEach(input => {
            // CSRF-Token (Frontend: am Widget, Backend: rex.filepond_csrf) und signierte Kategorie
            const csrfToken = () => input.dataset.filepondCsrf || (window.rex && window.rex.filepond_csrf) || '';
            const appendSecurity = (formData) => {
                formData.append('_csrf_token', csrfToken());
                formData.append('category_sig', input.dataset.filepondCatSig || '');
                formData.append('policy_types', input.dataset.filepondPolicyTypes || '');
                formData.append('policy_maxsize', input.dataset.filepondPolicyMaxsize || '0');
                // Ablaufzeit und Kontext gehören zur Signatur (Helper::widgetSecurityAttributes())
                formData.append('policy_expires', input.dataset.filepondPolicyExpires || '0');
                formData.append('policy_context', input.dataset.filepondPolicyContext || '');
            };
            const mediaUrl = input.dataset.filepondMediaUrl || '/media/';

            // Prüfen, ob das Element bereits initialisiert wurde
            if (initializedElements.has(input)) {
               // console.log('FilePond element already initialized, skipping:', input);
                return;
            }

           // console.log('FilePond input element found:', input);
            const lang = input.dataset.filepondLang || document.documentElement.lang || 'de_de';
            // Auch kurze Sprachcodes aus <html lang> (z. B. "en", "de-CH") zuordnen
            const t = translations[lang] || (String(lang).toLowerCase().startsWith('de') ? translations.de_de : translations.en_gb);
            const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
            const replaceFileId = input.dataset.filepondReplaceFileId || '';
            const isReplaceMode = /^\d+$/.test(replaceFileId) && parseInt(replaceFileId, 10) > 0;
            const reloadOnSuccess = input.dataset.filepondReloadOnSuccess === 'true';
            const redirectUrl = input.dataset.filepondRedirectUrl || window.location.href;
            const aiEnabled = input.dataset.filepondAiEnabled === 'true';
            const aiTargetFieldRaw = (input.dataset.filepondAiTargetField || 'med_alt').trim();
            const aiTargetField = aiTargetFieldRaw !== '' ? aiTargetFieldRaw : 'med_alt';
            const altRequiredByDefault = input.dataset.filepondAltRequired !== 'false';

            const initialValue = input.value.trim();
            const skipMeta = input.dataset.filepondSkipMeta === 'true';
            // Darstellung: grid (Kacheln), list, compact, circle (nur bei höchstens einer Datei)
            const maxFilesAttr = parseInt(input.dataset.filepondMaxfiles, 10) || 0;
            let layout = ['grid', 'list', 'compact', 'circle'].includes(input.dataset.filepondLayout)
                ? input.dataset.filepondLayout
                : 'grid';
            if (layout === 'circle' && maxFilesAttr !== 1) {
                layout = 'grid';
            }
            const layoutOptions = {
                grid: {},
                list: {
                    imagePreviewHeight: 64
                },
                compact: {
                    allowImagePreview: false
                },
                circle: {
                    stylePanelLayout: 'compact circle',
                    imagePreviewHeight: 170,
                    imageCropAspectRatio: '1:1',
                    styleLoadIndicatorPosition: 'center bottom',
                    styleProgressIndicatorPosition: 'right bottom',
                    styleButtonRemoveItemPosition: 'left bottom',
                    styleButtonProcessItemPosition: 'right bottom'
                }
            }[layout];
            const imageEditor = window.FilePondImageEditor && input.dataset.filepondImageEditor !== 'false'
                ? window.FilePondImageEditor
                : null;
            const imageQuality = parseInt(input.dataset.filepondImageQuality || '90', 10) || 90;

            input.style.display = 'none';

            const fileInput = document.createElement('input');
            fileInput.type = 'file';
            fileInput.multiple = true;
            input.parentNode.insertBefore(fileInput, input.nextSibling);

            // Standardwerte für die Chunk-Größe 
            // Chunk-Größe in Bytes; Werte bis 1024 stammen aus älteren Templates und sind MB
            const chunkSizeAttr = parseInt(input.dataset.filepondChunkSize || '0', 10) || 0;
            const CHUNK_SIZE = chunkSizeAttr > 1024 ? chunkSizeAttr : (chunkSizeAttr > 0 ? chunkSizeAttr : 5) * 1024 * 1024;

            // Wiederverwendbare Funktion für File Preview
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

            const appendReplaceParams = (formData) => {
                if (isReplaceMode) {
                    formData.append('replace_file_id', replaceFileId);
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

            // Prepare existing files
            const existingFiles = initialValue ? initialValue.split(',')
                .filter(Boolean)
                .map(filename => {
                    const file = filename.trim().replace(/^"|"$/g, '');
                    return {
                        source: file,
                        options: {
                            type: 'local',
                            // poster nur bei videos setzen
                            ...(file.type?.startsWith('video/') ? {
                                metadata: {
                                    poster: mediaUrl + file
                                }
                            } : {})
                        }
                    };
                }) : [];

            // Funktion zum Verarbeiten des Chunk-Uploads mit verbesserter Fehlerbehandlung
            const processFileInChunks = async (fieldName, file, metadata, load, error, progress, abort, transfer, options, originalFileName, outerSignal) => {
                // originalFileName wird vom process-Callback übergeben (Blob-safe)
                const safeFileName = originalFileName || file.name || 'upload';
                let fileId;
                const abortController = new AbortController();
                if (outerSignal) {
                    outerSignal.addEventListener('abort', () => abortController.abort(), { once: true });
                }

                try {
                    // 1. Metadaten senden und Upload vorbereiten
                    const prepareFormData = new FormData();
                    prepareFormData.append('rex-api-call', 'filepond_uploader');
                    appendSecurity(prepareFormData);
                    prepareFormData.append('func', 'prepare');
                    prepareFormData.append('fileName', safeFileName);
                    prepareFormData.append('fieldName', fieldName);
                    prepareFormData.append('metadata', JSON.stringify(metadata));
                    appendReplaceParams(prepareFormData);

                    // Warten auf erfolgreiche Vorbereitung - mit Wiederholungsversuchen
                    let prepareSuccess = false;
                    let prepareAttempts = 0;
                    fileId = null;

                    while (!prepareSuccess && prepareAttempts < 3) {
                        try {
                            const prepareResponse = await fetch(basePath, {
                                method: 'POST',
                                headers: {
                                    'X-Requested-With': 'XMLHttpRequest'
                                },
                                body: prepareFormData,
                                signal: abortController.signal
                            });

                            if (!prepareResponse.ok) {
                                throw new Error('Preparation failed');
                            }

                            const prepareResult = await prepareResponse.json();
                            fileId = prepareResult.fileId;
                            prepareSuccess = true;

                            // Kurze Pause nach erfolgreicher Vorbereitung, damit Metadaten gespeichert werden können
                            await new Promise(resolve => setTimeout(resolve, 500));
                        } catch (err) {
                            if (err.name === 'AbortError') {
                                throw err;
                            }
                            prepareAttempts++;
                            console.warn(`Preparation attempt ${prepareAttempts} failed: ${err.message}`);

                            if (prepareAttempts >= 3) {
                                throw new Error('Upload preparation failed after multiple attempts');
                            }

                            // Warten vor dem nächsten Versuch
                            await new Promise(resolve => setTimeout(resolve, 1000));
                        }
                    }

                    if (!fileId) {
                        throw new Error('Failed to prepare upload');
                    }

                    // 2. Datei in Chunks aufteilen und hochladen - SEQUENTIELL mit Promises
                    const fileSize = file.size;
                    const totalChunks = Math.ceil(fileSize / CHUNK_SIZE);
                    let uploadedBytes = 0;

                    const uploadChunk = (chunkIndex) => {
                        return new Promise(async (resolve, reject) => {
                            const start = chunkIndex * CHUNK_SIZE;
                            const end = Math.min(start + CHUNK_SIZE, fileSize);
                            const chunk = file.slice(start, end);

                            const formData = new FormData();
                            formData.append(fieldName, chunk);
                            formData.append('rex-api-call', 'filepond_uploader');
                            appendSecurity(formData);
                            formData.append('func', 'chunk-upload');
                            formData.append('fileId', fileId);
                            formData.append('fieldName', fieldName);
                            formData.append('chunkIndex', chunkIndex);
                            formData.append('totalChunks', totalChunks);
                            formData.append('fileName', safeFileName);
                            formData.append('category_id', input.dataset.filepondCat || '0');
                            formData.append('skipMeta', skipMeta ? '1' : '0'); // skipMeta-Parameter für Chunks
                            appendReplaceParams(formData);

                            try {
                               // console.log(`Uploading chunk ${chunkIndex} of ${totalChunks}`);  // Chunk Index Logging
                                const chunkResponse = await fetch(basePath, {
                                    method: 'POST',
                                    headers: {
                                        'X-Requested-With': 'XMLHttpRequest'
                                    },
                                    body: formData,
                                    signal: abortController.signal
                                });

                                if (!chunkResponse.ok) {
                                    throw new Error(`Chunk upload failed with status: ${chunkResponse.status}`);
                                }

                                const result = await chunkResponse.json();

                                if (result.status === 'chunk-success') {
                                    uploadedBytes += (end - start);
                                    progress(true, uploadedBytes, fileSize);
                                    resolve();  // Chunk erfolgreich hochgeladen
                                } else {
                                    throw new Error(`Unexpected response: ${JSON.stringify(result)}`);
                                }
                            } catch (err) {
                                reject(err);
                            }
                        });
                    };

                    // Sequentielles Hochladen der Chunks mit Promises
                    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
                        await uploadChunk(chunkIndex);
                    }

                    // Wenn alle Chunks erfolgreich hochgeladen wurden
                    // console.log('All chunks uploaded successfully, finalizing upload');
                    
                    // Umstellung auf finale direkte Anfrage statt weiteren Chunk-Upload
                    const finalFormData = new FormData();
                    finalFormData.append('rex-api-call', 'filepond_uploader');
                    appendSecurity(finalFormData);
                    finalFormData.append('func', 'finalize-upload'); // Neue Funktion zum Finalisieren
                    finalFormData.append('fileId', fileId);
                    finalFormData.append('fieldName', fieldName);
                    finalFormData.append('fileName', safeFileName);
                    finalFormData.append('category_id', input.dataset.filepondCat || '0');
                    finalFormData.append('totalChunks', totalChunks);
                    finalFormData.append('skipMeta', skipMeta ? '1' : '0'); // skipMeta-Parameter für Chunks
                    appendReplaceParams(finalFormData);
                    appendYcomAuthDefaults(finalFormData);
                    
                    // Letzter Chunk gibt in result.filename den tatsächlichen Dateinamen zurück
                    const lastChunkResponse = await fetch(basePath, {
                        method: 'POST',
                        headers: {
                            'X-Requested-With': 'XMLHttpRequest'
                        },
                        body: finalFormData,
                        signal: abortController.signal
                    });
                    
                    if (!lastChunkResponse.ok) {
                        throw new Error(`Final upload failed with status: ${lastChunkResponse.status}`);
                    }
                    
                    const finalResult = await lastChunkResponse.json();
                    
                    // Den tatsächlichen Dateinamen aus dem Medienpool verwenden
                    if (finalResult.filename) {
                        load(finalResult.filename);
                        if (isReplaceMode && reloadOnSuccess) {
                            window.setTimeout(() => {
                                window.location.href = redirectUrl;
                            }, 250);
                        }
                    } else {
                        // Fallback auf den Originalnamen
                        load(safeFileName);
                    }

                } catch (err) {
                    // Bereits übertragene Chunks serverseitig verwerfen (nur eigene, siehe func=cancel)
                    if (fileId) {
                        const cancelData = new FormData();
                        cancelData.append('rex-api-call', 'filepond_uploader');
                        appendSecurity(cancelData);
                        cancelData.append('func', 'cancel');
                        cancelData.append('fileId', fileId);
                        fetch(basePath, { method: 'POST', body: cancelData, headers: { 'X-Requested-With': 'XMLHttpRequest' } }).catch(() => {});
                    }
                    if (err.name !== 'AbortError') {
                        console.error('Chunk upload error:', err);
                        error('Upload failed: ' + err.message);
                    }
                }
            };

            // Initialize FilePond
            const pond = FilePond.create(fileInput, {
                files: existingFiles,
                allowMultiple: true,
                allowReorder: true,
                maxFiles: parseInt(input.dataset.filepondMaxfiles) || null,
                chunkSize: CHUNK_SIZE,
                chunkForce: input.dataset.filepondChunkEnabled !== 'false', // Standardmäßig aktiviert, außer explizit deaktiviert
                
                // Verzögerter Upload-Modus
                instantUpload: function() {
                    const isDelayed = input.hasAttribute('data-filepond-delayed-upload') && 
                                     input.getAttribute('data-filepond-delayed-upload') === 'true';
                        //console.log('Delayed Upload Mode enabled:', isDelayed);
                    return !isDelayed; // instantUpload ist das Gegenteil von delayed
                }(),
                
                // Wichtige Optionen für den verzögerten Upload-Modus
                allowRemove: true,        // Erlaube Entfernen von Dateien
                allowProcess: false,      // Deaktiviere automatisches Verarbeiten
                allowRevert: true,        // Erlaube Rückgängigmachen
                allowImagePreview: true,  // Erlaube Bildvorschau
                
                server: {
                    url: basePath,
                    // Synchron {abort} zurückgeben, sonst kann FilePond einen laufenden Upload nicht abbrechen
                    process: (fieldName, file, metadata, load, error, progress, abort, transfer, options) => {
                        const processController = new AbortController();
                        (async () => {
                        try {
                            // Originalen Dateinamen ermitteln - wichtig für Blob-Objekte
                            // nach Image Transform Plugin (Blob hat kein .name)
                            const pondItem = pond.getFiles().find(item => item.file === file);
                            const originalFileName = (pondItem ? pondItem.filename : null) || file.name || 'upload';

                            let fileMetadata = {};

                            // Meta-Dialog nur anzeigen wenn nicht übersprungen
                            if (!skipMeta) {
                                // Nach einem gescheiterten Upload (Wiederholen, erneutes Absenden bei delayed_upload 2)
                                // die schon eingegebenen Metadaten vorbelegen statt einen leeren Dialog zu zeigen
                                fileMetadata = await createMetadataDialog(file, file.metaInfo || null, originalFileName);
                            } else {
                                // Standard-Metadaten wenn übersprungen
                                fileMetadata = {
                                    title: originalFileName,
                                    alt: originalFileName,
                                    copyright: ''
                                };
                            }

                            // Im Dialog bearbeitetes Bild statt des Originals hochladen
                            const uploadFile = editedFiles.get(file) || file;

                            // Entscheiden, ob normaler Upload oder Chunk-Upload
                            const useChunks = input.dataset.filepondChunkEnabled !== 'false' && uploadFile.size > CHUNK_SIZE;

                            if (useChunks) {
                                // Großer File - Chunk Upload
                                await processFileInChunks(fieldName, uploadFile, fileMetadata, load, error, progress, abort, transfer, options, originalFileName, processController.signal);
                                return;
                            } else {
                                // Standard Upload für kleine Dateien
                                const formData = new FormData();
                                formData.append('rex-api-call', 'filepond_uploader');
                                appendSecurity(formData);
                                formData.append('func', 'prepare');
                                formData.append('fileName', originalFileName);
                                formData.append('fieldName', fieldName);
                                formData.append('metadata', JSON.stringify(fileMetadata));
                                appendReplaceParams(formData);

                                // Vorbereitung für den Upload
                                const prepareResponse = await fetch(basePath, {
                                    method: 'POST',
                                    headers: {
                                        'X-Requested-With': 'XMLHttpRequest'
                                    },
                                    body: formData,
                                    signal: processController.signal
                                });

                                if (!prepareResponse.ok) {
                                    const result = await prepareResponse.json();
                                    error(result.error || 'Upload preparation failed');
                                    return;
                                }

                                const prepareResult = await prepareResponse.json();
                                const fileId = prepareResult.fileId;

                                // Eigentlicher Upload
                                const uploadFormData = new FormData();
                                uploadFormData.append(fieldName, uploadFile, originalFileName);
                                uploadFormData.append('rex-api-call', 'filepond_uploader');
                                appendSecurity(uploadFormData);
                                uploadFormData.append('func', 'upload');
                                uploadFormData.append('fileId', fileId);
                                uploadFormData.append('fieldName', fieldName);
                                uploadFormData.append('category_id', input.dataset.filepondCat || '0');
                                appendReplaceParams(uploadFormData);
                                appendYcomAuthDefaults(uploadFormData);
                                uploadFormData.append('skipMeta', skipMeta ? '1' : '0'); // Direkt skipMeta-Parameter übergeben

                                const response = await fetch(basePath, {
                                    method: 'POST',
                                    headers: {
                                        'X-Requested-With': 'XMLHttpRequest'
                                    },
                                    body: uploadFormData,
                                    signal: processController.signal
                                });

                                if (!response.ok) {
                                    const result = await response.json();
                                    error(result.error || 'Upload failed');
                                    return;
                                }

                                const result = await response.json();
                                // Wir verwenden den tatsächlichen Dateinamen aus dem Medienpool statt des Originalnamens
                                if (typeof result === 'object' && result.filename) {
                                    load(result.filename);
                                    if (isReplaceMode && reloadOnSuccess) {
                                        window.setTimeout(() => {
                                            window.location.href = redirectUrl;
                                        }, 250);
                                    }
                                } else if (typeof result === 'string') {
                                    load(result);
                                } else {
                                    load(originalFileName);
                                }
                            }
                        } catch (err) {
                            if (err.name === 'AbortError') {
                                return;
                            }
                            if (err.message !== 'Metadata input cancelled') {
                                console.error('Upload error:', err);
                                error('Upload failed: ' + err.message);
                            } else {
                                //console.log('Metadata dialog cancelled');
                                
                                // Statt direktem Abbruch: Zeige einen Status mit Retry-Button an
                                file.abortProcessing = true;
                                
                                // Speichere Original-Funktionen für späteren Aufruf
                                const originalLoad = load;
                                const originalProgress = progress;
                                const originalError = error;
                                const originalAbort = abort;
                                
                                // Abbrechen, aber mit Retry-Option durch speziellen Status
                                error('cancelled', {
                                    message: t.cancelBtn,
                                    buttonLabel: t.retry,
                                    buttonAction: () => {
                                        // Starte den Upload für diese Datei erneut
                                        // Der spezielle Status 'cancelled' mit Button wird von FilePond automatisch erkannt
                                        const retryFile = pond.getFiles().find(f => f.id === file.id);
                                        if (retryFile) {
                                            file.abortProcessing = false;
                                            pond.processFile(retryFile.id).then(
                                                successFile => {
                                                    //console.log('Retry successful:', successFile.filename || successFile.file.name);
                                                },
                                                failureReason => {
                                                    console.error('Retry failed:', failureReason);
                                                }
                                            );
                                        }
                                    }
                                });
                            }
                        }
                        })();

                        return {
                            abort: () => {
                                processController.abort();
                                abort();
                            }
                        };
                    },
                    // Eigene Funktion statt Objekt-Konfiguration: FilePond schickt bei "revert" nur die
                    // serverId als Text, ondata erhält kein FormData -- der Löschauftrag kam nie an
                    revert: (serverId, load, error) => {
                        const formData = new FormData();
                        formData.append('rex-api-call', 'filepond_uploader');
                        appendSecurity(formData);
                        formData.append('func', 'delete');
                        formData.append('filename', String(serverId || '').replace(/^"|"$/g, ''));
                        fetch(basePath, {
                            method: 'POST',
                            headers: { 'X-Requested-With': 'XMLHttpRequest' },
                            body: formData
                        })
                            .then(response => response.ok ? load() : response.json().then(r => error(r.error || 'Delete failed'), () => error('Delete failed')))
                            .catch(e => error(e.message));
                    },
                    load: (source, load, error, progress, abort, headers) => {
                        const url = mediaUrl + source.replace(/^"|"$/g, '');
                        // console.log('FilePond load url:', url);

                        fetch(url)
                            .then(response => {
                                // console.log('FilePond load response:', response);
                                if (!response.ok) {
                                    throw new Error('HTTP error! status: ' + response.status);
                                }
                                return response.blob();
                            })
                            .then(blob => {
                                // console.log('FilePond load blob:', blob);
                                load(blob);
                            })
                            .catch(e => {
                                // console.error('FilePond load error:', e);
                                error(e.message);
                            });

                        return {
                            abort
                        };
                    }
                },
                labelIdle: t.labelIdle,
                labelInvalidField: t.invalidField,
                styleButtonRemoveItemPosition: 'right',
                styleLoadIndicatorPosition: 'right',
                styleProgressIndicatorPosition: 'right',
                styleButtonProcessItemPosition: 'right',
                imagePreviewHeight: 100,
                itemPanelAspectRatio: 1,
                acceptedFileTypes: normalizeFileTypes(input.dataset.filepondTypes || 'image/*'),
                maxFileSize: (input.dataset.filepondMaxsize || '10') + 'MB',
                credits: false,
                
                // Clientseitige Bildverkleinerung
                // Standardmäßig deaktiviert, muss explizit mit data-filepond-client-resize="true" aktiviert werden
                allowImageResize: input.dataset.filepondClientResize === 'true',
                imageResizeTargetWidth: parseInt(input.dataset.filepondMaxPixel || '2100'),
                imageResizeTargetHeight: parseInt(input.dataset.filepondMaxPixel || '2100'),
                imageResizeMode: 'contain', // Bild wird in die Dimensionen eingepasst, behält Seitenverhältnis
                imageResizeUpscale: false, // Kleine Bilder nicht vergrößern
                
                // Clientseitige Bildtransformation
                // Standardmäßig deaktiviert, muss explizit mit data-filepond-client-resize="true" aktiviert werden
                allowImageTransform: input.dataset.filepondClientResize === 'true' || !!imageEditor,
                imageTransformOutputQuality: parseInt(input.dataset.filepondImageQuality || '90'),
                imageTransformOutputQualityMode: 'optional', // Nur komprimieren wenn auch resize nötig
                imageTransformOutputStripImageHead: false, // EXIF-Daten behalten (Orientation wird separat gehandhabt)
                
                // EXIF-Orientierung
                allowImageExifOrientation: true,

                // Bildeditor am Dateieintrag (vor dem Upload, d. h. bei verzögertem Upload)
                allowImageEdit: !!imageEditor && input.dataset.filepondDelayedUpload === 'true',
                imageEditInstantEdit: false,
                imageEditEditor: imageEditor ? imageEditor.createFilePondEditor({ lang }) : null,

                // Übersetzte FilePond-Texte (nur Deutsch, Englisch ist eingebaut)
                ...(t.filepondLabels || {}),

                // Darstellung überschreibt die Standardwerte oben
                ...layoutOptions
            });
            pond.element.classList.add('fp-layout-' + layout);
            
            // Speichere Referenz auf pond-Instanz im input-Element
            input.pondInstance = pond;

            // Hochgeladenen Dateinamen in den Feldwert übernehmen (bei maxFiles=1 ersetzen)
            const rememberServerId = (serverId) => {
                if ((parseInt(input.dataset.filepondMaxfiles) || 30) === 1) {
                    input.value = serverId;
                    return;
                }
                const currentValue = input.value ? input.value.split(',').filter(Boolean) : [];
                if (!currentValue.includes(serverId)) {
                    currentValue.push(serverId);
                    input.value = currentValue.join(',');
                }
            };

            // Abgelehnte Dateien (Typ, Größe) blockieren das Absenden; der Browser kann seinen Hinweis
            // am versteckten Datei-Input nicht anzeigen, daher ein sichtbarer Hinweis am Feld
            const hostForm = input.form || pond.element.closest('form');
            if (hostForm) {
                let invalidNotice = null;
                const hasRejectedFiles = () => pond.getFiles().some(item => item.status === FilePond.FileStatus.LOAD_ERROR);
                hostForm.addEventListener('invalid', (event) => {
                    if (!pond.element.contains(event.target)) {
                        return;
                    }
                    if (!invalidNotice) {
                        invalidNotice = document.createElement('div');
                        invalidNotice.className = 'filepond-invalid-notice';
                        invalidNotice.setAttribute('role', 'alert');
                        invalidNotice.textContent = t.invalidField;
                        pond.element.insertAdjacentElement('afterend', invalidNotice);
                    }
                    pond.element.scrollIntoView({ block: 'center', behavior: 'smooth' });
                }, true);
                pond.on('removefile', () => {
                    if (invalidNotice && !hasRejectedFiles()) {
                        invalidNotice.remove();
                        invalidNotice = null;
                    }
                });
            }
            
            // Speichere die Referenz auch im DOM-Element, um sie später leichter zu finden
            const pondRoot = pond.element.parentNode;
            if (pondRoot) {
                pondRoot.pondReference = pond;

                // Für verzögerten Upload-Modus: Füge einen Upload-Button hinzu
                const isDelayedUpload = input.hasAttribute('data-filepond-delayed-upload') && 
                                        input.getAttribute('data-filepond-delayed-upload') === 'true';
                
                // Default ist 1 (Upload-Button) wenn delayed upload aktiviert ist, sonst 0
                const delayedUploadType = input.hasAttribute('data-filepond-delayed-type') ? 
                                         input.getAttribute('data-filepond-delayed-type') : 
                                         (isDelayedUpload ? '1' : '0');
                
                if (isDelayedUpload) {

                    if (1 == delayedUploadType) {
                    // Eigener Upload Button

                    // Generiere eine eindeutige ID für den Button basierend auf der Input-ID
                    const buttonId = `filepond-upload-btn-${input.id || Math.random().toString(36).substring(2, 15)}`;
                    
                    // Erstelle einen Upload-Button mit eigenem Stil (ohne Bootstrap-Klassen)
                    const uploadBtn = document.createElement('button');
                    uploadBtn.type = 'button';
                    uploadBtn.className = 'filepond-upload-btn';
                    uploadBtn.id = buttonId;
                    uploadBtn.setAttribute('data-for', input.id || '');
                    const uploadButtonText = translations[lang]?.uploadButton || 'Dateien hochladen';
                    uploadBtn.textContent = uploadButtonText;
                    uploadBtn.setAttribute('aria-label', uploadButtonText);
                    
                    // Container für den Button
                    const buttonContainer = document.createElement('div');
                    buttonContainer.className = 'filepond-upload-button-container';
                    buttonContainer.appendChild(uploadBtn);
                    
                    // Button direkt nach dem FilePond-Element einfügen (nicht innerhalb)
                    pondRoot.insertAdjacentElement('afterend', buttonContainer);
                    
                    // Event-Listener für den Button
                    uploadBtn.addEventListener('click', function(e) {
                        e.preventDefault();
                        
                        if (pond && typeof pond.processFiles === 'function') {
                            // Fehler und Abbrüche zeigt FilePond am Eintrag an
                            pond.processFiles().catch(() => {});
                        }
                    });

                    } else if (2 == delayedUploadType) {
                    // Upload via Formular Submit

                    const formEl = pondRoot.closest('form');
                    if (formEl) {
                        formEl.addEventListener('submit', function (e) {
                            // Nur gültige, noch nicht hochgeladene Dateien; abgelehnte (z. B. zu groß) zeigen ihren Fehler bereits
                            const pending = pond.getFiles().filter(item =>
                                item.origin === FilePond.FileOrigin.INPUT
                                && (item.status === FilePond.FileStatus.IDLE || item.status === FilePond.FileStatus.PROCESSING_ERROR)
                            );
                            if (pending.length === 0) {
                                return;
                            }

                            e.preventDefault();
                            // Mehrere Felder im selben Formular: erst absenden, wenn alle fertig sind
                            formEl.filepondPending = formEl.filepondPending || new Set();
                            const submitter = e.submitter || null;
                            const upload = pond.processFiles(pending.map(item => item.id));
                            formEl.filepondPending.add(upload);
                            upload.then((items) => {
                                // processfile feuert erst nach dem Promise, Werte daher direkt übernehmen
                                (items || []).forEach(item => item.serverId && rememberServerId(item.serverId));
                                formEl.filepondPending.delete(upload);
                                if (formEl.filepondPending.size === 0) {
                                    // requestSubmit behält den geklickten Button (z. B. YForm "übernehmen")
                                    if (typeof formEl.requestSubmit === 'function') {
                                        formEl.requestSubmit(submitter && submitter.form === formEl ? submitter : undefined);
                                    } else {
                                        HTMLFormElement.prototype.submit.call(formEl);
                                    }
                                }
                            }).catch(() => {
                                // Fehler oder abgebrochener Metadaten-Dialog: Formular bleibt offen
                                formEl.filepondPending.delete(upload);
                            });
                        });
                    }

                    }
            }

            }
            
            // Globales Objekt für alle FilePond-Instanzen, falls nicht vorhanden
            if (!window.FilePondGlobal) {
                window.FilePondGlobal = {
                    instances: {}
                };
            }
            
            // Speichere diese Instanz mit ihrer ID
            window.FilePondGlobal.instances[input.id] = pond;

            // Event handlers
            pond.on('processfile', (error, file) => {
                if (!error && file.serverId) {
                    rememberServerId(file.serverId);

                    input.dispatchEvent(new CustomEvent('filepond:uploaded', { bubbles: true, detail: { filename: file.serverId } }));
                    
                    // Versuchen, den Dateinamen in der FilePond-UI zu aktualisieren
                    try {
                        // Finde das DOM-Element für diese Datei über die FilePond-API
                        const fileElement = pond.getFiles().find(f => f.id === file.id)?.element;
                        
                        if (fileElement) {
                            // Aktualisieren der Dateiansicht im FilePond Widget
                            const fileInfo = fileElement.querySelector('.filepond--file-info-main');
                            if (fileInfo) {
                                // Dateiname anzeigen, aber Status "Uploaded" beibehalten
                                fileInfo.textContent = file.serverId;
                            }
                        }
                    } catch (err) {
                        console.warn('Failed to update file name in UI:', err);
                        // Fehler ignorieren, ist nur kosmetisch
                    }
                }
            });

            pond.on('removefile', (error, file) => {
                if (!error) {
                    // Sicherstellen, dass wir den aktuellsten Wert haben
                    const currentValue = input.value ? input.value.split(',').filter(Boolean) : [];
                    const removeValue = file.serverId || file.source;
                    
                    // Entferne alle Vorkommen dieses Wertes (für den Fall von Duplikaten)
                    const filteredValue = currentValue.filter(val => val !== removeValue);
                    
                    // Wenn sich die Anzahl geändert hat, wurde etwas entfernt
                    if (filteredValue.length !== currentValue.length) {
                        // Neuen Wert direkt setzen
                        input.value = filteredValue.join(',');
                        
                        // Explizit ein change-Event auslösen, damit Frameworks wie jQuery die Änderung erkennen
                        const event = new Event('change', { bubbles: true });
                        input.dispatchEvent(event);
                    }
                }
            });

            pond.on('reorderfiles', (files) => {
                const newValue = files
                    .map(file => (typeof file.serverId === 'string' ? file.serverId : (typeof file.source === 'string' ? file.source : '')))
                    .filter(Boolean)
                    .join(',');
                input.value = newValue;
            });

            // Element als initialisiert markieren
            initializedElements.add(input);
        });
    };

    // Initialize based on environment
    const safeInitFilePond = () => {
        if (typeof FilePond === 'undefined') {
            console.warn('FilePond not loaded yet, retrying...');
            setTimeout(safeInitFilePond, 50);
            return;
        }
        initFilePond();
    };

    // Beim Laden der Seite; im Backend zusätzlich bei rex:ready (auch nach PJAX).
    // Bereits initialisierte Elemente werden übersprungen.
    if (document.readyState !== 'loading') {
        safeInitFilePond();
    } else {
        document.addEventListener('DOMContentLoaded', safeInitFilePond);
    }
    if (typeof jQuery !== 'undefined') {
        jQuery(document).on('rex:ready', safeInitFilePond);
    }

    // Event für manuelle Initialisierung
    document.addEventListener('filepond:init', safeInitFilePond);

    // Expose initFilePond globally if needed - auch hier die sichere Variante exportieren
    window.initFilePond = safeInitFilePond;
})();
