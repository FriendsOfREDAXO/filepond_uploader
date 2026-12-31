<?php

namespace FriendsOfRedaxo\FilePondUploader;

use rex_dir;
use rex_path;

use function count;
use function is_array;
use function is_int;

/**
 * Simple sliding-window limit stored in the addon cache (one file per key, guarded by flock).
 */
final class RateLimit
{
    /**
     * Records one hit for `$key` in `$bucket`. Returns false if `$limit` hits within `$window`
     * seconds have already been recorded. Fails open if the cache is not writable.
     */
    public static function consume(string $bucket, string $key, int $limit, int $window): bool
    {
        $dir = rex_path::addonCache('filepond_uploader', 'rate/' . preg_replace('/[^a-z0-9_]/', '', $bucket));
        if (!rex_dir::create($dir)) {
            return true;
        }
        $handle = @fopen($dir . '/' . preg_replace('/[^a-zA-Z0-9_-]/', '', $key) . '.json', 'c+');
        if (false === $handle) {
            return true;
        }

        try {
            flock($handle, LOCK_EX);
            $stamps = json_decode((string) stream_get_contents($handle), true);
            $since = time() - $window;
            $stamps = array_values(array_filter(is_array($stamps) ? $stamps : [], static fn ($t): bool => is_int($t) && $t > $since));
            if (count($stamps) >= $limit) {
                return false;
            }
            $stamps[] = time();
            ftruncate($handle, 0);
            rewind($handle);
            fwrite($handle, (string) json_encode($stamps));

            return true;
        } finally {
            flock($handle, LOCK_UN);
            fclose($handle);
        }
    }
}
