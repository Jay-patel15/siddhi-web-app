const API_URL = '/api';

// ==================== SMART CLIENT-SIDE API CACHING ====================
(function () {
    const _originalFetch = window.fetch;
    const _apiCache = new Map();
    const CACHE_TTL = 15000; // 15s client-side cache TTL

    window.clearApiCache = function () {
        _apiCache.clear();
    };

    window.fetch = async function (resource, config) {
        const url = typeof resource === 'string' ? resource : (resource && resource.url ? resource.url : '');
        const method = (config && config.method) ? config.method.toUpperCase() : 'GET';

        // Cache GET requests to /api/
        if (method === 'GET' && url.includes('/api/')) {
            const cached = _apiCache.get(url);
            if (cached && (Date.now() - cached.timestamp < CACHE_TTL)) {
                return cached.response.clone();
            }
            const res = await _originalFetch(resource, config);
            if (res.ok) {
                _apiCache.set(url, { response: res.clone(), timestamp: Date.now() });
            }
            return res;
        }

        // On any mutation (POST, PUT, DELETE), clear client cache
        if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
            _apiCache.clear();
        }

        return _originalFetch(resource, config);
    };
})();

// ==================== UTILS ====================
function formatTimeTo12h(timeStr) {
    if (!timeStr) return '-';
    const [hours, minutes] = timeStr.split(':');
    let h = parseInt(hours);
    const m = minutes;
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12;
    h = h ? h : 12; // the hour '0' should be '12'
    return `${h.toString().padStart(2, '0')}:${m} ${ampm}`;
}

/**
 * Compresses an image file client-side using Canvas API
 * @param {File} file - The original image file
 * @param {number} maxWidth - Maximum width in pixels
 * @param {number} quality - Quality from 0 to 1
 * @returns {Promise<File|Blob>} - Compressed file as Blob or File
 */
async function compressImage(file, maxWidth = 1024, quality = 0.7) {
    if (!file || !file.type.startsWith('image/')) return file;
    // Skip small files (under 200KB)
    if (file.size < 200 * 1024) return file;

    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = (event) => {
            const img = new Image();
            img.src = event.target.result;
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let width = img.width;
                let height = img.height;

                if (width > maxWidth) {
                    height = (maxWidth / width) * height;
                    width = maxWidth;
                }

                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                canvas.toBlob((blob) => {
                    const compressedFile = new File([blob], file.name, {
                        type: 'image/jpeg',
                        lastModified: Date.now()
                    });
                    resolve(compressedFile);
                }, 'image/jpeg', quality);
            };
        };
    });
}



// ==================== DARK MODE ====================
function initDarkMode() {
    const isDark = localStorage.getItem('darkMode') === 'true';
    if (isDark) {
        document.body.classList.add('dark-mode');
        updateDarkModeUI(true);
    }
}

function toggleDarkMode() {
    const isDark = document.body.classList.toggle('dark-mode');
    localStorage.setItem('darkMode', isDark);
    updateDarkModeUI(isDark);
}

function updateDarkModeUI(isDark) {
    const icon = document.querySelector('#dark-mode-btn .toggle-icon');
    const label = document.getElementById('dark-mode-label');
    if (icon) icon.textContent = isDark ? '☀️' : '🌙';
    if (label) label.textContent = isDark ? 'Light Mode' : 'Dark Mode';
}

// Initialize dark mode immediately (before DOMContentLoaded to avoid flash)
initDarkMode();

// Global State
let globalSettings = { standardHours: 8.5, slabHours: 6, restrictEarlyCheckIn: false };
let holidays = [];
let employeesData = [];
let attendanceData = [];
let advancesData = [];
let debitNotesData = [];
let paymentsData = []; // Added
let currentPayrollData = [];
let currentModalEmployee = null;
let currentModalMonth = null;

// Track which sections have already been loaded (lazy loading)
const loadedSections = new Set();

// Check authentication on page load
function checkAuth() {
    const sessionStr = localStorage.getItem('payroll_session');
    if (!sessionStr) {
        window.location.href = '/login.html';
        return false;
    }

    const session = JSON.parse(sessionStr);
    const now = Date.now();
    const limit = 12 * 60 * 60 * 1000; // 12 Hours

    if (now - session.timestamp > limit) {
        localStorage.removeItem('payroll_session');
        window.location.href = '/login.html';
        return false;
    }

    if (session.role !== 'admin') {
        window.location.href = '/employee-portal.html';
        return false;
    }
    return true;
}

// Logout function
function logout() {
    localStorage.removeItem('payroll_session');
    window.location.href = '/login.html';
}

// Init
async function init() {
    if (!checkAuth()) return;

    setDefaultMonthFilters();
    await fetchSettings();
    await fetchHolidays();

    // Detect if we are on a standalone MPA section page (body has data-page attribute)
    const currentPage = document.body.dataset.page;

    if (currentPage) {
        // ---- STANDALONE MPA MODE ----
        // Mark the current section as loaded so showSection() won't double-fetch
        loadedSections.add(currentPage);

        // Highlight the correct nav item
        document.querySelectorAll('.nav-item').forEach(item => {
            if (item.dataset.section === currentPage) {
                item.classList.add('active');
            }
        });

        // Load data for this specific page only
        if (currentPage === 'dashboard')   loadDashboard();
        else if (currentPage === 'employees')  loadEmployees();
        else if (currentPage === 'attendance') loadAttendance();
        else if (currentPage === 'advance')    loadAdvanceForm();
        else if (currentPage === 'debitNotes') loadDebitNoteForm();
        else if (currentPage === 'payroll')    loadPayroll();
        else if (currentPage === 'uploads')    loadUploadsPage();
        else if (currentPage === 'attPhotos')  loadAttendancePhotos();
        else if (currentPage === 'settings')   loadSettingsForm();

        // Init form listeners for this section
        _initSection(currentPage);

    } else {
        // ---- SPA MODE (index.html) ----
        // Pre-mark any sections already embedded in the DOM
        document.querySelectorAll('#sections-container .section').forEach(sec => {
            if (sec.id) loadedSections.add(sec.id);
        });
        showSection('dashboard');
    }
}

// Navigation — lazy-loads section HTML partials on first visit
async function showSection(sectionId) {
    // Update active nav link immediately
    document.querySelectorAll('.nav-links .nav-item').forEach(item => {
        if (item.dataset.section === sectionId || item.getAttribute('onclick')?.includes(`'${sectionId}'`)) {
            item.classList.add('active');
        } else {
            item.classList.remove('active');
        }
    });

    closeSidebarOnMobile();

    // If section not yet in DOM, fetch and inject it
    if (!loadedSections.has(sectionId)) {
        try {
            const res = await fetch(`/sections/${sectionId}.html`);
            if (!res.ok) throw new Error(`Failed to load section: ${sectionId}`);
            const html = await res.text();

            // Section files are full standalone pages — extract just the <section> element
            const parser = new DOMParser();
            const doc = parser.parseFromString(html, 'text/html');
            const sectionEl = doc.getElementById(sectionId);
            if (sectionEl) {
                document.getElementById('sections-container').appendChild(sectionEl);
            } else {
                document.getElementById('sections-container').insertAdjacentHTML('beforeend', html);
            }

            loadedSections.add(sectionId);
            _initSection(sectionId);
            _setMonthDefaultsForSection();
        } catch (err) {
            console.error('Section load error:', err);
            return;
        }
    }

    // Hide all sections, show the target
    document.querySelectorAll('#sections-container .section').forEach(sec => sec.classList.remove('active'));
    const target = document.getElementById(sectionId);
    if (target) target.classList.add('active');

    // Call section-specific data loads
    if (sectionId === 'dashboard') loadDashboard();
    else if (sectionId === 'employees') loadEmployees();
    else if (sectionId === 'attendance') loadAttendance();
    else if (sectionId === 'advance') loadAdvanceForm();
    else if (sectionId === 'debitNotes') loadDebitNoteForm();
    else if (sectionId === 'payroll') loadPayroll();
    else if (sectionId === 'uploads') loadUploadsPage();
    else if (sectionId === 'attPhotos') loadAttendancePhotos();
    else if (sectionId === 'settings') loadSettingsForm();
}

// Register form event listeners after a section's HTML has been injected
function _initSection(sectionId) {
    if (sectionId === 'settings') {
        const settingsForm = document.getElementById('settings-form');
        if (settingsForm && !settingsForm._listenerAdded) {
            settingsForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const newSettings = {
                    standardHours: parseFloat(document.getElementById('set-standard-hours').value),
                    slabHours: parseFloat(document.getElementById('set-slab-hours').value)
                };
                await fetch(`${API_URL}/settings`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(newSettings)
                });
                globalSettings = newSettings;
                alert('Settings Saved! All calculations updated.');
            });
            settingsForm._listenerAdded = true;
        }
    }

    if (sectionId === 'employees') {
        const empForm = document.getElementById('employee-form');
        if (empForm && !empForm._listenerAdded) {
            empForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const id = document.getElementById('emp-id').value;
                const name = document.getElementById('emp-name').value.toUpperCase();
                const contact = document.getElementById('emp-contact').value;
                const salary = document.getElementById('emp-salary').value;
                const customId = document.getElementById('emp-custom-id').value;
                const designation = document.getElementById('emp-designation').value;
                const password = document.getElementById('emp-password').value || '123456';
                const typeEl = document.getElementById('emp-type');
                const employee_type = typeEl ? typeEl.value : 'daily_wage';
                const monthlyFareEl = document.getElementById('emp-monthly-fare');
                const monthly_fare = employee_type === 'fixed_salary' ? (parseFloat(monthlyFareEl?.value) || 0) : 0;
                const restrictEarlyCheckIn = document.getElementById('emp-restrict-early') ? document.getElementById('emp-restrict-early').checked : true;
                const payload = { name, contact, salary, customId, designation, password, employee_type, monthly_fare, restrictEarlyCheckIn };
                if (id) {
                    await fetch(`${API_URL}/employees/${id}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload)
                    });
                    alert('Employee Updated!');
                } else {
                    await fetch(`${API_URL}/employees`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload)
                    });
                    alert('Employee Added!');
                }
                resetEmployeeForm();
                loadEmployees();
            });
            empForm._listenerAdded = true;
        }
    }

    if (sectionId === 'attendance') {
        // Change listeners for live preview
        ['att-time-in', 'att-time-out', 'att-slab-mode', 'att-sunday-mode', 'att-employee'].forEach(id => {
            const el = document.getElementById(id);
            if (el && !el._listenerAdded) {
                el.addEventListener('change', calculatePreview);
                el._listenerAdded = true;
            }
        });
        const attForm = document.getElementById('attendance-form');
        if (attForm && !attForm._listenerAdded) {
            attForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const workedHours = calculatePreview();
                const id = document.getElementById('att-id').value;
                const date = document.getElementById('att-date').value;
                const employeeId = document.getElementById('att-employee').value;
                if (!id) {
                    const isDuplicate = attendanceData.some(a => a.employeeId == employeeId && a.date === date);
                    if (isDuplicate) {
                        alert(`Attendance already marked for this employee on ${date}.`);
                        return;
                    }
                }
                const data = {
                    date: date,
                    employeeId: employeeId,
                    employeeName: document.getElementById('att-employee').selectedOptions[0].text,
                    slabMode: document.getElementById('att-slab-mode').checked,
                    sundayMode: document.getElementById('att-sunday-mode').checked,
                    timeIn: document.getElementById('att-time-in').value,
                    timeOut: document.getElementById('att-time-out').value,
                    fare: document.getElementById('att-fare').value,
                    workedHours: workedHours
                };
                const submitBtn = document.getElementById('att-submit-btn');
                const originalText = submitBtn.innerText;
                const originalBg = submitBtn.style.background;
                submitBtn.innerText = 'Saving...';
                submitBtn.disabled = true;
                try {
                    if (id) {
                        await fetch(`${API_URL}/attendance/${id}`, {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(data)
                        });
                        submitBtn.innerText = 'Updated ✓';
                        submitBtn.style.background = '#10b981';
                        setTimeout(() => { resetAttendanceForm(true); }, 800);
                    } else {
                        await fetch(`${API_URL}/attendance`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(data)
                        });
                        submitBtn.innerText = 'Marked ✓';
                        submitBtn.style.background = '#10b981';
                        setTimeout(() => {
                            resetAttendanceForm(false);
                            submitBtn.innerText = originalText;
                            submitBtn.style.background = originalBg;
                            submitBtn.disabled = false;
                        }, 800);
                    }
                    loadAttendanceTable();
                    loadDashboard();
                } catch (error) {
                    console.error('Error saving attendance:', error);
                    alert('Failed to save attendance.');
                    submitBtn.innerText = originalText;
                    submitBtn.style.background = originalBg;
                    submitBtn.disabled = false;
                }
            });
            attForm._listenerAdded = true;
        }
    }

    if (sectionId === 'advance') {
        const advForm = document.getElementById('advance-form');
        if (advForm && !advForm._listenerAdded) {
            advForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const id = document.getElementById('adv-id').value;
                const submitBtn = document.getElementById('adv-submit-btn');
                const origText = submitBtn ? submitBtn.innerText : '';

                // Validate: screenshot required only on NEW advances, not edits
                const fileInput = document.getElementById('adv-screenshot');
                if (!id && (!fileInput.files || !fileInput.files[0])) {
                    alert('⚠️ Screenshot proof is required to save a new advance payment.');
                    return;
                }

                if (submitBtn) { submitBtn.disabled = true; submitBtn.innerText = '⏳ Saving...'; }

                try {
                    const formData = new FormData();
                    formData.append('employeeId', document.getElementById('adv-employee').value);
                    formData.append('amount', document.getElementById('adv-amount').value);
                    formData.append('date', document.getElementById('adv-date').value);
                    formData.append('deductionMonth', document.getElementById('adv-deduction-month').value);
                    formData.append('mode', document.getElementById('adv-mode').value);
                    formData.append('notes', document.getElementById('adv-notes').value);

                    if (fileInput.files[0]) {
                        const compressed = await compressImage(fileInput.files[0]);
                        formData.append('screenshot', compressed);
                    }

                    if (id) {
                        const res = await fetch(`${API_URL}/advances/${id}`, { method: 'PUT', body: formData });
                        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Update failed');
                        if (submitBtn) { submitBtn.innerText = '✅ Updated!'; submitBtn.style.background = '#10b981'; }
                        setTimeout(() => {
                            resetAdvanceForm();
                            loadAdvanceTable();
                        }, 700);
                    } else {
                        const res = await fetch(`${API_URL}/advances`, { method: 'POST', body: formData });
                        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Save failed');
                        if (submitBtn) { submitBtn.innerText = '✅ Saved!'; submitBtn.style.background = '#10b981'; }
                        setTimeout(() => {
                            resetAdvanceForm();
                            loadAdvanceTable();
                        }, 700);
                    }
                } catch (err) {
                    console.error('Advance save error:', err);
                    alert('❌ Error: ' + err.message);
                    if (submitBtn) { submitBtn.disabled = false; submitBtn.innerText = origText; submitBtn.style.background = ''; }
                }
            });
            advForm._listenerAdded = true;

            // Remove HTML5 'required' from screenshot — we validate manually above
            // so that edit-mode (no new file) works without browser blocking the submit
            const screenshotInput = document.getElementById('adv-screenshot');
            if (screenshotInput) screenshotInput.removeAttribute('required');
        }
    }

    if (sectionId === 'debitNotes') {
        const debitForm = document.getElementById('debit-form');
        if (debitForm && !debitForm._listenerAdded) {
            debitForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const id = document.getElementById('debit-id').value;
                const submitBtn = document.getElementById('debit-submit-btn');
                const origText = submitBtn ? submitBtn.innerText : '';

                if (submitBtn) { submitBtn.disabled = true; submitBtn.innerText = '⏳ Saving...'; }

                try {
                    const payload = {
                        employeeId: document.getElementById('debit-employee').value,
                        amount: document.getElementById('debit-amount').value,
                        date: document.getElementById('debit-date').value,
                        deductionMonth: document.getElementById('debit-deduction-month').value,
                        reason: document.getElementById('debit-reason').value
                    };

                    if (id) {
                        const res = await fetch(`${API_URL}/debit-notes/${id}`, {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(payload)
                        });
                        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Update failed');
                        if (submitBtn) { submitBtn.innerText = '✅ Updated!'; submitBtn.style.background = '#10b981'; }
                        setTimeout(() => {
                            resetDebitForm();
                            loadDebitNoteTable();
                        }, 700);
                    } else {
                        const res = await fetch(`${API_URL}/debit-notes`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(payload)
                        });
                        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Save failed');
                        if (submitBtn) { submitBtn.innerText = '✅ Saved!'; submitBtn.style.background = '#10b981'; }
                        setTimeout(() => {
                            resetDebitForm();
                            loadDebitNoteTable();
                        }, 700);
                    }
                } catch (err) {
                    console.error('Debit note save error:', err);
                    alert('❌ Error: ' + err.message);
                    if (submitBtn) { submitBtn.disabled = false; submitBtn.innerText = origText; submitBtn.style.background = ''; }
                }
            });
            debitForm._listenerAdded = true;
        }
    }
}

function toggleSidebar() {
    document.getElementById('sidebar').classList.toggle('open');
    document.querySelector('.overlay').classList.toggle('active');
}

// Close sidebar on mobile
function closeSidebarOnMobile() {
    if (window.innerWidth <= 768) {
        document.getElementById('sidebar').classList.remove('open');
        document.querySelector('.overlay').classList.remove('active');
    }
}

// --- SETTINGS ---
async function fetchSettings() {
    try {
        const res = await fetch(`${API_URL}/settings`);
        if (res.ok) globalSettings = await res.json();
    } catch (e) {
        console.warn("Using default settings (Server might need restart):", e);
    }
}

async function fetchHolidays() {
    try {
        const res = await fetch(`${API_URL}/holidays`);
        if (res.ok) holidays = await res.json();
    } catch (e) {
        console.warn("Could not fetch holidays:", e);
    }
}

async function loadSettingsForm() {
    await fetchSettings();
    document.getElementById('set-standard-hours').value = globalSettings.standardHours || 8.5;
    document.getElementById('set-slab-hours').value = globalSettings.slabHours || 6;
    // Sync maintenance toggle
    const isOn = !!(globalSettings.maintenanceMode || globalSettings.maintenance_mode);
    const toggle = document.getElementById('maintenance-toggle');
    const card = document.getElementById('maintenance-card');
    if (toggle) toggle.checked = isOn;
    if (card) {
        card.style.borderColor = isOn ? '#f87171' : '#6ee7b7';
        card.style.background = isOn ? '#fff1f2' : '#f0fdf4';
    }
    // Fetch storage & DB stats when settings page is opened
    fetchStorageUsage();
    fetchDatabaseUsage();
}

// settings-form listener is registered dynamically in _initSection('settings')

async function resetSettings() {
    if (!confirm('Reset to defaults (8.5h / 6h)?')) return;
    const defaults = { standardHours: 8.5, slabHours: 6, maintenanceMode: false, maintenance_mode: false };
    await fetch(`${API_URL}/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(defaults)
    });
    globalSettings = { ...globalSettings, ...defaults };
    loadSettingsForm();
    alert('Settings Reset!');
}

async function toggleMaintenanceMode(isOn) {
    const card = document.getElementById('maintenance-card');
    const newSettings = {
        standardHours: parseFloat(document.getElementById('set-standard-hours').value || globalSettings.standardHours || 8.5),
        slabHours: parseFloat(document.getElementById('set-slab-hours').value || globalSettings.slabHours || 6),
        maintenanceMode: isOn
    };
    try {
        const res = await fetch(`${API_URL}/settings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(newSettings)
        });
        if (!res.ok) throw new Error(`Server status ${res.status}`);
        const saved = await res.json();
        globalSettings = { ...globalSettings, ...saved, maintenanceMode: isOn, maintenance_mode: isOn };
        if (card) {
            card.style.borderColor = isOn ? '#f87171' : '#6ee7b7';
            card.style.background = isOn ? '#fff1f2' : '#f0fdf4';
        }
    } catch (e) {
        console.error('Failed to update maintenance mode:', e);
        alert('Failed to update maintenance mode: ' + e.message);
        const toggle = document.getElementById('maintenance-toggle');
        if (toggle) toggle.checked = !isOn;
    }
}

async function fetchStorageUsage() {
    const usedText = document.getElementById('storage-used-text');
    const progressBar = document.getElementById('storage-progress-bar');
    const fileCount = document.getElementById('storage-file-count');

    if (!usedText || !progressBar) return;

    try {
        usedText.innerHTML = 'Calculating... <span style="font-size:0.8rem; color:var(--gray)">(This may take a moment)</span>';
        const res = await fetch(`${API_URL}/settings/storage-usage`);
        if (!res.ok) throw new Error('Failed to fetch storage');

        const usage = await res.json();

        usedText.innerText = `${usage.megabytes} MB Used`;
        progressBar.style.width = `${Math.min(usage.percentageUsed, 100)}%`;
        if (fileCount) fileCount.innerText = `Total Files in Storage: ${usage.fileCount || 0}`;

        // Change color based on usage thresholds
        if (usage.percentageUsed > 90) {
            progressBar.style.background = 'linear-gradient(90deg, #ef4444, #dc2626)'; // Red
        } else if (usage.percentageUsed > 75) {
            progressBar.style.background = 'linear-gradient(90deg, #f59e0b, #d97706)'; // Yellow/Orange
        } else {
            progressBar.style.background = 'linear-gradient(90deg, #10b981, #14b8a6)'; // Green
        }

    } catch (e) {
        console.error(e);
        usedText.innerText = 'Failed to load usage';
    }
}

async function fetchDatabaseUsage() {
    const usedText = document.getElementById('database-used-text');
    const progressBar = document.getElementById('database-progress-bar');

    if (!usedText || !progressBar) return;

    try {
        usedText.innerHTML = 'Calculating...';
        const res = await fetch(`${API_URL}/settings/database-usage`);
        if (!res.ok) throw new Error('Failed to fetch database usage');

        const usage = await res.json();

        // Show as MB or KB depending on size since text is usually small
        const displayMB = usage.megabytes < 0.01 ? '< 0.01 MB' : `${usage.megabytes} MB`;

        usedText.innerText = `${displayMB} Used`;
        progressBar.style.width = `${Math.max(Math.min(usage.percentageUsed, 100), 1)}%`;

        // Change color based on usage thresholds
        if (usage.percentageUsed > 90) {
            progressBar.style.background = 'linear-gradient(90deg, #ef4444, #dc2626)'; // Red
        } else if (usage.percentageUsed > 75) {
            progressBar.style.background = 'linear-gradient(90deg, #f59e0b, #d97706)'; // Yellow/Orange
        } else {
            progressBar.style.background = 'linear-gradient(90deg, #3b82f6, #60a5fa)'; // Blue
        }

    } catch (e) {
        console.error(e);
        usedText.innerText = 'Failed to load database usage';
    }
}

async function exportAllDataToExcel() {
    try {
        if (typeof XLSX === 'undefined') {
            throw new Error('Excel library (SheetJS) is not loaded. Please refresh the page and try again.');
        }

        const btn = document.querySelector('[onclick="exportAllDataToExcel()"]');
        const origText = btn.innerHTML;
        btn.innerHTML = '⏳ Generating Excel...';
        btn.disabled = true;

        const startDateInput = document.getElementById('export-all-start-date')?.value || '2026-01-01';
        const endDateInput = document.getElementById('export-all-end-date')?.value || '2050-12-31';

        // Fetch fresh data
        const [empRes, attRes, advRes, payRes] = await Promise.all([
            fetch(`${API_URL}/employees`),
            fetch(`${API_URL}/attendance`),
            fetch(`${API_URL}/advances`),
            fetch(`${API_URL}/payments`)
        ]);

        if (!empRes.ok || !attRes.ok || !advRes.ok || !payRes.ok) {
            throw new Error('Failed to fetch data from the server.');
        }

        const employees = await empRes.json();
        const attendance = await attRes.json();
        const advances = await advRes.json();
        const payments = await payRes.json();

        const formatDecodedIST = (url) => {
            if (!url) return '';
            const m = url.match(/_(\d{13})\.jpe?g/i);
            if (!m) return '';
            const d = new Date(Number(m[1]));
            return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
        };

        const getMapUrl = (loc) => {
            if (!loc) return '';
            if (typeof loc === 'object' && loc.lat && loc.lng) return `https://www.google.com/maps?q=${loc.lat},${loc.lng}`;
            if (typeof loc === 'string' && loc.includes(',')) return `https://www.google.com/maps?q=${loc.trim()}`;
            return '';
        };

        const getLocDisplay = (loc) => {
            if (!loc) return '';
            if (typeof loc === 'object' && loc.lat && loc.lng) return `${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}`;
            return String(loc);
        };

        // 1. Prepare Employee Data
        const empData = employees.map(e => ({
            "Employee ID": e.customId || e.id,
            "Name": e.name,
            "Contact": e.contact,
            "Designation": e.designation,
            "Daily Salary": e.salary,
            "Standard Hours": e.normalHours || globalSettings.standardHours,
            "Slab Hours": e.slabBaseHours || globalSettings.slabHours
        }));

        // 2. Prepare Attendance Data (Filtered) with Photo Timestamps & Mismatch Detection
        const filteredAtt = attendance.filter(a => a.date >= startDateInput && a.date <= endDateInput);
        const mismatches = [];
        const attData = filteredAtt.map(a => {
            const inUploadIST = formatDecodedIST(a.checkInImage);
            const outUploadIST = formatDecodedIST(a.checkOutImage);

            let discrepancyStatus = 'Normal';
            let diffHours = '';
            if (a.timeOut && a.checkOutImage && a.date) {
                const m = a.checkOutImage.match(/_(\d{13})\.jpe?g/i);
                if (m) {
                    const uploadTime = Number(m[1]);
                    const parts = a.timeOut.split(':');
                    if (parts.length >= 2) {
                        const recDate = new Date(a.date + 'T00:00:00+05:30');
                        recDate.setHours(parseInt(parts[0], 10), parseInt(parts[1], 10), 0, 0);
                        if (a.timeIn) {
                            const inParts = a.timeIn.split(':');
                            if (inParts.length >= 2 && parseInt(parts[0], 10) < parseInt(inParts[0], 10)) {
                                recDate.setDate(recDate.getDate() + 1);
                            }
                        }
                        const diffMin = Math.round((recDate.getTime() - uploadTime) / (1000 * 60));
                        if (Math.abs(diffMin) > 30) {
                            diffHours = (diffMin / 60).toFixed(2);
                            discrepancyStatus = `MISMATCH (${diffHours > 0 ? '+' : ''}${diffHours}h)`;
                            mismatches.push({
                                "Date": a.date,
                                "Employee Name": a.employeeName,
                                "Employee ID": a.employeeId,
                                "Recorded Check-In": a.timeIn,
                                "Recorded Check-Out": a.timeOut,
                                "Photo Upload Time (IST)": outUploadIST,
                                "Discrepancy (Hours)": diffHours,
                                "Check-Out Photo Link": a.checkOutImage,
                                "Location Coordinates": getLocDisplay(a.checkOutLoc),
                                "Google Maps Link": getMapUrl(a.checkOutLoc),
                                "Worked Hours": a.workedHours
                            });
                        }
                    }
                }
            }

            return {
                "Record ID": a.id,
                "Date": a.date,
                "Employee ID": a.employeeId,
                "Employee Name": a.employeeName,
                "Recorded Time In": a.timeIn,
                "In Photo Upload Time (IST)": inUploadIST,
                "In Photo URL": a.checkInImage || '',
                "In Map Link": getMapUrl(a.checkInLoc),
                "Recorded Time Out": a.timeOut,
                "Out Photo Upload Time (IST)": outUploadIST,
                "Photo Discrepancy": discrepancyStatus,
                "Discrepancy (Hours)": diffHours,
                "Out Photo URL": a.checkOutImage || '',
                "Out Map Link": getMapUrl(a.checkOutLoc),
                "Worked Hours": a.workedHours,
                "Calculated Fare": a.fare,
                "Slab Mode": a.slabMode ? 'Yes' : 'No',
                "Sunday Mode": a.sundayMode ? 'Yes' : 'No',
                "Security Flag": a.securityFlag || 'SECURE'
            };
        });

        // 3. Prepare Advances Data (Filtered by date or month)
        const startMonthStr = startDateInput.substring(0, 7);
        const endMonthStr = endDateInput.substring(0, 7);
        const filteredAdv = advances.filter(a => {
            if (a.deductionMonth) {
                return a.deductionMonth >= startMonthStr && a.deductionMonth <= endMonthStr;
            } else {
                return a.date >= startDateInput && a.date <= endDateInput;
            }
        });

        const advData = filteredAdv.map(a => ({
            "Record ID": a.id,
            "Date": a.date,
            "Employee ID": a.employeeId,
            "Amount": a.amount,
            "Deduction Month": a.deductionMonth,
            "Mode": a.mode,
            "Notes": a.notes
        }));

        // 4. Prepare Payments Data (Filtered)
        const filteredPay = payments.filter(p => {
            if (p.salaryMonth) {
                return p.salaryMonth >= startMonthStr && p.salaryMonth <= endMonthStr;
            } else {
                return p.date >= startDateInput && p.date <= endDateInput;
            }
        });
        const payData = filteredPay.map(p => ({
            "Record ID": p.id,
            "Date": p.date,
            "Employee ID": p.employeeId,
            "Salary Month": p.salaryMonth,
            "Amount": p.amount,
            "Mode": p.mode,
            "Notes": p.notes
        }));

        // Convert JSON to Worksheets
        const wsEmp = XLSX.utils.json_to_sheet(empData);
        const wsAtt = XLSX.utils.json_to_sheet(attData);
        const wsAdv = XLSX.utils.json_to_sheet(advData);
        const wsPay = XLSX.utils.json_to_sheet(payData);

        // Define column widths for better readability
        wsEmp['!cols'] = [{ wch: 15 }, { wch: 20 }, { wch: 15 }, { wch: 15 }, { wch: 15 }];
        wsAtt['!cols'] = [
            { wch: 15 }, { wch: 12 }, { wch: 15 }, { wch: 18 }, { wch: 12 },
            { wch: 25 }, { wch: 35 }, { wch: 35 }, { wch: 12 }, { wch: 25 },
            { wch: 20 }, { wch: 16 }, { wch: 35 }, { wch: 35 }, { wch: 12 },
            { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 12 }
        ];
        wsAdv['!cols'] = [{ wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 15 }];
        wsPay['!cols'] = [{ wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 15 }];

        // Create Workbook and Append Sheets
        const wb = XLSX.utils.book_new();
        if (mismatches.length > 0) {
            const wsMismatches = XLSX.utils.json_to_sheet(mismatches);
            wsMismatches['!cols'] = [
                { wch: 12 }, { wch: 18 }, { wch: 15 }, { wch: 15 }, { wch: 15 },
                { wch: 25 }, { wch: 18 }, { wch: 35 }, { wch: 20 }, { wch: 35 }, { wch: 12 }
            ];
            XLSX.utils.book_append_sheet(wb, wsMismatches, "Photo_Audit_Mismatches");
        }
        XLSX.utils.book_append_sheet(wb, wsEmp, "Employee");
        XLSX.utils.book_append_sheet(wb, wsAtt, "Attendance");
        XLSX.utils.book_append_sheet(wb, wsAdv, "advance");
        XLSX.utils.book_append_sheet(wb, wsPay, "Payments");

        // Trigger Download
        const backupName = `Siddhi_Data_Backup_${new Date().toISOString().split('T')[0]}.xlsx`;
        XLSX.writeFile(wb, backupName);

        btn.innerHTML = '✅ Export Successful';
        setTimeout(() => {
            btn.innerHTML = origText;
            btn.disabled = false;
        }, 3000);

    } catch (e) {
        console.error("Export Error: ", e);
        alert('Failed to export data: ' + e.message);
        const btn = document.querySelector('[onclick="exportAllDataToExcel()"]');
        if (btn) {
            btn.innerHTML = '❌ Export Failed';
            btn.disabled = false;
        }
    }
}

async function downloadMasterAuditExcel() {
    const btn = event?.currentTarget || document.getElementById('btn-download-audit-excel');
    const origText = btn ? btn.innerHTML : '';
    try {
        if (btn) {
            btn.innerHTML = '⏳ Generating Full Audit Excel...';
            btn.disabled = true;
        }

        const response = await fetch(`${API_URL}/attendance/export-audit-excel`);
        if (!response.ok) {
            throw new Error(`Server returned ${response.status}: ${response.statusText}`);
        }

        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = url;
        a.download = `Siddhi_Full_Attendance_Audit_Log_${new Date().toISOString().split('T')[0]}.xlsx`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);

        if (btn) {
            btn.innerHTML = '✅ Download Started!';
            setTimeout(() => {
                btn.innerHTML = origText;
                btn.disabled = false;
            }, 3000);
        }
    } catch (err) {
        console.error('Audit export error:', err);
        alert('Could not download audit log: ' + err.message);
        if (btn) {
            btn.innerHTML = origText;
            btn.disabled = false;
        }
    }
}
window.downloadMasterAuditExcel = downloadMasterAuditExcel;

async function downloadSupabaseLogsExcel() {
    const btn = event?.currentTarget || document.getElementById('btn-download-supabase-logs');
    const origText = btn ? btn.innerHTML : '';
    try {
        if (btn) {
            btn.innerHTML = '⏳ Generating Supabase HTTP Logs (200 GET/POST)...';
            btn.disabled = true;
        }

        const response = await fetch(`${API_URL}/logs/export-excel`);
        if (!response.ok) {
            throw new Error(`Server returned ${response.status}: ${response.statusText}`);
        }

        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = url;
        a.download = `Supabase_HTTP_API_Logs_Master_${new Date().toISOString().split('T')[0]}.xlsx`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);

        if (btn) {
            btn.innerHTML = '✅ Download Started!';
            setTimeout(() => {
                btn.innerHTML = origText;
                btn.disabled = false;
            }, 3000);
        }
    } catch (err) {
        console.error('Supabase logs export error:', err);
        alert('Could not download Supabase HTTP logs: ' + err.message);
        if (btn) {
            btn.innerHTML = origText;
            btn.disabled = false;
        }
    }
}
window.downloadSupabaseLogsExcel = downloadSupabaseLogsExcel;


async function importExcelData() {
    const fileInput = document.getElementById('import-excel-file');
    const file = fileInput.files[0];
    if (!file) {
        alert("Please select an Excel (.xlsx) file to upload.");
        return;
    }

    if (typeof XLSX === 'undefined') {
        alert("Excel library is not loaded. Please refresh.");
        return;
    }

    const btn = document.querySelector('[onclick="importExcelData()"]');
    const origText = btn.innerHTML;
    btn.innerHTML = '⏳ Processing Data...';
    btn.disabled = true;

    try {
        const reader = new FileReader();
        reader.onload = async (e) => {
            try {
                const data = new Uint8Array(e.target.result);
                const workbook = XLSX.read(data, { type: 'array' });

                // Extraction Helpers
                const getSheetData = (sheetName) => {
                    const ws = workbook.Sheets[sheetName];
                    return ws ? XLSX.utils.sheet_to_json(ws) : [];
                };

                const rawEmp = getSheetData("Employee");
                const rawAtt = getSheetData("Attendance");
                const rawAdv = getSheetData("advance");
                const rawPay = getSheetData("Payments");

                // Mapping functions from human-readable Excel headers back to DB JSON Schema
                const mapEmployees = rawEmp.map(r => ({
                    id: r["Employee ID"] ? r["Employee ID"].toString() : Date.now().toString() + Math.random().toString().slice(2, 6),
                    customId: r["Employee ID"],
                    name: r["Name"],
                    contact: r["Contact"],
                    designation: r["Designation"] || 'Worker',
                    salary: r["Daily Salary"] || 0,
                    normalHours: r["Standard Hours"],
                    slabBaseHours: r["Slab Hours"],
                    joiningDate: new Date().toISOString().split('T')[0]
                })).filter(e => e.name);

                const mapAttendance = rawAtt.map(r => ({
                    id: r["Record ID"] ? r["Record ID"].toString() : Date.now().toString() + Math.random().toString().slice(2, 6),
                    date: r["Date"],
                    employeeId: r["Employee ID"]?.toString(),
                    employeeName: r["Employee Name"],
                    timeIn: r["Time In"],
                    timeOut: r["Time Out"],
                    workedHours: r["Worked Hours"] || 0,
                    fare: r["Calculated Fare"] || 0
                })).filter(a => a.employeeId && a.date);

                const mapAdvances = rawAdv.map(r => ({
                    id: r["Record ID"] ? r["Record ID"].toString() : Date.now().toString() + Math.random().toString().slice(2, 6),
                    date: r["Date"],
                    employeeId: r["Employee ID"]?.toString(),
                    amount: r["Amount"],
                    deductionMonth: r["Deduction Month"] || null,
                    mode: r["Mode"] || 'Online',
                    notes: r["Notes"] || ''
                })).filter(a => a.employeeId && a.amount);

                const mapPayments = rawPay.map(r => ({
                    id: r["Record ID"] ? r["Record ID"].toString() : Date.now().toString() + Math.random().toString().slice(2, 6),
                    date: r["Date"],
                    employeeId: r["Employee ID"]?.toString(),
                    salaryMonth: r["Salary Month"],
                    amount: r["Amount"],
                    mode: r["Mode"] || 'Online',
                    notes: r["Notes"] || ''
                })).filter(p => p.employeeId && p.amount);

                const payload = {
                    employees: mapEmployees,
                    attendance: mapAttendance,
                    advances: mapAdvances,
                    payments: mapPayments
                };

                const res = await fetch(`${API_URL}/settings/import-data`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

                const apiData = await res.json();

                if (res.ok && apiData.success) {
                    alert(`✅ Import Successful!\n\nEmployees: ${apiData.results.employees}\nAttendance: ${apiData.results.attendance}\nAdvances: ${apiData.results.advances}\nPayments: ${apiData.results.payments}`);
                    fileInput.value = "";
                    loadSettingsForm(); // refresh stats
                } else {
                    throw new Error(apiData.error || "Unknown error during import");
                }
            } catch (err) {
                console.error("Parse/Import Error:", err);
                alert("Import failed: " + err.message);
            } finally {
                btn.innerHTML = origText;
                btn.disabled = false;
            }
        };

        reader.readAsArrayBuffer(file);

    } catch (e) {
        console.error("File Read Error:", e);
        alert("Failed to read file.");
        btn.innerHTML = origText;
        btn.disabled = false;
    }
}


// --- DASHBOARD ---
async function loadDashboard() {
    // 1. Fetch all data in parallel
    try {
        const [empRes, attRes, advRes, debRes, payRes] = await Promise.all([
            fetch(`${API_URL}/employees`),
            fetch(`${API_URL}/attendance`),
            fetch(`${API_URL}/advances`),
            fetch(`${API_URL}/debit-notes`),
            fetch(`${API_URL}/payments`),
            fetchHolidays()
        ]);

        if (!empRes.ok || !attRes.ok || !advRes.ok || !debRes.ok || !payRes.ok) {
            throw new Error("Failed to fetch data from server");
        }

        employeesData = await empRes.json();
        if (!Array.isArray(employeesData)) employeesData = [];
        employeesData.sort((a, b) => a.name.localeCompare(b.name));

        attendanceData = await attRes.json();
        if (!Array.isArray(attendanceData)) attendanceData = [];

        advancesData = await advRes.json();
        if (!Array.isArray(advancesData)) advancesData = [];

        const debData = await debRes.json();
        debitNotesData = Array.isArray(debData) ? debData : [];

        const payData = await payRes.json();
        paymentsData = Array.isArray(payData) ? payData : [];
    } catch (e) {
        console.error("Dashboard Load Error (Detailed):", e);
        const container = document.getElementById('employee-cards-container');
        if (container) {
            container.innerHTML =
                `<div class="card" style="grid-column: 1/-1; border-color: var(--danger); background: #fee2e2; color: #b91c1c; padding: 1.5rem; text-align: center;">
                    <h4 style="margin:0 0 0.5rem 0;">⚠️ Error Loading Data</h4>
                    <p style="margin:0; font-size: 0.9rem;">Please ensure the server is running and database connection is active. <br> <small>${e.message}</small></p>
                    <button class="btn btn-primary" style="margin-top: 1rem;" onclick="loadDashboard()">Retry</button>
                </div>`;
        }
        return;
    }

    // 2. Stats Calculation
    document.getElementById('dash-total-emp').innerText = employeesData.length;

    const today = new Date().toISOString().split('T')[0];
    const todaysAtt = attendanceData.filter(a => a.date === today).length;
    document.getElementById('dash-today-att').innerText = todaysAtt;

    // Filter Logic
    let filterMonth = document.getElementById('dashboard-month-filter').value;
    if (!filterMonth) {
        filterMonth = today.substring(0, 7);
        document.getElementById('dashboard-month-filter').value = filterMonth;
    }

    const currentMonth = filterMonth;
    document.querySelector('#dash-curr-payroll').previousElementSibling.innerText = `Total Payroll (${new Date(filterMonth + '-01').toLocaleString('default', { month: 'long' })})`;
    document.querySelector('#dash-advances').previousElementSibling.innerText = `Total Advances (${new Date(filterMonth + '-01').toLocaleString('default', { month: 'long' })})`;

    // Quick client-side payroll calc for dashboard stat (Filtered by Month)
    let totalPayroll = 0;

    // OPTIMIZATION: Pre-group datasets by employee for O(1) constant-time lookups
    const monthlyAttByEmp = new Map();
    const pastAttByEmp = new Map();
    attendanceData.forEach(a => {
        const empKey = String(a.employeeId);
        if (a.date && a.date.startsWith(currentMonth)) {
            if (!monthlyAttByEmp.has(empKey)) monthlyAttByEmp.set(empKey, []);
            monthlyAttByEmp.get(empKey).push(a);
        } else if (a.date && a.date < `${currentMonth}-01`) {
            if (!pastAttByEmp.has(empKey)) pastAttByEmp.set(empKey, []);
            pastAttByEmp.get(empKey).push(a);
        }
    });

    const advancesByEmp = new Map();
    advancesData.forEach(a => {
        const empKey = String(a.employeeId);
        if (!advancesByEmp.has(empKey)) advancesByEmp.set(empKey, []);
        advancesByEmp.get(empKey).push(a);
    });

    const debitNotesByEmp = new Map();
    debitNotesData.forEach(d => {
        const empKey = String(d.employeeId || d.empId);
        if (!debitNotesByEmp.has(empKey)) debitNotesByEmp.set(empKey, []);
        debitNotesByEmp.get(empKey).push(d);
    });

    const paymentsByEmp = new Map();
    paymentsData.forEach(p => {
        const empKey = String(p.employeeId);
        if (!paymentsByEmp.has(empKey)) paymentsByEmp.set(empKey, []);
        paymentsByEmp.get(empKey).push(p);
    });

    employeesData.forEach(emp => {
        const empIdStr = String(emp.id);

        if (emp.employee_type === 'fixed_salary') {
            // Fixed salary employees earn their monthly salary + fare regardless of attendance
            const fixedEarned = salaryOn(emp, `${currentMonth}-01`) + (parseFloat(emp.monthly_fare) || 0);
            totalPayroll += Math.round(fixedEarned);
            return;
        }

        // O(1) lookup
        const empAtt = monthlyAttByEmp.get(empIdStr) || [];
        let empEarned = 0;
        empAtt.forEach(att => {
            const wh = parseFloat(att.workedHours || att.totalHours || att.worked_hours || att.hours || 0);
            if (isNaN(wh)) return;

            const sal = salaryOn(emp, att.date);
            const hourly = sal / globalSettings.standardHours;
            if (att.sundayMode) {
                empEarned += sal;
            } else if (att.slabMode && wh > globalSettings.standardHours) {
                const slabRate = sal / globalSettings.slabHours;
                empEarned += (hourly * globalSettings.standardHours) + (slabRate * (wh - globalSettings.standardHours));
            } else {
                empEarned += hourly * wh;
            }
            empEarned += (parseFloat(att.fare) || 0);
        });
        totalPayroll += Math.round(empEarned);
    });

    const totalAdvances = advancesData.filter(a => {
        const dedMonth = a.deductionMonth || (a.date ? a.date.substring(0, 7) : '');
        return dedMonth === currentMonth;
    }).reduce((sum, a) => sum + (parseFloat(a.amount) || 0), 0);

    const totalDebitNotes = debitNotesData.filter(d => {
        const dedMonth = d.deductionMonth || (d.date ? d.date.substring(0, 7) : '');
        return dedMonth === currentMonth;
    }).reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);

    const totalPaid = paymentsData.filter(p => {
        return p.salaryMonth === currentMonth;
    }).reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);

    // Calculate sum of all employees' previous carry-forward balances using O(1) pre-indexed Maps
    let totalPreviousBalance = 0;
    employeesData.forEach(emp => {
        const empIdStr = String(emp.id);
        const empAdv = advancesByEmp.get(empIdStr) || [];
        const empDeb = debitNotesByEmp.get(empIdStr) || [];
        const empPay = paymentsByEmp.get(empIdStr) || [];
        const empPastAtt = pastAttByEmp.get(empIdStr) || [];

        const pastAdv = empAdv.filter(a => {
            const deduct = a.deductionMonth || (a.date ? a.date.substring(0, 7) : '');
            return deduct < currentMonth;
        });
        const pastDeductions = pastAdv.reduce((sum, a) => sum + (parseFloat(a.amount) || 0), 0);

        const pastDeb = empDeb.filter(d => {
            const deduct = d.deductionMonth || (d.date ? d.date.substring(0, 7) : '');
            return deduct < currentMonth;
        });
        const pastDebDeductions = pastDeb.reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);

        const pastPay = empPay.filter(p => p.salaryMonth < currentMonth);
        const pastPaymentsTotal = pastPay.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);

        if (emp.employee_type === 'fixed_salary') {
            // Fixed salary: count past months active
            const pastPayMonths = new Set(pastPay.map(p => p.salaryMonth));
            pastAdv.forEach(a => {
                const deduct = a.deductionMonth || (a.date ? a.date.substring(0, 7) : '');
                pastPayMonths.add(deduct);
            });
            pastDeb.forEach(d => {
                const deduct = d.deductionMonth || (d.date ? d.date.substring(0, 7) : '');
                pastPayMonths.add(deduct);
            });
            const pastEarningsSupervisor = [...pastPayMonths].reduce((sum, m) => sum + salaryOn(emp, `${m}-01`) + (parseFloat(emp.monthly_fare) || 0), 0);

            totalPreviousBalance += Math.round(pastEarningsSupervisor - pastDeductions - pastDebDeductions - pastPaymentsTotal);
            return;
        }

        let pastEarnings = 0;
        empPastAtt.forEach(att => {
            const wh = parseFloat(att.workedHours || att.totalHours || att.worked_hours || att.hours || 0);
            if (isNaN(wh)) return;
            const sal = salaryOn(emp, att.date);
            const normalRate = sal / globalSettings.standardHours;
            if (att.sundayMode) {
                pastEarnings += sal;
            } else if (att.slabMode && wh > globalSettings.standardHours) {
                const slabRate = sal / globalSettings.slabHours;
                pastEarnings += (normalRate * globalSettings.standardHours) + (slabRate * (wh - globalSettings.standardHours));
            } else {
                pastEarnings += normalRate * wh;
            }
            pastEarnings += (parseFloat(att.fare) || 0);
        });

        totalPreviousBalance += Math.round(pastEarnings - pastDeductions - pastDebDeductions - pastPaymentsTotal);
    });

    // Formula: Total Payroll + Previous Balances (carry-forward) - Advances - Debit Notes - Paid
    let totalPendingDues = totalPayroll + totalPreviousBalance - totalAdvances - totalDebitNotes - totalPaid;

    // Show the calculation in the orange box: Total Payroll + Previous Balance = Total
    const totalEarned = totalPayroll + totalPreviousBalance;
    const formattedPayroll = Math.round(totalPayroll).toLocaleString();
    const formattedPrev = Math.round(totalPreviousBalance).toLocaleString();
    const formattedTotal = Math.round(totalEarned).toLocaleString();
    
    document.getElementById('dash-curr-payroll').innerHTML = `<span style="font-size: 1.1rem; opacity: 0.9;">₹${formattedPayroll} + ₹${formattedPrev}</span><br><b>= ₹${formattedTotal}</b>`;

    // Update Pending Dues Label to show Month
    const pendingLabel = document.getElementById('dash-pending-dues').previousElementSibling;
    if (pendingLabel) {
        pendingLabel.innerText = `Total Net Payable (${new Date(filterMonth + '-01').toLocaleString('default', { month: 'long' })})`;
    }
    document.getElementById('dash-pending-dues').innerText = '₹' + Math.round(totalPendingDues).toLocaleString();
    
    // Update Paid Label to show Month
    const paidLabel = document.getElementById('dash-paid').previousElementSibling;
    if (paidLabel) {
        paidLabel.innerText = `Total Payroll Paid (${new Date(filterMonth + '-01').toLocaleString('default', { month: 'long' })})`;
    }
    document.getElementById('dash-paid').innerText = '₹' + Math.round(totalPaid).toLocaleString();

    document.getElementById('dash-advances').innerText = '₹' + Math.round(totalAdvances).toLocaleString();
    const dashDebitEl = document.getElementById('dash-debit-notes');
    if (dashDebitEl) dashDebitEl.innerText = '₹' + Math.round(totalDebitNotes).toLocaleString();

    // 3. Render Employee Cards
    renderEmployeeCards();

    // 4. Populate Quick Settings inputs
    const qStd = document.getElementById('quick-std-hours');
    const qSlab = document.getElementById('quick-slab-hours');
    if (qStd) qStd.value = globalSettings.standardHours;
    if (qSlab) qSlab.value = globalSettings.slabHours;
}

async function saveQuickSettings() {
    const std = parseFloat(document.getElementById('quick-std-hours').value);
    const slab = parseFloat(document.getElementById('quick-slab-hours').value);

    if (isNaN(std) || isNaN(slab)) {
        alert('Please enter valid numbers');
        return;
    }

    const newSettings = { ...globalSettings, standardHours: std, slabHours: slab };

    await fetch(`${API_URL}/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newSettings)
    });

    globalSettings = newSettings;
    await loadDashboard(); // Re-calculate
    alert('Quick Settings Saved & Dashboard Updated!');
}

function renderEmployeeCards() {
    const container = document.getElementById('employee-cards-container');
    container.innerHTML = '';

    if (employeesData.length === 0) {
        container.innerHTML = '<p style="color:var(--gray); grid-column: 1/-1; text-align: center;">No employees found. Use "Manage Employees" to add one.</p>';
        return;
    }

    employeesData.forEach(emp => {
        const card = document.createElement('div');
        card.className = 'dashboard-card';
        card.style.cssText = `
            background: var(--white); padding: 1.5rem; border-radius: 12px; 
            box-shadow: 0 2px 4px rgba(0,0,0,0.05); border: 1px solid #e2e8f0;
            cursor: pointer; transition: all 0.2s;
        `;
        card.onmouseover = () => { card.style.transform = 'translateY(-2px)'; card.style.borderColor = 'var(--primary)'; };
        card.onmouseout = () => { card.style.transform = 'translateY(0)'; card.style.borderColor = '#e2e8f0'; };
        card.onclick = () => openEmployeeModal(emp.id);

        card.innerHTML = `
            <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 0.5rem;">
                <div style="width: 40px; height: 40px; background: #e0e7ff; color: var(--primary); border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 1.2rem;">
                    ${emp.name.charAt(0)}
                </div>
                <div>
                    <div style="font-weight: bold; font-size: 1.1rem;">${emp.name}</div>
                    <div style="font-size: 0.85rem; color: var(--gray);">${emp.contact}</div>
                </div>
            </div>
            <div style="font-size: 0.85rem; color: var(--primary); margin-top: 10px; font-weight: 500;">
                Click to view details &rarr;
            </div>
        `;
        container.appendChild(card);
    });
}

// --- HOLIDAY LOGIC ---
async function markHoliday() {
    const dateInput = document.getElementById('holiday-date-picker');
    const date = dateInput.value;
    if (!date) return alert('Please select a date');

    if (holidays.includes(date)) {
        alert('This date is already a holiday!');
        return;
    }

    if (!confirm(`Mark ${date} as a global holiday?`)) return;

    holidays.push(date);
    await syncHolidays();

    alert('Holiday Marked!');
    dateInput.value = '';
    loadDashboard();
}

async function syncHolidays() {
    await fetch(`${API_URL}/holidays`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(holidays)
    });
}

function openHolidayModal() {
    document.getElementById('holiday-modal').style.display = 'flex';
    renderHolidayList();
}

function renderHolidayList() {
    const tbody = document.getElementById('holiday-list-body');
    tbody.innerHTML = '';

    // Sort holidays desc
    const sorted = [...holidays].sort((a, b) => new Date(b) - new Date(a));

    sorted.forEach(date => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td data-label="Date">${date}</td>
            <td data-label="Action">
                <button class="btn" style="background: var(--danger); color: white; padding: 0.25rem 0.5rem;" onclick="deleteHoliday('${date}')">Delete</button>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

async function deleteHoliday(date) {
    if (!confirm(`Remove ${date} from holidays?`)) return;
    holidays = holidays.filter(h => h !== date);
    await syncHolidays();
    renderHolidayList();
    loadDashboard(); // Refresh stats
}

// --- MODAL LOGIC ---
let currentModalEmpId = null;

// --- PDF LOGIC ---
// --- PDF LOGIC ---
function convertNumberToWords(amount) {
    if (amount < 0) return "Negative " + convertNumberToWords(Math.abs(amount));
    if (amount === 0) return "Zero";

    const words = new Array();
    words[0] = '';
    words[1] = 'One';
    words[2] = 'Two';
    words[3] = 'Three';
    words[4] = 'Four';
    words[5] = 'Five';
    words[6] = 'Six';
    words[7] = 'Seven';
    words[8] = 'Eight';
    words[9] = 'Nine';
    words[10] = 'Ten';
    words[11] = 'Eleven';
    words[12] = 'Twelve';
    words[13] = 'Thirteen';
    words[14] = 'Fourteen';
    words[15] = 'Fifteen';
    words[16] = 'Sixteen';
    words[17] = 'Seventeen';
    words[18] = 'Eighteen';
    words[19] = 'Nineteen';
    words[20] = 'Twenty';
    words[30] = 'Thirty';
    words[40] = 'Forty';
    words[50] = 'Fifty';
    words[60] = 'Sixty';
    words[70] = 'Seventy';
    words[80] = 'Eighty';
    words[90] = 'Ninety';
    amount = amount.toString();
    const atemp = amount.split(".");
    const number = atemp[0].split(",").join("");
    const n_length = number.length;
    let words_string = "";
    if (n_length <= 9) {
        const n_array = new Array(0, 0, 0, 0, 0, 0, 0, 0, 0);
        const received_n_array = new Array();
        for (let i = 0; i < n_length; i++) {
            received_n_array[i] = number.substr(i, 1);
        }
        for (let i = 9 - n_length, j = 0; i < 9; i++, j++) {
            n_array[i] = received_n_array[j];
        }
        for (let i = 0, j = 1; i < 9; i++, j++) {
            if (i == 0 || i == 2 || i == 4 || i == 7) {
                if (n_array[i] == 1) {
                    n_array[j] = 10 + parseInt(n_array[j]);
                    n_array[i] = 0;
                }
            }
        }
        let value = "";
        for (let i = 0; i < 9; i++) {
            if (i == 0 || i == 2 || i == 4 || i == 7) {
                value = n_array[i] * 10;
            } else {
                value = n_array[i];
            }
            if (value != 0) {
                words_string += words[value] + " ";
            }
            if ((i == 1 && value != 0) || (i == 0 && value != 0 && n_array[i + 1] == 0)) {
                words_string += "Crores ";
            }
            if ((i == 3 && value != 0) || (i == 2 && value != 0 && n_array[i + 1] == 0)) {
                words_string += "Lakhs ";
            }
            if ((i == 5 && value != 0) || (i == 4 && value != 0 && n_array[i + 1] == 0)) {
                words_string += "Thousand ";
            }
            if (i == 6 && value != 0 && (n_array[i + 1] != 0 && n_array[i + 2] != 0)) {
                words_string += "Hundred and ";
            } else if (i == 6 && value != 0) {
                words_string += "Hundred ";
            }
        }
        words_string = words_string.split("  ").join(" ");
    }
    return words_string + " Rupees Only";
}

async function downloadPayslipPDF() {
    try {
        if (!currentModalEmployee) return;

        // Ensure library is loaded
        if (!window.jspdf) {
            alert("PDF Library (jsPDF) not loaded. Please check your internet connection and refresh.");
            return;
        }

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF();

        const empId = currentModalEmployee.id;
        const month = document.getElementById('modal-month-picker').value;

        // Fetch latest payments to ensure accuracy
        const payRes = await fetch(`${API_URL}/payments`);
        const allPayments = await payRes.json();
        const payments = allPayments.filter(p => String(p.employeeId) === String(empId) && p.salaryMonth === month);
        const emp = currentModalEmployee;

        const cleanNum = (str) => parseFloat(String(str).replace(/[^0-9.-]+/g, '')) || 0;

        // --- 1. DATA CALCULATION ---
        const att = attendanceData.filter(a => String(a.employeeId) === String(empId) && a.date.startsWith(month));
        const adv = advancesData.filter(a => String(a.employeeId) === String(empId) && (a.deductionMonth || a.date.substring(0, 7)) === month);

        let basicPay = 0;
        let otPay = 0;
        let totalHours = 0;
        let totalNormalHours = 0;
        let totalOTHours = 0;
        let totalFare = 0;

        const monthHourlyRate = salaryOn(emp, `${month}-01`) / globalSettings.standardHours;

        att.forEach(a => {
            const daySal = salaryOn(emp, a.date);
            const normalHourlyRate = daySal / globalSettings.standardHours;
            const slabHourlyRate = daySal / globalSettings.slabHours;
            const wh = parseFloat(a.workedHours || a.totalHours || a.worked_hours || a.hours || 0);
            totalHours += wh;
            totalFare += parseFloat(a.fare || 0);

            if (a.sundayMode) {
                // Sunday mode: full daily salary regardless of hours
                basicPay += daySal;
                totalNormalHours += wh;
            } else if (a.slabMode && wh > globalSettings.standardHours) {
                // Split: Normal Hours get Normal Rate, Extra Hours get Slab Rate
                const normalPart = normalHourlyRate * globalSettings.standardHours;
                const extraPart = slabHourlyRate * (wh - globalSettings.standardHours);
                basicPay += normalPart;
                otPay += extraPart;
                totalNormalHours += globalSettings.standardHours;
                totalOTHours += (wh - globalSettings.standardHours);
            } else {
                // All hours are at normal rate
                basicPay += normalHourlyRate * wh;
                totalNormalHours += wh;
            }
        });

        const totalEarned = basicPay + otPay + totalFare;
        const totalAdv = adv.reduce((sum, a) => sum + a.amount, 0);
        const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);

        // Fetch Previous Balance from Server (Source of Truth)
        // We need to fetch the payroll object for this employee/month to get the exact previous balance
        let previousBalance = 0;
        try {
            const payrollRes = await fetch(`${API_URL}/payroll?month=${month}`);
            const payrollList = await payrollRes.json();
            const empPayroll = payrollList.find(p => String(p.employee.id) === String(empId));
            if (empPayroll) {
                previousBalance = empPayroll.previousBalance || 0;
            }
        } catch (e) {
            console.warn("Could not fetch previous balance for PDF", e);
        }

        const netPayable = totalEarned - totalAdv + previousBalance;
        const remainingDue = netPayable - totalPaid;

        // Amount in words: Use Total Earned OR Net Payable? Standard is Net Payable (after advances)
        // But since we are showing payments, we should probably show the Net Payable amount in words
        // If fully paid, remaining is 0. 
        const amountInWords = convertNumberToWords(Math.round(netPayable));
        const presentDays = att.length;

        // --- 2. HEADER & LOGO ---
        try {
            // Vertical Logo Watermark
            const wImg = new Image();
            wImg.src = 'assets/logo-vertical.jpg';
            await new Promise((resolve) => { wImg.onload = resolve; wImg.onerror = resolve; });

            if (wImg.complete && wImg.naturalHeight !== 0) {
                doc.saveGraphicsState();
                doc.setGState(new doc.GState({ opacity: 0.15 }));
                doc.addImage(wImg, 'JPEG', 35, 80, 140, 120);
                doc.restoreGraphicsState();
            }

        } catch (e) {
            console.warn("Logo add failed", e);
        }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(18);
        // Keep Header Text as requested
        doc.text("SIDDHI ELECTRICALS", 105, 20, null, null, "center");

        doc.setFontSize(12);
        doc.setFont("helvetica", "normal");
        // Removed Project / Site Line
        doc.text(`Salary Slip for the Month: ${month}`, 105, 28, null, null, "center");

        doc.line(14, 32, 196, 32); // Horizontal Line

        // --- 3. EMPLOYEE DETAILS ---
        doc.setFontSize(10);
        const leftX = 14;
        const rightX = 140;
        let currentY = 45;

        // Row 1
        doc.setFont("helvetica", "bold"); doc.text("Employee Name:", leftX, currentY);
        doc.setFont("helvetica", "normal"); doc.text(emp.name, leftX + 35, currentY);

        doc.setFont("helvetica", "bold"); doc.text("Employee ID:", rightX, currentY);
        const displayId = emp.customId ? emp.customId : String(emp.id).substring(0, 6);
        doc.setFont("helvetica", "normal"); doc.text(displayId, rightX + 25, currentY);

        currentY += 6;

        // Row 2
        doc.setFont("helvetica", "bold"); doc.text("Designation:", leftX, currentY);
        const displayDesignation = emp.designation ? emp.designation : "Electrician/Helper";
        doc.setFont("helvetica", "normal"); doc.text(displayDesignation, leftX + 35, currentY);

        doc.setFont("helvetica", "bold"); doc.text("Days Present:", rightX, currentY);
        doc.setFont("helvetica", "normal"); doc.text(String(presentDays), rightX + 25, currentY);

        currentY += 6;

        // Row 3
        doc.setFont("helvetica", "bold"); doc.text("Daily Salary:", leftX, currentY);
        doc.setFont("helvetica", "normal"); doc.text(`Rs. ${salaryOn(emp, `${month}-01`)}`, leftX + 35, currentY);

        doc.setFont("helvetica", "bold"); doc.text("Hourly Rate:", rightX, currentY);
        doc.setFont("helvetica", "normal"); doc.text(`Rs. ${monthHourlyRate.toFixed(2)}`, rightX + 25, currentY);

        currentY += 6;

        // Row 4
        doc.setFont("helvetica", "bold"); doc.text("Normal Hours:", leftX, currentY);
        doc.setFont("helvetica", "normal"); doc.text(`${totalNormalHours.toFixed(2)} hrs`, leftX + 35, currentY);

        doc.setFont("helvetica", "bold"); doc.text("OT Hours:", rightX, currentY);
        doc.setFont("helvetica", "normal"); doc.text(`${totalOTHours.toFixed(2)} hrs`, rightX + 25, currentY);

        currentY += 6;

        // Row 5
        doc.setFont("helvetica", "bold"); doc.text("Total Hours:", leftX, currentY);
        doc.setFont("helvetica", "normal"); doc.text(`${totalHours.toFixed(2)} hrs`, leftX + 35, currentY);

        doc.line(14, currentY + 4, 196, currentY + 4);

        // --- 4. EARNINGS & DEDUCTIONS TABLE ---
        const tableY = 75;
        doc.setFontSize(10);

        // Calculate Dynamic Height (Include Payments if any?? No, payments go in summary usually, or separate table)
        // Keeping logic: Earnings | Deductions (Advances)
        const earningsRows = 3; // Basic, OT, Fare
        const deductionRows = Math.max(1, adv.length);
        const maxRows = Math.max(earningsRows, deductionRows);
        const rowHeight = 8;
        const headerHeight = 8;
        const paddingBottom = 6;
        const tableHeight = headerHeight + (maxRows * rowHeight) + paddingBottom;

        // Headers
        doc.setFillColor(240, 240, 240);
        doc.rect(14, tableY, 91, headerHeight, 'F');
        doc.rect(105, tableY, 91, headerHeight, 'F');

        doc.setFont("helvetica", "bold");
        doc.text("EARNINGS", 18, tableY + 6);
        doc.text("AMOUNT", 95, tableY + 6, null, null, "right");
        doc.text("DEDUCTIONS", 109, tableY + 6);
        doc.text("AMOUNT", 186, tableY + 6, null, null, "right");

        // Content
        let contentY = tableY + 14;
        doc.setFont("helvetica", "normal");

        // Earnings (Fixed)
        doc.text("Basic Salary", 18, contentY);
        doc.text(basicPay.toFixed(2), 95, contentY, null, null, "right");

        doc.text("Overtime", 18, contentY + 8);
        doc.text(otPay.toFixed(2), 95, contentY + 8, null, null, "right");

        doc.text("Travel / Fare", 18, contentY + 16);
        doc.text(totalFare.toFixed(2), 95, contentY + 16, null, null, "right");

        // Deductions (Advances Loop)
        let dedY = contentY;
        if (adv.length > 0) {
            adv.forEach(a => {
                const d = a.date.split('-');
                doc.text(`Adv (${d[2]}/${d[1]})`, 109, dedY);
                doc.text(a.amount.toFixed(2), 186, dedY, null, null, "right");
                dedY += 8;
            });
        } else {
            doc.text("No Deductions", 109, dedY);
        }

        // Boxes
        doc.rect(14, tableY, 91, tableHeight); // Earnings Box
        doc.rect(105, tableY, 91, tableHeight); // Deductions Box

        // Totals Row
        const totalY = tableY + tableHeight;
        doc.setFont("helvetica", "bold");
        doc.rect(14, totalY, 91, 10);
        doc.text("Total Earnings", 18, totalY + 7);
        doc.text(`Rs. ${Math.round(totalEarned)}`, 95, totalY + 7, null, null, "right");

        doc.rect(105, totalY, 91, 10);
        doc.text("Total Deductions", 109, totalY + 7);
        doc.text(`Rs. ${totalAdv.toFixed(2)}`, 186, totalY + 7, null, null, "right"); // Only advances here

        // --- PREVIOUS BALANCE ROW (Added Padding & Box) ---
        const prevBalPaddingTop = 15;
        const prevBalY = totalY + 10 + prevBalPaddingTop; // Total Row is 10 high

        // Previous Balance Box (Light Background)
        doc.setFillColor(248, 250, 252); // Very light gray/blue
        doc.setDrawColor(226, 232, 240); // Soft border
        doc.rect(14, prevBalY - 6, 182, 10, 'FD'); // Fill and Draw

        doc.setFontSize(10);
        doc.setFont("helvetica", "bold");
        doc.text("Previous Balance:", 18, prevBalY + 1);

        // Choose color based on sign
        if (previousBalance < 0) doc.setTextColor(220, 38, 38); // Red
        else if (previousBalance > 0) doc.setTextColor(16, 185, 129); // Green

        doc.text(`Rs. ${previousBalance}`, 186, prevBalY + 1, null, null, "right"); // Aligned with Amount
        doc.setTextColor(0, 0, 0); // Reset

        // --- 5. NET PAYABLE & PAYMENT SUMMARY ---
        const summaryY = prevBalY + 15; // Consistent padding below Prev Bal

        doc.setFontSize(11);
        doc.setFont("helvetica", "bold");
        doc.text("Net Payable (Earnings - Deductions + Prev):", 14, summaryY);
        doc.setFontSize(13);
        doc.text(`Rs. ${Math.round(netPayable)}`, 105, summaryY);

        // Add Payments Section
        let paymentY = summaryY + 12;

        if (payments.length > 0) {
            doc.setFontSize(10);
            doc.setFont("helvetica", "bold");
            doc.text("Less: Salary Payments:", 14, paymentY);
            doc.setFont("helvetica", "normal");

            paymentY += 6; // Initial gap

            payments.forEach(p => {
                // align details nicely
                const payDetail = `Paid (${p.date.split('-').reverse().slice(0, 2).join('/')}) [${p.mode}]`;
                doc.text(payDetail, 60, paymentY);
                doc.text(`(-) Rs. ${p.amount}`, 140, paymentY, null, null, "right");
                paymentY += 6;
            });

            // Line above Net Balance
            doc.setLineWidth(0.5);
            doc.line(14, paymentY + 2, 140, paymentY + 2);
            paymentY += 8;

            doc.setFont("helvetica", "bold");
            doc.text("Net Balance Due:", 14, paymentY);

            // Fix Floating Point Errors (e.g. -0.05 -> 0)
            let finalDue = remainingDue;
            if (Math.abs(finalDue) < 1) finalDue = 0;
            else finalDue = Math.round(finalDue);

            doc.setFontSize(14);
            const dueColor = finalDue <= 0 ? [16, 185, 129] : [220, 38, 38]; // Green if paid, Red if due
            doc.setTextColor(dueColor[0], dueColor[1], dueColor[2]);
            doc.text(`Rs. ${finalDue}`, 140, paymentY, null, null, "right");
            doc.setTextColor(0, 0, 0); // Reset
        } else {
            // No payments made yet
            doc.setFont("helvetica", "bold");
            doc.text("Net Balance Due:", 14, paymentY);
            doc.setFontSize(14);
            doc.setTextColor(220, 38, 38);
            doc.text(`Rs. ${Math.round(netPayable)}`, 140, paymentY, null, null, "right");
            doc.setTextColor(0, 0, 0); // Reset
        }

        // Amount in Words
        doc.setFontSize(10);
        doc.setFont("helvetica", "italic");
        doc.text(`Amount in Words: ${amountInWords}`, 14, paymentY + 12);

        // --- 6. FOOTER ---
        const finalY = paymentY + 35;

        // Signatures
        doc.setFont("helvetica", "normal");
        doc.line(14, finalY, 60, finalY);
        doc.text("Employee Signature", 20, finalY + 5);

        doc.line(140, finalY, 190, finalY);
        doc.text("Authorized Signatory", 145, finalY + 5);

        doc.setFontSize(8);
        doc.text("This is a computer-generated payslip.", 105, finalY + 20, null, null, "center");

        // --- STAMP ---
        if (remainingDue <= 0.5) { // Looser check for float errors
            // Find last payment date
            const lastPayDate = payments.length > 0 ? payments.sort((a, b) => new Date(b.date) - new Date(a.date))[0].date : '';
            const formattedDate = lastPayDate.split('-').reverse().join('/');

            // Status Text
            doc.setFontSize(12);
            doc.setTextColor(16, 185, 129); // Green
            doc.setFont("helvetica", "bold");
            doc.text(`Status: SETTLED on ${formattedDate}`, 14, paymentY + 22); // Below Amount in Words

            // VISUAL STAMP


            // Redraw Box/Text cleaner manually
            doc.saveGraphicsState();
            doc.setGState(new doc.GState({ opacity: 0.4 }));
            doc.setTextColor(16, 185, 129);
            doc.setDrawColor(16, 185, 129);
            doc.setFontSize(30);

            // Translate to stamp position to rotate easily
            const sX = 150;
            const sY = summaryY + 15;

            const angle = -15;
            const rad = angle * (Math.PI / 180);
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);

            // We will just draw it casually over the Deduction Summary area
            doc.text("PAID", sX, sY, { angle: -15 });

            // Draw a rounded rect around it? 
            // Just text is often enough for digital stamps, but let's try a box
            // We'll skip the box to avoid alignment headaches, a big bold PAID is standard.
            doc.restoreGraphicsState();
        }

        doc.save(`Payslip_${emp.name}_${month}.pdf`);
    } catch (err) {
        console.error("PDF Generation Error:", err);
        alert("Error generating PDF. Please try again.\n" + err.message);
    }
}

function openEmployeeModal(empId) {
    currentModalEmployee = employeesData.find(e => e.id === empId); // Set Global
    if (!currentModalEmployee) return;

    document.getElementById('modal-emp-name').innerText = currentModalEmployee.name;

    // Populate Details
    const isSupervisorModal = currentModalEmployee.employee_type === 'fixed_salary';
    const hourly = (currentModalEmployee.salary / globalSettings.standardHours).toFixed(2);
    document.getElementById('modal-emp-details').innerHTML = isSupervisorModal
        ? `ID: <strong>${currentModalEmployee.customId || '-'}</strong> &nbsp;|&nbsp;
           Designation: <strong>${currentModalEmployee.designation || 'Supervisor'}</strong> &nbsp;|&nbsp;
           <span style="background:#4f46e5;color:white;font-size:0.8em;padding:2px 8px;border-radius:20px;font-weight:600;">&#128084; Fixed Salary Supervisor</span> &nbsp;|&nbsp;
           Monthly Salary: <strong style="color:#4f46e5;">₹${currentModalEmployee.salary}</strong>`
        : `ID: <strong>${currentModalEmployee.customId || '-'}</strong> &nbsp;|&nbsp;
           Designation: <strong>${currentModalEmployee.designation || 'Worker'}</strong> &nbsp;|&nbsp;
           Daily Salary: <strong>₹${currentModalEmployee.salary}</strong> &nbsp;|&nbsp;
           Hourly Rate: <strong>₹${hourly}</strong>`;

    // Default to current month
    const now = new Date();
    const monthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    document.getElementById('modal-month-picker').value = monthStr;
    currentModalMonth = monthStr; // Set Global

    document.getElementById('emp-detail-modal').style.display = 'flex';
    updateModalData();
}

function closeModal() {
    document.getElementById('emp-detail-modal').style.display = 'none';
}

async function updateModalData() {
    if (!currentModalEmployee) return;

    const monthInput = document.getElementById('modal-month-picker');
    currentModalMonth = monthInput.value; // Sync Global

    const emp = currentModalEmployee;
    const month = currentModalMonth;

    // Fetch ALL data fresh to ensure modal is accurate
    const [attRes, advRes, debRes, payRes] = await Promise.all([
        fetch(`${API_URL}/attendance`),
        fetch(`${API_URL}/advances`),
        fetch(`${API_URL}/debit-notes`),
        fetch(`${API_URL}/payments`)
    ]);

    // Update Globals so exportToCSV works
    attendanceData = await attRes.json();
    advancesData = await advRes.json();
    debitNotesData = await debRes.json();
    paymentsData = await payRes.json();

    const allAttendance = attendanceData;
    const allAdvances = advancesData;
    const allDebitNotes = debitNotesData;
    const allPayments = paymentsData;

    // Filter Data for Specific Employee and Month
    const att = allAttendance.filter(a => String(a.employeeId) === String(emp.id) && a.date.startsWith(month));
    const adv = allAdvances.filter(a => String(a.employeeId) === String(emp.id) && (a.deductionMonth ? a.deductionMonth === month : a.date.startsWith(month)));
    const deb = allDebitNotes.filter(d => String(d.employeeId) === String(emp.id) && (d.deductionMonth || (d.date ? d.date.substring(0, 7) : '')) === month);
    const payments = allPayments.filter(p => String(p.employeeId) === String(emp.id) && p.salaryMonth === month);

    // Calculate Stats
    const isSupervisorUpdate = emp.employee_type === 'fixed_salary';
    const [selYear, selMon] = month.split('-').map(Number);
    const daysInMonth = new Date(selYear, selMon, 0).getDate();

    // Calculate days elapsed till date for the selected month
    const now = new Date();
    const todayYYYY = now.getFullYear();
    const todayMM = now.getMonth() + 1;
    const todayDD = now.getDate();

    let daysTillDate = daysInMonth;
    if (selYear < todayYYYY || (selYear === todayYYYY && selMon < todayMM)) {
        daysTillDate = daysInMonth; // Past month: all days elapsed
    } else if (selYear > todayYYYY || (selYear === todayYYYY && selMon > todayMM)) {
        daysTillDate = 0; // Future month: 0 days elapsed
    } else {
        daysTillDate = todayDD; // Current month: days elapsed up to today
    }

    // Count holidays in this month up to today
    const holsTillDate = holidays.filter(h => {
        if (!h.startsWith(month)) return false;
        const dayNum = parseInt(h.split('-')[2], 10);
        return dayNum <= daysTillDate;
    }).length;

    const present = att.length;
    const workingDaysTillDate = Math.max(0, daysTillDate - holsTillDate);
    const absent = Math.max(0, workingDaysTillDate - present);

    let earned = 0;
    let totalNormalHours = 0;
    let totalOTHours = 0;
    let totalBasePay = 0;
    let totalOTPay = 0;
    let totalFare = 0;

    const attBody = document.getElementById('modal-att-body');
    attBody.innerHTML = '';

    if (isSupervisorUpdate) {
        // Supervisor: fixed monthly salary, no attendance tracking
        totalFare = parseFloat(emp.monthly_fare) || 0;
        earned = salaryOn(emp, `${month}-01`) + totalFare;
        totalBasePay = salaryOn(emp, `${month}-01`);
        // Show a placeholder row in attendance table
        const fareNote = totalFare > 0 ? ` + Fare: ₹${totalFare}` : '';
        attBody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#4f46e5;padding:1rem;font-weight:600;">&#128084; Fixed Salary Supervisor — Monthly Salary: ₹${salaryOn(emp, `${month}-01`)}${fareNote}</td></tr>`;

        // Hide attendance-specific stat cards for supervisor
        const presentCard = document.getElementById('modal-present');
        const absentCard = document.getElementById('modal-absent');
        const normalHoursCard = document.getElementById('modal-normal-hours');
        const otHoursCard = document.getElementById('modal-ot-hours');
        if (presentCard) presentCard.closest('.stat-card').style.display = 'none';
        if (absentCard) absentCard.closest('.stat-card').style.display = 'none';
        if (normalHoursCard) normalHoursCard.closest('.stat-card').style.display = 'none';
        if (otHoursCard) otHoursCard.closest('.stat-card').style.display = 'none';
    } else {
        // Restore stat cards visibility (in case previously hidden)
        const presentCard = document.getElementById('modal-present');
        const absentCard = document.getElementById('modal-absent');
        const normalHoursCard = document.getElementById('modal-normal-hours');
        const otHoursCard = document.getElementById('modal-ot-hours');
        if (presentCard) presentCard.closest('.stat-card').style.display = '';
        if (absentCard) absentCard.closest('.stat-card').style.display = '';
        if (normalHoursCard) normalHoursCard.closest('.stat-card').style.display = '';
        if (otHoursCard) otHoursCard.closest('.stat-card').style.display = '';

        // Sort Attendance by Date
        att.sort((a, b) => new Date(a.date) - new Date(b.date)).forEach(a => {
            const wh = parseFloat(a.workedHours || a.totalHours || a.worked_hours || a.hours || 0);
            const sal = salaryOn(emp, a.date);
            const normalRate = sal / globalSettings.standardHours;
            let dayPay = 0;
            let otLabel = '';

            if (a.sundayMode) {
                // Sunday mode: full daily salary
                dayPay = sal;
                totalNormalHours += wh;
                totalBasePay += dayPay;
                otLabel = ' <span style="color:#16a34a; font-weight:600; font-size:0.85em;">(S)</span>';
            } else if (a.slabMode && wh > globalSettings.standardHours) {
                const normalPart = normalRate * globalSettings.standardHours;
                const extraPart = (sal / globalSettings.slabHours) * (wh - globalSettings.standardHours);
                dayPay = normalPart + extraPart;
                otLabel = ' <span style="color:#d97706; font-weight:600; font-size:0.85em;">(OT)</span>';

                totalNormalHours += globalSettings.standardHours;
                totalOTHours += (wh - globalSettings.standardHours);
                totalBasePay += normalPart;
                totalOTPay += extraPart;
            } else {
                dayPay = normalRate * wh;
                totalNormalHours += wh;
                totalBasePay += dayPay;
            }

            const fareAmt = parseFloat(a.fare) || 0;
            totalFare += fareAmt;
            earned += dayPay + fareAmt;

            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td data-label="Date">${a.date} ${holidays.includes(a.date) ? '<span style="color:var(--danger)">(H)</span>' : ''}</td>
                <td data-label="In">${formatTimeTo12h(a.timeIn)}</td>
                <td data-label="Out">${formatTimeTo12h(a.timeOut)}</td>
                <td data-label="Hours">${wh.toFixed(2)}${otLabel}</td>
                <td data-label="Earned">₹${Math.round(dayPay)}</td>
            `;
            attBody.appendChild(tr);
        });
    }

    const totalAdv = adv.reduce((sum, a) => sum + a.amount, 0);

    // Fetch Previous Balance
    let previousBalance = 0;
    try {
        const payrollRes = await fetch(`${API_URL}/payroll?month=${month}`);
        const payrollList = await payrollRes.json();
        const empPayroll = payrollList.find(p => String(p.employee.id) === String(emp.id));
        if (empPayroll) {
            previousBalance = empPayroll.previousBalance || 0;
        }
    } catch (e) {
        console.warn("Could not fetch previous balance for modal", e);
    }

    const net = earned - totalAdv + previousBalance;
    const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);
    const balance = Math.round(net - totalPaid);

    // Show Previous Balance in Modal
    // We'll inject it before the Payable Card or inside it
    const prevBalDiv = document.getElementById('modal-prev-balance');

    // Update New Cards
    document.getElementById('modal-normal-hours').innerText = totalNormalHours.toFixed(2);
    document.getElementById('modal-ot-hours').innerText = totalOTHours.toFixed(2);

    const payableLabel = document.querySelector('#modal-payable').previousElementSibling;
    if (payableLabel) {
        // Build initials tag for top-right e.g. (S+OT+F)
        const tags = ['S'];
        if (totalOTPay > 0) tags.push('OT');
        if (totalFare > 0) tags.push('F');
        payableLabel.innerHTML = `<span style="display:flex;justify-content:space-between;align-items:center;"><span>Net Payable</span><span style="font-size:0.72em;font-weight:normal;opacity:0.65;">(${tags.join('+')})</span></span>`;
    }



    document.getElementById('modal-present').innerText = present;
    document.getElementById('modal-absent').innerText = absent;

    // --- PREVIOUS BALANCE CARD ---
    const prevBalEl = document.getElementById('modal-prev-balance');
    const prevBalCard = document.getElementById('modal-card-prev');

    if (prevBalEl && prevBalCard) {
        if (previousBalance === 0) {
            prevBalEl.innerHTML = `<span style="color:inherit">-</span>`;
            prevBalCard.className = 'stat-card card-neutral';
        } else {
            const isNeg = previousBalance < 0;
            prevBalEl.innerHTML = `<span style="font-weight: bold; white-space: nowrap; display: inline-block;">${previousBalance > 0 ? '+' : ''}₹${previousBalance}</span>`;
            prevBalCard.className = `stat-card ${isNeg ? 'card-negative' : 'card-positive'}`;
        }
    }

    // Update Net Payable Card
    const payableEl = document.getElementById('modal-payable');
    const payableCard = payableEl.parentElement;

    // Build compact numbers-only breakdown inside card
    const numParts = [`₹${Math.round(totalBasePay)}`];
    if (totalOTPay > 0) numParts.push(`₹${Math.round(totalOTPay)}`);
    if (totalFare > 0) numParts.push(`₹${Math.round(totalFare)}`);
    const numbersLine = numParts.join('+');
    const numHtml = `<div style="font-size:0.6em;font-weight:normal;margin-top:2px;opacity:0.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${numbersLine}</div>`;

    const dueAmount = Math.round(net - totalPaid);

    if (dueAmount <= 0 && totalPaid > 0) {
        payableEl.innerHTML = `<span style="font-weight:bold;">SETTLED</span>${numHtml}`;
        payableCard.className = 'stat-card card-positive';
    } else if (totalPaid > 0) {
        payableEl.innerHTML = `<span style="white-space:nowrap;display:inline-block;">₹${dueAmount}</span>${numHtml}<div style="font-size:0.58em;font-weight:normal;margin-top:2px;opacity:0.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Due:₹${dueAmount} | Pd:₹${totalPaid}</div>`;
        payableCard.className = 'stat-card card-warning';
    } else {
        payableEl.innerHTML = `<span style="white-space:nowrap;display:inline-block;">₹${Math.round(net)}</span>${numHtml}`;
        payableCard.className = 'stat-card card-neutral';
    }

    // Render Advance Body
    const advBody = document.getElementById('modal-adv-body');
    advBody.innerHTML = '';
    adv.forEach(a => {
        const tr = document.createElement('tr');
        const viewLink = a.screenshot ?
            `<a href="#" onclick="showPreview('${a.screenshot.replace(/'/g, "\\'")}', 'Advance Payment', '${a.date}', '${a.amount}'); return false;" style="color: var(--secondary); text-decoration: none; font-weight: 500;">View</a>`
            : '-';
        tr.innerHTML = `
            <td data-label="Date">${a.date}</td>
            <td data-label="Amount" style="color:var(--danger)">₹${a.amount}</td>
            <td data-label="Notes">${a.notes || '-'}</td>
            <td data-label="Proof">${viewLink}</td>
        `;
        advBody.appendChild(tr);
    });

    // Render Debit Notes Body
    const debBody = document.getElementById('modal-deb-body');
    if (debBody) {
        debBody.innerHTML = '';
        if (deb.length === 0) {
            debBody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--gray);">No tool deductions/fines for this month</td></tr>';
        } else {
            deb.forEach(d => {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td data-label="Date">${d.date}</td>
                    <td data-label="Amount" style="color:#e11d48; font-weight:bold;">₹${d.amount}</td>
                    <td data-label="Reason">${d.reason}</td>
                `;
                debBody.appendChild(tr);
            });
        }
    }

    // Render Payment Body
    const payBody = document.getElementById('modal-pay-body');
    payBody.innerHTML = '';
    if (payments.length === 0) {
        payBody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:var(--gray);">No payments recorded yet</td></tr>';
    } else {
        payments.forEach(p => {
            const tr = document.createElement('tr');
            const viewLink = p.screenshot ?
                `<a href="#" onclick="showPreview('${p.screenshot.replace(/'/g, "\\'")}', 'Salary Payment', '${p.date}', '${p.amount}'); return false;" style="color: var(--secondary); text-decoration: none; font-weight: 500;">View</a>`
                : '-';

            tr.innerHTML = `
                <td data-label="Date">${p.date}</td>
                <td data-label="Mode">${p.mode}</td>
                <td data-label="Amount" style="color: #10b981; font-weight: bold;">₹${p.amount}</td>
                <td data-label="Proof">${viewLink}</td>
            `;
            payBody.appendChild(tr);
        });
    }
}

// Salary in force on a day (YYYY-MM-DD). Mirrors backend/services/salary.js
function salaryOn(emp, date) {
    const later = (emp.salaryRevisions || []).filter(r => r.effectiveFrom > date).sort((a, b) => (a.effectiveFrom > b.effectiveFrom ? 1 : -1));
    return later.length ? (parseFloat(later[0].oldSalary) || 0) : (parseFloat(emp.salary) || 0);
}

// --- EMPLOYEES (Updated with Global Settings) ---
async function loadEmployees() {
    const res = await fetch(`${API_URL}/employees`);
    employeesData = await res.json();
    employeesData.sort((a, b) => a.name.localeCompare(b.name));

    const tbody = document.getElementById('employee-table-body');
    tbody.innerHTML = '';

    employeesData.forEach(emp => {
        const tr = document.createElement('tr');
        const isFixed = emp.employee_type === 'fixed_salary';
        const typeBadge = isFixed
            ? '<span style="background:#4f46e5;color:white;font-size:0.72em;padding:2px 8px;border-radius:20px;font-weight:600;">&#128084; Supervisor</span>'
            : '<span style="background:#10b981;color:white;font-size:0.72em;padding:2px 8px;border-radius:20px;font-weight:600;">&#128119; Worker</span>';
        const salaryLabel = isFixed ? `₹${emp.salary}/mo` : `₹${emp.salary}/day`;
        const isRestricted = emp.restrictEarlyCheckIn !== false;
        tr.innerHTML = `
            <td data-label="Name">${emp.name}</td>
            <td data-label="Contact">${emp.contact}</td>
            <td data-label="Type">${typeBadge}</td>
            <td data-label="Salary">${salaryLabel}</td>
            <td data-label="9 AM RESTRICTION" style="text-align:center;">
                <label class="switch-sm">
                    <input type="checkbox" ${isRestricted ? 'checked' : ''} onchange="toggleEmployeeEarlyCheckIn('${emp.id}', this.checked)">
                    <span class="slider"></span>
                </label>
            </td>
            <td data-label="Actions">
                <div class="action-buttons">
                    <button class="btn" style="background: var(--warning); color: white; padding: 0.25rem 0.5rem;" onclick="editEmployee('${emp.id}')">✏️</button>
                    <button class="btn" style="background: var(--danger); color: white; padding: 0.25rem 0.5rem;" onclick="deleteEmployee('${emp.id}', \`${emp.name}\`)">🗑️</button>
                </div>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

async function toggleEmployeeEarlyCheckIn(empId, isChecked) {
    const emp = employeesData.find(e => e.id === empId);
    if (!emp) return;
    const oldVal = emp.restrictEarlyCheckIn;
    emp.restrictEarlyCheckIn = isChecked;
    try {
        const res = await fetch(`${API_URL}/employees/${empId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ restrictEarlyCheckIn: isChecked })
        });
        if (!res.ok) throw new Error("Failed to update employee restriction");
    } catch (e) {
        emp.restrictEarlyCheckIn = oldVal;
        alert('Failed to update 9 AM check-in restriction: ' + e.message);
        loadEmployees();
    }
}

function editEmployee(id) {
    const emp = employeesData.find(e => e.id === id);
    if (!emp) return;

    document.getElementById('emp-id').value = emp.id;
    document.getElementById('emp-name').value = emp.name;
    document.getElementById('emp-contact').value = emp.contact;
    document.getElementById('emp-salary').value = emp.salary;
    // New Fields
    document.getElementById('emp-custom-id').value = emp.customId || '';
    document.getElementById('emp-designation').value = emp.designation || '';
    document.getElementById('emp-password').value = emp.password || '123456';
    const typeEl = document.getElementById('emp-type');
    if (typeEl) typeEl.value = emp.employee_type || 'daily_wage';
    // Monthly fare for supervisors
    const fareEl = document.getElementById('emp-monthly-fare');
    if (fareEl) fareEl.value = emp.monthly_fare || '';
    toggleMonthlyFareField();

    const restrictEl = document.getElementById('emp-restrict-early');
    if (restrictEl) restrictEl.checked = emp.restrictEarlyCheckIn !== false;

    document.getElementById('emp-submit-btn').innerText = 'Update Employee';
    document.getElementById('emp-cancel-btn').style.display = 'inline-block';
    document.getElementById('emp-increase-box').style.display = '';
    document.getElementById('emp-increase-amount').value = '';
    document.getElementById('emp-increase-date').value = '';
    document.getElementById('employee-form').scrollIntoView({ behavior: 'smooth' });
}

function resetEmployeeForm() {
    document.getElementById('employee-form').reset();
    document.getElementById('emp-id').value = '';
    document.getElementById('emp-submit-btn').innerText = 'Add Employee';
    document.getElementById('emp-cancel-btn').style.display = 'none';
    // Hide monthly fare row when form resets (defaults back to daily_wage)
    const fareRow = document.getElementById('emp-monthly-fare-row');
    if (fareRow) fareRow.style.display = 'none';

    const restrictEl = document.getElementById('emp-restrict-early');
    if (restrictEl) restrictEl.checked = true;
    document.getElementById('emp-increase-box').style.display = 'none';
}

async function applySalaryIncrease() {
    const id = document.getElementById('emp-id').value;
    const amount = document.getElementById('emp-increase-amount').value;
    const effectiveFrom = document.getElementById('emp-increase-date').value;
    if (!id) return alert('Click ✏️ on an employee first.');
    if (!(parseFloat(amount) > 0) || !effectiveFrom) return alert('Enter the increase amount and the date it starts from.');
    const res = await fetch(`${API_URL}/employees/${id}/salary-increase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount, effectiveFrom })
    });
    const data = await res.json();
    if (!res.ok) return alert('Failed: ' + data.error);
    alert(`Salary increased from ₹${data.oldSalary} to ₹${data.newSalary} from ${effectiveFrom}. Earlier payslips are unchanged.`);
    resetEmployeeForm();
    loadEmployees();
}

function toggleMonthlyFareField() {
    const typeEl = document.getElementById('emp-type');
    const fareRow = document.getElementById('emp-monthly-fare-row');
    if (!typeEl || !fareRow) return;
    fareRow.style.display = typeEl.value === 'fixed_salary' ? '' : 'none';
}

async function deleteEmployee(id, name) {
    const confirmationText = `Delete ${name}`;
    const userInput = prompt(`⚠️ WARNING: IRREVERSIBLE ACTION ⚠️\n\nDeleting this employee will permanently erase ALL their Attendance, Advance Payments, and Uploads.\n\nTo confirm, type exactly: ${confirmationText}`);

    if (userInput !== confirmationText) {
        if (userInput !== null) {
            alert("Deletion cancelled. The text you typed did not match the confirmation exactly.");
        }
        return;
    }

    if (!confirm(`Are you absolutely sure you want to delete ${name} and completely wipe their history from the database?`)) return;

    try {
        await fetch(`${API_URL}/employees/${id}`, { method: 'DELETE' });
        loadEmployees();
        alert(`Successfully deleted ${name} and all associated records.`);
    } catch (err) {
        console.error("Deletion failed:", err);
        alert("Failed to delete employee: " + err.message);
    }
}

// employee-form listener is registered dynamically in _initSection('employees')

// --- ATTENDANCE ---
async function loadAttendanceForm() {
    const res = await fetch(`${API_URL}/employees`);
    const employees = await res.json();

    const select = document.getElementById('att-employee');
    const filterSelect = document.getElementById('att-filter-employee');
    const currentVal = select.value;
    const currentFilterVal = filterSelect ? filterSelect.value : '';

    select.innerHTML = '<option value="">Select Employee</option>';
    if (filterSelect) {
        filterSelect.innerHTML = '<option value="">All Employees</option>';
    }

    // Sort Employees Alphabetically
    employees.sort((a, b) => a.name.localeCompare(b.name));

    employees.forEach(emp => {
        // Skip fixed_salary supervisors — attendance is not tracked for them
        if (emp.employee_type === 'fixed_salary') return;

        // Form Dropdown
        const opt = document.createElement('option');
        opt.value = emp.id;
        opt.dataset.salary = emp.salary;
        opt.innerText = emp.name;
        if (emp.id === currentVal) opt.selected = true;
        select.appendChild(opt);

        // Filter Dropdown
        if (filterSelect) {
            const fOpt = document.createElement('option');
            fOpt.value = emp.id; // Filter by ID
            fOpt.innerText = emp.name;
            if (emp.id === currentFilterVal) fOpt.selected = true;
            filterSelect.appendChild(fOpt);
        }
    });
}

async function markAttendance() {
    const employeeId = document.getElementById('att-employee').value;
    const date = document.getElementById('att-date').value || new Date().toISOString().split('T')[0];
    const timeIn = document.getElementById('att-in-time').value;
    const timeOut = document.getElementById('att-out-time').value;
    const empData = employeesData.find(e => e.id === employeeId);

    if (!employeeId || !timeIn || !timeOut) {
        alert('Please fill all fields (Employee, In Time, Out Time)');
        return;
    }

    // Calculate Hours
    const t1 = new Date(`2000-01-01T${timeIn}`);
    const t2 = new Date(`2000-01-01T${timeOut}`);
    let diff = (t2 - t1) / 1000 / 60 / 60;
    if (diff < 0) diff += 24; // Handle overnight? Assumes same day usually

    // Slab Mode Check (if worked > standardHours)
    // For now default to false unless we have a UI toggle. User didn't ask for toggle here yet.
    const slabMode = false;

    const payload = {
        employeeId,
        employeeName: empData ? empData.name : 'Unknown',
        date,
        timeIn,
        timeOut,
        workedHours: diff.toFixed(2),
        slabMode,
        fare: 0 // Default 0 for now
    };

    const res = await fetch(`${API_URL}/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });

    if (res.ok) {
        // Clear times
        document.getElementById('att-in-time').value = '';
        document.getElementById('att-out-time').value = '';
        loadAttendanceTable();
    } else {
        alert('Failed to mark attendance');
    }
}

// Wrapper to load everything needed for the Attendance Section
async function loadAttendance() {
    // Populate dropdown and table concurrently in parallel
    await Promise.all([
        loadAttendanceForm(),
        loadAttendanceTable()
    ]);

    // Set Date Picker to today if empty
    if (!document.getElementById('att-date').value) {
        document.getElementById('att-date').valueAsDate = new Date();
    }

    // Set default times for faster entry
    if (document.getElementById('att-time-in') && !document.getElementById('att-time-in').value) {
        document.getElementById('att-time-in').value = '09:00';
    }
    if (document.getElementById('att-time-out') && !document.getElementById('att-time-out').value) {
        document.getElementById('att-time-out').value = '18:00';
    }
}

function att_filter_date_changed() {
    const m = document.getElementById('att-filter-month');
    if (m) m.value = '';
    loadAttendanceTable();
}

function att_filter_month_changed() {
    document.getElementById('att-filter-date').value = '';
    loadAttendanceTable();
}

async function loadAttendanceTable() {
    const dateInput = document.getElementById('att-filter-date').value;
    const monthInput = document.getElementById('att-filter-month') ? document.getElementById('att-filter-month').value : '';

    // Default to today if nothing is selected
    if (!dateInput && !monthInput) {
        document.getElementById('att-filter-date').valueAsDate = new Date();
        return loadAttendanceTable();
    }

    const tbody = document.getElementById('attendance-table-body');
    tbody.innerHTML = '<tr><td colspan="12" style="text-align:center;color:var(--gray);padding:1.5rem;">⏳ Loading...</td></tr>';

    try {
        const [attRes, empRes] = await Promise.all([
            fetch(`${API_URL}/attendance`),
            fetch(`${API_URL}/employees`)
        ]);

        if (!attRes.ok || !empRes.ok) {
            const errData = !attRes.ok ? await attRes.json().catch(() => ({})) : {};
            throw new Error(errData.error || `Server error (${attRes.status}). Try again.`);
        }

        attendanceData = await attRes.json();
        if (!Array.isArray(attendanceData)) throw new Error('Invalid data received from server.');

        const employees = await empRes.json();
        const empMap = Object.fromEntries((Array.isArray(employees) ? employees : []).map(e => [String(e.id), e]));

        tbody.innerHTML = '';

        const empFilter = document.getElementById('att-filter-employee') ? document.getElementById('att-filter-employee').value : '';

        const filtered = attendanceData
            .filter(a => monthInput ? a.date.startsWith(monthInput) : a.date === dateInput)
            .filter(a => !empFilter || String(a.employeeId) === String(empFilter))
            .sort((a, b) => new Date(b.date) - new Date(a.date));

        if (filtered.length === 0) {
            tbody.innerHTML = '<tr><td colspan="12" style="text-align: center; color: var(--gray); padding: 2rem;">No attendance records found for this selection.</td></tr>';
            return;
        }

        filtered.forEach(att => {
            const emp = empMap[String(att.employeeId)];
            const empName = emp ? emp.name : (att.employeeName || 'Unknown') + (emp === undefined ? ' (Deleted)' : '');
            const defaultSalary = emp ? salaryOn(emp, att.date) : 0;

            // FIX: Use T00:00:00 to force local-time parsing (avoids UTC offset shifting the day by 1 in IST)
            const dateObj = new Date(att.date + 'T00:00:00');
            const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            const formattedDate = `${att.date} (${dayNames[dateObj.getDay()]})`;

            const workedHours = att.workedHours ? parseFloat(att.workedHours) : null;
            const salary = parseFloat(defaultSalary);

            // Use Global Settings
            const normalRate = salary / globalSettings.standardHours;
            let computedPay = 0;

            if (workedHours !== null) {
                if (att.sundayMode) {
                    computedPay = salary;
                } else if (att.slabMode && workedHours > globalSettings.standardHours) {
                    const extraHours = workedHours - globalSettings.standardHours;
                    const slabRate = salary / globalSettings.slabHours;
                    computedPay = (normalRate * globalSettings.standardHours) + (slabRate * extraHours);
                } else {
                    computedPay = normalRate * workedHours;
                }
            }

            const fare = parseFloat(att.fare || 0);
            const total = computedPay + fare;

            // Prepare Links HTML for IN
            let inLinks = '';
            if (att.checkInImage) {
                inLinks += `<a href="#" onclick="showPreview('${att.checkInImage}', 'In Photo', '${att.date}', ''); return false;" style="color:var(--secondary); text-decoration:none; display: block; margin-bottom:2px; font-size:0.85em;">📷 View</a>`;
            }
            if (att.checkInLoc) {
                let locObj = att.checkInLoc;
                if (typeof locObj === 'string') { try { locObj = JSON.parse(locObj); } catch(e) {} }
                const q = (locObj && locObj.lat) ? `${locObj.lat},${locObj.lng}` : String(att.checkInLoc);
                inLinks += `<a href="https://maps.google.com/?q=${encodeURIComponent(q)}" target="_blank" style="color:var(--primary); text-decoration:none; display: block; font-size:0.85em;">📍 Map</a>`;
            }
            if (!inLinks) inLinks = '<span style="color:var(--gray); font-size:0.8em">None</span>';

            // Prepare Links HTML for OUT
            let outLinks = '-';
            if (att.timeOut) {
                outLinks = '';
                if (att.checkOutImage) {
                    outLinks += `<a href="#" onclick="showPreview('${att.checkOutImage}', 'Out Photo', '${att.date}', ''); return false;" style="color:var(--secondary); text-decoration:none; display: block; margin-bottom:2px; font-size:0.85em;">📷 View</a>`;
                }
                if (att.checkOutLoc) {
                    let locObj = att.checkOutLoc;
                    if (typeof locObj === 'string') { try { locObj = JSON.parse(locObj); } catch(e) {} }
                    const q = (locObj && locObj.lat) ? `${locObj.lat},${locObj.lng}` : String(att.checkOutLoc);
                    outLinks += `<a href="https://maps.google.com/?q=${encodeURIComponent(q)}" target="_blank" style="color:var(--primary); text-decoration:none; display: block; font-size:0.85em;">📍 Map</a>`;
                }
                if (!outLinks) outLinks = '<span style="color:var(--gray); font-size:0.8em">None</span>';
            }

            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td data-label="Date">${formattedDate}</td>
                <td data-label="Employee" style="font-weight:500;">${empName}</td>
                <td data-label="Time In"><span style="font-weight:600; color:var(--dark)">${formatTimeTo12h(att.timeIn)}</span></td>
                <td data-label="In Links">${inLinks}</td>
                <td data-label="Time Out"><span style="font-weight:600; color:var(--dark)">${att.timeOut ? formatTimeTo12h(att.timeOut) : '-'}</span></td>
                <td data-label="Out Links">${outLinks}</td>
                <td data-label="Hrs">${workedHours !== null ? workedHours.toFixed(2) + 'h' : '-'}
                    ${att.slabMode && workedHours > globalSettings.standardHours ? '<span style="color:var(--warning); font-size: 0.8em"> (OT)</span>' : ''}
                    ${att.sundayMode ? '<span style="color:var(--success); font-size: 0.8em"> (S)</span>' : ''}
                </td>
                <td data-label="Mode">
                    <span style="padding: 2px 6px; border-radius: 4px; font-size: 0.75em; background: ${att.sundayMode ? '#fef08a; color: #854d0e' : (att.slabMode ? '#dcfce7; color: #166534' : '#e0e7ff; color: #3730a3')}">
                        ${att.sundayMode ? 'Sunday' : (att.slabMode ? 'Slab' : 'Norm')}
                    </span>
                </td>
                <td data-label="Salary">${workedHours !== null ? '₹' + Math.round(computedPay) : '-'}</td>
                <td data-label="Fare">₹${fare}</td>
                <td data-label="Total" style="font-weight: bold">${workedHours !== null ? '₹' + Math.round(total) : '₹' + Math.round(fare)}</td>
                <td data-label="Action">
                    <div class="action-buttons-stacked">
                        <button class="btn" style="background: var(--warning); color: white; padding: 0.25rem 0.5rem;" onclick="editAttendance('${att.id}')">✏️</button>
                        <button class="btn" style="background: var(--danger); color: white; padding: 0.25rem 0.5rem;" onclick="deleteAttendance('${att.id}')">🗑️</button>
                    </div>
                </td>
            `;
            tbody.appendChild(tr);
        });

    } catch (err) {
        console.error('loadAttendanceTable error:', err);
        tbody.innerHTML = `<tr><td colspan="12" style="text-align:center;padding:1.5rem;">
            <div style="color:#b91c1c;background:#fee2e2;border:1px solid #fca5a5;border-radius:8px;padding:1rem;">
                <strong>⚠️ Failed to load records</strong><br>
                <span style="font-size:0.85rem;">${err.message}</span><br>
                <button class="btn btn-primary" style="margin-top:0.75rem;" onclick="loadAttendanceTable()">🔄 Retry</button>
            </div>
        </td></tr>`;
    }
}

function editAttendance(id) {
    const att = attendanceData.find(a => a.id === id);
    if (!att) return;
    document.getElementById('att-id').value = att.id;
    document.getElementById('att-date').value = att.date;
    document.getElementById('att-employee').value = att.employeeId;
    document.getElementById('att-slab-mode').checked = att.slabMode || false;
    document.getElementById('att-sunday-mode').checked = att.sundayMode || false;
    document.getElementById('att-time-in').value = att.timeIn;
    document.getElementById('att-time-out').value = att.timeOut;
    document.getElementById('att-fare').value = att.fare;
    calculatePreview();
    document.getElementById('att-submit-btn').innerText = 'Update Attendance';
    document.getElementById('att-cancel-btn').style.display = 'inline-block';
    document.getElementById('attendance-form').scrollIntoView({ behavior: 'smooth' });
}

function resetAttendanceForm(fullReset = true) {
    if (fullReset) {
        document.getElementById('attendance-form').reset();
        document.getElementById('att-id').value = '';
        const submitBtn = document.getElementById('att-submit-btn');
        submitBtn.innerText = 'Submit Attendance';
        submitBtn.disabled = false;
        submitBtn.style.background = '';
        document.getElementById('att-cancel-btn').style.display = 'none';
        document.getElementById('att-result').innerHTML = '';
        document.getElementById('att-date').valueAsDate = new Date();
        document.getElementById('att-time-in').value = '09:00';
        document.getElementById('att-time-out').value = '18:00';
        document.getElementById('att-slab-mode').checked = false;
        document.getElementById('att-sunday-mode').checked = false;
    } else {
        // Partial reset for fast entry of new records
        document.getElementById('att-id').value = '';
        document.getElementById('att-employee').value = '';
        const submitBtn = document.getElementById('att-submit-btn');
        submitBtn.innerText = 'Submit Attendance';
        submitBtn.disabled = false;
        submitBtn.style.background = '';
        document.getElementById('att-cancel-btn').style.display = 'none';

        // Auto-select next employee
        const empSelect = document.getElementById('att-employee');
        if (empSelect.selectedIndex < empSelect.options.length - 1) {
            empSelect.selectedIndex += 1;
            calculatePreview();
        } else {
            // Reached the end, reset back to 'Select Employee'
            empSelect.selectedIndex = 0;
            document.getElementById('att-result').innerHTML = '';
        }
    }
}

async function deleteAttendance(id) {
    if (!confirm('Delete this record?')) return;
    await fetch(`${API_URL}/attendance/${id}`, { method: 'DELETE' });
    loadAttendanceTable();
    loadDashboard();
}

function calculatePreview() {
    const timeIn = document.getElementById('att-time-in').value;
    const timeOut = document.getElementById('att-time-out').value;
    const empSelect = document.getElementById('att-employee');
    const slabMode = document.getElementById('att-slab-mode').checked;
    const sundayMode = document.getElementById('att-sunday-mode').checked;

    if (!timeIn || !timeOut || !empSelect.value) {
        document.getElementById('att-result').innerHTML = '';
        return;
    }

    const start = new Date(`1970-01-01T${timeIn}Z`);
    const end = new Date(`1970-01-01T${timeOut}Z`);
    let diffMs = end - start;
    if (diffMs < 0) diffMs += 24 * 60 * 60 * 1000;
    const workedHours = diffMs / (1000 * 60 * 60);

    let salary = 0;
    if (empSelect.selectedOptions[0]) {
        const selEmp = employeesData.find(e => String(e.id) === String(empSelect.value));
        salary = selEmp ? salaryOn(selEmp, document.getElementById('att-date').value || new Date().toISOString().split('T')[0]) : 0;
    }

    // Use Global Settings
    const normalRate = salary / globalSettings.standardHours;
    let computedPay = 0;

    if (sundayMode) {
        computedPay = salary;
    } else if (slabMode && workedHours > globalSettings.standardHours) {
        const extraHours = workedHours - globalSettings.standardHours;
        const slabRate = salary / globalSettings.slabHours;
        computedPay = (normalRate * globalSettings.standardHours) + (slabRate * extraHours);
    } else {
        computedPay = normalRate * workedHours;
    }

    document.getElementById('att-result').innerHTML = `
        Worked: ${workedHours.toFixed(2)} hrs <br>
        Est. Salary: ₹${Math.round(computedPay)}
    `;
    return workedHours.toFixed(2);
}

// attendance-form + change listeners registered dynamically in _initSection('attendance')

// --- ADVANCES ---
async function loadAdvanceForm() {
    // Defaults
    if (!document.getElementById('adv-date').value) {
        document.getElementById('adv-date').valueAsDate = new Date();
    }
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    if (!document.getElementById('adv-deduction-month').value) {
        document.getElementById('adv-deduction-month').value = currentMonth;
    }

    const populateDropdowns = async () => {
        const res = await fetch(`${API_URL}/employees`);
        const employees = await res.json();

        const select = document.getElementById('adv-employee');
        const filterSelect = document.getElementById('adv-filter-employee');
        if (!select) return;

        const currentVal = select.value;
        const currentFilterVal = filterSelect ? filterSelect.value : '';

        select.innerHTML = '<option value="">Select Employee</option>';
        if (filterSelect) {
            filterSelect.innerHTML = '<option value="">All Employees</option>';
        }

        employees.sort((a, b) => a.name.localeCompare(b.name));

        employees.forEach(emp => {
            const isSupervisor = emp.employee_type === 'fixed_salary';
            const salaryLabel = isSupervisor ? `₹${emp.salary}/mo` : `₹${emp.salary}/day`;
            const opt = document.createElement('option');
            opt.value = emp.id;
            opt.textContent = `${emp.name} (${salaryLabel})`;
            select.appendChild(opt);

            if (filterSelect) {
                const fOpt = document.createElement('option');
                fOpt.value = emp.id;
                fOpt.innerText = `${emp.name} (${salaryLabel})`;
                filterSelect.appendChild(fOpt);
            }
        });

        if (currentVal) select.value = currentVal;
        if (filterSelect && currentFilterVal) filterSelect.value = currentFilterVal;
    };

    await Promise.all([
        populateDropdowns(),
        loadAdvanceTable()
    ]);
}

async function loadAdvanceTable() {
    let monthInput = document.getElementById('adv-filter-month');
    if (!monthInput.value) {
        const now = new Date();
        monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
    let monthFilter = monthInput.value;
    const empFilter = document.getElementById('adv-filter-employee') ? document.getElementById('adv-filter-employee').value : '';

    const [advRes, empRes] = await Promise.all([
        fetch(`${API_URL}/advances`),
        fetch(`${API_URL}/employees`)
    ]);
    advancesData = await advRes.json();
    const employees = await empRes.json();
    const empMap = Object.fromEntries(employees.map(e => [e.id, e]));

    // Filter Logic
    const filtered = advancesData
        .filter(a => !monthFilter || (a.deductionMonth || a.date.substring(0, 7)) === monthFilter)
        .filter(a => !empFilter || a.employeeId == empFilter);

    // Sort desc by date
    const sorted = filtered.sort((a, b) => new Date(b.date) - new Date(a.date));

    const tbody = document.getElementById('advance-table-body');
    tbody.innerHTML = '';

    if (sorted.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: var(--gray); padding: 2rem;">No advance records found for this selection.</td></tr>';
        return;
    }

    sorted.forEach(adv => {
        const empName = empMap[adv.employeeId] ? empMap[adv.employeeId].name : 'Unknown';
        const dedMonth = adv.deductionMonth || adv.date.substring(0, 7);
        const tr = document.createElement('tr');
        const viewLink = adv.screenshot ?
            `<a href="#" onclick="showPreview('${adv.screenshot.replace(/'/g, "\\'")}', 'Advance Payment', '${adv.date}', '${adv.amount}'); return false;" style="color: var(--secondary); text-decoration: none; font-weight: 500;">View</a>`
            : '-';

        tr.innerHTML = `
            <td data-label="Date">${adv.date}</td>
            <td data-label="Employee">${empName}</td>
            <td data-label="Amount" style="font-weight: bold; color: var(--danger)">₹${adv.amount}</td>
            <td data-label="Deduction Month">${dedMonth}</td>
            <td data-label="Mode">${adv.mode}</td>
            <td data-label="Notes">${adv.notes || '-'}</td>
            <td data-label="Screenshot">${viewLink}</td>
            <td data-label="Actions">
                <div class="action-buttons-stacked">
                    <button class="btn" style="background: var(--warning); color: white; padding: 0.25rem 0.5rem;" onclick="editAdvance('${adv.id}')">✏️</button>
                     <button class="btn" style="background: var(--danger); color: white; padding: 0.25rem 0.5rem;" onclick="deleteAdvance('${adv.id}')">🗑️</button>
                </div>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

function editAdvance(id) {
    const adv = advancesData.find(a => a.id === id);
    if (!adv) return;
    document.getElementById('adv-id').value = adv.id;
    document.getElementById('adv-employee').value = adv.employeeId;
    document.getElementById('adv-amount').value = adv.amount;
    document.getElementById('adv-date').value = adv.date;
    document.getElementById('adv-deduction-month').value = adv.deductionMonth || adv.date.substring(0, 7);
    document.getElementById('adv-mode').value = adv.mode;
    document.getElementById('adv-notes').value = adv.notes || '';
    document.getElementById('adv-submit-btn').innerText = 'Update Payment';
    document.getElementById('adv-cancel-btn').style.display = 'inline-block';
    document.getElementById('advance-form').scrollIntoView({ behavior: 'smooth' });
}

function resetAdvanceForm() {
    document.getElementById('advance-form').reset();
    document.getElementById('adv-id').value = '';
    const submitBtn = document.getElementById('adv-submit-btn');
    if (submitBtn) { submitBtn.innerText = 'Save Payment'; submitBtn.disabled = false; submitBtn.style.background = ''; }
    document.getElementById('adv-cancel-btn').style.display = 'none';
    document.getElementById('adv-date').valueAsDate = new Date();
    const now = new Date();
    document.getElementById('adv-deduction-month').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

async function deleteAdvance(id) {
    if (!confirm("Delete this advance payment?")) return;
    await fetch(`${API_URL}/advances/${id}`, { method: 'DELETE' });
    loadAdvanceTable();
    loadDashboard();
}

// --- DEBIT NOTES ---
async function loadDebitNoteForm() {
    // Defaults
    if (!document.getElementById('debit-date').value) {
        document.getElementById('debit-date').valueAsDate = new Date();
    }
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    if (!document.getElementById('debit-deduction-month').value) {
        document.getElementById('debit-deduction-month').value = currentMonth;
    }

    const populateDropdowns = async () => {
        const res = await fetch(`${API_URL}/employees`);
        const employees = await res.json();

        const select = document.getElementById('debit-employee');
        const filterSelect = document.getElementById('debit-filter-employee');
        if (!select) return;

        const currentVal = select.value;
        const currentFilterVal = filterSelect ? filterSelect.value : '';

        select.innerHTML = '<option value="">Select Employee</option>';
        if (filterSelect) {
            filterSelect.innerHTML = '<option value="">All Employees</option>';
        }

        employees.sort((a, b) => a.name.localeCompare(b.name));

        employees.forEach(emp => {
            const isSupervisor = emp.employee_type === 'fixed_salary';
            const salaryLabel = isSupervisor ? `₹${emp.salary}/mo` : `₹${emp.salary}/day`;
            const opt = document.createElement('option');
            opt.value = emp.id;
            opt.textContent = `${emp.name} (${salaryLabel})`;
            select.appendChild(opt);

            if (filterSelect) {
                const fOpt = document.createElement('option');
                fOpt.value = emp.id;
                fOpt.innerText = `${emp.name} (${salaryLabel})`;
                filterSelect.appendChild(fOpt);
            }
        });

        if (currentVal) select.value = currentVal;
        if (filterSelect && currentFilterVal) filterSelect.value = currentFilterVal;
    };

    await Promise.all([
        populateDropdowns(),
        loadDebitNoteTable()
    ]);
}

async function loadDebitNoteTable() {
    let monthInput = document.getElementById('debit-filter-month');
    if (monthInput && !monthInput.value) {
        const now = new Date();
        monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
    let monthFilter = monthInput ? monthInput.value : '';
    const empFilter = document.getElementById('debit-filter-employee') ? document.getElementById('debit-filter-employee').value : '';

    const [debitRes, empRes] = await Promise.all([
        fetch(`${API_URL}/debit-notes`),
        fetch(`${API_URL}/employees`)
    ]);
    debitNotesData = await debitRes.json();
    const employees = await empRes.json();
    const empMap = Object.fromEntries(employees.map(e => [e.id, e]));

    // Update KPI Stats
    const totalAllTime = debitNotesData.reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);
    const monthDeductions = debitNotesData
        .filter(d => (d.deductionMonth || (d.date ? d.date.substring(0, 7) : '')) === monthFilter)
        .reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);
    
    const totalStatEl = document.getElementById('debit-stat-total');
    const monthStatEl = document.getElementById('debit-stat-month');
    const countStatEl = document.getElementById('debit-stat-count');
    if (totalStatEl) totalStatEl.innerText = `₹${Math.round(totalAllTime)}`;
    if (monthStatEl) monthStatEl.innerText = `₹${Math.round(monthDeductions)}`;
    if (countStatEl) countStatEl.innerText = debitNotesData.length;

    // Filter Logic
    const filtered = debitNotesData
        .filter(d => !monthFilter || (d.deductionMonth || (d.date ? d.date.substring(0, 7) : '')) === monthFilter)
        .filter(d => !empFilter || d.employeeId == empFilter);

    // Sort desc by date
    const sorted = filtered.sort((a, b) => new Date(b.date) - new Date(a.date));

    const tbody = document.getElementById('debit-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    if (sorted.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--gray); padding: 2rem;">No debit notes found for this selection.</td></tr>';
        return;
    }

    sorted.forEach(deb => {
        const empName = empMap[deb.employeeId] ? empMap[deb.employeeId].name : 'Unknown';
        const dedMonth = deb.deductionMonth || (deb.date ? deb.date.substring(0, 7) : '-');
        const tr = document.createElement('tr');

        tr.innerHTML = `
            <td data-label="Date">${deb.date}</td>
            <td data-label="Employee">${empName}</td>
            <td data-label="Amount" style="font-weight: bold; color: #e11d48">₹${deb.amount}</td>
            <td data-label="Deduction Month">${dedMonth}</td>
            <td data-label="Reason">${deb.reason}</td>
            <td data-label="Actions">
                <div class="action-buttons-stacked">
                    <button class="btn" style="background: var(--warning); color: white; padding: 0.25rem 0.5rem;" onclick="editDebitNote('${deb.id}')">✏️</button>
                    <button class="btn" style="background: var(--danger); color: white; padding: 0.25rem 0.5rem;" onclick="deleteDebitNote('${deb.id}')">🗑️</button>
                </div>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

function editDebitNote(id) {
    const deb = debitNotesData.find(d => d.id === id);
    if (!deb) return;
    document.getElementById('debit-id').value = deb.id;
    document.getElementById('debit-employee').value = deb.employeeId;
    document.getElementById('debit-amount').value = deb.amount;
    document.getElementById('debit-date').value = deb.date;
    document.getElementById('debit-deduction-month').value = deb.deductionMonth || (deb.date ? deb.date.substring(0, 7) : '');
    document.getElementById('debit-reason').value = deb.reason || '';
    document.getElementById('debit-submit-btn').innerText = 'Update Debit Note';
    document.getElementById('debit-cancel-btn').style.display = 'inline-block';
    document.getElementById('debit-form-title').innerText = 'Edit Debit Note';
    document.getElementById('debit-form').scrollIntoView({ behavior: 'smooth' });
}

function resetDebitForm() {
    document.getElementById('debit-form').reset();
    document.getElementById('debit-id').value = '';
    const submitBtn = document.getElementById('debit-submit-btn');
    if (submitBtn) { submitBtn.innerText = 'Save Debit Note'; submitBtn.disabled = false; submitBtn.style.background = ''; }
    document.getElementById('debit-cancel-btn').style.display = 'none';
    document.getElementById('debit-form-title').innerText = 'Issue Debit Note (Tool Misplacement / Fine)';
    document.getElementById('debit-date').valueAsDate = new Date();
    const now = new Date();
    document.getElementById('debit-deduction-month').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

async function deleteDebitNote(id) {
    if (!confirm("Delete this debit note entry?")) return;
    await fetch(`${API_URL}/debit-notes/${id}`, { method: 'DELETE' });
    loadDebitNoteTable();
    loadDashboard();
}

// advance-form listener registered dynamically in _initSection('advance')

// --- PAYROLL ---
// --- PAYROLL ---
// --- PAYROLL ---
// --- PAYROLL ---
async function loadPayroll() {
    let monthInput = document.getElementById('payroll-month').value;
    if (!monthInput) {
        const now = new Date();
        monthInput = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        document.getElementById('payroll-month').value = monthInput;
    }

    const grid = document.getElementById('payroll-grid');
    grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; color: var(--gray); padding: 2rem;">⏳ Loading payroll...</div>';

    let payroll, paymentsRaw;
    try {
        const [res, payRes] = await Promise.all([
            fetch(`${API_URL}/payroll?month=${monthInput}`),
            fetch(`${API_URL}/payments`)
        ]);

        if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || `Server error: ${res.status}`);
        }
        if (!payRes.ok) {
            throw new Error(`Failed to load payments: ${payRes.status}`);
        }

        payroll = await res.json();
        currentPayrollData = Array.isArray(payroll) ? payroll : [];
        paymentsRaw = await payRes.json();
        paymentsData = Array.isArray(paymentsRaw) ? paymentsRaw : [];

        // Sync employeesData from payroll response so openEmployeeModal works
        // even when the Employees page has never been visited this session.
        if (Array.isArray(payroll) && payroll.length > 0) {
            const payrollEmpIds = new Set(payroll.map(p => p.employee.id));
            // Remove stale entries and add/update from payroll
            employeesData = employeesData.filter(e => !payrollEmpIds.has(e.id));
            payroll.forEach(p => { if (p.employee) employeesData.push(p.employee); });
        }
    } catch (err) {
        console.error('loadPayroll error:', err);
        grid.innerHTML = `<div style="grid-column:1/-1;background:#fee2e2;border:1px solid #fca5a5;border-radius:12px;padding:1.5rem;text-align:center;color:#b91c1c;">
            <h4 style="margin:0 0 0.5rem">⚠️ Failed to Load Payroll</h4>
            <p style="margin:0;font-size:0.9rem">${err.message}</p>
            <button class="btn btn-primary" style="margin-top:1rem" onclick="loadPayroll()">🔄 Retry</button>
        </div>`;
        return;
    }

    grid.innerHTML = '';

    if (!Array.isArray(payroll) || payroll.length === 0) {
        grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; color: var(--gray); padding: 2rem; background: var(--white); border-radius: 12px; border: 1px solid #e2e8f0;">No salary records found for this selection.</div>';
        return;
    }

    payroll.forEach(p => {
        // Fallbacks for undefined (in case server wasn't restarted)
        const paidTotal = p.paidTotal || 0;
        const remainingDue = p.remainingDue !== undefined ? p.remainingDue : p.finalPayable;
        const status = p.status || (paidTotal > 0 ? 'Partial' : 'Unpaid');
        const lastDate = p.lastPaymentDate ? p.lastPaymentDate.split('-').reverse().join('/') : '-';

        const statusColor = status === 'Settled' ? '#10b981' : (status === 'Partial' ? '#f59e0b' : '#ef4444');

        // Build per-payment edit/delete rows
        let proofHtml = '';
        const empPayments = paymentsData.filter(pay => pay.employeeId === p.employee.id && pay.salaryMonth === monthInput);
        if (empPayments.length > 0) {
            proofHtml = `<div style="margin-top: 0.75rem; border-top: 1px dashed #e2e8f0; padding-top: 0.5rem;">
                <div style="font-size: 0.8rem; color: var(--gray); margin-bottom: 0.4rem; font-weight: 600;">PAYMENT RECORDS</div>
                ${empPayments.map((pay, i) => {
                const isPdf = pay.screenshot && pay.screenshot.toLowerCase().endsWith('.pdf');
                const safeUrl = (pay.screenshot || '').replace(/'/g, "\\'");
                const safeDate = (pay.date || '').replace(/'/g, "\\'");
                const proofLink = pay.screenshot
                    ? `<a href="#" onclick="showPreview('${safeUrl}', 'Salary Payment', '${safeDate}', '${pay.amount}'); return false;" style="color: var(--secondary); font-size: 0.78rem;">${isPdf ? '📄 Proof' : '🖼 Proof'}</a>`
                    : '';
                return `<div style="display: flex; align-items: center; justify-content: space-between; padding: 0.3rem 0; font-size: 0.85rem; border-bottom: 1px solid #f1f5f9;">
                        <span style="color: var(--dark);">₹${pay.amount} <span style="color: var(--gray); font-size: 0.75rem;">(${pay.date})</span></span>
                        <div style="display: flex; gap: 0.35rem; align-items: center;">
                            ${proofLink}
                            <button class="btn" style="background: #f59e0b; color: white; padding: 2px 7px; font-size: 0.75rem; border-radius: 4px;" onclick="openEditPaymentModal('${pay.id}')">✏️</button>
                            <button class="btn" style="background: var(--danger); color: white; padding: 2px 7px; font-size: 0.75rem; border-radius: 4px;" onclick="deletePaymentRecord('${pay.id}')">🗑️</button>
                        </div>
                    </div>`;
            }).join('')}
            </div>`;
        }

        const card = document.createElement('div');
        card.className = 'dashboard-card';
        card.style.background = 'var(--white)';
        card.style.padding = '1.5rem';
        card.style.borderRadius = '12px';
        card.style.border = '1px solid var(--gray, #e2e8f0)';
        card.style.boxShadow = '0 2px 4px rgba(0,0,0,0.05)';

        const displayNetLabel = paidTotal > 0 ? (remainingDue <= 0 ? 'Net Payable (Settled)' : 'Remaining Net Payable') : 'Net Payable';
        const displayAmount = remainingDue;
        const subTotalNote = paidTotal > 0 && remainingDue > 0 ? `<span style="font-size:0.75rem;font-weight:normal;color:var(--gray);"> (Total: ₹${p.finalPayable})</span>` : '';

        card.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 1rem;">
                <div>
                    <h3 style="margin: 0; font-size: 1.1rem;">${p.employee.name}</h3>
                    <div style="font-size: 0.85rem; color: var(--gray); margin-top: 4px;">${displayNetLabel}</div>
                    <div style="font-size: 1.5rem; font-weight: bold; color: ${remainingDue <= 0 && paidTotal > 0 ? '#10b981' : (paidTotal > 0 ? '#d97706' : 'var(--dark)')};">₹${displayAmount}${subTotalNote}</div>
                </div>
                <div style="text-align: right;">
                    <span style="background: ${statusColor}; color: white; padding: 4px 10px; border-radius: 20px; font-size: 0.75rem; font-weight: bold;">
                        ${status.toUpperCase()}
                    </span>
                    ${status === 'Settled' ? `<div style="font-size: 0.75rem; color: var(--gray); margin-top: 4px;">${lastDate}</div>` : ''}
                </div>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; font-size: 0.9rem; color: var(--gray); margin-bottom: 1rem;">
                ${p.isSupervisor
                    ? `<div style="grid-column:1/-1;">&#128084; Monthly Salary: <span style="color:#4f46e5; font-weight: 600;">₹${p.salaryEarned}</span></div>`
                    : `<div>Days Worked: <span style="color: var(--dark); font-weight: 500;">${p.daysWorked}</span></div>
                       <div>Salary: <span style="color: var(--dark); font-weight: 500;">₹${p.salaryEarned}</span></div>`
                }
                <div>Fare: <span style="color: var(--dark); font-weight: 500;">₹${p.fareTotal}</span></div>
                <div>Advance: <span style="color: var(--danger); font-weight: 500;">-₹${p.advancePaid}</span></div>
                ${(p.debitNotesDeducted && p.debitNotesDeducted > 0) ? `<div>Debit Note: <span style="color: #e11d48; font-weight: 500;">-₹${p.debitNotesDeducted}</span></div>` : ''}
                ${p.previousBalance !== 0 ?
                `<div style="grid-column: 1/-1; border-top: 1px dashed #e2e8f0; padding-top: 4px; margin-top: 4px;">
                        Previous Bal: <span style="color: ${p.previousBalance < 0 ? '#dc2626' : '#10b981'}; font-weight: 500;">
                        ${p.previousBalance > 0 ? '+' : ''}₹${p.previousBalance}
                        </span>
                    </div>` : ''
            }
            </div>

            <div style="background: #f8fafc; padding: 0.75rem; border-radius: 8px; margin-bottom: 1rem;">
                <div style="display: flex; justify-content: space-between; font-size: 0.9rem;">
                    <span>Paid So Far:</span>
                    <span style="font-weight: bold; color: #059669;">₹${paidTotal}</span>
                </div>
                <div style="display: flex; justify-content: space-between; font-size: 0.9rem; margin-top: 4px;">
                    <span>Remaining Due:</span>
                    <span style="font-weight: bold; color: #dc2626;">₹${remainingDue}</span>
                </div>
                ${proofHtml}
            </div>

            ${remainingDue > 0 ? `
            <div style="background: #fef9c3; border: 1px solid #fcd34d; border-radius: 6px; padding: 0.4rem 0.6rem; margin-bottom: 0.75rem; font-size: 0.8rem; color: #92400e;">
                ⏩ ₹${remainingDue} will carry forward to next month if unpaid
            </div>` : ''}
            <div style="display: flex; gap: 0.5rem;">
                ${remainingDue > 0 ?
                `<button class="btn btn-primary" style="flex: 1;" onclick="openPaymentModal('${p.employee.id}', '${remainingDue}')">Mark Paid</button>` :
                `<div class="btn" style="flex: 1; background: #e2e8f0; color: #94a3b8; cursor: not-allowed; text-align:center;">Settled</div>`
            }
                <button class="btn" style="background: var(--dark); color: var(--white);" onclick="openEmployeeModal('${p.employee.id}')">Payslip</button>
            </div>
        `;
        grid.appendChild(card);
    });

    // Register payment form listeners now that DOM is guaranteed to exist
    _initPayrollForms();
}

// Payment Modal
function openPaymentModal(empId, dueAmount) {
    document.getElementById('pay-emp-id').value = empId;
    document.getElementById('pay-amount').value = dueAmount;
    const payrollMonthEl = document.getElementById('payroll-month');
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    document.getElementById('pay-salary-month').value = payrollMonthEl ? payrollMonthEl.value || currentMonth : currentMonth;
    document.getElementById('pay-date').valueAsDate = new Date();

    const modeEl = document.getElementById('pay-mode');
    if (modeEl) modeEl.value = 'Online';
    const notesEl = document.getElementById('pay-notes');
    if (notesEl) notesEl.value = '';
    const screenshotEl = document.getElementById('pay-screenshot');
    if (screenshotEl) screenshotEl.value = '';

    const form = document.getElementById('payment-form');
    if (form) {
        const submitBtn = form.querySelector('[type="submit"]');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerText = 'Confirm Payment';
        }
    }

    document.getElementById('payment-modal').style.display = 'flex';
}

function closePaymentModal() {
    document.getElementById('payment-modal').style.display = 'none';
    const form = document.getElementById('payment-form');
    if (form) {
        form.reset();
        const submitBtn = form.querySelector('[type="submit"]');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerText = 'Confirm Payment';
        }
    }
}

// Payment form listeners are now registered in _initPayrollForms()
// called from loadPayroll() to ensure the DOM elements exist first.
function _initPayrollForms() {
    // ---- PAYMENT FORM (Record new salary payment) ----
    const _paymentFormEl = document.getElementById('payment-form');
    if (_paymentFormEl && !_paymentFormEl._listenerAdded) {
        _paymentFormEl._listenerAdded = true;

        // Remove HTML5 'required' from screenshot — validate manually so subsequent
        // payments (after first) don't get blocked by browser required validation
        const payScreenshot = document.getElementById('pay-screenshot');
        if (payScreenshot) payScreenshot.removeAttribute('required');

        _paymentFormEl.addEventListener('submit', async (e) => {
            e.preventDefault();

            const fileInput = document.getElementById('pay-screenshot');
            if (!fileInput.files || !fileInput.files[0]) {
                alert('⚠️ Payment proof screenshot is required.');
                return;
            }

            const submitBtn = _paymentFormEl.querySelector('[type="submit"]');
            const origText = submitBtn ? submitBtn.innerText : 'Confirm Payment';
            if (submitBtn) { submitBtn.disabled = true; submitBtn.innerText = '⏳ Saving...'; }

            const formData = new FormData();
            formData.append('employeeId', document.getElementById('pay-emp-id').value);
            formData.append('salaryMonth', document.getElementById('pay-salary-month').value);
            formData.append('amount', document.getElementById('pay-amount').value);
            formData.append('date', document.getElementById('pay-date').value);
            formData.append('mode', document.getElementById('pay-mode').value);
            formData.append('notes', document.getElementById('pay-notes').value);

            const compressed = await compressImage(fileInput.files[0]);
            formData.append('screenshot', compressed);

            try {
                const res = await fetch(`${API_URL}/payments`, { method: 'POST', body: formData });
                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    throw new Error(errData.error || `Server error ${res.status}`);
                }
                closePaymentModal();
                await loadPayroll();
                alert('✅ Payment Recorded Successfully!');
            } catch (err) {
                console.error('Payment save error:', err);
                alert('❌ Error saving payment: ' + err.message + '\n\nPlease try again.');
            } finally {
                if (submitBtn) { submitBtn.disabled = false; submitBtn.innerText = origText; }
            }
        });
    }

    // ---- EDIT PAYMENT FORM ----
    const _editPayFormEl = document.getElementById('edit-payment-form');
    if (_editPayFormEl && !_editPayFormEl._listenerAdded) {
        _editPayFormEl._listenerAdded = true;
        _editPayFormEl.addEventListener('submit', async (e) => {
            e.preventDefault();
            const id = document.getElementById('edit-pay-id').value;

            const submitBtn = _editPayFormEl.querySelector('[type="submit"]');
            const origText = submitBtn ? submitBtn.innerText : 'Save Changes';
            if (submitBtn) { submitBtn.disabled = true; submitBtn.innerText = '⏳ Updating...'; }

            const formData = new FormData();
            formData.append('amount', document.getElementById('edit-pay-amount').value);
            formData.append('date', document.getElementById('edit-pay-date').value);
            formData.append('mode', document.getElementById('edit-pay-mode').value);
            formData.append('notes', document.getElementById('edit-pay-notes').value);

            const fileInput = document.getElementById('edit-pay-screenshot');
            if (fileInput && fileInput.files[0]) {
                const compressed = await compressImage(fileInput.files[0]);
                formData.append('screenshot', compressed);
            }

            try {
                const res = await fetch(`${API_URL}/payments/${id}`, { method: 'PUT', body: formData });
                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    throw new Error(errData.error || `Server error ${res.status}`);
                }
                closeEditPaymentModal();
                await loadPayroll();
                alert('✅ Payment updated successfully!');
            } catch (err) {
                console.error('Edit payment error:', err);
                alert('❌ Error updating payment: ' + err.message);
            } finally {
                if (submitBtn) { submitBtn.disabled = false; submitBtn.innerText = origText; }
            }
        });
    }
}

// --- EDIT PAYMENT ---
async function openEditPaymentModal(paymentId) {
    const pay = paymentsData.find(p => p.id === paymentId);
    if (!pay) {
        // try fetching from API in case local cache is stale
        try {
            const res = await fetch(`${API_URL}/payments`);
            paymentsData = await res.json();
        } catch (e) { }
        const payFresh = paymentsData.find(p => p.id === paymentId);
        if (!payFresh) { alert('Payment not found.'); return; }
    }
    const payment = paymentsData.find(p => p.id === paymentId);
    document.getElementById('edit-pay-id').value = payment.id;
    document.getElementById('edit-pay-amount').value = payment.amount;
    document.getElementById('edit-pay-date').value = payment.date;
    document.getElementById('edit-pay-mode').value = payment.mode || 'Online';
    document.getElementById('edit-pay-notes').value = payment.notes || '';
    document.getElementById('edit-pay-screenshot').value = '';

    const form = document.getElementById('edit-payment-form');
    if (form) {
        const submitBtn = form.querySelector('[type="submit"]');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerText = 'Save Changes';
        }
    }

    document.getElementById('edit-payment-modal').style.display = 'flex';
}

function closeEditPaymentModal() {
    document.getElementById('edit-payment-modal').style.display = 'none';
    const form = document.getElementById('edit-payment-form');
    if (form) {
        form.reset();
        const submitBtn = form.querySelector('[type="submit"]');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerText = 'Save Changes';
        }
    }
}

async function deletePaymentRecord(paymentId) {
    if (!confirm('Delete this payment? This will update the remaining balance.')) return;
    try {
        const res = await fetch(`${API_URL}/payments/${paymentId}`, { method: 'DELETE' });
        if (!res.ok) throw new Error('Delete failed');
        loadPayroll();
    } catch (e) {
        alert('Error deleting payment: ' + e.message);
    }
}

// edit-payment-form listener is now inside _initPayrollForms() called from loadPayroll()

// ==================== AUTO DEFAULT CURRENT MONTH ====================
// Sets month defaults for all currently-present month inputs
function setDefaultMonthFilters() {
    _setMonthDefaultsForSection();
}

function _setMonthDefaultsForSection() {
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    // Set default on any visible month input that has no value
    document.querySelectorAll('input[type="month"]').forEach(input => {
        if (!input.value) {
            input.value = currentMonth;
        }
    });
}

// Initialize
init();


// --- EXPORT TO CSV (Detailed Report) ---
// --- EXPORT TO CSV (Detailed Report) ---
function exportToCSV() {
    if (!currentModalEmployee || !currentModalMonth) {
        alert('No employee or month selected.');
        return;
    }

    const emp = currentModalEmployee;
    const type = document.getElementById('export-range-type').value;
    let start = '', end = '';

    // Determine Date Range
    if (type === 'custom') {
        start = document.getElementById('export-start-date').value;
        end = document.getElementById('export-end-date').value;
        if (!start || !end) {
            alert('Please select start and end dates.');
            return;
        }
    } else if (type === 'month') {
        start = currentModalMonth + '-01';
        // Simple end of month (covers up to 31st safely for string comparison)
        end = currentModalMonth + '-31';
    } else if (type === '3months') {
        // Last 3 Months relative to Selected Month
        let d = new Date(currentModalMonth + '-01');
        // End is last day of selected month
        const endD = new Date(d.getFullYear(), d.getMonth() + 1, 0);
        end = endD.toISOString().split('T')[0];
        // Start is 1st day of 2 months ago
        d.setMonth(d.getMonth() - 2);
        start = new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split('T')[0];
    } else if (type === 'year') {
        // Calendar Year of Selected Month
        const y = currentModalMonth.split('-')[0];
        start = `${y}-01-01`;
        end = `${y}-12-31`;
    }

    // Filter Data by Date Range
    const empAtt = attendanceData.filter(a => String(a.employeeId) === String(emp.id) && a.date >= start && a.date <= end);
    const empAdv = advancesData.filter(a => String(a.employeeId) === String(emp.id) && a.date >= start && a.date <= end);
    const empPay = paymentsData.filter(p => String(p.employeeId) === String(emp.id) && p.date >= start && p.date <= end);

    // Calculate Totals
    let totalEarned = 0;
    let daysPresent = 0;

    // Sort Attendance
    empAtt.sort((a, b) => new Date(a.date) - new Date(b.date));

    // Prepare Attendance Rows
    const attendanceRows = empAtt.map(att => {
        const wh = parseFloat(att.workedHours || att.totalHours || att.worked_hours || att.hours || 0);
        const salary = salaryOn(emp, att.date);
        const stdHours = globalSettings.standardHours;
        const slabBase = globalSettings.slabHours;

        let dailySalary = 0;
        let status = 'Present';

        const normalRate = salary / stdHours;
        if (att.slabMode && wh > stdHours) {
            const extra = wh - stdHours;
            const slabRate = salary / slabBase;
            dailySalary = (normalRate * stdHours) + (slabRate * extra);
            status = 'Overtime';
        } else {
            dailySalary = normalRate * wh;
        }

        const fare = parseFloat(att.fare) || 0;
        const dayTotal = Math.round(dailySalary + fare);

        totalEarned += dayTotal;
        daysPresent++;

        return `${att.date},${att.timeIn},${att.timeOut},${wh.toFixed(2)},${status},${Math.round(dailySalary)},${fare},${dayTotal}`;
    });

    const totalAdv = empAdv.reduce((sum, a) => sum + parseFloat(a.amount), 0);
    const totalPaid = empPay.reduce((sum, p) => sum + parseFloat(p.amount), 0);
    const netPayable = Math.round(totalEarned - totalAdv);
    const balanceDue = Math.round(netPayable - totalPaid);

    // Holiday Count (Approx for range)
    let holidayCount = 0;
    holidays.forEach(h => {
        if (h >= start && h <= end) holidayCount++;
    });

    // Build CSV Content
    let csv = [];

    // 1. Header & Employee Info
    csv.push("DETAILED ATTENDANCE & PAYROLL REPORT");
    csv.push(`Employee,${emp.name}`);
    csv.push(`Designation,${emp.designation || '-'}`);
    csv.push(`Report Range,${start} to ${end}`);
    csv.push("");

    // 2. Summary Table
    csv.push("SUMMARY METRICS");
    csv.push(`Days Present,${daysPresent},Salary Earned,${Math.round(totalEarned)}`);
    csv.push(`Holidays in Range,${holidayCount},Less: Advances,${totalAdv}`);
    csv.push(`Total Paid in Range,${totalPaid},Net Payable (Range),${netPayable}`);
    csv.push(`,,BALANCE DUE (Range),${balanceDue}`);
    csv.push("");

    // 3. Attendance Details
    csv.push("ATTENDANCE LOG");
    csv.push("Date,In Time,Out Time,Hours,Status,Daily Salary,Fare,Total");
    csv.push(...attendanceRows);
    csv.push("");

    // 4. Advances
    if (empAdv.length > 0) {
        csv.push("ADVANCE DEDUCTIONS");
        csv.push("Date,Amount,Notes");
        empAdv.forEach(a => csv.push(`${a.date},${a.amount},${a.notes || ''}`));
        csv.push(`Total,,,${totalAdv}`);
        csv.push("");
    }

    // 5. Payments
    if (empPay.length > 0) {
        csv.push("PAYMENT HISTORY");
        csv.push("Date,Amount,Mode,Reference");
        empPay.forEach(p => csv.push(`${p.date},${p.amount},${p.mode},${p.notes || ''}`));
        csv.push(`Total,${totalPaid}`);
        csv.push("");
    }

    // Download Logic
    const csvString = csv.join("\n");
    const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `${emp.name}_Report_${start}_to_${end}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

// Toggle Custom Date Inputs
function toggleExportInputs() {
    const type = document.getElementById('export-range-type').value;
    const customDiv = document.getElementById('export-custom-dates');
    if (type === 'custom') {
        customDiv.style.display = 'flex';
    } else {
        customDiv.style.display = 'none';
    }
}

// Show Export Options Panel
function showExportOptions() {
    document.getElementById('export-options-panel').style.display = 'block';
}

// Hide Export Options Panel
function hideExportOptions() {
    document.getElementById('export-options-panel').style.display = 'none';
}

// ========= UPLOADS PAGE =========

let uploadsData = [];
let currentGalleryEmployeeId = null;
let allGalleryImages = [];
let selectedForDeletion = [];

async function loadUploadsPage() {
    const grid = document.getElementById('uploads-employee-grid');
    grid.innerHTML = '<p style="color: var(--gray);">Loading uploads...</p>';

    try {
        // Fetch employees and uploads
        const [empRes, uploadRes] = await Promise.all([
            fetch(`${API_URL}/employees`),
            fetch(`${API_URL}/uploads`)
        ]);

        const employees = (await empRes.json()).sort((a, b) => a.name.localeCompare(b.name));
        const uploads = await uploadRes.json();
        uploadsData = uploads;

        // Apply month filter if set
        let monthInput = document.getElementById('uploads-filter-month');
        if (!monthInput.value) {
            const now = new Date();
            monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        }
        const filterMonth = monthInput.value;
        const filteredUploads = filterMonth
            ? uploads.filter(u => u.date && u.date.startsWith(filterMonth))
            : uploads;

        // Group by employee
        const uploadsByEmployee = {};
        filteredUploads.forEach(up => {
            if (!uploadsByEmployee[up.employeeId]) {
                uploadsByEmployee[up.employeeId] = [];
            }
            uploadsByEmployee[up.employeeId].push(up);
        });

        // Create employee cards
        grid.innerHTML = '';

        const activeEmployees = employees.filter(emp => (uploadsByEmployee[emp.id] || []).length > 0);

        if (activeEmployees.length === 0) {
            grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; color: var(--gray); padding: 2rem; background: var(--white); border-radius: 12px; border: 1px solid #e2e8f0;">No uploads found for this selection.</div>';
            return;
        }

        activeEmployees.forEach(emp => {
            const empUploads = uploadsByEmployee[emp.id] || [];
            const card = document.createElement('div');
            card.className = 'card';
            card.style.cursor = 'pointer';
            card.style.transition = 'transform 0.2s, box-shadow 0.2s';
            card.onmouseenter = function () { this.style.transform = 'translateY(-5px)'; this.style.boxShadow = '0 8px 25px rgba(0,0,0,0.15)'; };
            card.onmouseleave = function () { this.style.transform = ''; this.style.boxShadow = ''; };
            card.onclick = () => openGalleryModal(emp.id, emp.name);

            card.innerHTML = `
                <div style="display: flex; align-items: center; gap: 1rem;">
                    <div style="width: 60px; height: 60px; border-radius: 50%; background: linear-gradient(135deg, var(--primary), var(--secondary)); display: flex; align-items: center; justify-content: center; font-size: 1.5rem; color: white; font-weight: bold;">
                        ${emp.name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                        <h4 style="margin: 0;">${emp.name}</h4>
                        <p style="margin: 0.25rem 0 0 0; color: var(--gray); font-size: 0.9rem;">${emp.phone || 'No phone'}</p>
                    </div>
                </div>
                <div style="margin-top: 1rem; display: flex; justify-content: space-between; align-items: center;">
                    <div>
                        <span style="font-size: 2rem; font-weight: bold; color: var(--primary);">${empUploads.length}</span>
                        <span style="color: var(--gray);">uploads</span>
                    </div>
                    <button class="btn btn-primary" style="padding: 0.5rem 1rem; font-size: 0.85rem;">View →</button>
                </div>
            `;

            grid.appendChild(card);
        });

    } catch (e) {
        console.error('Error loading uploads:', e);
        grid.innerHTML = '<p style="color: var(--danger);">Error loading uploads. Please try again.</p>';
    }
}

function openGalleryModal(employeeId, employeeName) {
    currentGalleryEmployeeId = employeeId;
    selectedForDeletion = [];

    const titleEl = document.getElementById('gallery-title');
    if (titleEl) titleEl.innerText = `📷 ${employeeName}'s Uploads`;

    const dateFilterEl = document.getElementById('gallery-date-filter');
    if (dateFilterEl) dateFilterEl.value = '';

    const deleteBtn = document.getElementById('delete-selected-btn');
    if (deleteBtn) deleteBtn.style.display = 'none';

    const downloadBtn = document.getElementById('download-selected-btn');
    if (downloadBtn) downloadBtn.style.display = 'none';

    const selectAllBtn = document.getElementById('select-all-btn');
    if (selectAllBtn) selectAllBtn.innerText = '☑️ Select All';

    // Filter uploads for this employee
    allGalleryImages = uploadsData.filter(u => String(u.employeeId) === String(employeeId));

    renderGalleryImages(allGalleryImages);

    const modalEl = document.getElementById('gallery-modal');
    if (modalEl) modalEl.style.display = 'flex';
}

function closeGalleryModal() {
    document.getElementById('gallery-modal').style.display = 'none';
    currentGalleryEmployeeId = null;
    allGalleryImages = [];
    selectedForDeletion = [];
}

function renderGalleryImages(images) {
    const grid = document.getElementById('gallery-grid');
    const emptyMsg = document.getElementById('gallery-empty');
    const countEl = document.getElementById('gallery-count');

    grid.innerHTML = '';

    if (images.length === 0) {
        emptyMsg.style.display = 'block';
        countEl.innerText = '0 images';
        return;
    }

    emptyMsg.style.display = 'none';
    countEl.innerText = `${images.length} image(s)`;

    images.forEach(img => {
        const item = document.createElement('div');
        item.className = 'gallery-item';
        item.style.cssText = `
            position: relative;
            border-radius: 10px;
            overflow: hidden;
            background: var(--light);
            border: 2px solid transparent;
            transition: all 0.2s;
        `;

        const isSelected = selectedForDeletion.some(s => s.id === img.id && s.type === img.type);
        if (isSelected) {
            item.style.borderColor = 'var(--danger)';
        }

        item.innerHTML = `
            <div style="position: relative;">
                <img src="${img.screenshot}" alt="Upload" style="width: 100%; height: 150px; object-fit: cover; cursor: pointer;" onclick="openImagePreview('${img.screenshot}', '${img.type}', '${img.date}', ${img.amount})">
                <input type="checkbox" 
                    style="position: absolute; top: 10px; right: 10px; width: 20px; height: 20px; cursor: pointer;" 
                    ${isSelected ? 'checked' : ''}
                    onchange="toggleImageSelection('${img.type}', '${img.id}', this.checked)">
            </div>
            <div style="padding: 0.75rem;">
                <p style="margin: 0; font-size: 0.85rem; color: var(--gray);">${img.date}</p>
                <p style="margin: 0.25rem 0 0 0; font-weight: bold; color: ${img.type === 'advance' ? 'var(--danger)' : 'var(--success)'};">
                    ${img.type === 'advance' ? 'Advance' : 'Payment'}: ₹${img.amount}
                </p>
            </div>
        `;

        grid.appendChild(item);
    });
}

function filterGalleryByDate() {
    const filterDate = document.getElementById('gallery-date-filter').value;
    if (!filterDate) {
        renderGalleryImages(allGalleryImages);
        return;
    }

    const filtered = allGalleryImages.filter(img => img.date === filterDate);
    renderGalleryImages(filtered);
}

function clearGalleryFilter() {
    document.getElementById('gallery-date-filter').value = '';
    renderGalleryImages(allGalleryImages);
}

function toggleImageSelection(type, id, isChecked) {
    if (isChecked) {
        selectedForDeletion.push({ type, id });
    } else {
        selectedForDeletion = selectedForDeletion.filter(s => !(s.id === id && s.type === type));
    }

    // Show/hide delete and download buttons
    const deleteBtn = document.getElementById('delete-selected-btn');
    const downloadBtn = document.getElementById('download-selected-btn');

    if (selectedForDeletion.length > 0) {
        deleteBtn.style.display = 'block';
        deleteBtn.innerText = `🗑️ Delete (${selectedForDeletion.length})`;
        downloadBtn.style.display = 'block';
        downloadBtn.innerText = `⬇️ Download (${selectedForDeletion.length})`;
    } else {
        deleteBtn.style.display = 'none';
        downloadBtn.style.display = 'none';
    }
}

function deleteSelectedImages() {
    if (selectedForDeletion.length === 0) return;

    document.getElementById('delete-confirm-msg').innerText =
        `Are you sure you want to delete ${selectedForDeletion.length} image(s)?`;
    document.getElementById('delete-confirm-modal').style.display = 'flex';
}

function cancelDelete() {
    document.getElementById('delete-confirm-modal').style.display = 'none';
}

async function confirmDelete() {
    document.getElementById('delete-confirm-modal').style.display = 'none';

    try {
        // Delete all selected images in parallel
        await Promise.all(selectedForDeletion.map(item =>
            fetch(`${API_URL}/uploads/${item.type}/${item.id}`, { method: 'DELETE' })
        ));

        // Clear selection
        selectedForDeletion = [];
        document.getElementById('delete-selected-btn').style.display = 'none';

        // Reload data
        const uploadRes = await fetch(`${API_URL}/uploads`);
        uploadsData = await uploadRes.json();

        // Re-filter for current employee
        allGalleryImages = uploadsData.filter(u => u.employeeId === currentGalleryEmployeeId);
        renderGalleryImages(allGalleryImages);

        // Also refresh the main page cards
        loadUploadsPage();

        alert('Image(s) deleted successfully!');

    } catch (e) {
        console.error('Error deleting images:', e);
        alert('Error deleting images. Please try again.');
    }
}

// ========= IMAGE & DOCUMENT PREVIEW WITH NAVIGATION =========

let previewImages = [];
let currentPreviewIndex = 0;

function ensurePreviewOverlay() {
    let overlay = document.getElementById('image-preview-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'image-preview-overlay';
        overlay.className = 'image-preview-overlay';
        overlay.onclick = function (e) { closeImagePreview(e); };
        overlay.innerHTML = `
            <div onclick="event.stopPropagation()" style="width:100%;display:flex;align-items:center;justify-content:space-between;padding:0.75rem 1rem;flex-shrink:0;gap:0.5rem;">
                <span id="preview-counter" style="color:white;font-size:0.9rem;font-weight:600;">1/1</span>
                <button onclick="downloadCurrentImage()" style="background:var(--primary);color:white;border:none;padding:0.45rem 1.2rem;border-radius:20px;font-size:0.85rem;cursor:pointer;font-weight:600;">⬇ Download</button>
                <button onclick="closeImagePreview()" style="background:rgba(255,255,255,0.15);color:white;border:none;width:36px;height:36px;border-radius:50%;font-size:1.2rem;cursor:pointer;display:flex;align-items:center;justify-content:center;">✕</button>
            </div>
            <div onclick="event.stopPropagation()" style="flex:1;width:100%;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden;padding:0 1rem;">
                <button id="preview-prev" onclick="prevImage()" style="position:absolute;left:0.5rem;top:50%;transform:translateY(-50%);background:rgba(255,255,255,0.2);border:none;width:44px;height:44px;border-radius:50%;font-size:1.4rem;cursor:pointer;color:white;z-index:2;">◀</button>
                <img id="preview-image" src="" alt="Preview" style="max-width:100%;max-height:75vh;object-fit:contain;border-radius:10px;display:block;">
                <iframe id="preview-pdf" src="" style="width:100%;max-width:900px;height:75vh;border:none;border-radius:10px;background:white;display:none;"></iframe>
                <button id="preview-next" onclick="nextImage()" style="position:absolute;right:0.5rem;top:50%;transform:translateY(-50%);background:rgba(255,255,255,0.2);border:none;width:44px;height:44px;border-radius:50%;font-size:1.4rem;cursor:pointer;color:white;z-index:2;">▶</button>
            </div>
            <div class="image-preview-info" id="preview-info" onclick="event.stopPropagation()" style="width:100%;text-align:center;padding:0.75rem 1rem;color:white;font-size:0.95rem;font-weight:600;flex-shrink:0;background:rgba(0,0,0,0.4);"></div>
        `;
        document.body.appendChild(overlay);
    } else {
        const container = overlay.querySelector('img#preview-image')?.parentElement;
        if (container && !document.getElementById('preview-pdf')) {
            const iframe = document.createElement('iframe');
            iframe.id = 'preview-pdf';
            iframe.style.cssText = 'width:100%;max-width:900px;height:75vh;border:none;border-radius:10px;background:white;display:none;';
            const nextBtn = document.getElementById('preview-next');
            if (nextBtn) {
                container.insertBefore(iframe, nextBtn);
            } else {
                container.appendChild(iframe);
            }
        }
    }
    return overlay;
}

function showPreview(url, title, date, amount) {
    if (!url) return;

    const overlay = ensurePreviewOverlay();

    previewImages = [{
        src: url,
        type: title || 'Proof',
        date: date || '',
        amount: amount || ''
    }];
    currentPreviewIndex = 0;

    updatePreviewImage();
    overlay.classList.add('active');
    overlay.style.display = 'flex';
    document.body.style.overflow = 'hidden';
}

function openImagePreview(src, type, date, amount) {
    const overlay = ensurePreviewOverlay();

    // Build list of images for navigation
    if (typeof _attGalleryMode !== 'undefined' && _attGalleryMode && typeof _attGalleryImages !== 'undefined' && _attGalleryImages.length > 0) {
        // Attendance photos mode
        previewImages = _attGalleryImages.map(p => ({
            src: p.url,
            type: p.type === 'in' ? '🔒 Check In' : '🔓 Check Out',
            date: p.date,
            amount: p.time ? formatTimeTo12h(p.time) : '--',
            isAttPhoto: true
        }));
    } else if (typeof allGalleryImages !== 'undefined' && allGalleryImages.length > 0) {
        // Uploads mode
        previewImages = allGalleryImages.map(img => ({
            src: img.screenshot,
            type: img.type,
            date: img.date,
            amount: img.amount
        }));
    } else {
        previewImages = [{
            src: src,
            type: type || 'Proof',
            date: date || '',
            amount: amount || ''
        }];
    }

    currentPreviewIndex = previewImages.findIndex(i => i.src === src);
    if (currentPreviewIndex === -1) currentPreviewIndex = 0;

    updatePreviewImage();
    overlay.classList.add('active');
    overlay.style.display = 'flex';
    document.body.style.overflow = 'hidden';
}

function updatePreviewImage() {
    const img = document.getElementById('preview-image');
    const pdf = document.getElementById('preview-pdf');
    const info = document.getElementById('preview-info');
    const counter = document.getElementById('preview-counter');

    const current = previewImages[currentPreviewIndex];
    if (!current) return;

    const isPdf = current.src && current.src.toLowerCase().endsWith('.pdf');

    if (isPdf) {
        if (img) img.style.display = 'none';
        if (pdf) {
            pdf.src = current.src;
            pdf.style.display = 'block';
        }
    } else {
        if (pdf) {
            pdf.src = '';
            pdf.style.display = 'none';
        }
        if (img) {
            img.src = current.src;
            img.style.display = 'block';
        }
    }

    if (info) {
        if (current.isAttPhoto) {
            info.innerHTML = `<strong>${current.type}</strong> • ${current.date} • ${current.amount}`;
        } else {
            const amtStr = current.amount ? ` • ₹${current.amount}` : '';
            const typeStr = current.type === 'advance' ? 'Advance' : (current.type || 'Proof');
            info.innerHTML = `<strong>${typeStr}</strong> • ${current.date || ''}${amtStr}`;
        }
    }

    if (counter) {
        counter.innerText = `${currentPreviewIndex + 1} / ${previewImages.length}`;
    }

    const prevBtn = document.getElementById('preview-prev');
    const nextBtn = document.getElementById('preview-next');
    if (prevBtn) prevBtn.style.opacity = currentPreviewIndex > 0 ? '1' : '0.3';
    if (nextBtn) nextBtn.style.opacity = currentPreviewIndex < previewImages.length - 1 ? '1' : '0.3';
}

function prevImage() {
    if (currentPreviewIndex > 0) {
        currentPreviewIndex--;
        updatePreviewImage();
    }
}

function nextImage() {
    if (currentPreviewIndex < previewImages.length - 1) {
        currentPreviewIndex++;
        updatePreviewImage();
    }
}

async function downloadCurrentImage() {
    const current = previewImages[currentPreviewIndex];
    if (!current) return;

    try {
        const response = await fetch(current.src);
        if (!response.ok) throw new Error('Network response was not ok');
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        const ext = current.src.toLowerCase().endsWith('.pdf') ? 'pdf' : 'jpg';
        link.download = `${current.type}_${current.date}_${current.amount || 'proof'}.${ext}`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.URL.revokeObjectURL(url);
    } catch (error) {
        console.error('Download failed:', error);
        window.open(current.src, '_blank');
    }
}

function closeImagePreview(event) {
    if (event && event.target.id !== 'image-preview-overlay') return;

    const overlay = document.getElementById('image-preview-overlay');
    if (overlay) {
        overlay.classList.remove('active');
        overlay.style.display = 'none';
    }

    const pdf = document.getElementById('preview-pdf');
    if (pdf) pdf.src = '';

    document.body.style.overflow = '';
}

// Close preview on Escape key, navigate with arrow keys
document.addEventListener('keydown', function (e) {
    const overlay = document.getElementById('image-preview-overlay');
    if (!overlay || !overlay.classList.contains('active')) return;

    if (e.key === 'Escape') {
        closeImagePreview();
    } else if (e.key === 'ArrowLeft') {
        prevImage();
    } else if (e.key === 'ArrowRight') {
        nextImage();
    }
});

// ========= DOWNLOAD SELECTED IMAGES =========

async function downloadSelectedImages() {
    const isAtt = !!_attGalleryMode;
    const items = isAtt ? _attSelectedForDeletion : selectedForDeletion;
    if (items.length === 0) {
        alert('No images selected');
        return;
    }

    const downloadBtn = document.getElementById('download-selected-btn');
    const originalText = downloadBtn ? downloadBtn.innerText : 'Download';
    if (downloadBtn) {
        downloadBtn.innerText = 'Downloading...';
        downloadBtn.disabled = true;
    }

    try {
        // Download each selected image
        for (const selected of items) {
            const url = isAtt ? selected.url : (allGalleryImages.find(i => i.id === selected.id && i.type === selected.type)?.screenshot);
            const type = selected.type;
            const date = isAtt 
                ? (_attGalleryImages.find(i => i.attendanceId === selected.attendanceId && i.type === selected.type)?.date || '') 
                : (allGalleryImages.find(i => i.id === selected.id && i.type === selected.type)?.date || '');
            const amount = isAtt 
                ? (_attGalleryImages.find(i => i.attendanceId === selected.attendanceId && i.type === selected.type)?.time || '') 
                : (allGalleryImages.find(i => i.id === selected.id && i.type === selected.type)?.amount || '');

            if (url) {
                try {
                    const response = await fetch(url);
                    if (!response.ok) throw new Error('Network response was not ok');
                    const blob = await response.blob();
                    const objectUrl = window.URL.createObjectURL(blob);

                    const link = document.createElement('a');
                    link.href = objectUrl;
                    link.download = `${type}_${date}_${amount}.jpg`;
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                    window.URL.revokeObjectURL(objectUrl);
                } catch (err) {
                    console.error("Failed to download image", err);
                }
                // Small delay between downloads
                await new Promise(r => setTimeout(r, 500));
            }
        }
    } catch (e) {
        console.error("Batch download error", e);
        alert("Some images may not have downloaded.");
    } finally {
        if (downloadBtn) {
            downloadBtn.innerText = originalText;
            downloadBtn.disabled = false;
        }
    }
}

// --- WHATSAPP SHARE LOGIC ---
async function sharePayslipWhatsApp() {
    if (!currentModalEmployee) return;

    const empId = currentModalEmployee.id;
    const month = document.getElementById('modal-month-picker').value;

    // Ensure we have latest payments (optional but good practice)
    const payRes = await fetch(`${API_URL}/payments`);
    const allPayments = await payRes.json();
    const payments = allPayments.filter(p => String(p.employeeId) === String(empId) && p.salaryMonth === month);

    const emp = currentModalEmployee;

    // --- 1. DATA CALCULATION (Same as PDF) ---
    const att = attendanceData.filter(a => String(a.employeeId) === String(empId) && a.date.startsWith(month));
    const adv = advancesData.filter(a => String(a.employeeId) === String(empId) && (a.deductionMonth || a.date.substring(0, 7)) === month);

    let basicPay = 0;
    let otPay = 0;
    let totalFare = 0;

    att.forEach(a => {
        const daySal = salaryOn(emp, a.date);
        const normalHourlyRate = daySal / globalSettings.standardHours;
        const slabHourlyRate = daySal / globalSettings.slabHours;
        const wh = parseFloat(a.workedHours || a.totalHours || a.worked_hours || a.hours || 0);
        totalFare += parseFloat(a.fare || 0);

        if (a.slabMode && wh > globalSettings.standardHours) {
            const normalPart = normalHourlyRate * globalSettings.standardHours;
            const extraPart = slabHourlyRate * (wh - globalSettings.standardHours);
            basicPay += normalPart;
            otPay += extraPart;
        } else {
            basicPay += normalHourlyRate * wh;
        }
    });

    const totalEarned = basicPay + otPay + totalFare;
    const totalAdv = adv.reduce((sum, a) => sum + a.amount, 0);
    const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);

    const netPayable = totalEarned - totalAdv;
    const remainingDue = netPayable - totalPaid;

    // Format Message
    const msg = `*Payslip for ${month}*
Name: ${emp.name}
Details: ${emp.designation || 'Worker'} (ID: ${emp.customId || emp.id})

*Earnings*
Basic & OT: ₹${(basicPay + otPay).toFixed(0)}
Travel/Fare: ₹${totalFare.toFixed(0)}
*Total Earned: ₹${totalEarned.toFixed(0)}*

*Deductions*
Advances: ₹${totalAdv.toFixed(0)}

*Net Payable: ₹${Math.round(netPayable)}*
(Paid: ₹${totalPaid}, Due: ₹${Math.round(remainingDue)})

Status: ${remainingDue <= 0.5 ? '✅ PAID' : '⏳ PENDING'}

_Please contact admin for full PDF details._
`;

    // Phone Number Logic
    // Default to '91' prefix if not present, strip non-digits
    let phone = emp.contact ? emp.contact.replace(/\D/g, '') : '';
    if (phone.length === 10) phone = '91' + phone;

    // Fallback if no phone
    if (phone.length < 10) {
        if (!confirm('Employee phone number seems invalid (' + (emp.contact || 'Empty') + '). Open WhatsApp anyway?')) return;
        phone = ''; // User will have to select contact manually in WA
    }

    const encoded = encodeURIComponent(msg);
    const url = `https://wa.me/${phone}?text=${encoded}`;

    window.open(url, '_blank');
}
// --- PREVIEW MODAL LOGIC (Global) ---
let currentPreviewScale = 1;

function closeEnhancedPreview() {
    const modal = document.getElementById('enhanced-preview-modal');
    if (modal) modal.style.display = 'none';
}

function zoomPreview(delta) {
    const img = document.getElementById('enhanced-preview-img');
    if (!img) return;
    currentPreviewScale += delta;
    if (currentPreviewScale < 0.5) currentPreviewScale = 0.5;
    if (currentPreviewScale > 3) currentPreviewScale = 3;
    img.style.transform = `scale(${currentPreviewScale})`;
}

async function downloadPreviewImage() {
    const img = document.getElementById('enhanced-preview-img');
    if (img && img.src) {
        try {
            const response = await fetch(img.src);
            if (!response.ok) throw new Error('Network response was not ok');
            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `proof-image-${Date.now()}.jpg`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
        } catch (error) {
            console.error('Download failed:', error);
            window.open(img.src, '_blank');
        }
    }
}

// Make them global
window.showPreview = showPreview;
window.closeEnhancedPreview = closeEnhancedPreview;
window.zoomPreview = zoomPreview;
window.downloadPreviewImage = downloadPreviewImage;

// MOMENT OF TRUTH: Factory Reset
window.confirmFactoryReset = async function () {
    if (!confirm("WARNING: This will delete ALL TABLE DATA (Employees, Attendance, Payments, Advances). Uploaded Images/Files will NOT be deleted. This action cannot be undone. Are you sure?")) return;

    const password = prompt("Please enter Admin Password to confirm Data Reset:");
    if (!password) return;

    try {
        const res = await fetch(`${API_URL}/factory-reset`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password })
        });
        const data = await res.json();

        if (data.success) {
            alert("System has been reset successfully. You will be logged out.");
            logout();
        } else {
            alert("Reset Failed: " + (data.message || 'Unknown error'));
        }
    } catch (e) {
        console.error("Factory reset error:", e);
        alert("An error occurred during factory reset.");
    }
};
window.closeEnhancedPreview = closeEnhancedPreview;
window.zoomPreview = zoomPreview;
window.downloadPreviewImage = downloadPreviewImage;

// ==================== ATTENDANCE PHOTOS GALLERY ====================

// ========= ATTENDANCE PHOTOS PAGE =========

let _attPhotosAll = [];          // all fetched photos
let _attPhotoEmployees = [];     // all employees (for the employee cards)
let _attGalleryImages = [];      // photos for the currently open gallery
let _attSelectedForDeletion = []; // selected attendance photos for batch delete
let _attGalleryMode = true;      // flag: gallery-modal is in attPhotos mode

async function loadAttendancePhotos() {
    const container = document.getElementById('att-photos-container');
    if (!container) return;

    // Default month filter to current month on first load
    const monthEl = document.getElementById('att-photo-month-filter');
    if (monthEl && !monthEl.value) {
        const now = new Date();
        monthEl.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }

    container.innerHTML = '<p style="text-align:center; color:var(--gray); padding:3rem 0;">⏳ Loading photos...</p>';

    try {
        const [empRes, photoRes] = await Promise.all([
            fetch(`${API_URL}/employees`),
            fetch(`${API_URL}/attendance-photos`)
        ]);

        _attPhotoEmployees = (await empRes.json()).sort((a, b) => a.name.localeCompare(b.name));
        _attPhotosAll = await photoRes.json();

        _renderAttPhotoCards();
    } catch (e) {
        container.innerHTML = `<p style="color:var(--danger); text-align:center; padding:2rem;">Error: ${e.message}</p>`;
    }
}

function _renderAttPhotoCards() {
    const container = document.getElementById('att-photos-container');
    const countEl = document.getElementById('att-photo-count');
    const monthFilter = (document.getElementById('att-photo-month-filter')?.value || '').trim();
    const empFilter = (document.getElementById('att-photo-emp-filter')?.value || '').trim();

    // Filter photos
    let filtered = _attPhotosAll;
    if (monthFilter) filtered = filtered.filter(p => p.date && p.date.startsWith(monthFilter));
    if (empFilter) filtered = filtered.filter(p => p.employeeName === empFilter);

    if (countEl) countEl.textContent = `${filtered.length} photo${filtered.length !== 1 ? 's' : ''}`;

    // Group by employeeId
    const byEmp = {};
    filtered.forEach(p => {
        const key = p.employeeId || p.employeeName;
        if (!byEmp[key]) byEmp[key] = [];
        byEmp[key].push(p);
    });

    // Populate employee dropdown
    const empFilterEl = document.getElementById('att-photo-emp-filter');
    if (empFilterEl) {
        const names = [...new Set(_attPhotosAll.map(p => p.employeeName))].sort();
        const currentVal = empFilterEl.value;
        empFilterEl.innerHTML = '<option value="">All Employees</option>' +
            names.map(n => `<option value="${n}" ${n === currentVal ? 'selected' : ''}>${n}</option>`).join('');
    }

    container.innerHTML = '';

    if (_attPhotoEmployees.length === 0) {
        container.innerHTML = '<p style="color:var(--gray); text-align:center; padding:2rem; grid-column: 1 / -1;">No employees found.</p>';
        return;
    }

    _attPhotoEmployees.forEach(emp => {
        const empPhotos = byEmp[emp.id] || byEmp[emp.name] || [];
        const card = document.createElement('div');
        card.className = 'card';
        card.style.cursor = 'pointer';
        card.style.transition = 'transform 0.2s, box-shadow 0.2s';
        card.onmouseenter = function () { this.style.transform = 'translateY(-5px)'; this.style.boxShadow = '0 8px 25px rgba(0,0,0,0.15)'; };
        card.onmouseleave = function () { this.style.transform = ''; this.style.boxShadow = ''; };
        card.onclick = () => openAttPhotoGallery(emp.id, emp.name);

        card.innerHTML = `
            <div style="display: flex; align-items: center; gap: 1rem;">
                <div style="width: 60px; height: 60px; border-radius: 50%; background: linear-gradient(135deg, var(--primary), var(--secondary)); display: flex; align-items: center; justify-content: center; font-size: 1.5rem; color: white; font-weight: bold; flex-shrink: 0;">
                    ${emp.name.charAt(0).toUpperCase()}
                </div>
                <div>
                    <h4 style="margin: 0;">${emp.name}</h4>
                    <p style="margin: 0.25rem 0 0 0; color: var(--gray); font-size: 0.9rem;">${emp.phone || 'No phone'}</p>
                </div>
            </div>
            <div style="margin-top: 1rem; display: flex; justify-content: space-between; align-items: center;">
                <div>
                    <span style="font-size: 2rem; font-weight: bold; color: var(--primary);">${empPhotos.length}</span>
                    <span style="color: var(--gray);"> photos</span>
                </div>
                <button class="btn btn-primary" style="padding: 0.5rem 1rem; font-size: 0.85rem;">View →</button>
            </div>`;
        container.appendChild(card);
    });
}

function openAttPhotoGallery(employeeId, employeeName) {
    _attGalleryMode = true;
    _attSelectedForDeletion = [];

    const titleEl = document.getElementById('gallery-title');
    if (titleEl) titleEl.innerText = `📸 ${employeeName}'s Attendance Photos`;

    const dateFilterEl = document.getElementById('gallery-date-filter');
    if (dateFilterEl) dateFilterEl.value = '';

    const deleteBtn = document.getElementById('delete-selected-btn');
    if (deleteBtn) deleteBtn.style.display = 'none';

    const downloadBtn = document.getElementById('download-selected-btn');
    if (downloadBtn) downloadBtn.style.display = 'none';

    const selectAllBtn = document.getElementById('select-all-btn');
    if (selectAllBtn) selectAllBtn.innerText = '☑️ Select All';

    // get current month filter from the page
    const monthFilter = (document.getElementById('att-photo-month-filter')?.value || '').trim();
    _attGalleryImages = _attPhotosAll.filter(p => {
        const matchEmp = String(p.employeeId) === String(employeeId) || p.employeeName === employeeName;
        const matchMonth = monthFilter ? (p.date && p.date.startsWith(monthFilter)) : true;
        return matchEmp && matchMonth;
    });

    _renderAttGalleryImages(_attGalleryImages);

    const modalEl = document.getElementById('gallery-modal');
    if (modalEl) modalEl.style.display = 'flex';
}

function _renderAttGalleryImages(images) {
    const grid = document.getElementById('gallery-grid');
    const emptyMsg = document.getElementById('gallery-empty');
    const countEl = document.getElementById('gallery-count');

    grid.innerHTML = '';
    if (images.length === 0) {
        emptyMsg.style.display = 'block';
        countEl.innerText = '0 photos';
        return;
    }
    emptyMsg.style.display = 'none';
    countEl.innerText = `${images.length} photo(s)`;

    images.forEach(p => {
        const isSelected = _attSelectedForDeletion.some(s => s.attendanceId === p.attendanceId && s.type === p.type);
        const typeLabel = p.type === 'in' ? '🔒 Check In' : '🔓 Check Out';
        const typeColor = p.type === 'in' ? '#10b981' : '#ef4444';
        const timeFormatted = p.time ? formatTimeTo12h(p.time) : '--';

        // Extract server-verified upload time from filename timestamp
        const uploadMatch = p.url ? p.url.match(/_(\d{13})\.jpe?g/i) : null;
        let uploadTimeFormatted = '';
        let isMismatch = false;
        let mismatchNote = '';

        if (uploadMatch) {
            const uploadDate = new Date(Number(uploadMatch[1]));
            uploadTimeFormatted = uploadDate.toLocaleTimeString('en-IN', {
                timeZone: 'Asia/Kolkata',
                hour: '2-digit',
                minute: '2-digit',
                hour12: true
            });

            if (p.time && p.date) {
                const parts = p.time.split(':');
                if (parts.length >= 2) {
                    const recDate = new Date(p.date + 'T00:00:00+05:30');
                    recDate.setHours(parseInt(parts[0], 10), parseInt(parts[1], 10), 0, 0);
                    const diffMin = Math.round((recDate.getTime() - uploadDate.getTime()) / (1000 * 60));
                    if (Math.abs(diffMin) > 30) {
                        isMismatch = true;
                        const diffHours = (diffMin / 60).toFixed(1);
                        mismatchNote = diffMin > 0 
                            ? `⚠️ Photo uploaded ${diffHours}h earlier` 
                            : `⚠️ Photo uploaded ${Math.abs(diffHours)}h later`;
                    }
                }
            }
        }

        const item = document.createElement('div');
        item.className = 'gallery-item';
        item.style.cssText = `position:relative; border-radius:10px; overflow:hidden; background:var(--light); border:2px solid ${isSelected ? 'var(--danger)' : (isMismatch ? '#f87171' : 'transparent')}; transition:all 0.2s;`;

        item.innerHTML = `
            <div style="position:relative;">
                <img src="${p.url}" alt="Attendance Photo"
                    style="width:100%; height:150px; object-fit:cover; cursor:pointer;"
                    onclick="openImagePreview('${p.url}', '${typeLabel}', '${p.date}', 'Recorded: ${timeFormatted}${uploadTimeFormatted ? ' | Photo Upload: ' + uploadTimeFormatted : ''}')"
                    onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                <div style="display:none; width:100%; height:150px; align-items:center; justify-content:center; background:#f1f5f9; font-size:2rem;">📷</div>
                <span style="position:absolute; top:6px; left:6px; background:${typeColor}; color:white; font-size:0.65rem; font-weight:700; padding:2px 8px; border-radius:20px;">${typeLabel}</span>
                <input type="checkbox" ${isSelected ? 'checked' : ''}
                    style="position:absolute; top:10px; right:10px; width:20px; height:20px; cursor:pointer; accent-color:var(--danger);"
                    onchange="_toggleAttPhotoSelection('${p.attendanceId}', '${p.type}', '${p.url}', this.checked); this.closest('.gallery-item').style.borderColor = this.checked ? 'var(--danger)' : '${isMismatch ? '#f87171' : 'transparent'}';">
            </div>
            <div style="padding:0.75rem;">
                <p style="margin:0; font-size:0.85rem; color:var(--gray);">${p.date}</p>
                <p style="margin:0.25rem 0 0; font-weight:bold; color:${typeColor}; font-size:0.9rem;">
                    Record: ${timeFormatted}
                </p>
                ${uploadTimeFormatted ? `
                    <p style="margin:0.25rem 0 0; font-size:0.78rem; color:#475569;" title="Actual Server Upload Time">
                        🕒 Upload: <b>${uploadTimeFormatted}</b>
                    </p>
                ` : ''}
                ${isMismatch ? `
                    <div style="margin-top:0.35rem; font-size:0.72rem; color:#b91c1c; background:#fee2e2; border:1px solid #fecaca; padding:2px 6px; border-radius:4px; font-weight:600;">
                        ${mismatchNote}
                    </div>
                ` : ''}
            </div>`;
        grid.appendChild(item);
    });
}

function _toggleAttPhotoSelection(attendanceId, type, url, isChecked) {
    if (isChecked) {
        _attSelectedForDeletion.push({ attendanceId, type, url });
    } else {
        _attSelectedForDeletion = _attSelectedForDeletion.filter(s => !(s.attendanceId === attendanceId && s.type === type));
    }
    const deleteBtn = document.getElementById('delete-selected-btn');
    const downloadBtn = document.getElementById('download-selected-btn');
    if (_attSelectedForDeletion.length > 0) {
        deleteBtn.style.display = 'block';
        deleteBtn.innerText = `🗑️ Delete (${_attSelectedForDeletion.length})`;
        downloadBtn.style.display = 'block';
        downloadBtn.innerText = `⬇️ Download (${_attSelectedForDeletion.length})`;
    } else {
        deleteBtn.style.display = 'none';
        downloadBtn.style.display = 'none';
    }
}

// Override the existing deleteSelectedImages to handle both modes
const _originalDeleteSelectedImages = window.deleteSelectedImages;
window.deleteSelectedImages = function () {
    if (_attGalleryMode) {
        if (_attSelectedForDeletion.length === 0) return;
        document.getElementById('delete-confirm-msg').innerText =
            `Delete ${_attSelectedForDeletion.length} attendance photo(s)? The attendance records will be kept.`;
        document.getElementById('delete-confirm-modal').style.display = 'flex';
    } else {
        _originalDeleteSelectedImages && _originalDeleteSelectedImages();
    }
};

// Override confirmDelete to handle both modes
const _originalConfirmDelete = window.confirmDelete;
window.confirmDelete = async function () {
    document.getElementById('delete-confirm-modal').style.display = 'none';
    if (_attGalleryMode) {
        if (_attSelectedForDeletion.length === 0) return;

        // Save the list BEFORE clearing, so we can use it for filtering below
        const itemsToDelete = [..._attSelectedForDeletion];

        const deleteBtn = document.getElementById('delete-selected-btn');
        const downloadBtn = document.getElementById('download-selected-btn');
        if (deleteBtn) { deleteBtn.disabled = true; deleteBtn.innerText = '⏳ Deleting...'; }

        try {
            const results = await Promise.all(itemsToDelete.map(item =>
                fetch(`${API_URL}/attendance-photos/${item.attendanceId}/${item.type}`, { method: 'DELETE' })
                    .then(res => ({ item, ok: res.ok }))
                    .catch(() => ({ item, ok: false }))
            ));

            let anyFailed = false;
            results.forEach(({ item, ok }) => {
                if (!ok) {
                    console.error('Delete failed for', item.attendanceId, item.type);
                    anyFailed = true;
                } else {
                    _attPhotosAll = _attPhotosAll.filter(p => !(p.attendanceId === item.attendanceId && p.type === item.type));
                }
            });

            // Clear selection
            _attSelectedForDeletion = [];
            if (deleteBtn) { deleteBtn.style.display = 'none'; deleteBtn.disabled = false; deleteBtn.innerText = '🗑️ Delete'; }
            if (downloadBtn) { downloadBtn.style.display = 'none'; }

            // Update gallery view using the saved itemsToDelete (NOT the now-empty array)
            _attGalleryImages = _attGalleryImages.filter(p =>
                !itemsToDelete.some(s => s.attendanceId === p.attendanceId && s.type === p.type));
            _renderAttGalleryImages(_attGalleryImages);
            _renderAttPhotoCards();

            if (anyFailed) {
                alert('⚠️ Some photos could not be deleted. Please try again.');
            } else {
                alert('✅ Photo(s) deleted successfully!');
            }
        } catch (e) {
            if (deleteBtn) { deleteBtn.disabled = false; deleteBtn.innerText = `🗑️ Delete (${itemsToDelete.length})`; }
            alert('❌ Error deleting: ' + e.message);
        }
    } else {
        _originalConfirmDelete && _originalConfirmDelete();
    }
};

// Override closeGalleryModal to reset attGalleryMode
const _originalCloseGalleryModal = window.closeGalleryModal;
window.closeGalleryModal = function () {
    _attGalleryMode = false;
    _attSelectedForDeletion = [];
    _originalCloseGalleryModal && _originalCloseGalleryModal();
};

window.loadAttendancePhotos = loadAttendancePhotos;
window.openAttPhotoGallery = openAttPhotoGallery;

function toggleSelectAllGalleryImages() {
    const images = _attGalleryMode ? _attGalleryImages : allGalleryImages;
    const wasAllSelected = (_attGalleryMode ? _attSelectedForDeletion.length : selectedForDeletion.length) === images.length && images.length > 0;

    if (_attGalleryMode) {
        _attSelectedForDeletion = wasAllSelected ? [] : images.map(p => ({ attendanceId: p.attendanceId, type: p.type, url: p.url }));
        _renderAttGalleryImages(images);
    } else {
        selectedForDeletion = wasAllSelected ? [] : images.map(img => ({ type: img.type, id: img.id }));
        renderGalleryImages(images);
    }

    const count = _attGalleryMode ? _attSelectedForDeletion.length : selectedForDeletion.length;
    const deleteBtn = document.getElementById('delete-selected-btn');
    const downloadBtn = document.getElementById('download-selected-btn');
    deleteBtn.style.display = count > 0 ? 'block' : 'none';
    downloadBtn.style.display = count > 0 ? 'block' : 'none';
    if (count > 0) {
        deleteBtn.innerText = `🗑️ Delete (${count})`;
        downloadBtn.innerText = `⬇️ Download (${count})`;
    }

    const selectAllBtn = document.getElementById('select-all-btn');
    if (selectAllBtn) {
        selectAllBtn.innerText = wasAllSelected ? '☑️ Select All' : '⬜ Deselect All';
    }
}
window.toggleSelectAllGalleryImages = toggleSelectAllGalleryImages;

async function exportMonthlyExpenseReportSettings() {
    const startMonthVal = document.getElementById('export-expense-start-month').value;
    const endMonthVal = document.getElementById('export-expense-end-month').value;

    if (!startMonthVal || !endMonthVal) {
        alert('Please select both Start Month and End Month.');
        return;
    }

    const [startYear, startMonth] = startMonthVal.split('-').map(Number);
    const [endYear, endMonth] = endMonthVal.split('-').map(Number);

    if (startYear > endYear || (startYear === endYear && startMonth > endMonth)) {
        alert('Start month must be prior to or equal to end month.');
        return;
    }

    const downloadBtn = document.querySelector('#export-expense-end-month').parentElement.parentElement.nextElementSibling;
    const originalText = downloadBtn.innerHTML;
    downloadBtn.disabled = true;

    // Generate list of month strings in YYYY-MM format
    const monthStrings = [];
    let curYear = startYear;
    let curMonth = startMonth;
    while (curYear < endYear || (curYear === endYear && curMonth <= endMonth)) {
        monthStrings.push(`${curYear}-${String(curMonth).padStart(2, '0')}`);
        curMonth++;
        if (curMonth > 12) {
            curMonth = 1;
            curYear++;
        }
    }

    downloadBtn.innerHTML = `⏳ Fetching ${monthStrings.length} Months...`;

    try {
        // Fetch payroll details for all months and payments data
        const payrollPromises = monthStrings.map(m =>
            fetch(`${API_URL}/payroll?month=${m}`).then(r => {
                if (!r.ok) throw new Error(`Failed to load payroll for ${m}: ${r.status}`);
                return r.json();
            })
        );

        const payRes = await fetch(`${API_URL}/payments`);
        if (!payRes.ok) throw new Error(`Failed to load payments: ${payRes.status}`);

        const payrollList = await Promise.all(payrollPromises);
        const paymentsRaw = await payRes.json();
        const paymentsList = Array.isArray(paymentsRaw) ? paymentsRaw : [];

        // Format dates into readable labels
        const formatMonthLabel = (mVal) => {
            const [y, m] = mVal.split('-');
            const d = new Date(y, parseInt(m) - 1, 1);
            return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        };

        const formattedStart = formatMonthLabel(startMonthVal);
        const formattedEnd = formatMonthLabel(endMonthVal);

        // 1. Build Summary Tab Data (Tab #1)
        const summaryAoa = [
            ["SIDDHI ELECTRICALS"],
            ["MONTHLY EXPENSE RANGE SUMMARY"],
            [`RANGE: ${formattedStart.toUpperCase()} TO ${formattedEnd.toUpperCase()}`],
            [`Generated On: ${new Date().toLocaleDateString('en-IN')} - ${new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`],
            [], // Empty spacer row
            [
                "S.No", 
                "Month", 
                "Total Salary Earned (₹)", 
                "Total Travel Fare (₹)", 
                "Total Salary + Fare (₹)", 
                "Total Advance (₹)", 
                "Total Previous Balance (₹)", 
                "Total Net Payable (₹)", 
                "Total Paid Amount (₹)", 
                "Total Remaining Due (₹)"
            ]
        ];

        let grandSalary = 0;
        let grandFare = 0;
        let grandAdvance = 0;
        let grandPrevBal = 0;
        let grandNet = 0;
        let grandPaid = 0;
        let grandDue = 0;

        const monthlySheetsData = [];

        monthStrings.forEach((m, idx) => {
            const payrollData = payrollList[idx] || [];
            const monthLabel = formatMonthLabel(m);

            let totalSalary = 0;
            let totalFare = 0;
            let totalAdvance = 0;
            let totalPrevBal = 0;
            let totalNet = 0;
            let totalPaid = 0;
            let totalDue = 0;

            payrollData.forEach(p => {
                const sal = p.salaryEarned || 0;
                const fare = p.fareTotal || 0;
                const adv = p.advancePaid || 0;
                const prev = p.previousBalance || 0;
                const net = p.finalPayable || 0;
                const paid = p.paidTotal || 0;
                const due = p.remainingDue !== undefined ? p.remainingDue : (net - paid);

                totalSalary += sal;
                totalFare += fare;
                totalAdvance += adv;
                totalPrevBal += prev;
                totalNet += net;
                totalPaid += paid;
                totalDue += due;
            });

            grandSalary += totalSalary;
            grandFare += totalFare;
            grandAdvance += totalAdvance;
            if (idx === 0) {
                grandPrevBal = totalPrevBal;
            }
            grandPaid += totalPaid;

            summaryAoa.push([
                idx + 1,
                monthLabel,
                totalSalary,
                totalFare,
                totalSalary + totalFare,
                totalAdvance,
                totalPrevBal,
                totalNet,
                totalPaid,
                totalDue
            ]);

            monthlySheetsData.push({
                monthLabel,
                monthKey: m,
                payrollData,
                totalSalary,
                totalFare,
                totalAdvance,
                totalPrevBal,
                totalNet,
                totalPaid,
                totalDue
            });
        });

        // Compute Grand Totals mathematically
        grandNet = grandSalary + grandFare - grandAdvance + grandPrevBal;
        grandDue = grandNet - grandPaid;

        // Append Summary Totals Row
        summaryAoa.push([
            "",
            "GRAND TOTAL",
            grandSalary,
            grandFare,
            grandSalary + grandFare,
            grandAdvance,
            grandPrevBal,
            grandNet,
            grandPaid,
            grandDue
        ]);

        const summaryWs = XLSX.utils.aoa_to_sheet(summaryAoa);
        
        // Merges for Summary Tab header (columns A to J, index 0 to 9)
        summaryWs['!merges'] = [
            { s: { r: 0, c: 0 }, e: { r: 0, c: 9 } },
            { s: { r: 1, c: 0 }, e: { r: 1, c: 9 } },
            { s: { r: 2, c: 0 }, e: { r: 2, c: 9 } },
            { s: { r: 3, c: 0 }, e: { r: 3, c: 9 } }
        ];

        summaryWs['!cols'] = [
            { wch: 6 },   // S.No
            { wch: 22 },  // Month
            { wch: 22 },  // Total Salary
            { wch: 20 },  // Total Travel Fare
            { wch: 22 },  // Total Salary + Fare
            { wch: 20 },  // Total Advance
            { wch: 24 },  // Total Previous Balance
            { wch: 20 },  // Total Net Payable
            { wch: 20 },  // Total Paid Amount
            { wch: 20 }   // Total Remaining Due
        ];

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, summaryWs, "Summary");

        // 2. Build Individual Monthly Tabs
        monthlySheetsData.forEach(sheet => {
            const monthAoa = [
                ["SIDDHI ELECTRICALS"],
                ["MONTHLY EXPENSE & PAYROLL REPORT"],
                [`MONTH: ${sheet.monthLabel.toUpperCase()}`],
                [`Generated On: ${new Date().toLocaleDateString('en-IN')}`],
                [], // Spacer
                [
                    "S.No", 
                    "Employee Name", 
                    "Designation / Type", 
                    "Days Worked", 
                    "Salary Earned (₹)", 
                    "Travel Fare (₹)", 
                    "Salary + Fare (₹)", 
                    "Advance Deducted (₹)", 
                    "Previous Balance (₹)", 
                    "Net Payable (₹)", 
                    "Paid Amount (₹)", 
                    "Remaining Due (₹)", 
                    "Status"
                ]
            ];

            sheet.payrollData.forEach((p, idx) => {
                const sal = p.salaryEarned || 0;
                const fare = p.fareTotal || 0;
                const adv = p.advancePaid || 0;
                const prev = p.previousBalance || 0;
                const net = p.finalPayable || 0;
                const paid = p.paidTotal || 0;
                const due = p.remainingDue !== undefined ? p.remainingDue : (net - paid);

                monthAoa.push([
                    idx + 1,
                    p.employee.name || 'Unknown',
                    p.isSupervisor ? 'Supervisor (Fixed)' : 'Daily Wages',
                    p.isSupervisor ? 'N/A' : (p.daysWorked || 0),
                    sal,
                    fare,
                    sal + fare,
                    adv,
                    prev,
                    net,
                    paid,
                    due,
                    p.status || (due <= 0 ? 'Settled' : (paid > 0 ? 'Partial' : 'Unpaid'))
                ]);
            });

            // Add Monthly Totals Row
            monthAoa.push([
                "",
                "TOTAL EXPENSES SUMMARY",
                "",
                "",
                sheet.totalSalary,
                sheet.totalFare,
                sheet.totalSalary + sheet.totalFare,
                sheet.totalAdvance,
                sheet.totalPrevBal,
                sheet.totalNet,
                sheet.totalPaid,
                sheet.totalDue,
                ""
            ]);

            const ws = XLSX.utils.aoa_to_sheet(monthAoa);
            
            // Merges for Monthly Tab Header (columns A to M, index 0 to 12)
            ws['!merges'] = [
                { s: { r: 0, c: 0 }, e: { r: 0, c: 12 } },
                { s: { r: 1, c: 0 }, e: { r: 1, c: 12 } },
                { s: { r: 2, c: 0 }, e: { r: 2, c: 12 } },
                { s: { r: 3, c: 0 }, e: { r: 3, c: 12 } }
            ];

            ws['!cols'] = [
                { wch: 6 },   // S.No
                { wch: 25 },  // Employee Name
                { wch: 22 },  // Designation / Type
                { wch: 12 },  // Days Worked
                { wch: 18 },  // Salary Earned
                { wch: 16 },  // Travel Fare
                { wch: 18 },  // Salary + Fare
                { wch: 20 },  // Advance Deducted
                { wch: 20 },  // Previous Balance
                { wch: 18 },  // Net Payable
                { wch: 18 },  // Paid Amount
                { wch: 18 },  // Remaining Due
                { wch: 12 }   // Status
            ];

            // Limit tab titles to 31 chars
            const tabName = sheet.monthLabel.substring(0, 31);
            XLSX.utils.book_append_sheet(wb, ws, tabName);
        });

        // Write file
        XLSX.writeFile(wb, `Siddhi_Expenses_Report_${startMonthVal}_to_${endMonthVal}.xlsx`);

    } catch (e) {
        console.error(e);
        alert('Failed to generate expense report: ' + e.message);
    } finally {
        downloadBtn.disabled = false;
        downloadBtn.innerHTML = originalText;
    }
}
window.exportMonthlyExpenseReportSettings = exportMonthlyExpenseReportSettings;


