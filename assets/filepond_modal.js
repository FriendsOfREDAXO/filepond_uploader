class SimpleModal {
    constructor() {
        this.modal = document.createElement('div');
        this.modal.className = 'simple-modal';
        this.modal.style.display = 'none';
        this.focusBypassHandler = null;

        // Styles: assets/filepond_modal.css (keine Inline-Styles wegen CSP)
    }

    show(options) {
        const content = document.createElement('div');
        content.className = 'simple-modal-content';

        if (options.title) {
            const header = document.createElement('div');
            header.className = 'simple-modal-header';
            
            const title = document.createElement('h2');
            title.textContent = options.title;
            header.appendChild(title);

            // Close button hinzufügen, wenn nicht explizit deaktiviert
            if (options.showCloseButton !== false) {
                const closeBtn = document.createElement('button');
                closeBtn.className = 'simple-modal-close';
                closeBtn.innerHTML = '×';
                closeBtn.onclick = () => {
                    if (options.buttons) {
                        const cancelButton = options.buttons.find(btn => !btn.primary);
                        if (cancelButton && cancelButton.handler) {
                            cancelButton.handler();
                        }
                    }
                    this.close();
                };
                header.appendChild(closeBtn);
            }
            
            content.appendChild(header);
        }

        if (options.content) {
            const body = document.createElement('div');
            body.className = 'simple-modal-body';
            if (typeof options.content === 'string') {
                body.innerHTML = options.content;
            } else {
                body.appendChild(options.content);
            }
            content.appendChild(body);
        }

        if (options.buttons) {
            const footer = document.createElement('div');
            footer.className = 'simple-modal-footer';
            
            const sortedButtons = [...options.buttons].sort((a, b) => {
                return a.primary && !b.primary ? 1 : !a.primary && b.primary ? -1 : 0;
            });

            sortedButtons.forEach(btn => {
                const button = document.createElement('button');
                button.className = `modal-btn ${btn.primary ? '' : 'danger'}`;
                button.textContent = btn.text;
                
                // Button deaktivieren, wenn Option gesetzt
                if (btn.disabled) {
                    button.disabled = true;
                }
                
                button.onclick = () => {
                    if (btn.handler) {
                        btn.handler();
                    }
                    if (btn.closeModal) {
                        this.close();
                    }
                };
                footer.appendChild(button);
            });
            
            content.appendChild(footer);
        }

        this.modal.innerHTML = '';
        this.modal.appendChild(content);

        // MediaPlace's eigener Dark-Mode-Umschalter ist unabhaengig von REDAXOs
        // body.rex-theme-dark (siehe CSS oben) -- pruefen, ob das Overlay gerade
        // dunkel geschaltet ist, und entsprechend eine eigene Klasse setzen.
        const mpOverlay = document.getElementById('mp-overlay');
        this.modal.classList.toggle('simple-modal-mp-dark', !!(mpOverlay && mpOverlay.classList.contains('mp-dark-mode')));

        document.body.appendChild(this.modal);

        // Bootstrap-Modal-Fokusfalle kann verschachtelte Dialog-Inputs blockieren.
        // Wir stoppen nur focusin-Events aus unserem SimpleModal im Capture-Phase.
        this.focusBypassHandler = (event) => {
            if (event.target && event.target.closest && event.target.closest('.simple-modal')) {
                event.stopPropagation();
            }
        };
        document.addEventListener('focusin', this.focusBypassHandler, true);

        const handleClose = () => {
            if (options.buttons) {
                const cancelButton = options.buttons.find(btn => !btn.primary);
                if (cancelButton && cancelButton.handler) {
                    cancelButton.handler();
                }
            }
            this.close();
        };

        // Nur Background-Klick zulassen, wenn nicht explizit deaktiviert
        if (options.closeOnBackdrop !== false) {
            this.modal.addEventListener('click', (e) => {
                if (e.target === this.modal) handleClose();
            });
        }

        const handleEscape = (e) => {
            if (e.key === 'Escape') {
                handleClose();
                document.removeEventListener('keydown', handleEscape);
            }
        };
        document.addEventListener('keydown', handleEscape);
        
        requestAnimationFrame(() => {
            this.modal.style.display = 'flex';
            requestAnimationFrame(() => {
                this.modal.classList.add('show');
            });
        });
        
        // Zugriff auf Footer-Buttons ermöglichen
        if (options.buttons) {
            this.buttons = {};
            options.buttons.forEach((btn, index) => {
                if (btn.id) {
                    this.buttons[btn.id] = this.modal.querySelectorAll('.modal-btn')[index];
                }
            });
        }
        
        return this;
    }

    close() {
        this.modal.classList.remove('show');

        if (this.focusBypassHandler) {
            document.removeEventListener('focusin', this.focusBypassHandler, true);
            this.focusBypassHandler = null;
        }

        setTimeout(() => {
            this.modal.style.display = 'none';
            if (this.modal.parentNode) {
                this.modal.parentNode.removeChild(this.modal);
            }
        }, 300);
    }
    
    // Button per ID aktivieren/deaktivieren
    setButtonState(id, enabled) {
        if (this.buttons && this.buttons[id]) {
            this.buttons[id].disabled = !enabled;
        }
    }
    
    // Titel aktualisieren
    updateTitle(title) {
        const titleElement = this.modal.querySelector('.simple-modal-header h2');
        if (titleElement) {
            titleElement.textContent = title;
        }
    }
    
    // Content aktualisieren
    updateContent(content) {
        const bodyElement = this.modal.querySelector('.simple-modal-body');
        if (bodyElement) {
            bodyElement.innerHTML = '';
            if (typeof content === 'string') {
                bodyElement.innerHTML = content;
            } else {
                bodyElement.appendChild(content);
            }
        }
    }

    static setTheme(theme = {}) {
        for (const [key, value] of Object.entries(theme)) {
            document.documentElement.style.setProperty(`--modal-${key}`, value);
        }
    }
    
    // Benachrichtigungs-Modal anzeigen
    static notify(title, message, type = 'info', autoClose = 3000) {
        const modal = new SimpleModal();
        const content = document.createElement('div');
        content.innerHTML = `<p>${message}</p>`;
        
        let buttonClass = '';
        if (type === 'error') buttonClass = 'danger';
        
        modal.show({
            title: title,
            content: content,
            buttons: [{
                text: 'OK',
                primary: type !== 'error',
                closeModal: true,
                class: buttonClass
            }]
        });
        
        if (autoClose) {
            setTimeout(() => {
                modal.close();
            }, autoClose);
        }
        
        return modal;
    }
}

window.SimpleModal = SimpleModal;
