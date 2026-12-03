const $ = (id) => document.getElementById(id);
const form = $('publish-form'), fileInput = $('archive'), dropzone = $('dropzone');
const labels = { validation: 'Validação do arquivo', extract: 'Extração segura', warning: 'Aviso de segurança', github: 'Conexão com GitHub', repository: 'Repositório', prepare: 'Preparação dos arquivos', commit: 'Commit', push: 'Envio da branch', done: 'Concluído', timeout: 'Tempo limite' };
let polling = false;
function showFile(file) {
  if (!file) return;
  $('file-name').textContent = file.name;
  $('file-meta').textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · arquivo selecionado`;
}
fileInput.addEventListener('change', () => showFile(fileInput.files[0]));
['dragenter', 'dragover'].forEach((name) => dropzone.addEventListener(name, (e) => { e.preventDefault(); dropzone.classList.add('drag'); }));
['dragleave', 'drop'].forEach((name) => dropzone.addEventListener(name, (e) => { e.preventDefault(); dropzone.classList.remove('drag'); }));
dropzone.addEventListener('drop', (e) => { const file = e.dataTransfer.files[0]; if (file) { const data = new DataTransfer(); data.items.add(file); fileInput.files = data.files; showFile(file); } });
$('show-token').addEventListener('click', () => { const input = $('token'); input.type = input.type === 'password' ? 'text' : 'password'; });
function renderEvents(job) {
  $('status-empty').classList.add('hidden');
  const holder = $('progress'); holder.classList.remove('hidden');
  holder.innerHTML = job.events.map((event, i) => `<div class="progress-item ${i < job.events.length - 1 || job.status === 'success' ? 'done' : ''} ${event.status === 'error' ? 'error' : ''}"><b>${escapeHTML(labels[event.step] || event.step)}</b><span>${escapeHTML(event.message)}</span></div>`).join('');
  if (job.status === 'success') $('result').innerHTML = `✓ Publicado com sucesso<br><a target="_blank" rel="noopener" href="${escapeAttr(job.result.url)}">Abrir repositório ↗</a> · <a target="_blank" rel="noopener" href="${escapeAttr(job.result.commitUrl)}">Ver commit</a>`;
  if (job.status === 'error') { $('result').classList.add('error'); $('result').textContent = job.message; }
  if (job.status === 'success' || job.status === 'error') $('result').classList.remove('hidden');
}
function escapeHTML(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function escapeAttr(s) { return escapeHTML(s); }
async function refreshHistory() {
  try {
    const rows = await fetch('/api/history').then((r) => r.json());
    $('history-count').textContent = rows.length;
    $('history').innerHTML = rows.length ? rows.slice(0, 8).map((row) => `<div class="history-entry"><div><strong>${escapeHTML(row.owner)}/${escapeHTML(row.repo)}</strong><small>${escapeHTML(row.branch)} · ${new Date(row.createdAt).toLocaleString('pt-BR')}</small></div>${row.status === 'success' ? `<a href="${escapeAttr(row.url)}" target="_blank" rel="noopener">${row.files} arquivos ↗</a>` : '<span class="failed">FALHOU</span>'}</div>`).join('') : '<div class="history-empty">Suas publicações aparecerão aqui.</div>';
  } catch {}
}
async function poll(jobId) {
  polling = true;
  while (polling) {
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
      const job = await response.json();
      if (!response.ok) throw new Error(job.error || 'Não foi possível acompanhar esta publicação.');
      renderEvents(job);
      if (job.status === 'success' || job.status === 'error') { polling = false; $('submit').disabled = false; $('submit').querySelector('span').textContent = 'Publicar outro projeto'; await refreshHistory(); break; }
    } catch (error) {
      polling = false; $('submit').disabled = false; $('result').classList.remove('hidden'); $('result').classList.add('error'); $('result').textContent = error.message;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = fileInput.files[0];
  if (!file || !file.name.toLowerCase().endsWith('.zip')) { fileInput.setCustomValidity('Escolha um arquivo .zip.'); fileInput.reportValidity(); fileInput.setCustomValidity(''); return; }
  $('result').classList.add('hidden'); $('result').classList.remove('error'); $('progress').classList.add('hidden'); $('status-empty').classList.remove('hidden'); $('status-empty').querySelector('b').textContent = 'Enviando arquivo…';
  const payload = { token: $('token').value, owner: $('owner').value.trim(), repo: $('repo').value.trim(), branch: $('branch').value.trim(), message: $('message').value.trim(), visibility: $('visibility').value, createRepo: $('create-repo').checked, skipEnv: $('skip-env').checked };
  const data = new FormData(); data.append('archive', file); data.append('payload', JSON.stringify(payload));
  $('submit').disabled = true; $('submit').querySelector('span').textContent = 'Enviando e validando…';
  try {
    $('upload-meter').classList.remove('hidden');
    const result = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/publish');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) { const pct = Math.round(e.loaded / e.total * 100); $('upload-percent').textContent = `${pct}%`; $('upload-bar').style.width = `${pct}%`; } };
      xhr.onload = () => { let json; try { json = JSON.parse(xhr.responseText); } catch { return reject(new Error('Resposta inválida do servidor.')); } xhr.status >= 200 && xhr.status < 300 ? resolve(json) : reject(new Error(json.error || 'Não foi possível iniciar a publicação.')); };
      xhr.onerror = () => reject(new Error('Falha de conexão ao enviar o arquivo.'));
      xhr.send(data);
    });
    $('token').value = '';
    $('upload-label').textContent = 'Arquivo recebido';
    await poll(result.jobId);
  } catch (error) {
    $('token').value = ''; $('submit').disabled = false; $('submit').querySelector('span').textContent = 'Tentar novamente';
    $('status-empty').classList.add('hidden'); $('result').classList.remove('hidden'); $('result').classList.add('error'); $('result').textContent = error.message;
  }
});
refreshHistory();
