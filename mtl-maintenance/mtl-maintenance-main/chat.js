// MTL Chat: four fixed channels, membership checked by Supabase RPCs.
// Chat uses the existing PIN/app_sessions model. Do not use for confidential
// communications until that authentication/session issuance is hardened.
const categories = [
  {code:'general',icon:'💬',title:'General'},
  {code:'maintenance',icon:'🔧',title:'Maintenance'},
  {code:'operations',icon:'🚜',title:'Operations'},
  {code:'management',icon:'🔒',title:'Management'}
];
let groups = [], selected = null, polling = null, loading = false;
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const isAdmin = () => window.currentUser?.role === 'admin';
const token = () => localStorage.getItem('mp_session_token');
async function rpc(name, args={}) {
  if (!window.currentUser || !token()) throw new Error('Sign in to use chat');
  const {data,error} = await window._mpdb.rpc(name,{p_token:token(),...args});
  if (error) throw error;
  return data;
}
function status(message, error=false) {
  const el=$('mtl-chat-status'); if(!el) return;
  el.textContent=message || ''; el.classList.toggle('error',!!error);
}
function stop() { if(polling) clearInterval(polling); polling=null; }
function hideChatNavigation() {
  window.__mtlChatAuthorized=false;
  document.querySelectorAll('[data-mtl-chat-nav="1"]').forEach(button=>button.remove());
}

function selectedGroup() {return groups.find(g=>g.code===selected);}
function renderGroups() {
  const el=$('mtl-chat-groups'); if(!el)return;
  el.replaceChildren();
  groups.forEach(g=>{
    const info=categories.find(c=>c.code===g.code) || {title:g.title,icon:'💬'};
    const row=document.createElement('div'); row.className='mtl-chat-group'+(selected===g.code?' selected':'');
    const name=document.createElement('button');name.type='button';name.className='mtl-chat-group-name';
    name.textContent=info.icon+' '+g.title+(g.muted?' 🔕':'');name.onclick=()=>openGroup(g.code);
    row.append(name);
    const detail=document.createElement('span');detail.className='mtl-chat-subtle';
    detail.textContent=g.joined ? `${g.member_count} member(s)` : 'Admin: not a member';
    row.append(detail);el.append(row);
  });
}
async function reloadGroups() {
  groups=await rpc('mtl_chat_list');
  if(selected && !groups.some(g=>g.code===selected)) selected=null;
  if(!selected) selected=groups.find(g=>g.joined)?.code || null;
  renderGroups();
  renderToolbar();
}
function renderToolbar() {
  const g=selectedGroup();
  $('mtl-chat-title').textContent=g?.title||'Choose a group';
  $('mtl-chat-compose').hidden=!g?.joined;
  $('mtl-chat-mute').hidden=!g?.joined;
  $('mtl-chat-mute').textContent=g?.muted?'Unmute':'Mute';
  $('mtl-chat-admin').hidden=!(isAdmin() && !!g);
  if(!g?.joined) $('mtl-chat-messages').textContent=isAdmin() ? 'Assign yourself to this group using Manage Members to read or send messages.' : 'You are not invited to this group.';
}
// Invitation-only: membership changes are exclusively handled by admin RPCs.
export async function canAccessChat() {
  try { return (await rpc('mtl_chat_access')) === true; }
  catch (e) { console.warn('Chat access check failed:', e.message); return false; }
}
async function renderMessages() {
  const el=$('mtl-chat-messages');
  if(!el || !selected || !selectedGroup()?.joined || loading || $('panel-chat')?.classList.contains('active')===false) return;
  loading=true; const group=selected;
  try{
    const data=await rpc('mtl_chat_read',{p_group:group,p_limit:80});
    if(group!==selected)return;
    const atBottom=el.scrollHeight-el.scrollTop-el.clientHeight<90;
    const signature=JSON.stringify((data||[]).map(x=>[x.id,x.body]));
    if(el.dataset.signature===signature)return;
    el.dataset.signature=signature;
    el.replaceChildren();
    if(!data?.length){el.textContent='No messages yet. Start the conversation.';return;}
    data.forEach(m=>{
      const bubble=document.createElement('div');bubble.className='mtl-chat-message'+(String(m.author_id)===String(window.currentUser?.id)?' mine':'');
      const heading=document.createElement('div');heading.className='mtl-chat-subtle';
      heading.textContent=`${m.author_name} · ${new Date(m.created_at).toLocaleString()}`;
      const body=document.createElement('div');body.textContent=m.body;
      bubble.append(heading,body);el.append(bubble);
    });
    if(atBottom)el.scrollTop=el.scrollHeight;
  }catch(e){status(e.message,true);}finally{loading=false;}
}
async function openGroup(code) {
  selected=code;
  renderGroups();renderToolbar();
  const el=$('mtl-chat-messages');if(el){el.dataset.signature='';el.replaceChildren();}
  if (selectedGroup()?.joined) await renderMessages();
}
export async function openChat() {
  stop();status('');
  try {
    if (!(await canAccessChat())) {
      hideChatNavigation();
      if (typeof window.showPanel === 'function') window.showPanel('dashboard');
      return;
    }
    await reloadGroups();
    if (selected) await openGroup(selected);
    polling=setInterval(async()=>{
      if(document.visibilityState==='visible' && $('panel-chat')?.classList.contains('active')) {
        if (!(await canAccessChat())) {
          stop();
          hideChatNavigation();
          if (typeof window.showPanel === 'function') window.showPanel('dashboard');
          return;
        }
        await reloadGroups();
        if (selectedGroup()?.joined) await renderMessages();
        else $('mtl-chat-messages').textContent='Assign yourself to this group using Manage Members to read messages.';
      }
    },6000);
  } catch(e) {status('Chat unavailable: '+e.message,true);}
}
export function closeChat(){stop();}
export async function sendChat(){
  const el=$('mtl-chat-input'),text=el?.value.trim();if(!text||!selected||!selectedGroup()?.joined)return;
  const btn=$('mtl-chat-send');btn.disabled=true;
  try{await rpc('mtl_chat_send',{p_group:selected,p_body:text});el.value='';
    $('mtl-chat-messages').dataset.signature='';await renderMessages();status('');}
  catch(e){status('Could not send: '+e.message,true);}finally{btn.disabled=false;el?.focus();}
}
export function chatKeydown(event){if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();sendChat();}}
export async function toggleChatMute(){const g=selectedGroup();if(!g)return;
  try{await rpc('mtl_chat_mute',{p_group:g.code,p_mute:!g.muted});await reloadGroups();status('Notification preference updated');}
  catch(e){status(e.message,true);}}
export async function chatAdminMembers(){if(!isAdmin()||!selected)return;
  const holder=$('mtl-chat-admin-list');holder.hidden=false;holder.textContent='Loading members...';
  try{const users=await rpc('mtl_chat_admin_members',{p_group:selected});holder.replaceChildren();
    users.forEach(u=>{
      const row=document.createElement('label');row.className='mtl-chat-admin-row';
      const cb=document.createElement('input');cb.type='checkbox';cb.checked=u.joined;
      cb.onchange=async()=>{cb.disabled=true;
        try{await rpc('mtl_chat_admin_set_member',{p_group:selected,p_profile:u.profile_id,p_join:cb.checked});await reloadGroups();await openGroup(selected);status('Member list updated');}
        catch(e){cb.checked=!cb.checked;status(e.message,true);}finally{cb.disabled=false;}
      };
      row.append(cb,document.createTextNode(' '+u.display_name));holder.append(row);
    });
  }catch(e){status(e.message,true);}}


// Admin Users screen: invitation management works even when the admin has
// not been invited to any chat group. Authorization is checked by Supabase.
export async function renderChatInvitations(groupCode) {
  const panel = $('mtl-chat-invitation-users');
  const select = $('mtl-chat-invitation-group');
  if (!panel || !select || !isAdmin()) return;
  if (groupCode && categories.some(c=>c.code===groupCode)) select.value=groupCode;
  const group = select.value || 'general';
  panel.textContent = 'Loading group invitations...';
  try {
    const users = await rpc('mtl_chat_admin_members', {p_group:group});
    if (select.value !== group) return;
    panel.replaceChildren();
    if (!users?.length) {panel.textContent='No approved employees found.';return;}
    users.forEach(user=>{
      const label=document.createElement('label');label.className='mtl-chat-admin-row';
      const cb=document.createElement('input');cb.type='checkbox';cb.checked=!!user.joined;
      cb.setAttribute('aria-label', `Invite ${user.display_name} to ${group}`);
      cb.onchange=async()=>{
        const intended=cb.checked;
        cb.disabled=true;
        try {
          await rpc('mtl_chat_admin_set_member', {p_group:group,p_profile:user.profile_id,p_join:intended});
          status('');
        } catch(error) {
          cb.checked=!intended;
          console.error('Chat invitation failed:',error);
          const msg=$('mtl-chat-invitation-status');
          if(msg)msg.textContent='Could not update invitation: '+error.message;
        } finally {cb.disabled=false;}
      };
      label.append(cb,document.createTextNode(' '+user.display_name));
      panel.append(label);
    });
    const msg=$('mtl-chat-invitation-status');if(msg)msg.textContent='Checked employees can access this group. Changes save immediately.';
  } catch(error) {
    panel.textContent='Could not load invitations: '+error.message;
  }
}
