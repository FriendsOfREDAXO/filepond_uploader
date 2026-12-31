/**
 * Registers filepond_uploader as MediaPlace upload provider (MEDIAPLACE_UPLOAD_PROVIDERS in boot.php,
 * MP.registerUploadProvider() in mediaplace). MediaPlace hands dropped/selected files to us once
 * "FilePond" is the active upload provider in its settings.
 *
 * Files go into a hidden, persistent widget (#filepond-mp3-upload-provider, see boot.php) via
 * FilePondUploader.addFiles(), so the regular upload and metadata dialog pipeline is reused.
 * Each call is one batch: once every file is uploaded, rejected, failed or cancelled, the files are
 * removed from the hidden widget and MediaPlace gets the uploaded file names via onDone(filenames).
 * That triggers MediaPlace's ALT text / required fields prompts and reloads the list.
 */
(function () {
    'use strict';

    var INPUT_ID = 'filepond-mp3-upload-provider';

    function text(de, en) {
        return (document.documentElement.lang || '').toLowerCase().indexOf('de') === 0 ? de : en;
    }

    function unavailable() {
        window.alert(text('Der FilePond-Upload ist nicht verfügbar. Bitte die Seite neu laden.', 'FilePond upload is not available. Please reload the page.'));
    }

    function waitFor(test, cb, onFail, attemptsLeft) {
        if (test()) {
            cb();
            return;
        }
        if (attemptsLeft <= 0) {
            if (onFail) onFail();
            return;
        }
        setTimeout(function () { waitFor(test, cb, onFail, attemptsLeft - 1); }, 100);
    }

    function handleMediaplaceUpload(payload) {
        var files = payload && payload.files;
        var catId = payload && payload.catId;
        var onDone = payload && payload.onDone;
        if (!files || !files.length) return;

        var input = document.getElementById(INPUT_ID);
        if (!input) {
            unavailable();
            return;
        }
        // -1 (collection / all media): the upload API falls back to the default category
        input.dataset.filepondCat = String(catId != null ? catId : 0);

        waitFor(function () {
            return !!(window.FilePondUploader && window.FilePondUploader.addFiles);
        }, function () {
            window.FilePondUploader.addFiles(input, Array.prototype.slice.call(files), { clear: true }).then(function (result) {
                // The widget is hidden, so its own error display is not visible
                if (result.errors.length) {
                    window.alert(result.errors.map(function (error) {
                        return error.name + ': ' + (error.message || text('Upload fehlgeschlagen', 'Upload failed'));
                    }).join('\n'));
                }
                if (typeof onDone === 'function') {
                    onDone(result.filenames);
                }
            }, unavailable);
        }, unavailable, 50);
    }

    waitFor(function () {
        return !!(window.MP && typeof window.MP.registerUploadProvider === 'function');
    }, function () {
        window.MP.registerUploadProvider('filepond', handleMediaplaceUpload);
    }, null, 100);
})();
