// ========================================
// DearSkin App - Utility Functions
// ========================================

/**
 * Retry a function with exponential backoff.
 * @param {Function} fn - Async function to retry (called with no args)
 * @param {Object} opts
 * @param {number} opts.maxRetries - Max attempts (default 3)
 * @param {number} opts.baseDelay - Initial delay in ms (default 1000)
 * @param {*} opts.fallback - Value to return if all retries fail (if undefined, throws)
 * @returns {Promise<*>}
 */
async function retryWithBackoff(fn, { maxRetries = 3, baseDelay = 1000, fallback } = {}) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            return await fn();
        } catch (err) {
            if (attempt === maxRetries) {
                if (fallback !== undefined) return fallback;
                throw err;
            }
            const delay = baseDelay * Math.pow(2, attempt);
            console.warn(`⏳ Retry ${attempt + 1}/${maxRetries} in ${delay}ms:`, err.message);
            await new Promise(r => setTimeout(r, delay));
        }
    }
}

/**
 * Image Utilities for processing and compression
 */
const ImageUtils = {
    /**
     * Convert Base64 string to Blob (Manual, High-Performance)
     */
    base64ToBlob: function(base64) {
        const parts = base64.split(';base64,');
        const contentType = parts[0].split(':')[1];
        const raw = window.atob(parts[1]);
        const rawLength = raw.length;
        const uInt8Array = new Uint8Array(rawLength);

        for (let i = 0; i < rawLength; ++i) {
            uInt8Array[i] = raw.charCodeAt(i);
        }

        return new Blob([uInt8Array], { type: contentType });
    },

    /**
     * Compress a base64 image using HTML5 Canvas (with yielding)
     */
    compressImage: function(base64, maxWidth = 1024, quality = 0.8) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.src = base64;
            img.onload = async () => {
                // Yield thread to allow UI to breathe before processing
                await new Promise(r => requestAnimationFrame(r));

                // Calculate new dimensions maintain aspect ratio
                let width = img.width;
                let height = img.height;

                if (width > maxWidth) {
                    height = Math.round((height * maxWidth) / width);
                    width = maxWidth;
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;

                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                // Yield thread again before heavy compression bitwork
                await new Promise(r => requestAnimationFrame(r));

                // Export as compressed JPEG
                const compressedBase64 = canvas.toDataURL('image/jpeg', quality);
                resolve(compressedBase64);
            };
            img.onerror = (e) => reject(new Error('Failed to load image for compression'));
        });
    }
};

/**
 * Debounce function to limit how often a function can fire
 */
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

/**
 * Throttle function to ensure a function is called at most once in a specified time period
 */
function throttle(func, limit) {
  let inThrottle;
  return function (...args) {
    if (!inThrottle) {
      func.apply(this, args);
      inThrottle = true;
      setTimeout(() => inThrottle = false, limit);
    }
  };
}

/**
 * Format date to readable string
 */
function formatDate(date, format = 'long') {
  const d = new Date(date);

  if (format === 'short') {
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  if (format === 'long') {
    return d.toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  }

  if (format === 'elegant') {
    return d.toLocaleDateString('en-US', {
      weekday: 'long',
      day: 'numeric',
      month: 'long'
    });
  }

  if (format === 'time') {
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  }

  return d.toLocaleDateString();
}

/**
 * Get date string in YYYY-MM-DD format using local time
 */
function getLocalDateString(date = new Date()) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Calculate days between two dates
 */
function daysBetween(date1, date2) {
  const oneDay = 24 * 60 * 60 * 1000;
  const firstDate = new Date(date1);
  const secondDate = new Date(date2);
  return Math.round(Math.abs((firstDate - secondDate) / oneDay));
}

/**
 * Check if date is today
 */
function isToday(date) {
  const today = new Date();
  const d = new Date(date);
  return d.getDate() === today.getDate() &&
    d.getMonth() === today.getMonth() &&
    d.getFullYear() === today.getFullYear();
}

/**
 * Generate unique ID
 */
function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

/**
 * Validate email
 */
function isValidEmail(email) {
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return re.test(email);
}

/**
 * Sanitize HTML to prevent XSS
 */
function sanitizeHTML(str) {
  const temp = document.createElement('div');
  temp.textContent = str;
  return temp.innerHTML;
}

/**
 * Create element with attributes and children
 */
function createElement(tag, attributes = {}, children = []) {
  const element = document.createElement(tag);

  Object.entries(attributes).forEach(([key, value]) => {
    if (key === 'className') {
      element.className = value;
    } else if (key === 'dataset') {
      Object.entries(value).forEach(([dataKey, dataValue]) => {
        element.dataset[dataKey] = dataValue;
      });
    } else if (key.startsWith('on')) {
      const eventName = key.substring(2).toLowerCase();
      element.addEventListener(eventName, value);
    } else {
      element.setAttribute(key, value);
    }
  });

  children.forEach(child => {
    if (typeof child === 'string') {
      element.appendChild(document.createTextNode(child));
    } else if (child instanceof Node) {
      element.appendChild(child);
    }
  });

  return element;
}

/**
 * Show toast notification
 */
function showToast(message, type = 'info', duration = 3000) {
  // Redirect to premium notification center if available
  // Warnings and errors are on-the-spot feedback (e.g. "add a product photo"): show them
  // every time, above any open form, and keep them out of the notification list.
  // Routing them through addNotification hid repeats (duplicate filter) and put them
  // behind the Add Product form (Part 61).
  if ((type === 'warning' || type === 'error') && window.app && typeof window.app.showMiniNotification === 'function') {
    window.app.showMiniNotification({ type, title: '', message: String(message) }, Math.max(duration, 3500));
    return;
  }
  if (window.app && typeof window.app.addNotification === 'function') {
    const titleMap = {
      success: 'Success',
      error: 'System Alert',
      warning: 'Attention',
      info: 'Information'
    };
    window.app.addNotification(type, titleMap[type] || 'Notification', message);
    return;
  }

  const container = document.getElementById('toastContainer');

  const icons = {
    success: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>',
    error: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>',
    warning: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
    info: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>'
  };

  const toast = createElement('div', {
    className: `toast toast-${type}`,
    role: 'alert',
    'aria-live': 'polite'
  }, [
    createElement('div', {
      className: 'toast-content',
      style: 'display: flex; align-items: center; gap: var(--space-sm);'
    }, [
      createElement('span', { innerHTML: icons[type] || icons.info }),
      createElement('span', {}, [message])
    ])
  ]);

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.animation = 'slideOut var(--transition-base)';
    setTimeout(() => toast.remove(), 250);
  }, duration);
}

/**
 * Show premium confirmation dialog
 */
function showConfirm(title, message, okLabel, cancelLabel) {
  // Optional button labels; default OK / Cancel as before.
  okLabel = okLabel || 'OK';
  cancelLabel = cancelLabel || 'Cancel';
  return new Promise((resolve) => {
    const modalId = 'confirmModal-' + Date.now();
    // z-index 200000: a confirmation must sit above whatever asked for it. The highest
    // other layer in the app is 100000 (the capture-quality popup), then 99999 and the
    // 30000 used by the Skin Progress Results and comparison modals. At the old 10000
    // this dialog rendered UNDERNEATH the results modal that triggered it, leaving the
    // user looking at a dimmed screen with no visible way to answer.
    // Same card style as the Score Breakdown modal; styles live in popup-unify.css.
    const danger = /delete|remove|clear/i.test(title) ? ' danger' : '';
    const modalHTML = `
      <div class="modal-overlay active confirm-overlay" id="${modalId}" style="z-index: 200000;">
        <div class="confirm-card animate-in" role="alertdialog" aria-modal="true" aria-labelledby="${modalId}-title">
          <h3 class="confirm-title" id="${modalId}-title">${title}</h3>
          <div class="confirm-message">${message}</div>
          <div class="confirm-actions">
            <button class="btn btn-secondary btn-confirm-cancel" id="${modalId}-cancel">${cancelLabel}</button>
            <button class="btn btn-primary btn-confirm-ok${danger}" id="${modalId}-ok">${okLabel}</button>
          </div>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    const modal = document.getElementById(modalId);
    const okBtn = document.getElementById(`${modalId}-ok`);
    const cancelBtn = document.getElementById(`${modalId}-cancel`);

    // Idempotent: any number of triggers resolves exactly once. The fallback
    // listeners below can both fire for one tap, and that must be harmless.
    let settled = false;
    const close = (result) => {
      if (settled) return;
      settled = true;
      const card = modal.querySelector('.confirm-card');
      card.style.transform = 'scale(0.9)';
      card.style.opacity = '0';
      modal.style.opacity = '0';

      setTimeout(() => {
        modal.remove();
        resolve(result);
      }, 250);
    };

    /*
     * On iOS, a tap on an element carrying mouseenter/mouseover handlers is treated
     * as a hover: the handler runs, the click is SUPPRESSED, and the element only
     * activates on a second tap. The scale-on-hover effects below used to be bound
     * unconditionally, so the OK button did nothing the first time it was tapped.
     *
     * Two changes: the hover effects are attached only where a real pointer can
     * hover, and activation listens for pointerup as well as click. close() is
     * idempotent, so a device that delivers both is fine.
     */
    const bind = (btn, result) => {
      btn.style.touchAction = 'manipulation';   // no double-tap-zoom delay
      btn.addEventListener('click', (e) => { e.preventDefault(); close(result); });
      btn.addEventListener('pointerup', (e) => {
        if (e.button === 0 || e.pointerType !== 'mouse') close(result);
      });
    };
    bind(okBtn, true);
    bind(cancelBtn, false);

    const canHover = !window.matchMedia || window.matchMedia('(hover: hover)').matches;
    if (canHover) {
      [okBtn, cancelBtn].forEach(btn => {
        btn.onmouseenter = () => btn.style.transform = 'scale(1.03)';
        btn.onmouseleave = () => btn.style.transform = 'scale(1)';
        btn.onmousedown  = () => btn.style.transform = 'scale(0.97)';
        btn.onmouseup    = () => btn.style.transform = 'scale(1.03)';
      });
    } else {
      // touch: give the same feedback without ever creating a hover state
      [okBtn, cancelBtn].forEach(btn => {
        btn.addEventListener('pointerdown', () => btn.style.transform = 'scale(0.97)');
        btn.addEventListener('pointercancel', () => btn.style.transform = 'scale(1)');
      });
    }
  });
}

/**
 * Choice dialog with several buttons (Part 58). choices: [{ key, label, primary? }].
 * Resolves with the chosen key. Same look and iOS tap handling as showConfirm.
 */
function showChoice(title, messageHTML, choices) {
  return new Promise((resolve) => {
    const id = 'choiceModal-' + Date.now();
    const btns = choices.map((c, i) => `<button class="btn ${c.primary ? 'btn-primary' : 'btn-secondary'}" data-key="${c.key}" id="${id}-b${i}">${c.label}</button>`).join('');
    document.body.insertAdjacentHTML('beforeend', `
      <div class="modal-overlay active confirm-overlay" id="${id}" style="z-index: 200000;">
        <div class="confirm-card animate-in" role="alertdialog" aria-modal="true" aria-labelledby="${id}-title">
          <h3 class="confirm-title" id="${id}-title">${title}</h3>
          <div class="confirm-message">${messageHTML}</div>
          <div class="confirm-actions stack">${btns}</div>
        </div>
      </div>`);
    const modal = document.getElementById(id);
    let settled = false;
    const close = (key) => {
      if (settled) return; settled = true;
      modal.style.opacity = '0';
      setTimeout(() => { modal.remove(); resolve(key); }, 200);
    };
    modal.querySelectorAll('button[data-key]').forEach(b => {
      b.addEventListener('click', (e) => { e.preventDefault(); close(b.dataset.key); });
      b.addEventListener('pointerup', (e) => { if (e.button === 0 || e.pointerType !== 'mouse') close(b.dataset.key); });
    });
  });
}

/**
 * Format number with commas
 */
function formatNumber(num) {
  return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Clamp number between min and max
 */
function clamp(num, min, max) {
  return Math.min(Math.max(num, min), max);
}

/**
 * Get contrast color (black or white) for a given background color
 */
function getContrastColor(hexColor) {
  const r = parseInt(hexColor.substr(1, 2), 16);
  const g = parseInt(hexColor.substr(3, 2), 16);
  const b = parseInt(hexColor.substr(5, 2), 16);
  const yiq = ((r * 299) + (g * 587) + (b * 114)) / 1000;
  return (yiq >= 128) ? '#000000' : '#FFFFFF';
}

/**
 * Deep clone object
 */
function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Check if object is empty
 */
function isEmpty(obj) {
  return Object.keys(obj).length === 0;
}

/**
 * Group array by key
 */
function groupBy(array, key) {
  return array.reduce((result, item) => {
    const group = item[key];
    if (!result[group]) {
      result[group] = [];
    }
    result[group].push(item);
    return result;
  }, {});
}

/**
 * Sort array of objects by key
 */
function sortBy(array, key, order = 'asc') {
  return array.sort((a, b) => {
    if (order === 'asc') {
      return a[key] > b[key] ? 1 : -1;
    }
    return a[key] < b[key] ? 1 : -1;
  });
}

/**
 * Calculate percentage
 */
function percentage(value, total) {
  return Math.round((value / total) * 100);
}

/**
 * Sleep/delay function
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Announce to screen readers
 */
function announceToScreenReader(message) {
  const announcement = createElement('div', {
    className: 'sr-only',
    role: 'status',
    'aria-live': 'polite',
    'aria-atomic': 'true'
  }, [message]);

  document.body.appendChild(announcement);

  setTimeout(() => {
    announcement.remove();
  }, 1000);
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    debounce,
    throttle,
    formatDate,
    daysBetween,
    isToday,
    generateId,
    isValidEmail,
    sanitizeHTML,
    createElement,
    showToast,
    formatNumber,
    clamp,
    getContrastColor,
    deepClone,
    isEmpty,
    groupBy,
    sortBy,
    percentage,
    sleep,
    announceToScreenReader
  };
}
