/**
 * Registers filepond_uploader as MediaPlace upload provider (MEDIAPLACE_UPLOAD_PROVIDERS in boot.php,
 * MP.registerUploadProvider() in mediaplace). MediaPlace hands dropped/selected files to us once
 * "FilePond" is the active upload provider in its settings.
 *
 * Files go into a hidden, persistent FilePond widget (#filepond-mp3-upload-provider, see boot.php)
 * that initFilePond() already set up, so the regular upload and metadata dialog pipeline is reused.
 *
 * Each call is one batch (marked via item metadata): once every file of the batch is done
 * (uploaded, rejected, failed or cancelled), its files are removed from the hidden widget and
 * MediaPlace gets the uploaded file names via onDone(filenames). That triggers MediaPlace's
 * ALT text / required fields prompts and reloads the list.
 */
(function () {
    'use strict';

    var INPUT_ID = 'filepond-mp3-upload-provider';
    var BATCH_KEY = 'mediaplaceBatch';
    var listenersAttached = false;
    var batchCounter = 0;
    var batches = {};

    function text(de, en) {
        return (document.documentElement.lang || '').toLowerCase().indexOf('de') === 0 ? de : en;
    }

    // The widget is hidden, so FilePond's own error display is not visible
    function notify(message) {
        window.alert(message);
    }

    // Validation errors come as {main, sub}, processing errors as server response {type, code, body}
    function errorText(error) {
        if (!error) return '';
        var main = typeof error.main === 'string' ? error.main
            : (typeof error.body === 'string' && error.body !== '' ? error.body : text('Unbekannter Fehler', 'Unknown error'));
        return main + (typeof error.sub === 'string' && error.sub !== '' ? ' (' + error.sub + ')' : '');
    }

    function isCancelled(error) {
        return !!error && (error.main === 'cancelled' || error.body === 'cancelled');
    }

    function waitForMP(cb, attemptsLeft) {
        if (window.MP && typeof window.MP.registerUploadProvider === 'function') {
            cb();
            return;
        }
        if (attemptsLeft <= 0) return;
        setTimeout(function () { waitForMP(cb, attemptsLeft - 1); }, 100);
    }

    function getPondInstance() {
        return (window.FilePondGlobal && window.FilePondGlobal.instances)
            ? window.FilePondGlobal.instances[INPUT_ID]
            : null;
    }

    function withPondInstance(cb, onFail, attemptsLeft) {
        var pond = getPondInstance();
        if (pond) {
            cb(pond);
            return;
        }
        if (attemptsLeft <= 0) {
            onFail();
            return;
        }
        setTimeout(function () { withPondInstance(cb, onFail, attemptsLeft - 1); }, 100);
    }

    function settle(pond, item, serverId) {
        var batchId = item && typeof item.getMetadata === 'function' ? item.getMetadata(BATCH_KEY) : null;
        var batch = batchId ? batches[batchId] : null;
        if (!batch || batch.done.indexOf(item.id) !== -1) return;

        batch.done.push(item.id);
        if (serverId) batch.filenames.push(serverId);
        if (batch.done.length < batch.total) return;

        delete batches[batchId];
        // Remove finished files so the next batch starts empty (maxFiles, processfiles)
        batch.done.forEach(function (id) { pond.removeFile(id); });
        batch.filenames.forEach(function (filename) {
            document.dispatchEvent(new CustomEvent('media:changed', { detail: { filename: filename } }));
        });
        if (typeof batch.onDone === 'function') {
            batch.onDone(batch.filenames);
        }
    }

    function attachListeners(pond) {
        if (listenersAttached) return;
        listenersAttached = true;

        // Rejected before upload (type, size, count)
        pond.on('addfile', function (error, item) {
            if (!error) return;
            notify(item.filename + ': ' + errorText(error));
            settle(pond, item, null);
        });
        pond.on('processfile', function (error, item) {
            // A cancelled metadata dialog is reported as error "cancelled": no message needed
            if (error && !isCancelled(error)) {
                notify(text('Upload fehlgeschlagen: ', 'Upload failed: ') + item.filename + ' – ' + errorText(error));
            }
            settle(pond, item, error ? null : item.serverId);
        });
        pond.on('processfileabort', function (item) {
            settle(pond, item, null);
        });
    }

    function handleMediaplaceUpload(payload) {
        var files = payload && payload.files;
        var catId = payload && payload.catId;
        var onDone = payload && payload.onDone;
        if (!files || !files.length) return;

        var input = document.getElementById(INPUT_ID);
        if (!input) {
            notify(text('Der FilePond-Upload ist nicht verfügbar. Bitte die Seite neu laden.', 'FilePond upload is not available. Please reload the page.'));
            return;
        }
        // -1 (collection / all media): the upload API falls back to the default category
        var cat = String(catId != null ? catId : 0);
        input.setAttribute('data-filepond-cat', cat);
        input.dataset.filepondCat = cat;

        withPondInstance(function (pond) {
            attachListeners(pond);
            var batchId = 'b' + (++batchCounter);
            var list = Array.prototype.slice.call(files);
            batches[batchId] = { total: list.length, done: [], filenames: [], onDone: onDone };
            var meta = {};
            meta[BATCH_KEY] = batchId;
            pond.addFiles(list.map(function (file) {
                return { source: file, options: { metadata: meta } };
            })).catch(function () {
                // Rejected files are settled in the addfile listener
            });
        }, function () {
            notify(text('Der FilePond-Upload ist nicht verfügbar. Bitte die Seite neu laden.', 'FilePond upload is not available. Please reload the page.'));
        }, 50);
    }

    waitForMP(function () {
        window.MP.registerUploadProvider('filepond', handleMediaplaceUpload);
    }, 100);
})();
