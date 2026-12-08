import { canAccessChat, renderChatInvitations } from './chat.js?v=mtl-single-1';
window.renderChatInvitations = renderChatInvitations;
// init.js - Application Bootstrapping
import { setSyncStatus, validateSession } from './db.js';
import { fetchAllProfiles } from './profiles.js';
import { showPinLogin, loadRolePermissions } from './auth.js';

console.log("🚀 System Loader: init.js Version 3.0 Booting...");

export async function loadState() {
  const state = window.state;
  setSyncStatus('syncing');
  
  // 1. UNIQUE LOG: If you don't see "LOG VERSION: 10" in your console, the file didn't update
  console.log("📥 LOG VERSION: 10 - FETCHING FROM SUPABASE...");

  try {
    const response = await Promise.all([
      window._mpdb.from('equipment').select('*'),
      window._mpdb.from('tasks').select('*'),
      window._mpdb.from('schedules').select('*'),
      window._mpdb.from('parts').select('*'),
      window._mpdb.from('suppliers').select('*'),
      window._mpdb.from('documents').select('*'),
      window._mpdb.from('part_usage').select('*'),
      window._mpdb.from('recurrence_rules').select('*'),
      window._mpdb.from('tool_requests').select('*'),
      window._mpdb.from('observations').select('*').order('created_at', { ascending: false }),
      window._mpdb.from('shop_wiki').select('*'),
      window._mpdb.from('consumables').select('*'),
      window._mpdb.from('fault_logs').select('*'),
      window._mpdb.from('checklist_templates').select('*'),
      window._mpdb.from('staff_absences').select('*'),
      window._mpdb.from('document_bookmarks').select('*')
    ]);

    // 2. Save data using indices [0, 1, 2...] 
    // This is 100% safe from "Variable not defined" errors.
    state.equipment       = response[0].data  || [];
    state.tasks           = (response[1].data || []).map(t => ({ ...t, equipId: t.equip_id }));
    state.schedules       = response[2].data  || [];
    state.parts           = response[3].data  || [];
    state.suppliers       = response[4].data  || [];
    state.documents       = response[5].data  || [];
    state.partUsage       = response[6].data  || [];
    state.recurrenceRules = response[7].data  || [];
    state.tools           = response[8].data  || [];
    state.observations    = response[9].data  || [];
    state.wiki            = response[10].data || [];
    state.consumables     = response[11].data || [];
    state.faults             = response[12].data || [];
    state.checklistTemplates = response[13].data || [];
    state.staffAbsences      = response[14].data || [];
    state.documentBookmarks  = response[15].data || [];
    
    console.log(`✅ SYNC SUCCESS: Found ${state.equipment.length} machines in database.`);

    // Tool Crib rows are already loaded from tool_requests above.

    // 3. Trigger UI redraws
    if (typeof window.renderEquipmentTable === 'function') window.renderEquipmentTable();
    if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
    if (typeof window.renderTasksTable === 'function') window.renderTasksTable();
    if (typeof window.renderSuppliersTable === 'function') window.renderSuppliersTable();
    if (typeof window.renderTools === 'function') window.renderTools();
    
    setSyncStatus('online');
    return true;
  } catch(e) { 
    console.error("❌ SYNC FAILED:", e); 
    setSyncStatus('offline'); 
    return false; 
  }
}
export async function startApp() {
  try {
    await fetchAllProfiles(); 
    const sessionData = await validateSession();
    if(sessionData) {
      window.currentUser = {
        ...sessionData.profiles,
        name: sessionData.profiles?.full_name || sessionData.profiles?.username
      };
      
      // Load once, then build the interface from the populated state.
      await loadState();
      window.enterApp({ skipReload: true });
    } else {
      showPinLogin();
    }
  } catch(e) { 
    showPinLogin(); 
  }
}

export async function enterApp(currentUser, state, canFunc, options = {}) {
  console.log("Building application interface...");
  await loadRolePermissions();

  // PIN/password login enters here without a preloaded state; session restore
  // already loaded everything in startApp(), so avoid downloading it twice.
  if (!options.skipReload) await loadState();

  // 2. Hide Login, Show App
  const authScreen = document.getElementById('auth-screen');
  if (authScreen) authScreen.style.display = 'none';

  const appContainer = document.getElementById('app');
  if (appContainer) appContainer.style.display = 'flex';

  // 3. Set up permission tool
  const check = typeof canFunc === 'function' ? canFunc : () => true;

  // Chat never appears until a server-side membership check succeeds.
  window.__mtlChatAuthorized = await canAccessChat();

  // 4. Build Navigation Bar
  const nav = document.getElementById('main-nav');
  if (nav) {
      nav.innerHTML = ''; 
      const buttons = [
        { id: 'analytics', label: 'Analytics' },
        { id: 'calendar', label: 'Calendar' },
        { id: 'chat', label: 'Chat' },
        { id: 'checklists', label: 'Checklists' },
        { id: 'dashboard', label: 'Dashboard' },
        { id: 'documents', label: 'Docs' },
        { id: 'equipment', label: 'Equipment' },
        { id: 'parts', label: 'Parts' },
        { id: 'suppliers', label: 'Suppliers' },
        { id: 'tools', label: 'Tool Crib' },
        { id: 'tasks', label: 'Work Orders' }
      ];

      buttons.sort((a, b) => a.label.localeCompare(b.label));

      buttons.forEach(btn => {
        if (btn.id === 'chat' && !window.__mtlChatAuthorized) return;
        if (btn.id === 'analytics' && !check('canViewReports')) return;
        if (btn.id === 'suppliers' && !check('canManageSuppliers')) return;

        const b = document.createElement('button');
        b.className = 'nav-btn';
        if (btn.id === 'chat') b.dataset.mtlChatNav = '1';
        b.onclick = () => window.showPanel(btn.id);
        b.innerHTML = btn.id === 'chat' ? 
          `Chat <span id="chat-unread-top" class="badge bd" style="display:none">0</span>` : btn.label;
        nav.appendChild(b);
      });

      if (currentUser && currentUser.role === 'admin') {
        const adminBtn = document.createElement('button');
        adminBtn.className = 'nav-btn';
        adminBtn.onclick = () => window.showPanel('admin');
        adminBtn.textContent = 'Admin';
        nav.appendChild(adminBtn);
      }
  }

  // 4b. Build the mobile "More" drawer with whatever isn't already in the
  // bottom nav (Dashboard, Equipment, Work Orders, Parts, Calendar)
  const moreList = document.getElementById('mobile-more-list');
  if (moreList) {
      moreList.innerHTML = '';
      const promoted = ['dashboard', 'equipment', 'tasks', 'parts', 'calendar'];
      const moreButtons = [
        { id: 'analytics', label: 'Analytics' },
        { id: 'chat', label: 'Chat' },
        { id: 'checklists', label: 'Checklists' },
        { id: 'documents', label: 'Docs' },
        { id: 'suppliers', label: 'Suppliers' },
        { id: 'tools', label: 'Tool Crib' }
      ].filter(b => !promoted.includes(b.id));

      moreButtons.forEach(btn => {
          if (btn.id === 'chat' && !window.__mtlChatAuthorized) return;
          if (btn.id === 'analytics' && !check('canViewReports')) return;
          if (btn.id === 'suppliers' && !check('canManageSuppliers')) return;

          const b = document.createElement('button');
          if (btn.id === 'chat') b.dataset.mtlChatNav = '1';
          b.onclick = () => { window.showPanel(btn.id); window.closeModal('mobile-more-drawer'); };
          b.innerHTML = btn.id === 'chat' ?
            `Chat <span id="chat-unread-more" class="badge bd" style="display:none">0</span>` : btn.label;
          moreList.appendChild(b);
      });

      if (currentUser && currentUser.role === 'admin') {
          const adminBtn = document.createElement('button');
          adminBtn.onclick = () => { window.showPanel('admin'); window.closeModal('mobile-more-drawer'); };
          adminBtn.textContent = 'Admin';
          moreList.appendChild(adminBtn);
      }
  }

  // 5. Initial Screen Renders
  if (typeof window.renderEquipmentTable === 'function') {
      window.renderEquipmentTable();
  }

  // 6. Load personalization
  if (typeof window.applyUserPreferences === 'function') {
      window.applyUserPreferences(currentUser);
  }
  
  // 7. Show Preferred Home Page
  const preferredHome = currentUser?.preferences?.startPage || 'dashboard';
  const home = preferredHome === 'chat' && !window.__mtlChatAuthorized ? 'dashboard' : preferredHome;
  if (typeof window.showPanel === 'function') {
      window.showPanel(home); 
  }

  // 8. Background Services
  // Chat starts only when its panel opens, and stops when leaving.

  // 9. Force layout snap
  setTimeout(() => {
      if (typeof window.adjustMobileLayout === 'function') window.adjustMobileLayout();
  }, 100);

  // 10. Friday hours-logging reminder
  if (typeof window.checkFridayHoursReminder === 'function') {
      window.checkFridayHoursReminder();
  }

  // 11. If this page load came from scanning an equipment QR code with a
  // normal phone camera (not the in-app scanner), the URL will carry
  // ?equip=<id> - jump straight to that machine's detail card.
  const equipParam = new URLSearchParams(window.location.search).get('equip');
  if (equipParam && typeof window.openEquipDetail === 'function') {
      window.openEquipDetail(equipParam);
      // Clean the param out of the address bar so a refresh doesn't re-open it
      const cleanUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
  }
}

console.log("Forcing initial table draw...");
if (typeof window.renderEquipmentTable === 'function') {
    window.renderEquipmentTable();
}

export function teleportModals() {
    const modalIds = ['user-perms-modal', 'cal-action-modal', 'absence-detail-modal', 'part-modal', 'tool-modal','review-modal','consumable-modal'];
    modalIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });
}
