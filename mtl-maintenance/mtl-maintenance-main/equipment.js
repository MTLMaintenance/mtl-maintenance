// equipment.js - The Machine & Health Module
import { supabase, persist } from './db.js';
import { fmtDate, isOverdue, badge, showToast,compressImage,uid} from './utils.js';
import { openModal, } from './ui.js';
import { renderQuickSpecs } from './views.js';
import { buildEquipDetailHTML } from './details.js';

// merged  logic into one clean function.
export function healthColor(score) {
    if (score >= 80) return '#3B6D11'; // Dark Green
    if (score >= 50) return '#BA7517'; // Orange
    return '#E24B4A'; // Red
}

// 2. Calculate Health Score (0-100)
export function calcHealth(equipId, tasks, equipment) {
    const machineTasks = tasks.filter(t => t.equipId === equipId);
    const e = equipment.find(x => x.id === equipId);
    
    if (e?.status === 'Down' || e?.is_locked) return 20;

    let score = 100;
    const overdue = machineTasks.filter(t => t.status !== 'Completed' && isOverdue(t.due)).length;
    const open = machineTasks.filter(t => t.status === 'Open').length;

    score -= (overdue * 20);
    score -= (open * 5);
    
    return Math.max(0, Math.min(100, score));
}

// 3. Helper to get the last service date
export function getLastService(equipId, tasks) {
    const done = tasks.filter(t => t.equipId === equipId && t.status === 'Completed');
    if (!done.length) return '—';
    const sorted = done.sort((a, b) => new Date(b.due) - new Date(a.due));
    return fmtDate(sorted[0].due);
}

// 4. Update Machine Status (Up/Down)
export async function updateEquipStatus(equipId, newStatus, equipment) {
    const e = equipment.find(x => x.id === equipId);
    if (!e) return;

    const oldStatus = e.status;
    e.status = newStatus;

    try {
        await persist('equipment', 'upsert', e);
        showToast(`${e.name} is now ${newStatus}`);
        if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
        return true;
    } catch (err) {
        showToast("Status update failed");
        return false;
    }
}

export async function uploadZerkView(input, state) {
    const file = input.files[0]; if(!file) return;
    const equipId = window._currentDetailEquipId;
    const e = state.equipment.find(x => x.id === equipId);
    if(!e) return;

    showToast("⚙️ Processing image...");
    
    try {
        const reader = new FileReader();
        const dataUrl = await new Promise(res => {
            reader.onload = ev => res(ev.target.result); 
            reader.readAsDataURL(file);
        });
        
        const base64 = await compressImage(dataUrl, 1200, 0.8);
        if(!e.zerk_photos) e.zerk_photos = [];
        e.zerk_photos.push(base64);

        const { error } = await window._mpdb.from('equipment').update({ zerk_photos: e.zerk_photos }).eq('id', equipId);
        if (error) throw error;

        showToast("View added ✓");
        if (typeof window.refreshZerkMap === 'function') window.refreshZerkMap(equipId);
    } catch(err) { showToast("Upload failed"); }
    input.value = "";
}

export function openEquipDetail(id) {
    const state = window.state;
    const e = state.equipment.find(x => x.id === id); 
    if(!e) return;
    
    // 1. Set the global ID so the save function knows who we are editing
    window._currentDetailEquipId = id;

    // 2. Build the legacy HTML using the paintbrush in details.js
    const bodyEl = document.getElementById('detail-body');
    if (bodyEl && typeof window.buildEquipDetailHTML === 'function') {
        const score = window.calcHealth(e.id, state.tasks, state.equipment);
        bodyEl.innerHTML = window.buildEquipDetailHTML(e, score, window.healthColor);
    }

    // 3. Open the Modal
    window.openModal('detail-modal');
    
    // 4. Trigger the sub-renders for the legacy view
    if (typeof window.renderQuickSpecs === 'function') window.renderQuickSpecs(id);
}
export async function addObservation(equipId, state, currentUser) {
    const input = document.getElementById(`obs-input-${equipId}`);
    const severitySelect = document.getElementById(`obs-severity-${equipId}`);
    
    if (!input) return;
    
    const body = input.value.trim();
    const severity = severitySelect ? severitySelect.value : 'info';

    if (!body) {
        showToast("Enter a note first");
        return;
    }

    const record = {
        id: uid(),
        equip_id: equipId,
        author: currentUser.name,
        body: body,
        severity: severity,
        created_at: new Date().toISOString()
    };

    try {
        // 1. Save to Supabase
        const { error } = await supabase.from('observations').insert(record);
        if (error) throw error;

        // 2. Update local memory
        if (!state.observations) state.observations = [];
        state.observations.unshift(record);

        // 3. UI Refresh
        // We call the renderer we moved to details.js earlier
        if (typeof window.renderObservationsList === 'function') {
            window.renderObservationsList(equipId);
        }
        
        // 4. Cleanup
        input.value = '';
        showToast("Observation added ✓");
        if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
        return true;
    } catch (e) {
        console.error("Observation error:", e);
        showToast("Error saving note");
        return false;
    }
}

export async function deleteObservation(obsId, equipId) {
    if (!confirm("Permanently delete this observation?")) return;

    try {
        await window._mpdb.from('observations').delete().eq('id', obsId);
        
        // Remove from local memory
        window.state.observations = window.state.observations.filter(o => o.id !== obsId);
        
        // Refresh UI
        if (typeof window.renderObservationsList === 'function') window.renderObservationsList(equipId);
        if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
        showToast("Deleted ✓");
    } catch (e) { showToast("Delete failed"); }
}

// Marks a note as "seen" so it drops off the dashboard's Recent Observations
// card immediately, instead of waiting for the 7-day auto-expiry.
// NOTE: requires an `acknowledged` boolean column on the `observations`
// table in Supabase (default false) — add it if you haven't already.
export async function acknowledgeObservation(obsId) {
    const obs = window.state.observations.find(o => o.id === obsId);
    if (!obs) return;

    obs.acknowledged = true;
    try {
        await window._mpdb.from('observations').update({ acknowledged: true }).eq('id', obsId);
    } catch (e) {
        console.error("Failed to acknowledge observation:", e);
    }
    if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
}

export async function editQuickSpec(equipId, key) {
    const e = window.state.equipment.find(x => x.id === equipId);
    if(!e || !e.custom_fields) return;

    const currentVal = e.custom_fields[key];
    const newVal = prompt(`Update value for "${key}":`, currentVal);

    // If user clicks cancel or enters nothing, do nothing
    if (newVal === null || newVal.trim() === "") return;

    // Update local state and redraw
    e.custom_fields[key] = newVal.trim();
    if (typeof window.renderQuickSpecs === 'function') window.renderQuickSpecs(equipId);

    // Save to DB
    try {
        await persist('equipment', 'upsert', e);
        showToast("Updated ✓");
    } catch(err) { console.error(err); }
}


// 1. Safety Lockout: Disables a machine and alerts the team
export async function toggleLockout(equipId, isLocked, currentUser) {
    const state = window.state;
    const e = state.equipment.find(x => x.id === equipId);
    if (!e) return;

    let reason = "";
    if (isLocked) {
        reason = prompt("REASON FOR SAFETY LOCKOUT:\n(This will be shown on the dashboard)");
        if (!reason) return false; // Cancel if no reason given
        e.status = 'Down'; 
    } else {
        if (!confirm("Clear safety lockout? Ensure all repairs are verified.")) return true;
        e.status = 'Operational';
    }

    e.is_locked = isLocked;
    e.lock_reason = reason;

    try {
        await persist('equipment', 'upsert', e);
        
        // Log the safety event
        const alertMsg = isLocked ? 
            `🚨 SAFETY LOCKOUT: ${currentUser.name} locked out ${e.name}. Reason: ${reason}` : 
            `✅ LOCKOUT CLEARED: ${e.name} is back in service.`;
        
        // Use your existing log function
        if (typeof window.logAuditAction === 'function') {
            window.logAuditAction("Safety Update", alertMsg, currentUser);
        }

        showToast(isLocked ? "Machine LOCKED" : "Lockout Cleared");
        if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
        return true;
    } catch(err) {
        showToast("Update failed");
        return false;
    }
}

// 2. Manage Quick Specs (Oil types, Tire PSI, etc.)
export async function addQuickSpec(equipId) {
    const e = window.state.equipment.find(x => x.id === equipId);
    if(!e) return;

    const key = prompt("Spec Name (e.g. Engine Oil, Front Tire PSI)");
    if (!key) return;
    const val = prompt(`Value for ${key}`);
    if (!val) return;

    if (!e.custom_fields) e.custom_fields = {};
    e.custom_fields[key] = val;

    await persist('equipment', 'upsert', e);
    showToast("Spec saved ✓");
    return true;
}

export async function deleteQuickSpec(equipId, key) {
    if (!confirm(`Delete the spec "${key}"?`)) return;
    const e = window.state.equipment.find(x => x.id === equipId);
    if (!e || !e.custom_fields) return;

    delete e.custom_fields[key];
    await persist('equipment', 'upsert', e);
    showToast("Spec deleted");
    return true;
}
 export async function setManualLink(equipId) {
    const url = prompt("Enter the URL for this machine's parts manual or manufacturer catalog:");
    if (!url) return;

    const e = state.equipment.find(x => x.id === equipId);
    if (!e) return;
    
    e.manual_url = url;
    try {
        await persist('equipment', 'upsert', e);
        openEquipDetail(equipId); // Refresh the card to show the new button
        showToast("Catalog link saved ✓");
    } catch(err) {
        showToast("Failed to save link");
    }
}

export function globalEditObs(id, state) {
    const obs = state.observations.find(o => o.id === id);
    if (!obs) return alert("Error: Observation data not found.");

    const idField = document.getElementById('edit-obs-id');
    const sevField = document.getElementById('edit-obs-sev');
    const bodyField = document.getElementById('edit-obs-body');
    const modalBackdrop = document.getElementById('obs-edit-modal-backdrop');

    if (idField && sevField && bodyField && modalBackdrop) {
        idField.value = id;
        sevField.value = obs.severity;
        bodyField.value = obs.body;
        modalBackdrop.style.display = 'flex';
    }
}

export async function saveObservationChange(state) {
    const idEl = document.getElementById('edit-obs-id');
    const bodyEl = document.getElementById('edit-obs-body');
    const sevEl = document.getElementById('edit-obs-sev');

    const obsId = idEl.value;
    const newBody = bodyEl.value.trim();
    const newSev = sevEl.value;

    try {
        const { error } = await window._mpdb.from('observations').update({ body: newBody, severity: newSev }).eq('id', obsId);
        if (error) throw error;

        const obsIndex = state.observations.findIndex(o => o.id === obsId);
        if (obsIndex !== -1) {
            state.observations[obsIndex].body = newBody;
            state.observations[obsIndex].severity = newSev;
        }
        
        document.getElementById('obs-edit-modal-backdrop').style.display = 'none';
        showToast("Update saved ✓");
        return true;
    } catch (e) {
        alert("Save failed");
        return false;
    }
}



// Equipment modal custom fields. These rows are intentionally simple: they
// collect a label/value pair and are serialized when saveEquipment() runs.
export function addCustomField(key = '', value = '') {
  const list = document.getElementById('custom-fields-list');
  if (!list) return;
  const row = document.createElement('div');
  row.className = 'custom-field-edit-row';
  row.style.cssText = 'display:grid;grid-template-columns:1fr 1fr auto;gap:8px;margin-bottom:8px;align-items:center';
  row.innerHTML = `
    <input class="form-input custom-field-name" autocomplete="off" name="equip_custom_name" placeholder="Field name" value="${String(key).replace(/&/g,'&amp;').replace(/"/g,'&quot;')}">
    <input class="form-input custom-field-value" autocomplete="off" name="equip_custom_value" placeholder="Value" value="${String(value).replace(/&/g,'&amp;').replace(/"/g,'&quot;')}">
    <button type="button" class="btn btn-danger btn-sm" title="Remove field">✕</button>`;
  row.querySelector('button').onclick = () => row.remove();
  list.appendChild(row);
  // Avoid Chrome/Edge history suggestions for newly inserted custom fields.
  row.querySelectorAll('input').forEach((field, index) => {
    field.name = `equip_custom_${Date.now()}_${Math.random().toString(36).slice(2)}_${index}`;
    field.autocomplete = 'off';
  });
}

export function renderCustomFields() {
  const list = document.getElementById('custom-fields-list');
  if (!list) return;
  if (list.querySelector('.custom-field-edit-row')) return;
  const existingId = document.getElementById('e-id')?.value || '';
  const machine = (window.state.equipment || []).find(e => e.id === existingId);
  const fields = machine?.custom_fields || window.customFieldsTemp || {};
  list.innerHTML = '';
  Object.entries(fields).filter(([key]) => key.toLowerCase() !== 'model').forEach(([key, value]) => addCustomField(key, value));
}

function collectCustomFields(existingMachine, customFieldsTemp) {
  const result = { ...(existingMachine?.custom_fields || {}), ...(customFieldsTemp || {}) };
  const rows = document.querySelectorAll('#custom-fields-list .custom-field-edit-row');
  if (document.getElementById('equip-modal')?.classList.contains('open')) {
    // Rows represent the complete set, including when the user removed every row.
    Object.keys(result).forEach(k => delete result[k]);
    rows.forEach(row => {
      const key = row.querySelector('.custom-field-name')?.value.trim();
      const value = row.querySelector('.custom-field-value')?.value.trim() || '';
      if (key) result[key] = value;
    });
  }
  return result;
}

// The dropdown is optional: never open browser autofill or show saved values
// until the user explicitly opens the arrow beside an equipment field.
function populateEquipmentHistoryPickers() {
  const equipment = window.state?.equipment || [];
  const fields = {
    'e-name': e => e.name,
    'e-type': e => e.type,
    'e-manufacturer': e => e.manufacturer,
    'e-serial': e => e.serial,
    'e-model': e => e.custom_fields?.Model ?? e.custom_fields?.model ?? e.model,
    'e-hours': e => e.hours,
    'e-op': e => e.op,
    'e-notes': e => e.notes
  };
  document.querySelectorAll('#equip-modal .equip-history-picker').forEach(picker => {
    const getValue = fields[picker.dataset.target];
    if (!getValue) return;
    const values = [...new Set(equipment.map(getValue).map(v => String(v ?? '').trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b));
    picker.replaceChildren(new Option('▾', ''));
    values.forEach(v => picker.add(new Option(v, v)));
    picker.value = '';
    picker.onchange = () => {
      const input = document.getElementById(picker.dataset.target);
      if (input && picker.value) {
        input.value = picker.value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      picker.value = '';
    };
  });
}

// One editor is used for both creating equipment and changing an existing machine.
function prepareEquipmentEditor(machine = null) {
  const modal = document.getElementById('equip-modal');
  if (!modal) return;
  const set = (id, value) => {
    const input = document.getElementById(id);
    if (input) input.value = value ?? '';
  };
  set('e-id', machine?.id || '');
  set('e-name', machine?.name || '');
  set('e-type', machine?.type || '');
  set('e-manufacturer', machine?.manufacturer || '');
  set('e-serial', machine?.serial || '');
  set('e-model', machine?.custom_fields?.Model ?? machine?.custom_fields?.model ?? machine?.model ?? '');
  set('e-hours', machine?.hours ?? 0);
  set('e-op', machine?.op || '');
  set('e-notes', machine?.notes || '');
  const status = document.getElementById('e-status');
  if (status) {
    const value = machine?.status || 'Operational';
    if (!Array.from(status.options).some(opt => opt.value === value)) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = value;
      status.appendChild(opt);
    }
    status.value = value;
  }
  const group = document.getElementById('e-group');
  if (group) group.value = machine?.group_tag || 'outside';

  // Use a copy so Cancel never changes the equipment's stored photo array.
  if (window.pendingPhotos) {
    window.pendingPhotos.equip = Array.isArray(machine?.photos) ? [...machine.photos] : [];
    window.refreshPhotoGrid?.('equip');
  }
  if (window.customFieldsTemp) Object.keys(window.customFieldsTemp).forEach(k => delete window.customFieldsTemp[k]);
  const customList = document.getElementById('custom-fields-list');
  if (customList) {
    customList.innerHTML = '';
    Object.entries(machine?.custom_fields || {}).filter(([k]) => k.toLowerCase() !== 'model').forEach(([k, v]) => addCustomField(k, v));
  }
  // Do not let the browser show form-history suggestions on typing/focus.
  // App-provided dropdowns above remain available only when opened by a user.
  // Vary names per editor open to avoid saved browser entries keyed by name.
  const fieldSession = `equip_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  modal.querySelectorAll('input:not([type="hidden"]):not([type="file"]), textarea').forEach((field, i) => {
    field.setAttribute('autocomplete', 'off');
    field.setAttribute('name', `${fieldSession}_${i}`);
  });
  populateEquipmentHistoryPickers();
  const title = document.getElementById('equip-modal-title');
  if (title) title.textContent = machine ? 'Equipment Settings' : 'Add Equipment';
  const saveBtn = document.getElementById('equip-save-btn');
  if (saveBtn) saveBtn.textContent = machine ? 'Save Changes' : 'Add Equipment';
  const deleteBtn = document.getElementById('equip-delete-btn');
  if (deleteBtn) deleteBtn.style.display = machine ? 'inline-flex' : 'none';
  ['details-eq', 'custom-eq', 'assign-eq'].forEach((id, index) => {
    const section = document.getElementById(id);
    if (section) section.style.display = index === 0 ? 'block' : 'none';
  });
  modal.querySelectorAll('.tab-bar .tab').forEach((btn, idx) => btn.classList.toggle('active', idx === 0));
  window.openModal('equip-modal');
}
export function openAddEquipment() { prepareEquipmentEditor(); }
export function openEquipmentSettings(equipId) {
  const machine = window.state?.equipment?.find(e => String(e.id) === String(equipId));
  if (!machine) { window.showToast?.('Equipment not found'); return; }
  prepareEquipmentEditor(machine);
}
export async function deleteEquipmentFromSettings() {
  const id = document.getElementById('e-id')?.value;
  if (!id) return;
  const deleted = await deleteEquip(id);
  if (deleted) {
    window.closeModal('equip-modal');
    window.showPanel('equipment');
  }
}

export async function saveEquipment(state, currentUser, pendingPhotos, customFieldsTemp) {
  // 1. Determine if we are EDITING or CREATING
  const idField = document.getElementById('e-id');
  const existingId = idField ? idField.value : "";
  
  const name = document.getElementById('e-name').value.trim(); 
  if(!name) return window.showToast('Please enter a name');

  // 2. Find existing data to prevent wiping out Zerk maps
  const existingMachine = window.state.equipment.find(x => String(x.id) === String(existingId));
  const machineId = existingId || uid(); // Use old ID or make new one

  const record = {
    ...(existingMachine || {}), // Preserve grease maps, metadata, and fields not edited here.
    id: machineId, 
    name: name,
    type:         document.getElementById('e-type').value,
    serial:       document.getElementById('e-serial').value,
    manufacturer: document.getElementById('e-manufacturer')?.value.trim() || '',
    hours:        parseInt(document.getElementById('e-hours').value) || 0,
    status:       document.getElementById('e-status').value,
    op:           document.getElementById('e-op').value,
    notes:        document.getElementById('e-notes').value,
    group_tag:    document.getElementById('e-group')?.value || existingMachine?.group_tag || 'outside',
    photos:         Array.isArray(pendingPhotos?.equip) ? [...pendingPhotos.equip] : [...(existingMachine?.photos || [])],
    custom_fields:  collectCustomFields(existingMachine, customFieldsTemp), 
    health_score:   existingMachine?.health_score ?? 100,
    // THE VITAL FIX: Carry over existing grease map data
    zerk_photos: existingMachine?.zerk_photos || [],
    zerk_names:  existingMachine?.zerk_names || [],
    zerk_points: existingMachine?.zerk_points || []  
  };

  // Store Model through the existing custom_fields column; no new DB column is needed.
  // Keep existing budget data in storage (via the record spread above), but no
  // longer expose or overwrite it from the editor.
  for (const key of Object.keys(record.custom_fields)) {
    if (key.toLowerCase() === 'model') delete record.custom_fields[key];
  }
  const model = document.getElementById('e-model')?.value.trim();
  if (model) record.custom_fields.Model = model;

  try {
    console.log("🚀 Syncing machine to Supabase...");
    const { error } = await window._mpdb.from('equipment').upsert(record);

    if (error) throw error;

    // Update Local Memory (Sync)
    const idx = window.state.equipment.findIndex(x => x.id === machineId);
    if (idx !== -1) window.state.equipment[idx] = record;
    else window.state.equipment.push(record);
    
    // Log Audit
    try {
      await logAuditAction(existingId ? "Updated Machine" : "Added Machine", `Machine: "${name}"`, currentUser);
    } catch (auditError) {
      // A failed audit log should not misreport a successfully saved machine.
      console.warn("Equipment saved, but audit logging failed", auditError);
    }

    // Cleanup
    window.pendingPhotos.equip = [];
    Object.keys(customFieldsTemp).forEach(key => delete customFieldsTemp[key]);
    const customList = document.getElementById('custom-fields-list');
    if (customList) customList.innerHTML = '';

    window.closeModal('equip-modal');
    if (window.renderEquipmentTable) window.renderEquipmentTable();
    if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
    if (existingId && String(window._currentDetailEquipId) === String(machineId)) {
      window.renderPerfectCard?.(machineId);
    }
    
    window.showToast("Saved to Cloud ✓");
    return { success: true };

  } catch (e) {
    console.error("Save failed:", e);
    window.showToast("Save Error");
    return { success: false };
  }
}

// Opens the QR code generator modal for a given machine. The QR encodes a
// URL back to this app with ?equip=<id> - scanning it with the in-app
// scanner OR a normal phone camera both land on that machine's detail card
// (see the ?equip= check on page load, and handleQRScanSuccess in app.js).
// Quick inline rename for the machine profile card - replaces needing to
// open the old edit form just to change the name.
export async function renameEquipment(equipId) {
    const e = window.state.equipment.find(x => x.id === equipId);
    if (!e) return;

    const newName = prompt("Machine name:", e.name || '');
    if (newName === null || newName.trim() === "") return;

    e.name = newName.trim();
    try {
        await persist('equipment', 'upsert', e);
        showToast("Name updated ✓");
        if (typeof window.renderPerfectCard === 'function') window.renderPerfectCard(equipId);
        if (typeof window.renderEquipmentTable === 'function') window.renderEquipmentTable();
        if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
    } catch (err) {
        showToast("Failed to update name");
    }
}

// Quick inline status change for the machine profile card - wraps the
// existing updateEquipStatus with a simple prompt instead of needing the
// old edit form.
export async function editEquipStatusInline(equipId) {
    const e = window.state.equipment.find(x => x.id === equipId);
    if (!e) return;

    const newStatus = prompt("Status (e.g. Operational, Down, Maintenance):", e.status || 'Operational');
    if (newStatus === null || newStatus.trim() === "") return;

    const success = await updateEquipStatus(equipId, newStatus.trim(), window.state.equipment);
    if (success && typeof window.renderPerfectCard === 'function') window.renderPerfectCard(equipId);
}

export function openEquipQRModal(equipId) {
    const e = window.state.equipment.find(x => x.id === equipId);
    if (!e) return;

    const url = `${window.location.origin}${window.location.pathname}?equip=${equipId}`;
    const canvasContainer = document.getElementById('equip-qr-canvas');
    const nameEl = document.getElementById('equip-qr-name');
    if (canvasContainer) canvasContainer.innerHTML = '';
    if (nameEl) nameEl.textContent = e.name;

    if (canvasContainer && typeof window.QRCode === 'function') {
        new window.QRCode(canvasContainer, {
            text: url,
            width: 220,
            height: 220,
            correctLevel: window.QRCode.CorrectLevel.M
        });
    } else {
        console.error('QRCode library not loaded');
    }

    window._currentQREquipId = equipId;
    window.openModal('equip-qr-modal');
}

export function downloadEquipQR() {
    const canvasContainer = document.getElementById('equip-qr-canvas');
    const rendered = canvasContainer ? canvasContainer.querySelector('canvas, img') : null;
    if (!rendered) return;

    const e = window.state.equipment.find(x => x.id === window._currentQREquipId);
    const safeName = (e?.name || 'equipment').replace(/[^a-z0-9]/gi, '_');

    const link = document.createElement('a');
    link.download = `${safeName}-qr.png`;
    link.href = rendered.tagName === 'CANVAS' ? rendered.toDataURL('image/png') : rendered.src;
    link.click();
}

export function printEquipQR() {
    window.print();
}

export function getNextDue(id, tasks) {
  const openTasks = tasks.filter(t => (t.equipId === id || t.equip_id === id) && t.status !== 'Completed');
  if(!openTasks.length) return '—';
  
  const sorted = openTasks.sort((a, b) => new Date(a.due) - new Date(b.due));
  const next = sorted[0];
  
  return `<span style="color:${window.isOverdue(next.due) ? 'var(--danger)' : 'inherit'}">${fmtDate(next.due)}</span>`;
}

export async function saveEditObservation(obsId, equipId) {
  const body = document.getElementById('edit-obs-body')?.value.trim();
  const severity = document.getElementById('edit-obs-severity')?.value;
  if(!body) { showToast('Please enter an observation'); return; }

  const obs = window.state.observations.find(o=>o.id===obsId);
  if(!obs) return;

  const wasCritical = obs.severity === 'critical';
  const nowCritical = severity === 'critical';

  obs.body = body;
  obs.severity = severity;

  try {
    await window._mpdb.from('observations').update({body, severity}).eq('id', obsId);
    showToast('Observation updated ✓');
    document.getElementById('edit-obs-modal-temp')?.remove();
    if (typeof window.refreshObsList === 'function') window.refreshObsList(equipId);
    if (typeof window.renderAlerts === 'function') window.renderAlerts();
    if (document.getElementById('recent-obs-list') && typeof window.renderRecentObservations === 'function') window.renderRecentObservations();
    if (typeof window.refreshDashboard === 'function') window.refreshDashboard();

    // Only send email if severity just changed TO critical
    if(nowCritical && !wasCritical) {
      if (typeof window.sendCriticalObsEmail === 'function') await window.sendCriticalObsEmail(obs, equipId);
      if (typeof window.autoCreateCriticalWO === 'function') await window.autoCreateCriticalWO(obs, equipId);
      showToast('🚨 Critical — email sent and WO created');
    }
  } catch(e) {
    showToast('Failed to update');
  }
}

export async function deleteEquip(id) {
    const state = window.state;
    const e = state.equipment.find(x => x.id === id);
    if (!e) return;

    // 1. Double-check confirmation
    if (!confirm(`Permanently delete ${e.name || 'this machine'}? This will also remove all observations and history.`)) return;

    try {
        // 2. Log the action for the Admin tab
        if (typeof window.logAuditAction === 'function') {
            await window.logAuditAction("Deleted Machine", `Removed ${e.name} (S/N: ${e.serial || 'N/A'})`, window.currentUser);
        }

        // 3. CLEANUP: Delete linked observations from Supabase first
        await window._mpdb.from('observations').delete().eq('equip_id', id);
        
        // 4. DELETE: Remove the machine from the equipment table
        const { error } = await window._mpdb.from('equipment').delete().eq('id', id);
        if (error) throw error;

        // 5. MEMORY: Remove from the master state list
        state.equipment = state.equipment.filter(eq => eq.id !== id);
        state.observations = state.observations.filter(o => o.equip_id !== id);
        state.tasks = state.tasks.filter(t => t.equipId !== id);

        // 6. UI REFRESH: Update the main table and dashboard counts
        if (typeof window.renderEquipmentTable === 'function') window.renderEquipmentTable();
        if (typeof window.updateMetrics === 'function') window.updateMetrics();
        if (typeof window.refreshDashboard === 'function') window.refreshDashboard();

        window.showToast(`${e.name} and all associated data removed ✓`);
        return true; // Signal success

    } catch (err) {
        console.error("Delete failed:", err);
        window.showToast("Delete failed. Check connection.");
        return false;
    }
}





export function setGroupFilter(group){window.activeGroupFilter=group;['all'].forEach(g=>{const btn=document.getElementById('grp-'+g);if(!btn)return;if(g===group){btn.style.background='#fff';btn.style.color='#1a1a18';btn.style.fontWeight='700';btn.style.borderColor='#fff';}else{btn.style.background='rgba(255,255,255,0.15)';btn.style.color='#fff';btn.style.fontWeight='500';btn.style.borderColor='rgba(255,255,255,0.6)';}});if(typeof window.refreshDashboard==='function')window.refreshDashboard();}
export function setEquipGroupFilter(group){window.equipGroupFilter=group;['all'].forEach(g=>{const btn=document.getElementById('eq-grp-'+g);if(!btn)return;btn.classList.toggle('active',g===group);});if(typeof window.renderEquipmentTable==='function')window.renderEquipmentTable();}
