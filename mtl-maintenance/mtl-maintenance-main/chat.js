// MTL single Shop Chat. Membership is granted exclusively by administrators.
// This uses the application's PIN session model, which must be strengthened
// before using chat for confidential or sensitive communications.
const GROUP = 'general';
const $ = id => document.getElementById(id);
const isAdmin = () => window.currentUser?.role === 'admin';
const token = () => localStorage.getItem('mp_session_token');
let polling = null, loading = false, requestEpoch = 0;
async function rpc(name, args={}) {
  if (!window.currentUser || !token()) throw new Error('Sign in to use chat');
  const {data,error} = await window._mpdb.rpc(name,{p_token:token(),...args});
  if (error) throw error;
  return data;
}
function status(message='', error=false) {
  const el=$('mtl-chat-status'); if (!el) return;
  el.textContent=message;
  el.classList.toggle('error',error);
}
function hideChatNavigation() {
  window.__mtlChatAuthorized=false;
  document.querySelectorAll('[data-mtl-chat-nav="1"]').forEach(btn=>btn.remove());
}
export async function canAccessChat() {
  try { return (await rpc('mtl_chat_access')) === true; }
  catch (error) { console.warn('Chat access check failed:',error.message);return false; }
}
function stop() { if(polling) clearInterval(polling);polling=null;requestEpoch++; }
async function renderMessages() {
  const el=$('mtl-chat-messages');
  if(!el || loading || !$('panel-chat')?.classList.contains('active')) return;
  const epoch=requestEpoch;
  loading=true;
  try {
    const data=await rpc('mtl_chat_read',{p_group:GROUP,p_limit:80});
    if(epoch!==requestEpoch) return;
    const wasAtBottom=el.scrollHeight-el.scrollTop-el.clientHeight<90;
    const signature=JSON.stringify((data||[]).map(x=>[x.id,x.body,x.created_at]));
    if(el.dataset.signature===signature) return;
    el.dataset.signature=signature;
    el.replaceChildren();
    if(!data?.length) {el.textContent='No messages yet. Start the conversation.';return;}
    data.forEach(message=>{
      const bubble=document.createElement('div');
      bubble.className='mtl-chat-message'+(String(message.author_id)===String(window.currentUser?.id)?' mine':'');
      const heading=document.createElement('div');heading.className='mtl-chat-subtle';
      heading.textContent=`${message.author_name} · ${new Date(message.created_at).toLocaleString()}`;
      const body=document.createElement('div');body.textContent=message.body;
      bubble.append(heading,body);el.append(bubble);
    });
    if(wasAtBottom)el.scrollTop=el.scrollHeight;
  } catch(error) {
    if(epoch===requestEpoch)status('Could not load chat: '+error.message,true);
  } finally {loading=false;}
}
export async function openChat() {
  stop();status('');
  const epoch=requestEpoch;
  try {
    if(!(await canAccessChat())) {
      hideChatNavigation();
      if(typeof window.showPanel==='function')window.showPanel('dashboard');
      return;
    }
    if(epoch!==requestEpoch)return;
    const compose=$('mtl-chat-compose');if(compose)compose.hidden=false;
    const el=$('mtl-chat-messages');if(el)el.dataset.signature='';
    await renderMessages();
    if(epoch!==requestEpoch)return;
    polling=setInterval(async()=>{
      if(document.visibilityState!=='visible'||!$('panel-chat')?.classList.contains('active'))return;
      if(!(await canAccessChat())) {
        stop();hideChatNavigation();
        if(typeof window.showPanel==='function')window.showPanel('dashboard');
        return;
      }
      await renderMessages();
    },6000);
  }catch(error){status('Chat unavailable: '+error.message,true);}
}
export function closeChat(){stop();}
export async function sendChat(){
  const input=$('mtl-chat-input'), body=input?.value.trim();
  if(!body)return;
  const btn=$('mtl-chat-send');if(btn)btn.disabled=true;
  try{
    await rpc('mtl_chat_send',{p_group:GROUP,p_body:body});
    input.value='';
    const el=$('mtl-chat-messages');if(el)el.dataset.signature='';
    await renderMessages();status();
  }catch(error){status('Could not send: '+error.message,true);}
  finally{if(btn)btn.disabled=false;input?.focus();}
}
export function chatKeydown(event){if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();sendChat();}}
// Compatibility with older app.js imports. The single-chat interface no longer
// exposes group mutes or in-chat membership management.
export function toggleChatMute(){}
export function chatAdminMembers(){}

export async function renderChatInvitations() {
  const panel=$('mtl-chat-invitation-users');
  if(!panel||!isAdmin())return;
  panel.textContent='Loading chat access...';
  const notice=$('mtl-chat-invitation-status');if(notice)notice.textContent='';
  try {
    const users=await rpc('mtl_chat_admin_members',{p_group:GROUP});
    panel.replaceChildren();
    if(!users?.length){panel.textContent='No approved employees found.';return;}
    users.forEach(user=>{
      const row=document.createElement('label');row.className='mtl-chat-admin-row';
      const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.checked=!!user.joined;
      checkbox.setAttribute('aria-label',`Allow ${user.display_name} to access Shop Chat`);
      checkbox.onchange=async()=>{
        const intended=checkbox.checked;checkbox.disabled=true;
        try {
          await rpc('mtl_chat_admin_set_member',{p_group:GROUP,p_profile:user.profile_id,p_join:intended});
          if(notice)notice.textContent=`Chat access updated for ${user.display_name}.`;
        }catch(error){
          checkbox.checked=!intended;
          if(notice)notice.textContent='Could not update access: '+error.message;
        }finally{checkbox.disabled=false;}
      };
      row.append(checkbox,document.createTextNode(' '+user.display_name));
      panel.append(row);
    });
    if(notice)notice.textContent='Checked employees have access to Shop Chat. Changes save immediately.';
  }catch(error){panel.textContent='Could not load chat access: '+error.message;}
}
