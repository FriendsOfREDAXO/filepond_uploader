<?php

$addon = rex_addon::get('filepond_uploader');

// 3.0.1: eigener Schlüssel für Widget-Signaturen statt des API-Tokens
if (!is_string($addon->getConfig('policy_secret')) || strlen($addon->getConfig('policy_secret')) < 32) {
    $addon->setConfig('policy_secret', bin2hex(random_bytes(32)));
}

// 3.0: KI läuft über ai_platform, eigene Provider-, Modell- und Schlüssel-Einstellungen entfallen.
foreach ([
    'ai_provider',
    'ai_max_tokens',
    'gemini_api_key',
    'gemini_model',
    'cloudflare_api_token',
    'cloudflare_account_id',
    'cloudflare_model',
    'openwebui_api_key',
    'openwebui_base_url',
    'openwebui_model',
] as $key) {
    $addon->removeConfig($key);
}

// Zwischenspeicher der früheren Gemini-Modellliste
rex_file::delete(rex_path::addonCache('filepond_uploader', 'gemini_models.json'));

// 4.0: FilePond 5 replaces FilePond 4; remove its published files (vendor folder and plugins)
rex_dir::delete(rex_path::addonAssets('filepond_uploader', 'filepond'));
