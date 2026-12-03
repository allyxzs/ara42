# Operação e hospedagem

## Requisitos

- Docker Engine e Docker Compose (ou Node.js 20+).
- Um PAT do GitHub com acesso ao repositório. Para PAT fine-grained, habilite acesso ao repositório alvo e permissão **Contents: Read and write**; a criação de repositório também requer permissão para administrar repositórios ou criação pelo usuário/organização.
- Um domínio e um proxy reverso com certificado TLS válido para expor o serviço publicamente.

## Rodar localmente com Docker

1. Copie `.env.example` para `.env` e ajuste os limites conforme o disco e a memória disponíveis.
2. Execute `docker compose up -d --build` na pasta do projeto.
3. Abra `http://localhost:3000` e confirme a saúde em `http://localhost:3000/health`.
4. Acompanhe o serviço com `docker compose logs -f ara42` e atualize com `docker compose up -d --build`.

O Compose publica a porta apenas em `127.0.0.1`; não exponha diretamente essa porta à internet. Configure Caddy, Nginx ou um balanceador gerenciado para terminar HTTPS e encaminhar para `127.0.0.1:3000`. Em proxy confiável, `TRUST_PROXY=1` habilita a leitura adequada do IP encaminhado para o rate limit. Restrinja o acesso ao origin ao proxy e mantenha firewall ativo.

Exemplo conceitual de host no Caddy:

```caddyfile
ara42.seudominio.com {
    reverse_proxy 127.0.0.1:3000
}
```

O Caddy pode obter e renovar certificados automaticamente após o DNS apontar para o servidor e as portas 80/443 estarem acessíveis.

## Rodar sem Docker

Instale dependências com `npm install`, copie `.env.example` para `.env`, carregue as variáveis no processo e inicie com `npm start`. Use um supervisor de processos (systemd, PM2 ou plataforma equivalente) e coloque um proxy HTTPS na frente. Em produção, mantenha `NODE_ENV=production`.

## Configuração

| Variável | Padrão | Descrição |
|---|---:|---|
| `PORT` | `3000` | Porta HTTP interna |
| `MAX_UPLOAD_MB` | `100` | Tamanho máximo do ZIP |
| `MAX_EXTRACTED_MB` | `250` | Volume total extraído |
| `MAX_FILES` | `3000` | Quantidade máxima de arquivos |
| `MAX_FILE_MB` | `25` | Tamanho máximo por arquivo enviado ao GitHub |
| `JOB_TIMEOUT_MS` | `600000` | Prazo de processamento do job |
| `TRUST_PROXY` | `0` | Use `1` atrás de um proxy reverso confiável |

O histórico e os jobs são mantidos em memória e desaparecem ao reiniciar o processo. Cada instância processa uma publicação por vez para manter o uso de disco e memória previsível; uma segunda solicitação recebe HTTP 429 e pode ser reenviada após a conclusão. Para múltiplas réplicas, adicione fila e armazenamento compartilhados, com cuidado para nunca persistir PATs.

## Limites importantes

- A interface e a API precisam ser acessadas por HTTPS em produção, porque o PAT é enviado pelo navegador.
- O histórico é volátil e local à instância; não contém token.
- GitHub pode rejeitar branches protegidas, tokens sem escopo/permissão ou conteúdo acima dos limites da API.
- A atualização da referência da branch não força push; conflitos concorrentes falham com segurança e podem ser repetidos.
- Adote backups da máquina e monitore espaço em disco, uso de memória, reinícios do container e erros HTTP do GitHub.
