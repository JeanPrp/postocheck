# PostoCheck — site

Ranking de postos de combustível do Brasil: preço e qualidade, com dados oficiais da ANP e avaliações de motoristas.

O site funciona no celular e no computador e pode ser instalado na tela inicial do celular. É publicado de graça pelo GitHub Pages.

## O que tem aqui

| Pasta | O que é |
|---|---|
| `web/` | O site (HTML, CSS, JS, ícones). `web/config.js` guarda o endereço do Supabase e a chave pública. |
| `pipeline/` | Scripts que baixam os dados da ANP, calculam a nota e localizam os postos no mapa. |
| `seed/data.zip` | Dados já prontos (12.492 postos no mapa). O site usa esse arquivo se a ANP estiver fora do ar. |
| `supabase/001_postocheck.sql` | Banco das avaliações, preços e denúncias da comunidade. |
| `.github/workflows/site.yml` | Publica o site automaticamente e atualiza os dados toda terça-feira. |

## Como colocar no ar (uma vez só)

### 1. Supabase (avaliações da comunidade)
1. No Supabase, abra **SQL Editor → New query**.
2. Cole todo o conteúdo de `supabase/001_postocheck.sql` e clique em **Run**.
3. Abra **Authentication → Sign In / Providers** e ative **Allow anonymous sign-ins**. Depois clique em **Save**.

### 2. GitHub
1. Crie um repositório **público** chamado `postocheck`.
2. Clique em **uploading an existing file** e arraste **todo o conteúdo** desta pasta.
   - Arraste as pastas e os arquivos que estão dentro dela, não a pasta inteira.
   - A pasta `.github` é oculta e às vezes o navegador não a envia. Se isso acontecer:
     1. Clique em **Add file → Create new file**.
     2. Digite o nome `.github/workflows/site.yml`.
     3. Cole o conteúdo do arquivo `site.yml` e clique em **Commit**.
3. Abra **Settings → Pages** e, em **Source**, escolha **GitHub Actions**.
4. Abra a aba **Actions**, escolha **Publicar site** e clique em **Run workflow**.
5. Espere uns 5 minutos. O site vai estar em:
   **https://SEU-USUARIO.github.io/postocheck/**

## Atualização automática
- **Toda terça-feira:** o site baixa os preços novos da ANP e localiza os postos novos no mapa.
- **Localização dos postos:** usa o CNEFE do IBGE, que tem a coordenada de todos os endereços do Brasil. Um estado inteiro sai em minutos. O que o IBGE não acha (como posto em rodovia) vai pelo OpenStreetMap, aos poucos.

## Liberar mais estados no mapa
Hoje o mapa tem o estado de **SP** completo. Para adicionar outros:
1. No repositório, abra **Settings → Secrets and variables → Actions → aba Variables → New repository variable**.
2. Em **Name**, coloque `ESTADOS`. Em **Value**, coloque as siglas separadas por espaço, por exemplo `SP MG PR RJ`.
3. Abra **Actions → Publicar site → Run workflow**. Em uns 20 a 40 minutos os postos novos aparecem no mapa.
- **Para mudar algo no site:** edite o arquivo direto no GitHub. O site é republicado sozinho.

## Segurança
- `web/config.js` só pode ter a chave **publishable** (`sb_publishable_...`). Essa chave é feita para ficar pública e é protegida pelas regras do banco (RLS).
- **Nunca** coloque a chave **secret** (`sb_secret_...`) neste repositório nem em qualquer arquivo do site.
