<?php

namespace FriendsOfRedaxo\FilePondUploader\Api;

use FriendsOfRedaxo\FilePondUploader\Config;
use FriendsOfRedaxo\FilePondUploader\Helper;
use FriendsOfRedaxo\FilePondUploader\MediaCleanup;
use FriendsOfRedaxo\FilePondUploader\MetadataWriter;
use FriendsOfRedaxo\FilePondUploader\RateLimit;
use GdImage;
use Throwable;
use rex;
use Exception;
use FriendsOfRedaxo\FilePondUploader\YcomAuthSettings;
use finfo;
use rex_api_exception;
use rex_api_function;
use rex_api_result;
use rex_backend_login;
use rex_clang;
use rex_config;
use rex_dir;
use rex_file;
use rex_i18n;
use rex_logger;
use rex_media;
use rex_media_cache;
use rex_media_service;
use rex_mediapool;
use rex_path;
use rex_plugin;
use rex_request;
use rex_response;
use rex_sql;
use rex_sql_exception;
use rex_string;
use rex_ycom_auth;
use rex_yform_manager_table;

class Upload extends rex_api_function
{
    use AuthorizesRequests;

    /** Obergrenze für Chunks pro Datei; zusätzlich begrenzt durch Maximalgröße / MIN_CHUNK_BYTES. */
    private const MAX_CHUNKS = 10000;

    /** Kleinste sinnvolle Chunk-Größe (Chunk-Größe ist in ganzen MB einstellbar). */
    private const MIN_CHUNK_BYTES = 256 * 1024;

    /** Gleichzeitig offene (vorbereitete) Uploads pro Session. */
    private const MAX_OPEN_UPLOADS = 20;

    /** Offene Uploads einer Session dürfen zusammen höchstens so viele Maximalgrößen belegen. */
    private const MAX_OPEN_BYTES_FACTOR = 4;

    /** Größte Metadaten eines Uploads (JSON aus dem Dialog) in Byte. */
    private const MAX_METADATA_BYTES = 65536;

    /** Größte Bildfläche, die GD serverseitig verarbeitet (Megapixel); größere Bilder bleiben unverändert. */
    private const GD_MAX_MEGAPIXEL = 50;

    /** Obergrenze für die serverseitige Bildverarbeitung (ImageMagick und GD). */
    private const MAX_PROCESS_MEGAPIXEL = 100;

    protected $published = true;
    protected string $chunksDir = '';
    protected string $metadataDir = '';

    // *** GLOBALE DEBUG-VARIABLE ***
    private bool $debug = false; // Standardmäßig: Debug-Meldungen deaktiviert

    public function __construct()
    {
        parent::__construct();
        // Verzeichnisse erstellen, falls sie nicht existieren
        $baseDir = rex_path::addonData('filepond_uploader', 'upload');

        $this->chunksDir = $baseDir . '/chunks';
        rex_dir::create($this->chunksDir);

        $this->metadataDir = $baseDir . '/metadata';
        rex_dir::create($this->metadataDir);
    }

    /**
     * Zentrale Methode für das Senden von JSON-Antworten
     * Stellt sicher, dass immer erst der Output Buffer geleert wird
     * und dass jede Antwort mit exit beendet wird.
     *
     * @param mixed $data Die zu sendenden Daten
     * @param int $statusCode HTTP-Statuscode
     * @return void Diese Methode kehrt nicht zurück (exit)
     */
    /**
     * @return never
     */
    protected function sendResponse(mixed $data, string $statusCode = '200'): void
    {
        rex_response::cleanOutputBuffers();
        // Status immer setzen: im Frontend kann die Seite bereits 404 gesetzt haben (z. B. YRewrite)
        rex_response::setStatus('200' === $statusCode ? rex_response::HTTP_OK : $statusCode);
        rex_response::sendJson($data);
        exit;
    }

    private function log(string $level, string $message): void
    {
        if ($this->debug) {
            $logger = rex_logger::factory();
            /** @phpstan-ignore psr3.interpolated */
            $logger->log($level, 'FILEPOND: {message}', ['message' => $message]);
        }
    }

    public function execute(): rex_api_result
    {
        try {
            $this->authorize();

            $categoryId = rex_request('category_id', 'int', 0);
            match (rex_request('func', 'string', '')) {
                'prepare' => $this->sendResponse($this->handlePrepare()),
                'upload' => $this->sendResponse($this->handleUpload($this->checkCategory($categoryId))),
                'chunk-upload' => $this->handleChunkUpload(),
                'finalize-upload' => $this->sendResponse($this->handleFinalizeUpload($this->checkCategory($categoryId))),
                'delete' => $this->handleDelete(),
                'cancel' => $this->handleCancel(),
                'cleanup' => $this->sendResponse($this->handleCleanup()),
                default => throw new rex_api_exception('Invalid function'),
            };
        } catch (Throwable $e) {
            // Abgelehnte Anfragen (rex_api_exception) sind erwartbar und landen nicht im Systemlog
            if (!$e instanceof rex_api_exception) {
                rex_logger::logException($e);
            }
            // Nur eigene Meldungen nach aussen geben, keine Pfade oder Interna
            $this->sendResponse(['error' => $e instanceof rex_api_exception ? $e->getMessage() : 'Upload failed'], rex_response::HTTP_FORBIDDEN);
        }
    }

    /** Größte erlaubte Dateigröße in Byte: globale Einstellung, ggf. enger durch das Feld. */
    protected function maxFilesize(): int
    {
        $maxMb = Config::int('max_filesize', 200);
        if ($this->policyMaxFilesizeMb > 0) {
            $maxMb = min($maxMb, $this->policyMaxFilesizeMb);
        }

        return $maxMb * 1024 * 1024;
    }

    /**
     * @return array{fileId: string, status: string}
     */
    protected function handlePrepare(): array
    {
        // Diese Methode wird aufgerufen, bevor ein Upload beginnt
        // Hier werden Metadaten gespeichert und ein eindeutiger fileId zurückgegeben

        self::collectGarbage();
        $this->ensureDiskSpace();
        $this->ensureOpenUploadLimit();

        $metadataRaw = rex_post('metadata', 'string', '{}');
        if (strlen($metadataRaw) > self::MAX_METADATA_BYTES) {
            throw new rex_api_exception('Metadata too large');
        }
        $metadata = json_decode($metadataRaw, true);
        $metadata = is_array($metadata) ? $metadata : [];
        $fileName = rex_request('fileName', 'string', '');
        $fieldName = rex_request('fieldName', 'string', 'filepond');

        if ('' === $fileName) {
            throw new rex_api_exception('Missing filename');
        }

        $fileId = uniqid('filepond_', true);
        $this->rememberPrepared($fileId);

        // Speichere den originalen Dateinamen für später
        $originalFileName = $fileName;

        // Eigene Normalisierung, die die Dateiendung behält
        $fileName = $this->normalizeFilename($fileName);
        $this->log('info', "Preparing upload for $fileName with ID $fileId");

        // Verzeichnis für Metadaten sicherstellen
        if (!rex_dir::create($this->metadataDir)) {
            rex_logger::factory()->error('FilePond: Metadaten-Verzeichnis konnte nicht angelegt werden');
            throw new rex_api_exception('Upload failed');
        }

        // Metadaten speichern
        $metaFile = $this->metadataDir . '/' . $fileId . '.json';
        $metaData = [
            'metadata' => $metadata,
            'fileName' => $fileName,
            'originalFileName' => $originalFileName,
            'fieldName' => $fieldName,
            'timestamp' => time(),
        ];

        if (!rex_file::put($metaFile, (string) json_encode($metaData))) {
            rex_logger::factory()->error('FilePond: Metadaten-Datei konnte nicht geschrieben werden');
            throw new rex_api_exception('Upload failed');
        }

        // Erfolg zurückgeben
        return [
            'fileId' => $fileId,
            'status' => 'ready',
        ];
    }

    /**
     * Normalisiert einen Dateinamen, während die Dateiendung beibehalten wird.
     */
    /** Ersetzt Punkte im Basisnamen durch Unterstriche, die Endung bleibt. */
    protected static function withoutInnerDots(string $filename): string
    {
        $extension = pathinfo($filename, PATHINFO_EXTENSION);
        $basename = str_replace('.', '_', pathinfo($filename, PATHINFO_FILENAME));

        return '' !== $extension ? $basename . '.' . $extension : $basename;
    }

    protected function normalizeFilename(string $filename): string
    {
        // Dateiendung extrahieren
        $extension = pathinfo($filename, PATHINFO_EXTENSION);
        $basename = pathinfo($filename, PATHINFO_FILENAME);

        // Basename normalisieren mit rex_string::normalize
        $normalizedBasename = rex_string::normalize($basename);

        // Wenn eine Endung vorhanden ist, wieder anhängen
        if ('' !== $extension) {
            return $normalizedBasename . '.' . $extension;
        }

        return $normalizedBasename;
    }

    /**
     * Speichert einen einzelnen Chunk. Zusammengeführt wird erst in handleFinalizeUpload().
     * Größe, Chunk-Anzahl und Feldgrenzen werden schon hier geprüft, damit abgelehnte Uploads
     * keinen Speicherplatz belegen.
     *
     * @return never
     */
    protected function handleChunkUpload(): void
    {
        $fileId = $this->requireFileId();
        $chunkIndex = rex_request('chunkIndex', 'int', -1);
        $totalChunks = rex_request('totalChunks', 'int', 0);

        $metaFile = $this->metadataDir . '/' . $fileId . '.json';
        $metaData = is_file($metaFile) ? json_decode((string) rex_file::get($metaFile), true) : null;
        if (!is_array($metaData)) {
            throw new rex_api_exception('Upload was not prepared');
        }

        // Kategorie und Feldgrenzen wie beim Abschluss, die Maximalgröße gilt ab dem ersten Chunk
        $categoryId = $this->checkCategory(rex_request('category_id', 'int', 0));
        $maxSize = $this->maxFilesize();
        $maxChunks = min(self::MAX_CHUNKS, intdiv($maxSize, self::MIN_CHUNK_BYTES) + 1);
        if ($totalChunks < 1 || $totalChunks > $maxChunks || $chunkIndex < 0 || $chunkIndex >= $totalChunks) {
            throw new rex_api_exception('Invalid chunk index');
        }

        // Chunk-Anzahl und Upload-Regeln aus dem ersten Chunk festhalten, spätere Abweichungen ablehnen
        $policy = $this->chunkPolicyKey($categoryId);
        if (isset($metaData['chunks'])) {
            if (!is_array($metaData['chunks']) || ($metaData['chunks']['total'] ?? null) !== $totalChunks || ($metaData['chunks']['policy'] ?? null) !== $policy) {
                throw new rex_api_exception('Invalid chunk index');
            }
        } else {
            $metaData['chunks'] = ['total' => $totalChunks, 'policy' => $policy];
            if (!rex_file::put($metaFile, (string) json_encode($metaData))) {
                throw new rex_api_exception('Upload failed');
            }
        }

        $file = rex_request::files(rex_request('fieldName', 'string', 'filepond'), 'array', []);
        if (!isset($file['tmp_name']) || '' === $file['tmp_name'] || !is_uploaded_file($file['tmp_name'])) {
            throw new rex_api_exception('No file chunk uploaded');
        }

        // Parallele Chunks desselben Uploads nacheinander prüfen und ablegen (Größenprüfung)
        $lock = @fopen($metaFile, 'r');
        if (false !== $lock) {
            flock($lock, LOCK_EX);
        }
        try {
            $chunkSize = (int) filesize($file['tmp_name']);
            $chunkDir = $this->chunksDir . '/' . $fileId;
            // Alle Chunks vor dem letzten sind gleich groß: deren Ende darf die Maximalgröße nicht überschreiten
            $isLast = $chunkIndex === $totalChunks - 1;
            if ($chunkSize > $maxSize
                || (!$isLast && ($chunkIndex + 1) * $chunkSize > $maxSize)
                || self::directorySize($chunkDir, (string) $chunkIndex) + $chunkSize > $maxSize) {
                // Zu große Uploads sofort verwerfen, nicht erst beim Aufräumen
                rex_dir::delete($chunkDir);
                rex_file::delete($metaFile);
                throw new rex_api_exception('File too large');
            }
            if ('token' !== $this->caller && $this->openUploadBytes() + $chunkSize > $maxSize * self::MAX_OPEN_BYTES_FACTOR) {
                throw new rex_api_exception('Too many uploads in progress');
            }
            $this->ensureDiskSpace();

            if (!rex_dir::create($chunkDir) || !move_uploaded_file($file['tmp_name'], $chunkDir . '/' . $chunkIndex)) {
                throw new rex_api_exception('Could not store chunk');
            }
        } finally {
            if (false !== $lock) {
                flock($lock, LOCK_UN);
                fclose($lock);
            }
        }
        // Laufende Uploads gelten nicht als verwaist
        @touch($metaFile);

        $this->sendResponse([
            'status' => 'chunk-success',
            'chunkIndex' => $chunkIndex,
            'remaining' => $totalChunks - $chunkIndex - 1,
        ]);
    }

    /** Kennung der Upload-Regeln (Kategorie, Feldgrenzen, Aufrufer), an die ein Chunk-Upload gebunden ist. */
    protected function chunkPolicyKey(int $categoryId): string
    {
        return hash('sha256', implode('|', [$this->caller, $categoryId, $this->policyTypes, $this->policyMaxFilesizeMb]));
    }

    /** Summe der Dateigrößen in einem Ordner, optional ohne eine Datei. */
    protected static function directorySize(string $dir, string $except = ''): int
    {
        $size = 0;
        foreach (glob($dir . '/*') ?: [] as $file) {
            if (basename($file) !== $except && is_file($file)) {
                $size += (int) filesize($file);
            }
        }

        return $size;
    }

    /** Belegter Platz aller offenen Chunk-Uploads der Session. */
    protected function openUploadBytes(): int
    {
        $bytes = 0;
        foreach ($this->preparedInSession() as $fileId) {
            if (Helper::isValidFileId($fileId)) {
                $bytes += self::directorySize($this->chunksDir . '/' . $fileId);
            }
        }

        return $bytes;
    }

    /** Begrenzt die gleichzeitig offenen Uploads einer Session (API-Token-Clients haben keine). */
    protected function ensureOpenUploadLimit(): void
    {
        if ('token' === $this->caller) {
            return;
        }

        $open = 0;
        $since = time() - 3600;
        foreach ($this->preparedInSession() as $fileId) {
            $metaFile = $this->metadataDir . '/' . $fileId . '.json';
            if (Helper::isValidFileId($fileId) && is_file($metaFile) && (int) @filemtime($metaFile) > $since) {
                ++$open;
            }
        }
        if ($open >= self::MAX_OPEN_UPLOADS) {
            throw new rex_api_exception('Too many uploads in progress');
        }
    }

    /**
     * Lehnt Uploads ab, wenn der freie Speicher knapp wird: mindestens die doppelte Maximalgröße
     * bzw. die Einstellung `min_free_disk_mb` muss frei bleiben.
     */
    protected function ensureDiskSpace(): void
    {
        if (!function_exists('disk_free_space')) {
            return;
        }
        $free = @disk_free_space($this->chunksDir);
        if (false === $free) {
            return;
        }

        $required = max(2 * $this->maxFilesize(), Config::int('min_free_disk_mb', 0) * 1024 * 1024);
        if ($free < $required) {
            rex_logger::factory()->warning('FilePond: Upload abgelehnt, zu wenig freier Speicherplatz');
            throw new rex_api_exception('Not enough disk space');
        }
    }

    /**
     * fileId aus dem Request: nur das Format aus handlePrepare() (geht in Dateipfade ein) und nur
     * Uploads, die diese Session vorbereitet hat. API-Token-Clients haben keine Session.
     */
    protected function requireFileId(): string
    {
        $fileId = rex_request('fileId', 'string', '');
        if (!Helper::isValidFileId($fileId) || ('token' !== $this->caller && !$this->isOwnPrepared($fileId))) {
            throw new rex_api_exception('Invalid fileId');
        }

        return $fileId;
    }

    /**
     * @return array{status: string, filename: string}
     */
    protected function handleUpload(int $categoryId): array
    {
        // Standard-Upload (kleine Dateien ohne Chunks)
        // Dynamischen Feldnamen nutzen, Fallback auf 'filepond'
        $fieldName = rex_request('fieldName', 'string', 'filepond');
        $file = rex_request::files($fieldName, 'array', []);
        if (!isset($file['tmp_name']) || '' === $file['tmp_name']) {
            // Fallback: Versuche Default-Feldname 'filepond' falls dynamischer Name nicht funktioniert
            if ('filepond' !== $fieldName) {
                $file = rex_request::files('filepond', 'array', []);
            }
            if (!isset($file['tmp_name']) || '' === $file['tmp_name']) {
                throw new rex_api_exception('No file uploaded');
            }
        }

        // Keine weiteren Punkte vor der Endung (z. B. "datei.php.jpg"), den Rest regelt der Medienpool
        $file['name'] = self::withoutInnerDots((string) ($file['name'] ?? ''));

        $fileId = rex_request('fileId', 'string', '');

        // Metadaten aus der Vorbereitungsphase laden
        $metadata = [];
        if (Helper::isValidFileId($fileId) && ('token' === $this->caller || $this->isOwnPrepared($fileId))) {
            $metaFile = $this->metadataDir . '/' . $fileId . '.json';
            if (file_exists($metaFile)) {
                $fileContent = rex_file::get($metaFile);
                $metaData = (null !== $fileContent) ? json_decode($fileContent, true) : [];
                $metadata = is_array($metaData) ? ($metaData['metadata'] ?? []) : [];

                // Metadatendatei löschen, da wir sie jetzt verarbeitet haben
                rex_file::delete($metaFile);
            }
        }

        $file['metadata'] = $metadata;

        try {
            /** @var array{name: string, tmp_name: string, type: string, size: int, metadata?: array<string, mixed>} $file */
            $result = $this->processUploadedFile($file, $categoryId);
            return [
                'status' => 'success',
                'filename' => $result,
            ];
        } catch (Exception $e) {
            $this->log('error', 'Upload error: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * @param array{name: string, tmp_name: string, type: string, size: int, metadata?: array<string, mixed>} $file
     */
    protected function processUploadedFile(array $file, int $categoryId): string
    {
        $this->log('info', 'Processing file: ' . $file['name']);

        $replaceFileId = rex_request('replace_file_id', 'int', 0);

        if ($file['size'] > $this->maxFilesize()) {
            throw new rex_api_exception('File too large');
        }

        if (!is_file($file['tmp_name'])) {
            throw new rex_api_exception('Upload failed');
        }

        // Sicherstellen, dass der Dateiname eine Erweiterung hat
        $fileExtension = strtolower(pathinfo($file['name'], PATHINFO_EXTENSION));
        if ('' === $fileExtension) {
            $this->log('warning', "Missing file extension in: {$file['name']}");
            // Versuche, die Erweiterung aus dem MIME-Typ abzuleiten
            $mimeExtensionMap = [
                // Bilder
                'image/jpeg' => 'jpg',
                'image/pjpeg' => 'jpg',
                'image/png' => 'png',
                'image/gif' => 'gif',
                'image/webp' => 'webp',
                'image/avif' => 'avif',
                'image/tiff' => 'tiff',
                'image/svg+xml' => 'svg',
                'application/postscript' => 'eps',

                // Dokumente
                'application/pdf' => 'pdf',
                'application/rtf' => 'rtf',
                'text/plain' => 'txt',
                'application/octet-stream' => 'bin',

                // Microsoft Office
                'application/msword' => 'doc',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document' => 'docx',
                'application/vnd.ms-excel' => 'xls',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' => 'xlsx',
                'application/vnd.ms-powerpoint' => 'ppt',
                'application/vnd.openxmlformats-officedocument.presentationml.presentation' => 'pptx',
                'application/vnd.openxmlformats-officedocument.presentationml.template' => 'potx',
                'application/vnd.openxmlformats-officedocument.presentationml.slideshow' => 'ppsx',

                // Archive
                'application/x-zip-compressed' => 'zip',
                'application/zip' => 'zip',
                'application/x-gzip' => 'gz',
                'application/x-tar' => 'tar',

                // Audio/Video
                'video/quicktime' => 'mov',
                'audio/mpeg' => 'mp3',
                'video/mpeg' => 'mpg',
                'video/mp4' => 'mp4',
            ];

            $detectedMimeType = rex_file::mimeType($file['tmp_name']);
            if (isset($mimeExtensionMap[$detectedMimeType])) {
                $fileExtension = $mimeExtensionMap[$detectedMimeType];
                $file['name'] = $file['name'] . '.' . $fileExtension;
                $this->log('info', "Added file extension based on MIME type: {$file['name']}");
            }
            // throw new rex_api_exception('Dateiendung konnte nicht erkannt werden');
        }

        // MIME-Typ aus dem Inhalt bestimmen (der Client-Wert ist bei Chunk-Uploads nicht vorhanden)
        {
            // Dateityp neu bestimmen mit rex_file::mimeType (genauer als finfo)
            $detectedMimeType = rex_file::mimeType($file['tmp_name']);
            $this->log('debug', "MIME detection: extension=$fileExtension, original={$file['type']}, detected=$detectedMimeType");

            // Den erkannten MIME-Typ verwenden
            if (null !== $detectedMimeType) {
                $file['type'] = $detectedMimeType;
                $this->log('info', "Using detected MIME type: {$file['type']}");
            }

            // Wenn der MIME-Typ immer noch nicht richtig ist, aus dem Mediapool die erlaubten MIME-Types holen
            $allowedMimeTypes = rex_mediapool::getAllowedMimeTypes();
            if (isset($allowedMimeTypes[$fileExtension]) && !in_array($file['type'], $allowedMimeTypes[$fileExtension], true)) {
                // Ersten erlaubten MIME-Typ für diese Dateiendung verwenden
                $file['type'] = $allowedMimeTypes[$fileExtension][0];
                $this->log('info', "Corrected MIME type to {$file['type']} based on mediapool configuration");
            }
        }

        // Bei Validierung zunächst prüfen, ob die Dateiendung überhaupt erlaubt ist
        if (!rex_mediapool::isAllowedExtension($file['name'])) {
            $this->log('error', "File extension not allowed: .$fileExtension");
            throw new rex_api_exception('File type not allowed');
        }

        // Dann prüfen, ob der MIME-Typ zur Dateiendung passt
        if (!rex_mediapool::isAllowedMimeType($file['tmp_name'], $file['name'])) {
            $this->log('error', "File MIME type not allowed: {$file['type']} for extension .$fileExtension");
            throw new rex_api_exception('File type not allowed');
        }

        if ('' !== $this->policyTypes && !Helper::isTypeAllowed($this->policyTypes, $file['name'], $file['type'])) {
            $this->log('error', "File type not allowed by field: {$file['type']}");
            throw new rex_api_exception('File type not allowed');
        }

        // Ohne Feldgrenzen gelten die erlaubten Dateitypen aus den Einstellungen (Ersetzen im
        // Medienpool behält ohnehin den Typ der vorhandenen Datei)
        $globalTypes = Config::string('allowed_types');
        if ('' === $this->policyTypes && $replaceFileId <= 0 && '' !== $globalTypes && !Helper::isTypeAllowed($globalTypes, $file['name'], $file['type'])) {
            $this->log('error', "File type not allowed by settings: {$file['type']}");
            throw new rex_api_exception('File type not allowed');
        }

        if ($replaceFileId > 0) {
            return $this->replaceExistingMediaFile($replaceFileId, $file);
        }

        // Bildoptimierung für unterstützte Formate (keine GIFs)
        // Nur wenn serverseitige Bildverarbeitung aktiviert ist
        $serverImageProcessing = Config::isEnabled('server_image_processing');
        if ($serverImageProcessing && str_starts_with($file['type'], 'image/') && 'image/gif' !== $file['type']) {
            $this->processImage($file['tmp_name']);
        }

        $originalName = $file['name'];

        $metadata = $file['metadata'] ?? [];
        $skipMeta = '1' === rex_request('skipMeta', 'string', '');

        if ($categoryId < 0) {
            $categoryId = (int) rex_config::get('filepond_uploader', 'category_id', 0);
        }

        $data = [
            'title' => isset($metadata['title']) && is_string($metadata['title']) ? $metadata['title'] : rex_string::normalize(pathinfo($originalName, PATHINFO_FILENAME)),
            'category_id' => $categoryId,
            'file' => [
                'name' => $originalName,
                'tmp_name' => $file['tmp_name'],
                'type' => $file['type'],
                'size' => $file['size'],
            ],
        ];

        // Gäste: Obergrenze je IP-Adresse, eine neue Session setzt sie nicht zurück
        if ('frontend' === $this->caller && !RateLimit::consume('upload_ip', hash('sha256', (string) rex_server('REMOTE_ADDR', 'string', '')), max(1, Config::int('frontend_upload_limit', 60)), 3600)) {
            throw new rex_api_exception('Too many uploads, please try again later');
        }

        try {
            $result = rex_media_service::addMedia($data, true);
            if ($result['ok']) {
                if (!$skipMeta && [] !== $metadata) {
                    MetadataWriter::apply($result['filename'], $metadata, 'frontend' === $this->caller);
                }

                $this->applyYcomMediaAuthDefaults($result['filename']);
                $this->rememberUpload($result['filename']);

                return $result['filename'];
            }

            throw new rex_api_exception(implode(', ', $result['messages']));
        } catch (rex_api_exception $e) {
            throw $e;
        } catch (Throwable $e) {
            rex_logger::logException($e);
            throw new rex_api_exception('Upload failed');
        }
    }

    /**
     * Ersetzt eine bestehende Mediapool-Datei über rex_media_service::updateMedia.
     *
     * @param array{name: string, tmp_name: string, type: string, size: int, metadata?: array<string, mixed>} $file
     */
    protected function replaceExistingMediaFile(int $fileId, array $file): string
    {
        $media = rex_media::forId($fileId);
        if (null === $media) {
            throw new rex_api_exception(rex_i18n::msg('pool_file_not_found'));
        }

        $user = rex::getUser();
        if (!$user || !$user->getComplexPerm('media')->hasCategoryPerm($media->getCategoryId())) {
            throw new rex_api_exception(rex_i18n::msg('filepond_no_permission'));
        }

        $data = [
            'category_id' => $media->getCategoryId(),
            'title' => $media->getTitle(),
            'file' => [
                'name' => $file['name'],
                'tmp_name' => $file['tmp_name'],
                'error' => 0,
            ],
        ];

        $result = rex_media_service::updateMedia($media->getFileName(), $data);
        if (!isset($result['filename'])) {
            throw new rex_api_exception('Replace media failed');
        }

        return (string) $result['filename'];
    }

    /**
     * Wendet die in der Backend-Session hinterlegten YCom-Media-Auth-Defaults
     * auf die soeben hochgeladene Datei an. Voraussetzung: ycom/media_auth
     * Plugin verfügbar, Feature aktiviert und der eingeloggte Backend-User
     * besitzt die Permission.
     *
     * Quelle der Default-Werte:
     *  1. Direkte POST-Parameter (`ycom_auth_type`, `ycom_group_type`, `ycom_groups[]`),
     *     falls der Upload sie selbst mitliefert (robuster gegen Race-Conditions
     *     und stale Session-Daten).
     *  2. Sonst Session-Defaults aus YcomAuthSettings::getSessionDefaults().
     */
    protected function applyYcomMediaAuthDefaults(string $filename): void
    {
        if ('' === $filename) {
            return;
        }
        if (!YcomAuthSettings::isEnabled()) {
            $this->log('info', 'YCom auth defaults skipped: feature disabled or ycom/media_auth missing');
            return;
        }
        if (!rex_backend_login::hasSession()) {
            $this->log('info', 'YCom auth defaults skipped: no backend session (frontend upload)');
            return;
        }
        if (!YcomAuthSettings::userMayManage(rex::getUser())) {
            $this->log('info', 'YCom auth defaults skipped: user lacks permission filepond_uploader[ycom_media_auth]');
            return;
        }

        // Bevorzugt POST-Werte aus dem aktuellen Upload, sonst Session-Fallback.
        $hasPostAuth = null !== rex_request('ycom_auth_type', 'string', null);
        if ($hasPostAuth) {
            $authType = 1 === rex_request('ycom_auth_type', 'int', 0) ? 1 : 0;
            $groupType = rex_request('ycom_group_type', 'int', 0);
            $groupsRaw = rex_request('ycom_groups', 'array', []);
            $groups = [];
            foreach ($groupsRaw as $g) {
                $gid = (int) $g;
                if ($gid > 0) {
                    $groups[] = $gid;
                }
            }
            $defaults = [
                'ycom_auth_type' => $authType,
                'ycom_group_type' => $groupType,
                'ycom_groups' => $groups,
            ];
        } else {
            $defaults = YcomAuthSettings::getSessionDefaults();
        }

        try {
            $sql = rex_sql::factory();
            $sql->setTable(rex::getTable('media'));
            $sql->setWhere(['filename' => $filename]);
            $sql->setValue('ycom_auth_type', $defaults['ycom_auth_type']);

            if (YcomAuthSettings::isGroupSupportAvailable()) {
                $sql->setValue('ycom_group_type', $defaults['ycom_group_type']);
                $sql->setValue('ycom_groups', implode(',', $defaults['ycom_groups']));
            }

            $sql->update();
            rex_media_cache::delete($filename);
            $this->log('info', sprintf(
                'YCom auth defaults applied to %s (auth_type=%d, group_type=%d, groups=[%s], source=%s)',
                $filename,
                $defaults['ycom_auth_type'],
                $defaults['ycom_group_type'],
                implode(',', $defaults['ycom_groups']),
                $hasPostAuth ? 'POST' : 'SESSION'
            ));
        } catch (rex_sql_exception $e) {
            rex_logger::logException($e);
        }
    }

    /**
     * Serverseitige Bildoptimierung: auf max_pixel verkleinern und EXIF-Orientierung einrechnen.
     * Bilder ohne nötige Änderung bleiben unangetastet (keine erneute Kompression).
     */
    protected function processImage(string $tmpFile): void
    {
        $maxPixel = Config::int('max_pixel', 2100);
        $quality = max(10, min(100, Config::int('image_quality', 90)));
        $fixOrientation = Config::isEnabled('fix_exif_orientation');

        $imageInfo = @getimagesize($tmpFile);
        if (false === $imageInfo) {
            return;
        }

        [$width, $height, $type] = $imageInfo;
        if (!in_array($type, [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP], true)) {
            return;
        }
        // Extrem große Bilder (z. B. kleine Datei mit riesigen Abmessungen) gar nicht erst dekodieren
        if ($width * $height > self::MAX_PROCESS_MEGAPIXEL * 1000000) {
            $this->log('warning', 'Image too large for processing, left unchanged');

            return;
        }

        $needsResize = $width > $maxPixel || $height > $maxPixel;
        $orientation = $fixOrientation ? $this->exifOrientation($tmpFile, $type) : 1;
        if (!$needsResize && 1 === $orientation) {
            return;
        }

        $convertBin = self::findImageMagickBinary();
        if (null !== $convertBin) {
            $this->processImageWithImageMagick($tmpFile, $convertBin, $maxPixel, $quality, $needsResize, $type);

            return;
        }

        $this->processImageWithGD($tmpFile, $maxPixel, $quality, $orientation, $type);
    }

    /** ImageMagick-Binary, einmal pro Request ermittelt; null ohne exec() oder ImageMagick. */
    protected static function findImageMagickBinary(): ?string
    {
        static $binary = false;
        if (false !== $binary) {
            return $binary;
        }

        $binary = null;
        if (!function_exists('exec')) {
            return null;
        }

        foreach (['magick', '/usr/bin/convert', '/usr/local/bin/convert', '/opt/homebrew/bin/convert', 'convert'] as $path) {
            $output = [];
            $returnCode = 1;
            @exec(escapeshellcmd($path) . ' -version 2>&1', $output, $returnCode);
            if (0 === $returnCode && str_contains(implode(' ', $output), 'ImageMagick')) {
                $binary = $path;
                break;
            }
        }

        return $binary;
    }

    /**
     * Verkleinern und Orientierung einrechnen. Der Farbprofil (ICC) bleibt erhalten, übrige
     * Metadaten (EXIF inkl. GPS) werden entfernt; die Orientierung ist danach eingerechnet.
     */
    protected function processImageWithImageMagick(string $tmpFile, string $convertBin, int $maxPixel, int $quality, bool $needsResize, int $type): void
    {
        // Ressourcen begrenzen, damit ein präpariertes Bild den Server nicht auslastet
        $cmd = escapeshellcmd($convertBin)
            . ' -limit memory 256MiB -limit map 512MiB -limit area 128MP -limit disk 1GiB -limit time 60'
            . ' ' . escapeshellarg($tmpFile) . ' -auto-orient';
        if ($needsResize) {
            $cmd .= ' -resize ' . escapeshellarg($maxPixel . 'x' . $maxPixel . '>');
        }
        // -quality bedeutet bei PNG Kompressionsstufe/Filter, nicht Qualität
        if (IMAGETYPE_PNG !== $type) {
            $cmd .= ' -quality ' . $quality;
        }
        $cmd .= ' +profile ' . escapeshellarg('!icc,*') . ' ' . escapeshellarg($tmpFile);

        $output = [];
        $returnCode = 0;
        exec($cmd . ' 2>&1', $output, $returnCode);

        if (0 !== $returnCode) {
            $this->log('error', 'ImageMagick error: ' . implode(' ', $output));
        }
    }

    /** GD-Fallback: Orientierung und Verkleinerung im Speicher, einmal speichern. */
    protected function processImageWithGD(string $tmpFile, int $maxPixel, int $quality, int $orientation, int $type): void
    {
        // Sehr große Bilder nicht dekodieren (Speicherbedarf ca. 4–5 Byte je Pixel)
        $size = @getimagesize($tmpFile);
        if (false === $size || $size[0] * $size[1] > self::GD_MAX_MEGAPIXEL * 1000000) {
            $this->log('warning', 'Image too large for GD processing, left unchanged');

            return;
        }

        $image = match ($type) {
            IMAGETYPE_JPEG => @imagecreatefromjpeg($tmpFile),
            IMAGETYPE_PNG => @imagecreatefrompng($tmpFile),
            IMAGETYPE_WEBP => function_exists('imagecreatefromwebp') ? @imagecreatefromwebp($tmpFile) : false,
            default => false,
        };
        if (false === $image) {
            return;
        }

        $image = $this->applyOrientation($image, $orientation);
        if (null === $image) {
            return;
        }

        $width = imagesx($image);
        $height = imagesy($image);
        $hasAlpha = IMAGETYPE_JPEG !== $type;

        if ($width > $maxPixel || $height > $maxPixel) {
            $scale = $maxPixel / max($width, $height);
            $newWidth = max(1, (int) round($width * $scale));
            $newHeight = max(1, (int) round($height * $scale));

            $resized = imagecreatetruecolor($newWidth, $newHeight);
            if ($hasAlpha) {
                imagealphablending($resized, false);
                imagesavealpha($resized, true);
                $transparent = imagecolorallocatealpha($resized, 255, 255, 255, 127);
                if (false !== $transparent) {
                    imagefilledrectangle($resized, 0, 0, $newWidth, $newHeight, $transparent);
                }
            }
            imagecopyresampled($resized, $image, 0, 0, 0, 0, $newWidth, $newHeight, $width, $height);
            $image = $resized;
        } elseif ($hasAlpha) {
            imagesavealpha($image, true);
        }

        $saved = match ($type) {
            IMAGETYPE_JPEG => imagejpeg($image, $tmpFile, $quality),
            // PNG ist verlustfrei, Stufe 6 = zlib-Standard
            IMAGETYPE_PNG => imagepng($image, $tmpFile, 6),
            IMAGETYPE_WEBP => imagewebp($image, $tmpFile, $quality),
            default => false,
        };
        if (!$saved) {
            $this->log('error', 'Could not save processed image');
        }
    }

    /** EXIF-Orientierung (1–8) eines JPEGs, 1 wenn keine oder nicht lesbar. */
    protected function exifOrientation(string $tmpFile, int $type): int
    {
        if (IMAGETYPE_JPEG !== $type || !function_exists('exif_read_data')) {
            return 1;
        }

        $exif = @exif_read_data($tmpFile);
        $orientation = is_array($exif) && isset($exif['Orientation']) ? (int) $exif['Orientation'] : 1;

        return $orientation >= 1 && $orientation <= 8 ? $orientation : 1;
    }

    /** Dreht/spiegelt ein GD-Bild gemäß EXIF-Orientierung. */
    protected function applyOrientation(GdImage $image, int $orientation): ?GdImage
    {
        if (in_array($orientation, [2, 4, 5, 7], true)) {
            $flipped = imageflip($image, in_array($orientation, [2, 7], true) ? IMG_FLIP_HORIZONTAL : IMG_FLIP_VERTICAL);
            if (!$flipped) {
                return null;
            }
        }

        $angle = match ($orientation) {
            3 => 180,
            5, 6, 7 => -90,
            8 => 90,
            default => 0,
        };
        if (0 === $angle) {
            return $image;
        }

        $rotated = imagerotate($image, $angle, 0);

        return false === $rotated ? null : $rotated;
    }

    /**
     * Löscht eine Datei, die der Aufrufer selbst hochgeladen hat (oder für deren Kategorie er
     * als Backend-User Rechte hat) und die in keinem filepond-Feld verwendet wird.
     *
     * @return never
     */
    protected function handleDelete(): void
    {
        $filename = trim(rex_request('filename', 'string', ''));
        $media = '' === $filename ? null : rex_media::get($filename);
        if (null === $media) {
            $this->sendResponse(['status' => 'success']);
        }

        $mayDelete = $this->isOwnUpload($filename)
            || ('backend' === $this->caller && $this->backendUser?->getComplexPerm('media')->hasCategoryPerm($media->getCategoryId()));
        if (!$mayDelete) {
            throw new rex_api_exception('No permission to delete this file');
        }

        if (!MediaCleanup::isUsedInFilepondField($filename)) {
            rex_media_service::deleteMedia($filename);
        }

        $this->sendResponse(['status' => 'success']);
    }

    /**
     * Verwirft einen abgebrochenen Upload der eigenen Session (Chunks und Metadaten).
     *
     * @return never
     */
    protected function handleCancel(): void
    {
        $fileId = $this->requireFileId();
        rex_dir::delete($this->chunksDir . '/' . $fileId);
        rex_file::delete($this->metadataDir . '/' . $fileId . '.json');

        $this->sendResponse(['status' => 'success']);
    }

    /**
     * Aufräumen auf Admin-Anforderung (Einstellungen → System).
     *
     * @return array{status: string, message: string}
     */
    public function handleCleanup(): array
    {
        $user = rex_backend_login::createUser();
        if (null === $user || !$user->isAdmin()) {
            throw new rex_api_exception('Unauthorized: Admin privileges required');
        }

        $removed = self::removeStaleTempFiles(3600);

        return [
            'status' => 'success',
            'message' => rex_i18n::rawMsg('filepond_maintenance_cleanup_result', $removed['chunks'], $removed['metadata'] + $removed['parts']),
        ];
    }

    /**
     * Entfernt Reste abgebrochener Uploads (Chunk-Ordner, Metadaten, .part-Dateien), die älter als
     * $maxAge Sekunden sind. Laufende Chunk-Uploads aktualisieren die Ordnerzeit mit jedem Chunk.
     *
     * @return array{chunks: int, metadata: int, parts: int}
     */
    public static function removeStaleTempFiles(int $maxAge): array
    {
        $expire = time() - $maxAge;
        $base = rex_path::addonData('filepond_uploader', 'upload');
        $isStale = static fn (string $path): bool => false !== ($mtime = @filemtime($path)) && $mtime < $expire;
        $removed = ['chunks' => 0, 'metadata' => 0, 'parts' => 0];

        foreach (glob($base . '/chunks/filepond_*', GLOB_ONLYDIR) ?: [] as $dir) {
            if ($isStale($dir) && rex_dir::delete($dir)) {
                ++$removed['chunks'];
            }
        }
        foreach (glob($base . '/metadata/filepond_*.json') ?: [] as $file) {
            if ($isStale($file) && rex_file::delete($file)) {
                ++$removed['metadata'];
            }
        }
        foreach (glob($base . '/filepond_*.part') ?: [] as $file) {
            if ($isStale($file) && rex_file::delete($file)) {
                ++$removed['parts'];
            }
        }

        return $removed;
    }

    /**
     * Automatisches Aufräumen, höchstens alle 15 Minuten. Laufende Chunk-Uploads aktualisieren
     * Ordner und Metadaten mit jedem Chunk, verwaist ist nur, was 2 Stunden unberührt blieb.
     */
    protected static function collectGarbage(): void
    {
        $marker = rex_path::addonData('filepond_uploader', 'upload/.last-cleanup');
        $last = @filemtime($marker);
        if (false !== $last && $last > time() - 900) {
            return;
        }
        rex_file::put($marker, '');
        self::removeStaleTempFiles(2 * 3600);
    }

    /**
     * Führt die Chunks zusammen und übernimmt die Datei in den Medienpool.
     *
     * @return array{status: string, filename: string, originalname: string}
     */
    protected function handleFinalizeUpload(int $categoryId): array
    {
        $fileId = $this->requireFileId();
        $totalChunks = rex_request('totalChunks', 'int', 0);

        $metaFile = $this->metadataDir . '/' . $fileId . '.json';
        $chunkDir = $this->chunksDir . '/' . $fileId;
        $tmpFile = rex_path::addonData('filepond_uploader', 'upload/' . $fileId . '.part');

        try {
            $metaData = json_decode((string) rex_file::get($metaFile), true);
            if (!is_array($metaData) || !isset($metaData['fileName']) || !is_string($metaData['fileName'])) {
                throw new rex_api_exception('Upload was not prepared');
            }
            // Gleiche Chunk-Anzahl und Upload-Regeln wie beim Hochladen der Chunks
            $chunks = $metaData['chunks'] ?? null;
            if (!is_array($chunks) || ($chunks['total'] ?? null) !== $totalChunks || ($chunks['policy'] ?? null) !== $this->chunkPolicyKey($categoryId)) {
                throw new rex_api_exception('Invalid chunk count');
            }

            $maxSize = $this->maxFilesize();
            $out = fopen($tmpFile, 'w');
            if (false === $out) {
                throw new rex_api_exception('Upload failed');
            }
            try {
                for ($i = 0; $i < $totalChunks; ++$i) {
                    $in = is_file($chunkDir . '/' . $i) ? fopen($chunkDir . '/' . $i, 'r') : false;
                    if (false === $in) {
                        throw new rex_api_exception('Missing chunk ' . $i);
                    }
                    stream_copy_to_stream($in, $out);
                    fclose($in);
                    if (ftell($out) > $maxSize) {
                        throw new rex_api_exception('File too large');
                    }
                }
            } finally {
                fclose($out);
            }

            $size = (int) filesize($tmpFile);
            $filename = $this->processUploadedFile([
                'name' => $metaData['fileName'],
                'type' => (string) rex_file::mimeType($tmpFile),
                'tmp_name' => $tmpFile,
                'size' => $size,
                'metadata' => is_array($metaData['metadata'] ?? null) ? $metaData['metadata'] : [],
            ], $categoryId);

            return [
                'status' => 'success',
                'filename' => $filename,
                'originalname' => (string) ($metaData['originalFileName'] ?? $metaData['fileName']),
            ];
        } finally {
            rex_dir::delete($chunkDir);
            rex_file::delete($metaFile);
            rex_file::delete($tmpFile);
        }
    }

}
