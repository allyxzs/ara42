'use strict';
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const yauzl = require('yauzl');
const CRC32 = require('crc-32');
const { Octokit } = require('@octokit/rest');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const cfg = {
  upload: Number(process.env.MAX_UPLOAD_MB || 100) * 1024 ** 2,
  extracted: Number(process.env.MAX_EXTRACTED_MB || 250) * 1024 ** 2,
  files: Number(process.env.MAX_FILES || 3000),
  file: Number(process.env.MAX_FILE_MB || 25) * 1024 ** 2,
  timeout: Number(process.env.JOB_TIMEOUT_MS || 600000),
};
const jobs = new Map();
const history = [];
const TEMP_ROOT = path.join(os.tmpdir(), 'ara42');
fs.mkdirSync(TEMP_ROOT, { recursive: true, mode: 0o700 });

app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", "'unsafe-inline'"], scriptSrc: ["'self'"], connectSrc: ["'self'"] } } }));
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
const publishLimiter = rateLimit({ windowMs: 60_000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Muitas publicações. Aguarde um minuto.' } });

const upload = multer({
  storage: multer.diskStorage({ destination: (_req, _file, cb) => cb(null, TEMP_ROOT), filename: (_req, _file, cb) => cb(null, `${crypto.randomUUID()}.zip`) }),
  limits: { fileSize: cfg.upload, files: 1, fields: 12, fieldSize: 16 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, path.extname(file.originalname).toLowerCase() === '.zip'),
});

function publicJob(job) {
  return { id: job.id, status: job.status, step: job.step, message: job.message, events: job.events, result: job.result, createdAt: job.createdAt };
}
function emit(job, status, step, message, result) {
  if (job.status === 'success' || job.status === 'error') return;
  job.status = status; job.step = step; job.message = message;
  const ev = { at: new Date().toISOString(), status, step, message };
  job.events.push(ev);
  if (result) job.result = result;
}
function safeError(error, token = '') {
  const raw = String(error?.message || 'Falha inesperada.');
  const msg = token ? raw.split(token).join('[token ocultado]') : raw;
  if (/Bad credentials|401/i.test(msg)) return 'Token inválido ou expirado. Confira o PAT e tente novamente.';
  if (/Resource not accessible|403|insufficient|permission/i.test(msg)) return 'O token não tem permissão suficiente. Use um PAT com acesso ao repositório e permissão Contents: Read and write.';
  if (/Not Found|404/i.test(msg)) return 'Repositório, proprietário ou branch não encontrado, ou o token não tem acesso.';
  if (/already exists|name already/i.test(msg)) return 'Esse repositório já existe. Escolha publicar nele ou use outro nome.';
  if (/rate limit/i.test(msg)) return 'Limite da API do GitHub atingido. Aguarde e tente novamente.';
  return msg.slice(0, 300);
}
function zipOpen(file) {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (err, zip) => err ? reject(err) : resolve(zip)));
}
function entryStream(zip, entry) {
  return new Promise((resolve, reject) => zip.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream)));
}
function normalizeEntryName(name) {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new Error('O ZIP contém um caminho absoluto ou inválido.');
  const clean = path.posix.normalize(name);
  if (clean === '..' || clean.startsWith('../') || clean === '.') throw new Error('O ZIP contém um caminho que tenta sair da pasta de extração.');
  return clean;
}
async function extractSafely(zipPath, target, skipEnv, job) {
  const zip = await zipOpen(zipPath);
  return new Promise((resolve, reject) => {
    let count = 0, seenEntries = 0, expanded = 0, actualExpanded = 0, finished = false;
    const files = [];
    const fail = (err) => { if (!finished) { finished = true; zip.close(); reject(err); } };
    zip.on('error', fail);
    zip.on('end', () => { if (!finished) { finished = true; resolve({ files, expanded }); } });
    zip.on('entry', async (entry) => {
      if (finished) return;
      try {
        if (++seenEntries > cfg.files * 3) throw new Error('O ZIP excede o limite de entradas permitidas.');
        const relative = normalizeEntryName(entry.fileName);
        const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
        if ((unixMode & 0o170000) === 0o120000) throw new Error('O ZIP contém link simbólico; por segurança, a extração foi cancelada.');
        const directory = entry.fileName.endsWith('/');
        if (directory) { zip.readEntry(); return; }
        if (relative.split('/').some((part) => part === '__MACOSX') || path.posix.basename(relative) === '.DS_Store') { zip.readEntry(); return; }
        if (skipEnv && path.posix.basename(relative).toLowerCase() === '.env') { zip.readEntry(); return; }
        count++; expanded += entry.uncompressedSize;
        if (count > cfg.files) throw new Error(`O ZIP excede o limite de ${cfg.files} arquivos.`);
        if (entry.uncompressedSize > cfg.file) throw new Error(`${relative} excede o limite de ${Math.floor(cfg.file / 1024 ** 2)} MB por arquivo.`);
        if (expanded > cfg.extracted) throw new Error(`O conteúdo extraído excede o limite de ${Math.floor(cfg.extracted / 1024 ** 2)} MB.`);
        const output = path.resolve(target, ...relative.split('/'));
        if (!output.startsWith(`${target}${path.sep}`)) throw new Error('Caminho inseguro detectado no ZIP.');
        await fsp.mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
        const input = await entryStream(zip, entry);
        let crc = 0, written = 0;
        input.on('data', (buf) => {
          crc = CRC32.buf(buf, crc); written += buf.length;
          if (written > cfg.file || actualExpanded + written > cfg.extracted) input.destroy(new Error('O ZIP excedeu os limites de extração durante a leitura.'));
        });
        const out = fs.createWriteStream(output, { flags: 'wx', mode: 0o600 });
        await pipeline(input, out);
        if (written !== entry.uncompressedSize || (crc >>> 0) !== (entry.crc32 >>> 0)) throw new Error(`Integridade inválida no arquivo ${relative}.`);
        actualExpanded += written;
        files.push({ absolute: output, path: relative, size: written });
        if (count % 20 === 0) emit(job, 'running', 'extract', `Validando e extraindo arquivos (${count})…`);
        zip.readEntry();
      } catch (err) { fail(err); }
    });
    zip.readEntry();
  });
}
async function githubPublish(job, payload, files, workDir) {
  const octokit = new Octokit({ auth: payload.token, userAgent: 'ARA-42/1.0', request: { timeout: 30_000, signal: job.abortController.signal } });
  emit(job, 'running', 'repository', 'Verificando proprietário e repositório…');
  const { data: viewer } = await octokit.users.getAuthenticated();
  const owner = payload.owner.trim();
  let repoInfo;
  try { ({ data: repoInfo } = await octokit.repos.get({ owner, repo: payload.repo })); }
  catch (error) {
    if (error.status !== 404) throw error;
    if (!payload.createRepo) throw new Error('Repositório não existe. Marque “Criar repositório se não existir” ou informe um repositório existente.');
    if (owner.toLowerCase() === viewer.login.toLowerCase()) {
      ({ data: repoInfo } = await octokit.repos.createForAuthenticatedUser({ name: payload.repo, private: payload.visibility === 'private', auto_init: false, description: 'Publicado com ARA 42' }));
    } else {
      ({ data: repoInfo } = await octokit.repos.createInOrg({ org: owner, name: payload.repo, private: payload.visibility === 'private', auto_init: false, description: 'Publicado com ARA 42' }));
    }
  }
  if (repoInfo.owner.login.toLowerCase() !== owner.toLowerCase()) throw new Error('O proprietário retornado pelo GitHub não corresponde ao informado.');
  emit(job, 'running', 'prepare', 'Preparando arquivos para o commit…');
  const branch = payload.branch;
  let baseSha = null, baseTree = null;
  try {
    const { data: ref } = await octokit.git.getRef({ owner, repo: payload.repo, ref: `heads/${branch}` });
    baseSha = ref.object.sha;
    const { data: commit } = await octokit.git.getCommit({ owner, repo: payload.repo, commit_sha: baseSha });
    baseTree = commit.tree.sha;
  } catch (error) { if (error.status !== 404) throw error; }
  const blobs = [];
  let cursor = 0;
  async function worker() {
    while (cursor < files.length) {
      const index = cursor++;
      const item = files[index];
      if (item.size > cfg.file) throw new Error(`${item.path} excede o limite de arquivo configurado.`);
      const content = await fsp.readFile(item.absolute);
      const { data } = await octokit.git.createBlob({ owner, repo: payload.repo, content: content.toString('base64'), encoding: 'base64' });
      blobs[index] = { path: item.path, mode: '100644', type: 'blob', sha: data.sha };
      if (index % 20 === 19) emit(job, 'running', 'commit', `Enviando conteúdo ao GitHub (${index + 1}/${files.length})…`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(2, files.length) }, worker));
  emit(job, 'running', 'commit', 'Criando árvore e commit…');
  const treeArgs = { owner, repo: payload.repo, tree: blobs };
  if (baseTree) treeArgs.base_tree = baseTree;
  const { data: tree } = await octokit.git.createTree(treeArgs);
  const commitArgs = { owner, repo: payload.repo, message: payload.message, tree: tree.sha };
  if (baseSha) commitArgs.parents = [baseSha];
  const { data: commit } = await octokit.git.createCommit(commitArgs);
  emit(job, 'running', 'push', 'Atualizando branch no GitHub…');
  if (baseSha) await octokit.git.updateRef({ owner, repo: payload.repo, ref: `heads/${branch}`, sha: commit.sha, force: false });
  else await octokit.git.createRef({ owner, repo: payload.repo, ref: `refs/heads/${branch}`, sha: commit.sha });
  return { url: repoInfo.html_url, commitUrl: `${repoInfo.html_url}/commit/${commit.sha}`, branch, files: files.length };
}

app.post('/api/publish', publishLimiter, (req, res) => {
  upload.single('archive')(req, res, async (err) => {
    if (err) {
      const code = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(code).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `ZIP excede o limite de ${Math.floor(cfg.upload / 1024 ** 2)} MB.` : 'Envie um arquivo .zip válido dentro do limite permitido.' });
    }
    if (!req.file) return res.status(400).json({ error: 'Selecione um arquivo com extensão .zip.' });
    let body;
    try { body = JSON.parse(req.body.payload || '{}'); } catch { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'Dados do formulário inválidos.' }); }
    const required = ['token', 'owner', 'repo', 'branch', 'message'];
    if (required.some((key) => typeof body[key] !== 'string' || !body[key].trim())) { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'Preencha token, proprietário, repositório, branch e mensagem de commit.' }); }
    if (body.visibility && !['public', 'private'].includes(body.visibility)) { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'Visibilidade inválida.' }); }
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(body.owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(body.repo) || !/^[A-Za-z0-9._/-]{1,200}$/.test(body.branch) || body.branch.startsWith('/') || body.branch.endsWith('/') || body.branch.includes('..')) { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'Proprietário, repositório ou branch inválido.' }); }
    if (body.token.length > 500 || body.message.length > 500) { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'Token ou mensagem excede o limite permitido.' }); }
    if ([...jobs.values()].filter((j) => j.status === 'running').length >= 1) { await fsp.rm(req.file.path, { force: true }); return res.status(429).json({ error: 'O servidor já está processando uma publicação. Aguarde ela terminar.' }); }
    const job = { id: crypto.randomUUID(), status: 'running', step: 'validation', message: 'Upload recebido. Validando ZIP…', events: [], createdAt: new Date().toISOString(), result: null, abortController: new AbortController() };
    emit(job, 'running', 'validation', 'Upload recebido. Validando ZIP…');
    jobs.set(job.id, job);
    res.status(202).json({ jobId: job.id });
    const deadline = setTimeout(() => { if (job.status === 'running') { job.abortController.abort(); body.token = null; emit(job, 'error', 'timeout', 'Tempo limite atingido. O processamento foi encerrado.'); } }, cfg.timeout);
    deadline.unref();
    const dir = path.join(TEMP_ROOT, job.id);
    try {
      await fsp.mkdir(dir, { mode: 0o700 });
      emit(job, 'running', 'extract', 'ZIP íntegro. Extraindo com verificações de segurança…');
      const skipEnv = body.skipEnv === true || body.skipEnv === 'true';
      const extracted = await extractSafely(req.file.path, dir, skipEnv, job);
      if (job.status === 'error') throw new Error('Tempo limite de processamento atingido.');
      if (!extracted.files.length) throw new Error('Nenhum arquivo publicável foi encontrado no ZIP.');
      let root = dir;
      const top = await fsp.readdir(dir, { withFileTypes: true });
      if (top.length === 1 && top[0].isDirectory()) root = path.join(dir, top[0].name);
      let files = extracted.files.map((f) => ({ ...f, path: path.relative(root, f.absolute).split(path.sep).join('/') })).filter((f) => !f.path.startsWith('..'));
      if (!files.length) throw new Error('Não há arquivos na pasta raiz do projeto.');
      const envFiles = files.filter((f) => path.posix.basename(f.path).toLowerCase() === '.env').map((f) => f.path);
      if (envFiles.length && !skipEnv) emit(job, 'running', 'warning', `Atenção: ${envFiles.length} arquivo(s) .env serão enviados. Marque a opção para ignorá-los se contiverem segredos.`);
      const totalBytes = files.reduce((n, f) => n + f.size, 0);
      emit(job, 'running', 'github', `${files.length} arquivos prontos (${(totalBytes / 1024 ** 2).toFixed(1)} MB). Conectando ao GitHub…`);
      const result = await githubPublish(job, body, files, dir);
      emit(job, 'success', 'done', 'Publicação concluída com sucesso.', result);
      history.unshift({ id: job.id, createdAt: job.createdAt, owner: body.owner, repo: body.repo, branch: result.branch, status: 'success', url: result.url, files: result.files });
      if (history.length > 50) history.pop();
    } catch (error) {
      const msg = safeError(error, body.token);
      emit(job, 'error', job.step, msg);
      history.unshift({ id: job.id, createdAt: job.createdAt, owner: body.owner, repo: body.repo, branch: body.branch, status: 'error', message: msg });
      if (history.length > 50) history.pop();
    } finally {
      clearTimeout(deadline);
      body.token = null;
      await Promise.allSettled([fsp.rm(req.file.path, { force: true }), fsp.rm(dir, { recursive: true, force: true })]);
      setTimeout(() => jobs.delete(job.id), 30 * 60_000).unref();
    }
  });
});
app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Publicação não encontrada ou expirada.' });
  res.set('Cache-Control', 'no-store');
  res.json(publicJob(job));
});
app.get('/api/history', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json(history.map(({ id, createdAt, owner, repo, branch, status, url, files, message }) => ({ id, createdAt, owner, repo, branch, status, url, files, message }))); });
app.use((err, _req, res, _next) => { console.error(JSON.stringify({ level: 'error', type: err.name || 'Error', status: Number(err.status) || 500 })); res.status(500).json({ error: 'Erro interno ao processar a solicitação.' }); });
app.listen(PORT, '0.0.0.0', () => console.log(JSON.stringify({ level: 'info', message: 'ARA 42 online', port: PORT })));
