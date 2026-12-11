// admin.js - User Management & System Administration
import { supabase } from './db.js';
import { showToast } from './utils.js';
import { PERM_LABELS, PERMISSIONS } from './auth.js';

// Administrative writes are checked by the server RPC; never queue offline.
export const isAdmin = () => window.currentUser?.role === 'admin' && window.currentUser?.status === 'approved';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const validId = id => /^[a-zA-Z0-9_-]+$/.test(String(id));
async function adminRPC(name,args) {
    if (!isAdmin()) throw new Error('Administrator access required');
    const token = localStorage.getItem('mp_session_token');
    if (!token) throw new Error('Sign in again');
    const {error} = await supabase.rpc(name,{p_token:token,...args});
    if (error) throw error;
}
async function mutate(id, action, payload={}, message='User updated') {
    try {
        if (!validId(id)) throw new Error('Invalid user');
        await adminRPC('mtl_admin_user_change',{p_id:String(id),p_action:action,p_payload:payload});
        showToast(message);
        await renderAdminPanel();
        if (window.renderChatInvitations && document.getElementById('admin-users')?.style.display !== 'none') window.renderChatInvitations();
        return true;
    } catch(e) { showToast('Failed: '+e.message); return false; }
}
export async function approveUser(id) { return mutate(id,'approve',{},'User approved'); }
export async function denyUser(id) {
    if (confirm('Suspend or deny this account? Existing sessions will be revoked.')) return mutate(id,'deny',{},'Access denied');
}
export async function deleteUser(id) {
    if (confirm('Permanently delete this user? This cannot be undone.')) return mutate(id,'delete',{},'User removed');
}
export async function promptResetPin(id) {
    if (!isAdmin()) return showToast('Administrator access required');
    const pin = prompt('New PIN (4–10 digits):');
    if (pin === null) return;
    if (!/^\d{4,10}$/.test(pin)) return showToast('PIN must contain 4–10 digits');
    if (prompt('Confirm new PIN:') !== pin) return showToast('PINs do not match');
    if (await mutate(id,'pin',{pin},'PIN reset; sessions revoked') && String(id) === String(window.currentUser?.id)) window.signOut();
}
export async function toggleRolePermission(role,key,value) {
    try {
        await adminRPC('mtl_admin_role_permission',{p_role:role,p_key:key,p_value:value});
        if (!await window.loadRolePermissions()) throw new Error("Saved, but refresh failed; reload the page");
        showToast('Role permission saved');
    } catch(e) { showToast('Failed: '+e.message); }
    renderPermissionsMatrix();
}

// 4. Audit Logging (Used for tracking who did what)
export async function logAuditAction(action, details, currentUser) {
    try {
        await supabase.from('audit_logs').insert({
            user_name: (currentUser || window.currentUser)?.name || 'System',
            action: action,
            details: details,
            created_at: new Date().toISOString()
        });
    } catch(e) { console.warn("Audit log failed"); }
}



export async function renderAuditLogs() {
    const container = document.getElementById('audit-log-list');
    if (!container) return;

    try {
        const { data: logs, error } = await supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(200);
        if (error) throw error;

        container.innerHTML = logs.map(log => `
            <div style="padding:12px; border-bottom:1px solid var(--border); display:flex; gap:12px;">
                <div style="font-size:10px; color:var(--text3); width:70px;">
                    ${new Date(log.created_at).toLocaleDateString()}
                </div>
                <div style="flex:1">
                    <b style="color:var(--accent)">${log.user_name}</b> ${log.action}
                    <div style="font-size:11px; color:var(--text2)">${log.details || ''}</div>
                </div>
            </div>`).join('') || '<div style="padding:20px; text-align:center;">No activity logged</div>';
    } catch (e) { console.error("Audit log error:", e); }
}

export async function autoCleanupAuditLogs() {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 14); // 14 days ago
    try {
        await supabase.from('audit_logs').delete().lt('created_at', cutoff.toISOString());
    } catch (e) { console.error("Cleanup failed", e); }
}
export function populateAdminUserSelect() {
    if (!isAdmin()) return;
    const select = document.getElementById('role-user-select');
    if (!select) return;

    const users = window.state.users_list_cache || [];
    
    let html = '<option value="">-- Select User --</option>';
    users.filter(u => u.status === "approved" && validId(u.id)).forEach(u => {
        html += `<option value="${u.id}">${esc(u.full_name || u.username)}</option>`;
    });
    
    const previous = select.value;
    select.innerHTML = html;
    select.value = previous;
    syncAdminRoleSelects(window.state);
}

export function renderUsersTable(state) {
    if (!isAdmin()) return;
    const tableBody = document.getElementById('users-table-body');
    if (!tableBody) return;

    // Every caller invokes this as window.renderUsersTable() with no argument,
    // so fall back to the global state (same pattern as populateAdminUserSelect).
    const s = state || window.state || {};
    const active = (s.users_list_cache || []).filter(p => p.status === 'approved' && validId(p.id));
    const rc = { 'admin': 'bd', 'manager': 'bw', 'tech': 'bi', 'viewer': 'bg' };
    
    tableBody.innerHTML = active.map(p => `
        <tr>
            <td><b>${esc(p.full_name || p.username)}</b>${p.group_tag ? ` <span class="badge bi" style="font-size:10px;">${esc(p.group_tag)}</span>` : ''}</td>
            <td>${esc(p.username || '—')}</td>
            <td><span class="badge ${rc[p.role] || 'bg'}">${esc(p.role || 'tech')}</span></td>
            <td><span class="badge bs">Approved</span></td>
            <td>
              <div class="flex-gap-5">
                <button class="btn-secondary btn-sm" type="button" data-admin-pin="${p.id}">🔑 PIN</button>
                <button class="btn-secondary btn-sm" type="button" data-admin-perms="${p.id}">🛡️ Perms</button>
                <button class="btn-secondary btn-sm" onclick="window.unlockUser('${p.id}')">Unlock</button>
                <button class="btn-danger btn-sm" onclick="window.denyUser('${p.id}')" ${String(p.id)===String(window.currentUser?.id)?'disabled':''}>Suspend</button>
                <button class="btn-danger btn-sm" onclick="window.deleteUser('${p.id}')" ${String(p.id)===String(window.currentUser?.id)?'disabled':''}>Delete</button>
              </div>
            </td>
        </tr>`).join('');
    tableBody.querySelectorAll('[data-admin-pin]').forEach(button => {
        button.addEventListener('click', () => promptResetPin(button.dataset.adminPin));
    });
    tableBody.querySelectorAll('[data-admin-perms]').forEach(button => {
        button.addEventListener('click', () => {
            if (!isAdmin()) return showToast('Administrator access required');
            try { openPermissionsCard(button.dataset.adminPerms); }
            catch (error) { console.error(error); showToast('Could not open permissions: ' + error.message); }
        });
    });
}

export function renderUserPermsList(){
    const rd=PERMISSIONS[window.editingUserRole]||PERMISSIONS.tech;
    const list=document.getElementById('user-perms-list');
    list.innerHTML=Object.entries(PERM_LABELS).filter(([key])=>key!=='canManageUsers').map(([key,label])=>{
        const value=Object.prototype.hasOwnProperty.call(window.editingPerms,key)?String(window.editingPerms[key]):'inherit';
        return `<div style="display:flex;align-items:center;justify-content:space-between;padding:9px 0;border-bottom:1px solid var(--border)"><div>${label}<div style="font-size:11px;color:var(--text3)">Role default: ${rd[key]?'Allowed':'Denied'}</div></div><select class="form-select" data-perm="${key}"><option value="inherit" ${value==='inherit'?'selected':''}>Inherit</option><option value="true" ${value==='true'?'selected':''}>Allow</option><option value="false" ${value==='false'?'selected':''}>Deny</option></select></div>`;
    }).join('');
    list.querySelectorAll('select').forEach(el=>el.onchange=()=>{if(el.value==='inherit')delete window.editingPerms[el.dataset.perm];else window.editingPerms[el.dataset.perm]=el.value==='true';});
}
export function openPermissionsCard(userId) {
    if (!isAdmin()) return showToast('Administrator access required');
    const user=(window.state?.users_list_cache||[]).find(u=>String(u.id)===String(userId));
    if(!user)return showToast('User not found. Refresh the user list.');
    if(user.role==='admin')return showToast('Administrators have full permissions');
    window.editingUserId=userId;
    window.editingUserRole=user.role||'tech';
    window.editingPerms={...(user.permissions||{})};
    for (const key of Object.keys(window.editingPerms)) {
        if (key === "canManageUsers" || !Object.hasOwn(PERM_LABELS, key)) delete window.editingPerms[key];
    }
    document.getElementById('user-perms-title').textContent='Perms: '+(user.full_name||user.username);
    document.getElementById('user-perms-role').textContent=window.editingUserRole.toUpperCase();
    renderUserPermsList();
    const modal = document.getElementById('user-perms-modal');
    if (!modal) throw new Error('Permissions popup missing from page');
    document.body.appendChild(modal);
    modal.style.setProperty('z-index','1000002','important');
    modal.style.display = 'flex';
    modal.classList.add('active', 'open');
}

export function renderPermissionsMatrix() {
    if (!isAdmin()) return;
    const container = document.getElementById('permissions-table-body');
    if (!container) return;

    const roles = ['admin', 'manager', 'tech', 'viewer'];
    const perms = Object.entries(PERM_LABELS);

    container.innerHTML = perms.map(([key, label]) => `
        <tr>
            <td style="padding:10px; font-weight:500; border-bottom:1px solid #eee;">${label}</td>
            ${roles.map(role => `
                <td style="text-align:center; border-bottom:1px solid #eee;">
                    ${role === 'admin' ? '✅' : key === 'canManageUsers' ? '—' : `
                        <input type="checkbox" 
                               ${PERMISSIONS[role][key] ? 'checked' : ''} 
                               onchange="window.togglePermission('${role}','${key}',this.checked)"
                               style="cursor:pointer;">
                    `}
                </td>
            `).join('')}
        </tr>
    `).join('');
}

export function clearAuditFilters() {
    const uInp = document.getElementById('audit-filter-user');
    const dInp = document.getElementById('audit-filter-date');
    if(uInp) uInp.value = 'all';
    if(dInp) dInp.value = '';
    // Re-render logs with no filters
    if (typeof window.renderAuditLogs === 'function') window.renderAuditLogs();
}

export function syncAdminRoleSelects(state) {
    const userId = document.getElementById('role-user-select')?.value;
    if (!userId) return;

    const profile = (state || window.state).users_list_cache.find(u => u.username === userId || u.id === userId);
    if (profile) {
        const roleEl = document.getElementById('role-select');
        const groupEl = document.getElementById('group-select');
        if (roleEl) roleEl.value = profile.role || 'tech';
        if (groupEl) groupEl.value = profile.group_tag || '';
    }
}

export async function changeUserRole() {
    const id = document.getElementById('role-user-select').value;
    if (!id) return showToast('Select a user first');
    const role = document.getElementById('role-select').value;
    const group = document.getElementById('group-select').value.trim();
    if (!['admin','manager','tech','viewer'].includes(role)) return showToast('Select a valid role');
    if (role === 'admin' && !confirm('Grant full administrator access?')) return;
    await mutate(id,'role',{role,group},'Role and group updated');
}
export async function resetUserPassword(id) { return promptResetPin(id); }
export async function unlockUser(id) { return mutate(id,'unlock',{},'User unlocked'); }
export async function saveUserPerms() {
    if (!window.editingUserId) return;
    if (await mutate(window.editingUserId,'permissions',{permissions:window.editingPerms},'Permissions updated')) window.closeModal('user-perms-modal');
}
export function resetUserPerms() {
    if (!isAdmin()) return;
    if (!confirm("Reset this user to default role permissions?")) return;
    
    // Clear the custom overrides
    window.editingPerms = {}; 
    
    // Redraw the list in the modal
    renderUserPermsList();
}

export function openUserPermissions(userId) {
    if (!isAdmin()) return;
    console.log("Opening permissions for User ID:", userId);

    // 1. Find the Permissions Panel and Show it
    // Note: We search for the panel and manually force it to show
    const permPanel = document.getElementById('admin-permissions');
    if (permPanel) {
        // First, hide all other panels so they don't overlap
        document.querySelectorAll('.panel').forEach(p => p.style.display = 'none');
        
        // Show the permissions panel
        permPanel.style.display = 'block';
        permPanel.classList.add('active');
    } else {
        console.error("Could not find element 'admin-permissions'");
        return;
    }

    // 2. Select the user in the dropdown
    const userDropdown = document.getElementById('role-user-select');
    if (userDropdown) {
        userDropdown.value = userId;
        // Trigger the sync function so the role/group boxes update to match the user
        if (typeof syncAdminRoleSelects === 'function') {
            syncAdminRoleSelects();
        }
    }
}

export async function renderAdminPanel(){
  if (!isAdmin()) return;
  try {
    const { data: profiles, error } = await window._mpdb.from('profiles').select('id,username,full_name,role,status,group_tag,permissions,created_at').order('created_at',{ascending:false});
    if (error) throw error;
    if (!profiles) return;
    
    const pending = profiles.filter(p => p.status === 'pending' && validId(p.id));
    const denied = profiles.filter(p => p.status === 'denied' && validId(p.id));

    // Nothing else populates this cache, but renderUsersTable(), populateAdminUserSelect(),
    // and syncAdminRoleSelects() all read from it — so build it here from the same fetch.
    window.state = window.state || {};
    window.state.users_list_cache = profiles;

    document.getElementById('pending-count').textContent = pending.length || '0';
    document.getElementById('pending-list').innerHTML = pending.map(p => `
      <div class="parts-row">
        <div style="flex:1"><b>${p.full_name}</b> (${p.username})</div>
        <button class="btn btn-success btn-sm" onclick="window.approveUser('${p.id}')">Approve</button>
        <button class="btn btn-danger btn-sm" onclick="window.denyUser('${p.id}')">Deny</button>
      </div>`).join('') || 'No pending requests';

    const deniedList = document.getElementById('denied-list');
    if (deniedList) {
        deniedList.innerHTML = denied.map(p => `
          <div class="parts-row">
            <div style="flex:1"><b>${p.full_name}</b> (${p.username})</div>
            <button class="btn btn-success btn-sm" onclick="window.approveUser('${p.id}')">Reinstate</button>
            <button class="btn btn-danger btn-sm" onclick="window.deleteUser('${p.id}')">Delete</button>
          </div>`).join('') || 'No denied requests';
    }

    // Call user table render to fill the rest
    if (typeof window.renderUsersTable === 'function') window.renderUsersTable();

    populateAdminUserSelect();
    // Keep the Symptoms tab badge fresh too, even before that tab is opened
    await ensureCustomSymptomsLoadedAdmin();
    updateSymptomReviewBadge();
  } catch(e){ console.error(e); showToast("Could not refresh users: "+e.message); }
}

// ── SYMPTOM REVIEW QUEUE ─────────────────────────────────────────────
// Custom "Other" symptoms that didn't closely match anything existing
// land here (see resolveCustomSymptom() in tasks.js). An admin either
// approves one as a real category, or merges it into an existing one —
// which also relabels every task that used the old text, so ranking
// logic downstream sees one consistent symptom instead of duplicates.

const PREDEFINED_SYMPTOM_OPTIONS = [
    ['wont_start', "Won't Start"],
    ['overheating', "Overheating"],
    ['leaking', "Leaking"],
    ['electrical', "Electrical Fault"],
    ['unusual_noise', "Unusual Noise/Vibration"],
    ['loss_of_power', "Loss of Power"],
    ['hydraulic_issue', "Hydraulic Issue"]
];

async function ensureCustomSymptomsLoadedAdmin() {
    if (window.state.customSymptoms) return;
    try {
        const { data, error } = await supabase.from('custom_symptoms').select('*');
        if (error) throw error;
        window.state.customSymptoms = data || [];
    } catch (e) {
        console.error('Failed to load custom symptoms:', e);
        window.state.customSymptoms = [];
    }
}

// Keeps the small red badge on the "Symptoms" admin tab in sync, so
// there's a visible signal a review is waiting without opening the tab.
export function updateSymptomReviewBadge() {
    const pending = (window.state.customSymptoms || []).filter(c => c.status === 'pending');
    const tabBadge = document.getElementById('symptom-review-badge');
    if (tabBadge) {
        tabBadge.style.display = pending.length ? 'inline-block' : 'none';
        tabBadge.textContent = pending.length;
    }
    const panelBadge = document.getElementById('pending-symptom-count');
    if (panelBadge) panelBadge.textContent = pending.length;
}

export async function renderSymptomReview() {
    const container = document.getElementById('symptom-review-list');
    if (!container) return;

    await ensureCustomSymptomsLoadedAdmin();
    updateSymptomReviewBadge();

    const pending = (window.state.customSymptoms || [])
        .filter(c => c.status === 'pending')
        .sort((a, b) => (b.usage_count || 0) - (a.usage_count || 0));

    // Merge target options: every predefined category, plus any custom
    // symptom already approved as its own category.
    const approvedCustoms = (window.state.customSymptoms || []).filter(c => c.status === 'approved');
    const mergeOptions = [
        ...PREDEFINED_SYMPTOM_OPTIONS,
        ...approvedCustoms.map(c => [c.normalized_text, c.raw_text])
    ];

    container.innerHTML = pending.map(c => `
        <div class="parts-row" style="align-items:center;">
            <div style="flex:1">
                <b>"${c.raw_text}"</b>
                <span class="badge bg" style="margin-left:8px;">${c.usage_count || 1}x used</span>
            </div>
            <select id="merge-target-${c.id}" class="form-select" style="max-width:200px; margin-right:8px;">
                <option value="">-- Merge into... --</option>
                ${mergeOptions.map(([val, label]) => `<option value="${val}">${label}</option>`).join('')}
            </select>
            <button class="btn btn-secondary btn-sm" onclick="window.mergeCustomSymptom('${c.id}')">Merge</button>
            <button class="btn btn-success btn-sm" onclick="window.approveCustomSymptom('${c.id}')">Approve as New</button>
        </div>
    `).join('') || '<div style="padding:15px; text-align:center; color:var(--text3);">No custom symptoms waiting for review.</div>';
}

// Approves a pending custom symptom as its own standalone category —
// it stays as-is and future similar text will fuzzy-match onto it.
export async function approveCustomSymptom(id) {
    if (!isAdmin()) return;
    const entry = (window.state.customSymptoms || []).find(c => c.id === id);
    if (!entry) return;

    try {
        const { error } = await supabase.from('custom_symptoms').update({ status: 'approved' }).eq('id', id);
        if (error) throw error;

        entry.status = 'approved';
        showToast(`"${entry.raw_text}" approved as a new symptom category ✓`);
        renderSymptomReview();
        if (typeof window.populateSymptomDropdown === 'function') window.populateSymptomDropdown();
    } catch (e) {
        console.error('Failed to approve symptom:', e);
        showToast('Failed to approve');
    }
}

// Merges a pending custom symptom into an existing category — relabels
// every task that used the old text so historical data stays consistent.
export async function mergeCustomSymptom(id) {
    if (!isAdmin()) return;
    const entry = (window.state.customSymptoms || []).find(c => c.id === id);
    if (!entry) return;

    const targetSelect = document.getElementById(`merge-target-${id}`);
    const targetValue = targetSelect ? targetSelect.value : '';
    if (!targetValue) return showToast('Pick a symptom to merge into first');

    if (!confirm(`Merge "${entry.raw_text}" into this symptom? Every past work order tagged "${entry.raw_text}" will be relabeled too.`)) return;

    try {
        // 1. Relabel every task that used the old (pending) normalized text
        const { error: taskErr } = await supabase.from('tasks').update({ symptom: targetValue }).eq('symptom', entry.normalized_text);
        if (taskErr) throw taskErr;

        // 2. Mark this custom entry as merged so it stops being matchable
        const { error: mergeErr } = await supabase.from('custom_symptoms').update({ status: 'merged', merged_into: targetValue }).eq('id', id);
        if (mergeErr) throw mergeErr;

        // 3. Update local memory to match
        entry.status = 'merged';
        entry.merged_into = targetValue;
        (window.state.tasks || []).forEach(t => { if (t.symptom === entry.normalized_text) t.symptom = targetValue; });

        showToast(`Merged "${entry.raw_text}" ✓`);
        renderSymptomReview();
    } catch (e) {
        console.error('Failed to merge symptom:', e);
        showToast('Failed to merge');
    }
}
