const $ = selector => document.querySelector(selector);
const input = $('textarea'), send = $('#send'), connect = $('#connect'), close = $('#close');
const thread = $('#thread'), status = $('#status'), modal = $('dialog');
const fragment = location.hash.slice(1);
history.replaceState(null, '', '/');
let key = fragment || sessionStorage.getItem('chat'), online = false, busy = false;

async function api(body) {
  const response = await fetch('/api', { method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  if (!response.ok) throw Error();
  const data = await response.json();
  if (typeof data.connected === 'boolean') {
    online = data.connected;
    connect.textContent = online ? 'Conectado' : 'Conectar';
    connect.classList.toggle('online', online);
  }
  return data;
}
function note(text = '', error = false) {
  status.textContent = text; status.classList.toggle('error', error);
}
function controls(pending) {
  busy = pending; connect.disabled = busy || online;
  send.disabled = busy || !input.value.trim(); input.readOnly = busy;
}
function append(role, text, sources = []) {
  $('#intro').hidden = true; thread.hidden = false;
  const row = document.createElement('article'); row.className = role;
  row.setAttribute('aria-label', role === 'user' ? 'Tú' : 'Stela');
  if (role === 'user') row.textContent = text;
  else {
    // Never render model HTML, arbitrary Markdown links, images or previews.
    const parts = /\[([^\]\n]{1,260})\]\((https:\/\/[^\s]+?)\)(?=\s|[.,;:]|$)|https:\/\/[^\s<>]+|\*\*([^*\n]+)\*\*/gu;
    let offset = 0;
    for (const match of text.matchAll(parts)) {
      row.append(text.slice(offset, match.index));
      const url = match[2] || match[0].replace(/[.,;:]+$/u, '');
      if (match[3]) {
        const bold = document.createElement('strong'); bold.textContent = match[3]; row.append(bold);
      } else if (sources.includes(url)) {
        const link = document.createElement('a'); link.textContent = match[1] || 'Abrir en SharePoint';
        link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; row.append(link);
        if (!match[2]) row.append(match[0].slice(url.length));
      } else row.append(match[0]);
      offset = match.index + match[0].length;
    }
    row.append(text.slice(offset));
  }
  thread.append(row); thread.scrollTop = thread.scrollHeight;
}
function choose(title, detail, options) {
  $('#title').textContent = title; $('#detail').textContent = detail;
  const choices = $('#choices'); choices.replaceChildren();
  return new Promise(resolve => {
    const done = value => { modal.close(); resolve(value); };
    modal.oncancel = event => { event.preventDefault(); done(null); };
    for (const [label, value] of [...options, ['Cancelar', null]]) {
      const button = document.createElement('button'); button.textContent = label;
      button.onclick = () => done(value); choices.append(button);
    }
    modal.showModal(); choices.lastElementChild.focus();
  });
}
async function authorize() {
  let result = await api({ action: 'connect' });
  while (result.dialog) {
    const { choices, message, key } = result.dialog;
    const selection = choices.length > 0;
    const value = await choose(selection ? 'Conectar SharePoint' : 'Autorizar este chat',
      message || 'Microsoft Search permite buscar por contenido. El acceso básico consulta el catálogo del sitio.',
      selection ? choices.map(label => [label, label]) : [['Abrir Microsoft', true]]);
    if (!selection && value) {
      note('Completa el inicio de sesión en Microsoft y vuelve aquí. ');
      const cancel = document.createElement('button'); cancel.textContent = 'Cancelar';
      cancel.onclick = () => api({ action: 'cancel' }).catch(() => note('No se pudo cancelar.', true));
      status.append(cancel);
    }
    result = await api({ action: 'reply', key, ...(selection ? { choice: value } : { confirmed: value === true }) });
  }
  note(result.error || result.notice, !!result.error || !online);
  return online;
}
async function run(question) {
  if (busy) return;
  controls(true); note();
  try {
    await api({ action: 'state' });
    if (!online && !(await authorize())) return;
    if (!question) return;
    append('user', question); input.value = ''; note('Consultando SharePoint…');
    const result = await api({ action: 'ask', message: question });
    if (result.answer) { append('assistant', result.answer, result.sources); note(); }
    else note(result.error || 'No se recibió una respuesta.', true);
  } catch { note('No se pudo completar la solicitud. Comprueba que el piloto siga abierto. No se reenvió la pregunta.', true); }
  finally { controls(false); input.focus(); }
}
connect.onclick = () => run();
$('form').onsubmit = event => {
  event.preventDefault(); const question = input.value.trim();
  if (/^[!/@]/u.test(question)) return note('Escribe una pregunta sin comandos ni adjuntos.', true);
  if (question) run(question);
};
input.oninput = () => controls(busy);
input.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('form').requestSubmit(); }
};
close.onclick = async () => {
  if (!await choose('¿Cerrar el chat?', 'Se descartará la conversación y se cerrará el proceso local de Pi.', [['Cerrar chat', true]])) return;
  try {
    await api({ action: 'close' }); sessionStorage.removeItem('chat');
    document.querySelector('header').remove(); $('main').replaceChildren(status); note('Chat cerrado.');
  } catch { note('Para cerrar el piloto, pulsa Ctrl+C en su terminal.', true); }
};
try {
  if (fragment) { key = (await api({ action: 'open' })).session; sessionStorage.setItem('chat', key); }
  if (!key) throw Error();
  await api({ action: 'state' }); input.disabled = close.disabled = false; controls(false); input.focus();
} catch { note('Abre el enlace privado que aparece en la terminal del piloto.', true); }
