<?php

class rex_yform_action_filepond2email extends rex_yform_action_abstract
{
    public function executeAction(): void
    {
        $label_from = $this->getElement(2);

        // Nur Werte eines filepond-Feldes anhängen, nicht beliebige Eingaben
        $isFilepondField = false;
        foreach ($this->params['values'] ?? [] as $field) {
            if ($field instanceof rex_yform_value_filepond && $field->getName() === $label_from) {
                $isFilepondField = true;
                break;
            }
        }
        if (!$isFilepondField) {
            return;
        }

        foreach ($this->params['value_pool']['email'] as $key => $value) {
            if ($label_from === $key) {
                foreach (explode(',', (string) $value) as $filename) {
                    $filename = trim($filename);
                    // Nur Dateien aus dem Medienpool anhängen, keine beliebigen Pfade
                    $media = '' !== $filename && basename($filename) === $filename ? rex_media::get($filename) : null;
                    // Geschützte Medien (YCom media_auth) nicht per E-Mail verschicken
                    if (null !== $media && 0 === (int) $media->getValue('ycom_auth_type') && is_file(rex_path::media($filename))) {
                        $this->params['value_pool']['email_attachments'][] = [$filename, rex_path::media($filename)];
                    }
                }
                break;
            }
        }
    }

    public function getDescription(): string
    {
        return 'action|filepond2email|label_from';
    }
}
