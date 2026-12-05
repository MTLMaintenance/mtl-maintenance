// Maintenance schedule projections from existing recurrence_rules and equipment.
// No automatic task creation: a service reminder is distinct from a work order.
const enc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dateOnly = value => /^\d{4}-\d{2}-\d{2}/.test(String(value || '')) ? String(value).slice(0,10) : '';
const parseLocal = value => { const s = dateOnly(value); const d = s ? new Date(s+'T12:00:00') : null; return d && Number.isFinite(d.getTime()) ? d : null; };
const localISO = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const dayDiff = (a,b) => Math.round((Date.UTC(b.getFullYear(),b.getMonth(),b.getDate()) - Date.UTC(a.getFullYear(),a.getMonth(),a.getDate())) / 86400000);
const matchId = (a,b) => String(a ?? '') === String(b ?? '');
const idAttr = id => enc(String(id).replace(/[^a-zA-Z0-9_-]/g,''));
const validNumber = n => Number.isFinite(Number(n)) && Number(n) >= 0;
const showMsg = message => typeof window.showToast === 'function' ? window.showToast(message) : alert(message);

export function getMaintenanceItems(state = window.state, today = new Date()) {
    if (!state) return [];
    const equipment = state.equipment || [];
    const base = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
    return (state.recurrenceRules || []).filter(r => r && r.active !== false).map(r => {
        const eq = equipment.find(e => matchId(e.id, r.equip_id));
        if (!eq) return null;
        const isHours = String(r.type).toLowerCase() === 'hours';
        if (isHours) {
            const interval = Number(r.runtime_hours);
            if (!Number.isFinite(interval) || interval <= 0 || !validNumber(eq.hours)) return null;
            const baseline = validNumber(r.last_generated_hours) ? Number(r.last_generated_hours) : Number(eq.hours);
            const current = Number(eq.hours);
            const dueHours = baseline + interval;
            const remaining = Math.round((dueHours-current)*10)/10;
            return {id:r.id,equipId:eq.id,equipment:eq.name || 'Equipment',name:r.name||'Service',type:'hours',
                dueHours,currentHours:current,remaining,interval, dueDate:'',status:remaining <= 0 ? 'overdue' : remaining <= Math.min(50, interval*0.15) ? 'soon' : 'upcoming',
                detail:remaining <= 0 ? `${Math.abs(remaining).toLocaleString()} hrs overdue · due at ${dueHours.toLocaleString()} hrs` : `${remaining.toLocaleString()} hrs remaining · due at ${dueHours.toLocaleString()} hrs`};
        }
        if (String(r.type).toLowerCase() !== 'calendar') return null;
        const due = parseLocal(r.next_due);
        if (!due) return null;
        const remaining = dayDiff(base, due);
        return {id:r.id,equipId:eq.id,equipment:eq.name||'Equipment',name:r.name||'Service',type:'calendar',
            dueDate:localISO(due),remaining,status:remaining < 0 ? 'overdue' : remaining <= 14 ? 'soon':'upcoming',
            detail:remaining < 0 ? `${Math.abs(remaining)} days overdue · ${localISO(due)}` : remaining === 0 ? 'Due today' : `Due ${localISO(due)} · ${remaining} days remaining`};
    }).filter(Boolean).sort((a,b) => {
        const rank = {overdue:0,soon:1,upcoming:2};
        return rank[a.status]-rank[b.status] || a.remaining-b.remaining || a.equipment.localeCompare(b.equipment,undefined,{numeric:true});
    });
}

export function maintenanceRow(item, withActions = false) {
    const klass = item.status === 'overdue' ? 'is-overdue' : item.status === 'soon' ? 'is-soon' : '';
    const status = item.status === 'overdue' ? 'Overdue' : item.status === 'soon' ? 'Due soon' : 'Upcoming';
    return `<div class="maintenance-service ${klass}"><div class="maintenance-service-info"><strong>${enc(item.name)}</strong><small>${enc(item.equipment)} · ${enc(item.detail)}</small></div><span class="maintenance-status">${status}</span>${withActions ? `<button type="button" class="btn btn-primary btn-sm" onclick="window.markMaintenanceServiced('${idAttr(item.id)}')">Mark serviced</button>` : ''}</div>`;
}

export function renderMaintenanceSummary() {
    const root = document.getElementById('maintenance-schedule-summary');
    if (!root) return;
    const items = getMaintenanceItems();
    root.innerHTML = `<div class="maintenance-summary-header"><div><h3>Preventive Maintenance</h3><p>Automatically tracks hours and calendar intervals</p></div><button type="button" class="btn btn-primary btn-sm" onclick="window.openServiceScheduleForm()">+ Service Schedule</button></div>` +
        (items.length ? `<div class="maintenance-summary-list">${items.map(item => maintenanceRow(item,true)).join('')}</div>` : `<p class="maintenance-empty">No active service schedules. Add a schedule to begin tracking machine hours or dates.</p>`);
}

export function openServiceScheduleForm() {
    window.openModal?.('calendar-entry-modal');
    window.populateSelects?.();
    window.setCalEntryType?.('recurring');
}

// Advances just this rule after a mechanic confirms actual service has happened.
// Existing work-order approval is unaffected. The last-generated-hours column is
// reused as the most recent service meter baseline for hour-based schedules.
let saving = false;
export async function markMaintenanceServiced(ruleId) {
    if (saving) return;
    const state = window.state;
    const rule = (state?.recurrenceRules || []).find(r => matchId(r.id,ruleId));
    if (!rule) return showMsg('Schedule not found. Refresh and retry.');
    const eq = (state.equipment || []).find(e => matchId(e.id,rule.equip_id));
    if (!eq) return showMsg('Equipment not found.');
    if (!confirm(`Mark "${rule.name}" on ${eq.name} as serviced? This will start the next interval.`)) return;
    const patch = {};
    if (rule.type === 'hours') {
        const reading = Number(eq.hours);
        if (!validNumber(reading)) return showMsg('Enter a valid current meter reading first.');
        patch.last_generated_hours = reading;
    } else if (rule.type === 'calendar') {
        const due = parseLocal(rule.next_due);
        const interval = Number(rule.interval_value);
        if (!due || !Number.isInteger(interval) || interval <= 0) return showMsg('This schedule needs a valid due date and interval.');
        // Advance from the later of today or the due date, so an overdue
        // schedule cannot immediately become due again after being serviced.
        const today = new Date(); today.setHours(12,0,0,0);
        const next = due > today ? new Date(due) : new Date(today);
        if (rule.interval_unit === 'week') next.setDate(next.getDate() + interval*7);
        else if (rule.interval_unit === 'day') next.setDate(next.getDate() + interval);
        else if (rule.interval_unit === 'month') {
            const day = next.getDate();
            next.setDate(1); next.setMonth(next.getMonth()+interval);
            const last = new Date(next.getFullYear(),next.getMonth()+1,0).getDate();
            next.setDate(Math.min(day,last));
        } else return showMsg('Unsupported calendar interval.');
        patch.next_due = localISO(next);
    } else return showMsg('Unknown schedule type.');
    saving = true;
    try {
        const {error} = await window._mpdb.from('recurrence_rules').update(patch).eq('id',rule.id);
        if (error) throw error;
        Object.assign(rule,patch);
        renderMaintenanceSummary();
        window.renderCalendar?.();
        window.refreshDashboard?.();
        showMsg('Service recorded. Next due interval updated.');
    } catch (err) {
        console.error('Service schedule update failed:',err);
        showMsg(`Could not update schedule: ${err.message||'Unknown error'}`);
    } finally { saving = false; }
}

// Inline-event bridge: both functions are only executed through user clicks.
window.markMaintenanceServiced = markMaintenanceServiced;
window.openServiceScheduleForm = openServiceScheduleForm;
