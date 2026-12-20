<div align="center">
  <img src="public/assets/ara-42-logo.png" alt="ARA 42" width="220">
  <h1>ARA 42 · GitHub Publisher</h1>
  <p>Do arquivo ZIP ao repositório GitHub, com validação segura e acompanhamento em tempo real.</p>
  <p><img src="https://img.shields.io/badge/Node.js-20%2B-9fe870?logo=node.js&logoColor=111" alt="Node.js 20+"> <img src="https://img.shields.io/badge/Docker-ready-2496ed?logo=docker&logoColor=white" alt="Docker"> <img src="https://img.shields.io/badge/license-MIT-70d6cc" alt="MIT"></p>
</div>

<br>

![Prévia ilustrada da interface ARA 42](public/assets/preview.svg)

![Animação do fluxo de publicação](public/assets/workflow.gif)

<div align="center"><em>Fluxo de publicação: validar, extrair, preparar e enviar.</em></div>

## O que é

O ARA 42 recebe um projeto ZIP e publica seu conteúdo em uma branch do GitHub. O token é recebido apenas para a operação atual; o serviço não o persiste nem o mostra no histórico.

## Recursos

- Interface responsiva com progresso de upload e acompanhamento das etapas.
- Extração com validação de integridade CRC, proteção contra Zip Slip e rejeição de links simbólicos.
- Limites configuráveis de upload, volume descompactado, quantidade de arquivos e tamanho por arquivo.
- Detecção de pasta raiz única e remoção de metadados comuns do macOS.
- Opção para ignorar arquivos `.env` antes da publicação.
- Criação de repositório pessoal ou de organização, commits via Git Database API e histórico sem credenciais.
- Container não root, filesystem somente leitura, limites de recursos e healthcheck.

## Fluxo

```mermaid
flowchart LR
    A[ZIP enviado] --> B[Validação e extração isolada]
    B --> C[Criação de blobs e árvore Git]
    C --> D[Commit e atualização da branch]
    D --> E[Histórico sem token]
```

## Segurança em camadas

O ZIP é armazenado temporariamente em diretório privado, cada caminho interno é normalizado, caminhos absolutos e travessias são rejeitados e os arquivos são verificados por tamanho e CRC. Arquivos temporários são removidos após sucesso ou falha. O token não entra nos logs nem na resposta do job.

> ARA 42 publica o conteúdo do ZIP como recebido (exceto itens filtrados). Revise o conteúdo e remova segredos antes de publicar. Use a opção de ignorar `.env` quando necessário.

## Testes

Testes de guardas (Zip Slip, token nunca ecoado em erro/histórico, tetos de extração, CRC e rate limit), sem rede e sem token real:

```bash
npm test
```

## Stack

**Node.js 22 · Express · Octokit · yauzl · HTML/CSS/JavaScript · Docker Compose**

<div align="center"><sub>ARA 42 · allyxzs</sub></div>
