/**
 * Loads the FilePond 5 widget (ES module). REDAXO 5 adds backend scripts as classic scripts,
 * so this small loader imports the module; the version query is passed on for cache busting.
 */
(function () {
    'use strict';

    var script = document.currentScript;
    var src = script && script.src ? script.src : '/assets/addons/filepond_uploader/filepond_widget.js';
    var query = src.indexOf('?') !== -1 ? src.slice(src.indexOf('?')) : '';
    var base = src.replace(/[^/?#]*(\?.*)?$/, '');

    import(base + 'filepond5_widget.js' + query).catch(function (error) {
        console.error('FilePond Uploader: widget could not be loaded', error);
    });
})();
